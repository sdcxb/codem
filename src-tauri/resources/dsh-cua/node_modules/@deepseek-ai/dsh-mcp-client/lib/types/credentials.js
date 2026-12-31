/** Runtime template resolution and secret redaction for one MCP instance. */
import { assertTemplateSyntax, credentialRefsIn, resolveTemplateString } from "./templates.js";
import { describeError, McpLocalError, redactSecrets } from "./diagnostic.js";
/**
 * The transport strings that may carry `${credential:…}` tokens, with their configuration paths.
 * @param config - server configuration.
 * @returns each templated value with its path relative to the configuration.
 */
export function templatedFields(config) {
    if (config.transport === 'stdio') {
        return [
            [config.command, 'command'],
            ...config.args.map((arg, index) => [arg, `args[${String(index)}]`]),
            ...Object.entries(config.env).map(([key, value]) => [value, `env.${key}`]),
            [config.cwd, 'cwd'],
        ];
    }
    return [
        [config.url, 'url'],
        ...Object.entries(config.headers).map(([key, value]) => [value, `headers.${key}`]),
    ];
}
/** Resolves raw configuration through the current credential provider and redacts every secret the instance sent. */
export class McpTemplateBinding {
    ctx;
    config;
    /** Enabled credential references from raw configuration, including currently unconfigured references. */
    refs;
    /** Resolved values and their URL-encoded forms, retained for the instance lifetime. */
    secrets = new Set();
    constructor(ctx, config) {
        this.ctx = ctx;
        this.config = config;
        const strings = templatedFields(config).map(([value]) => value);
        this.refs = new Set(config.expandTemplates ? strings.flatMap(credentialRefsIn) : []);
        if (config.expandTemplates) {
            for (const value of strings)
                assertTemplateSyntax(value, `mcp-client(${config.serverName})`);
            if (this.refs.size > 0 && ctx.get('credentials') === undefined) {
                throw new McpLocalError('MCP credential templates require a credentials provider', 'MCP_CREDENTIALS_UNAVAILABLE');
            }
        }
    }
    /**
     * Retain a secret obtained outside template resolution, such as an OAuth access token.
     * @param value - secret sent by this instance; empty or absent values are ignored.
     * @returns the same value, for use inline.
     */
    remember(value) {
        if (value !== undefined && value !== '')
            this.secrets.add(value).add(encodeURIComponent(value));
        return value;
    }
    /** Whether this instance sends secrets: templates are expanded or OAuth is configured. */
    get redacting() {
        return this.config.expandTemplates || this.config.transport === 'streamable-http' && this.config.oauth !== undefined;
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
        if (!this.redacting)
            return describeError(error);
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
        if (!this.config.expandTemplates)
            return this.config;
        const values = new Map();
        const credential = (ref) => {
            let value = values.get(ref);
            if (value === undefined) {
                const provider = this.ctx.get('credentials');
                if (provider === undefined)
                    throw new McpLocalError('MCP credential templates require a credentials provider', 'MCP_CREDENTIALS_UNAVAILABLE');
                value = provider.resolve(ref).then((result) => {
                    return result === undefined ? undefined : this.remember(result.value);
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
            for (const [key, entry] of Object.entries(value))
                resolved.push([key, await resolve(entry, `${path}.${key}`)]);
            return Object.fromEntries(resolved);
        };
        const config = this.config;
        if (config.transport === 'stdio') {
            const args = [];
            for (const [index, arg] of config.args.entries())
                args.push(await resolve(arg, `args[${index}]`));
            return {
                ...config,
                command: await resolve(config.command, 'command'),
                args,
                env: await record(config.env, 'env'),
                cwd: await resolve(config.cwd, 'cwd'),
            };
        }
        return { ...config, url: await resolve(config.url, 'url'), headers: await record(config.headers, 'headers') };
    }
}
//# sourceMappingURL=credentials.js.map