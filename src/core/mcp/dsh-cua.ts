/**
 * DSH Computer Use (Next) 的内置 MCP 接入（自包含，不依赖用户安装 DSH）。
 *
 * Codem 随包携带 MIT 许可的 DSH CUA 代码与 Windows helper（Tauri resources：
 * `resources/dsh-cua/`），以及 Microsoft Node runtime（`node.exe`）。本模块
 * 通过 Tauri 命令 `dsh_cua_mcp_info` 取得随包 Node 与 `dsh/lib/bin.js` 的路径，
 * 然后像 DSH 一样启动官方 `--profile cua-mcp` stdio server。
 *
 * 它暴露与 DSH 完全相同的 `cua_get_api_reference` / `cua_run_code` / `cua_reset`。
 * 不探测、不读取、不依赖本机 DSH NEXT 安装目录。
 */
import type { MCPServerConfig, MCPRegistry } from "./mcp";

export const DSH_CUA_SERVER_NAME = "dsh-cua";

export interface DshCuaLaunch {
  command: string;
  args: string[];
  env?: Record<string, string>;
  timeout?: number;
}

export interface DshCuaDetectOptions {
  /** 测试时可注入启动描述（正常由 Tauri 的 dsh_cua_mcp_info 解析随包资源路径）。 */
  launch?: () => Promise<DshCuaLaunch | null | undefined>;
}

type TauriLike = { core?: { invoke?: (command: string, args?: Record<string, unknown>) => Promise<unknown> } };

function tauri(): TauriLike | null {
  const api = (globalThis as unknown as { __TAURI__?: TauriLike }).__TAURI__;
  return api?.core?.invoke ? api : null;
}

/** 由 Rust 返回的随包 node.exe / dsh bin / DSH_HOME 等生成 MCP 配置。 */
export function buildDshCuaServerConfig(launch: DshCuaLaunch): MCPServerConfig {
  return {
    name: DSH_CUA_SERVER_NAME,
    transport: "stdio",
    command: launch.command,
    args: [...(launch.args ?? [])],
    env: { ...(launch.env ?? {}) },
    timeout: launch.timeout ?? 600_000,
    autoReconnect: false,
  };
}

/** 询问 Rust 随包资源位置；非 Tauri/找不到时返回 null（不抛）。 */
export async function resolveDshCuaServerConfig(options: DshCuaDetectOptions = {}): Promise<MCPServerConfig | null> {
  try {
    const launch = await (options.launch ?? (async () => {
      const api = tauri();
      if (!api?.core?.invoke) return null;
      return (await api.core.invoke("dsh_cua_mcp_info")) as DshCuaLaunch | null;
    }))();
    if (!launch || typeof launch.command !== "string" || !launch.command || !Array.isArray(launch.args)) return null;
    return buildDshCuaServerConfig(launch);
  } catch {
    return null;
  }
}

let attempted = false;
let inflight: Promise<boolean> | null = null;

/**
 * 启动时自动注册并连接一次内置 dsh-cua MCP（与是否安装 DSH NEXT 无关）。
 * - 已有同名 MCP 配置：尊重它，仅在尚未连接时连接一次；
 * - 否则从随包资源取启动信息、upsert 配置并 connect；
 * - 只尝试一次/进程生命周期；失败后仍可在 MCP 管理面板手动连接或修正。
 */
export async function ensureDshCuaMcp(
  registry: MCPRegistry,
  options: DshCuaDetectOptions = {},
): Promise<boolean> {
  const existing = registry.getConfigs().find((config) => config.name === DSH_CUA_SERVER_NAME);
  if (existing) {
    const status = registry.getClient().getStatus(DSH_CUA_SERVER_NAME);
    if (status?.status === "connected") {
      attempted = true;
      return true;
    }
    if (attempted) return false;
  } else if (attempted) {
    return false;
  }

  if (inflight) return inflight;
  inflight = (async () => {
    attempted = true;
    let config: MCPServerConfig | undefined | null = existing;
    if (!config) {
      config = await resolveDshCuaServerConfig(options);
      if (!config) return false;
      registry.upsertServer(config);
      if (!registry.getConfigs().some((item) => item.name === DSH_CUA_SERVER_NAME)) {
        attempted = false;
        return false;
      }
    }
    const status = await registry.connect(config);
    if (!status.connected) {
      console.warn("[dsh-cua] MCP connect failed:", status.error || "unknown error");
      return false;
    }
    return true;
  })().finally(() => {
    inflight = null;
  });
  return inflight;
}

/** 仅测试用：重新允许自动连接。 */
export function __resetDshCuaMcpStateForTests(): void {
  attempted = false;
  inflight = null;
}
