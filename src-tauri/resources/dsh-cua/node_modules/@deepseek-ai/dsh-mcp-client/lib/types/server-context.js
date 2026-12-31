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
export function registerServerContext(ctx, server, connection) {
    ctx.inject(['mcpResources'], (inner) => {
        inner.mcpResources.register(server, connection.resources);
    });
    ctx.inject(['systemPrompt'], (inner) => {
        // A connection without instructions yields empty text, so the replacement notice also has to read correctly alone.
        const superseded = `The earlier instructions supplied by MCP server ${JSON.stringify(server)} no longer apply.`;
        inner.systemPrompt.section({
            name: `mcp:${server}`,
            order: inner.systemPrompt.getSectionOrder('MCP_SERVERS'),
            interpolate: false,
            text: () => connection.instructions(),
            replacement: superseded,
            retirement: superseded,
        });
    });
}
//# sourceMappingURL=server-context.js.map