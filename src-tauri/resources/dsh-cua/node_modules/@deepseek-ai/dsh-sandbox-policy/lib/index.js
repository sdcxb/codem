import { isAbsolute } from "node:path";
import { Service } from "@deepseek-ai/cordis";
import { z } from "zod";
import z$1 from "@deepseek-ai/schemastery";
import { SandboxInvalidRootError } from "@deepseek-ai/dsh-sandbox";
//#region lib/types/session-mode.js
/**
* Per-session sandbox-mode override: the session log as the store. A runtime
* switch (a UI policy control or test scenario) is recorded as one
* `sandbox/mode` event on the session it applies to;
* `effective = projection state ?? the deployment default`, so an override
* survives restart by replay, two sessions can never see each other's state,
* and there is no external config store. The event is log-only (the
* `approval/*` precedent): the policy owner projects the fold into each model
* request, while enforcing tools report operation-specific boundary markers.
* EXECUTION honors the same fold through `ctx.sandboxPolicy.resolve()` — it
* stamps the mode together with the calling session's workspace root onto each
* capability call, weakest-precedence beneath an escalation grant.
*
* The override is policy state shared by every enforcing family (bash and
* filesystem alike), so it lives here in the policy package rather than in any
* one capability's seam.
*
* @module dsh-sandbox-policy/session-mode
*/
/** Every {@link SandboxMode}, for option advertisement and runtime validation of untrusted mode strings. */
const SANDBOX_MODES = [
	"read-only",
	"workspace-write",
	"danger-full-access"
];
/**
* THE write path for a session's sandbox-mode override: appends exactly one
* `sandbox/mode` event — the switch IS its event; nothing mutates mode state
* out of band. Takes effect on the session's next confined call (bash or fs)
* — consumers read the shared projection state.
* @param session - the session the override belongs to.
* @param mode - the mode every subsequent confined call in this session runs
*   under (until the next switch).
*/
function setSandboxMode(session, mode) {
	session.append("sandbox/mode", { mode });
}
//#endregion
//#region lib/types/index.js
/**
* The sandbox POLICY home (`ctx.sandboxPolicy`): the single owner of the
* deployment's sandbox fallbacks plus per-session resolution: the file-effect
* {@link SandboxMode}, the `workspace-write` root, the explicit extra writable
* directories from configuration and live Session registrations, and the override
* kit (the `sandbox/mode` event, its fold, and its write path; the fold is the
* `sandboxMode` session-projection unit
* registered here, while the event and write path come from
* `./session-mode.ts`).
* Before each agent request, the owner also contributes the resolved policy to
* the cache-safe runtime-context snapshot. The agent loop logs that snapshot as
* model history, so replay reconstructs the same mode and root the enforcing
* consumers resolve without rewriting the stable system prompt.
*
* Enforcing filesystem, one-shot bash, and terminal backends read the SAME
* resolved policy here. The context describes that policy without inventorying
* capabilities, while each backend retains its own enforcement dialect and each
* tool owns its operation-specific denial and escalation guidance. The service
* reads session state once at each operation boundary; executors and providers
* remain session-free.
*
* @module @deepseek-ai/dsh-sandbox-policy
*/
/** Whether a path is usable as an execution-world grant: absolute and free of NUL bytes. */
function isExecutionWorldPath(path) {
	return isAbsolute(path) && !path.includes("\0");
}
/**
* Validate and detach the configured extra writable directories. They stay in
* their execution-world spelling here: a local host must not canonicalize a
* remote path. The enforcing host validates each physical directory before granting.
* @param roots - the configured extra roots, or the empty schema default.
* @returns a frozen copy, or `undefined` when no extra grant exists.
*/
function resolveAdditionalWritableRoots(roots) {
	if (roots === void 0 || roots.length === 0) return void 0;
	for (const root of roots) if (!isAbsolute(root) || root.includes("\0")) throw new Error("sandbox-policy: writable directories must be absolute execution-world paths without NUL bytes");
	return Object.freeze([...new Set(roots)]);
}
/** Render the policy without claiming which capabilities are mounted. */
function renderPolicyContext(policy) {
	switch (policy.mode) {
		case "read-only": return "Current DSH file policy: read-only. Any available operation enforced by the DSH file sandbox cannot modify files in the standing mode. Do not refuse a required modification from this policy alone: try an available tool normally and follow any denial and escalation guidance it returns.";
		case "workspace-write": {
			const additional = policy.additionalWritableRoots;
			const extra = additional === void 0 ? "" : ` Additional writable directories: ${JSON.stringify(additional)}. On Windows, these additional grants apply to file tools only, not sandboxed processes.`;
			return `Current DSH file policy: workspace-write. Any available operation enforced by the DSH file sandbox may modify files under the session workspace: ${JSON.stringify(policy.workspaceRoot)}.${extra} Some platform temporary areas may also be writable.`;
		}
		case "danger-full-access": return "Current DSH file policy: danger-full-access. The DSH file sandbox does not restrict file modifications by available operations.";
		/* v8 ignore next 4 -- SandboxMode is a typed same-process closed union; this branch is only the static exhaustiveness guard. */
		default: {
			const mode = policy.mode;
			throw new Error(`unreachable sandbox mode: ${String(mode)}`);
		}
	}
}
/** The sandbox-mode projection's state schema (state equals the public shape). */
const sandboxModeStateSchema = z.union([
	z.literal("read-only"),
	z.literal("workspace-write"),
	z.literal("danger-full-access")
]).nullable();
/**
* The sandbox-policy service (`ctx.sandboxPolicy`). Owns the deployment
* default mode, fallback workspace root, session-scoped directory grants, and
* request-time policy section. Tool layers call {@link resolve} for each execution so a session's
* mode and current workspace root travel together to every enforcing capability.
*/
var SandboxPolicyService = class extends Service {
	static Config = z$1.object({
		mode: z$1.union([
			"read-only",
			"workspace-write",
			"danger-full-access"
		]).default("read-only"),
		workspaceRoot: z$1.string(),
		additionalWritableRoots: z$1.array(z$1.string()).default([])
	});
	static inject = ["sessionProjections"];
	/** The deployment default mode — the fallback beneath a session override. */
	defaultMode;
	/** The absolute `workspace-write` fallback root for calls without a session cwd. */
	workspaceRoot;
	/** The frozen extra writable directories shared by every resolved policy, or `undefined` for none. */
	additionalWritableRoots;
	/** Independently owned grants for each live Session; never restored from its log. */
	writableRootRegistrations = /* @__PURE__ */ new WeakMap();
	sandboxModeProjectionHandle;
	constructor(ctx, config) {
		super(ctx, "sandboxPolicy");
		this.defaultMode = config.mode;
		const workspaceRoot = config.workspaceRoot ?? process.cwd();
		if (!isExecutionWorldPath(workspaceRoot)) throw new Error("sandbox-policy: workspace root must be an absolute execution-world path without NUL bytes");
		this.workspaceRoot = workspaceRoot;
		this.additionalWritableRoots = resolveAdditionalWritableRoots(config.additionalWritableRoots);
	}
	async [Service.init]() {
		const ctx = this.ctx;
		this.sandboxModeProjectionHandle = await ctx.sessionProjections.register({
			key: "sandboxMode",
			stateVersion: 1,
			stateSchema: sandboxModeStateSchema,
			init: () => null,
			apply: (state, event) => event.type === "sandbox/mode" ? event.data.mode : state
		});
		ctx.inject(["systemPrompt"], (scope) => {
			scope.systemPrompt.context({
				name: "sandbox:policy",
				order: scope.systemPrompt.getContextOrder("SANDBOX_POLICY"),
				text: (context) => {
					const session = context.agent?.session;
					return session === void 0 ? "" : renderPolicyContext(this.contextPolicy(session));
				}
			});
		});
	}
	/**
	* The policy the model reads: the resolved one or, while a selected execution host is the agent's only machine, the
	* policy that host's calls carry as `remoteSandboxPolicy` derives it: rooted at the selected directory, without this
	* machine's additional writable directories.
	*/
	contextPolicy(session) {
		const policy = this.resolve({ session });
		if (this.ctx.get("toolExecHosts")?.allowHostSwitch !== false) return policy;
		const onlyHost = this.ctx.get("workingDirectory")?.host(session);
		if (onlyHost === void 0) return policy;
		return {
			mode: policy.mode,
			workspaceRoot: onlyHost.cwd
		};
	}
	/**
	* Resolve the complete policy for one capability call. An approved explicit
	* mode outranks the session's last `sandbox/mode` event, which outranks the
	* deployment default. A session's working directory is its workspace-write
	* boundary, so a Host move of the Session moves the boundary; the configured
	* root is the fallback for agentless calls and, without the working-directory
	* service, sessions without a header directory. Configured extra roots and
	* this Session's active registrations are snapshotted together; existing
	* operations and processes keep their policy.
	* @param request - optional session and approved mode override.
	* @returns the fully resolved per-call mode and absolute workspace root.
	* @throws `SandboxInvalidRootError` (`SANDBOX_INVALID_ROOT`) when the session's directory is
	*   relative or contains a NUL byte.
	*/
	resolve(request = {}) {
		const { session } = request;
		const registrations = session === void 0 ? void 0 : this.writableRootRegistrations.get(session);
		const additionalWritableRoots = registrations === void 0 ? this.additionalWritableRoots : resolveAdditionalWritableRoots([...this.additionalWritableRoots ?? [], ...registrations.values()]);
		return {
			mode: request.mode ?? (session === void 0 ? void 0 : this.overrideOf(session)) ?? this.defaultMode,
			workspaceRoot: this.sessionWorkspaceRoot(session),
			...additionalWritableRoots === void 0 ? {} : { additionalWritableRoots },
			...session === void 0 ? {} : { sessionId: session.id }
		};
	}
	/**
	* The workspace-write boundary: the session's directory from the working-directory service; without
	* that service its header directory, else the configured root.
	*/
	sessionWorkspaceRoot(session) {
		if (session === void 0) return this.workspaceRoot;
		const cwd = this.ctx.get("workingDirectory")?.get(session) ?? session.header.cwd;
		if (cwd === void 0) return this.workspaceRoot;
		if (!isExecutionWorldPath(cwd)) throw new SandboxInvalidRootError(cwd, "the Session working directory must be an absolute execution-world path without NUL bytes", "sandbox workspace root");
		return cwd;
	}
	/**
	* Permit writes under one directory in this Session's future workspace-write
	* operations. The calling context owns the effect; disposal removes only this
	* registration. Other grants to the directory remain effective. Existing
	* operations and persistent processes retain their resolved permissions.
	* Grants are runtime-only and must be registered again after resume or fork.
	* On Windows, only harness file tools honor extra grants; process permissions stay unchanged.
	* @param session - exact live Session receiving the grant; other Sessions and agentless calls are unaffected.
	* @param directory - absolute execution-world path; execution rejects missing, non-directory, or symlinked paths.
	* @returns the exact Cordis effect disposer for this registration.
	* @throws when the directory is relative or contains a NUL byte.
	*/
	registerWritableRoot(session, directory) {
		resolveAdditionalWritableRoots([directory]);
		return this.ctx.effect(() => {
			let registrations = this.writableRootRegistrations.get(session);
			if (registrations === void 0) {
				registrations = /* @__PURE__ */ new Map();
				this.writableRootRegistrations.set(session, registrations);
			}
			const key = Symbol();
			registrations.set(key, directory);
			return () => {
				registrations.delete(key);
				if (registrations.size === 0) this.writableRootRegistrations.delete(session);
			};
		}, "sandboxPolicy.registerWritableRoot()");
	}
	/**
	* Read the session override without applying the deployment default.
	* @param session - session whose log supplies the override.
	* @returns the last logged mode, or `undefined` without one.
	*/
	overrideOf(session) {
		return this.sandboxModeProjectionHandle.stateOf(session) ?? void 0;
	}
};
//#endregion
export { SANDBOX_MODES, SandboxPolicyService, SandboxPolicyService as default, setSandboxMode };
