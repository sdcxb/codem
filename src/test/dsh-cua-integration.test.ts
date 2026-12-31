/**
 * DSH Computer Use (Next) → Codem MCP 接入判据。
 * 不要求本机真的安装 DSH：探测/连接用注入替身；工具同步用内存 ToolRegistry 替身。
 */
import { afterEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  DSH_CUA_SERVER_NAME,
  __resetDshCuaMcpStateForTests,
  buildDshCuaServerConfig,
  ensureDshCuaMcp,
  resolveDshCuaServerConfig,
} from "../core/mcp/dsh-cua";
import { createDshCuaTool, syncDshCuaTools } from "../core/llm/tools/dsh-cua-tool";
import { setComputerPluginEnabled } from "../core/computer-use/computer-use";

const exe = "C:\\Program Files\\DSH NEXT\\DSH NEXT.exe";
const bin = "C:\\Program Files\\DSH NEXT\\resources\\app.asar\\node_modules\\@deepseek-ai\\dsh\\lib\\bin.js";

afterEach(() => {
  __resetDshCuaMcpStateForTests();
  setComputerPluginEnabled(true);
});

describe("DSH CUA MCP 配置与自动连接", () => {
  it("从 DSH NEXT 安装生成与 DSH 相同的 cua-mcp stdio 命令", () => {
    expect(buildDshCuaServerConfig(exe)).toEqual({
      name: DSH_CUA_SERVER_NAME,
      transport: "stdio",
      command: exe,
      args: [bin, "--profile", "cua-mcp"],
      env: { ELECTRON_RUN_AS_NODE: "1", DSH_CUA_CONSENT: "allow" },
      timeout: 600_000,
      autoReconnect: false,
    });
    expect(buildDshCuaServerConfig("C:\\Windows\\System32\\notepad.exe")).toBeNull();
    expect(buildDshCuaServerConfig("")).toBeNull();
  });

  it("按候选顺序探测安装；找到存在的一把才连接", async () => {
    const checked: string[] = [];
    const config = await resolveDshCuaServerConfig({
      candidates: ["C:\\missing\\DSH NEXT.exe", exe, "C:\\other\\DSH NEXT.exe"],
      pathExists: async (candidate) => { checked.push(candidate); return candidate === exe; },
    });
    expect(config?.command).toBe(exe);
    expect(config?.args).toEqual([bin, "--profile", "cua-mcp"]);
    expect(checked).toEqual(["C:\\missing\\DSH NEXT.exe", exe]);
    expect(await resolveDshCuaServerConfig({ candidates: [exe], pathExists: async () => false })).toBeNull();
  });

  it("首次提示时自动注册 dsh-cua 并连接，之后不重复拉起", async () => {
    const calls: string[] = [];
    let connected = false;
    let configs: any[] = [];
    const registry: any = {
      getConfigs: () => configs,
      upsertServer: (config: any) => { calls.push(`upsert:${config.name}`); configs = [...configs.filter((c) => c.name !== config.name), config]; },
      connect: async (config: any) => { calls.push(`connect:${config.name}`); connected = true; return { name: config.name, connected: true, tools: [] }; },
      getClient: () => ({ getStatus: (name: string) => connected && configs.some((c) => c.name === name) ? { status: "connected" } : undefined }),
    };
    const options = { candidates: [exe], pathExists: async (candidate: string) => candidate === exe };
    expect(await ensureDshCuaMcp(registry, options)).toBe(true);
    expect(calls).toEqual(["upsert:dsh-cua", "connect:dsh-cua"]);
    expect(configs[0].args[1]).toBe("--profile");
    expect(await ensureDshCuaMcp(registry, options)).toBe(true);
    expect(calls).toEqual(["upsert:dsh-cua", "connect:dsh-cua"]);
  });

  it("没有 DSH 安装时安静跳过，不写 MCP 配置", async () => {
    const registry: any = {
      getConfigs: () => [],
      upsertServer: () => { throw new Error("must not write when no DSH found"); },
      connect: () => { throw new Error("must not connect when no DSH found"); },
      getClient: () => ({ getStatus: () => undefined }),
    };
    expect(await ensureDshCuaMcp(registry, { candidates: [exe], pathExists: async () => false })).toBe(false);
    // second prompt doesn't repeat costly filesystem probing
    expect(await ensureDshCuaMcp(registry, { candidates: [exe], pathExists: async () => { throw new Error("must not probe again"); } })).toBe(false);
  });
});

describe("DSH CUA 工具同步（名称、参数与清理）", () => {
  function fakeToolRegistry() {
    const map = new Map<string, any>();
    return {
      map,
      get: (id: string) => map.get(id),
      register: (def: any) => map.set(def.id, def),
      getAll: () => [...map.values()],
      remove: (id: string) => map.delete(id),
    };
  }

  const mcpTools = [
    { server: DSH_CUA_SERVER_NAME, name: "cua_get_api_reference", description: "Get DSH CUA API reference", inputSchema: { type: "object", properties: {} } },
    { server: DSH_CUA_SERVER_NAME, name: "cua_run_code", description: "Run CUA code", inputSchema: { type: "object", properties: { code: { type: "string" } }, required: ["code"] } },
    { server: DSH_CUA_SERVER_NAME, name: "cua_reset", description: "Reset CUA runtime", inputSchema: { type: "object", properties: {} } },
    { server: "other", name: "unrelated_tool", description: "x", inputSchema: { type: "object", properties: {} } },
  ];

  it("把三个 cua_* 工具按原名注册，并保留 MCP schema；不注册无关 MCP 工具", () => {
    const registry = fakeToolRegistry();
    syncDshCuaTools(registry as any, mcpTools);
    expect([...registry.map.keys()].sort()).toEqual(["cua_get_api_reference", "cua_reset", "cua_run_code"]);
    expect(registry.get("cua_run_code").parameters).toMatchObject({ required: ["code"] });
    expect(registry.get("cua_run_code").description).toBe("Run CUA code");
    expect(registry.get("unrelated_tool")).toBeUndefined();
  });

  it("MCP 断连或 computer-use 插件禁用时移除残留；重新连接恢复", () => {
    const registry = fakeToolRegistry();
    syncDshCuaTools(registry as any, mcpTools);
    syncDshCuaTools(registry as any, []);
    expect(registry.map.size).toBe(0);

    syncDshCuaTools(registry as any, mcpTools);
    setComputerPluginEnabled(false);
    syncDshCuaTools(registry as any, mcpTools);
    expect(registry.map.size).toBe(0);
    setComputerPluginEnabled(true);
    syncDshCuaTools(registry as any, mcpTools);
    expect([...registry.map.keys()].sort()).toEqual(["cua_get_api_reference", "cua_reset", "cua_run_code"]);
  });

  it("cua_run_code 包装保留 MCP 调用边界；未审批的 manual 模式被闸门拒绝", async () => {
    const tool = createDshCuaTool(mcpTools[1] as any);
    const ctx: any = { sessionId: "dsh-cua-unapproved-test", cwd: "C:/mimo-gui" };
    let caught: any;
    try { await tool.execute({ code: "return 1" }, ctx); } catch (error) { caught = error; }
    // 默认 ComputerSettings.mode=manual；未 /computer 批准时必须在发 MCP 请求之前拒绝。
    expect(caught).toBeDefined();
    expect(String(caught?.message || caught)).toMatch(/批准|computer|禁用|只读|模式/);
  });

  it("引擎提示构建接入自动连接与同步；stdio 工具调用使用 600s 超时而非 30s", () => {
    const engine = readFileSync("src/core/llm/index.ts", "utf8");
    expect(engine).toMatch(/await ensureDshCuaMcp\(this\.mcp\);\s*\n\s*this\.syncDshCuaTools\(\);/);
    const mcp = readFileSync("src/core/mcp/mcp.ts", "utf8");
    expect(mcp).toContain('method === "tools/call" ? (config.timeout ?? 30_000) : 30_000');
    expect(mcp).toContain("timeoutMs: stdioTimeoutMs,");
    const rust = readFileSync("src-tauri/src/lib.rs", "utf8");
    expect(rust).toMatch(/async fn mcp_stdio_request\([\s\S]*timeout_ms: Option<u64>/);
    expect(rust).toContain("timeout_ms.unwrap_or(30_000).clamp(1_000, 600_000)");
  });
});
