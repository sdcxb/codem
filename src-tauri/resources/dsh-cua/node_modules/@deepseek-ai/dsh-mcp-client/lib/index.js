import { Context, Service } from "@deepseek-ai/cordis";
import z from "@deepseek-ai/schemastery";
import { createScope, scopeOf } from "@deepseek-ai/dsh-scope";
import { Client, InsufficientScopeError, OAuthError, OAuthErrorCode, ProtocolError, SdkError, SdkErrorCode, SdkHttpError, StreamableHTTPClientTransport, UnauthorizedError, auth, exchangeAuthorization, extractWWWAuthenticateParams, refreshAuthorization, specTypeSchemas, validateAuthorizationResponseIssuer } from "@modelcontextprotocol/client";
import { assertNever, deepEqualJson } from "@deepseek-ai/dsh-util-values";
import { MAX_TIMER_DELAY_MS } from "@deepseek-ai/dsh-timeout";
import { HarnessError } from "@deepseek-ai/dsh-error";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { scrubbedParentEnv } from "@deepseek-ai/dsh-subprocess";
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/client/validators/ajv";
import { isImageAdmissionError } from "@deepseek-ai/dsh-attachment";
import { assertSupportedJsonSchema, defineTool } from "@deepseek-ai/dsh-tools";
import { truncateWithoutSplittingSurrogatePair } from "@deepseek-ai/dsh-output-retention";
import { credentialKey, credentialKeyId, credentialKeyScope, parseCredentialKey } from "@deepseek-ai/dsh-credentials";
import { OAuthClientInformationFullSchema, OAuthClientInformationSchema, OAuthMetadataSchema, OAuthTokensSchema, OpenIdProviderMetadataSchema } from "@modelcontextprotocol/core";
import z$1 from "zod";
import { brandString } from "@deepseek-ai/dsh-brand";
//#region \0rolldown/runtime.js
var __defProp = Object.defineProperty;
var __exportAll = (all, no_symbols) => {
	let target = {};
	for (var name in all) __defProp(target, name, {
		get: all[name],
		enumerable: true
	});
	if (!no_symbols) __defProp(target, Symbol.toStringTag, { value: "Module" });
	return target;
};
//#endregion
//#region lib/types/diagnostic.js
/**
* Connection diagnostics retain cause chains. Configurations that resolve
* secrets replace every known secret value before text leaves the instance.
*/
/**
* Local failure whose message contains no expanded configuration or upstream
* text; `code` is one of {@link MCP_LOCAL_ERROR_CODES}.
*/
var McpLocalError = class extends HarnessError {
	code;
	constructor(message, code, options) {
		super(message, code, options);
		this.name = "McpLocalError";
		this.code = code;
	}
};
/**
* Failure of one MCP tool or resource request; `code` is one of
* {@link MCP_TOOL_ERROR_CODES}. `message` may contain upstream text, redacted
* when the instance resolves credential templates.
*/
var McpToolError = class extends HarnessError {
	code;
	constructor(message, code, options) {
		super(message, code, options);
		this.name = "McpToolError";
		this.code = code;
	}
};
/** Codes for SDK-local failures whose consumer action differs from a generic request failure. */
const SDK_ERROR_CODES = {
	[SdkErrorCode.ConnectionClosed]: "MCP_CONNECTION_CLOSED",
	[SdkErrorCode.RequestTimeout]: "MCP_TIMEOUT",
	[SdkErrorCode.NotConnected]: "MCP_SERVER_UNAVAILABLE",
	[SdkErrorCode.InvalidResult]: "MCP_INVALID_RESULT"
};
/**
* Classify one failed MCP request. An {@link McpLocalError}, such as the
* generation's closure reason, keeps its identity; any other failure becomes
* an {@link McpToolError} whose `message` carries the JSON-RPC or SDK code.
* Without `redact` the original failure is the `cause`; with `redact` no
* `cause` is attached, because the original text may contain secret values.
* @param error - the request's rejection.
* @param operation - names the request, such as `tool "echo"` or `resources/read`.
* @param redact - removes secret values from the message when templates are enabled.
* @returns the classified failure to throw.
*/
function mcpRequestError(error, operation, redact) {
	if (error instanceof McpLocalError) return error;
	let code = "MCP_REQUEST_FAILED";
	let detail = describeError(error);
	if (ProtocolError.isInstance(error)) detail = `JSON-RPC error ${error.code}: ${error.message}`;
	else if (SdkError.isInstance(error)) {
		code = SDK_ERROR_CODES[error.code] ?? code;
		detail = `${error.code}: ${error.message}`;
	}
	const message = `MCP ${operation} failed: ${detail}`;
	return redact === void 0 ? new McpToolError(message, code, { cause: error }) : new McpToolError(redact(message), code);
}
/** Safe authorization failure with no upstream messages or token values (`MCP_AUTHORIZATION_REQUIRED`). */
var McpAuthorizationRequired = class extends McpLocalError {
	reason;
	constructor(reason) {
		super("MCP OAuth requires authorization: " + reason, "MCP_AUTHORIZATION_REQUIRED");
		this.reason = reason;
	}
};
/**
* Classify SDK authentication failures without treating ordinary forbidden responses as missing authorization.
* @param error - local or SDK error from a connection, probe, or token request.
* @returns an authorization reason, or undefined for other errors.
*/
function oauthFailure(error) {
	if (error instanceof McpAuthorizationRequired) return error;
	if (error instanceof InsufficientScopeError) return new McpAuthorizationRequired("scope");
	if (error instanceof UnauthorizedError || error instanceof SdkHttpError && error.code === SdkErrorCode.ClientHttpAuthentication) return new McpAuthorizationRequired("rejected");
	if (error instanceof OAuthError && reauthorizationCodes.has(error.code)) return new McpAuthorizationRequired("rejected");
}
const reauthorizationCodes = new Set([
	OAuthErrorCode.InvalidGrant,
	OAuthErrorCode.InvalidClient,
	OAuthErrorCode.UnauthorizedClient
]);
/** Wording servers put in an HTTP 400 body when they no longer know the session. */
const SESSION_REJECTION = /session|not initialized/i;
/**
* Whether the server rejected a POST because it no longer knows the Streamable HTTP session. HTTP 404 is the
* specified answer; HTTP 400 counts only when its body names the session, because servers also answer malformed
* requests with 400.
* @param error - SDK error from a connection that holds a session id.
* @returns true when later requests can succeed only after a new `initialize`.
*/
function sessionRejected(error) {
	if (!(error instanceof SdkHttpError) || error.code !== SdkErrorCode.ClientHttpNotImplemented) return false;
	if (error.status === 404) return true;
	const body = error.data.text;
	return error.status === 400 && typeof body === "string" && SESSION_REJECTION.test(body);
}
/**
* Whether the server refused the event-stream GET. The refusal does not say whether the session is alive: servers
* without an event stream answer the GET of a live session with 404 or 400.
* @param error - SDK error from a connection that holds a session id.
* @returns true for a refused event-stream GET.
*/
function eventStreamRefused(error) {
	return error instanceof SdkHttpError && error.code === SdkErrorCode.ClientHttpFailedToOpenStream;
}
/** Placeholder written in place of a known secret value. */
const REDACTED = "[redacted]";
/**
* Replace every occurrence of known secret values, longest first so a secret
* that contains another is replaced whole.
* @param text - diagnostic or upstream text.
* @param secrets - non-empty secret values known to the instance.
* @returns the text with each occurrence replaced by `[redacted]`.
*/
function redactSecrets(text, secrets) {
	let out = text;
	for (const secret of [...secrets].sort((left, right) => right.length - left.length)) out = out.replaceAll(secret, REDACTED);
	return out;
}
/** One readable segment of the chain; generic `Error` names are noise and dropped. */
function segmentOf(value) {
	if (!(value instanceof Error)) return String(value);
	const base = value.name === "Error" || value.message === "" ? value.message === "" ? value.name : value.message : `${value.name}: ${value.message}`;
	if (base !== "" && base !== "Error") return base;
	const code = value.code;
	return typeof code === "string" ? code : value.name;
}
/**
* Flatten an error and its `cause` chain into `outer, cause: inner, …`.
* @param error - the caught value; non-Errors stringify as-is.
* @returns the joined diagnostic line.
*/
function describeError(error) {
	const seen = /* @__PURE__ */ new Set();
	const segments = [];
	let current = error;
	while (current !== void 0 && current !== null && !seen.has(current)) {
		seen.add(current);
		segments.push(segments.length === 0 && current instanceof Error ? String(current) : segmentOf(current));
		current = current instanceof Error ? current.cause : void 0;
	}
	const head = segments[0];
	if (head === void 0) return String(error);
	return head + segments.slice(1).map((segment) => `, cause: ${segment}`).join("");
}
//#endregion
//#region lib/types/deadline.js
/** Shared settlement deadline for the startup and probe budgets. */
/**
* Settle with `promise`, or reject with an `MCP_TIMEOUT` {@link McpLocalError}
* carrying `timeoutMessage` once `remainingMs` elapses first. The timer never holds the process open, and a non-Error
* rejection is wrapped so callers always observe an Error.
* @param promise - operation the deadline bounds.
* @param remainingMs - remaining budget in milliseconds (clamped to at least 1).
* @param timeoutMessage - diagnostic carried by the deadline rejection.
* @returns the operation's value; rejects with the deadline or the operation's failure.
*/
function withDeadline(promise, remainingMs, timeoutMessage) {
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => {
			reject(new McpLocalError(timeoutMessage, "MCP_TIMEOUT"));
		}, Math.max(1, remainingMs));
		timer.unref();
		promise.then((value) => {
			clearTimeout(timer);
			resolve(value);
		}, (error) => {
			clearTimeout(timer);
			reject(error instanceof Error ? error : new Error(String(error)));
		});
	});
}
//#endregion
//#region lib/types/transport.js
/**
* Transport factory: creates the appropriate MCP transport based on the
* plugin's resolved config. Stdio spawns a child process (with credential
* scrubbing); Streamable HTTP connects to a URL.
*
* @module
*/
/**
* The subprocess seam's scrubbed parent env (credential-shaped and stale
* `DSH_*` names dropped), plus the spec's explicit env. The MCP SDK owns the
* actual spawn, so this transport shares the scrub definition rather than the
* spawn path.
*/
function buildChildEnv(extra) {
	return {
		...scrubbedParentEnv(),
		...extra
	};
}
/**
* Create an MCP transport from the resolved plugin config.
*
* @param config - Resolved plugin config discriminated on `transport`.
* @param fetch - optional OAuth request wrapper that binds each request to the active grant.
* @param authProvider - optional passive OAuth token and refresh callbacks.
* @returns an unstarted MCP transport (stdio or Streamable HTTP).
*/
function createTransport(config, fetch, authProvider) {
	switch (config.transport) {
		case "stdio": return new StdioClientTransport({
			command: config.command,
			args: config.args,
			env: buildChildEnv(config.env),
			cwd: config.cwd
		});
		case "streamable-http": return new StreamableHTTPClientTransport(new URL(config.url), {
			requestInit: { headers: config.headers },
			...fetch === void 0 ? {} : { fetch },
			...authProvider === void 0 ? {} : {
				authProvider,
				onInsufficientScope: "throw"
			}
		});
	}
}
//#endregion
//#region lib/types/generation.js
/** One transport lifetime, including pending work and confirmed closure. */
/** Tracks actual tasks separately from their interruptible callers. */
var McpGeneration = class {
	client;
	closeTimeoutMs;
	diagnostic;
	/** Cancellation shared by the transport and all work owned by this generation. */
	lifetime = new AbortController();
	pending = /* @__PURE__ */ new Set();
	closed = Promise.withResolvers();
	transport;
	started = false;
	closeObserved = false;
	closing;
	constructor(client, closeTimeoutMs, diagnostic) {
		this.client = client;
		this.closeTimeoutMs = closeTimeoutMs;
		this.diagnostic = diagnostic;
	}
	/**
	* Connect within the caller's remaining startup or probe budget.
	* @param config - resolved transport configuration.
	* @param timeoutMs - remaining operation budget; undefined leaves the SDK default.
	* @param fetch - optional OAuth request wrapper bound to the active grant.
	* @param authProvider - optional passive OAuth callbacks, tracked through actual settlement.
	* @returns completion of negotiation, or cancellation/deadline rejection.
	*/
	connect(config, timeoutMs, fetch, authProvider) {
		this.lifetime.signal.throwIfAborted();
		const transport = this.transport = createTransport(config, fetch, authProvider === void 0 ? void 0 : {
			token: () => this.run(() => authProvider.token()),
			onUnauthorized: (context) => this.run(() => authProvider.onUnauthorized(context))
		});
		const close = transport.close.bind(transport);
		let closing;
		transport.close = () => closing ??= close();
		const start = transport.start.bind(transport);
		transport.start = () => {
			this.lifetime.signal.throwIfAborted();
			this.started = true;
			return start();
		};
		transport.onclose = () => {
			this.closeObserved = true;
			this.closed.resolve();
		};
		return this.run(async (signal) => {
			await this.client.connect(transport, {
				signal,
				...timeoutMs === void 0 ? {} : { timeout: Math.max(1, timeoutMs) }
			});
			this.assertOpen();
		}, timeoutMs);
	}
	/** Reject when this generation was cancelled or its transport reported closure. */
	assertOpen() {
		this.lifetime.signal.throwIfAborted();
		if (this.closeObserved) throw new McpLocalError("MCP transport closed", "MCP_CONNECTION_CLOSED");
	}
	/**
	* Track work through settlement, even when its caller times out or is cancelled.
	* @param operation - work receiving this generation's cancellation signal.
	* @param timeoutMs - optional caller deadline in milliseconds; does not cancel the work.
	* @returns the operation's result, or a cancellation/deadline rejection.
	*/
	run(operation, timeoutMs) {
		const signal = this.lifetime.signal;
		const task = Promise.resolve().then(() => {
			signal.throwIfAborted();
			return operation(signal);
		});
		this.pending.add(task);
		task.then(() => this.pending.delete(task), () => this.pending.delete(task));
		const interrupted = new Promise((resolve, reject) => {
			const abort = () => {
				reject(signal.reason);
			};
			signal.addEventListener("abort", abort, { once: true });
			if (signal.aborted) abort();
			task.then(resolve, reject).finally(() => {
				signal.removeEventListener("abort", abort);
			});
		});
		return timeoutMs === void 0 ? interrupted : withDeadline(interrupted, timeoutMs, "MCP operation timed out");
	}
	/**
	* Cancel callers, close the transport, and await owned work within the cleanup budget.
	* @param reason - error that cancelled callers receive; the first close decides it.
	* @returns the shared cleanup result, distinguishing transport closure from cleanup failure.
	*/
	close(reason = new McpLocalError("MCP connection closed", "MCP_CONNECTION_CLOSED")) {
		return this.closing ??= this.finish(reason);
	}
	async finish(reason) {
		this.lifetime.abort(reason);
		let cleanupError;
		const work = async () => {
			try {
				await (this.client.transport === void 0 ? this.transport?.close() : this.client.close());
			} catch (error) {
				cleanupError = this.diagnostic(error);
			}
			await Promise.allSettled([...this.pending]);
			if (this.started && !this.closeObserved) await this.closed.promise;
		};
		try {
			await withDeadline(work(), this.closeTimeoutMs, "MCP cleanup did not settle");
			return {
				closeConfirmed: true,
				...cleanupError === void 0 ? {} : { cleanupError }
			};
		} catch (error) {
			return {
				closeConfirmed: this.transport === void 0 || this.closeObserved,
				cleanupError: cleanupError ?? this.diagnostic(error)
			};
		}
	}
};
//#endregion
//#region lib/types/templates.js
/**
* `${credential:REF}` syntax and substitution for MCP transport strings.
* Managers validate syntax at configuration writes; the client resolves values
* at runtime without changing the stored configuration.
*
* @module
*/
/** A referenced credential has no configured value (`MCP_CREDENTIAL_NOT_FOUND`). */
var MissingTemplateValue = class extends McpLocalError {
	constructor(message) {
		super(message, "MCP_CREDENTIAL_NOT_FOUND");
	}
};
const TOKEN = /\$\{credential:([A-Za-z_][A-Za-z0-9_]*)\}/g;
/** One whole occurrence must BE a token; containment is not enough. */
const TOKEN_EXACT = /^\$\{credential:[A-Za-z_][A-Za-z0-9_]*\}$/;
/** Any `${…}` occurrence, well-formed or not, for fail-loud validation. */
const SUSPECT = /\$\{[^}]*\}/g;
/**
* The credential references one configured string names, read statically. A
* rotation observer uses this over the raw configuration so a server whose
* earlier resolution failed — a credential configured only now — is still
* recognized as affected.
* @param value - the configured string.
* @returns the referenced credential names, in template order.
*/
function credentialRefsIn(value) {
	return [...value.matchAll(TOKEN)].map((token) => token[1]);
}
/**
* Reject a string whose `${…}` occurrences are not all well-formed template
* tokens, naming the offending occurrence and where it sits.
* @param value - the configured string.
* @param where - configuration path used in the thrown message.
*/
function assertTemplateSyntax(value, where) {
	for (const occurrence of value.matchAll(SUSPECT)) if (!TOKEN_EXACT.test(occurrence[0])) throw new Error(`${where}: "${occurrence[0]}" is not a template token — use \${credential:REF}`);
}
/**
* Resolve every template token in one string.
* @param value - the configured string.
* @param where - configuration path used in thrown messages.
* @param credential - credential-reference lookup returning `undefined` while unconfigured.
* @returns the substituted string.
* @throws when a referenced credential is unconfigured.
*/
async function resolveTemplateString(value, where, credential) {
	let out = "";
	let cursor = 0;
	for (const token of value.matchAll(TOKEN)) {
		const name = token[1];
		const resolved = await credential(name);
		if (resolved === void 0) throw new MissingTemplateValue(`${where}: credential "${name}" is not configured — store it through the credential seam or remove the \${credential:${name}} template`);
		out += value.slice(cursor, token.index) + resolved;
		cursor = token.index + token[0].length;
	}
	return out + value.slice(cursor);
}
//#endregion
//#region lib/types/credentials.js
/** Runtime template resolution and secret redaction for one MCP instance. */
/**
* The transport strings that may carry `${credential:…}` tokens, with their configuration paths.
* @param config - server configuration.
* @returns each templated value with its path relative to the configuration.
*/
function templatedFields(config) {
	if (config.transport === "stdio") return [
		[config.command, "command"],
		...config.args.map((arg, index) => [arg, `args[${String(index)}]`]),
		...Object.entries(config.env).map(([key, value]) => [value, `env.${key}`]),
		[config.cwd, "cwd"]
	];
	return [[config.url, "url"], ...Object.entries(config.headers).map(([key, value]) => [value, `headers.${key}`])];
}
/** Resolves raw configuration through the current credential provider and redacts every secret the instance sent. */
var McpTemplateBinding = class {
	ctx;
	config;
	/** Enabled credential references from raw configuration, including currently unconfigured references. */
	refs;
	/** Resolved values and their URL-encoded forms, retained for the instance lifetime. */
	secrets = /* @__PURE__ */ new Set();
	constructor(ctx, config) {
		this.ctx = ctx;
		this.config = config;
		const strings = templatedFields(config).map(([value]) => value);
		this.refs = new Set(config.expandTemplates ? strings.flatMap(credentialRefsIn) : []);
		if (config.expandTemplates) {
			for (const value of strings) assertTemplateSyntax(value, `mcp-client(${config.serverName})`);
			if (this.refs.size > 0 && ctx.get("credentials") === void 0) throw new McpLocalError("MCP credential templates require a credentials provider", "MCP_CREDENTIALS_UNAVAILABLE");
		}
	}
	/**
	* Retain a secret obtained outside template resolution, such as an OAuth access token.
	* @param value - secret sent by this instance; empty or absent values are ignored.
	* @returns the same value, for use inline.
	*/
	remember(value) {
		if (value !== void 0 && value !== "") this.secrets.add(value).add(encodeURIComponent(value));
		return value;
	}
	/** Whether this instance sends secrets: templates are expanded or OAuth is configured. */
	get redacting() {
		return this.config.expandTemplates || this.config.transport === "streamable-http" && this.config.oauth !== void 0;
	}
	/**
	* Replace every secret this binding resolved or remembered, including earlier rotations.
	* @param text - diagnostic or upstream text.
	* @returns the text with those secrets replaced by `[redacted]`.
	*/
	redact(text) {
		return redactSecrets(text, this.secrets);
	}
	/**
	* Format a failure, naming the operation and redacting secrets when templates or OAuth are enabled.
	* @param error - caught operation failure.
	* @param operation - local operation name for the diagnostic.
	* @returns diagnostic text safe for the configured template mode.
	*/
	diagnostic(error, operation) {
		if (!this.redacting) return describeError(error);
		return `mcp-client(${this.config.serverName}): ${operation}: ${this.redact(describeError(error))}`;
	}
	/**
	* Resolve transport strings without changing the plugin's raw configuration.
	* @param signal - cancellation checked before and after template resolution.
	* @returns resolved transport configuration, or the raw configuration when expansion is disabled.
	* @throws when a credential or the credentials provider is unavailable.
	*/
	async resolve(signal) {
		signal.throwIfAborted();
		if (!this.config.expandTemplates) return this.config;
		const values = /* @__PURE__ */ new Map();
		const credential = (ref) => {
			let value = values.get(ref);
			if (value === void 0) {
				const provider = this.ctx.get("credentials");
				if (provider === void 0) throw new McpLocalError("MCP credential templates require a credentials provider", "MCP_CREDENTIALS_UNAVAILABLE");
				value = provider.resolve(ref).then((result) => {
					return result === void 0 ? void 0 : this.remember(result.value);
				});
				values.set(ref, value);
			}
			return value;
		};
		const resolve = async (value, path) => {
			const result = await resolveTemplateString(value, path, credential);
			signal.throwIfAborted();
			return result;
		};
		const record = async (value, path) => {
			const resolved = [];
			for (const [key, entry] of Object.entries(value)) resolved.push([key, await resolve(entry, `${path}.${key}`)]);
			return Object.fromEntries(resolved);
		};
		const config = this.config;
		if (config.transport === "stdio") {
			const args = [];
			for (const [index, arg] of config.args.entries()) args.push(await resolve(arg, `args[${index}]`));
			return {
				...config,
				command: await resolve(config.command, "command"),
				args,
				env: await record(config.env, "env"),
				cwd: await resolve(config.cwd, "cwd")
			};
		}
		return {
			...config,
			url: await resolve(config.url, "url"),
			headers: await record(config.headers, "headers")
		};
	}
};
//#endregion
//#region lib/types/tools.js
/**
* Tool bridge: discovers MCP tools, registers them on the harness ToolRuntime
* under deterministic server-qualified public names, and handles re-sync when
* the server's tool list changes.
*
* Naming contract (see the mcp-client Agent Note "Naming invariants"): every MCP tool
* has the stable identity `(serverName, rawName)`; the model-facing public name
* is `mcp__<serverName>__<rawName>`, normalized to the DeepSeek function-name
* constraints. The raw name is only ever sent on the wire (`tools/call`); the
* public name is never parsed to recover it.
*
* @module
*/
/** What a request reports when the server refused it for its session and no second attempt returned a result. */
const SESSION_EXPIRED_NOT_RUN = "MCP server session expired; this call was not run. A new call may succeed after the client reconnects. State the server kept for the expired session may be lost.";
/**
* The server refused a request because it no longer knows the session, so the request did not run
* (`MCP_SERVER_UNAVAILABLE`).
*/
var McpSessionRefused = class extends McpToolError {
	replacement;
	constructor(replacement) {
		super(SESSION_EXPIRED_NOT_RUN, "MCP_SERVER_UNAVAILABLE");
		this.replacement = replacement;
	}
};
/**
* Registration failed after the prior generation was removed and partial
* registrations were rolled back (`MCP_TOOL_REGISTRATION_FAILED`).
*/
var McpToolRegistrationError = class extends McpLocalError {
	constructor(message, options) {
		super(message, "MCP_TOOL_REGISTRATION_FAILED", options);
	}
};
/**
* DeepSeek function-name contract: at most 64 characters. Wire-protocol
* constant, not configuration.
*/
const MAX_PUBLIC_NAME_LENGTH = 64;
/** DeepSeek function-name contract: only `[A-Za-z0-9_-]` is allowed. */
const INVALID_NAME_CHARS = /[^A-Za-z0-9_-]/g;
/** Hex chars of the SHA-256 identity hash appended on lossy normalization. */
const HASH_LENGTH = 12;
/** Raster formats supported by the durable attachment vocabulary. */
const IMAGE_MEDIA_TYPES = [
	"image/png",
	"image/jpeg",
	"image/webp",
	"image/gif"
];
/** Canonical RFC 4648 base64, excluding whitespace and URL-safe aliases. */
const CANONICAL_BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
/**
* Derive the model-facing public name for one MCP tool.
*
* Deterministic pure function of `(serverName, rawName)`: the clean case is
* `mcp__<serverName>__<rawName>` verbatim. When character replacement or
* truncation to the DeepSeek function-name contract (64 chars,
* `[A-Za-z0-9_-]`) changes the name, a 12-hex-char SHA-256 hash of the
* identity is appended so distinct MCP identities never collapse into the
* same public name.
*
* @param serverName - Stable local namespace from plugin config.
* @param rawName - The MCP server's own tool name.
* @returns The globally unique, model-facing ToolRuntime name.
*/
function publicToolName(serverName, rawName) {
	const joined = `mcp__${serverName}__${rawName}`;
	const normalized = joined.replace(INVALID_NAME_CHARS, "_");
	if (normalized === joined && normalized.length <= MAX_PUBLIC_NAME_LENGTH) return normalized;
	const hash = createHash("sha256").update(`${serverName}\0${rawName}`).digest("hex").slice(0, HASH_LENGTH);
	return `${normalized.slice(0, MAX_PUBLIC_NAME_LENGTH - HASH_LENGTH - 1)}_${hash}`;
}
/**
* Sync the MCP server's tool list into the harness ToolRuntime.
*
* Two phases keep the swap safe:
*
* 1. Fetch: let the SDK aggregate `tools/list` and build the full next
*    generation of `ToolDefinition`s under public names. Any failure here
*    (network error or duplicate raw name) rejects
*    and leaves the previous generation registered untouched.
* 2. Swap: dispose the previous generation, register the new one; an
*    on-demand server publishes it to its loader, which registers only the
*    loader tool and the tools agents loaded. A registry
*    conflict here can only mean a foreign registration squats on this
*    server's `mcp__<serverName>__` namespace — the partial generation is
*    rolled back (zero tools from this server), logged, and rejected so the
*    supervisor closes the failed connection generation.
*
* @param client - Connected MCP Client instance used to list and call tools.
* @param ctx - Cordis context providing the `tools` service for registration.
* @param opts - server namespace, call timeout, generation signal, optional error formatter, and optional on-demand loader.
* @param previous - Disposer map from the prior sync generation; disposed
*   during the swap phase (only after the fetch phase succeeded).
* @param eligible - Judged again at the commit point, after the listing
*   settled: a sync whose generation was abandoned meanwhile (startup budget
*   elapsed, connection closed) publishes nothing and leaves `previous`
*   untouched.
* @returns A map of registered public tool names to their unregister
*   disposers — the exact set of live registrations owned by this server; an
*   on-demand server's map holds only its loader's publication.
*/
async function syncTools(client, ctx, opts, previous, eligible = () => true) {
	const definitions = /* @__PURE__ */ new Map();
	const sends = /* @__PURE__ */ new Map();
	const response = client.getServerCapabilities()?.tools === void 0 ? { tools: [] } : await client.listTools(void 0, {
		cacheMode: "refresh",
		signal: opts.signal
	});
	const outputValidators = new AjvJsonSchemaValidator();
	for (const tool of response.tools) {
		const publicName = publicToolName(opts.serverName, tool.name);
		if (definitions.has(publicName)) throw new Error(`mcp-client(${opts.serverName}): server listed tool "${tool.name}" more than once — invalid tool list`);
		if (publicName === opts.loader?.name) {
			ctx.logger.warn(`mcp-client(${opts.serverName}): server tool "${tool.name}" is not offered because its name is the on-demand loader's`);
			continue;
		}
		const { outputSchema: _outputSchema, ...callDefinition } = tool;
		const outputCheck = compileOutputCheck(outputValidators, tool);
		const invalidResult = (reason) => {
			const message = `Tool "${tool.name}" returned an invalid MCP result: ${reason}`;
			return new McpToolError(opts.redact === void 0 ? message : opts.redact(message), "MCP_INVALID_RESULT");
		};
		const send = async (args, execution) => {
			if (opts.signal.aborted) throw new McpToolError(`mcp-client(${opts.serverName}): server is disconnected`, "MCP_SERVER_UNAVAILABLE");
			if (outputCheck !== void 0 && "compileError" in outputCheck) throw invalidResult(`its output schema cannot be compiled: ${outputCheck.compileError}`);
			let result;
			try {
				result = await client.callTool({
					name: tool.name,
					arguments: args
				}, {
					signal: AbortSignal.any([execution.signal, opts.signal]),
					timeout: opts.toolCallTimeoutMs,
					toolDefinition: callDefinition
				});
			} catch (error) {
				execution.signal.throwIfAborted();
				opts.signal.throwIfAborted();
				throw opts.recovery?.refusal(error) ?? mcpRequestError(error, `tool "${tool.name}"`, opts.redact);
			}
			if (result.isError !== true) {
				const failure = outputCheck === void 0 ? void 0 : outputCheck.check(result.structuredContent);
				if (failure !== void 0) throw invalidResult(failure);
				return result;
			}
			if (opts.redact === void 0) return result;
			return {
				isError: true,
				content: [{
					type: "text",
					text: opts.redact(extractText(result.content, tool.name))
				}]
			};
		};
		sends.set(tool.name, send);
		definitions.set(publicName, {
			rawName: tool.name,
			definition: createMcpToolDefinition(ctx, {
				name: publicName,
				rawName: tool.name,
				description: tool.description ?? "",
				inputSchema: tool.inputSchema,
				outputSchema: tool.outputSchema,
				taskRequired: tool.execution?.taskSupport === "required",
				call: async (args, execution) => {
					try {
						return await send(args, execution);
					} catch (error) {
						if (!(error instanceof McpSessionRefused)) throw error;
						return await sendAgain(tool.name, error, args, execution, opts.toolCallTimeoutMs);
					}
				}
			})
		});
	}
	if (!eligible()) return previous;
	for (const dispose of previous.values()) dispose();
	const disposers = /* @__PURE__ */ new Map();
	try {
		if (opts.loader === void 0) for (const [publicName, { definition }] of definitions) disposers.set(publicName, opts.registrar.register(ctx, definition));
		else {
			const offered = new Map([...definitions.values()].map(({ rawName, definition }) => [rawName, definition]));
			disposers.set(opts.loader.name, opts.loader.publish(offered));
		}
	} catch (error) {
		for (const dispose of disposers.values()) dispose();
		ctx.logger.error(`mcp-client(${opts.serverName}): tool registration failed, no tools registered: ${String(error)}`);
		throw new McpToolRegistrationError("MCP tool registration failed", { cause: error });
	}
	opts.recovery?.publish(sends);
	return disposers;
}
/**
* Send a call the server refused for its session once more, on the connection that replaces the refused one. The
* wait for that connection ends with the caller's cancellation or after `timeoutMs`.
* @param rawName - the refused call's upstream tool name.
* @param refused - the first attempt's rejection.
* @param args - the refused call's arguments, sent unchanged.
* @param execution - the refused call's ToolRuntime invocation.
* @param timeoutMs - longest wait for the replacement connection.
* @returns the second attempt's raw MCP result. Rejects with `refused` when no replacement connects in time or the
*   replacement does not list the tool; the second attempt's failures are rejected unchanged, including its own
*   {@link McpSessionRefused}.
*/
async function sendAgain(rawName, refused, args, execution, timeoutMs) {
	execution.signal.throwIfAborted();
	const ended = AbortSignal.any([execution.signal, AbortSignal.timeout(timeoutMs)]);
	const waited = Promise.withResolvers();
	const stop = () => {
		waited.resolve(void 0);
	};
	ended.addEventListener("abort", stop, { once: true });
	const sends = await Promise.race([refused.replacement, waited.promise]);
	ended.removeEventListener("abort", stop);
	execution.signal.throwIfAborted();
	const send = sends?.get(rawName);
	if (send === void 0) throw refused;
	return await send(args, execution);
}
/**
* Compile one tool's advertised output schema with the validator the SDK uses on Node.
* @param validators - validator provider shared by one listing.
* @param tool - listed tool; a tool without `outputSchema` needs no check.
* @returns the check, a compile failure, or undefined without an output schema.
*/
function compileOutputCheck(validators, tool) {
	if (tool.outputSchema === void 0) return void 0;
	let validate;
	try {
		validate = validators.getValidator(tool.outputSchema);
	} catch (error) {
		return { compileError: describeError(error) };
	}
	return { check(structured) {
		if (structured === void 0) return "the tool has an output schema but returned no structured content";
		try {
			const result = validate(structured);
			return result.valid ? void 0 : `structured content does not match the output schema: ${result.errorMessage}`;
		} catch (error) {
			return `structured content could not be validated: ${describeError(error)}`;
		}
	} };
}
/** Keep a supported advertised schema; unsupported MCP vocabulary falls back to JsonValue. */
function supportedOutputSchema(candidate) {
	if (candidate === void 0) return void 0;
	try {
		assertSupportedJsonSchema(candidate);
		return candidate;
	} catch {
		return;
	}
}
/**
* Adapt an upstream MCP tool to canonical values and durable image content.
* Registration, provider lifetime, deadlines, and transport belong to the caller.
* @param ctx - plugin context carrying optional attachment and model services.
* @param options - upstream tool fields and its raw-result callback.
* @returns the unregistered ToolRuntime definition.
*/
function createMcpToolDefinition(ctx, options) {
	const { name, rawName, description, inputSchema } = options;
	const projections = /* @__PURE__ */ new WeakMap();
	return {
		name,
		description,
		parameters: inputSchema,
		output: createOutput(rawName, supportedOutputSchema(options.outputSchema)),
		execute: createExecutor(ctx, options, projections),
		projectContent(exec, result) {
			const projection = projections.get(exec);
			if (projection === void 0) return void 0;
			projections.delete(exec);
			if (result.isError) return void 0;
			if (!isDeepStrictEqual(result.value, projection.value)) return void 0;
			return projection.content;
		}
	};
}
/** Build the canonical result schema and existing Native text projection. */
function createOutput(rawName, structuredSchema) {
	return {
		schema: {
			type: "object",
			properties: {
				content: {
					type: "array",
					items: {},
					description: "MCP content blocks in order. An image block is an Image when the program can read it; otherwise it is the raw MCP block."
				},
				structuredContent: structuredSchema ?? {}
			},
			required: structuredSchema === void 0 ? ["content"] : ["content", "structuredContent"],
			additionalProperties: false
		},
		render(_args, value) {
			return [{
				type: "text",
				text: extractText(value.content, rawName)
			}];
		}
	};
}
/**
* Invoke the caller-owned raw-result callback and prepare canonical content.
* MCP isError results reject before image storage so ToolRuntime records failure.
*/
function createExecutor(ctx, options, projections) {
	const { rawName, taskRequired } = options;
	return async (args, exec) => {
		if (taskRequired) throw new McpToolError(`Tool "${rawName}" requires task-based execution, which this bridge does not support`, "MCP_UNSUPPORTED_TASK_EXECUTION");
		const argsObj = typeof args === "object" && args !== null ? args : {};
		const parsed = specTypeSchemas.CallToolResult["~standard"].validate(await options.call(argsObj, exec));
		if (parsed.issues !== void 0) throw new McpToolError(`Tool "${rawName}" returned an invalid MCP result: ${parsed.issues.map((issue) => issue.message).join("; ")}`, "MCP_INVALID_RESULT");
		const result = parsed.value;
		const content = result.content;
		const text = extractText(content, rawName);
		if (result.isError === true) throw new McpToolError(text, "MCP_TOOL_ERROR");
		const value = {
			content,
			...result.structuredContent !== void 0 ? { structuredContent: result.structuredContent } : {}
		};
		if (!containsImage(content)) return value;
		const { content: projected, attachments } = await prepareImageProjection(ctx, exec, content, rawName);
		const admitted = attachments === void 0 ? value : {
			...value,
			content: content.map((block, index) => {
				const ref = attachments.get(index);
				return ref === void 0 || !isRecord(block) ? block : {
					...block,
					attachment: { ...ref }
				};
			})
		};
		projections.set(exec, {
			value: admitted,
			content: projected
		});
		return admitted;
	};
}
/** Whether an untrusted MCP content array contains a declared image block. */
function containsImage(content) {
	return content.some((value) => isRecord(value) && value.type === "image");
}
/** Narrow one JSON value to a string-keyed object. */
function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
/** Narrow a declared MIME string to the durable image vocabulary. */
function isImageMediaType(value) {
	return IMAGE_MEDIA_TYPES.includes(value);
}
/** Decode one projected image without accepting base64 aliases. */
function decodeImage(block) {
	if (!isImageMediaType(block.mimeType)) throw new Error("the declared media type is not PNG, JPEG, WebP, or GIF");
	if (!CANONICAL_BASE64.test(block.data)) throw new Error("the image data is not canonical base64");
	const data = Buffer.from(block.data, "base64");
	if (data.toString("base64") !== block.data) throw new Error("the image data is not canonical base64");
	return {
		data,
		mediaType: block.mimeType
	};
}
/**
* Resolve the active model route and durable store for an image-bearing result.
* @param ctx - plugin context with optional services.
* @param exec - exact tool execution whose agent supplies the latest route.
* @returns the attachment store after exact positive image-capability proof.
*/
async function resolveImageAdmission(ctx, exec) {
	const attachments = ctx.get("attachments");
	if (attachments === void 0) throw new Error("no attachment store is mounted");
	const routed = exec.agent?.session.requestHeader()?.config;
	const provider = routed?.provider ?? exec.agent?.options.provider;
	const model = routed?.model ?? exec.agent?.options.model;
	const llm = ctx.get("llm");
	if (provider === void 0 || model === void 0 || llm === void 0) throw new Error("the current model route could not be resolved");
	let info;
	try {
		info = await llm.resolveModelInfo(provider, model, exec.signal);
	} catch {
		throw new Error("the current model route could not be verified");
	}
	if (info.inputModalities === void 0 || !info.inputModalities.includes("image")) throw new Error(`model "${model}" does not declare image input`);
	if (exec.signal.aborted) throw new Error("the tool call was canceled before image storage");
	return attachments;
}
/** Stable diagnostic text for an image block that was not admitted. */
function imageDiagnostic(block, reason) {
	return `[image unavailable: ${block.mimeType ?? "unknown media type"}; ${reason}; raw image data remains available to programmatic callers]`;
}
/**
* Decode, preflight, and durably save one MCP result's ordered image batch.
* Any refusal projects every image as text while retaining the canonical raw
* value for programmatic callers.
* @returns the projected content and, after admission, each image's reference by content index.
*/
async function prepareImageProjection(ctx, exec, content, toolName) {
	const decoded = [];
	const validationErrors = /* @__PURE__ */ new Map();
	const imageIndexes = [];
	for (const [index, value] of content.entries()) {
		if (!isRecord(value) || value.type !== "image") continue;
		imageIndexes.push(index);
		try {
			decoded.push(decodeImage(value));
		} catch (error) {
			validationErrors.set(index, error.message);
		}
	}
	if (validationErrors.size > 0) return { content: projectContent(content, toolName, (block, index) => ({
		type: "text",
		text: imageDiagnostic(block, validationErrors.get(index) ?? "another image in the same result was invalid")
	})) };
	let attachments;
	try {
		attachments = await resolveImageAdmission(ctx, exec);
	} catch (error) {
		const reason = error.message;
		return { content: projectContent(content, toolName, (block) => ({
			type: "text",
			text: imageDiagnostic(block, reason)
		})) };
	}
	try {
		const refs = await attachments.saveImages(decoded);
		const byIndex = new Map(imageIndexes.map((index, offset) => [index, refs[offset]]));
		return {
			content: projectContent(content, toolName, (_block, index) => ({
				type: "image",
				attachment: byIndex.get(index)
			})),
			attachments: byIndex
		};
	} catch (error) {
		const reason = isImageAdmissionError(error) ? `image admission rejected the result: ${error.message}` : "durable image storage rejected the result";
		return { content: projectContent(content, toolName, (block) => ({
			type: "text",
			text: imageDiagnostic(block, reason)
		})) };
	}
}
/**
* Extract text from an MCP content array into a single string.
* - text blocks: join with '\n'
* - image/audio/resource blocks: replaced with a placeholder
*
* Policy-owned canonical-value replacements may omit fields required on the MCP wire.
*/
function extractText(mcpContent, toolName) {
	return projectContent(mcpContent, toolName).map((block) => block.text).join("\n");
}
/**
* Project ordered MCP blocks into the core content vocabulary.
* Text-like runs are newline-coalesced; admitted images split those runs at
* their original position.
*/
function projectContent(mcpContent, toolName, image = (block) => ({
	type: "text",
	text: imageDiagnostic(block, "this result was not admitted to durable model context")
})) {
	const projected = [];
	const text = [];
	const flushText = () => {
		if (text.length === 0) return;
		projected.push({
			type: "text",
			text: text.splice(0).join("\n")
		});
	};
	for (const [index, value] of mcpContent.entries()) {
		if (!isRecord(value)) {
			text.push("[unsupported MCP content block: expected an object]");
			continue;
		}
		const block = value;
		switch (block.type) {
			case "text":
				if (block.text !== void 0) text.push(block.text);
				break;
			case "image":
				flushText();
				projected.push(image(block, index));
				break;
			case "resource_link":
				if (block.name === void 0 || block.uri === void 0) text.push("[resource link unavailable: the MCP block is missing its name or URI]");
				else text.push(`Resource link: ${block.name} (${block.uri})`);
				break;
			case "audio":
				text.push(`[audio result unsupported: ${block.mimeType ?? "unknown media type"}; raw audio data remains available to programmatic callers]`);
				break;
			case "resource":
				text.push("[embedded resource unsupported; raw resource data remains available to programmatic callers]");
				break;
			default: text.push(`[unsupported MCP content type: ${block.type}]`);
		}
	}
	flushText();
	return projected.length > 0 ? projected : [{
		type: "text",
		text: `(${toolName} returned no model-visible content)`
	}];
}
//#endregion
//#region lib/types/tool-loading.js
/**
* On-demand tool loading for one MCP server: the server's tools stay out of the
* tool registry, a system prompt section lists them, and the server's loader
* tool registers the selected ones in the calling agent's own scope.
*
* @module
*/
/** Raw name of the loader tool inside the server's `mcp__<serverName>__` namespace. */
const LOADER_RAW_NAME = "load_tools";
/**
* Owns one on-demand server's loader tool, its prompt catalog, and each agent's
* loaded tools. A published generation registers the loader and re-registers
* every agent's loaded tools that the generation still offers.
*/
var McpToolLoader = class {
	ctx;
	serverName;
	descriptionMaxLength;
	registrar;
	/** Model-facing name of this server's loader tool. */
	name;
	tool;
	/** The published generation's tools by raw name; empty while none is published. */
	offered = /* @__PURE__ */ new Map();
	loads = /* @__PURE__ */ new Map();
	/**
	* Define the loader and release each agent's loaded tools with the agent.
	* @param ctx - the server plugin's context; it owns the loader and the agents' scopes.
	* @param serverName - the server's tool namespace.
	* @param descriptionMaxLength - maximum characters of each tool's catalog summary.
	* @param registrar - registers the loader tool and loaded tools for the instance's status handle.
	*/
	constructor(ctx, serverName, descriptionMaxLength, registrar) {
		this.ctx = ctx;
		this.serverName = serverName;
		this.descriptionMaxLength = descriptionMaxLength;
		this.registrar = registrar;
		this.name = publicToolName(serverName, LOADER_RAW_NAME);
		this.tool = defineTool({
			name: this.name,
			description: `Add tools from MCP server ${serverName} to your tool list. The system prompt lists them under "On-demand tools from MCP server ${serverName}".`,
			guidance: {
				section: `mcp:${serverName}:tools`,
				order: "MCP_SERVERS",
				text: () => this.catalog()
			},
			parameters: { tools: {
				type: "array",
				required: true,
				items: { type: "string" },
				description: "Tool names exactly as that list shows them."
			} },
			output: {
				schema: { type: "string" },
				render: (_args, value) => [{
					type: "text",
					text: value
				}]
			},
			execute: (args, exec) => new Promise((resolve) => {
				resolve(this.load(args.tools, exec.agent));
			})
		});
		ctx.on("agent/disposed", ({ agent }) => {
			const loads = this.loads.get(agent);
			this.loads.delete(agent);
			loads?.scope.dispose();
		});
	}
	/** Number of tools the published generation offers. */
	get size() {
		return this.offered.size;
	}
	/**
	* Publish one generation: register the loader, then re-register each agent's loaded tools the generation still offers.
	* @param tools - the generation's tool definitions by raw name, without a tool named like the loader.
	* @returns the withdrawal, which unregisters the loader and the loaded tools while keeping the loaded names for the next generation.
	* @throws when the loader name is already registered; nothing is published then.
	*/
	publish(tools) {
		const unregister = this.registrar.register(this.ctx, this.tool);
		this.offered = tools;
		for (const loads of this.loads.values()) for (const name of loads.names) {
			const definition = tools.get(name);
			if (definition === void 0) loads.names.delete(name);
			else this.register(loads, name, definition);
		}
		return () => {
			unregister();
			this.offered = /* @__PURE__ */ new Map();
			for (const loads of this.loads.values()) {
				for (const dispose of loads.registered.values()) dispose();
				loads.registered.clear();
			}
		};
	}
	/**
	* Render the system prompt catalog of the published generation, which registers the loader.
	* @returns the catalog, or an empty string when no generation is published.
	*/
	catalog() {
		if (this.offered.size === 0) return "";
		const tools = [...this.offered].sort(([a], [b]) => a < b ? -1 : 1).map(([name, definition]) => {
			const summary = this.summary(definition.description);
			return summary === "" ? `- ${name}` : `- ${name}: ${summary}`;
		});
		return [
			`### On-demand tools from MCP server ${this.serverName}`,
			`These tools are not in your tool list. Before calling one, load it with ${this.name}.`,
			tools.join("\n")
		].join("\n\n");
	}
	/** First description line with whitespace collapsed, capped at the configured length. */
	summary(description) {
		const [first = ""] = description.trim().split("\n", 1);
		const line = first.replaceAll(/\s+/g, " ").trim();
		if (line.length <= this.descriptionMaxLength) return line;
		return truncateWithoutSplittingSurrogatePair(line, this.descriptionMaxLength - 3) + "...";
	}
	/** Validate every requested name before registering any in the agent's own scope. */
	load(requested, agent) {
		if (agent === void 0) throw new Error(`${this.name} requires an agent`);
		if (requested.length === 0) throw new Error(`${this.name} requires at least one tool name`);
		const unknown = requested.filter((name) => !this.offered.has(name));
		if (unknown.length > 0) throw new Error(`MCP server ${this.serverName} does not offer ${unknown.map((name) => `"${name}"`).join(", ")}; use names from its on-demand tool list`);
		let loads = this.loads.get(agent);
		if (loads === void 0) {
			loads = {
				scope: createScope(this.ctx, agent),
				names: /* @__PURE__ */ new Set(),
				registered: /* @__PURE__ */ new Map()
			};
			this.loads.set(agent, loads);
		}
		const loaded = [];
		const present = [];
		for (const name of new Set(requested)) {
			const definition = this.offered.get(name);
			if (loads.registered.has(name)) {
				present.push(definition.name);
				continue;
			}
			loads.registered.set(name, this.registrar.register(loads.scope.ctx, definition));
			loads.names.add(name);
			loaded.push(definition.name);
		}
		return [...loaded.length > 0 ? [`Loaded: ${loaded.join(", ")}.`] : [], ...present.length > 0 ? [`Already loaded: ${present.join(", ")}.`] : []].join("\n");
	}
	/** Register one loaded tool for one agent; a failure drops only that tool for that agent. */
	register(loads, name, definition) {
		try {
			loads.registered.set(name, this.registrar.register(loads.scope.ctx, definition));
		} catch (error) {
			loads.names.delete(name);
			this.ctx.logger.error(`mcp-client(${this.serverName}): could not restore loaded tool "${name}" for an agent: ${String(error)}`);
		}
	}
};
//#endregion
//#region lib/types/connection.js
/**
* Connection supervisor: owns the MCP client/transport generations for one
* plugin instance, keeps the harness tool registry in sync with the live
* generation, and — when the connection drops or the server no longer knows
* its Streamable HTTP session — restarts the configured server with bounded
* exponential backoff.
*
* One outage shares one attempt budget (`maxAttempts` consecutive failed
* attempts, delays doubling from `initialDelayMs` up to `maxDelayMs`). A
* connection that stays up past the stability window closes the outage, so
* the next disconnect starts a fresh budget while a crash-looping server —
* even one whose connects briefly succeed — still exhausts the cap instead of
* restarting forever. Exhaustion unregisters the server's tools and stops;
* a changed credential binding or a fresh instance resets that budget.
*
* @module
*/
/** Defaults shared by the Config schema and {@link resolveReconnectPolicy}. */
const RECONNECT_DEFAULTS = Object.freeze({
	enabled: true,
	initialDelayMs: 500,
	maxDelayMs: 3e4,
	maxAttempts: 10
});
/** Default UTF-8 byte limit for attributed server instructions. */
const DEFAULT_MAX_INSTRUCTION_BYTES = 32768;
/**
* What requests still awaiting an answer report when the client closes a connection whose session the server no
* longer knows. A request the server had refused by then reports {@link McpSessionRefused} instead.
*/
const SESSION_EXPIRED = "MCP server session expired; this call returned no result and may not have run. A new call may succeed after the client reconnects. State the server kept for the expired session may be lost.";
/**
* The one explicit resolve step from raw reconnect config to the policy the
* supervisor runs. Programmatic construction may bypass Schemastery
* normalization, so every default and bound is re-judged here — misconfiguration
* fails the plugin instance at load.
*
* @param config - Raw `reconnect` config; omission uses the defaults.
* @param path - Diagnostic prefix naming the config location in thrown messages.
* @returns The frozen resolved policy.
*/
function resolveReconnectPolicy(config, path) {
	if (config !== void 0) {
		for (const key of Object.keys(config)) if (!Object.hasOwn(RECONNECT_DEFAULTS, key)) throw new Error(`${path}.${key} is not a reconnect option`);
	}
	const enabled = config?.enabled ?? RECONNECT_DEFAULTS.enabled;
	const initialDelayMs = config?.initialDelayMs ?? RECONNECT_DEFAULTS.initialDelayMs;
	const maxDelayMs = config?.maxDelayMs ?? RECONNECT_DEFAULTS.maxDelayMs;
	const maxAttempts = config?.maxAttempts ?? RECONNECT_DEFAULTS.maxAttempts;
	if (!Number.isFinite(initialDelayMs) || initialDelayMs <= 0 || initialDelayMs > MAX_TIMER_DELAY_MS) throw new Error(`${path}.initialDelayMs must be a positive finite number no greater than ${MAX_TIMER_DELAY_MS}`);
	if (!Number.isFinite(maxDelayMs) || maxDelayMs <= 0 || maxDelayMs > MAX_TIMER_DELAY_MS) throw new Error(`${path}.maxDelayMs must be a positive finite number no greater than ${MAX_TIMER_DELAY_MS}`);
	if (initialDelayMs > maxDelayMs) throw new Error(`${path}.initialDelayMs must be less than or equal to maxDelayMs`);
	if (!Number.isInteger(maxAttempts) || maxAttempts < 1) throw new Error(`${path}.maxAttempts must be a positive integer`);
	return Object.freeze({
		enabled,
		initialDelayMs,
		maxDelayMs,
		maxAttempts
	});
}
/**
* Start the supervised connection for one MCP server and keep it alive per
* the reconnect policy. The first attempt starts in a microtask; the caller
* must register disposal before yielding.
*
* @param ctx - Cordis context providing the `tools` registry and logger.
* @param config - Resolved plugin config selecting the transport and server identity.
* @param policy - Resolved reconnect policy from {@link resolveReconnectPolicy}.
* @param status - Instance status cell this supervisor publishes transitions to.
* @param oauth - optional passive grant and refresh provider.
* @returns Handle with a `ready` promise for startup-await and a `dispose` for teardown.
*/
function startConnection(ctx, config, policy, status, oauth) {
	const label = `mcp-client(${config.serverName})`;
	const binding = new McpTemplateBinding(ctx, config);
	const diagnostic = (error, operation) => binding.diagnostic(error, operation);
	const lifetime = new AbortController();
	const readiness = Promise.withResolvers();
	const loader = config.toolLoading === "on-demand" ? new McpToolLoader(ctx, config.serverName, config.catalogDescriptionMaxLength, status) : void 0;
	let current;
	let bindingValue;
	let disposed = false;
	let serverInstructions = "";
	let disposers = /* @__PURE__ */ new Map();
	let sends = /* @__PURE__ */ new Map();
	let syncChain = Promise.resolve();
	let settling = Promise.resolve();
	let reconnectTimer;
	let failedAttempts = 0;
	let closureFailure;
	let checkingCredentials;
	let credentialsDirty = false;
	const isCurrent = (record) => !disposed && current === record && !record.wire.lifetime.signal.aborted;
	async function resolveBinding(signal) {
		const resolved = await binding.resolve(signal);
		const grant = oauth !== void 0 && resolved.transport === "streamable-http" ? await oauth.read(new URL(resolved.url).href, signal) : void 0;
		if (grant !== void 0) binding.remember(grant.tokens.access_token);
		return {
			config: resolved,
			...grant === void 0 ? {} : { grant }
		};
	}
	function authorizationFailed(record, error) {
		if (!isCurrent(record)) return;
		current = void 0;
		stopTimers();
		clearTools();
		settling = close(record, error).then(async () => {
			await syncChain;
			clearTools();
			readiness.resolve({ error });
			if (!isStopped()) status.update({
				state: "waiting-authorization",
				reason: error.reason,
				lastError: error.message
			});
		});
	}
	function stopTimers() {
		clearTimeout(reconnectTimer);
		reconnectTimer = void 0;
	}
	function clearTools() {
		for (const dispose of disposers.values()) try {
			dispose();
		} catch (error) {
			closureFailure = {
				...status.closure(),
				cleanupError: diagnostic(error, "tool cleanup")
			};
			status.recordClosure(closureFailure);
			ctx.logger.error(`${label}: tool cleanup failed: ${diagnostic(error, "tool cleanup")}`);
		}
		disposers = /* @__PURE__ */ new Map();
		sends = /* @__PURE__ */ new Map();
		serverInstructions = "";
	}
	async function close(record, reason) {
		const result = await record.wire.close(reason);
		if (!result.closeConfirmed || result.cleanupError !== void 0) closureFailure ??= result;
		status.recordClosure(closureFailure ?? result);
		if (closureFailure !== void 0 && !disposed) {
			const error = new Error(closureFailure.cleanupError);
			status.update({
				state: "failed",
				reason: "unclosed-generation",
				lastError: error.message
			});
			readiness.resolve({ error });
		}
		return closureFailure === void 0;
	}
	function enqueueSync(record) {
		const run = syncChain.then(async () => {
			if (!isCurrent(record)) return;
			await record.wire.run(async (signal) => {
				disposers = await syncTools(record.wire.client, ctx, {
					serverName: config.serverName,
					toolCallTimeoutMs: config.toolCallTimeoutMs,
					signal,
					recovery: {
						refusal: (error) => refusal(record, error),
						publish: (next) => {
							sends = next;
						}
					},
					...binding.redacting ? { redact: (text) => binding.redact(text) } : {},
					...loader === void 0 ? {} : { loader },
					registrar: status
				}, disposers, () => isCurrent(record));
			});
		});
		syncChain = run.then(() => void 0, () => void 0);
		return run;
	}
	function scheduleReconnect(error, connectedAt) {
		if (disposed || closureFailure !== void 0) return;
		if (!policy.enabled) {
			const message = connectedAt !== void 0 ? "connection lost and reconnect is disabled — registered tools will fail until an HMR reload or Host restart" : "connection failed and reconnect is disabled — no tools were registered; reload the plugin or restart the Host to connect";
			status.update({
				state: "failed",
				reason: "reconnect-disabled",
				lastError: error
			});
			ctx.logger.error(`${label}: ${message}`);
			return;
		}
		if (connectedAt !== void 0 && Date.now() - connectedAt >= policy.maxDelayMs) failedAttempts = 0;
		failedAttempts++;
		if (failedAttempts > policy.maxAttempts) {
			syncChain = syncChain.then(clearTools);
			status.update({
				state: "failed",
				reason: "gave-up",
				lastError: error
			});
			ctx.logger.error(`${label}: giving up after ${policy.maxAttempts} consecutive failed reconnect attempts — tools unregistered; reload the plugin or restart the Host to reconnect`);
			return;
		}
		const delayMs = Math.min(policy.maxDelayMs, policy.initialDelayMs * 2 ** (failedAttempts - 1));
		const action = connectedAt !== void 0 ? "connection lost; reconnecting" : "connection failed; retrying";
		ctx.logger.warn(`${label}: ${action} in ${delayMs}ms (attempt ${failedAttempts}/${policy.maxAttempts})`);
		status.update({
			state: "reconnecting",
			attempt: failedAttempts,
			maxAttempts: policy.maxAttempts,
			nextRetryAtMs: Date.now() + delayMs,
			lastError: error
		});
		reconnectTimer = setTimeout(() => {
			reconnectTimer = void 0;
			const expired = current;
			settling = expired === void 0 ? connectGeneration() : release(expired).then(connectGeneration);
		}, delayMs);
		reconnectTimer.unref();
	}
	function lost(record, error, reason) {
		if (!isCurrent(record) || record.expired !== void 0) return;
		current = void 0;
		settling = close(record, reason).then((confirmed) => {
			readiness.resolve({ error: new Error(error) });
			if (confirmed) scheduleReconnect(error, record.connectedAt);
		});
	}
	/**
	* Close a generation whose session expired. Its requests still awaiting an answer fail with
	* {@link SESSION_EXPIRED}.
	*/
	async function release(record) {
		current = void 0;
		await close(record, new McpLocalError(SESSION_EXPIRED, "MCP_CONNECTION_CLOSED"));
	}
	/**
	* The outcome of the connection attempt that follows a lost connection.
	* @returns the replacement's tool call attempts once it is connected, or undefined when the attempt fails, none
	*   is made, or the instance is disposed first.
	*/
	function replacement() {
		const outcome = Promise.withResolvers();
		let attempted = false;
		const settle = (connected) => {
			stop();
			lifetime.signal.removeEventListener("abort", cancel);
			outcome.resolve(connected ? sends : void 0);
		};
		const cancel = () => {
			settle(false);
		};
		const stop = status.onChange((next) => {
			if (next.state === "connecting") attempted = true;
			else if (next.state !== "reconnecting" || attempted) settle(next.state === "connected");
		});
		lifetime.signal.addEventListener("abort", cancel, { once: true });
		return outcome.promise;
	}
	/**
	* Classify the rejection of one request sent on `record`.
	* @returns the failure to report when the server refused that request for its session; undefined otherwise.
	*/
	function refusal(record, error) {
		return record.expired !== void 0 && sessionRejected(error) ? new McpSessionRefused(record.expired) : void 0;
	}
	function isStopped() {
		return disposed || closureFailure !== void 0;
	}
	function requestCredentialRefresh() {
		if (isStopped()) return;
		credentialsDirty = true;
		checkingCredentials ??= (async () => {
			while (credentialsDirty && !isStopped()) {
				credentialsDirty = false;
				let next;
				try {
					next = await resolveBinding(lifetime.signal);
				} catch (error) {
					if (!(error instanceof MissingTemplateValue) && !(error instanceof McpAuthorizationRequired)) throw error;
				}
				const nextValue = next === void 0 ? {} : {
					config: next.config,
					...next.grant === void 0 ? {} : { grantId: next.grant.id }
				};
				if (disposed || bindingValue !== void 0 && deepEqualJson(nextValue, bindingValue)) continue;
				stopTimers();
				const record = current;
				const attempt = settling;
				current = void 0;
				if (record !== void 0) await close(record);
				await attempt;
				await syncChain;
				stopTimers();
				clearTools();
				if (isStopped()) {
					readiness.resolve({ error: /* @__PURE__ */ new Error("MCP credential refresh cleanup is incomplete") });
					return;
				}
				failedAttempts = 0;
				bindingValue = nextValue;
				settling = connectGeneration();
			}
		})().catch((error) => {
			if (!disposed) ctx.logger.error(`${label}: credential refresh failed: ${diagnostic(error, "credential refresh")}`);
		}).finally(() => {
			checkingCredentials = void 0;
			if (credentialsDirty) requestCredentialRefresh();
		});
	}
	if (binding.refs.size > 0) ctx.on("credentials/reference-updated", (ref) => {
		if (binding.refs.has(String(ref))) requestCredentialRefresh();
	});
	if (oauth !== void 0) ctx.on("credentials/record-updated", (key) => {
		if (key === oauth.key) requestCredentialRefresh();
	});
	async function connectGeneration() {
		if (isStopped()) return;
		const client = new Client({
			name: "dsh-mcp-client",
			version: "0.0.1"
		}, {
			capabilities: {},
			versionNegotiation: { mode: "auto" },
			listChanged: { tools: {
				autoRefresh: false,
				debounceMs: 0,
				onChanged: () => {
					refreshTools();
				}
			} }
		});
		const record = { wire: new McpGeneration(client, config.closeTimeoutMs, (error) => diagnostic(error, "cleanup")) };
		current = record;
		status.opened();
		status.update({
			state: "connecting",
			attempt: failedAttempts
		});
		client.onclose = () => {
			if (record.connectedAt !== void 0) lost(record, "connection closed");
		};
		client.onerror = (error) => {
			if (record.connectedAt !== void 0 && client.transport?.sessionId !== void 0) {
				if (sessionRejected(error)) {
					if (!isCurrent(record) || record.expired !== void 0) return;
					record.expired = replacement();
					scheduleReconnect("server session expired", record.connectedAt);
					reconnectTimer ??= setTimeout(() => {
						reconnectTimer = void 0;
						settling = release(record);
					});
					return;
				}
				if (eventStreamRefused(error)) {
					record.wire.run((signal) => client.ping({
						signal,
						timeout: config.toolCallTimeoutMs
					})).catch(() => void 0);
					return;
				}
			}
			const failure = oauth === void 0 ? void 0 : oauthFailure(error);
			if (failure === void 0) return;
			if (failure.reason === "binding" && (credentialsDirty || checkingCredentials !== void 0)) return;
			authorizationFailed(record, failure);
		};
		async function refreshTools() {
			if (!isCurrent(record)) return;
			ctx.logger.info(`${label}: tool list changed, re-syncing`);
			try {
				await enqueueSync(record);
				if (isCurrent(record) && record.expired === void 0 && record.connectedAt !== void 0) status.update({
					state: "connected",
					toolCount: loader?.size ?? disposers.size,
					connectedAt: record.connectedAt
				});
			} catch (error) {
				if (error instanceof McpToolRegistrationError) lost(record, diagnostic(error, "tool synchronization"));
				else if (isCurrent(record) && record.expired === void 0) ctx.logger.error(`${label}: tool re-sync failed: ${diagnostic(error, "tool synchronization")}`);
			}
		}
		try {
			const startedAt = Date.now();
			const remaining = () => config.startupTimeoutMs === void 0 ? void 0 : config.startupTimeoutMs - (Date.now() - startedAt);
			const next = await record.wire.run((signal) => resolveBinding(signal), remaining());
			const resolved = next.config;
			bindingValue = {
				config: resolved,
				...next.grant === void 0 ? {} : { grantId: next.grant.id }
			};
			const auth = oauth !== void 0 && next.grant !== void 0 ? oauth.transport(next.grant, record.wire.lifetime.signal, (url, init) => record.wire.run(() => globalThis.fetch(url, init))) : void 0;
			await record.wire.connect(resolved, remaining(), auth?.fetch, auth === void 0 ? void 0 : {
				...auth.authProvider,
				token: async () => binding.remember(await auth.authProvider.token())
			});
			if (!isCurrent(record)) return;
			const text = client.getInstructions()?.trimEnd() ?? "";
			const instructions = text ? `### MCP server: ${config.serverName}\n\n${text}` : "";
			const maxInstructionBytes = config.maxInstructionBytes ?? 32768;
			if (Buffer.byteLength(instructions) > maxInstructionBytes) throw new McpLocalError(`${label}: server instructions exceed maxInstructionBytes (${maxInstructionBytes})`, "MCP_INSTRUCTIONS_TOO_LARGE");
			const sync = enqueueSync(record);
			const budget = remaining();
			await (budget === void 0 ? sync : withDeadline(sync, budget, `${label}: startup timed out`));
			if (!isCurrent(record)) return;
			record.wire.assertOpen();
			serverInstructions = instructions;
			record.connectedAt = Date.now();
			status.update({
				state: "connected",
				toolCount: loader?.size ?? disposers.size,
				connectedAt: record.connectedAt
			});
			readiness.resolve({});
			if (failedAttempts > 0) ctx.logger.info(`${label}: reconnected and re-synced tools (attempt ${failedAttempts}/${policy.maxAttempts})`);
		} catch (error) {
			if (current !== record) return;
			current = void 0;
			const confirmed = await close(record);
			readiness.resolve({ error: binding.redacting ? new Error(diagnostic(error, "startup")) : error });
			if (disposed || !confirmed) return;
			if (error instanceof MissingTemplateValue) {
				bindingValue = {};
				status.update({
					state: "waiting-credentials",
					lastError: diagnostic(error, "credential resolution")
				});
				return;
			}
			const failure = oauth === void 0 ? void 0 : oauthFailure(error);
			if (failure !== void 0) {
				bindingValue = {};
				clearTools();
				status.update({
					state: "waiting-authorization",
					reason: failure.reason,
					lastError: failure.message
				});
				return;
			}
			ctx.logger.warn(`${label}: connection attempt failed: ${diagnostic(error, "startup")}`);
			scheduleReconnect(diagnostic(error, "startup"));
		}
	}
	settling = Promise.resolve().then(connectGeneration);
	return {
		ready: readiness.promise,
		instructions: () => serverInstructions,
		resources: { async request(request, exec) {
			const record = current;
			if (record?.connectedAt === void 0) throw new McpToolError(`${label}: server is disconnected`, "MCP_SERVER_UNAVAILABLE");
			try {
				return await record.wire.run(async (signal) => {
					const options = {
						signal: AbortSignal.any([signal, exec.signal]),
						timeout: config.toolCallTimeoutMs
					};
					const generation = record.wire.client;
					const listable = generation.getServerCapabilities()?.resources !== void 0;
					switch (request.method) {
						case "resources/list": return listable ? await generation.listResources(request.cursor === void 0 ? void 0 : { cursor: request.cursor }, options) : { resources: [] };
						case "resources/templates/list": return listable ? await generation.listResourceTemplates(request.cursor === void 0 ? void 0 : { cursor: request.cursor }, options) : { resourceTemplates: [] };
						case "resources/read": return await generation.readResource({ uri: request.uri }, options);
						/* v8 ignore next -- exhaustive over the closed resource request union */
						default: return assertNever(request);
					}
				});
			} catch (error) {
				exec.signal.throwIfAborted();
				throw refusal(record, error) ?? mcpRequestError(error, request.method, binding.redacting ? (text) => binding.redact(text) : void 0);
			}
		} },
		async dispose() {
			disposed = true;
			readiness.resolve({ error: /* @__PURE__ */ new Error("MCP client disposed") });
			lifetime.abort(/* @__PURE__ */ new Error("MCP client disposed"));
			stopTimers();
			const record = current;
			current = void 0;
			if (record !== void 0) await close(record);
			try {
				await withDeadline(Promise.all([
					settling,
					syncChain,
					checkingCredentials
				]), config.closeTimeoutMs, "MCP cleanup did not settle");
			} catch (error) {
				closureFailure ??= {
					...status.closure(),
					cleanupError: diagnostic(error, "cleanup")
				};
			}
			clearTools();
			const result = closureFailure ?? status.closure();
			status.recordClosure(result);
			status.update({
				state: "closed",
				result
			});
			if (!result.closeConfirmed || result.cleanupError !== void 0) ctx.logger.error(`${label}: cleanup incomplete`);
		}
	};
}
//#endregion
//#region lib/types/oauth-options.js
/** Configuration for explicit MCP OAuth authorization. */
/** Validate explicit OAuth configuration and resolve its request and interaction budgets. */
const OAuthSchema = z.object({
	credentialKey: z.string().pattern(/^mcp-client\//).required(),
	clientId: z.string().pattern(/\S/),
	scope: z.string(),
	requestTimeoutMs: z.number().min(1).max(MAX_TIMER_DELAY_MS).default(1e4),
	authorizationTimeoutMs: z.number().min(1).max(MAX_TIMER_DELAY_MS).default(6e5)
});
//#endregion
//#region lib/types/config.js
/**
* Schemas of the two server configuration shapes. The entry composes them into its `Config`, and the host resolves a
* server configuration through its transport's schema, so a failure names the offending field instead of the whole union.
*
* @module
*/
/** Default timeout for individual MCP tool calls and resource requests (ms). */
const DEFAULT_TOOL_CALL_TIMEOUT_MS = 6e4;
/** Default budget for transport closure and local cleanup (ms). */
const DEFAULT_CLOSE_TIMEOUT_MS = 5e3;
/** Default cap on each tool summary in an on-demand server's prompt catalog. */
const DEFAULT_CATALOG_DESCRIPTION_MAX_LENGTH = 160;
/** Valid `serverName`, kept below the public tool-name budget. */
const SERVER_NAME_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;
/** Reconnect-policy section schema shared by both transports. */
const ReconnectSchema = z.object({
	enabled: z.boolean().default(RECONNECT_DEFAULTS.enabled),
	initialDelayMs: z.number().min(1).max(MAX_TIMER_DELAY_MS).default(RECONNECT_DEFAULTS.initialDelayMs),
	maxDelayMs: z.number().min(1).max(MAX_TIMER_DELAY_MS).default(RECONNECT_DEFAULTS.maxDelayMs),
	maxAttempts: z.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER).default(RECONNECT_DEFAULTS.maxAttempts)
});
/** Schema of {@link StdioConfig}. */
const StdioSchema = z.object({
	transport: z.const("stdio"),
	serverName: z.string().required().pattern(SERVER_NAME_PATTERN),
	command: z.string().required(),
	args: z.array(String).default([]),
	env: z.dict(String).default({}),
	cwd: z.string().default(""),
	toolCallTimeoutMs: z.number().default(DEFAULT_TOOL_CALL_TIMEOUT_MS),
	startupTimeoutMs: z.number().min(1).max(MAX_TIMER_DELAY_MS),
	closeTimeoutMs: z.number().min(1).max(MAX_TIMER_DELAY_MS).default(DEFAULT_CLOSE_TIMEOUT_MS),
	expandTemplates: z.boolean().default(false),
	failOnStartupError: z.boolean().default(false),
	maxInstructionBytes: z.number().step(1).min(1).default(DEFAULT_MAX_INSTRUCTION_BYTES),
	reconnect: ReconnectSchema,
	toolLoading: z.union(["eager", "on-demand"]).default("eager"),
	catalogDescriptionMaxLength: z.natural().min(4).default(DEFAULT_CATALOG_DESCRIPTION_MAX_LENGTH)
});
/** Schema of {@link StreamableHttpConfig}. */
const StreamableHttpSchema = z.object({
	transport: z.const("streamable-http"),
	oauth: z.union([z.const(void 0), OAuthSchema]),
	serverName: z.string().required().pattern(SERVER_NAME_PATTERN),
	url: z.string().required(),
	headers: z.dict(String).default({}),
	toolCallTimeoutMs: z.number().default(DEFAULT_TOOL_CALL_TIMEOUT_MS),
	startupTimeoutMs: z.number().min(1).max(MAX_TIMER_DELAY_MS),
	closeTimeoutMs: z.number().min(1).max(MAX_TIMER_DELAY_MS).default(DEFAULT_CLOSE_TIMEOUT_MS),
	expandTemplates: z.boolean().default(false),
	failOnStartupError: z.boolean().default(false),
	maxInstructionBytes: z.number().step(1).min(1).default(DEFAULT_MAX_INSTRUCTION_BYTES),
	reconnect: ReconnectSchema,
	toolLoading: z.union(["eager", "on-demand"]).default("eager"),
	catalogDescriptionMaxLength: z.natural().min(4).default(DEFAULT_CATALOG_DESCRIPTION_MAX_LENGTH)
});
/**
* Whether a server configures OAuth beside its own Authorization header, which an instance refuses.
* @param config - resolved server configuration.
* @returns true for an OAuth server whose headers include `Authorization` in any letter case.
*/
function hasOAuthWithAuthorizationHeader(config) {
	return config.transport === "streamable-http" && config.oauth !== void 0 && Object.keys(config.headers).some((name) => name.toLowerCase() === "authorization");
}
//#endregion
//#region lib/types/server-context.js
/**
* Publish connection-owned MCP resources and literal server instructions.
*
* @module @deepseek-ai/dsh-mcp-client
*/
/**
* Contribute server context to the services enabled by this composition.
* @param ctx - server plugin's registration scope and effect owner.
* @param server - configured server identity.
* @param connection - live resource operations and successful instruction snapshot.
*/
function registerServerContext(ctx, server, connection) {
	ctx.inject(["mcpResources"], (inner) => {
		inner.mcpResources.register(server, connection.resources);
	});
	ctx.inject(["systemPrompt"], (inner) => {
		const superseded = `The earlier instructions supplied by MCP server ${JSON.stringify(server)} no longer apply.`;
		inner.systemPrompt.section({
			name: `mcp:${server}`,
			order: inner.systemPrompt.getSectionOrder("MCP_SERVERS"),
			interpolate: false,
			text: () => connection.instructions(),
			replacement: superseded,
			retirement: superseded
		});
	});
}
//#endregion
//#region lib/types/status.js
/** Writable status cell retained across supervisors on the same Fiber. */
var McpStatusCell = class {
	warn;
	value = {
		state: "connecting",
		attempt: 0
	};
	closeResult = { closeConfirmed: true };
	/** Live registrations by definition; on-demand loading registers one definition once per loading Agent. */
	registrations = /* @__PURE__ */ new Map();
	registers(definition) {
		return this.registrations.has(definition);
	}
	register(ctx, definition) {
		const registrations = this.registrations;
		return ctx.effect(function* () {
			yield ctx.tools.register(definition);
			const registration = {};
			let live = registrations.get(definition);
			if (live === void 0) {
				live = /* @__PURE__ */ new Set();
				registrations.set(definition, live);
			}
			live.add(registration);
			const own = live;
			yield () => {
				own.delete(registration);
				if (own.size === 0) registrations.delete(definition);
			};
		}, "mcp-client: tool registration");
	}
	closure() {
		return this.closeResult;
	}
	/** Mark the next generation's closure as unconfirmed. */
	opened() {
		this.closeResult = { closeConfirmed: false };
	}
	/**
	* Record cleanup without publishing a connection-status transition.
	* @param result - independently observed transport and local cleanup outcome.
	*/
	recordClosure(result) {
		this.closeResult = result;
	}
	/** Remove existing observers without discarding the readable status or cleanup result. */
	detach() {
		this.listeners.clear();
	}
	listeners = /* @__PURE__ */ new Set();
	/**
	* @param warn - contained-listener diagnostic sink (the owning plugin's logger).
	*/
	constructor(warn) {
		this.warn = warn;
	}
	/**
	* Associate observer diagnostics with the Fiber's current supervisor.
	* @param warn - contained-listener diagnostic sink.
	*/
	setWarningSink(warn) {
		this.warn = warn;
	}
	/**
	* The current status.
	* @returns the latest published status.
	*/
	current() {
		return this.value;
	}
	/**
	* Observe status transitions; see {@link McpConnectionStatusHandle.onChange}.
	* @param callback - invoked with each published status.
	* @returns the disposer removing this observer.
	*/
	onChange(callback) {
		this.listeners.add(callback);
		return () => void this.listeners.delete(callback);
	}
	/**
	* Publish the next status and notify observers. A throwing observer is
	* contained so a broken consumer cannot wedge the supervisor's transition.
	* @param next - the status to publish.
	*/
	update(next) {
		this.value = next;
		for (const listener of [...this.listeners]) try {
			const returned = listener(next);
			if (typeof returned?.then === "function") Promise.resolve(returned).catch((error) => {
				this.warn("an onChange status observer failed", error);
			});
		} catch (error) {
			this.warn("an onChange status observer failed", error);
		}
	}
};
const cellsByFiber = /* @__PURE__ */ new WeakMap();
/**
* Create or reuse a Fiber's status cell without discarding prior cleanup results.
* @param fiber - the actual plugin Fiber owning the supervisor.
* @param warn - diagnostic sink for observer failures.
* @returns the stable writable cell for this Fiber.
*/
function registerStatusCell(fiber, warn) {
	let cell = cellsByFiber.get(fiber);
	if (cell === void 0) {
		cell = new McpStatusCell(warn);
		cellsByFiber.set(fiber, cell);
	} else cell.setWarningSink(warn);
	return cell;
}
/**
* Look up status through an actual Fiber or the handle returned by `ctx.plugin()`.
* @param fiber - plugin Fiber or its thenable handle.
* @returns the retained cell, or `undefined` before the MCP instance registers one.
*/
function connectionStatusIn(fiber) {
	return cellsByFiber.get(fiber.ctx.fiber);
}
//#endregion
//#region lib/types/oauth-credentials.js
/** Durable MCP OAuth records and refresh serialized by the credential provider. */
const ClientRecordSchema = z$1.object({
	version: z$1.literal(1),
	type: z$1.literal("mcp-oauth-client"),
	issuer: z$1.string(),
	information: OAuthClientInformationFullSchema.or(OAuthClientInformationSchema)
});
const GrantSchema = z$1.object({
	version: z$1.literal(1),
	type: z$1.literal("mcp-oauth-grant"),
	id: z$1.uuid(),
	serverUrl: z$1.url(),
	issuer: z$1.string(),
	clientKey: z$1.string(),
	clientId: z$1.string(),
	configuredClientId: z$1.string().optional(),
	configuredScope: z$1.string().optional(),
	resource: z$1.url().optional(),
	metadata: OAuthMetadataSchema.or(OpenIdProviderMetadataSchema).optional(),
	tokens: OAuthTokensSchema,
	expiresAt: z$1.number().optional()
});
/**
* Encode an OAuth payload for the credential provider's opaque record storage.
* @param payload - validated grant or client information.
* @returns a JSON-compatible credential record, omitting absent optional fields.
*/
function oauthRecord(payload) {
	return {
		kind: "grant",
		payload: JSON.parse(JSON.stringify(payload))
	};
}
/**
* Remove upstream error text while retaining actionable authorization reasons.
* @param error - caught SDK, transport, or local error.
* @returns a diagnostic safe to expose in status and tool results.
*/
function safeOAuthError(error) {
	return oauthFailure(error) ?? (error instanceof McpLocalError ? error : new McpLocalError("MCP OAuth request failed", "MCP_OAUTH_FAILED"));
}
/**
* Require HTTPS, or HTTP on a loopback host, for an OAuth request or browser page.
* @param value - URL the client is about to request or publish.
* @throws McpLocalError for any other scheme or host.
*/
function assertOAuthUrl(value) {
	const url = new URL(value);
	if (url.protocol !== "https:" && !(url.protocol === "http:" && [
		"localhost",
		"127.0.0.1",
		"[::1]"
	].includes(url.hostname))) throw new McpLocalError("MCP OAuth requires HTTPS except for loopback HTTP", "MCP_OAUTH_FAILED");
}
/**
* Create cancellable OAuth requests that reject redirects and inherit no resource headers.
* @param signal - authorization or connection lifetime.
* @param timeoutMs - per-request deadline in milliseconds.
* @returns the SDK fetch implementation.
*/
function oauthFetch(signal, timeoutMs) {
	return async (url, init) => {
		signal.throwIfAborted();
		assertOAuthUrl(url);
		return globalThis.fetch(url, {
			...init,
			redirect: "error",
			signal: AbortSignal.any([
				signal,
				AbortSignal.timeout(timeoutMs),
				...init?.signal ? [init.signal] : []
			])
		});
	};
}
/** Owns an entry's grant and compatible client registrations; never starts interactive authorization. */
var McpOAuthCredentials = class {
	ctx;
	config;
	/** Durable address of the entry's active grant. */
	key;
	constructor(ctx, config) {
		this.ctx = ctx;
		this.config = config;
		this.key = parseCredentialKey(OAuthSchema(config).credentialKey);
		this.store();
	}
	store() {
		const store = this.ctx.get("credentials");
		if (store === void 0) throw new McpLocalError("MCP OAuth requires a credentials provider", "MCP_CREDENTIALS_UNAVAILABLE");
		return store;
	}
	/**
	* Address a registration for the configured client ID and scope.
	* @param serverUrl - resolved MCP endpoint.
	* @param issuer - authorization issuer.
	* @param redirectUri - callback URI.
	* @returns the entry-owned registration key.
	*/
	clientKey(serverUrl, issuer, redirectUri) {
		const digest = createHash("sha256").update(JSON.stringify([
			serverUrl,
			issuer,
			redirectUri,
			this.config.clientId,
			this.config.scope
		])).digest("hex");
		return credentialKey(credentialKeyScope(this.key), credentialKeyId(this.key) + "-client-" + digest);
	}
	/**
	* Read registration, including its token endpoint authentication method.
	* @param key - registration key.
	* @param issuer - required issuer.
	* @returns registered information, or undefined when absent.
	*/
	async client(key, issuer) {
		const record = await this.store().readRecord(key);
		if (record === void 0) return void 0;
		const parsed = record.kind === "grant" ? ClientRecordSchema.safeParse(record.payload) : void 0;
		if (!parsed?.success || parsed.data.issuer !== issuer) throw new McpAuthorizationRequired("binding");
		return {
			...parsed.data.information,
			issuer
		};
	}
	/**
	* Persist registration after checking cancellation under the write lock.
	* @param key - registration key.
	* @param issuer - authorization issuer.
	* @param information - SDK client information.
	* @param signal - attempt lifetime.
	*/
	async saveClient(key, issuer, information, signal) {
		await this.store().modifyRecord(key, (current) => {
			signal.throwIfAborted();
			if (current !== void 0 && (current.kind !== "grant" || !ClientRecordSchema.safeParse(current.payload).success)) throw new McpLocalError("MCP OAuth client record is incompatible", "MCP_OAUTH_FAILED");
			return Promise.resolve(oauthRecord({
				version: 1,
				type: "mcp-oauth-client",
				issuer,
				information
			}));
		});
	}
	/**
	* Delete a rejected dynamic registration; preserve a configured client identity.
	* @param key - rejected registration key.
	*/
	async invalidateClient(key) {
		if (this.config.clientId === void 0) await this.store().deleteRecord(key);
	}
	parse(record, serverUrl) {
		if (record === void 0) throw new McpAuthorizationRequired("missing");
		const parsed = record.kind === "grant" ? GrantSchema.safeParse(record.payload) : void 0;
		if (!parsed?.success) throw new McpAuthorizationRequired("binding");
		const grant = parsed.data;
		if (grant.serverUrl !== serverUrl || grant.configuredClientId !== this.config.clientId || grant.configuredScope !== this.config.scope) throw new McpAuthorizationRequired("binding");
		try {
			parseCredentialKey(grant.clientKey);
		} catch {
			throw new McpAuthorizationRequired("binding");
		}
		return grant;
	}
	/**
	* Reject missing grants or incompatible endpoint and OAuth options.
	* @param serverUrl - resolved MCP endpoint.
	* @param signal - caller lifetime.
	* @returns the compatible grant.
	*/
	async read(serverUrl, signal) {
		const record = await this.store().readRecord(this.key);
		signal.throwIfAborted();
		return this.parse(record, serverUrl);
	}
	async refresh(bound, token, signal) {
		const record = await this.store().modifyRecord(this.key, async (record) => {
			signal.throwIfAborted();
			const current = this.parse(record, bound.serverUrl);
			if (current.id !== bound.id) throw new McpAuthorizationRequired("binding");
			if (current.tokens.access_token !== token) return void 0;
			if (current.tokens.refresh_token === void 0) throw new McpAuthorizationRequired("expired");
			const client = await this.client(parseCredentialKey(current.clientKey), current.issuer);
			if (client?.client_id !== current.clientId) throw new McpAuthorizationRequired("binding");
			const tokens = await refreshAuthorization(current.issuer, {
				...current.metadata === void 0 ? {} : { metadata: current.metadata },
				clientInformation: client,
				refreshToken: current.tokens.refresh_token,
				...current.resource === void 0 ? {} : { resource: current.resource },
				fetchFn: oauthFetch(signal, this.config.requestTimeoutMs)
			});
			const { expiresAt: _expiresAt, ...retained } = current;
			return oauthRecord({
				...retained,
				tokens: {
					...tokens,
					scope: tokens.scope ?? current.tokens.scope
				},
				...tokens.expires_in === void 0 ? {} : { expiresAt: Date.now() + tokens.expires_in * 1e3 }
			});
		});
		signal.throwIfAborted();
		return this.parse(record, bound.serverUrl);
	}
	/**
	* Bind requests and serialized refresh to one grant identity.
	* @param bound - initial grant.
	* @param signal - connection lifetime.
	* @param send - template-bound resource fetch.
	* @returns passive SDK authentication and fetch callbacks.
	*/
	transport(bound, signal, send) {
		const requests = /* @__PURE__ */ new WeakMap();
		const current = async () => {
			const grant = await this.read(bound.serverUrl, signal);
			if (grant.id !== bound.id) throw new McpAuthorizationRequired("binding");
			return grant;
		};
		return {
			authProvider: {
				token: async () => {
					try {
						let grant = await current();
						if (grant.expiresAt !== void 0 && grant.expiresAt <= Date.now()) grant = await this.refresh(bound, grant.tokens.access_token, signal);
						return grant.tokens.access_token;
					} catch (error) {
						throw safeOAuthError(error);
					}
				},
				onUnauthorized: async ({ response }) => {
					try {
						const request = requests.get(response);
						if (request === void 0) throw new McpLocalError("MCP OAuth response has no credential binding", "MCP_OAUTH_FAILED");
						await this.refresh(bound, request.token, request.signal);
					} catch (error) {
						throw safeOAuthError(error);
					}
				}
			},
			fetch: async (url, init) => {
				try {
					assertOAuthUrl(url);
					await current();
					const requestSignal = AbortSignal.any([signal, ...init?.signal ? [init.signal] : []]);
					const authorization = new Headers(init?.headers).get("authorization");
					if (!authorization?.startsWith("Bearer ")) throw new McpLocalError("MCP OAuth request has no bearer token", "MCP_OAUTH_FAILED");
					const response = await send(url, {
						...init,
						signal: requestSignal,
						redirect: "error"
					});
					requests.set(response, {
						token: authorization.slice(7),
						signal: requestSignal
					});
					return response;
				} catch (error) {
					throw safeOAuthError(error);
				}
			}
		};
	}
};
//#endregion
//#region lib/types/oauth.js
/** Explicit browser authorization whose callback, flow, and in-flight work share one owner. */
const CLEANUP_FAILED = "MCP OAuth cleanup failed";
const CLEANUP_UNSETTLED = "MCP OAuth cleanup did not settle";
const CALLBACK_PAGE = (lines) => "<!doctype html><html><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width\"><title>DSH</title><style>body{font:15px/1.6 system-ui,sans-serif;max-width:32em;margin:20vh auto;padding:0 1em}</style></head><body>" + lines.map((line) => "<p>" + line + "</p>").join("") + "</body></html>";
const CALLBACK_PAGES = {
	received: CALLBACK_PAGE(["已收到授权。可以关闭此页，回到 DSH 查看连接结果。", "Authorization received. You can close this page and check the connection in DSH."]),
	incomplete: CALLBACK_PAGE(["授权未完成。请回到 DSH 重试。", "Authorization was not completed. Return to DSH to try again."])
};
/** Reuses registration, retains the active grant until commit, and drains cancelled attempts before retry. */
var McpOAuthAuthorization = class {
	ctx;
	config;
	changed;
	credentials;
	/** Resolves templates and redacts every resolved or received secret from failure logs for the owner lifetime. */
	binding;
	attempt;
	closed = false;
	constructor(ctx, config, changed) {
		this.ctx = ctx;
		this.config = config;
		this.changed = changed;
		this.credentials = new McpOAuthCredentials(ctx, config.oauth);
		this.binding = new McpTemplateBinding(ctx, config);
	}
	/**
	* Read authorization progress without starting a flow.
	* @returns a detached view, or undefined before the first attempt.
	*/
	current() {
		return this.attempt === void 0 ? void 0 : { ...this.attempt.view };
	}
	/**
	* Start explicit authorization or return the active attempt, requiring Authorization and WebServer.
	* Waiting for previous cleanup is bounded by closeTimeoutMs.
	* @returns the attempt view; retired owners reject, and previous cleanup rejects with `MCP OAuth cleanup failed`
	* when it fails or `MCP OAuth cleanup did not settle` when closeTimeoutMs elapses first.
	*/
	async start() {
		if (this.closed) throw new McpLocalError("MCP OAuth authorization owner is closed", "MCP_OAUTH_FAILED");
		const previous = this.attempt;
		if (previous !== void 0) {
			if ([
				"starting",
				"waiting-browser",
				"exchanging",
				"committing"
			].includes(previous.view.phase)) return { ...previous.view };
			await withDeadline(previous.done, this.config.closeTimeoutMs, CLEANUP_UNSETTLED).catch((error) => {
				throw safeOAuthError(error);
			});
			if (this.closed) throw new McpLocalError("MCP OAuth authorization owner is closed", "MCP_OAUTH_FAILED");
			if (this.attempt !== void 0 && this.attempt !== previous) return { ...this.attempt.view };
		}
		const authorization = this.ctx.get("authorization");
		const webServer = this.ctx.get("webServer");
		if (authorization === void 0 || webServer === void 0) throw new McpLocalError("Starting MCP OAuth requires authorization and WebServer services", "MCP_OAUTH_FAILED");
		const attempt = {
			view: {
				id: brandString(randomUUID()),
				phase: "starting"
			},
			controller: new AbortController(),
			running: Promise.resolve(),
			done: Promise.resolve()
		};
		const unregister = authorization.registerFlow({
			key: this.credentials.key,
			label: this.config.serverName,
			methods: [{
				id: "oauth",
				label: "OAuth"
			}],
			run: (session) => attempt.running = this.run(attempt, session, webServer)
		});
		this.attempt = attempt;
		attempt.done = authorization.begin({
			key: this.credentials.key,
			signal: attempt.controller.signal,
			interaction: {
				notify: () => void 0,
				prompt: () => Promise.reject(new McpLocalError("MCP OAuth does not request text input", "MCP_OAUTH_FAILED"))
			}
		}).then((outcome) => {
			this.update(attempt, { phase: outcome.status });
		}, (error) => {
			this.update(attempt, {
				phase: "failed",
				lastError: this.safeFailure(error).message
			});
		}).then(async () => {
			await attempt.running.catch(() => void 0);
			try {
				await attempt.removeCallback?.();
			} finally {
				unregister();
			}
		}).catch(() => {
			throw new McpLocalError(CLEANUP_FAILED, "MCP_OAUTH_FAILED");
		});
		attempt.done.catch(() => {
			this.update(attempt, {
				phase: "failed",
				lastError: CLEANUP_FAILED
			});
		});
		this.changed();
		return { ...attempt.view };
	}
	/** Reject new starts immediately, including retries waiting for previous cleanup, and withdraw active work. */
	retire() {
		this.closed = true;
		this.attempt?.controller.abort();
	}
	/**
	* Cancel a matching attempt and await cleanup; a commit already admitted by Authorization completes.
	* Cleanup rejects with `MCP OAuth cleanup failed` when it fails or `MCP OAuth cleanup did not settle` when closeTimeoutMs elapses first.
	* @param id - selected attempt; stale ids have no effect on later attempts.
	*/
	async cancel(id) {
		const attempt = this.attempt;
		if (attempt?.view.id !== id) return;
		attempt.controller.abort();
		await withDeadline(attempt.done, this.config.closeTimeoutMs, CLEANUP_UNSETTLED).catch((error) => {
			throw safeOAuthError(error);
		});
	}
	/**
	* Retire the owner and await its callback, flow, and request cleanup within closeTimeoutMs.
	* @returns confirmed closure, since the owner holds no transport, with `cleanupError` set to
	* `MCP OAuth cleanup failed` when cleanup settles with a failure or to `MCP OAuth cleanup did not settle`
	* when closeTimeoutMs elapses first.
	*/
	async dispose() {
		this.retire();
		const attempt = this.attempt;
		if (attempt === void 0) return { closeConfirmed: true };
		return withDeadline(attempt.done.then(() => ({ closeConfirmed: true }), () => ({
			closeConfirmed: true,
			cleanupError: CLEANUP_FAILED
		})), this.config.closeTimeoutMs, CLEANUP_UNSETTLED).catch(() => ({
			closeConfirmed: true,
			cleanupError: CLEANUP_UNSETTLED
		}));
	}
	update(attempt, view) {
		attempt.view = {
			id: attempt.view.id,
			...view
		};
		if (!this.closed) this.changed();
	}
	/**
	* Replace a failure with its safe attempt text, logging the redacted cause whenever that text omits it.
	* @param error - attempt failure from the flow or the Authorization service.
	* @returns the fixed or local message the attempt view may expose.
	*/
	safeFailure(error) {
		const safe = safeOAuthError(error);
		if (safe !== error) this.ctx.logger.warn(this.binding.diagnostic(error, "explicit authorization"));
		return safe;
	}
	async run(attempt, session, webServer) {
		const deadline = new AbortController();
		const signal = AbortSignal.any([session.signal, deadline.signal]);
		const timeout = setTimeout(() => {
			deadline.abort();
		}, this.config.oauth.authorizationTimeoutMs);
		const code = Promise.withResolvers();
		code.promise.catch(() => void 0);
		const abort = () => {
			code.reject(new McpLocalError("MCP OAuth authorization ended before callback", "MCP_OAUTH_FAILED"));
		};
		signal.addEventListener("abort", abort, { once: true });
		if (signal.aborted) abort();
		let clientKey;
		let discovery;
		let information;
		let resource;
		let verifier;
		let consumed = false;
		const state = randomBytes(32).toString("base64url");
		const path = "/mcp/oauth/callback/" + createHash("sha256").update(this.credentials.key).digest("hex");
		try {
			const redirectUri = webServer.getOrigin() + path;
			const redirect = new URL(redirectUri);
			attempt.removeCallback = this.ctx.effect(() => {
				const remove = this.ctx.on("webserver/request", async (req, res, next) => {
					let received;
					try {
						received = new URL(req.url ?? "/", `${redirect.protocol}//${req.headers.host ?? ""}`);
					} catch {
						await next();
						return;
					}
					if (received.origin !== redirect.origin || received.pathname !== redirect.pathname) {
						await next();
						return;
					}
					const reply = (status, page = "incomplete") => {
						res.writeHead(status, {
							"cache-control": "no-store",
							"content-type": "text/html; charset=utf-8",
							"content-security-policy": "default-src 'none'; style-src 'unsafe-inline'"
						}).end(CALLBACK_PAGES[page]);
					};
					const parameters = received.searchParams;
					const receivedState = parameters.get("state") ?? "";
					const validState = Buffer.byteLength(receivedState) === Buffer.byteLength(state) && timingSafeEqual(Buffer.from(receivedState), Buffer.from(state));
					if (req.method !== "GET" || !validState || parameters.getAll("state").length !== 1 || parameters.getAll("iss").length > 1 || parameters.getAll("code").length > 1 || parameters.getAll("error").length > 1 || parameters.has("code") === parameters.has("error") || parameters.get("code") === "" || parameters.get("error") === "") {
						reply(400);
						return;
					}
					if (signal.aborted || consumed || attempt.view.phase !== "waiting-browser") {
						reply(410);
						return;
					}
					try {
						validateAuthorizationResponseIssuer({
							iss: parameters.get("iss") ?? void 0,
							expectedIssuer: discovery?.authorizationServerMetadata?.issuer,
							issParameterSupported: discovery?.authorizationServerMetadata?.authorization_response_iss_parameter_supported === true
						});
					} catch {
						reply(400);
						return;
					}
					consumed = true;
					const authorizationCode = parameters.get("code");
					if (authorizationCode === null) {
						if (parameters.get("error") === "access_denied") attempt.controller.abort();
						else if (parameters.get("error") === OAuthErrorCode.InvalidClient) code.reject(new OAuthError(OAuthErrorCode.InvalidClient, "MCP OAuth client registration was rejected"));
						else code.reject(new McpLocalError("MCP OAuth authorization was rejected", "MCP_OAUTH_FAILED"));
						reply(200);
						return;
					}
					code.resolve({
						code: authorizationCode,
						iss: parameters.get("iss") ?? void 0
					});
					reply(200, "received");
				});
				return async () => {
					attempt.controller.abort();
					try {
						await withDeadline(attempt.running.catch(() => void 0), this.config.closeTimeoutMs, "MCP OAuth callback cleanup did not settle");
					} finally {
						remove();
					}
				};
			}, "mcp-oauth.callback");
			const resolved = await this.binding.resolve(signal);
			const serverUrl = new URL(resolved.url).href;
			const fetch = oauthFetch(signal, this.config.oauth.requestTimeoutMs);
			const challengeResponse = await fetch(serverUrl, { headers: {
				...resolved.headers,
				Accept: "application/json, text/event-stream"
			} });
			const challenge = extractWWWAuthenticateParams(challengeResponse);
			await challengeResponse.body?.cancel();
			const issuerKey = (issuer) => this.credentials.clientKey(serverUrl, issuer, redirectUri);
			const provider = {
				redirectUrl: redirectUri,
				clientMetadata: {
					client_name: "DeepSeek Harness",
					redirect_uris: [redirectUri],
					grant_types: ["authorization_code", "refresh_token"],
					response_types: ["code"],
					token_endpoint_auth_method: "none",
					...this.config.oauth.scope === void 0 ? {} : { scope: this.config.oauth.scope }
				},
				state: () => state,
				clientInformation: async (context) => {
					if (context === void 0) throw new McpLocalError("MCP OAuth issuer is unavailable", "MCP_OAUTH_FAILED");
					clientKey = issuerKey(context.issuer);
					information = await this.credentials.client(clientKey, context.issuer);
					this.binding.remember(information?.client_secret);
					if (information === void 0 && this.config.oauth.clientId !== void 0) {
						information = {
							client_id: this.config.oauth.clientId,
							issuer: context.issuer
						};
						await this.credentials.saveClient(clientKey, context.issuer, information, signal);
					}
					return information;
				},
				saveClientInformation: async (value, context) => {
					if (context === void 0) throw new McpLocalError("MCP OAuth issuer is unavailable", "MCP_OAUTH_FAILED");
					this.binding.remember(value.client_secret);
					await this.credentials.saveClient(issuerKey(context.issuer), context.issuer, value, signal);
					information = value;
				},
				tokens: () => void 0,
				saveTokens: () => {
					throw new McpLocalError("MCP OAuth requires an authorization callback before committing", "MCP_OAUTH_FAILED");
				},
				saveDiscoveryState: (value) => {
					discovery = value;
				},
				discoveryState: () => discovery,
				saveResourceUrl: (value) => {
					resource = value;
				},
				saveCodeVerifier: (value) => {
					verifier = this.binding.remember(value);
				},
				codeVerifier: () => {
					if (verifier === void 0) throw new McpLocalError("MCP OAuth verifier is unavailable", "MCP_OAUTH_FAILED");
					return verifier;
				},
				redirectToAuthorization: (url) => {
					signal.throwIfAborted();
					assertOAuthUrl(url);
					this.update(attempt, {
						phase: "waiting-browser",
						authorizationUrl: url.href
					});
				}
			};
			const scope = this.config.oauth.scope ?? challenge.scope;
			await auth(provider, {
				serverUrl,
				fetchFn: fetch,
				...challenge.resourceMetadataUrl === void 0 ? {} : { resourceMetadataUrl: challenge.resourceMetadataUrl },
				...scope === void 0 ? {} : { scope }
			});
			const callback = await code.promise;
			this.binding.remember(callback.code);
			signal.throwIfAborted();
			this.update(attempt, { phase: "exchanging" });
			if (discovery === void 0 || information === void 0 || verifier === void 0) throw new McpLocalError("MCP OAuth authorization context is incomplete", "MCP_OAUTH_FAILED");
			const issuer = discovery.authorizationServerMetadata?.issuer ?? discovery.authorizationServerUrl;
			const tokens = await exchangeAuthorization(issuer, {
				...discovery.authorizationServerMetadata === void 0 ? {} : { metadata: discovery.authorizationServerMetadata },
				clientInformation: information,
				authorizationCode: callback.code,
				...callback.iss === void 0 ? {} : { iss: callback.iss },
				codeVerifier: verifier,
				redirectUri,
				...resource === void 0 ? {} : { resource },
				fetchFn: fetch
			});
			this.binding.remember(tokens.access_token);
			this.binding.remember(tokens.refresh_token);
			signal.throwIfAborted();
			const grant = {
				version: 1,
				type: "mcp-oauth-grant",
				id: randomUUID(),
				serverUrl,
				issuer,
				clientKey: issuerKey(issuer),
				clientId: information.client_id,
				configuredClientId: this.config.oauth.clientId,
				configuredScope: this.config.oauth.scope,
				resource,
				metadata: discovery.authorizationServerMetadata,
				tokens,
				...tokens.expires_in === void 0 ? {} : { expiresAt: Date.now() + tokens.expires_in * 1e3 }
			};
			clearTimeout(timeout);
			this.update(attempt, { phase: "committing" });
			await session.commit(oauthRecord(grant));
		} catch (error) {
			if (deadline.signal.aborted) throw new McpLocalError("MCP OAuth authorization timed out", "MCP_TIMEOUT");
			if (signal.aborted) throw safeOAuthError(error);
			const failure = this.safeFailure(error);
			if (error instanceof OAuthError && error.toResponseObject().error === "invalid_client" && clientKey !== void 0) await this.credentials.invalidateClient(clientKey);
			throw failure;
		} finally {
			clearTimeout(timeout);
			signal.removeEventListener("abort", abort);
		}
	}
};
//#endregion
//#region lib/types/probe.js
/**
* One-shot MCP server probe: connect, read the server identity, list tools,
* close. Nothing registers on `ctx.tools` and no `serverName` is reserved.
* OAuth refreshes persist updated credentials. The probe answers a configuration surface's
* "test this server" without touching the live instance set. Expected
* failures return a stage-classified value rather than throwing, so a wire
* caller renders the outcome without exception mapping.
*
* @module
*/
/** Default whole-probe budget (ms): interactive surfaces need a bounded answer. */
const DEFAULT_PROBE_TIMEOUT_MS = 1e4;
/** Listing page cap: a cursor loop or firehose server ends as truncation, not a hang. */
const PROBE_MAX_PAGES = 16;
/** Tool-name cap on the returned list. */
const PROBE_MAX_TOOL_NAMES = 512;
function resolveProbeOptions(options) {
	const timeoutMs = options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
	const maxPages = options.maxPages ?? PROBE_MAX_PAGES;
	const maxToolNames = options.maxToolNames ?? PROBE_MAX_TOOL_NAMES;
	if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new TypeError("probeServer: timeoutMs must be a positive finite number");
	if (!Number.isSafeInteger(maxPages) || maxPages < 1) throw new TypeError("probeServer: maxPages must be a positive safe integer");
	if (!Number.isSafeInteger(maxToolNames) || maxToolNames < 1) throw new TypeError("probeServer: maxToolNames must be a positive safe integer");
	return {
		timeoutMs,
		maxPages,
		maxToolNames,
		signal: options.signal
	};
}
/**
* Probe a server without registering tools or reserving its namespace.
* @param ctx - context providing template sources when expansion is enabled.
* @param config - transport configuration; its startup budget does not bound the probe.
* @param options - whole-probe budget, listing caps, and cancellation signal.
* @returns the connect/list outcome and independent cleanup result after bounded closure.
* @throws for invalid options, malformed templates, or a missing required credentials provider.
*/
async function probeServer(ctx, config, options = {}) {
	const spec = resolveProbeOptions(options);
	const startedAt = Date.now();
	const remaining = () => spec.timeoutMs - (Date.now() - startedAt);
	const binding = new McpTemplateBinding(ctx, config);
	const client = new Client({
		name: "dsh-mcp-probe",
		version: "0.0.1"
	}, {
		capabilities: {},
		versionNegotiation: { mode: "auto" }
	});
	const generation = new McpGeneration(client, config.closeTimeoutMs, (error) => binding.diagnostic(error, "cleanup"));
	const abort = () => {
		generation.close();
	};
	spec.signal?.addEventListener("abort", abort, { once: true });
	if (spec.signal?.aborted) abort();
	let stage = "connect";
	let result;
	let authorizationFailure;
	if (config.transport === "streamable-http" && config.oauth !== void 0) client.onerror = (error) => {
		const failure = oauthFailure(error);
		if (failure !== void 0) {
			authorizationFailure = failure;
			abort();
		}
	};
	try {
		const resolved = await generation.run((signal) => binding.resolve(signal), remaining());
		const oauthConfig = resolved.transport === "streamable-http" ? resolved.oauth : void 0;
		const oauth = resolved.transport === "streamable-http" && oauthConfig !== void 0 ? await generation.run(async (signal) => {
			const credentials = new McpOAuthCredentials(ctx, oauthConfig);
			const grant = await credentials.read(new URL(resolved.url).href, signal);
			binding.remember(grant.tokens.access_token);
			return credentials.transport(grant, signal, (url, init) => generation.run(() => globalThis.fetch(url, init)));
		}, remaining()) : void 0;
		await generation.connect(resolved, remaining(), oauth?.fetch, oauth === void 0 ? void 0 : {
			...oauth.authProvider,
			token: async () => binding.remember(await oauth.authProvider.token())
		});
		const identity = client.getServerVersion();
		const serverInfo = identity === void 0 ? void 0 : {
			name: identity.name,
			version: identity.version
		};
		stage = "list";
		const toolNames = [];
		let truncated = false;
		let cursor;
		if (client.getServerCapabilities()?.tools !== void 0) for (let page = 0; page < spec.maxPages; page++) {
			const response = await generation.run((signal) => client.request({
				method: "tools/list",
				...cursor === void 0 ? {} : { params: { cursor } }
			}, { signal }), remaining());
			for (const tool of response.tools) {
				if (toolNames.length >= spec.maxToolNames) {
					truncated = true;
					break;
				}
				toolNames.push(tool.name);
			}
			cursor = response.nextCursor;
			if (cursor === void 0 || truncated) break;
			if (page === spec.maxPages - 1) truncated = true;
		}
		if (authorizationFailure !== void 0) throw authorizationFailure;
		result = {
			ok: true,
			...serverInfo === void 0 ? {} : { serverInfo },
			toolNames,
			truncated,
			durationMs: Date.now() - startedAt
		};
	} catch (error) {
		result = {
			ok: false,
			stage,
			message: spec.signal?.aborted ? "probe aborted" : binding.diagnostic(authorizationFailure ?? error, stage),
			durationMs: Date.now() - startedAt
		};
	} finally {
		spec.signal?.removeEventListener("abort", abort);
	}
	return {
		...result,
		...await generation.close()
	};
}
//#endregion
//#region lib/types/host.js
/**
* The MCP client host, `ctx.mcpClientHost`: the operations a plugin that manages MCP servers needs from this package.
* The managing plugin creates it, so the host and the server instances it mounts run below that plugin's Fiber and end
* with it.
*
* @module
*/
/** Validates, mounts, probes, and authorizes MCP servers for the plugin that manages them. */
var McpClientHost = class extends Service {
	/**
	* The host's own context. A service method's `this.ctx` is the caller's context, so instances, probes, and
	* authorization owners use this one: they run below the host and end with it.
	*/
	ownerContext;
	/**
	* Provide `ctx.mcpClientHost` for the lifetime of the managing plugin.
	* @param ctx - the managing plugin's context; mounted instances, probes, and authorization owners use its services.
	*/
	constructor(ctx) {
		super(ctx, "mcpClientHost");
		this.ownerContext = ctx;
	}
	/**
	* Resolve a server configuration and refuse what an instance would refuse when it starts.
	* @param input - server configuration before defaults.
	* @param path - configuration path naming the server; every failure message starts with it.
	* @returns the resolved configuration.
	* @throws when the server name, a field, a template token, the reconnect policy, or OAuth beside an Authorization
	*   header is invalid.
	*/
	validate(input, path) {
		const where = path.join(".");
		if (!SERVER_NAME_PATTERN.test(input.serverName)) throw new Error(`${where}: server name must match ${String(SERVER_NAME_PATTERN)}`);
		const options = { path: [...path] };
		const config = input.transport === "stdio" ? StdioSchema(input, options) : StreamableHttpSchema(input, options);
		if (hasOAuthWithAuthorizationHeader(config)) throw new Error(`${where}: OAuth and an Authorization header cannot be configured together`);
		if (config.expandTemplates) for (const [value, field] of templatedFields(config)) assertTemplateSyntax(value, `${where}.${field}`);
		resolveReconnectPolicy(config.reconnect, `${where}.reconnect`);
		return config;
	}
	/**
	* Mount one server instance below the host. The instance registers its tools and holds its `serverName` until disposed.
	* @param config - resolved server configuration, usually from {@link McpClientHost.validate}.
	* @returns the instance's activation and disposal.
	*/
	mount(config) {
		const fiber = this.ownerContext.plugin(types_exports, config);
		return {
			ready: fiber.await().then(() => {
				const status = connectionStatusIn(fiber);
				/* v8 ignore next -- an instance registers its status cell before its activation completes */
				if (status === void 0) throw new Error(`mcp-client(${config.serverName}): activated without connection status`);
				return status;
			}),
			dispose: async () => {
				await fiber.dispose();
				return connectionStatusIn(fiber)?.closure();
			}
		};
	}
	/**
	* Probe a server without mounting it: resolve its templates, connect, list its tools, and close.
	* @param config - resolved server configuration; its startup budget does not bound the probe.
	* @param options - whole-probe budget, listing caps, and cancellation signal.
	* @returns the connect and list outcome with the cleanup result.
	* @throws for invalid options, malformed templates, or a missing required credentials provider.
	*/
	probe(config, options) {
		return probeServer(this.ownerContext, config, options);
	}
	/**
	* Create the explicit OAuth authorization owner of one server.
	* @param config - resolved Streamable HTTP configuration with OAuth.
	* @param changed - called after each change of the owner's attempt view.
	* @returns the owner; its caller retires and disposes it.
	*/
	authorization(config, changed) {
		return new McpOAuthAuthorization(this.ownerContext, config, changed);
	}
};
//#endregion
//#region lib/types/index.js
/**
* MCP client bridge plugin: connects to an external MCP server and registers
* its tools on `ctx.tools` under server-qualified public names
* (`mcp__<serverName>__<rawName>`). Each plugin instance connects to one MCP
* server; load multiple instances in `cordis.yml` for multiple servers. A
* plugin that manages servers, such as the MCP manager, creates its own
* `McpClientHost` to validate, mount, probe, and authorize them.
*
* Namespace plugin (named exports, no default export). Lifecycle is
* effect-scoped: disposal disconnects from the server, unregisters all tools,
* and releases the `serverName` namespace reservation. HMR hot-swaps by
* disposing the old instance and creating a new one; identical `serverName`
* reproduces identical public tool names.
*
* @module @deepseek-ai/dsh-mcp-client
*/
var types_exports = /* @__PURE__ */ __exportAll({
	Config: () => Config,
	McpClientHost: () => McpClientHost,
	McpLocalError: () => McpLocalError,
	McpToolError: () => McpToolError,
	apply: () => apply,
	createMcpToolDefinition: () => createMcpToolDefinition,
	inject: () => inject,
	name: () => name
});
/** Cordis plugin name used by loader diagnostics. */
const name = "mcp-client";
/** Services required by this plugin. */
const inject = ["tools"];
/**
* Live `serverName` reservations per registration scope. Agent-scoped MCP
* servers may reuse a namespace in another Agent, while global instances and
* duplicates inside one Agent remain mutually exclusive.
*/
const activeServerNames = /* @__PURE__ */ new WeakMap();
/** Validate one server's configuration and resolve its defaults. */
const Config = z.union([StdioSchema, StreamableHttpSchema]);
/**
* Connect one MCP server and publish its initial tool generation before activation.
* This entry remains explicitly `async`: Cordis treats a prototype-bearing
* ordinary function as a constructor, whose returned Promise is not startup work.
* @param ctx - plugin context carrying the tool registry.
* @param config - resolved transport and server namespace configuration.
* @returns startup readiness after connection and initial tool discovery settle.
*/
async function apply(ctx, config) {
	if (hasOAuthWithAuthorizationHeader(config)) throw new Error("MCP OAuth and an Authorization header cannot be configured together");
	const oauth = config.transport === "streamable-http" && config.oauth !== void 0 ? new McpOAuthCredentials(ctx, config.oauth) : void 0;
	const reconnect = resolveReconnectPolicy(config.reconnect, `mcp-client(${config.serverName}): reconnect`);
	let status;
	ctx.effect(() => {
		const owner = scopeOf(ctx) ?? ctx[Context.root];
		let names = activeServerNames.get(owner);
		if (!names) {
			names = /* @__PURE__ */ new Set();
			activeServerNames.set(owner, names);
		}
		if (names.has(config.serverName)) throw new Error(`mcp-client: serverName "${config.serverName}" is already in use by another mcp-client instance — pick a unique serverName in cordis.yml`);
		names.add(config.serverName);
		status = registerStatusCell(ctx.fiber, (message, error) => {
			ctx.logger.warn(`mcp-client(${config.serverName}): ${message}`);
			if (!config.expandTemplates && !(config.transport === "streamable-http" && config.oauth !== void 0)) ctx.logger.warn(error);
		});
		return () => {
			if (ctx.fiber.uid === null) status.detach();
			names.delete(config.serverName);
		};
	}, "mcp-client.serverName");
	if (!status.closure().closeConfirmed || status.closure().cleanupError !== void 0) throw new Error(`mcp-client(${config.serverName}): previous connection cleanup is incomplete; restart the Host`);
	const connection = startConnection(ctx, config, reconnect, status, oauth);
	let stopping;
	const dispose = () => stopping ??= connection.dispose();
	ctx.on("internal/plugin", (fiber) => {
		if (fiber !== ctx.fiber || fiber.uid !== null) return;
		return dispose();
	}, { global: true });
	ctx.effect(() => dispose, "mcp-client.connection");
	registerServerContext(ctx, config.serverName, connection);
	const outcome = await connection.ready;
	if (outcome.error !== void 0 && config.failOnStartupError) throw new Error(`mcp-client(${config.serverName}): initial connection or tool synchronization failed`, { cause: outcome.error });
}
//#endregion
export { Config, McpClientHost, McpLocalError, McpToolError, apply, createMcpToolDefinition, inject, name };
