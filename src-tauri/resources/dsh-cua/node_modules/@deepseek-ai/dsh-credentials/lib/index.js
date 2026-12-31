import { Service } from "@deepseek-ai/cordis";
import { brandString } from "@deepseek-ai/dsh-brand";
import { launchEnvironmentOf } from "@deepseek-ai/dsh-launch-environment";
//#region lib/types/api-key.js
/**
* The one definition of a well-formed API key, shared by every consumer that
* puts a resolved key in an HTTP header. A consumer words its own diagnostic
* for a key that is not.
* @module @deepseek-ai/dsh-credentials/api-key
*/
/**
* Characters an HTTP header value carries verbatim and every known provider
* key uses: printable ASCII, space excluded. A key outside this set cannot
* reach any provider — `fetch` refuses to build the header — so this is a
* transport invariant rather than one provider's policy. Latin-1 is excluded
* deliberately: a header could carry it, but no provider issues it, and
* admitting it trades a local explained refusal for an opaque 401.
*/
const LEGAL_API_KEY = /^[\x21-\x7E]+$/;
/**
* Judge one *supplied* API key, trimming surrounding whitespace first.
*
* Trimming is silent because a padded key has one unambiguous reading; every
* other defect is reported. Absence is a configuration state this function
* never sees — a profile naming no credential authenticates through the
* provider's own ambient discovery or OAuth — so callers decide whether a
* value was supplied before asking.
* @param raw - the key exactly as configured, stored, or typed.
* @returns the trimmed key, or why it cannot be used.
*/
function normalizeApiKey(raw) {
	const value = raw.trim();
	if (value.length === 0) return {
		ok: false,
		reason: "empty"
	};
	if (!LEGAL_API_KEY.test(value)) return {
		ok: false,
		reason: "illegalCharacters"
	};
	return {
		ok: true,
		value
	};
}
//#endregion
//#region lib/types/index.js
/**
* Service Definition for the credential-reference capability seam (`ctx.credentials`). Settings and composition files carry
* *references* to secrets — environment-variable names — while providers own
* the actual values and their storage. Consumers resolve a reference once per
* operation, so a changed credential reaches the next operation without any
* plugin restart, and configuration surfaces describe a reference without
* ever seeing its full value.
* @module @deepseek-ai/dsh-credentials
*/
const REF_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** Both halves of a {@link CredentialKey}; the `/` between them is what keeps it out of {@link REF_PATTERN}. */
const KEY_SEGMENT_PATTERN = /^[a-z][a-z0-9-]*$/;
/**
* Brand a raw string as a {@link CredentialRef}.
* @param value - candidate reference; a POSIX shell identifier such as `DEEPSEEK_API_KEY`.
* @returns the branded reference.
*/
function credentialRef(value) {
	if (!isCredentialRefName(value)) throw new TypeError(`credential ref "${value}" must match ${String(REF_PATTERN)}`);
	return brandString(value);
}
/**
* Whether a raw string could name a reference at all. Consumers that receive
* environment-variable names from somewhere else — a provider library's own
* ambient discovery, a hook payload — ask this before resolving, because a name
* outside the grammar has no reference to miss and should read as "not set"
* rather than as a thrown error.
* @param value - candidate reference.
* @returns true when {@link credentialRef} would accept it.
*/
function isCredentialRefName(value) {
	return REF_PATTERN.test(value);
}
/**
* Whether a raw string could be a {@link credentialKey} segment at all.
* Consumers whose addressing units come from somewhere else — a settings dict
* key, a library's own provider id — ask this before building a key, because a
* unit outside the grammar can never have stored a record and should read as
* "nothing stored" rather than as a thrown error.
* @param value - candidate segment.
* @returns true when {@link credentialKey} would accept it as either segment.
*/
function isCredentialKeySegment(value) {
	return KEY_SEGMENT_PATTERN.test(value);
}
/**
* Brand a scope and an id as a {@link CredentialKey}.
* @param scope - the owning plugin's registered name, such as `llm-pi-ai`.
* @param id - that plugin's own addressing unit, such as a provider route key.
* @returns the branded key.
* @throws TypeError when either segment is not a lowercase hyphenated identifier.
*/
function credentialKey(scope, id) {
	for (const segment of [scope, id]) if (!KEY_SEGMENT_PATTERN.test(segment)) throw new TypeError(`credential key segment "${segment}" must match ${String(KEY_SEGMENT_PATTERN)}`);
	return brandString(`${scope}/${id}`);
}
/**
* Brand a stored `<scope>/<id>` string as a {@link CredentialKey}. This is the
* read half of {@link credentialKey}, for a provider admitting keys off disk.
* @param value - candidate key in its joined form.
* @returns the branded key.
* @throws TypeError when the value is not exactly two valid segments.
*/
function parseCredentialKey(value) {
	const segments = value.split("/");
	const [scope, id] = segments;
	if (segments.length !== 2 || scope === void 0 || id === void 0) throw new TypeError(`credential key "${value}" must be "<scope>/<id>"`);
	return credentialKey(scope, id);
}
/**
* The owning plugin's name for one key. A record whose scope names no
* currently registered owner is an orphan, which a configuration surface must
* report as such rather than as a working credential.
* @param key - the key to read.
* @returns the scope segment.
*/
function credentialKeyScope(key) {
	return key.slice(0, key.indexOf("/"));
}
/**
* The owning plugin's own addressing unit for one key — the half that plugin
* chose, such as a provider route.
* @param key - the key to read.
* @returns the id segment.
*/
function credentialKeyId(key) {
	return key.slice(key.indexOf("/") + 1);
}
/**
* Read one reference's current value through the mounted credentials service,
* or through the launch environment when the composition mounts no service. A
* mounted service is authoritative, including when it holds no value: the
* environment is read only when there is no service to ask, which is how
* one-shot compositions without the store authenticate from their launching
* shell. Empty values are absent. Store failures propagate; callers validate
* the value's format.
* @param ctx - context providing the optional credentials service and the launch environment.
* @param ref - the reference to read.
* @returns the value, or `undefined` while unconfigured.
*/
async function resolveCredentialRef(ctx, ref) {
	const credentials = ctx.get("credentials");
	if (credentials !== void 0) return (await credentials.resolve(ref))?.value;
	const ambient = launchEnvironmentOf(ctx).get(ref)?.value;
	return ambient === void 0 || ambient.length === 0 ? void 0 : ambient;
}
/**
* Report whether a reference is configured without reading its value, through
* the same source {@link resolveCredentialRef} reads. Store failures propagate.
* @param ctx - context providing the optional credentials service and the launch environment.
* @param ref - the reference to inspect.
* @returns whether the authoritative source holds a value for the reference.
*/
async function credentialRefConfigured(ctx, ref) {
	const credentials = ctx.get("credentials");
	if (credentials !== void 0) return (await credentials.describe(ref)).configured;
	return (launchEnvironmentOf(ctx).get(ref)?.value.length ?? 0) > 0;
}
/**
* Abstract credential service over two key spaces that answer two questions.
*
* A {@link CredentialRef} answers "what is behind this environment-variable
* name": the provider-managed store first, then ambient fallbacks such as the
* process environment and `.env` files. One seam-wide rule binds that half: an
* empty stored value is absent everywhere — `resolve` skips it, `describe`
* reports it unconfigured — so a blank never masquerades as a configured
* secret.
*
* A {@link CredentialKey} answers "what credential does this plugin hold for
* this id". Nothing can layer here — an authorization grant has no
* environment to be read from — so presence of the record is the whole fact,
* and {@link modifyRecord} is the only write path because a correct write
* depends on the current value (a token refresh is read-decide-replace under
* one lock).
*/
var CredentialProvider = class extends Service {
	constructor(ctx) {
		super(ctx, "credentials");
	}
	/**
	* Fan `credentials/reference-updated` out with contained listener failures: every
	* listener runs, and a sync throw or async rejection is logged without
	* changing the committed operation's outcome. Providers call this only after the write or
	* reload actually committed, so a broken observer can never make a durable
	* change look failed.
	* @param ref - the reference whose stored value changed.
	*/
	notifyUpdated(ref) {
		this.fanOut("credentials/reference-updated", ref);
	}
	/**
	* Fan `credentials/record-updated` out on exactly the terms
	* {@link notifyUpdated} documents, for the record half of the seam.
	* @param key - the record whose stored value changed.
	*/
	notifyRecordUpdated(key) {
		this.fanOut("credentials/record-updated", key);
	}
	/** The contained dispatch both notifications run through; see {@link notifyUpdated}. */
	fanOut(event, subject) {
		const args = [event, subject];
		for (const listener of this.ctx.events.dispatch("emit", args)) try {
			const returned = listener(subject);
			if (returned != null && typeof returned.then === "function") Promise.resolve(returned).then(void 0, (error) => {
				this.warnListenerFailure(event, subject, error);
			});
		} catch (error) {
			this.warnListenerFailure(event, subject, error);
		}
	}
	/** Contained-listener diagnostic shared by the sync and async failure paths. */
	warnListenerFailure(event, subject, error) {
		this.ctx.logger.warn("credentials: a %s listener for \"%s\" failed", event, subject);
		this.ctx.logger.warn(error);
	}
};
//#endregion
export { CredentialProvider, CredentialProvider as default, credentialKey, credentialKeyId, credentialKeyScope, credentialRef, credentialRefConfigured, isCredentialKeySegment, isCredentialRefName, normalizeApiKey, parseCredentialKey, resolveCredentialRef };
