/**
 * DSH Computer Use (Next) MCP 工具接入。
 *
 * 这些工具由我们自动拉起的 `dsh-cua` MCP 服务器原样提供：
 *   - cua_get_api_reference：返回 DSH CUA 的完整 API 参考；
 *   - cua_run_code：在 DSH 原生 CUA 的持久 JS 环境中运行带全局 `cua` 的代码；
 *   - cua_reset：释放 CUA 程序环境。
 *
 * 本文件只做 Codem 侧适配：把 MCP 工具包装为可直接调用的 ToolDef，不重写 API，
 * 所以应用发现、AX 树、截图、键鼠输入、授权和清理逻辑都与 DSH 相同。
 * `cua_run_code` 仍受 Codem 既有 computer-use 插件/模式/会话批准闸门保护。
 */
import type { ToolDef, ToolExecuteResult, ToolRegistry } from "../tools";
import { getMCPRegistry, type MCPTool, type MCPToolResult } from "../../mcp/mcp";
import { DSH_CUA_SERVER_NAME } from "../../mcp/dsh-cua";
import { isComputerPluginEnabled, modeGate } from "../../computer-use/computer-use";

function isDshCuaTool(tool: { server: string; name: string }): boolean {
  return tool.server === DSH_CUA_SERVER_NAME && tool.name.startsWith("cua_");
}

function contentToOutput(result: MCPToolResult): string {
  const pieces: string[] = [];
  for (const content of result?.content ?? []) {
    if (content.type === "text" && typeof content.text === "string") {
      pieces.push(content.text);
    } else if (content.type === "image") {
      // MCP image blocks carry base64 `data`; never dump megabytes of it into model text.
      const mime = typeof content.mimeType === "string" ? content.mimeType : "image";
      pieces.push(`[CUA screenshot (${mime}) returned by the MCP server; image bytes are not rendered as text.]`);
    } else {
      pieces.push(JSON.stringify(content));
    }
  }
  return pieces.join("\n");
}

/** 包装一个 DSH CUA MCP 工具为可调用 ToolDef（工具名与 DSH 完全一致）。 */
export function createDshCuaTool(tool: MCPTool & { server: string }): ToolDef {
  const name = tool.name;
  const description = tool.description || `DSH Computer Use: ${name}`;
  return {
    id: name,
    description,
    parameters: { ...(tool.inputSchema || {}) },
    async execute(args, ctx): Promise<ToolExecuteResult> {
      // cua_run_code 可操作桌面；复用 Codem computer-use 的 disabled/readonly/manual/auto
      // 门禁与 /computer 会话批准。查询参考和 reset 是只读/管理动作，不拦。
      if (name === "cua_run_code") modeGate(name, ctx);
      try {
        const result = await getMCPRegistry().callTool(tool.server, name, args as Record<string, unknown>);
        const text = contentToOutput(result);
        return {
          title: name,
          output: text || (result?.isError ? "[dsh-cua error]" : "(dsh-cua returned no output)"),
          isError: !!result?.isError,
        };
      } catch (error: any) {
        return {
          title: name,
          output: `[dsh-cua error] ${error?.message || String(error)}`,
          isError: true,
        };
      }
    },
  };
}

/**
 * 与 MCP 连接状态同步 DSH CUA 工具。
 * 幂等：连接后注册（工具名保持 cua_run_code / cua_get_api_reference / cua_reset），
 * 断开、插件禁用或 MCP 不再提供时移除残留。模型不直接感知 MCP 内部的连接细节。
 */
export function syncDshCuaTools(registry: ToolRegistry, mcpTools: Array<MCPTool & { server: string }>): void {
  const active = new Set<string>();
  if (isComputerPluginEnabled()) {
    for (const tool of mcpTools) {
      if (!isDshCuaTool(tool)) continue;
      active.add(tool.name);
      if (!registry.get(tool.name)) registry.register(createDshCuaTool(tool));
    }
  }
  for (const def of registry.getAll()) {
    if (def.id.startsWith("cua_") && !active.has(def.id)) registry.remove(def.id);
  }
}
