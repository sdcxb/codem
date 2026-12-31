import { Service } from "@deepseek-ai/cordis";
import { HarnessError } from "@deepseek-ai/dsh-error";
import { assertNever } from "@deepseek-ai/dsh-util-values";
import { accessSync, constants, realpathSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { relative } from "node:path";
//#region lib/types/locales.js
/** Locale-owned sandbox approval text; audit inputs remain verbatim. */
/** English escalation messages. */
const en = {
	escalation: (mode, justification) => `Allow this operation with ${mode} permissions: ${justification}`,
	escalationIn: (mode, host, directory, justification) => `Allow this operation on ${host} in ${directory} with ${mode} permissions: ${justification}`
};
/** Chinese escalation messages. */
const zh = {
	escalation: (mode, justification) => `允许本次操作使用 ${mode} 权限：${justification}`,
	escalationIn: (mode, host, directory, justification) => `允许本次操作在 ${host} 的 ${directory} 中使用 ${mode} 权限：${justification}`
};
/** Japanese escalation messages. */
const ja = {
	escalation: (mode, justification) => `${mode} 権限でこの操作を許可します：${justification}`,
	escalationIn: (mode, host, directory, justification) => `${mode} 権限で ${host} の ${directory} におけるこの操作を許可します：${justification}`
};
/** Spanish dictionary, checked against the English keys. */
const es = {
	escalation: (mode, justification) => `Permitir esta operación con permisos ${mode}: ${justification}`,
	escalationIn: (mode, host, directory, justification) => `Permitir esta operación en ${host} dentro de ${directory} con permisos ${mode}: ${justification}`
};
/** French dictionary, checked against the English keys. */
const fr = {
	escalation: (mode, justification) => `Autoriser cette opération avec les permissions ${mode} : ${justification}`,
	escalationIn: (mode, host, directory, justification) => `Autoriser cette opération sur ${host} dans ${directory} avec les permissions ${mode} : ${justification}`
};
/** German dictionary, checked against the English keys. */
const de = {
	escalation: (mode, justification) => `Diesen Vorgang mit ${mode}-Berechtigungen zulassen: ${justification}`,
	escalationIn: (mode, host, directory, justification) => `Diesen Vorgang auf ${host} in ${directory} mit ${mode}-Berechtigungen zulassen: ${justification}`
};
/** Russian dictionary, checked against the English keys. */
const ru = {
	escalation: (mode, justification) => `Разрешить эту операцию с правами ${mode}: ${justification}`,
	escalationIn: (mode, host, directory, justification) => `Разрешить эту операцию на ${host} в ${directory} с правами ${mode}: ${justification}`
};
/** Portuguese dictionary, checked against the English keys. */
const pt = {
	escalation: (mode, justification) => `Permitir esta operação com permissões ${mode}: ${justification}`,
	escalationIn: (mode, host, directory, justification) => `Permitir esta operação em ${host} dentro de ${directory} com permissões ${mode}: ${justification}`
};
/**
* Build translations for the existing Client localized-text resolver.
* @param mode - requested sandbox mode.
* @param justification - raw model justification, preserved in every translation.
* @param host - the execution host the call runs on, named in every translation; absent for this host.
* @returns localized approval text.
*/
function escalationDisplayReason(mode, justification, host) {
	const text = (locale) => host === void 0 ? locale.escalation(mode, justification) : locale.escalationIn(mode, host.name, host.directory, justification);
	return {
		en: text(en),
		zh: text(zh),
		ja: text(ja),
		es: text(es),
		fr: text(fr),
		de: text(de),
		ru: text(ru),
		pt: text(pt)
	};
}
//#endregion
//#region lib/types/escalation.js
/**
* The escalation vocabulary and choreography shared by every sandbox-enforcing
* tool family (`@deepseek-ai/dsh-tool-bash`, `@deepseek-ai/dsh-tool-fs`): the
* widening ladder, the argument-pairing validation, the model-facing
* denial/hint markers, and {@link approveEscalation} — the ordered fail-closed
* sequence that resolves a `sandbox_permissions` request through a
* user-approval channel BEFORE anything executes. One home keeps the two
* families' approval ordering and verbatim error texts from drifting apart.
*
* The channel is a minimal STRUCTURAL function shape ({@link EscalationAsk}),
* not the approval service type: the tool layer — which owns the agent, the
* call id, and the tool name — closes over `ctx.approval.request(...)` and
* hands the closure down, so this package never depends on the approval or
* agent packages.
*
* @module dsh-sandbox/escalation
*/
/**
* Every {@link SandboxEscalationError} code:
* - `SANDBOX_ESCALATION_INVALID_ARGUMENT` — the escalation fields are unpaired, the justification is blank, or the
*   target or the call's effective mode is not a sandbox mode; the model corrects the request.
* - `SANDBOX_ESCALATION_UNAVAILABLE` — the composition cannot ask for approval: no approval service, no calling Agent,
*   or no approval channel.
* - `SANDBOX_ESCALATION_REJECTED` — the user declined the escalation; the operation stays denied.
* - `SANDBOX_ESCALATION_CANCELLED` — the approval request ended without a decision while the call itself was not cancelled.
*/
const SANDBOX_ESCALATION_ERROR_CODES = [
	"SANDBOX_ESCALATION_INVALID_ARGUMENT",
	"SANDBOX_ESCALATION_UNAVAILABLE",
	"SANDBOX_ESCALATION_REJECTED",
	"SANDBOX_ESCALATION_CANCELLED"
];
/** A `sandbox_permissions` request that did not produce a grant; nothing executed. */
var SandboxEscalationError = class extends HarnessError {
	code;
	/**
	* @param message - the model-facing explanation and the safe next step.
	* @param code - the failure class consumers route on.
	*/
	constructor(message, code) {
		super(message, code);
		this.name = "SandboxEscalationError";
		this.code = code;
	}
};
/**
* The strictly-wider table: what a call whose effective mode is the key may
* escalate TO. Checked at EXECUTION, never baked into a tool schema — the
* schema's enum is {@link ESCALATION_TARGETS}, because schemas are
* registry-global while the effective mode is per-call truth.
*/
const WIDER_MODES = {
	"read-only": ["workspace-write", "danger-full-access"],
	"workspace-write": ["danger-full-access"]
};
/**
* The closed escalation-target vocabulary — every mode a call could ever
* escalate TO (`read-only` is the floor; nothing escalates to it). Advertised
* whenever the mounted capability confines: cutting the enum down to the modes
* wider than the composition's DEFAULT would strand a session whose effective
* mode sits below it (a `danger-full-access` default would advertise nothing
* while a narrower-switched session stays confined with no lever).
*/
const ESCALATION_TARGETS = ["workspace-write", "danger-full-access"];
/**
* Validate the escalation argument pairing a tool schema cannot express:
* `sandbox_permissions` and `justification` travel together — an approval
* prompt without a reason, or a reason driving nothing, is a malformed ask —
* and the justification must be a non-empty sentence.
* A violation throws {@link SandboxEscalationError} `SANDBOX_ESCALATION_INVALID_ARGUMENT`.
* @param sandboxPermissions - the raw `sandbox_permissions` argument, if given.
* @param justification - the raw `justification` argument, if given.
*/
function validateEscalationArgs(sandboxPermissions, justification) {
	if (sandboxPermissions !== void 0 && justification === void 0) throw new SandboxEscalationError("invalid escalation: sandbox_permissions requires a justification", "SANDBOX_ESCALATION_INVALID_ARGUMENT");
	if (justification !== void 0 && sandboxPermissions === void 0) throw new SandboxEscalationError("invalid escalation: justification is only valid together with sandbox_permissions", "SANDBOX_ESCALATION_INVALID_ARGUMENT");
	if (justification !== void 0 && justification.trim().length === 0) throw new SandboxEscalationError("invalid justification: expected a non-empty sentence", "SANDBOX_ESCALATION_INVALID_ARGUMENT");
}
/**
* The model-facing denial marker — the one vocabulary both enforcing families
* teach and report, so the model recognizes a policy denial identically
* whether the kernel refused a bash file effect or the filesystem provider's
* fence refused a mutation.
* @param mode - the mode the denied call ran under.
* @returns the marker line, exactly as the model sees it.
*/
function sandboxDenialMarker(mode) {
	return `[sandbox: file access denied under ${mode} mode]`;
}
/**
* The same-turn escalation hint that rides a denial when the composition
* advertises the escalation fields — the nudge lives at the decision point so
* the sanctioned retry does not depend on the model recalling the tool
* description.
* @param subject - the family's noun for the denied action (`command` for
*   bash, `operation` for a filesystem mutation).
* @returns the hint line, exactly as the model sees it.
*/
function escalationHintMarker(subject) {
	return `[sandbox: escalation available — retry this exact ${subject} once with sandbox_permissions (the narrowest wider mode that suffices) + justification; the approval prompt asks the user]`;
}
/**
* The model-facing `sandbox_permissions` parameter description, which carries
* the escalation rules for every enforcing family.
* @param subject - the family's noun for the denied action (`command` for
*   bash, `operation` for a filesystem mutation).
* @returns the parameter description, exactly as the model sees it.
*/
function sandboxPermissionsDescription(subject) {
	return `The narrowest wider sandbox mode for a one-shot retry of the exact ${subject} the sandbox just denied; the retry asks the user for approval.`;
}
/**
* Resolve a sandbox permission request before execution. The sandbox never
* narrows a call: a target that is the call's effective mode or weaker is a
* no-op that returns the effective mode without approval. A strictly wider
* mode requires approval and applies only to this call. Unknown modes,
* missing approval services or agents for widening, and non-grant outcomes
* throw {@link SandboxEscalationError} before execution; a `cancelled`
* outcome while `approval.signal` is aborted rethrows the signal's reason.
* @param request - the escalation to judge (see {@link EscalationRequest}).
* @param approval - the approval ingredients the tool holds (see {@link EscalationApproval}).
* @returns the granted mode, consumed by the one call that asked.
*/
async function approveEscalation(request, approval) {
	const { requestedMode: mode, effectiveMode, justification, subject, host } = request;
	if (mode === effectiveMode || (WIDER_MODES[mode] ?? []).includes(effectiveMode)) return effectiveMode;
	if (!(WIDER_MODES[effectiveMode] ?? []).includes(mode)) throw new SandboxEscalationError(`unsupported sandbox escalation from "${effectiveMode}" to "${mode}"`, "SANDBOX_ESCALATION_INVALID_ARGUMENT");
	if (approval.approver === void 0) throw new SandboxEscalationError(`sandbox escalation to "${mode}" requires approval, but no approval service is composed`, "SANDBOX_ESCALATION_UNAVAILABLE");
	if (approval.agent === void 0) throw new SandboxEscalationError(`sandbox escalation to "${mode}" requires approval, but the call has no agent to route it through`, "SANDBOX_ESCALATION_UNAVAILABLE");
	const outcome = await approval.approver.request({
		agent: approval.agent,
		toolName: approval.toolName,
		callId: approval.callId,
		reason: host === void 0 ? `escalate sandbox to ${mode}: ${justification}` : `escalate sandbox to ${mode} on ${host.name} in ${host.directory}: ${justification}`,
		displayReason: escalationDisplayReason(mode, justification, host),
		...approval.signal ? { signal: approval.signal } : {}
	});
	switch (outcome) {
		case "allowed-once": return mode;
		case "rejected": throw new SandboxEscalationError(`the user rejected escalating this ${subject} to "${mode}"; it stays denied, so stop and explain instead of working around it`, "SANDBOX_ESCALATION_REJECTED");
		case "cancelled":
			approval.signal?.throwIfAborted();
			throw new SandboxEscalationError(`approval for escalating to "${mode}" was cancelled`, "SANDBOX_ESCALATION_CANCELLED");
		case "unavailable": throw new SandboxEscalationError(`sandbox escalation to "${mode}" requires approval, but no approval channel is available`, "SANDBOX_ESCALATION_UNAVAILABLE");
		default: return assertNever(outcome, "EscalationOutcome");
	}
}
//#endregion
//#region lib/types/roots.js
/**
* The writable-root derivation shared by every enforcement dialect that
* expresses a mode as a canonical allow-list: `workspace-write` means "the
* workspace root, explicit extra directories, and platform temp areas", and this module is that
* meaning's one home. The Seatbelt profile
* (`@deepseek-ai/dsh-sandbox-local`) and the in-process filesystem fence
* (`@deepseek-ai/dsh-fs-sandbox`) both derive their allow-list here, so "the
* write tool cannot write /tmp but bash can" asymmetries cannot arise between
* them. The bwrap and Landlock dialects keep their own grant spellings (an
* ephemeral `/tmp` mount, launcher-owned flags) — the honest per-runner
* differences recorded in the sandbox RFC — with parity pinned by test.
*
* @module dsh-sandbox/roots
*/
/** A workspace root or explicit directory grant cannot be enforced without changing the caller's selected path. */
var SandboxInvalidRootError = class extends HarnessError {
	/**
	* @param path - the rejected path, as the caller spelled it.
	* @param detail - why the path cannot be enforced.
	* @param subject - the role of the path in the policy, as the message names it.
	*/
	constructor(path, detail, subject = "additional writable directory") {
		super(`Invalid ${subject} ${JSON.stringify(path)}: ${detail}`, "SANDBOX_INVALID_ROOT");
		this.name = "SandboxInvalidRootError";
	}
};
/** Resolve existing directories, rejecting aliases that differ under the host's path comparison. */
function additionalRoot(path) {
	let physical;
	let directory;
	try {
		physical = realpathSync.native(path);
		directory = statSync(physical).isDirectory();
	} catch (error) {
		throw new SandboxInvalidRootError(path, `cannot read the directory: ${String(error)}`);
	}
	if (!directory) throw new SandboxInvalidRootError(path, "expected an existing directory");
	if (relative(path, physical) !== "") throw new SandboxInvalidRootError(path, `use the physical directory path ${JSON.stringify(physical)}; symlinked grants are not supported`);
	return physical;
}
/**
* Resolve a granted root to the path the enforcement layer actually compares:
* canonical (symlinks resolved), because both Seatbelt filters and the fs
* fence's containment check match resolved paths — `/tmp` IS `/private/tmp`
* on darwin, and an as-spelled grant would match nothing.
* @param path - the root as configured or platform-reported.
* @returns the canonical path, or the spelling as-is when resolution fails
*   (a missing root matches nothing until it exists — the conservative
*   outcome; inventing a fallback would grant a path the caller never named).
*/
function canonicalPath(path) {
	try {
		return realpathSync.native(path);
	} catch {
		return path;
	}
}
/**
* The workspace-owned writable roots — the policy's workspace root plus its
* explicit extra directories, as a canonical, deduplicated allow-list. Both
* the workspace and every extra root are included by the filesystem fence and
* POSIX process backends; Windows process confinement ignores extra roots.
* This derivation is separate from each backend's platform temp policy (Seatbelt and the fs
* fence use {@link writableRoots}; bwrap and Landlock add their own temp
* grants).
* @param policy - the file-effect policy to derive the allow-list from.
* @returns the canonical workspace-owned roots; empty under `read-only`.
* @throws {SandboxInvalidRootError} An extra root cannot be inspected, is not a directory, or uses a symlink.
*/
function workspaceWritableRoots(policy) {
	if (policy.mode !== "workspace-write") return [];
	const additional = (policy.additionalWritableRoots ?? []).map(additionalRoot);
	return [...new Set([canonicalPath(policy.workspaceRoot), ...additional])];
}
/**
* The roots one confined execution may WRITE under — the mode's meaning as a
* canonical, deduplicated allow-list. `read-only` allows nothing;
* `workspace-write` allows the policy's workspace root, its explicit extra
* directories, the host `/tmp`, and the per-user platform temp dir
* (`os.tmpdir()` — the real temp area for mkstemp-family tools; omitting it
* would deny what the mode promises).
* @param policy - the file-effect policy to derive the allow-list from.
* @returns the canonical writable roots; empty exactly under `read-only`.
*/
function writableRoots(policy) {
	if (policy.mode !== "workspace-write") return [];
	return [...new Set([
		...workspaceWritableRoots(policy),
		canonicalPath("/tmp"),
		canonicalPath(tmpdir())
	])];
}
//#endregion
//#region lib/types/remote-policy.js
/**
* The one derivation of the sandbox policy a run on an execution host carries, from the policy this host
* resolved for the same call.
*
* @module @deepseek-ai/dsh-sandbox/remote-policy
*/
/**
* The policy to pass as an execution host run's `sandbox`, derived from the policy resolved on this host.
*
* The mode is the resolved one unchanged: the target machine enforces the same file effects, fencing a run's own writes
* and refusing a command it cannot confine instead of running it unconfined. The workspace root becomes the root ON THAT MACHINE —
* the call's directory there, else the machine's default directory — because every path the target compares is a path
* there; the resolved local root names a directory that may not exist on the other side.
*
* Two fields do not travel. `additionalWritableRoots` are this host's directories, granted by a local plugin, and no
* directory on the target machine corresponds to them, so granting them there would widen the run to paths the caller
* never named. `sessionId` is a local session identity the target has no state under.
*
* No policy is sent when the composition mounts none, and none for `danger-full-access` on a call that names no
* directory: an absent policy already means the access that mode grants, so the default directory is not looked up.
*
* @param policy - the policy resolved for this call, or undefined when the mounted executor advertises no confinement.
* @param directory - the call's absolute directory on the target machine, when the call names one.
* @param defaultDirectory - reads the target machine's absolute default directory; called only when a confined mode
*   needs a root and the call names no directory.
* @returns the policy to send with the run, or undefined to send none.
*/
async function remoteSandboxPolicy(policy, directory, defaultDirectory) {
	if (policy === void 0) return void 0;
	if (directory !== void 0) return {
		mode: policy.mode,
		workspaceRoot: directory
	};
	if (policy.mode === "danger-full-access") return void 0;
	return {
		mode: policy.mode,
		workspaceRoot: await defaultDirectory()
	};
}
//#endregion
//#region lib/types/diagnostics.js
/** Classify observed sandbox runner failures and file-effect denials. */
/** Node-local spawn codes proven to identify executable resolution or permission failure. */
const EXECUTABLE_SPAWN_CODES = new Set(["EACCES", "ENOENT"]);
/** Whether the caller-owned spawn cwd can be entered. */
function isUsableWorkdir(path) {
	try {
		if (!statSync(path).isDirectory()) return false;
		accessSync(path, constants.X_OK);
		return true;
	} catch {
		return false;
	}
}
/**
* Attribute only Node ENOENT/EACCES failures whose error path equals argv[0]
* after independently ruling out the caller-owned cwd. A supplied error path
* must exactly identify the runner; without one, the syscall must. With a
* usable cwd, these codes describe resolution or execute permission for that
* argv[0] or its shebang interpreter.
* The workdir is checked at classification time, not atomically with spawn;
* concurrent path replacement may change attribution but cannot permit an
* unconfined execution.
* @param error - the original spawn rejection.
* @param runnerProgram - provider argv[0], the executable that establishes confinement.
* @param workdir - the caller-owned spawn cwd, checked independently for usability.
* @returns whether the rejection has executable-specific runner evidence.
*/
function isRunnerSpawnFailure(error, runnerProgram, workdir) {
	if (runnerProgram === void 0 || !isUsableWorkdir(workdir)) return false;
	if (typeof error !== "object" || error === null) return false;
	const { code, path, syscall } = error;
	if (typeof code !== "string" || !EXECUTABLE_SPAWN_CODES.has(code)) return false;
	if (typeof syscall !== "string") return false;
	const exactSyscall = `spawn ${runnerProgram}`;
	if (path === void 0) return syscall === exactSyscall;
	if (typeof path !== "string" || path.length === 0 || path !== runnerProgram) return false;
	return syscall === "spawn" || syscall === exactSyscall;
}
/**
* Classify one settled process against the selected backend's structured
* runner-failure rules. Each rule requires a nonzero exit, its optional
* exit-code gate, and a fatal signature on one stderr line after exact
* informational lines are excluded.
* @param exitCode - process exit code; null means signal termination.
* @param stderr - collected stderr text, left unchanged.
* @param rules - structured runner-failure rules from the active wrap.
* @returns the first matching fatal line, or undefined when evidence is insufficient.
*/
function classifyRunnerFailure(exitCode, stderr, rules) {
	if (exitCode === null || exitCode === 0) return void 0;
	const lines = stderr.split(/\r?\n/);
	for (const rule of rules) {
		if (rule.allowedExitCodes !== void 0 && !rule.allowedExitCodes.includes(exitCode)) continue;
		const informationalLines = new Set((rule.informationalLines ?? []).map((line) => line.toLowerCase()));
		const fatalSignatures = rule.fatalSignatures.filter((signature) => signature.trim().length > 0).map((signature) => signature.toLowerCase());
		for (const line of lines) {
			const lowered = line.toLowerCase();
			if (informationalLines.has(lowered)) continue;
			if (fatalSignatures.some((signature) => lowered.includes(signature))) return { detail: line };
		}
	}
}
/**
* Match a non-zero exit against case-insensitive stderr signatures.
* @param exitCode - process exit code; null means signal termination.
* @param stderr - collected stderr text.
* @param signatures - substrings identifying the selected backend's dialect.
* @returns whether this is a non-zero exit whose stderr matches a signature.
*/
function matchesSignature(exitCode, stderr, signatures) {
	if (exitCode === null || exitCode === 0) return false;
	const lowered = stderr.toLowerCase();
	return signatures.some((signature) => lowered.includes(signature.toLowerCase()));
}
//#endregion
//#region lib/types/index.js
/**
* Service Definition for the same-world process-confinement capability seam: wrap exact subprocess argv under a
* host-path file policy. Containers, microVMs, and remote execution replace the
* surrounding capability seam instead; this service shares the host kernel and filesystem.
* @module @deepseek-ai/dsh-sandbox
*/
/** Every built-in confinement runner identity a provider can select. */
const SANDBOX_RUNNERS = [
	"bwrap",
	"landlock",
	"seatbelt",
	"windows-acl"
];
/**
* Error code for a requested confined mode when no backend is usable. The
* provider fails closed, and `HarnessError` carries the code through
* `tool/result` so callers can distinguish missing confinement from command
* failure.
*/
const SANDBOX_UNAVAILABLE = "SANDBOX_UNAVAILABLE";
/**
* Thrown when {@link SandboxProvider.confine} cannot enforce the requested
* mode. Carries {@link SANDBOX_UNAVAILABLE} through the structured error
* channel.
*/
var SandboxUnavailableError = class extends HarnessError {
	constructor(mode, detail) {
		super(`sandbox mode "${mode}" is requested but no sandbox backend is usable on this host; refusing to run the command unconfined. Install bubblewrap or run a Landlock-enforcing kernel (Linux), ensure sandbox-exec is usable (macOS), or ensure the ACL restricted-token runner can start (Windows) — otherwise switch the consumer to danger-full-access.` + (detail === void 0 ? "" : ` Runner failure: ${detail}`), SANDBOX_UNAVAILABLE);
		this.name = "SandboxUnavailableError";
	}
};
/**
* Every {@link SandboxPreparationError} code:
* - `SANDBOX_PREPARATION_FAILED` — the provider could not set up host state the confined process needs, such as a
*   Windows ACL grant or a private temp directory; `cause` holds the platform failure.
* - `SANDBOX_INVALID_TEMP_ROOT` — the host temp root lies inside the workspace, so a private temp directory would
*   inherit the workspace grant; move the temp root or the workspace.
*/
const SANDBOX_PREPARATION_ERROR_CODES = ["SANDBOX_PREPARATION_FAILED", "SANDBOX_INVALID_TEMP_ROOT"];
/**
* Thrown by {@link SandboxProvider.confine} when host preparation for an
* enforceable mode fails. The provider rolls back what it prepared before
* throwing, and the command never runs.
*/
var SandboxPreparationError = class extends HarnessError {
	code;
	/**
	* @param message - names the preparation step and the safe next step.
	* @param code - the failure class consumers route on.
	* @param options - the platform failure, or an `AggregateError` with the cleanup failures, as `cause`.
	*/
	constructor(message, code, options) {
		super(message, code, options);
		this.name = "SandboxPreparationError";
		this.code = code;
	}
};
/**
* Abstract process-sandbox service. {@link confine} must return enforcing argv
* or fail closed at wrap or runner-execution time; silent unconfined passthrough
* is forbidden. Functional probes arbitrate multi-runner chains and may be
* skipped for a sole candidate, whose own refusal remains the fail-closed end.
*/
var SandboxProvider = class extends Service {
	/* v8 ignore next -- abstract service construction is covered through concrete provider packages. */
	constructor(ctx) {
		super(ctx, "sandbox");
	}
	/**
	* Report a backend already selected or deterministically known without probing.
	* Reporting consumers use this fact; it wraps no argv, prepares no state, and starts no probe.
	* @param signal - checks cancellation before returning the current description.
	* @returns the selected runner and enforcement, or `undefined` until selection is known.
	*/
	describe(signal) {
		return Promise.resolve().then(() => {
			signal?.throwIfAborted();
		});
	}
};
//#endregion
export { ESCALATION_TARGETS, SANDBOX_ESCALATION_ERROR_CODES, SANDBOX_PREPARATION_ERROR_CODES, SANDBOX_RUNNERS, SANDBOX_UNAVAILABLE, SandboxEscalationError, SandboxInvalidRootError, SandboxPreparationError, SandboxProvider, SandboxProvider as default, SandboxUnavailableError, WIDER_MODES, approveEscalation, canonicalPath, classifyRunnerFailure, escalationHintMarker, isRunnerSpawnFailure, matchesSignature, remoteSandboxPolicy, sandboxDenialMarker, sandboxPermissionsDescription, validateEscalationArgs, workspaceWritableRoots, writableRoots };
