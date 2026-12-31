// ========== MCP Types ==========
import { getSettingJSON, setSettingJSON, getSetting, setSetting, isSettingsMirrorReady } from "../storage/settings";
import { reportPersistFailure } from "../storage/persist-failure";

export interface MCPServerConfig {
  /** Server name */
  name: string;
  /** Transport type */
  transport: "stdio" | "http" | "sse";
  /** For stdio: command to run */
  command?: string;
  /** For stdio: arguments */
  args?: string[];
  /** For stdio: environment variables */
  env?: Record<string, string>;
  /** For http/sse: server URL */
  url?: string;
  /** For http/sse: auth headers */
  headers?: Record<string, string>;
  /** Timeout in milliseconds */
  timeout?: number;
  /** Whether to auto-reconnect */
  autoReconnect?: boolean;
}

export interface MCPTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface MCPToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface MCPToolResult {
  id: string;
  content: Array<{ type: string; text?: string; [key: string]: unknown }>;
  isError?: boolean;
}

export interface MCPServerStatus {
  name: string;
  connected: boolean;
  tools: MCPTool[];
  error?: string;
  lastConnected?: number;
}

// ========== MCP Connection ==========
export interface MCPConnection {
  config: MCPServerConfig;
  status: "disconnected" | "connecting" | "connected" | "error";
  tools: MCPTool[];
  /**
   * 第 183 波：`initialize` 协商到的**服务端能力**。
   *
   * 留下它的唯一目的：判断"这个服务器有没有 `resources`"。改前只取 `serverInfo.name`、
   * 把 capabilities 丢掉 ⇒ 只能无条件注册 resources 三件套，让每一轮请求都为用不上的
   * 工具付 token 与选择噪声（见 `llm/tools/mcp-resources-tool.ts` 头注释）。
   */
  capabilities?: Record<string, unknown>;
  error?: string;
  /**
   * 代次（第 181 波，对标 Pi `8c911797c`：close MCP connections that are still connecting）。
   *
   * ## 它修的是什么
   *
   * `connect()` 里有三个 `await`（spawn → initialize 握手 → tools/list），每个都可能是
   * 秒级。用户在这段时间里点「断开」或删掉服务器（`removeServer` **不 await** 就调
   * `disconnect`）时，旧实现只把 Map 里的条目删掉：
   *
   * - Rust 侧的 stdio 子进程**已经在跑了** ⇒ 没人再去杀它（孤儿进程）；
   * - 更糟的是 `connect()` 的 `await` 一旦返回，它会继续把 `status = "connected"`
   *   写回**那个已经被删掉的**连接对象 ⇒ 界面/日志出现"已断开但状态是已连接"的
   *   自相矛盾读数。
   *
   * 修法：每次 `disconnect()` 把代次 +1；`connect()` 在每个 `await` 之后核对
   * "我拿到的还是 Map 里那一份、且代次没变吗"，不是就**主动收掉刚拉起来的子进程**
   * 并按"已取消"结束，绝不把 connected 写回去。
   */
  generation?: number;
}

// ========== MCP Client ==========
export class MCPClient {
  private connections: Map<string, MCPConnection> = new Map();
  private requestId = 0;

  /** Connect to an MCP server */
  async connect(config: MCPServerConfig): Promise<MCPConnection> {
    const connection: MCPConnection = {
      config,
      status: "connecting",
      tools: [],
      generation: 0,
    };

    this.connections.set(config.name, connection);

    /**
     * 这个连接**是否还是"当前那一份"**（第 181 波，见 `MCPConnection.generation`）。
     *
     * 两种情况算过期：① 有人把它从 Map 里删了（`disconnect` / `removeServer`）；
     * ② 同名服务器又被连接了一次（Map 里换成了新的那一份）。
     * 代次只增不减，所以"删了又连"也会被判为过期 —— 旧的那次连接不该再去动新对象。
     */
    const isStale = () =>
      connection.generation !== 0 || this.connections.get(config.name) !== connection;

    /**
     * 只是"被新连接顶替"（Map 里换了另一份、且代次没被 disconnect 加过）时为 true：
     * 此时旧进程还挂在 Rust 侧，必须收。条目被 `disconnect()` 摘掉时返回 false
     * （那条路径自己已经收过进程了）。
     */
    const isStaleStillMapped = () =>
      connection.generation === 0 && this.connections.get(config.name) !== connection;

    /** 过期时按「已取消」结束；`stillMapped` 决定要不要顺手收进程（见该方法注释） */
    const abandon = () => this.abandonStaleConnection(config, connection, isStaleStillMapped());

    try {
      if (config.transport === "stdio") {
        await this.connectStdio(config, connection);
      } else if (config.transport === "http" || config.transport === "sse") {
        await this.connectHTTP(config, connection);
      } else {
        throw new Error(`Unsupported transport "${(config as any).transport}"`);
      }

      if (isStale()) return abandon();

      /**
       * 第 84 波（B 类缺陷：假成功）：**必须先握手并真的拿到工具清单才算连上**。
       *
       * 原来这里只做两件事：spawn 进程（或发一次 HTTP initialize）→ 直接写
       * `status = "connected"`，然后 `listTools()`（它把所有异常吞成 `[]`）。
       * 结果：命令拼错、进程秒退、tools/list 被拒 —— 界面一律显示"已连接、0 个工具"，
       * 用户没有任何线索，MCP 工具只是静默不存在。
       */
      const handshakeInfo = await this.handshake(config.name);
      if (handshakeInfo) {
        console.log(`[MCP] ${config.name} 握手完成：${handshakeInfo}`);
      }

      if (isStale()) return abandon();

      const tools = await this.fetchTools(config.name);
      if (isStale()) return abandon();

      connection.status = "connected";
      connection.tools = tools;
      connection.error = undefined;
    } catch (error: any) {
      connection.status = "error";
      connection.error = error?.message || String(error);
      connection.tools = [];
      console.warn(`[MCP] ${config.name} 连接失败：${connection.error}`);
    }

    return connection;
  }

  /**
   * 连接过程中被断开/被替换：**收掉刚拉起来的进程**，并把这次连接按"已取消"结束。
   *
   * 为什么必须在这里 kill：stdio 传输的 `mcp_stdio_connect` 是**先 spawn 再握手**，
   * 所以走到这里时子进程已经在 Rust 侧跑着了。只在 `disconnect()` 里删 Map 条目 =
   * 把进程句柄从 `mcp_processes` 里摘掉却没人杀 ⇒ 孤儿进程（对标 Pi 的同名修复）。
   *
   * 唯一的例外是"条目已经被 `disconnect()` 摘掉"（`stillMapped === false`）：那条路径
   * 自己已经收过进程了，这里再收一次是**多余的一次 IPC**（判据 MCP-L1 实测到 2 次）。
   * 而"名字被新连接顶替"时旧进程还在，必须收。
   */
  private abandonStaleConnection(
    config: MCPServerConfig,
    connection: MCPConnection,
    stillMapped: boolean,
  ): MCPConnection {
    console.warn(
      `[MCP] ${config.name} 在连接过程中已被断开 → ${stillMapped ? "收掉刚拉起的进程，" : ""}不写回 connected`,
    );
    if (stillMapped) this.killStdioProcess(config.name);
    connection.status = "disconnected";
    connection.tools = [];
    connection.error = undefined;
    return connection;
  }

  /** 尽力而为地让 Rust 侧收掉某个 stdio 子进程（失败只记日志，不抛） */
  private killStdioProcess(serverName: string): void {
    try {
      const invoke = (window as any).__TAURI__?.core?.invoke;
      if (typeof invoke !== "function") return;
      void Promise.resolve(invoke("mcp_stdio_disconnect", { name: serverName })).catch((e: any) =>
        console.warn("[mcp.ts] killStdioProcess", e),
      );
    } catch (e) {
      console.warn("[mcp.ts] killStdioProcess", e);
    }
  }


  /**
   * MCP 握手（initialize）：确认对端真的按 MCP 协议应答，而不是"进程起来了"。
   * @returns 协商到的服务端描述（可为空字符串）
   */
  private async handshake(serverName: string): Promise<string> {
    const result = await this.sendRequest(serverName, "initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "codem", version: "0.1.0" },
    });
    if (!result || typeof result !== "object") {
      throw new Error("initialize 未返回 JSON-RPC 结果（对端可能不是 MCP 服务）");
    }
    if (!result.protocolVersion && !result.serverInfo && !result.capabilities) {
      throw new Error(`initialize 返回内容不符合 MCP 规范：${JSON.stringify(result).slice(0, 160)}`);
    }
    /**
     * 第 183 波：**留下 capabilities**。
     *
     * 改前只取 `serverInfo.name`，`capabilities` 直接丢掉。而"这个服务器有没有 resources"
     * 正写在 capabilities 里 —— 丢掉它就只能无条件注册 resources 三件套，
     * 让每一轮请求都为"永远用不上的工具"付 token 与选择噪声（见 mcp-resources-tool.ts 头注释）。
     */
    const connection = this.connections.get(serverName);
    if (connection) {
      connection.capabilities =
        result.capabilities && typeof result.capabilities === "object" ? result.capabilities : {};
    }
    const info = result.serverInfo;
    return info?.name ? `${info.name}${info.version ? ` ${info.version}` : ""}` : String(result.protocolVersion ?? "");
  }

  /**
   * 第 183 波：**声明了 `resources` 能力**的已连接服务器名。
   *
   * 判据（MCP 规范）：`initialize` 结果里的 `capabilities.resources` 存在即为支持。
   * 只算 `status === "connected"` 的 —— 没连上的服务器不该让工具出现在 schema 里。
   */
  serversWithResources(): string[] {
    const out: string[] = [];
    for (const [name, conn] of this.connections) {
      if (conn.status !== "connected") continue;
      const caps = conn.capabilities;
      if (caps && typeof caps === "object" && (caps as any).resources) out.push(name);
    }
    return out;
  }

  /** 第 183 波：`resources/list`（失败时把原因说清，不静默返回空表） */
  async listResources(serverName: string): Promise<any[]> {
    return (await this.listResourcesPage(serverName)).resources;
  }

  /**
   * MCPR-10（第 184 波）：`resources/list` 的**整页**（含 `nextCursor`）—— 分页续页的入口。
   *
   * 判据：MCP 规范里 `resources/list` 的返回是
   * `{ resources: [...], nextCursor?: string }`，`cursor` 是**不透明**的续页令牌
   * （服务器自己产生与解释，我们只做透传，绝不解析/改写它）。
   *
   * 为什么必须有：资源多的服务器一次只给一页。旧实现把 `nextCursor` 丢掉 ⇒ 调用方
   * 只看到第一页、且**无从知道还有更多**（"看不到"与"没有了"变成同一件事）。
   * 现在整页透传，由 `read_mcp_resource` 之外的那层（`mcp-resources-tool.ts`）决定怎么呈现。
   *
   * 传 `cursor` 后 `nextCursor` 通常只出现在最后一页之前 —— 到末页就没有这个字段了。
   */
  async listResourcesPage(serverName: string, cursor?: string): Promise<{ resources: any[]; nextCursor?: string }> {
    const result = await this.sendRequest(serverName, "resources/list", cursor ? { cursor } : {});
    const resources = Array.isArray(result?.resources) ? result.resources : [];
    const nextCursor = typeof result?.nextCursor === "string" && result.nextCursor ? result.nextCursor : undefined;
    return { resources, nextCursor };
  }

  /** 第 183 波：`resources/templates/list` */
  async listResourceTemplates(serverName: string): Promise<any[]> {
    const result = await this.sendRequest(serverName, "resources/templates/list", {});
    return Array.isArray(result?.resourceTemplates) ? result.resourceTemplates : [];
  }

  /** 第 183 波：`resources/read` */
  async readResource(serverName: string, uri: string): Promise<any> {
    return this.sendRequest(serverName, "resources/read", { uri });
  }

  /**
   * Disconnect from an MCP server.
   *
   * 第 181 波：代次 +1 是**这套修复的关键一半** —— `connect()` 在每个 `await` 之后
   * 靠它判断"我这次连接已经被取消了"，从而不再把 `connected` 写回已废弃的对象。
   */
  async disconnect(serverName: string): Promise<void> {
    const connection = this.connections.get(serverName);
    if (connection) {
      connection.generation = (connection.generation ?? 0) + 1;
      connection.status = "disconnected";
    }
    this.connections.delete(serverName);

    // If stdio transport, kill the process via Tauri
    if (connection?.config.transport === "stdio") {
      try {
        const { invoke } = (window as any).__TAURI__.core;
        await invoke("mcp_stdio_disconnect", { name: serverName });
      } catch (e) { console.warn('[mcp.ts]', e) }
    }
  }

  /** Get all connected servers */
  getConnections(): MCPConnection[] {
    return Array.from(this.connections.values());
  }

  /** Get connection status */
  getStatus(serverName: string): MCPConnection | undefined {
    return this.connections.get(serverName);
  }

  /** List tools from a server */
  async listTools(serverName: string): Promise<MCPTool[]> {
    const connection = this.connections.get(serverName);
    if (!connection || connection.status !== "connected") return [];

    try {
      const tools = await this.fetchTools(serverName);
      connection.tools = tools;
      connection.error = undefined;
      return tools;
    } catch (e: any) {
      // 第 84 波：原来任何失败都 `return []` —— 与"服务器确实没有工具"无法区分。
      // 现在把原因挂到连接状态上（UI/status 可见），并写日志。
      connection.error = `tools/list 失败：${e?.message || e}`;
      console.warn(`[MCP] ${serverName} ${connection.error}`);
      return [];
    }
  }

  /** 拉取工具清单（内部）：失败就抛，由调用方决定降级策略 */
  private async fetchTools(serverName: string): Promise<MCPTool[]> {
    const result = await this.sendRequest(serverName, "tools/list", {});
    const tools = result?.tools;
    if (!Array.isArray(tools)) {
      throw new Error(
        `tools/list 未返回工具数组：${JSON.stringify(result ?? null).slice(0, 160)}`,
      );
    }
    return tools as MCPTool[];
  }

  /** Call a tool on a server */
  async callTool(serverName: string, toolName: string, args: Record<string, unknown>): Promise<MCPToolResult> {
    const connection = this.connections.get(serverName);
    if (!connection || connection.status !== "connected") {
      return {
        id: `err-${Date.now()}`,
        content: [{ type: "text", text: `Server ${serverName} not connected` }],
        isError: true,
      };
    }

    try {
      const result = await this.sendRequest(serverName, "tools/call", {
        name: toolName,
        arguments: args,
      });
      return {
        id: result.id || `call-${Date.now()}`,
        content: result.content || [],
        isError: result.isError,
      };
    } catch (error: any) {
      return {
        id: `err-${Date.now()}`,
        content: [{ type: "text", text: error.message }],
        isError: true,
      };
    }
  }

  /** Get all tools from all connected servers */
  getAllTools(): Array<MCPTool & { server: string }> {
    const tools: Array<MCPTool & { server: string }> = [];
    for (const [name, connection] of this.connections) {
      if (connection.status === "connected") {
        for (const tool of connection.tools) {
          tools.push({ ...tool, server: name });
        }
      }
    }
    return tools;
  }

  // ========== Internal Methods ==========

  private async connectStdio(config: MCPServerConfig, _connection: MCPConnection): Promise<void> {
    // Use Tauri command to spawn stdio MCP process
    try {
      const { invoke } = (window as any).__TAURI__.core;
      await invoke("mcp_stdio_connect", {
        name: config.name,
        command: config.command,
        args: config.args,
        env: config.env,
      });
    } catch (error: any) {
      throw new Error(`Stdio connection failed: ${error.message}`);
    }
  }

  private async connectHTTP(config: MCPServerConfig, _connection: MCPConnection): Promise<void> {
    if (!config.url) throw new Error("URL required for HTTP transport");
    // 第 84 波：连通性/协议校验统一交给 handshake()（原来这里另发一次 initialize，
    // 与 handshake 重复，而且失败时也只写一个笼统的 error 字符串）。
  }

  private async sendRequest(serverName: string, method: string, params: Record<string, unknown>): Promise<any> {
    const connection = this.connections.get(serverName);
    if (!connection) throw new Error(`Server ${serverName} not found`);

    const config = connection.config;
    const id = ++this.requestId;

    if (config.transport === "http" || config.transport === "sse") {
      if (!config.url) throw new Error("URL required for HTTP transport");

      const response = await fetch(config.url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...config.headers,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id,
          method,
          params,
        }),
        signal: AbortSignal.timeout(config.timeout || 30000),
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }

      const data = await response.json();
      if (data.error) {
        throw new Error(data.error.message || "Request failed");
      }

      return data.result;
    }

    // For stdio, use Tauri command to send request and receive response
    try {
      const { invoke } = (window as any).__TAURI__.core;
      // tools/call 可能运行 DSH cua_run_code（默认上限 600s）；握手/列表等元数据请求
      // 仍用 30s，避免坏服务器把启动拖到十分钟。Rust 侧按 timeoutMs 覆盖原 30s 超时。
      const stdioTimeoutMs = method === "tools/call" ? (config.timeout ?? 30_000) : 30_000;
      const responseStr = await invoke("mcp_stdio_request", {
        name: serverName,
        message: JSON.stringify({
          jsonrpc: "2.0",
          id,
          method,
          params,
        }),
        timeoutMs: stdioTimeoutMs,
      });
      const data = JSON.parse(responseStr);
      if (data.error) {
        throw new Error(data.error.message || "Request failed");
      }
      return data.result ?? data;
    } catch (error: any) {
      throw new Error(`Stdio request failed: ${error.message}`);
    }
  }
}

// ========== MCP Registry ==========
export class MCPRegistry {
  private client: MCPClient;
  private configs: MCPServerConfig[] = [];
  /**
   * 是否**成功**读过一次配置（第 182 波，真机取证）。
   *
   * 为什么不能只看 `configs.length`：未预热时读到的空表与"确实没有服务器"长得一样，
   * 所以需要一个独立的"这次读算不算数"的标记（见 `ensureConfigs`）。
   */
  private configsLoaded = false;

  constructor() {
    this.client = new MCPClient();
    this.loadConfigs();
  }

  /**
   * 启动早期的空读**不许被永久缓存**（第 182 波）。
   *
   * ## 缺陷形态（装机版真机量到）
   *
   * 本类是**惰性单例**，而 `configs` 原本只在构造函数里读一次。可启动早期就有人调它
   * （codegraph / zvec 工具在插件初始化时探测），那一刻存储端口**还没注册**
   * （`bootstrap` 里 `await port.start()` 之后才 `setStoragePort`），于是
   * `getSettingJSON` 走"未预热 ⇒ 返回 fallback"那条路 —— **读到空表并被缓存整个会话**。
   *
   * 真机读数（同一时刻、同一个库）：引擎 `settings.get_all` 有 498 个键**且含**
   * `codem-mcp-servers`；渲染侧 `getConfigs()` 却是 **0 项** ⇒ 面板永远「暂无 MCP 服务器」。
   *
   * ## 自愈
   *
   * 未预热时**只是不把这次读当结论**，下一次 `getConfigs()` / `addServer()` 会重试；
   * 预热完成后同一个实例就能读到真值，**不需要重启应用**。
   */
  private ensureConfigs(): void {
    if (this.configsLoaded) return;
    if (!isSettingsMirrorReady()) return; // 未预热：不把 fallback 当结论，留给下一次
    this.loadConfigs();
  }

  /**
   * Load configs from SQLite.
   *
   * ⚠️ **只有"镜像已就绪"时的读才算数**：`getSettingJSON` 在未预热时静默返回 fallback，
   * 光看返回值分不出"真没有"与"读不到"；所以这里显式问镜像是否就绪，就绪了才认这次读。
   */
  private loadConfigs() {
    try {
      const loaded = getSettingJSON<MCPServerConfig[]>("codem-mcp-servers", []);
      if (!isSettingsMirrorReady()) return;
      this.configs = loaded;
      this.configsLoaded = true;
    } catch (e) { console.warn('[mcp.ts]', e) }
  }

  /**
   * 准备写入：**每次写之前都把磁盘上的真实列表读回来**（第 184 波 F1）。
   *
   * ## 为什么"读过一次"不够（写前重读 + 以磁盘为基准）
   *
   * 改前是 `if (!this.configsLoaded) this.loadConfigs()` —— 成功读过一次之后
   * `this.configs` 就成了唯一真相，而 `saveConfigs()` 又**整表写回**。于是任何
   * **绕过本类的写入方**（zvec-grep 装/卸运行时原来直接读改写 `codem-mcp-servers`）
   * 写进去的条目，会在用户下次在面板里增/删/改任一服务器时被**静默抹掉**（反向亦然：
   * zvec 卸载时的整表写也会抹掉面板刚加的那条）。
   *
   * 第 184 波已把 zvec 收敛到本类（`upsertServer` / `removeServer`），但"唯一写入方"
   * 是一条纪律而不是机制 —— 所以这里**不假设**只有自己在写：每次都重读，
   * 以磁盘为基准做增量，别人的条目原样保留。
   *
   * ## 返回 false = 这次读不算数 ⇒ 调用方**不许写**
   *
   * `getSettingJSON` 在配置面未预热时静默返回 fallback（空表），而空表与"真的没有
   * 服务器"长得一模一样 —— 拿它写回等于**用空表覆盖磁盘上全部服务器**。所以未预热时：
   * 曾经成功读到过真值 ⇒ 用那份快照接着写（真端口的不变量是"注册即预热"）；
   * **从未成功读过 ⇒ 拒绝写入并如实上报**（宁可这次没保存，也不清空用户的服务器）。
   */
  private ensureConfigsForWrite(): boolean {
    if (!isSettingsMirrorReady()) {
      if (this.configsLoaded) return true;
      reportPersistFailure(
        "mcp.ensureConfigsForWrite",
        new Error("配置面尚未预热，读不到真实的 MCP 服务器列表"),
        "MCP 服务器配置本次未保存（配置面就绪后可重试）—— 不拿空表覆盖磁盘上已有的服务器",
      );
      return false;
    }
    try {
      const disk = getSettingJSON<MCPServerConfig[]>("codem-mcp-servers", []);
      if (!Array.isArray(disk)) return false;
      this.configs = disk; // 以磁盘为基准：别人的写入不许被内存里的陈旧快照覆盖
      this.configsLoaded = true;
      return true;
    } catch (e) {
      reportPersistFailure("mcp.ensureConfigsForWrite", e);
      return false;
    }
  }

  /** Save configs to SQLite */
  private saveConfigs() {
    try {
      setSettingJSON("codem-mcp-servers", this.configs);
    } catch (e) { reportPersistFailure("mcp.saveConfigs", e); }
  }

  /**
   * Add a server config.
   *
   * ★ 第 185 波（复审 R1-5）：**同名替换，不再盲目 `push`**。
   *
   * 改前只 `this.configs.push(config)`（无查重），而 `MCPClient.connections` 以 **name**
   * 为键（`:101` 的 `this.connections.set(config.name, …)`）⇒ 同一个名字添加两次就是
   * 「配置两条、连接只有一条」：列表显示两条、实际只有一条连接，
   * `removeServer(name)` 还会一次删两条（列表与实际不符）。
   *
   * 现在走本类**唯一**的"插入或替换"实现 `upsertServer`（不再写第二份同样的逻辑 ——
   * 那正是本仓库最忌讳的两套真相）。同名时留一行 warn，别让"替换"变成静默事件。
   */
  addServer(config: MCPServerConfig) {
    if (this.ensureConfigsForWrite()) {
      if (this.configs.some((c) => c.name === config.name)) {
        console.warn(`[MCP] addServer: "${config.name}" 已存在 ⇒ 按同名替换（不新增重复条目）`);
      }
    }
    this.upsertServer(config);
  }

  /**
   * 幂等注册一个服务器（同名替换）：**第三方能力（zvec-grep / codegraph 等）的唯一写入入口**。
   *
   * 第 184 波 F1：这些能力原来自己 `getSettingJSON` → 改 → `setSettingJSON`（绕开本类），
   * 于是在面板已加载快照的情况下，双方互相整表覆盖 ⇒ 用户已配置的服务器静默消失、
   * 面板也永远看不到第三方写入的那一条（两套真相）。现在它们只调本方法。
   */
  upsertServer(config: MCPServerConfig) {
    if (!this.ensureConfigsForWrite()) return;
    const idx = this.configs.findIndex((c) => c.name === config.name);
    if (idx >= 0) this.configs[idx] = config;
    else this.configs.push(config);
    this.saveConfigs();
  }

  /** Update an existing server config by name */
  updateServer(name: string, config: MCPServerConfig) {
    if (!this.ensureConfigsForWrite()) return;
    const idx = this.configs.findIndex((c) => c.name === name);
    if (idx >= 0) {
      // If name changed, disconnect old and use new
      if (name !== config.name) {
        this.client.disconnect(name);
      }
      this.configs[idx] = config;
      this.saveConfigs();
    }
  }

  /** Remove a server config */
  removeServer(name: string) {
    if (!this.ensureConfigsForWrite()) return;
    this.configs = this.configs.filter((c) => c.name !== name);
    this.saveConfigs();
    this.client.disconnect(name);
  }

  /** Get all configs */
  getConfigs(): MCPServerConfig[] {
    this.ensureConfigs();
    return [...this.configs];
  }

  /** Connect to a specific server */
  async connect(config: MCPServerConfig): Promise<MCPServerStatus> {
    try {
      await this.client.connect(config);
      const connection = this.client.getStatus(config.name);
      return {
        name: config.name,
        connected: connection?.status === "connected",
        tools: connection?.tools || [],
        error: connection?.error,
        lastConnected: connection?.status === "connected" ? Date.now() : undefined,
      };
    } catch (error: any) {
      return {
        name: config.name,
        connected: false,
        tools: [],
        error: error.message,
      };
    }
  }

  /** Disconnect from a server */
  async disconnect(serverName: string): Promise<void> {
    await this.client.disconnect(serverName);
  }

  /**
   * Connect to all configured servers —— **并发**发起，并且**逐条**把结果交给调用方
   * （第 184 波，G8，对标上游 Pi v1.1.0 的同一处修复）。
   *
   * ## 缺陷（改前）
   *
   * 改前是 `for (const config of this.configs) await this.client.connect(config)`：
   * **一条连完才发下一条**。而单次 stdio 请求的超时是 30s（`src-tauri/src/lib.rs`），
   * 一次连接还要做 handshake + `tools/list` 两个往返 ⇒ 一台挂住的服务器会把
   * **它后面所有**服务器一起拖住（累计可达 ~60s）。再叠上界面那半边
   * （`McpManager.handleConnectAll` 等齐了才一次性 `setStatuses`），用户全程看到的是
   * "所有服务器都还是未连接"——既没有进展，也看不出是哪一台在拖后腿。
   *
   * ## 现在
   *
   * 1. 所有服务器**同时**发起（`Promise.all` 各自独立的 async 任务，谁都不等谁）；
   * 2. 每条**一有结果**就 `onResult(status)` —— 调用方据此逐条更新界面上那一行，
   *    不必等齐（面板把"还在连"的那条显示为「连接中…」）；
   * 3. **错误隔离原样保留**：`this.connect()` 自己就把异常收成
   *    `{ connected: false, error }`（第 84 波起如此），这里再兜一层，
   *    所以一条炸了不会掀翻整批，也不会让其他服务器拿不到结果。
   *
   * 第 181 波的代次/丢弃逻辑在 `MCPClient.connect()` 内部（`isStale` / `abandonStaleConnection`），
   * 本方法不碰它：并发发起并不改变"每一次连接各自判自己是否已过期"这件事。
   *
   * @param onResult 可选：每条一有结果就回调一次（**不保证顺序**，与谁先回来一致）
   */
  async connectAll(onResult?: (status: MCPServerStatus) => void): Promise<MCPServerStatus[]> {
    // 快照一份：并发期间若有人增删配置（`addServer` / `removeServer`），本批不跟着变
    const configs = [...this.configs];

    return Promise.all(
      configs.map(async (config) => {
        let status: MCPServerStatus;
        try {
          status = await this.connect(config);
        } catch (error: any) {
          status = {
            name: config.name,
            connected: false,
            tools: [],
            error: error?.message || String(error),
          };
        }
        /**
         * 回调本身**不许掀翻整批**：它是界面那边传进来的（`setState` 之类），
         * 一条回调抛错就等于那一台的结果把其他服务器的结果一起丢掉 —— 与"错误隔离"相反。
         */
        try {
          onResult?.(status);
        } catch (e) {
          console.warn("[mcp.ts] connectAll 的结果回调抛错（已忽略，不影响其他服务器）", e);
        }
        return status;
      }),
    );
  }

  /** Get all available MCP tools */
  getAllTools(): Array<MCPTool & { server: string }> {
    return this.client.getAllTools();
  }

  /** 第 183 波：声明了 `resources` 能力的已连接服务器名 */
  serversWithResources(): string[] {
    return this.client.serversWithResources();
  }

  /** 第 183 波：`resources/list` */
  async listResources(serverName: string): Promise<any[]> {
    return this.client.listResources(serverName);
  }

  /** MCPR-10（第 184 波）：`resources/list` 整页（含 `nextCursor`）—— 只是透传，不改形状 */
  async listResourcesPage(serverName: string, cursor?: string): Promise<{ resources: any[]; nextCursor?: string }> {
    return this.client.listResourcesPage(serverName, cursor);
  }

  /** 第 183 波：`resources/templates/list` */
  async listResourceTemplates(serverName: string): Promise<any[]> {
    return this.client.listResourceTemplates(serverName);
  }

  /** 第 183 波：`resources/read` */
  async readResource(serverName: string, uri: string): Promise<any> {
    return this.client.readResource(serverName, uri);
  }

  /** Call a tool */
  async callTool(serverName: string, toolName: string, args: Record<string, unknown>): Promise<MCPToolResult> {
    return this.client.callTool(serverName, toolName, args);
  }

  /** Get the underlying client */
  getClient(): MCPClient {
    return this.client;
  }
}

// ========== CodeGraph Auto-Detection ==========

/** The MCP server name used for CodeGraph integration */
export const CODEGRAPH_SERVER_NAME = "codegraph";

/** Check if CodeGraph is enabled in settings (default: true) */
export function isCodeGraphEnabled(): boolean {
  try {
    return getSetting("codem-codegraph-enabled") !== "false";
  } catch {
    return true;
  }
}

/** Enable or disable CodeGraph integration */
export function setCodeGraphEnabled(enabled: boolean): void {
  try {
    setSetting("codem-codegraph-enabled", enabled ? "true" : "false");
  } catch (e) { reportPersistFailure("mcp.setCodeGraphEnabled", e); }
}

/** Check if a project has a .codegraph/ directory (graph already built) */
export async function hasCodeGraphIndex(projectPath: string): Promise<boolean> {
  try {
    const { invoke } = (window as any).__TAURI__.core;
    return await invoke("path_exists", { path: `${projectPath}/.codegraph` });
  } catch {
    return false;
  }
}

/** Check if codegraph CLI is available on the system */
export async function isCodeGraphInstalled(): Promise<boolean> {
  try {
    const { invoke } = (window as any).__TAURI__.core;
    const result = await invoke("execute_command", {
      command: "codegraph --version",
      cwd: null,
    });
    // 第 84 波：原来只看 stderr 里有没有 "not recognized"。命令存在但返回非零
    // （例如参数不对、启动器坏了）也算"已安装"，后续 autoDetect 就会去连一个连不上的服务。
    // 退出码是唯一可靠信号：0 = 真的能跑。
    const code = typeof result?.exitCode === "number" ? result.exitCode : (result?.exitCode === null ? 1 : 0);
    if (code !== 0) {
      console.warn(
        `[CodeGraph] codegraph --version 退出码 ${code}：${String(result?.stderr || result?.stdout || "").trim().slice(0, 200)}`,
      );
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Auto-detect CodeGraph in a project and register as MCP server.
 * Called when a project is opened or a chat session starts.
 * Returns true if CodeGraph MCP was connected (or already connected).
 */
export async function autoDetectCodeGraph(
  registry: MCPRegistry,
  projectPath: string
): Promise<boolean> {
  if (!isCodeGraphEnabled()) return false;
  if (!projectPath) return false;

  // Check if .codegraph/ exists in the project
  const hasIndex = await hasCodeGraphIndex(projectPath);
  if (!hasIndex) return false;

  // Check if already connected
  const existing = registry.getClient().getStatus(CODEGRAPH_SERVER_NAME);
  if (existing?.status === "connected") return true;

  // Connect to codegraph MCP server (stdio transport)
  // 命令优先用应用内一键安装记下的启动器绝对路径（codem-codegraph-launcher，
  // 如 %LOCALAPPDATA%\codegraph\current\bin\codegraph.cmd——Rust spawn 对 .cmd
  // 用 cmd.exe /c 包装）；未安装过则回退 PATH 里的 'codegraph'。
  try {
    const { getSetting } = await import("../storage/settings");
    const launcher = getSetting("codem-codegraph-launcher") || "codegraph";
    const status = await registry.connect({
      name: CODEGRAPH_SERVER_NAME,
      transport: "stdio",
      command: launcher,
      args: ["mcp"],
      autoReconnect: true,
    });
    // 第 84 波（假成功）：原来无脑 `return true` —— 即使 connect 把状态标成 error
    // （命令不存在/握手失败/tools/list 被拒），调用方仍以为 CodeGraph 已可用。
    if (!status?.connected) {
      console.warn(
        `[CodeGraph] MCP 未连接成功（${status?.error || "未知原因"}）—— 本次会话不会有 codegraph_* 工具`,
      );
      return false;
    }
    return true;
  } catch (error) {
    console.error("[CodeGraph] Failed to connect MCP server:", error);
    return false;
  }
}

/** Disconnect CodeGraph MCP server (when disabled or project changes) */
export async function disconnectCodeGraph(registry: MCPRegistry): Promise<void> {
  try {
    await registry.disconnect(CODEGRAPH_SERVER_NAME);
  } catch (e) { console.warn('[mcp.ts]', e) }
}

/** Check if CodeGraph MCP tools are currently available */
export function hasCodeGraphTools(registry: MCPRegistry): boolean {
  const tools = registry.getAllTools();
  return tools.some(
    (t) => t.server === CODEGRAPH_SERVER_NAME || t.name.startsWith("codegraph_")
  );
}

// ========== Singleton ==========
let instance: MCPRegistry | null = null;

export function getMCPRegistry(): MCPRegistry {
  if (!instance) {
    instance = new MCPRegistry();
  }
  return instance;
}
