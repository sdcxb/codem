import { Service } from "@deepseek-ai/cordis";
import z from "@deepseek-ai/schemastery";
import { AgentModel, agentEvents, assembleContextFor, modelSelectionProjectionDefinition } from "@deepseek-ai/dsh-agent";
import { SessionPreparation, canonicalHeader, headerEquals } from "@deepseek-ai/dsh-session-store";
import { AssistantStreamAccumulator, BlockAssembler, LlmError, createAssistantMessage, createDeveloperMessage, createUserMessage, errorChain, markAgentLoopRequest } from "@deepseek-ai/dsh-llm";
import { assertNever, deepEqualJson, deepFreeze } from "@deepseek-ai/dsh-util-values";
import { createScope } from "@deepseek-ai/dsh-scope";
import { ToolCallRecovery, isReplacementSurfaceEvent } from "@deepseek-ai/dsh-session";
import { renderContextSections } from "@deepseek-ai/dsh-system-prompt";
import { ToolBatchExecutionError } from "@deepseek-ai/dsh-tools";
import { DEFAULT_MAX_PARALLEL_TOOL_CALLS, ToolStep } from "@deepseek-ai/dsh-tools/pipeline";
import { z as z$1 } from "zod";
import { brandString } from "@deepseek-ai/dsh-brand";
//#region lib/types/inbox.js
/**
* Driver-owned durable agent inbox projection and command facade.
*
* @module @deepseek-ai/dsh-agent-loop/inbox
*/
const messages = z$1.array(z$1.custom((value) => typeof value === "object" && value !== null && typeof Reflect.get(value, "id") === "string")).readonly();
const inboxProjectionSchema = z$1.object({
	"next-turn": messages,
	"next-step": messages
}).readonly();
/** Claims for an unopened step: the current batch, and the batch an interrupted turn left behind. */
const inboxClaimSchema = z$1.object({
	pending: messages,
	interrupted: messages
}).readonly();
/** `queues` is the wire view; one object lets the view reuse its reference across claim-only changes. */
const inboxStateSchema = z$1.object({
	queues: inboxProjectionSchema,
	claim: inboxClaimSchema
}).readonly();
/** Apply a normalized splice and check message identities across both queues. */
function spliceQueue(inbox, splice, removedCount) {
	const { target, start, inserted } = splice;
	const queue = inbox[target].slice();
	const removed = queue.splice(start, removedCount, ...inserted);
	const queues = {
		...inbox,
		[target]: queue
	};
	const ids = /* @__PURE__ */ new Set();
	for (const pending of [queues["next-turn"], queues["next-step"]]) for (const { id } of pending) {
		if (ids.has(id)) throw new Error(`message "${id}" is already pending`);
		ids.add(id);
	}
	return {
		queues,
		removed
	};
}
function foldInboxSplice(state, event) {
	const { data: splice, seq } = event;
	try {
		const { start, target, inserted, outcome } = splice;
		const removedCount = splice.removedCount ?? 0;
		const length = state.queues[target].length;
		if (!Number.isSafeInteger(start) || start < 0 || start > length || !Number.isSafeInteger(removedCount) || removedCount < 0 || start + removedCount > length) throw new Error("invalid inbox splice");
		const { queues, removed } = spliceQueue(state.queues, splice, removedCount);
		if (removed.length === 0) return {
			...state,
			queues
		};
		const { claim } = state;
		if (outcome !== "canceled") return {
			queues,
			claim: {
				...claim,
				pending: [...claim.pending, ...removed]
			}
		};
		const discarded = new Set(removed.map((message) => message.id));
		for (const { id } of inserted) discarded.delete(id);
		const keep = (message) => !discarded.has(message.id);
		return {
			queues,
			claim: {
				pending: claim.pending.filter(keep),
				interrupted: claim.interrupted.filter(keep)
			}
		};
	} catch (error) {
		throw new Error(`invalid persisted inbox splice at session seq ${seq}`, { cause: error });
	}
}
/** The Session log stores losslessly serializable messages. Reuse the queue object for wire change detection. */
function toInboxWireState(state) {
	return state;
}
/** Reconstruct the queues and claim settlement from the same validated splices. */
const inboxProjectionDefinition = {
	key: "inbox",
	stateSchema: inboxStateSchema,
	init: () => ({
		queues: {
			"next-turn": [],
			"next-step": []
		},
		claim: {
			pending: [],
			interrupted: []
		}
	}),
	apply(state, event) {
		switch (event.type) {
			case "agent/inbox/spliced": return foldInboxSplice(state, event);
			case "step/start":
				if (state.claim.pending.length === 0) return state;
				return {
					...state,
					claim: {
						...state.claim,
						pending: []
					}
				};
			case "turn/end": {
				const { pending, interrupted } = state.claim;
				if (pending.length === 0 && interrupted.length === 0) return state;
				return {
					...state,
					claim: {
						pending: [],
						interrupted: event.data.reason.kind === "interrupted" ? pending : []
					}
				};
			}
			case "session/end-seed": {
				const { pending, interrupted } = state.claim;
				if (event.data.inherited !== true || pending.length === 0 && interrupted.length === 0) return state;
				return {
					...state,
					claim: {
						pending: [],
						interrupted: []
					}
				};
			}
			default: return state;
		}
	},
	wire: {
		viewSchema: inboxProjectionSchema,
		view: ({ queues }) => toInboxWireState(queues)
	},
	stateVersion: 3
};
/**
* Driver-owned durable Inbox implementation used by ReactLoopAgent and focused
* provider tests.
* @param readState - reader for the live Inbox projection state.
* @param session - session whose durable events store pending input.
* @param dispatch - agent-scoped notifications for Inbox lifecycle events.
*/
var ReactLoopInbox = class {
	readState;
	session;
	dispatch;
	/** Whether {@link clear} discarded the batch taken by the latest {@link claim}. */
	claimDiscarded = false;
	constructor(readState, session, dispatch) {
		this.readState = readState;
		this.session = session;
		this.dispatch = dispatch;
	}
	/** Prompts awaiting individual turns. */
	get nextTurn() {
		return this.readState().queues["next-turn"];
	}
	/** Input awaiting the next step boundary. */
	get nextStep() {
		return this.readState().queues["next-step"];
	}
	/**
	* Return the batch claimed for an unopened step to the next-turn head when
	* the turn ends before `step/start`, unless {@link clear} discarded it.
	* Call before `turn/end` settles the claim.
	* @throws when the Session refuses the return; the claim stays settled by `turn/end`.
	*/
	returnClaims() {
		if (!this.claimDiscarded) this.returnClaim("pending");
	}
	/** Return the claim an interrupted turn left for an unopened step; a no-op after a completed turn. */
	restoreInterrupted() {
		this.returnClaim("interrupted");
	}
	/** Prepend one claim list in order, skipping any occurrence already queued. */
	returnClaim(source) {
		const state = this.readState();
		const claims = state.claim[source];
		if (claims.length === 0) return;
		const queued = new Set([...state.queues["next-turn"], ...state.queues["next-step"]].map((message) => message.id));
		this.splice("next-turn", 0, 0, claims.filter((message) => !queued.has(message.id)));
	}
	/** Whether either pending-message list contains work. */
	get hasPending() {
		const { queues } = this.readState();
		return queues["next-turn"].length > 0 || queues["next-step"].length > 0;
	}
	/** Durably cancel all pending input, clearing next-step before next-turn. */
	clear() {
		this.claimDiscarded = true;
		this.splice("next-step", 0, this.nextStep.length, []);
		this.splice("next-turn", 0, this.nextTurn.length, []);
	}
	/**
	* Remove and return the complete batch proposed for one step.
	* @param target - whether this boundary also consumes one queued turn.
	* @param turn - turn that will own the claimed batch.
	* @returns next-step input followed by the queued turn, when requested.
	*/
	claim(target, turn) {
		this.claimDiscarded = false;
		const claimed = this.mutate("next-step", 0, this.nextStep.length, [], false);
		if (target === "next-turn") claimed.push(...this.mutate("next-turn", 0, 1, [], false));
		for (const message of claimed) this.dispatch.emit("agent/inbox/claimed", {
			message,
			turn
		});
		return claimed;
	}
	/**
	* Append one message to a pending list.
	* @param target - pending list to extend.
	* @param message - message to append.
	*/
	append(target, message) {
		this.splice(target, this.readState().queues[target].length, 0, [message]);
	}
	/**
	* Prepend one message to a pending list.
	* @param target - pending list to extend.
	* @param message - message to prepend.
	*/
	prepend(target, message) {
		this.splice(target, 0, 0, [message]);
	}
	/**
	* Replace one pending message in place.
	* @param messageId - identity of the pending message to replace.
	* @param newMessage - replacement message.
	* @returns whether the message was still pending.
	*/
	replace(messageId, newMessage) {
		const location = this.locate(messageId);
		if (location === void 0) return false;
		this.splice(location.target, location.index, 1, [newMessage]);
		return true;
	}
	/**
	* Remove one pending message.
	* @param messageId - identity of the pending message to remove.
	* @returns whether the message was still pending.
	*/
	remove(messageId) {
		const location = this.locate(messageId);
		if (location === void 0) return false;
		this.splice(location.target, location.index, 1, []);
		return true;
	}
	/**
	* Apply standard splice semantics and durably record the normalized result.
	* @param target - pending list to mutate.
	* @param start - splice position.
	* @param deleteCount - maximum number of messages to remove.
	* @param inserted - messages to insert at the resolved position.
	* @returns messages removed by the splice.
	*/
	splice(target, start, deleteCount, inserted) {
		return this.mutate(target, start, deleteCount, inserted, true);
	}
	/** Locate one pending identity across both owned lists. */
	locate(messageId) {
		const { queues } = this.readState();
		for (const target of ["next-turn", "next-step"]) {
			const index = queues[target].findIndex((message) => message.id === messageId);
			if (index >= 0) return {
				target,
				index
			};
		}
	}
	/** Commit one normalized mutation and publish its live events. */
	mutate(target, start, deleteCount, inserted, discardRemoved) {
		const { queues } = this.readState();
		const inbox = queues[target];
		const truncatedStart = Math.trunc(start);
		const offset = Number.isNaN(truncatedStart) ? 0 : truncatedStart;
		const actualStart = offset < 0 ? Math.max(inbox.length + offset, 0) : Math.min(offset, inbox.length);
		const truncatedDeleteCount = Math.trunc(deleteCount);
		const actualDeleteCount = Math.min(Math.max(Number.isNaN(truncatedDeleteCount) ? 0 : truncatedDeleteCount, 0), inbox.length - actualStart);
		if (actualDeleteCount === 0 && inserted.length === 0) return [];
		const outcome = discardRemoved && actualDeleteCount > 0 ? "canceled" : void 0;
		const splice = {
			target,
			start: actualStart,
			...actualDeleteCount === 0 ? {} : { removedCount: actualDeleteCount },
			inserted,
			...outcome === void 0 ? {} : { outcome }
		};
		const { removed } = spliceQueue(queues, splice, actualDeleteCount);
		const event = this.session.append("agent/inbox/spliced", splice);
		if (discardRemoved) for (const message of removed) this.dispatch.emit("agent/inbox/discarded", { message });
		for (const message of event.data.inserted) this.dispatch.emit("agent/inbox/inserted", { message });
		return removed;
	}
};
//#endregion
//#region lib/types/runtime-context.js
/**
* Durable admission state for the dynamic runtime-context snapshot.
* @module @deepseek-ai/dsh-agent-loop/runtime-context
*/
const SOURCE = "runtime-context";
const CLEARED = "<system-reminder>\nCurrent runtime context: none. Earlier runtime-context snapshots no longer apply.\n</system-reminder>";
function isOwned(message) {
	return message.source.kind === SOURCE;
}
/** Older runtime-context messages may omit the structured snapshot contributions. */
function sectionsOf(message) {
	return message.source.kind === SOURCE && message.source.form === "snapshot" ? message.source.sections : void 0;
}
/** Committed events from the newest backward; the restore scans stop at the first match. */
function eventsNewestFirst(session) {
	return session.snapshotEvents().toReversed();
}
/** Tracks the last retained runtime-context snapshot without owning its commit. */
var RuntimeContextProjection = class {
	/** `undefined` means no snapshot ever existed; `null` means none is retained. */
	retained;
	/**
	* Restore projection state once, then follow authoritative session events.
	* @param ctx - agent-scoped event context.
	* @param session - session receiving projected messages.
	*/
	constructor(ctx, session) {
		const surface = new Set(session.surface.nodes);
		for (const event of eventsNewestFirst(session)) {
			if (event.type !== "user/message" || !isOwned(event.data)) continue;
			this.retained ??= null;
			if (surface.has(event.seq)) {
				this.retained = {
					seq: event.seq,
					sections: sectionsOf(event.data)
				};
				break;
			}
		}
		ctx.on("session/event", (subject, event) => {
			if (subject !== session) return;
			if (event.type === "user/message" && isOwned(event.data)) this.retained = {
				seq: event.seq,
				sections: sectionsOf(event.data)
			};
			else if (this.retained && isReplacementSurfaceEvent(event) && event.sourceEventSeqs?.includes(this.retained.seq) === true) this.retained = null;
		});
	}
	/**
	* Create an uncommitted reminder only when the retained value differs.
	* The first snapshot omits supersession; later snapshots also override facts
	* retained in compaction summaries. Proposals do not advance committed state.
	* @param sections - named contributions that formed the current snapshot.
	* @returns a candidate user message, or `undefined` when no update is needed.
	*/
	project(sections) {
		const previous = this.retained?.sections;
		if (this.retained === void 0 && sections.length === 0) return;
		if (previous !== void 0 && deepEqualJson(previous, sections)) return;
		const intro = this.retained === void 0 ? "The following information describes your current session:" : "The following information describes your current session. It replaces earlier versions of this context, including any retained in conversation summaries.";
		const body = sections.map((section) => section.text).join("\n\n").replace(/<\/system-reminder\s*>/gi, (tag) => `<\\${tag.slice(1)}`);
		return createUserMessage({
			content: [{
				type: "text",
				text: sections.length === 0 ? CLEARED : `<system-reminder>\n${intro}\n\n${body}\n</system-reminder>`
			}],
			source: {
				kind: SOURCE,
				form: "snapshot",
				sections
			}
		});
	}
};
//#endregion
//#region lib/types/assistant-stream.js
/** Process-local assistant attempt framing and durable stream accumulation. */
/** Folds one model attempt into one compact stream plus ordered transient frames. */
var AssistantStreamAttempt = class {
	nextRevision;
	turn;
	step;
	emit;
	accumulator = new AssistantStreamAccumulator();
	assembler = new BlockAssembler();
	index = 0;
	terminal = false;
	/** Attempt identity unique within this Agent lifecycle. */
	attemptId;
	/** Whether this started attempt has emitted its terminal frame. */
	get ended() {
		return this.terminal;
	}
	/**
	* @param sessionId - identity embedded only in the Agent-lifecycle-local attempt id.
	* @param attempt - attached-Session-local attempt counter.
	* @param nextRevision - allocates the next emitted frame revision.
	* @param turn - durable turn owning the request.
	* @param step - durable step owning the request.
	* @param emit - agent-scoped notification publisher.
	*/
	constructor(sessionId, attempt, nextRevision, turn, step, emit) {
		this.nextRevision = nextRevision;
		this.turn = turn;
		this.step = step;
		this.emit = emit;
		this.attemptId = brandString(`${sessionId}:${attempt}`);
	}
	/** Publish the opening marker before the first delivered chunk. */
	start() {
		this.emit({
			type: "start",
			attemptId: this.attemptId,
			revision: this.nextRevision(),
			turn: this.turn,
			step: this.step
		});
	}
	/** Snapshot one chunk once, then feed durable compaction, assembly, and live publication. */
	push(chunk) {
		const timed = this.accumulator.push({
			time: Date.now(),
			chunk
		});
		this.assembler.push(timed.chunk);
		this.emit({
			type: "chunk",
			attemptId: this.attemptId,
			revision: this.nextRevision(),
			index: this.index++,
			time: timed.time,
			chunk: timed.chunk
		});
	}
	/**
	* Publish terminal settlement after the matching durable event commits.
	* @param eventType - durable settlement type.
	* @param append - synchronous durable append returning its committed seq.
	*/
	settle(eventType, append) {
		let seq;
		try {
			seq = append();
		} catch (error) {
			this.abandon();
			throw error;
		}
		this.terminal = true;
		this.emit({
			type: "end",
			attemptId: this.attemptId,
			revision: this.nextRevision(),
			index: this.index,
			outcome: {
				kind: "committed",
				eventType,
				seq
			}
		});
	}
	/** Publish abandonment when no durable attempt event can be committed. */
	abandon() {
		this.terminal = true;
		this.emit({
			type: "end",
			attemptId: this.attemptId,
			revision: this.nextRevision(),
			index: this.index,
			outcome: { kind: "abandoned" }
		});
	}
	/** Exact compact stream for the final durable event. */
	get stream() {
		return [...this.accumulator.snapshot()];
	}
	/** Canonical completed-message blocks from the same chunks. */
	blocks() {
		return this.assembler.blocks();
	}
	/** Safe visible prefix when cancellation interrupts the attempt. */
	interruptedBlocks() {
		return this.assembler.interruptedBlocks();
	}
	/** Latest adapter-reported usage in the stream. */
	get usage() {
		return this.assembler.usage;
	}
	/** Terminal reason, defaulting to stop when the stream omitted one. */
	get finish() {
		return this.assembler.finish;
	}
	/** Replay state carried by the terminal finish record. */
	get replayState() {
		return this.assembler.replayState;
	}
};
//#endregion
//#region lib/types/agent.js
/**
* Default Agent driver over queued turns and step-boundary input. Every request
* is derived from the session log.
* @module dsh-agent-loop/agent
*/
/** Remove adapter-derived values before plugins propose the next request config. */
function requestProposal(header) {
	if (header.adapterDefaults === void 0) return header.config;
	const proposal = { ...header.config };
	if (header.adapterDefaults.reasoningEffort === true) delete proposal.reasoningEffort;
	if (header.adapterDefaults.maxTokens === true) delete proposal.maxTokens;
	return proposal;
}
/**
* Read the cause `cancel()` passed when aborting a loop-owned signal, copying
* only the fields `turn/end` records. The live reason stays the caller's
* object, and Node's fetch assigns a `stack` onto it that `Session.append`
* would either log or reject as data JSON cannot hold.
* @param signal - a turn or maintenance signal this loop owns.
* @returns the copied cause, or undefined while the signal is still live.
*/
function abortedCancelCause(signal) {
	if (!signal.aborted) return void 0;
	const cause = signal.reason;
	switch (cause.kind) {
		case "user":
		case "parent":
		case "disposed": return { kind: cause.kind };
		case "hook": return {
			kind: "hook",
			reason: cause.reason
		};
		/* v8 ignore next -- cancel accepts the closed AgentCancelCause union */
		default: return assertNever(cause);
	}
}
/** Drives one session through turn and step boundaries. */
var ReactLoopAgent = class {
	loopCtx;
	id;
	options;
	session;
	lifetimeSignal;
	model;
	inbox;
	phase;
	activityDone = Promise.resolve();
	/** The agent-scoped registration boundary; the lifecycle owner unwinds it after the driver exits. */
	scope;
	ctx;
	/** Fused dispatcher, built once in the constructor so hot-path dispatches never allocate. */
	dispatch;
	/** Whether this loop instance has appended its initial/resume request anchor. */
	requestHeaderLogged = false;
	/** Surface generation at attachment or the preceding built request. */
	requestSurfaceGeneration;
	runtimeContext;
	/** Process-local revision of assistant frames for this attached Session. */
	assistantStreamRevision = 0;
	assistantAttemptCounter = 0;
	/** Identities fully frozen by this loop; weak references do not retain replaced history. */
	frozenMessages = /* @__PURE__ */ new WeakSet();
	constructor(loopCtx, id, options, session, projections, lastTurn, lifetimeSignal) {
		this.loopCtx = loopCtx;
		this.id = id;
		this.options = options;
		this.session = session;
		this.lifetimeSignal = lifetimeSignal;
		this.requestSurfaceGeneration = session.surface.contentGeneration;
		this.dispatch = agentEvents(loopCtx, this);
		this.scope = createScope(loopCtx, this);
		this.ctx = this.scope.ctx;
		this.model = new AgentModel(projections.modelSelection, session, options);
		this.inbox = new ReactLoopInbox(projections.inbox, session, this.dispatch);
		this.phase = {
			kind: "idle",
			lastTurn
		};
		this.runtimeContext = new RuntimeContextProjection(this.ctx, session);
	}
	get status() {
		return this.phase.kind === "idle" || this.phase.kind === "maintenance" ? "idle" : "running";
	}
	/** Commit a phase and publish its externally visible status transition. */
	setPhase(next) {
		const previousStatus = this.status;
		this.phase = next;
		const status = this.status;
		if (status !== previousStatus) this.dispatch.emit("agent/status", { status });
	}
	send(message, target, wakeup) {
		const wakingAfterAbort = wakeup && this.phase.kind !== "idle" && this.phase.abort.signal.aborted;
		const resolvedTarget = wakingAfterAbort ? "next-turn" : target;
		this.inbox.splice(resolvedTarget, Infinity, 0, [message]);
		if (wakeup) this.wakeDriver(wakingAfterAbort);
	}
	followup(input) {
		this.send(input, "next-turn", true);
	}
	steer(input) {
		this.send(input, "next-step", true);
	}
	inject(input) {
		this.send(input, "next-step", false);
	}
	cancel(cause, options = {}) {
		try {
			if (!options.keepInbox) this.inbox.clear();
		} finally {
			if (this.phase.kind !== "idle") {
				if (!options.keepInbox) this.phase.wakeRequested = false;
				this.phase.abort.abort(cause);
			}
		}
	}
	runMaintenance(job) {
		if (this.phase.kind !== "idle") throw new Error(`agent "${this.id}" already has active work`);
		const done = Promise.withResolvers();
		const maintenance = {
			kind: "maintenance",
			abort: new AbortController(),
			lastTurn: this.phase.lastTurn,
			wakeRequested: false
		};
		this.setPhase(maintenance);
		this.activityDone = done.promise;
		return (async () => {
			try {
				return await job(maintenance.abort.signal);
			} finally {
				this.setPhase({
					kind: "idle",
					lastTurn: maintenance.lastTurn
				});
				if (abortedCancelCause(maintenance.abort.signal)?.kind !== "disposed" && maintenance.wakeRequested && this.inbox.hasPending) this.wakeDriver();
				done.resolve();
			}
		})();
	}
	/**
	* Start one driver, or latch its wake behind maintenance or an aborted
	* activity. A wake sent while idle always opens its turn boundary, even
	* when its message was cleared; only a latched replay is suppressed when
	* the queue no longer holds the wake.
	* @param wakeAfterAbort - the {@link send} classification, captured before
	*   the inbox insertion so a reentrant cancel cannot reclassify it.
	*/
	wakeDriver(wakeAfterAbort = false) {
		if (this.lifetimeSignal.aborted) return;
		if (this.phase.kind !== "idle") {
			if (abortedCancelCause(this.phase.abort.signal)?.kind !== "disposed" && (this.phase.kind === "maintenance" || wakeAfterAbort)) this.phase.wakeRequested = true;
			return;
		}
		const driver = Promise.withResolvers();
		this.activityDone = driver.promise;
		this.setPhase({
			kind: "running",
			abort: new AbortController(),
			turn: this.phase.lastTurn,
			step: 0,
			wakeRequested: false
		});
		this.loopCtx.agents.withInitiator(this, () => this.kick()).then(driver.resolve, driver.reject);
	}
	async whenIdle() {
		let activity;
		do
			await (activity = this.activityDone);
		while (activity !== this.activityDone);
	}
	/** Report one failure at its live boundary, then preserve it for driver containment. */
	throwError(error) {
		const turn = this.phase.kind === "running" ? this.phase.turn : this.phase.lastTurn;
		const step = this.phase.kind === "running" ? this.phase.step : 0;
		this.dispatch.emit("agent/error", {
			turn,
			step,
			error
		});
		throw error;
	}
	async kick() {
		try {
			while (await this.turn());
		} catch (_error) {} finally {
			/* v8 ignore next -- kick owns a running phase until this driver boundary */
			if (this.phase.kind === "running") {
				const { turn, wakeRequested } = this.phase;
				this.setPhase({
					kind: "idle",
					lastTurn: turn
				});
				if (wakeRequested && this.inbox.hasPending) this.wakeDriver();
			}
		}
	}
	async preStep(target, position) {
		/* v8 ignore next -- private callers establish the running phase before proposing a step */
		if (this.phase.kind !== "running") throw new Error(`agent "${this.id}": pre-step outside running phase`);
		const signal = this.phase.abort.signal;
		const claimed = this.inbox.claim(target, position.turn);
		const selection = this.model.current();
		if (selection === void 0) throw new Error(`agent "${this.id}" has no provider/model: set AgentOptions.provider and AgentOptions.model or record a model selection`);
		const toolStep = ToolStep.capture(this.loopCtx.tools, this);
		const assembly = await this.loopCtx.systemPrompt.assemble({
			...assembleContextFor(this, signal),
			modelSelection: selection,
			toolStep
		});
		signal.throwIfAborted();
		const decision = await this.dispatch.waterfall("agent/pre-step", {
			messages: claimed,
			...position,
			signal,
			modelSelection: selection
		}, () => {
			const sections = renderContextSections(assembly);
			const context = this.runtimeContext.project(sections);
			return Promise.resolve({
				kind: "enter",
				messages: context === void 0 ? claimed : [...claimed, context]
			});
		});
		signal.throwIfAborted();
		if (decision.kind === "reject") return decision;
		return {
			...decision,
			assembly,
			selection,
			toolStep
		};
	}
	/** Open one turn before claiming its first proposed step. */
	async turn() {
		if (this.phase.kind !== "running") this.throwError(/* @__PURE__ */ new Error(`agent "${this.id}": turn without driver reservation`));
		const phase = this.phase;
		const { signal } = phase.abort;
		signal.throwIfAborted();
		const turn = phase.turn + 1;
		try {
			this.session.append("turn/start", { turn });
		} catch (error) {
			this.throwError(error);
		}
		phase.turn = turn;
		let turnEnds = null;
		let target = "next-turn";
		try {
			while (true) {
				signal.throwIfAborted();
				const step = phase.step + 1;
				const decision = await this.preStep(target, {
					turn,
					step
				});
				if (decision.kind === "reject") {
					turnEnds = { kind: "blocked" };
					return false;
				}
				if (turnEnds && decision.messages.length === 0) break;
				if (phase.step === 0 && decision.messages.length === 0) {
					turnEnds = { kind: "completed" };
					return false;
				}
				signal.throwIfAborted();
				this.session.append("step/start", {
					turn,
					step
				});
				phase.step = step;
				const toolRecovery = new ToolCallRecovery();
				const stopRecovery = this.ctx.on("session/event", (session, event) => {
					if (session === this.session) toolRecovery.observe(event);
				});
				try {
					const stepEnd = await this.step(decision);
					if (turnEnds === null || turnEnds.kind !== "max-tokens") turnEnds = stepEnd;
				} catch (error) {
					try {
						for (const event of toolRecovery.results()) this.session.append("tool/result", event.data, {
							surfaceOp: "append",
							...event.sourceEventSeqs === void 0 ? {} : { sourceEventSeqs: event.sourceEventSeqs }
						});
					} catch (recoveryError) {
						throw new AggregateError([error, recoveryError], "Step failed and its pending tool results could not be recorded", { cause: error });
					}
					throw error;
				} finally {
					stopRecovery();
					this.session.append("step/end", {
						turn,
						step
					});
				}
				signal.throwIfAborted();
				if (turnEnds && this.inbox.nextStep.length === 0) {
					await this.dispatch.serial("agent/turn-stopping", {
						turn,
						signal
					});
					signal.throwIfAborted();
				}
				if (turnEnds && this.inbox.nextStep.length === 0) break;
				target = "next-step";
			}
		} catch (error) {
			const cause = abortedCancelCause(signal);
			turnEnds = cause === void 0 ? {
				kind: "error",
				error: error instanceof LlmError ? error.failure : {
					message: errorChain(error),
					code: "UNKNOWN"
				}
			} : {
				kind: "aborted",
				reason: cause
			};
			try {
				this.inbox.returnClaims();
			} catch (returnError) {
				this.throwError(returnError);
			}
			if (cause !== void 0) throw error;
			this.throwError(error);
		} finally {
			try {
				this.session.append("turn/end", {
					turn,
					reason: turnEnds
				});
			} catch (error) {
				this.throwError(error);
			}
		}
		if (!this.inbox.hasPending) return false;
		phase.abort = new AbortController();
		phase.wakeRequested = false;
		phase.step = 0;
		return true;
	}
	async step(decision) {
		/* v8 ignore next -- private callers establish the running phase before executing a step */
		if (this.phase.kind !== "running") throw new Error(`agent "${this.id}": step outside running phase`);
		const { turn, step, abort: { signal } } = this.phase;
		signal.throwIfAborted();
		const { assembly } = decision;
		let firstAttempt = true;
		while (true) {
			const { config, preparedCall } = await this.prepareRequest(turn, step, decision.selection, signal);
			const sections = renderContextSections(this.loopCtx.systemPrompt.refreshContext(assembly, {
				...assembleContextFor(this, signal),
				modelSelection: decision.selection
			}));
			const context = this.runtimeContext.project(sections);
			signal.throwIfAborted();
			const startsRequestSeries = firstAttempt && decision.startsRequestSeries === true;
			let contextAdmitted = false;
			for (const { message, intent } of assembly.systemUpdates(!firstAttempt)) this.session.append("system/message", {
				turn,
				step,
				message
			}, intent);
			if (firstAttempt) for (const message of decision.messages) if (message.source.kind === "runtime-context") {
				if (context !== void 0 && !contextAdmitted) {
					this.session.append("user/message", context, { surfaceOp: "append" });
					contextAdmitted = true;
				}
			} else this.session.append("user/message", message, { surfaceOp: "append" });
			if (context !== void 0 && !contextAdmitted) this.session.append("user/message", context, { surfaceOp: "append" });
			firstAttempt = false;
			const request = this.buildRequest(config, preparedCall, assembly.tools, {
				turn,
				step
			}, startsRequestSeries, signal);
			const live = new AssistantStreamAttempt(this.session.id, ++this.assistantAttemptCounter, () => ++this.assistantStreamRevision, turn, step, (frame) => {
				this.dispatch.emit("agent/assistant-stream", { frame });
			});
			let started = false;
			try {
				const stream = preparedCall?.stream(request) ?? this.loopCtx.llm.stream(request);
				signal.throwIfAborted();
				live.start();
				started = true;
				for await (const chunk of stream) {
					signal.throwIfAborted();
					live.push(chunk);
				}
				signal.throwIfAborted();
			} catch (error) {
				if (!started) throw error;
				try {
					if (signal.aborted) {
						const content = live.interruptedBlocks();
						if (content.length > 0) live.settle("assistant/message", () => this.session.append("assistant/message", {
							turn,
							step,
							message: createAssistantMessage({
								content,
								source: {
									provider: request.provider,
									model: request.model,
									...live.replayState === void 0 ? {} : { replayState: live.replayState }
								}
							}),
							interrupted: true,
							...live.usage === void 0 ? {} : { usage: live.usage },
							stream: live.stream
						}, { surfaceOp: "append" }).seq);
						else live.settle("assistant/attempt", () => this.session.append("assistant/attempt", {
							turn,
							step,
							stream: live.stream
						}).seq);
					} else live.settle("assistant/attempt", () => this.session.append("assistant/attempt", {
						turn,
						step,
						stream: live.stream
					}).seq);
				} catch (settlementError) {
					throw new AggregateError([error, settlementError], "Assistant stream failed and its durable settlement was rejected", { cause: error });
				}
				throw error;
			}
			try {
				const finish = live.finish;
				if (finish.kind === "error" || finish.kind === "aborted") {
					live.settle("assistant/attempt", () => this.session.append("assistant/attempt", {
						turn,
						step,
						stream: live.stream
					}).seq);
					const action = await this.dispatch.waterfall("agent/request-error", {
						turn,
						step,
						provider: request.provider,
						failure: finish.failure,
						retryPolicy: preparedCall?.retryPolicy,
						signal
					}, () => Promise.resolve(void 0));
					signal.throwIfAborted();
					if (action?.kind !== "retry") throw LlmError.fromFailure(finish.failure);
					continue;
				}
				const message = createAssistantMessage({
					content: live.blocks(),
					source: {
						provider: request.provider,
						model: request.model,
						...live.replayState !== void 0 ? { replayState: live.replayState } : {}
					}
				});
				live.settle("assistant/message", () => this.session.append("assistant/message", {
					turn,
					step,
					message,
					...live.usage === void 0 ? {} : { usage: live.usage },
					stream: live.stream
				}, { surfaceOp: "append" }).seq);
				if (finish.kind === "max-tokens") return { kind: "max-tokens" };
				const toolCalls = message.content.filter((block) => block.type === "tool-call");
				if (toolCalls.length === 0) return { kind: "completed" };
				const maxParallelToolCalls = this.loopCtx.agentLoop.config.maxParallelToolCalls.get();
				try {
					const result = await this.loopCtx.tools.execute({
						calls: toolCalls,
						signal,
						agent: this,
						log: {
							turn,
							step
						},
						maxParallelToolCalls,
						toolStep: decision.toolStep
					});
					for (const context of result.additionalContexts) this.inbox.splice("next-step", this.inbox.nextStep.length, 0, [context]);
					return result.concluded ? { kind: "completed" } : null;
				} catch (error) {
					if (!(error instanceof ToolBatchExecutionError)) throw error;
					for (const context of error.partial.additionalContexts) this.inbox.splice("next-step", this.inbox.nextStep.length, 0, [context]);
					throw error.cause;
				}
			} catch (error) {
				if (!live.ended) live.abandon();
				throw error;
			}
		}
	}
	/** Resolve request config for the step's selection and bind its adapter before admitting model-visible input. */
	async prepareRequest(turn, step, selection, signal) {
		const { session } = this;
		const maxTokens = this.options.maxTokens;
		const { provider: _provider, model: _model, reasoningEffort: _effort, ...controls } = this.requestHeaderLogged ? requestProposal(session.requestHeader()) : maxTokens === void 0 ? {} : { maxTokens };
		const seedConfig = deepFreeze(structuredClone({
			...controls,
			...selection
		}));
		const proposedConfig = await this.dispatch.waterfall("agent/request", {
			turn,
			step,
			signal
		}, () => Promise.resolve(seedConfig));
		signal.throwIfAborted();
		if (proposedConfig.provider !== selection.provider || proposedConfig.model !== selection.model) throw new Error(`agent "${this.id}": agent/request proposed "${proposedConfig.provider}/${proposedConfig.model}" after step preparation fixed "${selection.provider}/${selection.model}"; use agent.model.select() before step preparation`);
		if (proposedConfig.reasoningEffort !== selection.reasoningEffort) throw new Error(`agent "${this.id}": agent/request proposed reasoning effort "${proposedConfig.reasoningEffort ?? "adapter default"}" after step preparation fixed "${selection.reasoningEffort ?? "adapter default"}"; use agent.model.select() before step preparation`);
		let config;
		let preparedCall;
		try {
			preparedCall = await this.loopCtx.llm.prepareCall(proposedConfig, signal);
			config = preparedCall.config;
		} catch (error) {
			if (!(error instanceof LlmError) || error.code !== "NO_ADAPTER") throw error;
			config = proposedConfig;
		}
		signal.throwIfAborted();
		return {
			config,
			...preparedCall === void 0 ? {} : { preparedCall }
		};
	}
	/** Log the resolved envelope and derive a frozen request from the admitted surface. */
	buildRequest(config, preparedCall, tools, position, startsRequestSeries, signal) {
		const { session } = this;
		const surfaceGeneration = session.surface.contentGeneration;
		const header = canonicalHeader({
			config,
			...preparedCall === void 0 ? {} : { adapterDefaults: preparedCall.adapterDefaults },
			...tools.length > 0 ? { tools } : {}
		});
		const baseline = this.session.requestHeader();
		const startsSeries = startsRequestSeries || this.requestSurfaceGeneration !== surfaceGeneration;
		let headerSeq;
		if (!this.requestHeaderLogged) {
			headerSeq = this.session.append("request/header", {
				header,
				reason: baseline === void 0 ? "initial" : "resume",
				...startsSeries ? { startsSeries: true } : {}
			}).seq;
			this.requestHeaderLogged = true;
		} else if (baseline === void 0 || !headerEquals(baseline, header)) headerSeq = this.session.append("request/header", {
			header,
			reason: "change",
			...startsSeries ? { startsSeries: true } : {}
		}).seq;
		else if (startsSeries) this.session.append("request/header", {
			header,
			reason: "series"
		});
		if (baseline !== void 0 && headerSeq !== void 0) {
			const previousNames = new Set(baseline.tools?.map((tool) => tool.name));
			const currentNames = new Set(tools.map((tool) => tool.name));
			const additions = tools.filter((tool) => !previousNames.has(tool.name)).map((tool) => ({
				type: "tool-addition",
				toolName: tool.name
			}));
			const removals = (baseline.tools ?? []).filter((tool) => !currentNames.has(tool.name)).map((tool) => ({
				type: "tool-removal",
				toolName: tool.name
			}));
			if (additions.length > 0 || removals.length > 0) session.append("developer/message", {
				...position,
				message: createDeveloperMessage({
					source: { kind: "tool-registry" },
					content: [...additions, ...removals]
				}),
				...additions.length > 0 ? { headerSeq } : {}
			}, { surfaceOp: "append" });
		}
		this.requestSurfaceGeneration = surfaceGeneration;
		const contextWindow = preparedCall?.context?.contextWindow;
		const systemPromptUpdate = preparedCall?.systemPromptUpdate;
		const requestContext = {
			provider: config.provider,
			model: config.model,
			...contextWindow === void 0 ? {} : { contextWindow },
			...systemPromptUpdate === void 0 ? {} : { systemPromptUpdate }
		};
		const previousContext = session.requestContext();
		if (previousContext?.provider !== requestContext.provider || previousContext.model !== requestContext.model || previousContext.contextWindow !== requestContext.contextWindow || previousContext.systemPromptUpdate !== requestContext.systemPromptUpdate) session.append("request/context", requestContext);
		signal.throwIfAborted();
		deepFreeze(header);
		const boundaryMessages = session.deriveMessages();
		for (const message of boundaryMessages) {
			if (this.frozenMessages.has(message)) continue;
			deepFreeze(message);
			this.frozenMessages.add(message);
		}
		Object.freeze(boundaryMessages);
		return markAgentLoopRequest(Object.freeze({
			...header.config,
			messages: boundaryMessages,
			toolHistory: session.toolHistory(),
			...header.tools !== void 0 ? { tools: header.tools } : {},
			sessionId: this.session.id,
			signal
		}));
	}
};
//#endregion
//#region lib/types/index.js
var __addDisposableResource = function(env, value, async) {
	if (value !== null && value !== void 0) {
		if (typeof value !== "object" && typeof value !== "function") throw new TypeError("Object expected.");
		var dispose, inner;
		if (async) {
			if (!Symbol.asyncDispose) throw new TypeError("Symbol.asyncDispose is not defined.");
			dispose = value[Symbol.asyncDispose];
		}
		if (dispose === void 0) {
			if (!Symbol.dispose) throw new TypeError("Symbol.dispose is not defined.");
			dispose = value[Symbol.dispose];
			if (async) inner = dispose;
		}
		if (typeof dispose !== "function") throw new TypeError("Object not disposable.");
		if (inner) dispose = function() {
			try {
				inner.call(this);
			} catch (e) {
				return Promise.reject(e);
			}
		};
		env.stack.push({
			value,
			dispose,
			async
		});
	} else if (async) env.stack.push({ async: true });
	return value;
};
var __disposeResources = (function(SuppressedError) {
	return function(env) {
		function fail(e) {
			env.error = env.hasError ? new SuppressedError(e, env.error, "An error was suppressed during disposal.") : e;
			env.hasError = true;
		}
		var r, s = 0;
		function next() {
			while (r = env.stack.pop()) try {
				if (!r.async && s === 1) return s = 0, env.stack.push(r), Promise.resolve().then(next);
				if (r.dispose) {
					var result = r.dispose.call(r.value);
					if (r.async) return s |= 2, Promise.resolve(result).then(next, function(e) {
						fail(e);
						return next();
					});
				} else s |= 1;
			} catch (e) {
				fail(e);
			}
			if (s === 1) return env.hasError ? Promise.reject(env.error) : Promise.resolve();
			if (env.hasError) throw env.error;
		}
		return next();
	};
})(typeof SuppressedError === "function" ? SuppressedError : function(error, suppressed, message) {
	var e = new Error(message);
	return e.name = "SuppressedError", e.error = error, e.suppressed = suppressed, e;
});
/** Fiber states that cannot own or serve a new lifecycle. */
const INACTIVE_STATES = new Set([
	5,
	4,
	3
]);
/** Re-throw one collected failure as itself, or several as one `AggregateError`. */
function throwCollectedFailures(failures, message) {
	if (failures.length === 1) throw failures[0];
	if (failures.length > 1) throw new AggregateError(failures, message);
}
/** Factory-level ownership: live agent teardowns plus in-flight public create/resume work. */
var FactoryOwnership = class {
	fiber;
	accepting = true;
	teardown = new AbortController();
	liveAgents = /* @__PURE__ */ new Set();
	pendingWrappers = /* @__PURE__ */ new Set();
	constructor(fiber) {
		this.fiber = fiber;
	}
	/** Aborts (reason: `agent loop is not active` error) when factory teardown begins. */
	get signal() {
		return this.teardown.signal;
	}
	isActive() {
		return this.accepting && !INACTIVE_STATES.has(this.fiber.state);
	}
	/** Track one live agent's shared teardown until it has run. */
	track(dispose) {
		this.liveAgents.add(dispose);
		return () => {
			this.liveAgents.delete(dispose);
		};
	}
	/** Join one public create/resume continuation; factory dispose awaits its settlement. */
	trackWrapper(job) {
		const settled = job.then(() => void 0, () => void 0);
		this.pendingWrappers.add(settled);
		const forget = () => {
			this.pendingWrappers.delete(settled);
		};
		settled.then(forget, forget);
	}
	async dispose() {
		this.accepting = false;
		this.teardown.abort(/* @__PURE__ */ new Error("agent loop is not active"));
		const settlements = await Promise.allSettled([...[...this.liveAgents].map((dispose) => dispose()), ...this.pendingWrappers]);
		const failures = [];
		for (const result of settlements) if (result.status === "rejected") failures.push(result.reason);
		throwCollectedFailures(failures, "agent loop disposal failed");
	}
};
/** Await `operation`, or throw the signal's reason as soon as it aborts. */
async function raceAbort(operation, signal, id) {
	const toAbortError = () => signal.reason instanceof Error ? signal.reason : new Error(`agent "${id}" creation aborted`, { cause: signal.reason });
	if (signal.aborted) throw toAbortError();
	const aborted = Promise.withResolvers();
	const listener = () => {
		aborted.reject(toAbortError());
	};
	signal.addEventListener("abort", listener, { once: true });
	try {
		return await Promise.race([Promise.resolve(operation), aborted.promise]);
	} finally {
		signal.removeEventListener("abort", listener);
	}
}
/** Start an abortable operation and release a value that arrives after cancellation. */
async function raceAbortCall(operation, signal, id, releaseAbandoned) {
	if (signal.aborted) throw signal.reason instanceof Error ? signal.reason : new Error(`agent "${id}" creation aborted`, { cause: signal.reason });
	const pending = Promise.resolve().then(operation);
	try {
		return await raceAbort(pending, signal, id);
	} catch (error) {
		if (signal.aborted && releaseAbandoned !== void 0) pending.then(releaseAbandoned, () => void 0);
		throw error;
	}
}
/** Reject an output-token cap that cannot be represented exactly on the request wire. */
function assertAgentOptions(options) {
	if (options.maxTokens !== void 0 && (!Number.isSafeInteger(options.maxTokens) || options.maxTokens <= 0)) throw new TypeError("agent maxTokens must be a positive safe integer");
}
const profileConfig = z.object({
	maxParallelToolCalls: z.number().step(1).min(1).default(DEFAULT_MAX_PARALLEL_TOOL_CALLS).volatile(),
	agents: z.any().description("Deprecated and ignored. Create and resume Agents through ctx.agents.")
});
/** Concrete agent driver service that registers its creation factory on `ctx.agents`. */
var AgentLoop = class extends Service {
	static inject = [
		"agents",
		"sessions",
		"llm",
		"tools",
		"systemPrompt",
		"sessionProjections",
		"sessionData"
	];
	/** Runtime schema for the parallel-call budget and the deprecated startup configuration. */
	static Config = profileConfig;
	/** Validated configuration owned by the agent-loop service. */
	config;
	ownership;
	/** Plain holder prevents Cordis from re-tracing the factory's dependency context through a caller shadow. */
	runtime;
	/** Plain factory registered on `ctx.agents`; delegates to the loop's private creation paths. */
	factory = {
		createAgent: (ownerCtx, options) => this.createAgent(ownerCtx, options),
		resume: (ownerCtx, options) => this.resume(ownerCtx, options),
		createFromData: (ownerCtx, data, options) => this.createFromData(ownerCtx, data, options)
	};
	modelProjectionHandle;
	inboxProjectionHandle;
	constructor(ctx, { agents, maxParallelToolCalls }) {
		super(ctx, "agentLoop");
		if (agents && (!Array.isArray(agents) || agents.length > 0)) ctx.logger.warn("agent-loop.agents is deprecated and ignored. Create and resume Agents through ctx.agents.");
		this.config = { maxParallelToolCalls };
		this.ownership = new FactoryOwnership(ctx.fiber);
		this.runtime = { ctx };
	}
	async [Service.init]() {
		const ctx = this.runtime.ctx;
		const ownership = this.ownership;
		ctx.effect(() => () => ownership.dispose(), "agentLoop.transactions()");
		this.modelProjectionHandle = await ctx.sessionProjections.register(modelSelectionProjectionDefinition);
		this.inboxProjectionHandle = await ctx.sessionProjections.register(inboxProjectionDefinition);
		ctx.effect(() => ctx.agents.setFactory(this.factory), "agentLoop.setFactory()");
		ctx.systemPrompt.variable("provider", (context) => context.modelSelection?.provider ?? context.agent?.options.provider);
		ctx.systemPrompt.variable("model", (context) => context.modelSelection?.model ?? context.agent?.options.model);
	}
	/**
	* Own initialization and teardown from an acquired Session to a published Agent.
	* Registers factory teardown and caller cancellation before constructing the scope.
	* Failed initialization drains cleanup while retaining stored events and inbox input.
	* @param ownerCtx - caller context that owns the Agent lifecycle.
	* @param options - acquired Session and its data, loop options, start source, setup, and cancellation.
	* @returns the initialized Agent and its shared disposer.
	*/
	async initializeAgent(ownerCtx, options) {
		const { session, agentOptions, source, data, setup, signal: callerSignal } = options;
		const id = session.id;
		const loopCtx = this.runtime.ctx;
		const abort = new AbortController();
		const onCallerAbort = () => {
			abort.abort(callerSignal?.reason instanceof Error ? callerSignal.reason : new Error(`agent "${id}" creation aborted`, { cause: callerSignal?.reason }));
		};
		const onFactoryTeardown = () => {
			abort.abort(this.ownership.signal.reason);
		};
		callerSignal?.addEventListener("abort", onCallerAbort, { once: true });
		this.ownership.signal.addEventListener("abort", onFactoryTeardown, { once: true });
		let machine;
		let detachSession;
		let detachAgent;
		let disposing;
		let publication;
		let ready = false;
		const machineReady = Promise.withResolvers();
		const teardown = () => disposing ??= (async () => {
			abort.abort(/* @__PURE__ */ new Error(this.ownership.isActive() ? `agent "${id}" lifecycle disposed` : "agent loop is not active"));
			callerSignal?.removeEventListener("abort", onCallerAbort);
			this.ownership.signal.removeEventListener("abort", onFactoryTeardown);
			const failures = [];
			try {
				if (publication !== void 0) await publication.promise;
				/* v8 ignore next -- Cordis effect teardown waits for synchronous setup before observing the machine slot. */
				if (machine === void 0) await machineReady.promise;
				/* v8 ignore next -- setup failure untracks this disposer before resolving without a machine. */
				if (machine !== void 0) {
					try {
						machine.cancel({ kind: "disposed" }, { keepInbox: !ready });
					} catch (error) {
						failures.push(error);
					}
					await machine.whenIdle();
				}
			} catch (error) {
				failures.push(error);
			}
			try {
				await machine?.scope.dispose();
			} catch (error) {
				failures.push(error);
			}
			try {
				await data.close();
			} catch (error) {
				failures.push(error);
			}
			try {
				detachAgent?.();
				detachSession?.();
			} finally {
				untrack();
			}
			throwCollectedFailures(failures, `agent "${id}" disposal failed`);
		})();
		let unfollowScope;
		let unfollowOwner;
		const dispose = async () => {
			try {
				await teardown();
			} finally {
				await Promise.all([unfollowOwner(), unfollowScope?.()]);
			}
		};
		const untrack = this.ownership.track(dispose);
		try {
			assertAgentOptions(agentOptions);
			ownerCtx.fiber.assertActive();
			/* v8 ignore next -- unreachable backstop for factory ownership */
			if (!this.ownership.isActive()) throw new Error("agent loop is not active");
			if (callerSignal?.aborted) throw callerSignal.reason instanceof Error ? callerSignal.reason : new Error(`agent "${id}" creation aborted`, { cause: callerSignal.reason });
			const lastTurn = loopCtx.agents.turnBoundaryOf(session).lastTurn;
			const projections = {
				modelSelection: this.modelProjectionHandle.readerFor(session),
				inbox: this.inboxProjectionHandle.readerFor(session)
			};
			unfollowOwner = ownerCtx.effect(function* () {
				const created = machine = new ReactLoopAgent(loopCtx, id, agentOptions, session, projections, lastTurn, abort.signal);
				machineReady.resolve();
				if (!INACTIVE_STATES.has(loopCtx.fiber.state)) unfollowScope = loopCtx.effect(function* () {
					yield created.scope.rawDispose;
					yield () => teardown();
				}, `agentLoop.scope(${id})`);
				yield async () => {
					abort.abort(/* @__PURE__ */ new Error(`agent "${id}" setup aborted: owner disposed during setup`));
					try {
						await teardown();
					} finally {
						await unfollowScope?.();
					}
				};
			}, `agentLoop.lifecycle(${id})`);
		} catch (error) {
			machineReady.resolve();
			untrack();
			callerSignal?.removeEventListener("abort", onCallerAbort);
			this.ownership.signal.removeEventListener("abort", onFactoryTeardown);
			await data.close().catch((_closeError) => {});
			throw error;
		}
		const assertLive = () => {
			if (!abort.signal.aborted) return;
			/* v8 ignore next -- unreachable String() arm, see above */
			throw abort.signal.reason instanceof Error ? abort.signal.reason : new Error(String(abort.signal.reason));
		};
		try {
			/* v8 ignore next -- a synchronous effect exhausts the generator before returning */
			if (machine === void 0) throw new Error(`agent "${id}" lifecycle did not construct its driver`);
			const agent = machine;
			assertLive();
			return await agent.runMaintenance(async () => {
				publication = Promise.withResolvers();
				try {
					assertLive();
					await this.appendUnstoredSuffix(data);
					assertLive();
					detachSession = agent.ctx.sessions.enter(session);
					agent.ctx.sessions.announce(session);
					assertLive();
					agent.inbox.restoreInterrupted();
					assertLive();
					const setupCommit = await raceAbort(setup?.(agent.ctx, agent), abort.signal, id);
					assertLive();
					setupCommit?.commit();
					assertLive();
					detachAgent = loopCtx.agents.enter(agent);
					await loopCtx.agents.announce(agent, source, abort.signal);
					assertLive();
					ready = true;
					callerSignal?.removeEventListener("abort", onCallerAbort);
					return {
						agent,
						dispose
					};
				} catch (error) {
					agent.cancel({ kind: "disposed" }, { keepInbox: true });
					throw error;
				} finally {
					publication.resolve();
					publication = void 0;
				}
			});
		} catch (error) {
			await dispose().catch((_disposeError) => {});
			throw error;
		}
	}
	/**
	* Create an agent and session under one caller-supplied identity, owned by
	* the accessing fiber. Delegates to `ctx.agents.create()`. When a persistence
	* backend is mounted, the session's durable identity and any seed are stored
	* before publication.
	* @param id - shared agent/session identity.
	* @param options - concrete loop options.
	* @param meta - optional fresh-session workspace metadata.
	* @returns the published running agent.
	*/
	async create(id, options = {}, meta = {}) {
		return (await this.ctx.agents.create({
			sessionId: id,
			agentOptions: options,
			meta
		})).agent;
	}
	/**
	* Create a fresh session's data, which takes write ownership when persistence is mounted.
	* The constructor seed is stored before Session store entry. Setup then
	* appends through the live event feed; creation failure retains any events
	* already written to the handle.
	* @param id - the new session's identity.
	* @param meta - optional storage metadata folded into the new header.
	* @param options - seed, inherited cut, fork parent (whose log is stored at creation), and cancellation.
	* @returns the owned data.
	*/
	createStoredSession(id, meta, options = {}) {
		return this.runtime.ctx.sessionData.create(id, meta, options);
	}
	/**
	* Durably store the session events appended since the data's last write.
	* @param data - the session's owned data.
	*/
	async appendUnstoredSuffix(data) {
		await data.flush();
	}
	/**
	* Create an owned agent on a caller-supplied session id.
	* @param ownerCtx - caller context that structurally owns the lifecycle.
	* @param options - identities, optional live parent, session seed/metadata, loop options, setup, and cancellation.
	* @returns the published handle.
	*/
	async createAgent(ownerCtx, options) {
		const sessionId = options.sessionId;
		const meta = options.meta === void 0 ? void 0 : { ...options.meta };
		const published = (async () => {
			const env_1 = {
				stack: [],
				error: void 0,
				hasError: false
			};
			try {
				const data = options.signal === void 0 ? await this.createStoredSession(sessionId, meta, options) : await raceAbortCall(() => this.createStoredSession(sessionId, meta, options), options.signal, sessionId, (abandoned) => {
					abandoned.close().catch(() => {});
				});
				let session;
				try {
					session = this.runtime.ctx.sessions.prepare(data, { mode: "create" });
				} catch (error) {
					await data.close().catch(() => {});
					throw error;
				}
				const preparation = __addDisposableResource(env_1, SessionPreparation.create(session), false);
				return await this.initializeAgent(ownerCtx, {
					session: preparation.session,
					data,
					agentOptions: options.agentOptions ?? {},
					setup: options.setup,
					signal: options.signal,
					source: "startup"
				});
			} catch (e_1) {
				env_1.error = e_1;
				env_1.hasError = true;
			} finally {
				__disposeResources(env_1);
			}
		})();
		this.ownership.trackWrapper(published);
		return published;
	}
	/**
	* Create an owned agent on writable data handed over by the caller.
	* @param ownerCtx - caller context that structurally owns the lifecycle.
	* @param data - writable data that no Session was constructed from; closed on failure and at teardown.
	* @param options - mode, loop options, setup, and cancellation.
	* @returns the published handle.
	*/
	async createFromData(ownerCtx, data, options) {
		const published = (async () => {
			const env_2 = {
				stack: [],
				error: void 0,
				hasError: false
			};
			try {
				let session;
				try {
					session = this.runtime.ctx.sessions.prepare(data, { mode: options.mode });
					if (options.mode === "restore" && options.signal?.aborted !== true) await this.appendUnstoredSuffix(data);
				} catch (error) {
					await data.close().catch(() => {});
					throw error;
				}
				const preparation = __addDisposableResource(env_2, SessionPreparation.create(session), false);
				return await this.initializeAgent(ownerCtx, {
					session: preparation.session,
					data,
					agentOptions: options.agentOptions ?? {},
					setup: options.setup,
					signal: options.signal,
					source: options.mode === "create" ? "startup" : "resume"
				});
			} catch (e_2) {
				env_2.error = e_2;
				env_2.hasError = true;
			} finally {
				__disposeResources(env_2);
			}
		})();
		this.ownership.trackWrapper(published);
		return published;
	}
	/**
	* Resume an owned agent from the configured persistence service.
	* @param ownerCtx - caller context that owns load, setup, and the live lifecycle.
	* @param options - persisted identity, optional live parent, loop options, setup, and cancellation.
	* @returns the published handle.
	*/
	async resume(ownerCtx, options) {
		if (this.runtime.ctx.get("sessionPersistence") === void 0) throw new Error("cannot resume: session persistence is not configured (load a dsh-session-persistence backend)");
		return this.resumeWith(ownerCtx, options);
	}
	/** Resume through the SessionData service after the caller has found a mounted persistence backend. */
	resumeWith(ownerCtx, options) {
		const id = options.resumeSessionId;
		const published = (async () => {
			const ownerAbort = new AbortController();
			const unfollowOwner = ownerCtx.effect(() => () => {
				ownerAbort.abort(/* @__PURE__ */ new Error(`agent "${id}" setup aborted: owner disposed during setup`));
			}, `agentLoop.resume-load(${id})`);
			const fused = AbortSignal.any([
				...options.signal === void 0 ? [] : [options.signal],
				ownerAbort.signal,
				this.ownership.signal
			]);
			let data;
			let preparation;
			try {
				try {
					data = await raceAbortCall(() => this.runtime.ctx.sessionData.open(id, {
						mode: "write",
						signal: fused
					}), fused, id, (abandoned) => {
						abandoned.close();
					});
					preparation = SessionPreparation.create(this.runtime.ctx.sessions.prepare(data, { mode: "restore" }));
					await this.appendUnstoredSuffix(data);
				} finally {
					await unfollowOwner();
				}
				ownerCtx.fiber.assertActive();
				if (!this.ownership.isActive()) throw new Error("agent loop is not active");
				const owned = data;
				data = void 0;
				return await this.initializeAgent(ownerCtx, {
					session: preparation.session,
					data: owned,
					agentOptions: options.agentOptions ?? {},
					setup: options.setup,
					signal: options.signal,
					source: "resume"
				});
			} finally {
				preparation?.[Symbol.dispose]();
				await data?.close().catch(() => {});
			}
		})();
		this.ownership.trackWrapper(published);
		return published;
	}
};
//#endregion
export { AgentLoop, AgentLoop as default, DEFAULT_MAX_PARALLEL_TOOL_CALLS };
