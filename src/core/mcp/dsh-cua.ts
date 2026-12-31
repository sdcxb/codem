/**
 * DSH Computer Use (Next) 的内置 MCP 接入。
 *
 * DSH 安装自带 `@deepseek-ai/dsh-cua-mcp` 的 stdio profile：它通过
 * `cua_get_api_reference` / `cua_run_code` / `cua_reset` 三个 MCP 工具暴露
 * 与 DSH 中完全相同的 `cua` 对象、应用授权和 Windows 原生 helper。
 * Codem 不重写一套 CUA，而是把该 profile 当作内置 MCP 服务器拉起：
 *
 *   "<DSH NEXT.exe>" "<安装目录>/resources/app.asar/node_modules/@deepseek-ai/dsh/lib/bin.js"
 *     --profile cua-mcp
 *
 * 环境：ELECTRON_RUN_AS_NODE=1 让桌面 Electron 以 Node 方式运行 dsh CLI；
 * DSH_CUA_CONSENT=allow 让 MCP profile 不向客户端发送它不认识的 elicitation，
 * 改由 Codem 自己的 computer-use 审批闸门（/computer）保护 cua_run_code。
 */
import type { MCPServerConfig, MCPRegistry } from "./mcp";

export const DSH_CUA_SERVER_NAME = "dsh-cua";

export interface DshCuaDetectOptions {
  /** 测试时替换 Tauri path_exists；返回每个候选可执行文件是否存在。 */
  pathExists?: (path: string) => Promise<boolean>;
  /** 测试时注入候选路径（按优先级）。 */
  candidates?: string[];
}

type TauriLike = {
  core?: { invoke?: (command: string, args?: Record<string, unknown>) => Promise<unknown> };
};

function tauri(): TauriLike | null {
  const api = (globalThis as unknown as { __TAURI__?: TauriLike }).__TAURI__;
  return api?.core?.invoke ? api : null;
}

/** 默认候选：先看运行环境（若 WebView 暴露 process），再找 DSH NEXT 的标准安装位置。 */
export function dshCuaExecutableCandidates(): string[] {
  const env =
    (globalThis as unknown as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
  const out: string[] = [];
  const push = (value: string | undefined) => {
    if (!value) return;
    const normalized = value.replace(/[\\/]+$/, "");
    if (normalized && !out.some((item) => item.toLowerCase() === normalized.toLowerCase())) out.push(normalized);
  };

  const nodeExe = env.DSH_NODE_EXECUTABLE;
  if (nodeExe) push(nodeExe);

  const installDir = env.DSH_INSTALL_DIR;
  if (installDir) {
    const dir = installDir.replace(/[\\/]+$/, "");
    let root = dir;
    if (/[\\/]resources[\\/]app\.asar$/i.test(dir)) root = dir.replace(/[\\/]resources[\\/]app\.asar$/i, "");
    push(`${root}\\DSH NEXT.exe`);
    push(`${root}\\DSH NEXT\\DSH NEXT.exe`);
  }

  push("C:\\Program Files\\DSH NEXT\\DSH NEXT.exe");
  push("C:\\Program Files (x86)\\DSH NEXT\\DSH NEXT.exe");
  if (env.LOCALAPPDATA) push(`${env.LOCALAPPDATA}\\Programs\\DSH NEXT\\DSH NEXT.exe`);
  return out;
}

/**
 * 从一个 DSH NEXT 可执行文件构造 cua-mcp stdio MCP 配置。
 * 非 DSH NEXT 的任意 exe 不猜测——返回 null，宁可缺能力也不拉错进程。
 */
export function buildDshCuaServerConfig(executable: string): MCPServerConfig | null {
  if (typeof executable !== "string" || executable.trim().length === 0) return null;
  const exe = executable.trim().replace(/[\\/]+$/, "");
  if (!/[\\/]DSH NEXT\.exe$/i.test(exe)) return null;
  const sep = exe.includes("\\") ? "\\" : "/";
  const root = exe.slice(0, exe.lastIndexOf(sep));
  const bin = [root, "resources", "app.asar", "node_modules", "@deepseek-ai", "dsh", "lib", "bin.js"].join(sep);
  return {
    name: DSH_CUA_SERVER_NAME,
    transport: "stdio",
    command: exe,
    args: [bin, "--profile", "cua-mcp"],
    env: {
      ELECTRON_RUN_AS_NODE: "1",
      DSH_CUA_CONSENT: "allow",
    },
    // cua_run_code 默认 600s；Rust MCP stdio request 的 timeoutMs 会使用此值。
    timeout: 600_000,
    autoReconnect: false,
  };
}

/** 找到第一个存在的 DSH NEXT 安装并生成 MCP 配置；找不到返回 null。 */
export async function resolveDshCuaServerConfig(options: DshCuaDetectOptions = {}): Promise<MCPServerConfig | null> {
  const candidates = options.candidates ?? dshCuaExecutableCandidates();
  const api = tauri();
  const exists = options.pathExists ?? (async (path: string) => {
    if (!api?.core?.invoke) return false;
    try {
      return Boolean(await api.core.invoke("path_exists", { path }));
    } catch {
      return false;
    }
  });
  for (const candidate of candidates) {
    try {
      if (await exists(candidate)) return buildDshCuaServerConfig(candidate);
    } catch {
      /* 当前候选不可访问就继续试下一个 */
    }
  }
  return null;
}

let attempted = false;
let inflight: Promise<boolean> | null = null;

/**
 * 启动时自动注册并连接一次内置 dsh-cua MCP。
 *
 * - 已有同名配置：尊重用户配置，只负责在尚未连接时连接一次；
 * - 没有配置：探测安装位置，成功则 upsert（走 MCPRegistry 唯一写入方）并连接；
 * - 只尝试一次/进程生命周期，失败后用户仍可在 MCP 管理面板手动连接或修正；
 * - 不吞掉异常：由调用方的 prompt 构建 catch 记录日志，不影响其他 MCP。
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
      // 配置面尚未预热时 upsert 会拒绝写；不要把这次未保存当成"已配置"。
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

/** 仅测试用：重新允许自动探测。 */
export function __resetDshCuaMcpStateForTests(): void {
  attempted = false;
  inflight = null;
}
