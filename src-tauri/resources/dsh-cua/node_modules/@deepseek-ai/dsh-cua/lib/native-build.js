import { mkdir, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { withFileLock } from "@deepseek-ai/dsh-atomic-write";
//#region lib/types/native-build.js
/** Managed native compilation and platform-owned executable resolution. */
/**
* Recognize a declared package directory inside a DSH source checkout.
* @param packageRoot - Real directory containing the platform package.
* @param directory - Repository-relative source directory owned by that provider.
* @returns Whether source compilation is permitted at this location.
*/
async function sourceNativePackage(packageRoot, directory) {
	const root = resolve(packageRoot, "../../..");
	if (join(root, directory) !== packageRoot) return false;
	try {
		const manifest = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
		return typeof manifest === "object" && manifest !== null && "name" in manifest && manifest.name === "@deepseek-ai/dsh-root";
	} catch (error) {
		if (error.code === "ENOENT") return false;
		throw error;
	}
}
/**
* Run the compiler under its build lock, then resolve the platform-owned executable.
* @param spec - Compiler and resource limits, with a callback locating the built executable.
* @returns Platform executable path after managed process cleanup.
*/
async function buildNativeExecutable(spec) {
	spec.signal.throwIfAborted();
	await mkdir(dirname(spec.lockPath), { recursive: true });
	const signal = AbortSignal.any([spec.signal, AbortSignal.timeout(spec.timeoutMs)]);
	return withFileLock(spec.lockPath, async () => {
		await compileNative(spec, signal);
		return spec.resolveExecutable();
	}, {
		waitMs: spec.timeoutMs,
		signal
	});
}
async function compileNative(spec, signal) {
	const handle = spec.subprocess.spawn({
		argv: spec.argv,
		cwd: spec.packageRoot,
		signal,
		graceMs: spec.graceMs,
		stdio: {
			stdin: "ignore",
			stdout: { maxBytes: 65536 },
			stderr: { maxBytes: 65536 }
		}
	});
	let outcome;
	try {
		outcome = await handle.done;
	} finally {
		try {
			handle.terminate();
		} finally {
			if (!await handle.waitForExit()) throw new Error("Computer use preparation did not release its managed process range");
		}
	}
	signal.throwIfAborted();
	if (outcome.exitCode !== 0 || outcome.signal !== null) {
		const diagnostics = `${handle.collected.stdout?.readFrom(0).text ?? ""}${handle.collected.stderr?.readFrom(0).text ?? ""}`;
		throw new Error(`Computer Use native preparation failed (${String(outcome.exitCode)}, ${String(outcome.signal)}): ${diagnostics}`);
	}
}
//#endregion
export { buildNativeExecutable, sourceNativePackage };
