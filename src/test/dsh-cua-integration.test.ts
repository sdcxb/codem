/**
 * DSH Computer Use (Next) → Codem 的随包 MCP 接入判据。
 * 不依赖用户安装 DSH：启动描述由 injected launch 模拟，真实资源位于
 * src-tauri/resources/dsh-cua（随 Tauri 打包）。
 */
import { afterEach, describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import {
  DSH_CUA_SERVER_NAME,
  __resetDshCuaMcpStateForTests,
  buildDshCuaServerConfig,
  ensureDshCuaMcp,
  resolveDshCuaServerConfig,
} from "../core/mcp/dsh-cua";
import { createDshCuaTool, syncDshCuaTools } from "../core/llm/tools/dsh-cua-tool";
import { setComputerPluginEnabled } from "../core/computer-use/computer-use";

const launch = {
  command: "C:\\Codem\\resources\\dsh-cua\\node.exe",
  args: ["C:\\Codem\\resources\\dsh-cua\\node_modules\\@deepseek-ai\\dsh\\lib\\bin.js", "--profile", "cua-mcp"],
  env: { DSH_HOME: "C:\\Codem\\data\\dsh-cua-home", DSH_CUA_CONSENT: "allow", DSH_CUA_WORKSPACE: "C:\\Codem\\data" },
  timeout: 600_000,
};

afterEach(() => {
  __resetDshCuaMcpStateForTests();
  setComputerPluginEnabled(true);
});

describe("随包 DSH CUA MCP 配置与自动连接", () => {
  it("由随包启动描述生成 cua-mcp stdio 配置；不需要本机 DSH 安装", () => {
    expect(buildDshCuaServerConfig(launch)).toEqual({
      name: DSH_CUA_SERVER_NAME,
      transport: "stdio",
      command: launch.command,
      args: launch.args,
      env: launch.env,
      timeout: 600_000,
      autoReconnect: false,
    });
    const dshCuaSrc = readFileSync("src/core/mcp/dsh-cua.ts", "utf8");
    expect(dshCuaSrc).not.toContain("DSH NEXT.exe");
    expect(dshCuaSrc).not.toContain("path_exists");
    expect(dshCuaSrc).toContain('invoke("dsh_cua_mcp_info")');
    expect(readFileSync("src-tauri/src/lib.rs", "utf8")).toContain("fn dsh_cua_mcp_info");
    expect(readFileSync("src-tauri/tauri.conf.json", "utf8")).toContain("resources/dsh-cua/**/*");
    expect(existsSync("src-tauri/resources/dsh-cua/node.exe")).toBe(true);
    expect(existsSync("src-tauri/resources/dsh-cua/node_modules/@deepseek-ai/dsh/lib/bin.js")).toBe(true);
    expect(existsSync("src-tauri/resources/dsh-cua/node_modules/@deepseek-ai/dsh-cua-windows/native/bin/win-x64/dsh-cua-windows.exe")).toBe(true);
  });

  it("从 Tauri 启动描述解析 MCP 配置；没有启动描述时返回 null", async () => {
    expect(await resolveDshCuaServerConfig({ launch: async () => launch })).toMatchObject({ command: launch.command, args: launch.args });
    expect(await resolveDshCuaServerConfig({ launch: async () => null })).toBeNull();
    expect(await resolveDshCuaServerConfig({ launch: async () => { throw new Error("no resources"); } })).toBeNull();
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
    expect(await ensureDshCuaMcp(registry, { launch: async () => launch })).toBe(true);
    expect(calls).toEqual(["upsert:dsh-cua", "connect:dsh-cua"]);
    expect(configs[0].args[1]).toBe("--profile");
    expect(await ensureDshCuaMcp(registry, { launch: async () => launch })).toBe(true);
    expect(calls).toEqual(["upsert:dsh-cua", "connect:dsh-cua"]);
  });

  it("无随包启动信息时安静跳过，不写 MCP 配置", async () => {
    const registry: any = {
      getConfigs: () => [],
      upsertServer: () => { throw new Error("must not write without bundled runtime"); },
      connect: () => { throw new Error("must not connect without bundled runtime"); },
      getClient: () => ({ getStatus: () => undefined }),
    };
    expect(await ensureDshCuaMcp(registry, { launch: async () => null })).toBe(false);
    expect(await ensureDshCuaMcp(registry, { launch: async () => { throw new Error("must not probe again"); } })).toBe(false);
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
