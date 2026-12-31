import { Service } from "@deepseek-ai/cordis";
import { deepFreeze, snapshotJsonValue } from "@deepseek-ai/dsh-util-values";
import { scopeOf, scopeTarget } from "@deepseek-ai/dsh-scope";
import { HarnessError } from "@deepseek-ai/dsh-error";
import { MESSAGE_PROJECTION_EVENT_TYPES, SessionLogOffset, SessionSeq, assertSourceEventReferences, checkSessionLog, deriveEventMessage, needsInheritedSeedMarker, validateSessionEventData, validateSurfaceMetadata } from "@deepseek-ai/dsh-session";
import { SESSION_STATE_UNREGISTERED } from "@deepseek-ai/dsh-session-data";
import { callConfigEquals } from "@deepseek-ai/dsh-llm";
//#region lib/types/surface.js
/**
* The surface fold: replays `surfaceOp` markers and message projections over a
* session event log, as one complete pass ({@link foldSurface}) or
* incrementally behind `session.surface` ({@link SurfaceManager}).
*
* @module @deepseek-ai/dsh-session-store/surface
*/
/** Whether a payload field is a JSON object rather than an array or scalar. */
function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
/** Create an empty surface fold state. */
function createFoldState() {
	return {
		nodes: [],
		replaceGeneration: 0,
		contentGeneration: 0,
		projectedMessages: /* @__PURE__ */ new Map(),
		projections: /* @__PURE__ */ new Set()
	};
}
/** Resolve tool additions against their immutable historical request header. */
function assertDeveloperHeader(event, read) {
	if (event.type !== "developer/message") return;
	validateSessionEventData(event, `developer/message at seq ${event.seq}`);
	if (event.data.headerSeq === void 0) return;
	const headerSeq = event.data.headerSeq;
	const headerEvent = read(headerSeq);
	if (headerSeq >= event.seq || headerEvent?.type !== "request/header") throw new Error("developer/message headerSeq must reference an earlier request/header");
	for (const block of event.data.message.content) {
		if (block.type !== "tool-addition") continue;
		const definitions = headerEvent.data.header.tools?.filter((tool) => tool.name === block.toolName) ?? [];
		if (definitions.length !== 1) throw new Error(`developer/message tool-addition "${block.toolName}" must name exactly one tool in headerSeq ${headerSeq}`);
		const definition = definitions[0];
		if (typeof definition.description !== "string" || !isRecord(definition.parameters)) throw new Error(`developer/message tool-addition "${block.toolName}" requires a complete tool definition in headerSeq ${headerSeq}`);
		if (Object.hasOwn(definition, "deferLoading") && definition.deferLoading !== true) throw new Error("developer/message referenced tool deferLoading must be true when present");
	}
}
/** Locate one replacement range without mutating the current fold state. */
function replacementRange(state, op) {
	const startIdx = state.nodes.indexOf(op.startSeq);
	if (startIdx === -1) throw new Error(`surface replace: start seq ${op.startSeq} not found in surface`);
	const endIdx = state.nodes.indexOf(op.endSeq);
	if (endIdx === -1) throw new Error(`surface replace: end seq ${op.endSeq} not found in surface`);
	if (startIdx > endIdx) throw new Error(`surface replace: start seq ${op.startSeq} (index ${startIdx}) is after end seq ${op.endSeq} (index ${endIdx})`);
	return {
		startIdx,
		endIdx,
		shadowedSeqs: state.nodes.slice(startIdx, endIdx + 1)
	};
}
/**
* Deep structural equality over the session-event JSON value domain
* (null/boolean/number/string, arrays, plain objects). Replaces
* `node:util`'s isDeepStrictEqual to keep this module browser-safe.
*/
function isDeepEqualJson(a, b) {
	if (a === b) return true;
	if (Array.isArray(a) || Array.isArray(b)) {
		if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
		return a.every((item, i) => isDeepEqualJson(item, b[i]));
	}
	if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
	const aKeys = Object.keys(a);
	const bRecord = b;
	if (aKeys.length !== Object.keys(b).length) return false;
	return aKeys.every((key) => Object.hasOwn(b, key) && isDeepEqualJson(a[key], bRecord[key]));
}
/** Restrict a tool-result replacement to one current result's content. */
function assertToolResultRewrite(event, shadowedSeqs, read) {
	if (event.type !== "tool/result") return;
	if (shadowedSeqs.length !== 1) throw new Error("tool/result surface replacement must rewrite exactly one current node");
	for (const originalSeq of shadowedSeqs) {
		const original = read(originalSeq);
		if (original?.type !== "tool/result") throw new Error("tool/result surface replacement must target a current tool/result");
		const originalRest = { ...original.data };
		const replacementRest = { ...event.data };
		originalRest["message"] = {
			...original.data.message,
			content: null
		};
		replacementRest["message"] = {
			...event.data.message,
			content: null
		};
		if (!isDeepEqualJson(originalRest, replacementRest)) throw new Error("tool/result surface replacement may change only content");
	}
}
/**
* Protect the system prompt at surface node 0. A replacement covering node 0
* while that node is a `system/message` must itself be a `system/message` over
* exactly that node; later system nodes carry no protection and a compaction
* range may shadow them.
*/
function assertSystemHeadRewrite(event, state, startIdx, shadowedSeqs, read) {
	if (startIdx !== 0) return;
	if (read(state.nodes[0])?.type !== "system/message") return;
	if (event.type !== "system/message" || shadowedSeqs.length !== 1) throw new Error("surface replace: node 0 holds the system prompt and may be rewritten only by a system/message over exactly that node");
}
/** Validate one event at its replay boundary and prepare its atomic fold transition. */
function planSurfaceEvent(state, event, expectedSeq, events, baseSeq, projections, candidates) {
	if (event.seq !== expectedSeq) throw new Error(`session event seq ${event.seq} is not contiguous; expected ${expectedSeq}`);
	const surfaceOp = validateSurfaceMetadata(event);
	const read = (seq) => {
		const index = seq - baseSeq;
		return index < events.length ? events[index] : candidates?.[index - events.length];
	};
	assertDeveloperHeader(event, read);
	const projection = projections.find((item) => item.type === event.type);
	if (projection !== void 0) {
		let projectionEvents;
		return {
			kind: "project",
			projection,
			messages: projection.project(event, {
				nodes: state.nodes,
				get events() {
					return candidates === void 0 ? events : projectionEvents ??= [...events, ...candidates];
				},
				baseSeq,
				messages: state.projectedMessages
			})
		};
	}
	if (MESSAGE_PROJECTION_EVENT_TYPES.has(event.type)) throw new Error(`session event "${event.type}" requires a message projection; load its owning plugin or supply its projection definition`);
	if (surfaceOp === void 0) return;
	if (surfaceOp === "append") return {
		kind: "append",
		seq: event.seq
	};
	const range = replacementRange(state, surfaceOp);
	assertSourceEventReferences(event, range.shadowedSeqs);
	assertToolResultRewrite(event, range.shadowedSeqs, read);
	assertSystemHeadRewrite(event, state, range.startIdx, range.shadowedSeqs, read);
	return {
		kind: "replace",
		seq: event.seq,
		start: surfaceOp.startSeq,
		end: surfaceOp.endSeq,
		...range
	};
}
/** Apply one event and return replacement metadata only when one occurred. */
function applySurfaceEvent(state, event, expectedSeq, events, baseSeq, projections) {
	return applySurfacePlan(state, planSurfaceEvent(state, event, expectedSeq, events, baseSeq, projections));
}
/** Commit one previously validated surface transition. */
function applySurfacePlan(state, plan) {
	if (plan?.kind === "append") state.nodes.push(plan.seq);
	else if (plan?.kind === "replace") {
		state.nodes.splice(plan.startIdx, plan.endIdx - plan.startIdx + 1, plan.seq);
		state.replaceGeneration += 1;
		state.contentGeneration += 1;
	} else if (plan?.kind === "project") {
		for (const [seq, message] of plan.messages) state.projectedMessages.set(seq, message);
		state.projections.add(plan.projection);
		state.contentGeneration += 1;
	}
	if (plan?.kind !== "replace") return;
	return {
		seq: plan.seq,
		start: plan.start,
		end: plan.end,
		shadowedSeqs: plan.shadowedSeqs
	};
}
/**
* Replay a complete session log through the canonical surface fold.
* @param events - session events in contiguous seq order.
* @param projections - pure interpreters for plugin-owned message changes; required definitions must be supplied.
* @returns detached current sequences and replacement history.
* @throws when an interpreter is missing or an event violates its projection, surface metadata, source attribution, or replacement rules.
*/
function foldSurface(events, projections = []) {
	const state = createFoldState();
	const replacements = [];
	for (const [index, event] of events.entries()) {
		const replacement = applySurfaceEvent(state, event, SessionSeq(index), events, SessionLogOffset(0), projections);
		if (replacement !== void 0) replacements.push(replacement);
	}
	return {
		nodes: [...state.nodes],
		replacements,
		projectedMessages: new Map(state.projectedMessages)
	};
}
/** Incremental ordered surface view and append-boundary validator. */
var SurfaceManager = class {
	log;
	baseSeq;
	projections;
	/** Shared transition state; replacement history is not retained. */
	_state = createFoldState();
	/** Last processed absolute seq. */
	_lastProcessedSeq;
	/** Candidate already validated by `validateNext`, pending exact log admission. */
	_pendingPlan;
	/**
	* @param log - Contiguous complete log or loaded event window.
	* @param baseSeq - Absolute sequence of the window's first event.
	* @param projections - live borrowed definitions; removing a used definition invalidates further reads.
	*/
	constructor(log, baseSeq = SessionLogOffset(0), projections = []) {
		this.log = log;
		this.baseSeq = baseSeq;
		this.projections = projections;
		this._lastProcessedSeq = baseSeq === 0 ? -1 : SessionSeq(baseSeq - 1);
	}
	/**
	* Validate the next candidate without mutating the committed surface.
	* @param event - candidate event that has not entered the log yet.
	*/
	validateNext(event) {
		this._assertProjections();
		if (this._lastProcessedSeq < this.baseSeq + this.log.length - 1) this._processDelta();
		const expectedSeq = SessionSeq(this.baseSeq + this.log.length);
		this._pendingPlan = {
			event,
			expectedSeq,
			plan: planSurfaceEvent(this._state, event, expectedSeq, this.log, this.baseSeq, this.projections)
		};
	}
	/**
	* Validate consecutive candidates against an isolated surface fold.
	* @param events - candidates immediately following the committed log.
	* @returns a callback adopting the validated fold after all candidates enter the log.
	*/
	prepareBatch(events) {
		this._assertProjections();
		if (this._lastProcessedSeq < this.baseSeq + this.log.length - 1) this._processDelta();
		const lastProcessedSeq = SessionSeq(this.baseSeq + this.log.length + events.length - 1);
		if (events.every((event) => (event.surfaceOp === void 0 || event.surfaceOp === "append") && !this.projections.some((projection) => projection.type === event.type))) {
			const plans = events.map((event, index) => planSurfaceEvent(this._state, event, SessionSeq(this.baseSeq + this.log.length + index), this.log, this.baseSeq, this.projections, events));
			return () => {
				for (const plan of plans) applySurfacePlan(this._state, plan);
				this._lastProcessedSeq = lastProcessedSeq;
				this._pendingPlan = void 0;
			};
		}
		const state = {
			...this._state,
			nodes: [...this._state.nodes],
			projectedMessages: new Map(this._state.projectedMessages),
			projections: new Set(this._state.projections)
		};
		const plans = events.map((event, index) => {
			const plan = planSurfaceEvent(state, event, SessionSeq(this.baseSeq + this.log.length + index), this.log, this.baseSeq, this.projections, events);
			applySurfacePlan(state, plan);
			return plan;
		});
		return () => {
			for (const plan of plans) applySurfacePlan(this._state, plan);
			this._lastProcessedSeq = lastProcessedSeq;
			this._pendingPlan = void 0;
		};
	}
	/** Monotonic count of folded positional replacements. */
	get replaceGeneration() {
		this._assertProjections();
		if (this._lastProcessedSeq < this.baseSeq + this.log.length - 1) this._processDelta();
		return this._state.replaceGeneration;
	}
	/** Monotonic count of committed changes to existing model-visible content. */
	get contentGeneration() {
		this._assertProjections();
		if (this._lastProcessedSeq < this.baseSeq + this.log.length - 1) this._processDelta();
		return this._state.contentGeneration;
	}
	/**
	* Project one message with every committed message projection applied.
	* @param event - message-producing or log-only event.
	* @returns its immutable projected message, or null when it produces none.
	*/
	deriveEventMessage(event) {
		this._assertProjections();
		if (this._lastProcessedSeq < this.baseSeq + this.log.length - 1) this._processDelta();
		return deriveEventMessage(event, this._state.projectedMessages);
	}
	/** Surface event sequences in model-visible order. */
	get nodes() {
		this._assertProjections();
		if (this._lastProcessedSeq < this.baseSeq + this.log.length - 1) this._processDelta();
		return this._state.nodes;
	}
	/** System nodes in surface order, including nodes whose content array is empty; scans current nodes on each read. */
	get systemNodes() {
		const systems = [];
		for (const seq of this.nodes) {
			const event = this.log[seq - this.baseSeq];
			if (event?.type === "system/message") systems.push({
				seq,
				isEmpty: event.data.message.content.length === 0
			});
		}
		return systems;
	}
	/** Fold events appended since the previous access. */
	_processDelta() {
		const tailSeq = this.baseSeq + this.log.length - 1;
		for (let seq = this._lastProcessedSeq + 1; seq <= tailSeq; seq++) {
			const index = seq - this.baseSeq;
			const event = this.log[index];
			const pending = this._pendingPlan;
			if (pending?.event === event && pending.expectedSeq === seq) applySurfacePlan(this._state, pending.plan);
			else applySurfaceEvent(this._state, event, SessionSeq(seq), this.log, this.baseSeq, this.projections);
			if (pending !== void 0 && pending.expectedSeq <= seq) this._pendingPlan = void 0;
			this._lastProcessedSeq = SessionSeq(seq);
		}
	}
	/** Cached messages cannot outlive the definitions that interpreted their log. */
	_assertProjections() {
		const candidate = this._pendingPlan;
		const pending = candidate !== void 0 && this.log[candidate.expectedSeq - this.baseSeq] === candidate.event ? candidate.plan : void 0;
		const required = pending?.kind === "project" ? [...this._state.projections, pending.projection] : this._state.projections;
		for (const projection of required) if (!this.projections.includes(projection)) throw new Error(`session message projection "${projection.type}" was removed or replaced; restore the session with its owning plugin`);
	}
};
//#endregion
//#region lib/types/request-header.js
/**
* Request-header reconstruction utilities over full `request/header` session
* events. Anyone holding a session log reconstructs the {@link EpochHeader}
* any request was built under by taking the latest canonical snapshot; the
* loop uses the same equality helper to avoid logging unchanged headers. The
* route metadata of `request/context` events is reconstructed the same way.
*
* @module @deepseek-ai/dsh-session-store/request-header
*/
/**
* Normalize a header to canonical form: an empty tool list becomes an absent
* field, matching how requests are built. Logging, folding, and comparison use
* this one representation.
* @param header - the header to normalize (not mutated).
* @returns the canonical header.
*/
function canonicalHeader(header) {
	const adapterDefaults = header.adapterDefaults;
	return {
		config: header.config,
		...adapterDefaults?.reasoningEffort === true || adapterDefaults?.maxTokens === true ? { adapterDefaults } : {},
		...header.tools !== void 0 && header.tools.length > 0 ? { tools: header.tools } : {}
	};
}
/** Canonical JSON equality for tool schemas assembled through the same path. */
function sameSchema(a, b) {
	return JSON.stringify(a) === JSON.stringify(b);
}
/**
* Field-wise equality over canonical headers. Tool schemas compare in order.
* @param a - one canonical header.
* @param b - the other.
* @returns whether config, adapter defaults, and tools all match.
*/
function headerEquals(a, b) {
	if (!callConfigEquals(a.config, b.config) || a.adapterDefaults?.reasoningEffort !== b.adapterDefaults?.reasoningEffort || a.adapterDefaults?.maxTokens !== b.adapterDefaults?.maxTokens) return false;
	const at = a.tools ?? [];
	const bt = b.tools ?? [];
	return at.length === bt.length && at.every((tool, i) => sameSchema(tool, bt[i]));
}
/** Request-header transition: a `request/header` event yields its canonical header; any other event returns `state` itself. */
function applyRequestHeader(state, event) {
	return event.type === "request/header" ? canonicalHeader(event.data.header) : state;
}
/** Request-context transition: a `request/context` event yields a copy of its route metadata; any other event returns `state` itself. */
function applyRequestContext(state, event) {
	return event.type === "request/context" ? { ...event.data } : state;
}
/**
* State definition that `Session.requestHeader()` reads: the canonical
* {@link EpochHeader} of the latest `request/header` event, or `null` before
* the first one.
*/
const requestHeaderStateDefinition = {
	key: "requestHeader",
	init: () => null,
	apply: applyRequestHeader
};
/**
* State definition that `Session.requestContext()` reads: a copy of the latest
* `request/context` event's route metadata, or `null` before the first one.
*/
const requestContextStateDefinition = {
	key: "requestContext",
	init: () => null,
	apply: applyRequestContext
};
//#endregion
//#region lib/types/tool-history.js
/**
* Capability-independent tool history for request projection: the tool
* declarations in force for a Session and the developer-message updates that
* record historical additions. `Session.toolHistory()` reads the `toolHistory`
* state the Store registers on `sessionData` ({@link toolHistoryStateDefinition})
* and asks {@link snapshotToolHistory} for the snapshot.
*
* States are plain data that survives `JSON.stringify` and `JSON.parse`
* unchanged. Each distinct tool definition is kept once in `pool`; every other
* field refers to a definition by its index in that array. `advanceToolHistory`
* forks a plain copy of a state and `transitions.apply` updates that copy in
* place; freezing the snapshot belongs to the reader.
*
* @module @deepseek-ai/dsh-session-store/tool-history
*/
/**
* Read a committed header by sequence number.
* @param head - newest node of the header chain.
* @param seq - sequence number the developer message referenced.
* @returns the header's node, or undefined when no committed header has that sequence number.
*/
function headerAt(head, seq) {
	for (let node = head; node !== void 0 && node.seq >= seq; node = node.prev) if (node.seq === seq) return node;
}
/** Content indexes of pool arrays, built on first use. A cache only: losing it costs time, never behavior. */
const poolIndexes = /* @__PURE__ */ new WeakMap();
/**
* Get the content index of a pool, deriving it from the definitions when absent.
* @param pool - a state's pool.
* @returns the JSON text of each pooled definition and the text-to-index lookup.
*/
function indexOfPool(pool) {
	let index = poolIndexes.get(pool);
	if (index === void 0) {
		const texts = pool.map((tool) => JSON.stringify(tool));
		index = {
			texts,
			ids: new Map(texts.map((text, id) => [text, id]))
		};
		poolIndexes.set(pool, index);
	}
	return index;
}
/**
* Store definitions that are not in the pool yet and return the pool indexes of the whole list.
* @param pool - the pool before this header.
* @param tools - definitions declared by the header, in declaration order.
* @returns the pool, extended if a definition is new; one index and one JSON text per declared tool.
*/
function internTools(pool, tools) {
	let index = indexOfPool(pool);
	let extended;
	const texts = [];
	const ids = tools.map((tool) => {
		const text = JSON.stringify(tool);
		texts.push(text);
		let id = index.ids.get(text);
		if (id === void 0) {
			id = (extended ?? pool).length;
			extended ??= [...pool];
			extended.push(tool);
			index = {
				texts: [...index.texts, text],
				ids: new Map(index.ids).set(text, id)
			};
			poolIndexes.set(extended, index);
		}
		return id;
	});
	return {
		pool: extended ?? pool,
		ids,
		texts
	};
}
/**
* Create an empty name-to-index record without a prototype, so any tool name is a plain key.
* @returns the record.
*/
function emptyDeclarations() {
	return Object.create(null);
}
/**
* Copy a declarations record before a transition adds to it.
* @param declared - the record published by the previous state.
* @returns a new record with the same entries.
*/
function copyDeclarations(declared) {
	return Object.assign(emptyDeclarations(), declared);
}
/**
* Record which pool definition each declared tool name currently means.
* @param tools - declared definitions in order; a repeated name keeps its last declaration.
* @param ids - pool indexes of `tools`, one per entry.
* @returns a name-to-index record without a prototype.
*/
function declarationsOf(tools, ids) {
	const declared = emptyDeclarations();
	tools.forEach((tool, position) => {
		declared[tool.name] = ids[position];
	});
	return declared;
}
/**
* Read one pooled definition by index.
* @param pool - a state's pool.
* @param id - an index produced by interning.
* @returns the definition stored at that index.
*/
function definitionAt(pool, id) {
	const tool = pool[id];
	/* v8 ignore next -- indexes come from interning the same pool. */
	if (tool === void 0) throw new Error(`tool history state: no definition at pool index ${id}`);
	return tool;
}
/**
* Turn pool indexes into the definitions a reader receives.
* @param pool - the state's pool.
* @param ids - indexes into that pool.
* @returns the definitions in the same order.
*/
function lookupTools(pool, ids) {
	return ids.map((id) => definitionAt(pool, id));
}
/** Materialized series histories, keyed by the state's `history` object; a cache only, never part of a state. */
const historyViews = /* @__PURE__ */ new WeakMap();
/** Materialized fallback views, keyed by the active index list; a cache only, never part of a state. */
const fallbackViews = /* @__PURE__ */ new WeakMap();
/** Folds committed headers and developer messages independently of model capability. */
const transitions = {
	/**
	* Consume the next committed event in log order.
	* @param event - a session event, including inherited events during restoration.
	*/
	apply(event) {
		if (event.type === "request/header") {
			const tools = event.data.header.tools ?? [];
			const interned = internTools(this.pool, tools);
			this.pool = interned.pool;
			this.headers = {
				seq: event.seq,
				tools: interned.ids,
				prev: this.headers
			};
			const pooled = indexOfPool(this.pool).texts;
			const redeclared = tools.some((tool, position) => {
				const before = Object.hasOwn(this.declared, tool.name) ? this.declared[tool.name] : void 0;
				return before !== void 0 && pooled[before] !== interned.texts[position];
			});
			if (this.baselineSeq === void 0 || event.data.reason === "series" || event.data.startsSeries || redeclared) {
				this.baselineSeq = event.seq;
				this.declared = declarationsOf(tools, interned.ids);
				this.history = {
					tools: interned.ids,
					updates: []
				};
				this.available = [...new Set(tools.map((tool) => tool.name))];
			}
			this.active = interned.ids;
		} else {
			const { message, headerSeq } = event.data;
			const declaredBy = headerSeq === void 0 ? void 0 : headerAt(this.headers, headerSeq);
			const additions = message.content.flatMap((block) => {
				if (block.type !== "tool-addition") return [];
				const id = declaredBy?.tools.find((id) => definitionAt(this.pool, id).name === block.toolName);
				if (id === void 0) throw new Error(`tool history: missing definition for ${block.toolName}`);
				return [id];
			});
			if (additions.length > 0) {
				this.declared = copyDeclarations(this.declared);
				for (const id of additions) this.declared[definitionAt(this.pool, id).name] = id;
			}
			this.available = [...this.available];
			for (const block of message.content) if (block.type === "tool-addition" && !this.available.includes(block.toolName)) this.available.push(block.toolName);
			else if (block.type === "tool-removal") this.available = this.available.filter((name) => name !== block.toolName);
			this.history = {
				tools: this.history.tools,
				updates: [...this.history.updates, {
					messageId: message.id,
					additions
				}]
			};
		}
	},
	/**
	* Read a snapshot; later transitions do not mutate the returned object.
	* @returns initial declarations and historically resolved additions for the current series.
	*/
	snapshot() {
		const activeNames = this.active.map((id) => definitionAt(this.pool, id).name);
		if (activeNames.length !== this.available.length || activeNames.some((name) => !this.available.includes(name))) {
			let view = fallbackViews.get(this.active);
			if (view === void 0) {
				view = {
					tools: lookupTools(this.pool, this.active),
					updates: []
				};
				fallbackViews.set(this.active, view);
			}
			return view;
		}
		let view = historyViews.get(this.history);
		if (view === void 0) {
			view = {
				tools: lookupTools(this.pool, this.history.tools),
				updates: this.history.updates.map((update) => ({
					messageId: update.messageId,
					additions: lookupTools(this.pool, update.additions)
				}))
			};
			historyViews.set(this.history, view);
		}
		return view;
	}
};
/**
* Create the state before any event.
* @returns an empty fold with no header, an empty pool and an empty history.
*/
function createToolHistoryState() {
	return {
		pool: [],
		headers: void 0,
		declared: emptyDeclarations(),
		active: [],
		available: [],
		baselineSeq: void 0,
		history: {
			tools: [],
			updates: []
		}
	};
}
/**
* Copy a state so that one transition can update the copy in place.
* @param state - the published state being advanced.
* @returns a plain state sharing every field the transition does not replace.
*/
function fork(state) {
	return {
		pool: state.pool,
		headers: state.headers,
		declared: state.declared,
		active: state.active,
		available: state.available,
		baselineSeq: state.baselineSeq,
		history: state.history
	};
}
/**
* Advance the fold by one committed event.
* @param state - state covering all prior events.
* @param event - the next committed event.
* @returns the next state, or `state` itself for an event type the fold does not read.
* @throws Error when a developer message adds a tool that the committed header it references did not declare.
*/
function advanceToolHistory(state, event) {
	if (event.type !== "request/header" && event.type !== "developer/message") return state;
	const next = fork(state);
	transitions.apply.call(next, event);
	return next;
}
/**
* Read the tool history a state implies; freezing the result is the caller's job.
* @param state - a state returned by {@link advanceToolHistory} or by the definition's `init`, also after a JSON round trip.
* @returns the series history while its baseline and updates account for every active declaration,
* otherwise the complete active declarations with no updates. Definitions are the pool's objects.
*/
function snapshotToolHistory(state) {
	return transitions.snapshot.call(state);
}
/**
* State definition that `Session.toolHistory()` reads: the active tool
* declarations of the current series with the additions recorded by developer
* messages, or the complete active declarations alone while the latest header
* lacks its update record. Before the first header the history is empty.
*/
const toolHistoryStateDefinition = {
	key: "toolHistory",
	init: createToolHistoryState,
	apply: advanceToolHistory
};
//#endregion
//#region lib/types/validation.js
/**
* Complete session log validation without constructing a Session.
* @module @deepseek-ai/dsh-session-store/validation
*/
/**
* Admit one validated event through the surface transition.
* @param event - validated event at `index`, not yet in the log `surface` reads.
* @param index - position in the log being replayed.
* @param surface - incremental surface validator carrying the message interpreters.
* @throws `invalid seed event at index <index>: …` when the surface rejects the event.
*/
function replaySurfaceEvent(event, index, surface) {
	try {
		surface.validateNext(event);
	} catch (error) {
		throw new Error(`invalid seed event at index ${index}: ${error instanceof Error ? error.message : "invalid surface metadata"}`);
	}
}
/**
* Replay validated events through the surface in order and push each accepted event into `log`, which `surface` reads.
* Each event passes the surface transition before it enters `log`.
* @param events - events accepted by `checkSessionLog`.
* @param log - empty log that `surface` was constructed over.
* @param surface - incremental surface validator carrying the message interpreters.
* @throws on the first invalid surface transition; `log` then holds the accepted prefix.
*/
function replaySurfaceEvents(events, log, surface) {
	for (const [index, event] of events.entries()) {
		replaySurfaceEvent(event, index, surface);
		log.push(event);
	}
}
/**
* Validate a header and event log without constructing a Session. It runs the
* two stages Session construction runs: first the structural checks on the
* header, event envelopes, sequences, and inherited cut, then surface replay
* in event order. Because the stages do not interleave, a log with several
* invalid points can report a different first error than an interleaved
* per-event check.
* Without `eventState` the checks use the borrowed seed mode: events and header
* are copied before validation. With it they validate and deeply freeze
* `header` in place and leave events uncopied.
* Embedded Assistant streams are not replayed.
* @param header - header whose `id` is the Session identity.
* @param events - seed events; omitted means no seed.
* @param inheritedEventCount - exact fork-inherited prefix length; required when `header.isSeeded`.
* @param eventState - aliasing state of adopted events; omitted for borrowed events.
* @param projections - message interpreters for plugin-owned events.
* @throws on the first invalid header field, event envelope, sequence, or inherited cut, then on the first invalid surface transition.
*/
function validateSessionLog(header, events, inheritedEventCount, eventState, projections = []) {
	const checked = checkSessionLog(header.id, header, events, inheritedEventCount, eventState ?? "snapshot");
	const log = [];
	replaySurfaceEvents(checked.events, log, new SurfaceManager(log, SessionLogOffset(0), projections));
}
//#endregion
//#region lib/types/preparation.js
/**
* Ownership of one unpublished Session before registry publication.
* @module @deepseek-ai/dsh-session-store/preparation
*/
/**
* One exact unpublished Session and the provider state that keeps it usable.
* Disposal is synchronous and idempotent. Providers decide whether release
* returns the Session to a cache or discards it; publication may consume that
* state before disposal, making the callback a no-op.
*/
var SessionPreparation = class SessionPreparation {
	options;
	released = false;
	/** The exact Session to use for setup and publication. */
	session;
	constructor(session, options) {
		this.options = options;
		this.session = session;
	}
	/**
	* Wrap an unpublished Session in one preparation lifetime.
	* @param session - exact unpublished Session.
	* @param options - optional provider release behavior.
	* @returns a preparation disposed after publication or rollback.
	*/
	static create(session, options) {
		return new SessionPreparation(session, options ?? {});
	}
	/** Release provider state once when this preparation leaves its caller. */
	[Symbol.dispose]() {
		if (this.released) return;
		this.released = true;
		this.options.release?.();
	}
};
//#endregion
//#region lib/types/index.js
/**
* Event-sourced session service: append-only session log, in-memory store, and
* the derived LLM message history. Persistence is a plugin concern (subscribe
* to `session/event`, drain on `session/flush`).
*
* @module @deepseek-ai/dsh-session-store
*/
/** Resolve one listener snapshot, including Cordis's internal dispatch checks. */
function collectSessionCallbacks(ctx, args) {
	return [...ctx.events.dispatch("emit", args)];
}
/** Invoke one resolved observe-only listener snapshot with per-listener containment. */
function invokeContainedSessionObservers(ctx, name, id, args, callbacks) {
	for (const callback of callbacks) try {
		const returned = callback(...args);
		Promise.resolve(returned).catch((error) => {
			ctx.logger.warn(`session "${id}": ${name} listener rejected: ${String(error)}`);
		});
	} catch (error) {
		ctx.logger.warn(`session "${id}": ${name} listener threw: ${String(error)}`);
	}
}
/** Store-owned Sessions retain a null entry while unentered; absent keys are independent. */
const attachments = /* @__PURE__ */ new WeakMap();
/**
* Grammar of a {@link PluginRecordType}: `plugin:` followed by
* slash-separated segments of lowercase letters, digits, `.`, `_`, and `-`,
* each segment starting with a letter or digit.
*/
const PLUGIN_RECORD_TYPE = /^plugin:[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*)*$/u;
/**
* Whether one event type name follows the plugin record grammar.
* @param type - an event type name.
* @returns whether the name is a {@link PluginRecordType}.
*/
function isPluginRecordType(type) {
	return PLUGIN_RECORD_TYPE.test(type);
}
/**
* Type one constructed plugin record as a log event after checking its type
* against the plugin record grammar. A restored Session already holds events
* whose types are outside `SessionEventMap` when they are marked ignorable;
* a plugin record is such an event.
* @param value - the frozen record envelope built by {@link Session}.
* @throws when the record type is outside the plugin record grammar.
*/
function assertPluginRecordEvent(value) {
	const { type } = value;
	if (!isPluginRecordType(type)) throw new Error(`plugin record type "${type}" must be "plugin:" followed by lowercase slash-separated segments`);
}
/** Module-private access to {@link Session}'s record commit, assigned once by its static block. */
let commitPluginRecord;
/**
* Append one experimental plugin record: an event marked `ignorable` whose
* type is declared in {@link PluginRecordMap}, outside {@link SessionEventMap}.
* The plugin record catalog lists it separately from released event schemas.
* A reader that does not recognize the type retains and skips the record, which never
* enters the model-visible surface, and fork and resume carry it with the rest
* of the log. A Session format migration retains records on a best-effort
* basis, so a record holds plugin-owned state that its owner can lose without
* changing how the rest of the log is interpreted.
*
* Only production source under `packages/experimental/` may call this
* function; the `verify-plugin-record-callers` gate rejects any other
* production caller in this repository. Read records back with
* {@link pluginRecordOf}.
* @param session - the Session whose log receives the record.
* @param type - declared record name: `plugin:` followed by slash-separated
*   segments of lowercase letters, digits, `.`, `_`, and `-`, each starting
*   with a letter or digit.
* @param data - JSON payload, snapshotted before it enters the log.
* @returns the sequence number of the committed record.
* @throws when a store-owned Session is unentered or its creation announcement
*   has not completed, when `type` is outside
*   that grammar, when `data` is not losslessly
*   JSON-serializable, or when the call reenters another append's publication;
*   a rejected record does not change the log.
*/
function appendPluginRecord(session, type, data) {
	return commitPluginRecord(session, type, data);
}
/**
* Read one committed event as a plugin record. The V3-to-V4 format edge also
* renames each unknown ignorable V3 event into the `plugin:` namespace, so an
* owner names its records under its own package name and validates `data`.
* @param event - any committed Session event, live or restored.
* @returns the record, or undefined when the event is not an ignorable event
*   whose type follows the plugin record grammar.
*/
function pluginRecordOf(event) {
	const type = event.type;
	if (event.ignorable !== true || !isPluginRecordType(type)) return void 0;
	return {
		type,
		seq: event.seq,
		time: event.time,
		data: event.data
	};
}
/** Copy live append inputs before sequence assignment. */
function snapshotAppend(type, data, opts, subject) {
	const surfaceOp = opts?.surfaceOp;
	const sourceEventSeqs = opts?.sourceEventSeqs;
	const dataSnapshot = snapshotJsonValue(data);
	if (dataSnapshot === void 0) throw new Error(`${subject} carries non-JSON-serializable data`);
	const surface = snapshotJsonValue({
		...sourceEventSeqs === void 0 ? {} : { sourceEventSeqs },
		...surfaceOp === void 0 ? {} : { surfaceOp }
	});
	if (surface === void 0) throw new Error(`${subject} carries non-JSON-serializable surface metadata`);
	return {
		type,
		data: dataSnapshot,
		surface
	};
}
/** Construct and validate one live event from detached inputs. */
function createAppendEvent(snapshot, seq) {
	const { type, data, surface } = snapshot;
	const event = deepFreeze({
		type,
		seq,
		time: Date.now(),
		data,
		...surface
	});
	validateSessionEventData(event, `session event "${type}" at seq ${seq}`);
	return event;
}
/**
* An event-sourced session: an append-only log of {@link SessionEvent}s.
*
* Plain class (not a Service) — instances are constructed over session data,
* and plugins reach live instances through `ctx.sessions`.
*/
var Session = class Session {
	/**
	* Surface-accepted references to the data's events, read by the surface and
	* the incremental folds. Transitional: it holds the same event objects as the
	* data's log, and every append pushes to both.
	*/
	log = [];
	/** The data this Session was constructed from; every append and event read goes through it. */
	data;
	batchPublication;
	/** Single incremental owner of surface acceptance and projection state. */
	surfaceManager;
	get surface() {
		return this.surfaceManager;
	}
	header;
	inheritedEventCount;
	get id() {
		return this.header.id;
	}
	firstLiveSeq;
	firstLifecycleSeq;
	/**
	* Construct a detached Session over data that no other Session was
	* constructed from: replay its events through the surface and append the
	* marker that `mode` requires. Appends go through the data.
	* @param data - writable data whose header, events, and inherited cut are validated.
	* @param options.mode - `create` for new data, `restore` for opened stored data.
	* @param options.projections - pure interpreters for plugin-owned message changes.
	* @returns a detached session.
	* @throws when an event fails surface replay or requires a missing message interpreter.
	*/
	static fromData(data, options) {
		return new Session(data, options.mode, options.projections);
	}
	constructor(data, mode, projections = []) {
		this.data = data;
		this.surfaceManager = new SurfaceManager(this.log, SessionLogOffset(0), projections);
		replaySurfaceEvents(data.snapshotEvents(), this.log, this.surfaceManager);
		this.firstLiveSeq = SessionLogOffset(this.log.length);
		this.header = data.header;
		const inheritedEventCount = data.inheritedEventCount;
		this.inheritedEventCount = inheritedEventCount;
		this.firstLifecycleSeq = mode === "create" && this.header.isSeeded ? inheritedEventCount : this.firstLiveSeq;
		if (mode === "create" && needsInheritedSeedMarker(this.header, this.log, inheritedEventCount)) this.append("session/end-seed", { inherited: true });
		else if ((mode === "restore" || !this.header.isSeeded && !data.isEmpty) && this.log.at(-1)?.type !== "session/end-seed") this.append("session/end-seed", {});
	}
	/**
	* Return the immutable event stored at one exact sequence number.
	* @deprecated Existing logic may remain unmigrated for now, but new calls are prohibited.
	* See the [Agent Note](../../../../.agents/notes/implemented/architecture/2026-09-09-deprecate-synchronous-session-event-reads.md).
	* @param seq - event sequence number.
	* @returns the accepted event, or undefined when the log does not contain it.
	*/
	eventAt(seq) {
		return this.data.eventAt(seq);
	}
	/**
	* Materialize an immutable snapshot of a half-open event sequence range.
	* A full current snapshot is reused until the next append; every previously
	* returned snapshot remains stable after later appends.
	* @deprecated Existing logic may remain unmigrated for now, but new calls are prohibited.
	* See the [Agent Note](../../../../.agents/notes/implemented/architecture/2026-09-09-deprecate-synchronous-session-event-reads.md).
	* @param fromSeq - non-negative inclusive sequence number; defaults to the log start.
	* @param toSeqExclusive - non-negative exclusive sequence number; defaults to the current end.
	* @returns a frozen array of the selected deeply frozen events.
	*/
	snapshotEvents(fromSeq = SessionLogOffset(0), toSeqExclusive = this.seq) {
		return this.data.snapshotEvents(fromSeq, toSeqExclusive);
	}
	/**
	* Read an immutable snapshot of a half-open event sequence range.
	* The range is captured when the call starts; later appends do not change the result.
	* @param fromSeq - non-negative inclusive sequence number; defaults to the log start.
	* @param toSeqExclusive - non-negative exclusive sequence number; defaults to the current end.
	* @returns a frozen array of the selected deeply frozen events.
	*/
	readEvents(fromSeq = SessionLogOffset(0), toSeqExclusive = this.seq) {
		return this.data.readEvents(fromSeq, toSeqExclusive);
	}
	/**
	* Return the read-only view of this Session's data: the same object on every
	* call, sharing the log and seeing later appends.
	* @returns the data's view.
	*/
	readonlyView() {
		return this.data.readonlyView();
	}
	/**
	* Return this Session's events after its fork-inherited prefix.
	* @deprecated Existing logic may remain unmigrated for now, but new calls are prohibited.
	* See the [Agent Note](../../../../.agents/notes/implemented/architecture/2026-09-09-deprecate-synchronous-session-event-reads.md).
	* @returns a fresh array containing child-owned events in log order.
	*/
	ownEvents() {
		return this.snapshotEvents(this.inheritedEventCount);
	}
	isOwnSeq(seq) {
		return seq >= this.inheritedEventCount && seq < this.seq;
	}
	get seq() {
		return this.data.seq;
	}
	get currentBatchPublication() {
		return this.batchPublication;
	}
	append(type, data, ...opts) {
		if (typeof type !== "string") return this.#appendEvents(type);
		this.publicationEntry();
		const snapshot = snapshotAppend(type, data, opts[0], `session event "${type}"`);
		const entry = this.publicationEntry();
		const event = createAppendEvent(snapshot, SessionSeq(this.log.length));
		this.commit(event, entry);
		return event;
	}
	/**
	* Validate and publish consecutive events together. Observers see the complete log.
	* @param inputs - event payloads and surface intents in commit order.
	* @returns immutable committed events in the same order.
	* @throws before changing the log if any candidate or synchronous dispatch validation fails.
	*/
	#appendEvents(inputs) {
		this.publicationEntry();
		if (inputs.length === 0) return [];
		const snapshots = Array.from({ length: inputs.length }, (_, index) => {
			const input = inputs.at(index);
			if (input === void 0) throw new Error(`session batch has an empty member at index ${index}`);
			const [type, data, surfaceOpts] = input;
			return snapshotAppend(type, data, surfaceOpts, `session batch member ${index} ("${type}")`);
		});
		const entry = this.publicationEntry();
		const startSeq = this.log.length;
		const events = snapshots.map((snapshot, index) => createAppendEvent(snapshot, SessionSeq(startSeq + index)));
		const acceptSurface = this.surfaceManager.prepareBatch(events);
		if (entry !== void 0) entry.appending = true;
		try {
			const publications = entry === void 0 ? [] : events.map((event) => {
				const args = [this, event];
				return {
					event,
					args,
					callbacks: collectSessionCallbacks(entry.emitCtx, [
						entry.carrier,
						"session/event",
						...args
					])
				};
			});
			for (const event of events) this.log.push(event);
			this.data.append(events);
			acceptSurface();
			if (entry !== void 0) for (const { event, args, callbacks } of publications) {
				this.batchPublication = event;
				invokeContainedSessionObservers(entry.emitCtx, "session/event", entry.id, args, callbacks);
			}
		} finally {
			this.batchPublication = void 0;
			if (entry !== void 0) {
				entry.appending = false;
				if (entry.detachRequested) entry.detach();
			}
		}
		return events;
	}
	static {
		commitPluginRecord = (session, type, data) => session.#appendRecord(type, data);
	}
	/**
	* Commit one plugin record; {@link appendPluginRecord} is the only caller.
	* @param type - record type, checked against the plugin record grammar.
	* @param data - JSON payload, snapshotted before it enters the log.
	* @returns the record's sequence number.
	*/
	#appendRecord(type, data) {
		this.publicationEntry();
		const dataSnapshot = snapshotJsonValue(data);
		if (dataSnapshot === void 0) throw new Error(`plugin record "${type}" carries non-JSON-serializable data`);
		const entry = this.publicationEntry();
		const record = deepFreeze({
			type,
			seq: SessionSeq(this.log.length),
			time: Date.now(),
			data: dataSnapshot,
			ignorable: true
		});
		assertPluginRecordEvent(record);
		this.commit(record, entry);
		return record.seq;
	}
	/**
	* Require announced membership for store-owned Sessions and refuse reentrant publication.
	* @returns the current store attachment, or undefined for an independent Session.
	*/
	publicationEntry() {
		const entry = attachments.get(this);
		if (entry === null) throw new Error(`session "${this.id}" cannot append outside a SessionStore`);
		if (entry !== void 0 && entry.announcement !== "complete") throw new Error(`session "${this.id}" cannot append before session/created completes`);
		if (entry?.appending) throw new Error("session append cannot reenter while another append is being published");
		return entry;
	}
	/**
	* Accept one frozen candidate at the next sequence number, enter it into the
	* log, and notify `session/event` observers with per-listener containment.
	* @param event - the candidate built at the current log length.
	* @param entry - the attachment read before the candidate was built.
	*/
	commit(event, entry) {
		this.surfaceManager.validateNext(event);
		if (entry !== void 0) entry.appending = true;
		try {
			const callbackArgs = [this, event];
			const callbacks = entry === void 0 ? void 0 : collectSessionCallbacks(entry.emitCtx, [
				entry.carrier,
				"session/event",
				...callbackArgs
			]);
			this.log.push(event);
			this.data.append([event]);
			if (entry !== void 0 && callbacks !== void 0) invokeContainedSessionObservers(entry.emitCtx, "session/event", entry.id, callbackArgs, callbacks);
		} finally {
			if (entry !== void 0) {
				entry.appending = false;
				if (entry.detachRequested && entry.announcement !== "dispatching") entry.detach();
			}
		}
	}
	/** Header {@link requestHeader} froze last; the same object is not frozen again. */
	frozenHeader;
	/**
	* The {@link EpochHeader} in force after the log's last header event — the
	* header the NEXT request will be compared against — or undefined before
	* the first `request/header` snapshot. Read from the `requestHeader` state
	* the Store registers on `sessionData`.
	* @returns the immutable header, or undefined when no header event exists yet.
	*/
	requestHeader() {
		const entry = this.data.getState(requestHeaderStateDefinition.key);
		if (entry?.meta.error) throw entry.error;
		const header = entry?.value ?? void 0;
		if (header !== void 0 && header !== this.frozenHeader) this.frozenHeader = deepFreeze(header);
		return header;
	}
	/** Route metadata {@link requestContext} froze last; the same object is not frozen again. */
	frozenContext;
	/**
	* Return the latest resolved route metadata, or `undefined` before the first
	* `request/context` event. Read from the `requestContext` state the Store
	* registers on `sessionData`.
	* @returns the latest immutable route metadata.
	*/
	requestContext() {
		const entry = this.data.getState(requestContextStateDefinition.key);
		if (entry?.meta.error) throw entry.error;
		const context = entry?.value ?? void 0;
		if (context !== void 0 && context !== this.frozenContext) this.frozenContext = deepFreeze(context);
		return context;
	}
	/** Tool history {@link toolHistory} froze last; the same object is not frozen again. */
	frozenToolHistory;
	/**
	* Return the capability-independent tool history for request projection.
	* Read from the `toolHistory` state the Store registers on `sessionData`.
	* @returns the immutable snapshot: the current series' active declarations
	* with the historical additions recorded by developer messages, or the
	* complete active declarations alone while the latest header lacks its
	* update record.
	* @throws `HarnessError` with code `SESSION_STATE_UNREGISTERED` when the state is not registered.
	*/
	toolHistory() {
		const entry = this.data.getState(toolHistoryStateDefinition.key);
		if (entry?.meta.error) throw entry.error;
		const state = entry?.value;
		if (state === void 0) throw new HarnessError(`session "${this.id}" has no registered "${toolHistoryStateDefinition.key}" state`, SESSION_STATE_UNREGISTERED);
		const snapshot = snapshotToolHistory(state);
		if (snapshot !== this.frozenToolHistory) this.frozenToolHistory = deepFreeze(snapshot);
		return snapshot;
	}
	/** The derived-message cache: frozen projections, extended per unseen node. */
	derived = [];
	/** Surface position (nodes projected) the cache has reached. */
	derivedNodes = 0;
	/** {@link SurfaceManager.contentGeneration} the cache was built under. */
	derivedGeneration = 0;
	deriveMessages() {
		const surface = this.surface;
		const nodes = surface.nodes;
		const generation = surface.contentGeneration;
		if (generation !== this.derivedGeneration) {
			this.derived = [];
			this.derivedNodes = 0;
			this.derivedGeneration = generation;
		}
		for (const seq of nodes.slice(this.derivedNodes)) {
			const msg = this.deriveEventMessage(this.log[seq]);
			if (msg) this.derived.push(msg);
		}
		this.derivedNodes = nodes.length;
		return [...this.derived];
	}
	deriveEventMessage(event) {
		return this.surfaceManager.deriveEventMessage(event);
	}
};
/**
* In-memory session store (`ctx.sessions`).
*
* Persistence is intentionally not implemented here — the agent lifecycle
* attaches a session-log writer to each published session's write handle;
* a session published outside that lifecycle persists nothing.
*/
var SessionStore = class extends Service {
	store = /* @__PURE__ */ new Map();
	projections = [];
	get messageProjections() {
		return this.projections;
	}
	registerMessageProjection(projection) {
		if (this.projections.some((item) => item.type === projection.type)) throw new Error(`session message projection "${projection.type}" is already registered`);
		return this.ctx.effect(() => {
			this.projections.push(projection);
			return () => {
				this.projections.splice(this.projections.indexOf(projection), 1);
			};
		}, "sessions.registerMessageProjection()");
	}
	constructor(ctx) {
		super(ctx, "sessions");
		ctx.inject(["typert"], (typeCtx) => {
			typeCtx.typert.lookups.register("session", {
				parameter: "session",
				wire: "sessionId",
				resource: "session",
				hostTypeSymbol: "@deepseek-ai/dsh-session#Session",
				wireTypeSymbol: "@deepseek-ai/dsh-session/types#SessionId",
				resolve: (sessionId) => this.get(sessionId)
			});
		});
		ctx.inject(["sessionData"], async (dataCtx) => {
			await Promise.all([
				dataCtx.sessionData.register(requestHeaderStateDefinition),
				dataCtx.sessionData.register(requestContextStateDefinition),
				dataCtx.sessionData.register(toolHistoryStateDefinition)
			]);
		});
	}
	/**
	* Construct a store-owned, unentered Session from data that no other Session
	* was constructed from, with the store's message interpreters. Pairs with
	* {@link enter} + {@link announce}.
	* @param data - writable data; the caller still owns it when this throws.
	* @param options.mode - `create` for new data, `restore` for opened stored data.
	* @returns the store-owned session, not yet entered and read-only until announced.
	* @throws if a session with the data's id already exists or surface replay fails.
	*/
	prepare(data, options) {
		const id = data.header.id;
		if (this.store.has(id)) throw new Error(`session "${id}" already exists`);
		const session = Session.fromData(data, {
			mode: options.mode,
			projections: this.projections
		});
		attachments.set(session, null);
		return session;
	}
	enter(session) {
		const id = session.id;
		const carrier = scopeTarget(session, scopeOf(this.ctx));
		if (this.store.has(id)) throw new Error(`session "${id}" already exists`);
		if (attachments.get(session) != null) throw new Error(`session "${id}" is already attached to a store`);
		const entry = {
			id,
			session,
			carrier,
			emitCtx: this.ctx,
			announcement: "pending",
			appending: false,
			detachRequested: false,
			detach: () => {
				this.detachEntered(entry);
			}
		};
		this.store.set(id, entry);
		attachments.set(session, entry);
		let entered = true;
		const detach = () => {
			if (!entered) return;
			entered = false;
			if (entry.announcement === "dispatching" || entry.appending) {
				entry.detachRequested = true;
				return;
			}
			entry.detach();
		};
		return detach;
	}
	/** Remove one exact entered session and emit its paired disposal when announced. */
	detachEntered(entry) {
		entry.detachRequested = false;
		/* v8 ignore next -- enter() rejects replacement while this single-shot detach capability is live. */
		if (this.store.get(entry.id) !== entry) return;
		this.store.delete(entry.id);
		attachments.set(entry.session, null);
		if (entry.announcement !== "pending") this.emitDisposed(entry);
	}
	announce(session) {
		const entry = this.liveEntryFor(session);
		if (entry.announcement !== "pending") throw new Error(`session "${entry.id}" was already announced`);
		const callbackArgs = [session];
		entry.announcement = "dispatching";
		try {
			const callbacks = collectSessionCallbacks(this.ctx, [
				entry.carrier,
				"session/created",
				session
			]);
			for (const callback of callbacks) {
				const returned = callback(...callbackArgs);
				Promise.resolve(returned).catch((error) => {
					this.ctx.logger.warn(`session "${entry.id}": session/created listener rejected: ${String(error)}`);
				});
			}
			entry.announcement = "complete";
		} catch (error) {
			entry.announcement = "failed";
			throw error;
		} finally {
			if (entry.detachRequested) entry.detach();
		}
	}
	/** Emit the paired teardown notification with per-listener containment. */
	emitDisposed(entry) {
		const callbackArgs = [entry.session];
		try {
			const callbacks = collectSessionCallbacks(this.ctx, [
				entry.carrier,
				"session/disposed",
				entry.session
			]);
			invokeContainedSessionObservers(this.ctx, "session/disposed", entry.id, callbackArgs, callbacks);
		} catch (error) {
			/* v8 ignore next -- the dispatch contract throws AggregateError */
			const members = error instanceof AggregateError ? ` [${error.errors.map(String).join("; ")}]` : "";
			this.ctx.logger.warn(`session "${entry.id}": session/disposed dispatch threw: ${String(error)}${members}`);
		}
	}
	async flush(session) {
		const { carrier } = this.liveEntryFor(session);
		const callbackArgs = [session];
		const callbacks = collectSessionCallbacks(this.ctx, [
			carrier,
			"session/flush",
			session
		]);
		const failure = (await Promise.allSettled(callbacks.map((callback) => {
			try {
				return callback(...callbackArgs);
			} catch (error) {
				return Promise.reject(error);
			}
		}))).find((result) => result.status === "rejected");
		if (failure !== void 0) throw failure.reason;
		return callbacks.length > 0;
	}
	/** Return the exact live entry; detached/prepared objects reject. */
	liveEntryFor(session) {
		const entry = attachments.get(session);
		if (entry == null || this.store.get(entry.id) !== entry) throw new Error(`session "${session.id}" is not live in this store`);
		return entry;
	}
	get(id) {
		return this.store.get(id)?.session;
	}
	list() {
		return [...this.store.values()].map((entry) => entry.session);
	}
};
//#endregion
export { Session, SessionPreparation, SessionStore, SessionStore as default, appendPluginRecord, canonicalHeader, foldSurface, headerEquals, pluginRecordOf, validateSessionLog };
