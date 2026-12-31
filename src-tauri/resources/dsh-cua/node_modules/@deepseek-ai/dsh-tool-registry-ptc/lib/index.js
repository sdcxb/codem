import { RUN_CODE_NAME, TOOL_ABORTED, ToolArgsError, ToolContextUnavailableError, assertSupportedJsonSchema, defineTool, parameterSchemaSpecToJsonSchema, projectToolSchema } from "@deepseek-ai/dsh-tools";
import { ToolEntries, ToolExecutionPipeline } from "@deepseek-ai/dsh-tools/pipeline";
import { errorMessage } from "@deepseek-ai/dsh-error";
import { AsyncLocalStorage } from "node:async_hooks";
import { isDeepStrictEqual } from "node:util";
import { symbols } from "@deepseek-ai/cordis";
import { brandString } from "@deepseek-ai/dsh-brand";
import { extractTextContent } from "@deepseek-ai/dsh-llm/message";
import { HarnessError, createUserMessage, resolveImageAttachmentAccess } from "@deepseek-ai/dsh-llm";
import { PtcImage, PtcInspectableValue } from "@deepseek-ai/dsh-ptc-runtime";
import { ESCALATION_TARGETS, approveEscalation, validateEscalationArgs } from "@deepseek-ai/dsh-sandbox";
import { deepFreeze, snapshotJsonValue } from "@deepseek-ai/dsh-util-values";
import { scopeTarget } from "@deepseek-ai/dsh-scope";
import z from "@deepseek-ai/schemastery";
//#region lib/types/errors.js
/** Program execution failures reported by PTC. @module */
/**
* Host-only abort reason for an exhausted tool-call allowance; the excess call is never dispatched.
* The registry recognizes this class at settlement and reports CODE_RUN_FAILED to the model.
*/
var ToolCallLimitExceededError = class extends Error {
	/**
	* Describe the rejected call and how to correct the program.
	* @param limit - Timeout-derived maximum tool-call attempts for one program.
	* @param callNumber - One-based attempt rejected without invoking the tool.
	* @param callsPerMinute - Attempts granted per minute of program timeout.
	* @param toolName - Program tool name.
	*/
	constructor(limit, callNumber, callsPerMinute, toolName) {
		super(`${toolName} exceeded its limit of ${limit} tool calls (${callsPerMinute} per minute of its timeout); call ${callNumber} was not dispatched. The ${toolName} program may contain an infinite loop. Check loop termination or split the work into smaller ${toolName} calls.`);
		this.name = "ToolCallLimitExceededError";
	}
};
/**
* Thrown by `run_code` when the program run itself failed — a program
* exception, a budget expiry, a runtime-local abort, or substrate death — or
* could not start. Caller cancellation uses the shared `AbortError` /
* `ABORTED` tool outcome. Extends {@link HarnessError} with a code from
* {@link CODE_RUN_ERROR_CODES}; the registry's execution pipeline converts it
* into a structured `isError` result with the failure kind. Captured text and
* images accompany the original diagnostic; outer result replacements remain
* authoritative.
*/
var CodeRunFailedError = class extends HarnessError {
	code;
	constructor(message, code = "CODE_RUN_FAILED", options) {
		super(message, code, options);
		this.name = "CodeRunFailedError";
		this.code = code;
	}
};
/** A host reset is unsupported or failed; cleanup failures require an explicit retry. */
var CodeResetFailedError = class extends HarnessError {
	constructor(message) {
		super(message, "CODE_RESET_FAILED");
		this.name = "CodeResetFailedError";
	}
};
//#endregion
//#region lib/types/ptc-calls.js
/** A committed workspace switch interrupts program preparation or execution. */
var WorkspaceRootChanged = class extends CodeRunFailedError {};
/** Serializes recovery with complete calls, including their nested-tool cleanup. */
var PtcCalls = class {
	calls = /* @__PURE__ */ new Map();
	resets = /* @__PURE__ */ new Map();
	disposed = false;
	/**
	* Observe policy changes for the owning registry.
	* @param ctx - Registry lifecycle and Session events.
	*/
	constructor(ctx) {
		ctx.on("session/event", (session, event) => {
			if (event.type !== "sandbox/mode" && event.type !== "workspace-root/change") return;
			for (const call of this.calls.get(session.id) ?? []) {
				if (call.policy === void 0) continue;
				if (event.type === "sandbox/mode") {
					if (call.policy.mode !== event.data.mode) call.controller.abort(/* @__PURE__ */ new Error("sandbox mode changed"));
				} else if (call.policy.workspaceRoot !== event.data.cwd) call.workspace.abort(new WorkspaceRootChanged(`The workspace root changed to ${JSON.stringify(event.data.cwd)}. The current program was stopped.`));
			}
		}, { global: true });
		ctx.effect(() => async () => {
			this.disposed = true;
			const calls = [...this.calls.values()].flatMap((calls) => [...calls]);
			for (const call of calls) call.controller.abort(/* @__PURE__ */ new Error("PTC tool registry disposed"));
			await Promise.allSettled([...calls.map((call) => call.done), ...[...this.resets.values()].map((reset) => reset.done)]);
		}, "PTC calls");
	}
	/**
	* Await canceled predecessors before resolving authority and admitting a call.
	* @param sessionId - Calling Session.
	* @param signal - Caller cancellation.
	* @param policy - Current standing file policy, if supported, read after preceding cleanup.
	* @param run - Receives the program signal, standing policy, and a tool signal that remains live across a workspace switch.
	* @returns The call result.
	*/
	async run(sessionId, signal, policy, run) {
		for (;;) {
			const reset = this.resets.get(sessionId);
			if (reset !== void 0) {
				try {
					await reset.done;
				} catch (error) {
					throw new CodeRunFailedError(`Program environment unavailable: ${errorMessage(error)}. Ask the host to reset it before running more code.`);
				}
				continue;
			}
			const pending = [...this.calls.get(sessionId) ?? []].filter((call) => call.signal.aborted);
			if (pending.length === 0) break;
			await Promise.all(pending.map((call) => call.done));
		}
		signal.throwIfAborted();
		if (this.disposed) throw new CodeRunFailedError("PTC tool registry disposed", "CODE_RUN_UNAVAILABLE");
		const controller = new AbortController();
		const workspace = new AbortController();
		const done = Promise.withResolvers();
		const toolSignal = AbortSignal.any([signal, controller.signal]);
		const currentSignal = AbortSignal.any([toolSignal, workspace.signal]);
		const call = {
			policy: policy(),
			controller,
			workspace,
			signal: currentSignal,
			done: done.promise
		};
		let calls = this.calls.get(sessionId);
		if (calls === void 0) this.calls.set(sessionId, calls = /* @__PURE__ */ new Set());
		calls.add(call);
		try {
			return await run(currentSignal, call.policy, toolSignal);
		} finally {
			calls.delete(call);
			if (calls.size === 0) this.calls.delete(sessionId);
			done.resolve(void 0);
		}
	}
	/**
	* Check whether a Session currently has an admitted or running call.
	* @param sessionId - Session to inspect.
	* @returns `true` when at least one call for `sessionId` is active.
	*/
	isActive(sessionId) {
		return (this.calls.get(sessionId)?.size ?? 0) > 0;
	}
	/**
	* Cancel calls and release their environment independently of program cooperation.
	* A failed release blocks new calls until a later reset succeeds.
	* @param sessionId - Calling Session.
	* @param release - Host operation that terminates and cleans the owned environment.
	* @returns Completion after release and all canceled calls settle; concurrent resets share it.
	*/
	reset(sessionId, release) {
		if (this.disposed) return Promise.reject(/* @__PURE__ */ new Error("PTC tool registry disposed"));
		const previous = this.resets.get(sessionId);
		if (previous !== void 0 && !previous.settled) return previous.done;
		const done = Promise.withResolvers();
		const reset = {
			done: done.promise,
			settled: false
		};
		this.resets.set(sessionId, reset);
		const calls = [...this.calls.get(sessionId) ?? []];
		for (const call of calls) call.controller.abort(/* @__PURE__ */ new Error("PTC environment reset"));
		Promise.allSettled([Promise.resolve().then(release), ...calls.map((call) => call.done)]).then((results) => {
			const failure = results.find((result) => result.status === "rejected");
			if (failure !== void 0) throw failure.reason;
		}).then(() => {
			reset.settled = true;
			this.resets.delete(sessionId);
			done.resolve(void 0);
		}, (error) => {
			reset.settled = true;
			done.reject(error);
		});
		return reset.done;
	}
};
//#endregion
//#region lib/types/program-images.js
/**
* Program images for tool values that reference their result images through
* `{ type: 'image', attachment }` entries, such as admitted MCP image blocks.
* @module
*/
/**
* Replace each image entry whose attachment is one of the finalized result images.
* Entries naming another attachment, such as an image a policy removed, stay JSON.
* @param value - Canonical tool value; it is not modified.
* @param images - Image blocks of the finalized result content.
* @param image - Creates the program value for one finalized reference, or returns undefined when the program cannot read it.
* @returns The substituted value, or undefined unless every finalized image was substituted.
*/
function substituteProgramImages(value, images, image) {
	const refs = new Map(images.map((block) => [String(block.attachment.attachmentId), block.attachment]));
	const substituted = /* @__PURE__ */ new Set();
	const unreadable = /* @__PURE__ */ new Set();
	const result = mapImageEntries(value, (attachmentId) => {
		const ref = refs.get(attachmentId);
		if (ref === void 0) return void 0;
		const programImage = image(ref);
		if (programImage === void 0) unreadable.add(attachmentId);
		else substituted.add(attachmentId);
		return programImage;
	});
	return unreadable.size === 0 && substituted.size === refs.size ? result : void 0;
}
function mapImageEntries(value, replace) {
	if (value === null || typeof value !== "object") return value;
	if (Array.isArray(value)) {
		const items = value.map((item) => mapImageEntries(item, replace));
		return items.some((item, index) => item !== value[index]) ? items : value;
	}
	const attachment = value.attachment;
	if (value.type === "image" && attachment !== null && typeof attachment === "object" && !Array.isArray(attachment) && typeof attachment.attachmentId === "string") {
		const replaced = replace(attachment.attachmentId);
		if (replaced !== void 0) return replaced;
	}
	const entries = Object.entries(value);
	const mapped = entries.map(([key, item]) => [key, mapImageEntries(item, replace)]);
	return mapped.some(([, item], index) => item !== entries[index]?.[1]) ? Object.fromEntries(mapped) : value;
}
//#endregion
//#region lib/types/ptc.js
/**
* Shared program transport. Programs call their admitted tools through nested
* executions scheduled under the native concurrency contract; each sub-dispatch
* is logged for reconstruction, while only the outer curated result enters model
* history.
* @module
*/
/** Keep tool-call rules here; the runtime owns evaluation syntax and state retention. */
function runCodeFlavor(language, outputInstruction, execution = {
	programDescription: "the program to execute",
	codeDescription: `The ${language} program to execute, following this tool's execution instructions.`
}) {
	return {
		description: `Execute a ${language} program against the available tools. Takes two required arguments: \`code\`, ${execution.programDescription}, and \`description\`, a short summary of what the program does. Call tools as \`await tools.name(args)\` per the declarations in the system prompt. ` + outputInstruction,
		codeDescription: execution.codeDescription
	};
}
const TYPESCRIPT_OUTPUT_INSTRUCTION = "Show selected text and images with inspect(...values).";
const TYPESCRIPT_FLAVOR = runCodeFlavor("TypeScript", TYPESCRIPT_OUTPUT_INSTRUCTION);
const TYPESCRIPT_FUNCTION_FLAVOR = runCodeFlavor("TypeScript", TYPESCRIPT_OUTPUT_INSTRUCTION, {
	programDescription: "the BODY of an async function (erasable syntax only; top-level `await` and `return` work)",
	codeDescription: "The program: the body of an async TypeScript function."
});
/**
* Read the active runtime, rejecting missing providers and unsupported languages.
* @param ctx - registry context containing the runtime provider.
* @returns the mounted TypeScript provider.
*/
function requirePtcRuntime(ctx) {
	const runtime = ctx.get("ptcRuntime");
	if (runtime === void 0) throw new ToolContextUnavailableError("dsh-tools: mode \"ptc\" requires a PTC runtime — load a ctx.ptcRuntime implementation (e.g. @deepseek-ai/dsh-ptc-runtime-node) or load @deepseek-ai/dsh-tool-registry-native");
	return requireRuntimeLanguage(runtime);
}
/**
* Reject providers whose source language the registry cannot present.
* @param runtime - Mounted or explicitly supplied provider.
* @returns The supported provider.
* @throws ToolContextUnavailableError for a language other than TypeScript.
*/
function requireRuntimeLanguage(runtime) {
	if (runtime.language !== "typescript") throw new ToolContextUnavailableError(`dsh-tools: unsupported PTC runtime language ${JSON.stringify(runtime.language)}; use a TypeScript provider (language: "typescript")`);
	return runtime;
}
/** The shared UI-label description for the static spec and program-format-aware parameters getter. */
const RUN_CODE_DESCRIPTION_PARAM_DESCRIPTION = "Clear, concise description of what this program does in active voice, 5-10 words (shown in the UI). Examples: \"Count TODO markers across packages\"; \"Read failing test and its fixture\"; \"Rename config key in every cordis.yml\".";
const RUN_CODE_CONTROLS = {
	timeoutMs: {
		type: "number",
		description: "Positive elapsed-time budget in milliseconds, capped by the deployment maximum."
	},
	sandbox_permissions: {
		type: "string",
		enum: [...ESCALATION_TARGETS],
		description: "Wider sandbox mode for this complete program execution; requires justification and approval."
	},
	justification: {
		type: "string",
		description: "Reason this complete program needs wider access, shown to the user for approval. Use the language of the user’s current request."
	}
};
function controlParameters(runtime) {
	return {
		...runtime.timeout === void 0 ? {} : { timeoutMs: {
			...RUN_CODE_CONTROLS.timeoutMs,
			description: `Positive elapsed-time budget in milliseconds, including nested tool and approval waits. Default ${runtime.timeout.defaultMs}; capped at ${runtime.timeout.maxMs}. Zero does not disable the deadline.`
		} },
		...runtime.sandboxMode === void 0 ? {} : {
			sandbox_permissions: RUN_CODE_CONTROLS.sandbox_permissions,
			justification: RUN_CODE_CONTROLS.justification
		}
	};
}
function escalationGuidance(mode) {
	return mode === void 0 ? "" : " A sandbox escalation approves this complete program for one execution only. Nested tools retain their own policies and approvals. Request wider access only after evidence of a denial. Earlier effects may already have completed: inspect them before explicitly retrying. Programs are never replayed automatically.";
}
/** Match schema text to the runtime program syntax. */
function resolveFlavor(runtime) {
	return runtime.programFormat === "function-body" ? TYPESCRIPT_FUNCTION_FLAVOR : TYPESCRIPT_FLAVOR;
}
/**
* Snapshot one binding call's argument as lossless JSON, then snapshot that
* detached value again so dispatch and logging stay independent without
* reintroducing structured-clone's platform-specific nesting limit.
*/
function jsonNormalizeArgs(value) {
	let snapshot;
	try {
		snapshot = snapshotJsonValue(value);
	} catch (error) {
		throw new Error(`tool arguments must be lossless JSON: ${error instanceof Error ? error.message : String(error)}`);
	}
	if (snapshot === void 0) throw new Error("tool arguments must be lossless JSON (call the tool with an arguments object, e.g. `{}`)");
	const logged = snapshotJsonValue(snapshot);
	/* v8 ignore next -- snapshot is already a detached lossless JSON value. */
	if (logged === void 0) throw new Error("tool arguments could not be detached for durable logging");
	return {
		dispatched: snapshot,
		logged
	};
}
/** Whether a rejection is the caller's cancellation rather than a failure of its own. */
function isCancellation(error, signal) {
	return signal.aborted && (error === signal.reason || error instanceof Error && error.name === "AbortError");
}
/** Render captured text, selected images, and the applied file policy in emission order. */
function renderRunOutput(value, guidance, output = value.logs.map((text) => ({
	type: "text",
	text
})), toolName) {
	const content = [];
	const appendText = (text) => {
		if (text.length > 0) content.push({
			type: "text",
			text
		});
	};
	const remaining = [];
	for (const block of output) if (block.type === "text") remaining.push(block.text);
	else {
		appendText(remaining.join(""));
		remaining.length = 0;
		content.push(block);
	}
	appendText(remaining.join(""));
	const details = [];
	if (value.outputTruncated) details.push("Program completed. Output was truncated; read current state for missing information without repeating completed actions.");
	if (value.sandbox?.enforcement === "partial") details.push("File sandbox enforcement is partial on this host.");
	if (value.sandbox?.denied) details.push(`The ${value.sandbox.mode} file sandbox denied an operation.${guidance}`);
	appendText(details.filter((text) => text.length > 0).join("\n"));
	return content.length > 0 ? content : [{
		type: "text",
		text: `(${toolName} completed with no output)`
	}];
}
/** Unowned programs do not require Session directory state. */
async function resolveWorkingDirectory(ctx, exec) {
	if (exec.agent === void 0) return void 0;
	const directories = ctx.get("workingDirectory");
	if (directories === void 0) throw new ToolContextUnavailableError("dsh-tools: run_code with an Agent requires workingDirectory");
	return directories.ensure(exec.agent, exec.signal);
}
const retainedPrograms = Symbol("PTC retained programs");
function retainedProgram(agent, name, initiallyPending) {
	let programs = agent[retainedPrograms];
	if (programs === void 0) {
		programs = /* @__PURE__ */ new Map();
		agent[retainedPrograms] = programs;
	}
	const existing = programs.get(name);
	if (existing !== void 0) return existing;
	const state = {
		runtimes: /* @__PURE__ */ new WeakSet(),
		pending: initiallyPending
	};
	programs.set(name, state);
	agent.ctx.on("ptc-runtime/state-lost", ({ runtime, owner }) => {
		if (owner === agent && state.runtimes.has(runtime)) state.pending = true;
	});
	agent.ctx.on("session/event", (session, event) => {
		if (session !== agent.session || event.type !== "user/message" || event.data.id !== state.proposed) return;
		state.pending = false;
		delete state.proposed;
	});
	return state;
}
/**
* Recovery instructions shared by startup, host reset, and runtime invalidation.
* @param agent - Agent whose environment is empty.
* @param name - Model-facing program entry.
* @returns A model-visible message for the owning Agent.
*/
function stateResetMessage(agent, name) {
	return createUserMessage({
		content: [{
			type: "text",
			text: `<system-reminder>\n${`This session has a fresh persistent PTC environment for \`${name}\`. Recreate variables and object handles before using them. Check files and completed external actions before repeating work.` + (agent.session.header.isSeeded ? " The parent session has its own environment." : "")}\n</system-reminder>`
		}],
		source: { kind: "ptc-mode" }
	});
}
/** Resolve standing authority for a runtime that enforces file policy. */
function resolveSandboxPolicy(ctx, exec) {
	const policy = ctx.get("sandboxPolicy");
	if (policy === void 0) throw new ToolContextUnavailableError("dsh-tools: confined PTC runtime requires sandboxPolicy");
	return policy.resolve(exec.agent === void 0 ? {} : { session: exec.agent.session });
}
/**
* Build a program transport using the shared nested-call scheduler.
* @param ctx - registry context owning policy listeners and active program cleanup.
* @param executor - shared invocation pipeline for nested calls.
* @param config - validated timeout-based tool-call allowance and concurrency limits.
* @param calls - Registry-owned cancellation and reset coordination.
* @param entry - Entry name, description, runtime, and program bindings.
* @returns the transport definition with runtime-dependent schema text.
*/
function createRunCodeTransport(ctx, executor, config, calls, entry) {
	const { maxSubCallsPerMinute, maxParallelSubCalls: maxParallel } = config;
	const toolName = entry.name;
	const getRuntime = entry.runtime;
	const tools = ctx.tools;
	const logger = ctx.logger;
	const dispatchScope = new AsyncLocalStorage();
	/** A failed log-content listener preserves the settled content and cannot fail the dispatch. */
	async function shapeDispatchLog(dispatch) {
		try {
			return await ctx.waterfall(scopeTarget(tools, dispatch.agent), "tools/ptc-dispatch-log", dispatch, () => Promise.resolve(dispatch.content));
		} catch (error) {
			logger.warn(`tools: ptc-dispatch-log listener failed for ${dispatch.name}: ${errorMessage(error)}; logging the original settled content`);
			return dispatch.content;
		}
	}
	const inspections = /* @__PURE__ */ new WeakMap();
	const readableImage = (ref) => {
		const attachments = ctx.get("attachments");
		const fs = ctx.get("fs");
		const access = attachments === void 0 || fs === void 0 ? void 0 : resolveImageAttachmentAccess(attachments, (path) => fs.processPathFromHostPath(path), ref);
		return access === void 0 ? void 0 : new PtcImage(access.readonlyPath, ref);
	};
	const programImage = (ref) => {
		const image = readableImage(ref);
		if (image === void 0) throw new Error("Image storage must expose a readable path in the program filesystem");
		return image;
	};
	ctx.on("agent/pre-step", async ({ agent }, next) => {
		const decision = await next();
		if (decision.kind !== "enter") return decision;
		const state = agent[retainedPrograms]?.get(toolName);
		await state?.releasing;
		if (!(state?.pending ?? agent.session.firstLiveSeq > 0) || !entry.visible(agent) || !getRuntime().retainsState) return decision;
		const message = stateResetMessage(agent, toolName);
		retainedProgram(agent, toolName, true).proposed = message.id;
		return {
			...decision,
			messages: [...decision.messages, message]
		};
	});
	const definition = defineTool({
		name: toolName,
		...entry.host === void 0 ? {} : { host: entry.host },
		description: TYPESCRIPT_FLAVOR.description,
		parameters: {
			code: {
				type: "string",
				required: true,
				description: TYPESCRIPT_FLAVOR.codeDescription
			},
			description: {
				type: "string",
				required: true,
				description: RUN_CODE_DESCRIPTION_PARAM_DESCRIPTION
			},
			...RUN_CODE_CONTROLS
		},
		output: {
			schema: {
				type: "object",
				additionalProperties: false,
				properties: {
					logs: {
						type: "array",
						required: true,
						items: { type: "string" }
					},
					outputTruncated: { type: "boolean" },
					sandbox: {
						type: "object",
						additionalProperties: false,
						properties: {
							mode: {
								type: "string",
								required: true,
								enum: [
									"read-only",
									"workspace-write",
									"danger-full-access"
								]
							},
							denied: {
								type: "boolean",
								required: true
							},
							enforcement: {
								type: "string",
								enum: ["full", "partial"]
							}
						}
					}
				}
			},
			render: (_args, value) => renderRunOutput(value, escalationGuidance(entry.sandboxMode()), void 0, toolName)
		},
		async execute(args, exec) {
			if (args.description.trim().length === 0) throw new ToolArgsError(["invalid description: expected a non-empty string"]);
			const runtime = getRuntime();
			const run = async (callSignal, standingPolicy, toolSignal) => {
				if (runtime.sandboxMode === void 0 && (args.sandbox_permissions !== void 0 || args.justification !== void 0)) throw new ToolArgsError(["sandbox_permissions and justification are not available for this PTC runtime"]);
				validateEscalationArgs(args.sandbox_permissions, args.justification);
				if (args.timeoutMs !== void 0 && runtime.timeout === void 0) throw new ToolArgsError(["timeoutMs is not available for this PTC runtime"]);
				if (args.timeoutMs !== void 0 && (!Number.isFinite(args.timeoutMs) || args.timeoutMs <= 0)) throw new ToolArgsError(["invalid timeoutMs: expected a positive finite number"]);
				let policy = standingPolicy;
				if (args.sandbox_permissions !== void 0 && args.justification !== void 0) {
					const confined = standingPolicy;
					const approvedMode = await approveEscalation({
						requestedMode: args.sandbox_permissions,
						justification: args.justification,
						effectiveMode: confined.mode,
						subject: "program"
					}, {
						approver: ctx.get("approval"),
						agent: exec.agent,
						callId: exec.callId,
						toolName,
						signal: callSignal
					});
					policy = {
						...confined,
						mode: approvedMode
					};
				}
				const cwd = await resolveWorkingDirectory(ctx, {
					...exec,
					signal: callSignal
				});
				callSignal.throwIfAborted();
				const runController = new AbortController();
				let workspaceSwitch;
				const onOuterAbort = () => {
					if (callSignal.reason instanceof WorkspaceRootChanged) workspaceSwitch = dispatchScope.getStore();
					runController.abort(callSignal.reason);
				};
				callSignal.addEventListener("abort", onOuterAbort, { once: true });
				let toolCallAttempts = 0;
				let maxSubCalls;
				const pendingQueue = [];
				const inFlight = /* @__PURE__ */ new Set();
				/** Tracked settle-event side work (log-content listener + append), drained at run settlement. */
				const logWork = /* @__PURE__ */ new Set();
				const commitQueue = [];
				let exclusiveActive = false;
				let driving = false;
				let driverRun = Promise.resolve();
				let wake;
				const wakeup = () => {
					const release = wake;
					wake = void 0;
					release?.();
				};
				/**
				* The single ordered lane. Each pass commits the head-of-line settled
				* dispatch (ordered post-execute), then starts the next queued entry if
				* its slot is free (ordered pre-execute), and otherwise sleeps until a
				* body settles or a new submission arrives. One run reaching the
				* empty-queues/empty-pool state is quiescence.
				*/
				const drive = () => {
					if (driving) return driverRun;
					driving = true;
					driverRun = (async () => {
						try {
							for (;;) {
								const signal = new Promise((resolve) => {
									wake = resolve;
								});
								const commitHead = commitQueue[0];
								if (commitHead !== void 0 && commitHead.settled) {
									commitQueue.shift();
									await commitHead.commit();
									if (commitHead.mode === "exclusive") exclusiveActive = false;
									continue;
								}
								const head = pendingQueue[0];
								if (head !== void 0) {
									if (runController.signal.aborted) {
										pendingQueue.shift();
										head.abandon();
										continue;
									}
									const mode = head.classify();
									if (!exclusiveActive && (mode === "exclusive" ? inFlight.size === 0 : inFlight.size < maxParallel)) {
										if (mode === "exclusive") exclusiveActive = true;
										head.mode = mode;
										pendingQueue.shift();
										commitQueue.push(head);
										await head.start();
										const flight = head.flight.finally(() => {
											inFlight.delete(flight);
											wakeup();
										});
										inFlight.add(flight);
										continue;
									}
								}
								if (pendingQueue.length === 0 && commitQueue.length === 0 && inFlight.size === 0) return;
								await signal;
							}
						} finally {
							driving = false;
							wake = void 0;
						}
					})();
					return driverRun;
				};
				/** Every dispatch settled AND committed; nothing can start (the run is aborted at call time). */
				const drainDispatches = async () => {
					await drive();
					while (logWork.size > 0) await Promise.allSettled([...logWork]);
				};
				const runOver = () => runController.signal.aborted;
				const runBinding = (schema) => async (rawArgs) => {
					const { name } = schema;
					const usesProgramImage = name === "read_image" || name === "cua";
					if (runOver()) throw new Error(`${toolName} run is over (${String(runController.signal.reason)}); ${name} not dispatched`);
					const n = ++toolCallAttempts;
					if (n > maxSubCalls) {
						const error = new ToolCallLimitExceededError(maxSubCalls, n, maxSubCallsPerMinute, toolName);
						runController.abort(error);
						throw error;
					}
					const normalized = jsonNormalizeArgs(rawArgs);
					const subCallId = brandString(`${String(exec.callId)}:ptc:${n}`);
					const controller = new AbortController();
					const stopDispatch = () => {
						if (workspaceSwitch !== controller) controller.abort(runController.signal.reason);
					};
					runController.signal.addEventListener("abort", stopDispatch, { once: true });
					const input = {
						callId: subCallId,
						rootCallId: exec.rootCallId,
						name,
						schema,
						arguments: normalized.dispatched,
						...exec.agent ? { agent: exec.agent } : {},
						...exec.toolStep !== void 0 ? { toolStep: exec.toolStep } : {},
						parent: {
							token: exec.token,
							host: exec.host
						},
						signal: AbortSignal.any([toolSignal, controller.signal])
					};
					const outcome = await new Promise((resolve, reject) => {
						let parked;
						const settle = (result, imageRemoved, programValue) => {
							resolve(result.isError ? {
								isError: true,
								message: result.error.message
							} : {
								isError: false,
								value: programValue ?? result.value,
								content: result.content,
								imageRemoved
							});
							const agent = exec.agent;
							if (agent === void 0) return;
							const task = (async () => {
								const logged = await shapeDispatchLog({
									exec,
									agent,
									subCallId,
									name,
									isError: result.isError,
									content: result.content
								});
								agent.session.append("tool/ptc-dispatch", {
									rootCallId: exec.rootCallId,
									parentCallId: exec.callId,
									subCallId,
									name,
									arguments: normalized.logged,
									isError: result.isError,
									...result.error?.info === void 0 ? {} : { error: result.error.info },
									content: logged,
									...result.meta === void 0 ? {} : { meta: result.meta }
								});
							})().finally(() => {
								logWork.delete(task);
							});
							logWork.add(task);
						};
						pendingQueue.push({
							flight: Promise.resolve(),
							settled: false,
							classify: () => executor.executionMode(input).kind,
							abandon: () => {
								reject(/* @__PURE__ */ new Error(`${toolName} run is over (${String(runController.signal.reason)}); ${name} tool call abandoned`));
							},
							async start() {
								exec.agent?.session.append("tool/ptc-dispatch-start", {
									rootCallId: exec.rootCallId,
									parentCallId: exec.callId,
									subCallId,
									name,
									arguments: normalized.logged
								});
								const prepared = await executor.prepare(input);
								if (prepared.kind === "dispatch") {
									this.flight = dispatchScope.run(controller, () => executor.dispatch(prepared.exec)).then((dispatchOutcome) => {
										parked = {
											kind: dispatchOutcome.kind,
											exec: prepared.exec,
											result: dispatchOutcome.result
										};
										this.settled = true;
									});
									return;
								}
								parked = {
									kind: prepared.kind,
									exec: prepared.exec,
									result: prepared.result
								};
								this.settled = true;
							},
							async commit() {
								/* v8 ignore next -- commit() runs only after `settled` flipped, which set parked. */
								if (parked === void 0) return;
								const result = await executor.complete(parked.exec, parked);
								const images = result.content.filter((block) => block.type === "image");
								let programValue;
								if (!usesProgramImage && !result.isError && images.length > 0) try {
									programValue = substituteProgramImages(result.value, images, readableImage);
								} catch (error) {
									logger.warn(`tools: ${name} result images stay in model context: ${errorMessage(error)}`);
								}
								const unboundImages = !usesProgramImage && !result.isError && images.length > 0 && programValue === void 0;
								if (workspaceSwitch === controller || unboundImages) exec.deferContext(createUserMessage({
									content: result.content,
									source: { kind: "ptc-mode" }
								}));
								for (const context of result.additionalContexts ?? []) exec.deferContext(context);
								if (result.concludesTurn) exec.concludeTurn();
								settle(result, parked.result.content.some((block) => block.type === "image") && images.length === 0, programValue);
								while (logWork.size > maxParallel) await Promise.race(logWork);
							}
						});
						wakeup();
						drive();
					}).finally(() => {
						runController.signal.removeEventListener("abort", stopDispatch);
					});
					if (runOver()) throw new Error(`${toolName} run is over (${String(runController.signal.reason)}); ${name} result discarded`);
					if (outcome.isError) throw new Error(outcome.message);
					if (usesProgramImage) {
						const images = outcome.content.filter((block) => block.type === "image");
						const first = images[0];
						if (first !== void 0 && images.length === 1) return programImage(first.attachment);
						if (outcome.imageRemoved) throw new Error("Image output was removed by a tool output policy.\n" + extractTextContent(outcome.content, { separator: "\n" }));
						if (name === "read_image" || images.length > 1) throw new Error("Image-producing tools must return exactly one image");
					}
					if (outcome.value !== null && typeof outcome.value === "object" && outcome.content.every((block) => block.type === "text")) return new PtcInspectableValue(outcome.value, outcome.content.map((block) => block.text).join("\n"));
					return outcome.value;
				};
				const binding = (schema) => {
					const execute = runBinding(schema);
					return (rawArgs, signal) => {
						if (signal === void 0) return execute(rawArgs);
						const onAbort = () => {
							runController.abort(signal.reason);
						};
						signal.addEventListener("abort", onAbort, { once: true });
						return execute(rawArgs).finally(() => {
							signal.removeEventListener("abort", onAbort);
						});
					};
				};
				const functions = Object.create(null);
				const schemas = entry.bindings(exec).map((definition) => projectToolSchema(definition, true));
				for (const schema of schemas) Object.defineProperty(functions, schema.name, {
					enumerable: true,
					value: binding(deepFreeze(schema))
				});
				let stateOwner;
				try {
					let result;
					try {
						stateOwner = policy?.mode === standingPolicy?.mode ? exec.agent : void 0;
						if (stateOwner !== void 0) {
							const agent = stateOwner;
							const state = retainedProgram(agent, toolName, false);
							let provider = runtime;
							for (;;) {
								const original = provider[symbols.original];
								if (original === void 0) break;
								provider = original;
							}
							if (!state.runtimes.has(provider)) {
								agent.ctx.effect(() => () => runtime.release(agent), "PTC retained environment");
								agent.ctx.on("session/event", (session, event) => {
									if (session !== agent.session || event.type !== "workspace-root/change" || calls.isActive(session.id)) return;
									const releasing = calls.reset(session.id, () => runtime.release(agent)).catch(() => void 0).finally(() => {
										if (state.releasing === releasing) delete state.releasing;
									});
									state.releasing = releasing;
								});
								state.runtimes.add(provider);
							}
						}
						const spec = runtime.resolve({
							program: args.code,
							discardCompletion: true,
							...stateOwner === void 0 ? {} : { stateOwner },
							bindings: [{
								global: "tools",
								functions,
								errorClass: {
									name: "ToolCallError",
									memberNameProperty: "toolName"
								}
							}],
							signal: runController.signal,
							...cwd !== void 0 ? { cwd } : {},
							...policy !== void 0 ? { sandboxPolicy: policy } : {},
							...args.timeoutMs !== void 0 ? { timeoutMs: args.timeoutMs } : {}
						});
						maxSubCalls = spec.timeoutMs === null ? Infinity : Math.floor(spec.timeoutMs / 6e4 * maxSubCallsPerMinute);
						result = await runtime.run(spec);
					} catch (error) {
						if (error instanceof HarnessError || isCancellation(error, callSignal)) throw error;
						throw new CodeRunFailedError(`code run failed: ${errorMessage(error)}`, "CODE_RUN_FAILED", { cause: error });
					} finally {
						runController.abort(`${toolName} settled`);
						await drainDispatches();
						if (stateOwner !== void 0 && callSignal.reason instanceof WorkspaceRootChanged) await runtime.release(stateOwner);
					}
					const logs = result.output.flatMap((block) => block.type === "text" ? [block.text] : []);
					const hasImages = result.output.some((block) => block.type === "image");
					if (result.error) {
						const limitError = runController.signal.reason instanceof ToolCallLimitExceededError ? runController.signal.reason : void 0;
						let failure;
						if (result.error.kind === "abort" && exec.signal.aborted && limitError === void 0) {
							failure = new HarnessError((runtime.retainsState ? `tool call aborted: ${result.error.message}` : "tool call aborted") + (result.outputTruncated ? "\nOutput was truncated." : ""), TOOL_ABORTED);
							failure.name = "AbortError";
						} else {
							const logsText = logs.length > 0 && !hasImages ? `\nCaptured output:\n${logs.join("")}` : "";
							const sandboxText = result.sandbox === void 0 ? "" : `${logsText.endsWith("\n") ? "" : "\n"}File sandbox: ${result.sandbox.mode}${result.sandbox.enforcement === void 0 ? "" : `; enforcement: ${result.sandbox.enforcement}`}${result.sandbox.denied ? "; operation denied" : ""}.`;
							const detail = callSignal.reason instanceof WorkspaceRootChanged && result.error.kind === "abort" ? callSignal.reason.message : result.error.message;
							const failureText = limitError === void 0 || limitError.message === detail ? detail : `${limitError.message}\n${detail}`;
							const truncation = result.outputTruncated ? "\nOutput was truncated." : "";
							failure = new CodeRunFailedError(`code run failed (${result.error.kind}): ${failureText}${logsText}${sandboxText}${result.sandbox?.denied ? escalationGuidance(runtime.sandboxMode) : ""}${truncation}`);
						}
						if (hasImages) inspections.set(exec, {
							failure: {
								error: {
									message: failure.message,
									info: {
										name: failure.name,
										code: failure.code
									}
								},
								content: [{
									type: "text",
									text: `Error: ${failure.message}`
								}]
							},
							output: result.output
						});
						throw failure;
					}
					const value = {
						logs,
						...result.outputTruncated ? { outputTruncated: true } : {},
						...result.sandbox === void 0 ? {} : { sandbox: result.sandbox }
					};
					if (hasImages) inspections.set(exec, {
						value,
						output: result.output
					});
					return value;
				} finally {
					callSignal.removeEventListener("abort", onOuterAbort);
				}
			};
			const policy = () => runtime.sandboxMode === void 0 ? void 0 : resolveSandboxPolicy(ctx, exec);
			return exec.agent === void 0 || runtime.sandboxMode === void 0 && !runtime.retainsState ? run(exec.signal, policy(), exec.signal) : calls.run(exec.agent.session.id, exec.signal, policy, run);
		},
		projectContent(exec, result) {
			const selected = inspections.get(exec);
			inspections.delete(exec);
			if (selected === void 0) return void 0;
			if (result.isError) {
				if (!isDeepStrictEqual(selected.failure, {
					error: result.error,
					content: result.content
				})) return void 0;
				return [...result.content, ...renderRunOutput({ logs: [] }, "", selected.output, toolName)];
			}
			if (selected.value === void 0 || !isDeepStrictEqual(selected.value, result.value)) return void 0;
			return renderRunOutput(selected.value, escalationGuidance(entry.sandboxMode()), selected.output, toolName);
		},
		presentCall: (args) => ({
			card: "generic",
			title: args.description,
			kind: "execute",
			rawInput: args.code
		})
	});
	Object.defineProperty(definition, "description", {
		enumerable: true,
		get: () => {
			const runtime = getRuntime();
			const instructions = runtime.executionInstructions;
			return (entry.description ?? resolveFlavor(runtime).description) + (instructions ? ` ${instructions}` : "") + " Each program starts in the Session's current directory. Running programs keep their initial directory." + escalationGuidance(runtime.sandboxMode);
		}
	});
	Object.defineProperty(definition, "parameters", {
		enumerable: true,
		get: () => {
			const runtime = getRuntime();
			return parameterSchemaSpecToJsonSchema({
				code: {
					type: "string",
					required: true,
					description: resolveFlavor(runtime).codeDescription
				},
				description: {
					type: "string",
					required: true,
					description: RUN_CODE_DESCRIPTION_PARAM_DESCRIPTION
				},
				...controlParameters(runtime)
			});
		}
	});
	return definition;
}
//#endregion
//#region lib/types/ts-types.js
/**
* PTC mode codegen: the pure projection from registered tool schemas to the TypeScript SDK
* text the model programs against (the `tools:sdk` prompt section). Sibling of
* `json-schema.ts` — `projectToolSchema()` (native function calling) and this module (the generated
* `declare const tools` API) are two projections of the same definitions.
* @module @deepseek-ai/dsh-tools/src/ts-types
*/
/** Property names that are valid bare TS identifiers; anything else is quoted. */
const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
/** Render an object key: bare when it is a valid identifier, quoted otherwise (every name stays reachable, no aliasing). */
function renderKey(name) {
	return IDENTIFIER.test(name) ? name : JSON.stringify(name);
}
/** One `indent`-deep line prefix (two spaces per level). */
function pad(indent) {
	return "  ".repeat(indent);
}
/** A one-line JSDoc block for a schema `description`, or no lines when there is none. */
function docLines(description, indent) {
	if (typeof description !== "string" || description.length === 0) return [];
	const collapsed = description.replace(/\s+/g, " ").trim();
	return [`${pad(indent)}/** ${collapsed.replaceAll("*/", String.raw`*\/`)} */`];
}
/** Render one scalar already validated by the unified schema boundary. */
function renderScalar(value) {
	return JSON.stringify(value);
}
/** Render a validated scalar `const`/`enum`, falling back to the broad type. */
function renderConstrainedScalar(node, type) {
	const broad = type === "integer" ? "number" : type;
	if (Object.hasOwn(node, "const")) return renderScalar(node.const);
	if (Object.hasOwn(node, "enum")) return node.enum.map(renderScalar).join(" | ");
	return broad;
}
/** Build one document from captured parts while retaining the legacy array-parenthesization test. */
function typeDocumentFrom(parts) {
	return {
		parts,
		containsUnionOrIntersection: parts.some((part) => typeof part === "string" ? part.includes("|") || part.includes("&") : part.containsUnionOrIntersection)
	};
}
/** Build a small document without an intermediate array at each call site. */
function typeDocument(...parts) {
	return typeDocumentFrom(parts);
}
/** Flatten a nested document with an explicit work stack. */
function flattenTypeDocument(document) {
	const chunks = [];
	const tasks = [document];
	for (let task = tasks.pop(); task !== void 0; task = tasks.pop()) {
		if (typeof task === "string") {
			chunks.push(task);
			continue;
		}
		for (let index = task.parts.length - 1; index >= 0; index--) {
			const part = task.parts[index];
			/* v8 ignore next -- the loop is bounded by the captured part count. */
			if (part !== void 0) tasks.push(part);
		}
	}
	return chunks.join("");
}
/** Initialize one schema-render frame with empty aggregation state. */
function schemaRenderFrame(node, indent) {
	return {
		node,
		indent,
		phase: "start",
		children: [],
		childIndex: 0,
		childDocuments: [],
		entries: []
	};
}
/** Render an already asserted schema to a composable document. */
function renderSupportedSchema(schema, indent) {
	const frames = [schemaRenderFrame(schema, indent)];
	let rootDocument;
	const finish = (document) => {
		frames.pop();
		const parent = frames.at(-1);
		if (parent === void 0) rootDocument = document;
		else parent.childDocuments.push(document);
	};
	while (frames.length > 0) {
		const frame = frames.at(-1);
		/* v8 ignore next -- the loop condition guarantees a current frame. */
		if (frame === void 0) break;
		if (frame.phase === "children") {
			if (frame.childIndex < frame.children.length) {
				const child = frame.children[frame.childIndex];
				/* v8 ignore next -- childIndex is bounded by children.length. */
				if (child === void 0) throw new Error("missing schema render child");
				frame.childIndex++;
				frames.push(schemaRenderFrame(child.node, child.indent));
				continue;
			}
			if (frame.kind === "oneOf") {
				const parts = [];
				for (let index = 0; index < frame.childDocuments.length; index++) {
					if (index > 0) parts.push(" | ");
					const child = frame.childDocuments[index];
					/* v8 ignore next -- child documents correspond one-to-one with children. */
					if (child !== void 0) parts.push(child);
				}
				finish(typeDocumentFrom(parts));
				continue;
			}
			if (frame.kind === "array") {
				const child = frame.childDocuments[0];
				/* v8 ignore next -- array frames always schedule exactly one child. */
				if (child === void 0) throw new Error("missing array item type");
				finish(child.containsUnionOrIntersection ? typeDocument("(", child, ")[]") : typeDocument(child, "[]"));
				continue;
			}
			const required = new Set(frame.node.required);
			const parts = ["{"];
			for (let index = 0; index < frame.entries.length; index++) {
				const entry = frame.entries[index];
				const child = frame.childDocuments[index];
				/* v8 ignore next -- object entries and child documents have the same length. */
				if (entry === void 0 || child === void 0) throw new Error("missing object property type");
				const [name, prop] = entry;
				for (const line of docLines(prop.description, frame.indent + 1)) parts.push("\n", line);
				parts.push("\n", `${pad(frame.indent + 1)}${renderKey(name)}${required.has(name) ? "" : "?"}: `, child, ";");
			}
			parts.push("\n", `${pad(frame.indent)}}`);
			const declared = typeDocumentFrom(parts);
			finish(frame.node.additionalProperties === false ? declared : typeDocument(declared, " & Record<string, JsonValue>"));
			continue;
		}
		const node = frame.node;
		if (node.oneOf !== void 0) {
			frame.kind = "oneOf";
			frame.children = Array.from(node.oneOf, (child) => ({
				node: child,
				indent: frame.indent
			}));
			frame.childIndex = 0;
			frame.childDocuments = [];
			frame.phase = "children";
			continue;
		}
		if (node.type === void 0) {
			finish(typeDocument("JsonValue"));
			continue;
		}
		switch (node.type) {
			case "string":
			case "number":
			case "integer":
			case "boolean":
			case "null":
				finish(typeDocument(renderConstrainedScalar(node, node.type)));
				break;
			case "array":
				if (node.items === void 0) finish(typeDocument("JsonValue[]"));
				else {
					frame.kind = "array";
					frame.children = [{
						node: node.items,
						indent: frame.indent
					}];
					frame.childIndex = 0;
					frame.childDocuments = [];
					frame.phase = "children";
				}
				break;
			case "object": {
				const open = node.additionalProperties !== false;
				const entries = Object.entries(node.properties ?? {});
				if (entries.length === 0) finish(typeDocument(open ? "Record<string, JsonValue>" : "Record<string, never>"));
				else {
					frame.kind = "object";
					frame.entries = entries;
					frame.children = entries.map(([, child]) => ({
						node: child,
						indent: frame.indent + 1
					}));
					frame.childIndex = 0;
					frame.childDocuments = [];
					frame.phase = "children";
				}
				break;
			}
			/* v8 ignore next -- assertSupportedJsonSchema narrowed this closed type union. */
			default: finish(typeDocument("unknown"));
		}
	}
	/* v8 ignore next -- every root frame produces one document. */
	return rootDocument ?? typeDocument("unknown");
}
/**
* Map one enforced JSON-Schema node to a TypeScript type literal. Supports
* every unified schema construct and returns `unknown` for malformed or
* unsupported inputs without throwing.
* @param schema - the JSON-Schema node (any shape; hostile inputs degrade).
* @param indent - the indentation level for nested object members.
* @returns the TS type text (multi-line for objects with properties).
*/
function jsonSchemaToTs(schema, indent = 0) {
	try {
		assertSupportedJsonSchema(schema);
		return flattenTypeDocument(renderSupportedSchema(schema, indent));
	} catch {
		return "unknown";
	}
}
/** Render the argument and call instructions for the selected execution syntax. */
function renderSdkInstructions(programFormat) {
	return `## Writing code for run_code

\`run_code\` takes two required arguments: \`code\`, ${programFormat === "function-body" ? "the body of an async TypeScript function (erasable syntax only — no `enum` or namespaces; type annotations are advisory, the code runs type-stripped)" : "the program to execute"}, and \`description\`, a short summary of what the program does. The declarations below are SDK bindings for this program. A declaration does not make its name a directly callable tool; only names supplied as separate tool schemas may be called directly.`;
}
/** Render tool execution and output instructions for the selected execution syntax. */
function renderSdkProgramInstructions() {
	return `Inside the program:

- Call tools as \`await tools.name(args)\` — quoted access for exotic names: \`tools["my-tool"](args)\`. Every call resolves to its declared value, which may be an Image. Tool arguments must be lossless JSON.
- A FAILED tool call rejects with \`ToolCallError\`, whose \`toolName\` identifies the failed tool and whose \`message\` is human-readable — \`try/catch\` it to handle and continue.
- Independent read-only calls MAY overlap under \`Promise.all\` (safe calls run concurrently; mutating calls run alone, in submission order). Sequence dependent work with \`await\`.
- Show selected values and images with \`inspect(...values)\`; every other intermediate result stays out of the conversation, so extract just what you need.
- Inspecting a tool result directly shows the text that tool call returns; for example, \`inspect(await tools.read({ file_path: 'README.md' }))\` prints its line-numbered content.

Program-only SDK bindings:`;
}
/** Whether one string schema accepts the literal used by the bash example. */
function acceptsExampleString(schema, value) {
	return schema?.type === "string" && (schema.const === void 0 || schema.const === value) && (schema.enum === void 0 || schema.enum.includes(value));
}
/** Render the bash example only when its literal arguments satisfy the current parameter schema. */
function renderBashExample(schemas) {
	const bash = schemas.find((schema) => schema.name === "bash");
	if (bash === void 0) return "";
	const parameters = bash.parameters;
	if (parameters.type !== "object") return "";
	const required = parameters.required ?? [];
	if (required.some((name) => name !== "command" && name !== "description")) return "";
	if (!acceptsExampleString(parameters.properties?.command, "pwd")) return "";
	const needsDescription = required.includes("description");
	if (needsDescription && !acceptsExampleString(parameters.properties?.description, "Show current directory")) return "";
	return ` When no separate \`bash\` schema is supplied, invoke a declared \`bash\` binding inside \`run_code\`:\n\n\`run_code({ code: "${`inspect(await tools.bash({ ${needsDescription ? "description: 'Show current directory', " : ""}command: 'pwd' }))`}", description: "Show current directory" })\``;
}
/**
* Render the full `tools:sdk` prompt section: the fixed usage instructions
* plus one `declare const tools` interface covering every given tool.
* Deterministic — tools are emitted in lexicographic name order, so an
* unchanged tool set produces byte-identical text across assemblies. The sort
* is not a total order on byte-equal names, so two schemas sharing a name
* would render in argument order; the caller's visible-capability map is keyed
* by name, so the input never carries a duplicate.
* @param schemas - the tool schemas to declare (the caller excludes
*   `run_code` itself).
* @param programFormat - Runtime syntax selecting function-body, REPL, or Script instructions and examples.
* @returns the complete section text.
*/
function renderToolsSdk(schemas, programFormat = "function-body") {
	const sorted = [...schemas].sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
	const argsMembers = [];
	const outputMembers = [];
	for (const schema of sorted) {
		argsMembers.push(...docLines(schema.description, 1));
		argsMembers.push(`${pad(1)}${renderKey(schema.name)}: ${jsonSchemaToTs(schema.parameters, 1)};`);
		const output = schema.name === "read_image" ? "Image" : `${schema.name === "cua" ? "Image | " : ""}${jsonSchemaToTs(schema.output, 1)}`;
		outputMembers.push(`${pad(1)}${renderKey(schema.name)}: ${output};`);
	}
	const declaration = [
		"declare class Image { private constructor(); readonly attachmentId: string; readonly path: string; readonly width: number; readonly height: number; }",
		"declare function inspect(...values: unknown[]): void;",
		`interface ToolArgsMap {${argsMembers.length > 0 ? `\n${argsMembers.join("\n")}\n` : ""}}`,
		`interface ToolOutputMap {${outputMembers.length > 0 ? `\n${outputMembers.join("\n")}\n` : ""}}`,
		"type ToolName = keyof ToolOutputMap",
		[
			"declare class ToolCallError extends Error {",
			"  readonly name: \"ToolCallError\";",
			"  readonly toolName: ToolName;",
			"}"
		].join("\n"),
		[
			"declare const tools: {",
			"  [K in ToolName]: (args: ToolArgsMap[K]) => Promise<ToolOutputMap[K]>;",
			"}"
		].join("\n")
	].join("\n\n");
	const jsonValue = "type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue }";
	const instructions = renderSdkInstructions(programFormat);
	const programInstructions = renderSdkProgramInstructions();
	return `${instructions}${renderBashExample(sorted)}\n\n${programInstructions}\n\n\`\`\`ts\n${jsonValue}\n\n${declaration}\n\`\`\``;
}
//#endregion
//#region lib/types/config.js
/** Configuration shared by plugin mounting and direct registry construction. @module */
/** Validated timeout-based call allowance and concurrency; parallelism of one makes subcalls serial. */
const Config = z.object({
	maxSubCallsPerMinute: z.natural().min(1).default(1024),
	maxParallelSubCalls: z.natural().min(1).default(10)
});
//#endregion
//#region lib/types/index.js
const PTC_ONLY_INSTRUCTION = `\`${RUN_CODE_NAME}\` is the only tool you can call directly — a tool call naming any other tool fails. Reach every tool the SDK declares below from inside the program.`;
const offersBinding = Symbol("PTC SDK binding lookup");
/**
* Registry with one directly callable program entry. Its registrations and
* included entries are bindings that programs call through the shared
* invocation pipeline; they are not entries, so a model-direct call to a
* binding fails as `UNKNOWN_TOOL`.
*/
var PtcToolRegistry = class {
	ctx;
	options;
	/** Program call allowance and concurrency, shared by root and included registries. */
	static Config = Config;
	bindingEntries;
	stepBindings = /* @__PURE__ */ new WeakMap();
	pipeline;
	calls;
	entry;
	/**
	* @param ctx - owning context: policy events, runtime and working-directory lookup, and program cleanup on disposal.
	* @param options - entry name, optional description and fixed runtime, and program call limits.
	* @throws Error when the limits are invalid.
	* @throws ToolContextUnavailableError when a fixed runtime is not TypeScript.
	*/
	constructor(ctx, options) {
		this.ctx = ctx;
		this.options = options;
		const runtime = options.runtime === void 0 ? void 0 : requireRuntimeLanguage(options.runtime);
		const config = Config(options.config ?? {});
		const name = options.name;
		this.bindingEntries = new ToolEntries(`PTC registry "${name}"`);
		this.calls = new PtcCalls(ctx);
		this.pipeline = new ToolExecutionPipeline(ctx, { get: (called, scope, toolStep) => this.binding(called, scope, toolStep) });
		this.entry = createRunCodeTransport(ctx, this.pipeline, config, this.calls, {
			name,
			...options.description === void 0 ? {} : { description: options.description },
			...options.host === void 0 ? {} : { host: options.host },
			runtime: runtime === void 0 ? () => requirePtcRuntime(ctx) : () => runtime,
			sandboxMode: () => (runtime ?? ctx.get("ptcRuntime"))?.sandboxMode,
			bindings: (exec) => this.bindings(exec.agent, exec.toolStep),
			visible: (agent) => ctx.tools.getAll(agent).some((root) => root === this.entry || root[offersBinding]?.(this.entry, agent) === true)
		});
		this.entry[offersBinding] = (definition, agent) => this.bindingEntries.get(definition.name, agent) === definition;
	}
	/**
	* Add one program binding.
	* @param tool - definition programs call as `tools.<name>`.
	* @returns the disposer that removes this binding.
	*/
	register(tool) {
		return this.bindingEntries.register(tool);
	}
	/**
	* Bind another registry's entries in programs. As a root, the registry
	* receives the registrations its scope sees from `ctx.tools.setRoot()`.
	* @param registry - live source of bindings.
	* @returns the disposer that removes this inclusion.
	*/
	include(registry) {
		return this.bindingEntries.include(registry);
	}
	get(name) {
		return name === this.entry.name ? this.entry : void 0;
	}
	getAll() {
		return [this.entry];
	}
	/**
	* List the bindings programs receive. With a model step, the first query
	* pins the step's bindings, so its declarations and program calls agree.
	* @param scope - viewing scope without a model step.
	* @param toolStep - model step whose Agent views the bindings.
	* @returns binding definitions in registration order, then inclusion order.
	* @throws ToolCompositionError when a binding name has several definitions or an inclusion cycles.
	*/
	bindings(scope, toolStep) {
		return toolStep === void 0 ? this.bindingEntries.resolveAll(scope) : [...this.declaredBindings(toolStep).values()];
	}
	/**
	* Test whether a model step declares this registry's program entry, or an
	* entry an execution host registry derived from it.
	* @param toolStep - assembled step, or undefined outside a model step.
	* @returns whether prompt guidance for this entry applies.
	*/
	declaredBy(toolStep) {
		return toolStep?.declarations.some((declared) => derivesFrom(declared, this.entry)) === true;
	}
	/**
	* Render TypeScript declarations for the bindings a step's programs call.
	* @param toolStep - model step that declares this registry's entry.
	* @returns the SDK section text.
	* @throws ToolContextUnavailableError when no TypeScript runtime is available.
	*/
	renderSdk(toolStep) {
		const runtime = this.options.runtime ?? requirePtcRuntime(this.ctx);
		return renderToolsSdk(this.bindings(toolStep.agent, toolStep).map((definition) => ({
			...projectToolSchema(definition, false),
			output: definition.output.schema
		})), runtime.programFormat);
	}
	/**
	* Clear one Agent's retained environment without executing program code.
	* @param agent - Exact owner supplied to program executions.
	* @returns After process and nested-call cleanup.
	* @throws Error if no supported runtime is available, without changing admission.
	* @throws CodeResetFailedError if the runtime does not retain state, without changing admission;
	* or if cleanup fails, blocking programs until a reset retry succeeds.
	*/
	async reset(agent) {
		const runtime = this.options.runtime ?? requirePtcRuntime(this.ctx);
		if (!runtime.retainsState) throw new CodeResetFailedError("The PTC runtime does not retain an environment");
		try {
			await this.calls.reset(agent.session.id, () => runtime.release(agent));
		} catch (error) {
			throw new CodeResetFailedError(`Program environment reset failed: ${errorMessage(error)}. State may not be cleared; retry the host reset before running more code.`);
		}
	}
	/**
	* Select this registry as the root of the scope it was constructed in. It
	* binds every tool registered for the scope's Agents and declares them in
	* the system prompt of each step that declares its entry. The registry keeps
	* those registrations after the root unloads, so accepted batches settle
	* their programs' calls.
	* @returns the disposer that removes the root selection and its prompt sections.
	* @throws Error when the scope already has a live root, before any contribution.
	*/
	mountRoot() {
		const { ctx } = this;
		const registry = this;
		return ctx.effect(function* () {
			yield ctx.tools.setRoot(registry);
			yield ctx.systemPrompt.section({
				name: "tools:ptc-only",
				order: ctx.systemPrompt.getSectionOrder("PTC_ONLY"),
				interpolate: false,
				text: ({ toolStep }) => registry.declaredBy(toolStep) ? PTC_ONLY_INSTRUCTION : ""
			});
			yield ctx.systemPrompt.section({
				name: "tools:sdk",
				order: ctx.systemPrompt.getSectionOrder("TOOLS_SDK"),
				interpolate: false,
				text: ({ toolStep }) => toolStep !== void 0 && registry.declaredBy(toolStep) ? registry.renderSdk(toolStep) : ""
			});
		}, "ptc-tool-registry.root");
	}
	binding(name, scope, toolStep) {
		const current = this.bindingEntries.get(name, scope);
		if (current === void 0 || toolStep === void 0) return current;
		return this.declaredBindings(toolStep).get(name) === current ? current : void 0;
	}
	declaredBindings(toolStep) {
		let declared = this.stepBindings.get(toolStep);
		if (declared === void 0) {
			declared = new Map(this.bindingEntries.resolveAll(toolStep.agent).map((definition) => [definition.name, definition]));
			this.stepBindings.set(toolStep, declared);
		}
		return declared;
	}
};
/** Cordis plugin name. */
const name = "ptc-tool-registry";
/** Activate the root only while its registry, prompt service, and runtime are available. */
const inject = [
	"tools",
	"systemPrompt",
	"ptcRuntime"
];
/**
* Select a PTC root with the `run_code` entry in the mounting scope.
* Schema projection and execution reject unsupported runtime languages.
* @param ctx - context owning the root selection and its lifetime.
* @param config - timeout-based program call allowance and concurrency limits.
*/
function apply(ctx, config) {
	new PtcToolRegistry(ctx, {
		name: RUN_CODE_NAME,
		config,
		host: "bound"
	}).mountRoot();
}
/** Whether an entry is `definition` or was derived from it through `origin`. */
function derivesFrom(entry, definition) {
	for (let current = entry; current !== void 0; current = current.origin) if (current === definition) return true;
	return false;
}
//#endregion
export { CodeResetFailedError, CodeRunFailedError, Config, PtcToolRegistry, apply, inject, jsonSchemaToTs, name, renderToolsSdk };
