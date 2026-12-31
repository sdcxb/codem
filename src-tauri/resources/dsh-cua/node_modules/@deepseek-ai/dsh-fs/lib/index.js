import { Service } from "@deepseek-ai/cordis";
import { HarnessError } from "@deepseek-ai/dsh-error";
//#region lib/types/types.js
/**
* Vocabulary for the filesystem Service Definition (`ctx.fs`): the opaque target/version
* identities, the metadata `stat` returns, the write-intent and outcome shapes, the
* literal-edit request/outcome, and the typed error taxonomy.
* @module @deepseek-ai/dsh-fs/types
*/
/**
* Brand a string as an {@link FsTargetKey}. For backend use only — a consumer
* never manufactures a key, it receives one from `resolve()`.
* @param key - the backend's raw key string (the local backend passes a realpath).
* @returns the same string, branded; no validation is performed.
*/
function FsTargetKey(key) {
	return key;
}
/**
* Brand a string as an {@link FsVersion}. For backend use only — a consumer
* never manufactures a version, it receives one from `stat`/write/edit outcomes.
* @param v - the backend's raw version string.
* @returns the same string, branded; no validation is performed.
*/
function FsVersion(v) {
	return v;
}
/** Stable filesystem failure codes shared by providers, consumers, and wire validators. */
const FS_ERROR_CODES = [
	"FS_NOT_FOUND",
	"FS_NOT_DIRECTORY",
	"FS_NOT_TEXT",
	"FS_NOT_REGULAR_FILE",
	"FS_TOO_LARGE",
	"FS_PERMISSION_DENIED",
	"FS_SANDBOX_DENIED",
	"FS_IO_ERROR",
	"FS_STALE_VERSION",
	"FS_NOT_OBSERVED",
	"FS_AMBIGUOUS_EDIT",
	"FS_EDIT_NOT_FOUND",
	"FS_ABORTED",
	"FS_PATCH_MISMATCH",
	"FS_SAME_TARGET",
	"FS_ALREADY_EXISTS"
];
/**
* Typed filesystem error. Extends {@link HarnessError} so it carries a stable
* {@link FsErrorCode} and chains `cause`. `dsh-fs` owns this vocabulary so
* backends and the policy layer raise the same codes instead of each inventing
* message strings.
*/
var FsError = class extends HarnessError {
	code;
	constructor(message, code, options) {
		super(message, code, options);
		this.name = "FsError";
		this.code = code;
	}
};
//#endregion
//#region lib/types/errno.js
/**
* Classification of host errno failures into the shared filesystem codes.
* @module @deepseek-ai/dsh-fs/errno
*/
/**
* Classify a host filesystem rejection by its errno `code`: ENOENT and ENOTDIR become `FS_NOT_FOUND`,
* EACCES and EPERM `FS_PERMISSION_DENIED`, EISDIR (a directory where a file is required)
* `FS_NOT_REGULAR_FILE`, and any other errno `FS_IO_ERROR`, each with the original error as `cause`.
* Callers that give an errno a narrower meaning, such as absence during a probe, test for it first.
* @param operation - verb shown in the diagnostic, such as `read`, `stat`, or `list`.
* @param displayPath - caller-facing path shown in the diagnostic.
* @param error - the caught value.
* @returns the classified error; an `FsError` and a value without a string errno `code` (a defect) are returned unchanged.
*/
function fsErrorFromErrno(operation, displayPath, error) {
	if (error instanceof FsError || !(error instanceof Error) || !("code" in error) || typeof error.code !== "string") return error;
	const failure = `cannot ${operation} "${displayPath}"`;
	switch (error.code) {
		case "ENOENT":
		case "ENOTDIR": return new FsError(`${failure}: not found`, "FS_NOT_FOUND", { cause: error });
		case "EACCES":
		case "EPERM": return new FsError(`${failure}: permission denied`, "FS_PERMISSION_DENIED", { cause: error });
		case "EISDIR": return new FsError(`${failure}: not a regular file`, "FS_NOT_REGULAR_FILE", { cause: error });
		default: return new FsError(`${failure}: ${error.message}`, "FS_IO_ERROR", { cause: error });
	}
}
//#endregion
//#region lib/types/index.js
/**
* Filesystem Service Definition for one execution world. Backends own stable target
* identity, process paths and file URIs, containment, text and byte reads, decoding
* and binary rejection where text is required, and atomic mutations — text
* writes and verbatim byte writes — over the same locking and version guards. Read
* windows and observed-state policy stay in consumer and policy plugins; `editText`
* remains here so version check, literal match, and rewrite share one critical
* section.
* @module @deepseek-ai/dsh-fs
*/
/**
* Abstract filesystem provider. Targets must preserve identity across aliases;
* reads expose regular UTF-8 text or typed errors, listings are stable and
* content-free, and single-file publication is atomic. Moves can retain their
* source after publishing the destination. Optional guards add stale protection
* without changing the unguarded provider contract.
*/
var FileSystem = class extends Service {
	constructor(ctx) {
		super(ctx, "fs");
	}
	/**
	* Observe one file or a directory's direct entries in this provider's execution world.
	* @param target - resolved file or directory, including an absent path to observe for creation.
	* @param changed - invalidation callback; errors can be reported during or after initialization.
	* @param signal - cancels watcher initialization; the caller closes an initialized watcher.
	* @returns a promise resolving once observation is active, with an asynchronous close function.
	* @throws when the provider does not support watching or cannot initialize the watcher.
	*/
	watch(target, changed, signal) {
		signal.throwIfAborted();
		return Promise.reject(new FsError("Filesystem watching is not supported by this provider.", "FS_IO_ERROR"));
	}
	/**
	* The sandbox mode this backend enforces on mutations BY DEFAULT, or
	* `undefined` when it does not confine at all — the capability fact the tool
	* layer reads to advertise the escalation fields honestly (mirrors
	* `ShellExecutor.sandboxMode`). The base class and the bare local backend
	* report `undefined`; a sandboxing backend (`@deepseek-ai/dsh-fs-sandbox`)
	* overrides it with the deployment default. A session override may make the
	* effective mode narrower or wider, so strict escalation widening is checked
	* per call rather than encoded in this default-relative fact.
	* @returns the configured default mode of a sandboxing backend; `undefined`
	*   for a backend that never confines.
	*/
	get sandboxMode() {}
	/**
	* Map an absolute path from the harness host into this filesystem's
	* execution world when both paths identify the same file. The base provider
	* exposes no mapping; host-backed or explicitly shared backends override it.
	* @param hostPath - absolute path in the harness host filesystem.
	* @returns the process path for the same file, or undefined when this
	*   execution world cannot read that host file.
	*/
	processPathFromHostPath(hostPath) {}
	/**
	* Atomically create or replace one file from exact bytes: no decoding, no
	* newline normalization, no diff basis. The bytes are stored as given, which
	* is how a consumer materializes content it already holds — a downloaded
	* attachment, a rendered document — inside this execution world. Backends
	* that cannot store arbitrary bytes keep this default rejection.
	* @param target - the resolved target to write.
	* @param data - the exact bytes to store.
	* @param expected - the write intent guarding the write; omit for unconditional.
	* @param signal - aborts before atomic publication takes effect.
	* @param sandboxPolicy - the per-call mode and workspace root this write
	*   runs under; a sandboxing backend fences the write by it, the bare backend
	*   ignores it. Omit to leave the backend its own default.
	* @returns the outcome, including the version the write produced.
	*/
	writeBytes(target, data, expected, signal, sandboxPolicy) {
		return Promise.reject(new FsError("This filesystem provider cannot write bytes.", "FS_IO_ERROR"));
	}
};
//#endregion
export { FS_ERROR_CODES, FileSystem, FileSystem as default, FsError, FsTargetKey, FsVersion, fsErrorFromErrno };
