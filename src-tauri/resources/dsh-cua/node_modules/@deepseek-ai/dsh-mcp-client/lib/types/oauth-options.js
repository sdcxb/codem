/** Configuration for explicit MCP OAuth authorization. */
import z from '@deepseek-ai/schemastery';
import { MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout';
/** Validate explicit OAuth configuration and resolve its request and interaction budgets. */
export const OAuthSchema = z.object({
    credentialKey: z.string().pattern(/^mcp-client\//).required(),
    clientId: z.string().pattern(/\S/),
    scope: z.string(),
    requestTimeoutMs: z.number().min(1).max(MAX_TIMER_DELAY_MS).default(10_000),
    authorizationTimeoutMs: z.number().min(1).max(MAX_TIMER_DELAY_MS).default(600_000),
});
//# sourceMappingURL=oauth-options.js.map