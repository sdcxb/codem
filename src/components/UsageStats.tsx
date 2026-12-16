import { useState, useEffect, useMemo } from "react";
import { getCostTracker, type UsageRecord } from "../core/llm/cost-tracker";
import { usageKindLabel } from "../core/llm/usage-label";
import { beginSettingsWriteProbe, flushSettingsWrites } from "../core/storage/settings";
import { formatCacheHitPercent } from "../core/llm/cache-percent";
import { TokenActivityGrid, UsageChart } from "./UsageVisuals";
// O-40：可视化取数窗口必须与「本地日历日格子」同口径 ⇒ 走唯一实现（不再自己 `now - i * 24h`）
import { localDayWindows } from "../core/time/local-time";
import { Activity, BarChart3, Wrench, ClipboardList, Calendar, CheckCircle, Infinity as InfinityIcon } from "lucide-react";
import { PanelIcons, ActionIcons } from "../core/icons/icon-map";
import { ConversationOverview } from "./ConversationOverview";
import { useProjectStore } from "../core/store";

interface UsageStatsProps {
  onClose: () => void;
}

/** 追踪器里的限额形状 */
type CostLimits = ReturnType<typeof getCostTracker.prototype.getLimits>;

/**
 * 限额草稿：允许 `null`。
 *
 * 第 45 轮 D-12：清空输入框表示"不限"，而 `undefined` **不能**表达这件事 ——
 * `setLimits` 是 `{...this.config.limits, ...limits}` 合并后 `JSON.stringify` 落库，
 * 而 `JSON.stringify` 会丢掉值为 `undefined` 的自有属性：于是"清空每会话限额"落库后
 * 只剩 `perDay`，重启时又与默认值 merge → **默认上限复活**（`agentic-loop` 据此停止运行）。
 * 用显式哨兵 `null` 落库（JSON 保留键），消费方本来就是真值判断（`if (limits.perSession)`），
 * 所以 `null` 的语义正好是"不限"。
 */
type LimitDraft = { [K in keyof CostLimits]?: CostLimits[K] | null };

/** 输入框文本 → 限额值：空串 = 不限（null 哨兵）；非法输入也按"不限"处理（消费方按真值判断） */
function parseLimitInput(raw: string): number | null {
  const trimmed = (raw ?? "").trim();
  if (trimmed === "") return null;
  const n = Number.parseFloat(trimmed);
  return Number.isFinite(n) ? n : null;
}

/**
 * 按模型 / 供应商的每日限额编辑区。
 * 只承载编辑（名称 + 美元上限）；真正的判定在 CostTracker.getBudgetExceeded，
 * 并在 AgenticLoop 每轮请求前统一执行。
 */
function BudgetMapEditor({
  title,
  hint,
  namePlaceholder,
  value,
  onChange,
  testId,
}: {
  title: string;
  hint: string;
  namePlaceholder: string;
  value: Record<string, number | null> | undefined;
  onChange: (next: Record<string, number | null>) => void;
  testId: string;
}) {
  const [draftName, setDraftName] = useState("");
  const [draftLimit, setDraftLimit] = useState("");
  const map = value ?? {};
  const entries = Object.entries(map);
  const add = () => {
    const name = draftName.trim();
    const limit = parseLimitInput(draftLimit);
    if (!name || limit === null) return;
    onChange({ ...map, [name]: limit });
    setDraftName("");
    setDraftLimit("");
  };
  return (
    <div className="usage-stat-card usage-stat-card--limit" data-testid={testId}>
      <div className="usage-stat-label usage-limit-label">{title}</div>
      <div className="usage-limit-note">{hint}</div>
      {entries.map(([name, limit]) => (
        <div className="usage-limit-input-row" key={name}>
          <span className="usage-limit-unit">{name}</span>
          <span className="usage-limit-currency">$</span>
          <input
            type="number"
            step="0.5"
            min="0"
            value={limit ?? ""}
            onChange={(e) => onChange({ ...map, [name]: parseLimitInput(e.target.value) })}
            className="usage-limit-input"
            aria-label={`${title} ${name}`}
          />
          <button
            type="button"
            className="sp-btn sp-btn--sm sp-btn--secondary"
            onClick={() => {
              const next = { ...map };
              delete next[name];
              onChange(next);
            }}
            aria-label={`删除 ${title} ${name}`}
          >
            删除
          </button>
        </div>
      ))}
      <div className="usage-limit-input-row">
        <input
          type="text"
          value={draftName}
          onChange={(e) => setDraftName(e.target.value)}
          placeholder={namePlaceholder}
          className="usage-limit-input"
          aria-label={`${title} 名称`}
        />
        <span className="usage-limit-currency">$</span>
        <input
          type="number"
          step="0.5"
          min="0"
          value={draftLimit}
          onChange={(e) => setDraftLimit(e.target.value)}
          placeholder="每日上限"
          className="usage-limit-input"
          aria-label={`${title} 限额`}
        />
        <button type="button" className="sp-btn sp-btn--sm sp-btn--secondary" onClick={add}>
          添加
        </button>
      </div>
    </div>
  );
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.floor(ms / 60000)}分${Math.floor((ms % 60000) / 1000)}秒`;
}

function formatTime(timestamp: number): string {
  return new Date(timestamp).toLocaleString("zh-CN");
}

/** 标签页里的可视化天数（取数窗口与格子数必须同源，见 `loadStats`） */
const VIZ_DAYS = 28;
/** 历史页回看天数（**经过时长**口径：滚动 7 × 24 小时，不是本地日历日分格） */
const HISTORY_LOOKBACK_DAYS = 7;

export function UsageStats({ onClose }: UsageStatsProps) {
  const CloseIcon = ActionIcons.close;
  const UsageIcon = PanelIcons.usage;
  const { currentSession } = useProjectStore();
  const [stats, setStats] = useState<ReturnType<typeof getCostTracker.prototype.getStats> | null>(null);
  const [costByModel, setCostByModel] = useState<Record<string, number>>({});
  /** 按模型的缓存累加（`getCacheByModel`；与费用不同，它来自不裁剪的会话累计） */
  const [cacheByModel, setCacheByModel] = useState<
    Record<string, { cacheReadTokens: number; cacheWriteTokens: number; cacheReported: boolean }>
  >({});
  const [records, setRecords] = useState<UsageRecord[]>([]);
  const [activeTab, setActiveTab] = useState<"overview" | "models" | "history" | "limits">("overview");
  const [limits, setLimits] = useState<LimitDraft | null>(null);
  const [savingLimits, setSavingLimits] = useState(false);
  /** 限额保存结果（D-21）：只有确认落库才显示"已保存"，否则如实显示未确认 */
  const [limitsSaveState, setLimitsSaveState] = useState<"idle" | "saved" | "failed">("idle");
  /** 保存限额抛异常时的具体原因（修前这里是 `finally` 缺席的裸 async：reject 后卡在「保存中…」） */
  const [limitsSaveError, setLimitsSaveError] = useState("");
  const [vizRecords, setVizRecords] = useState<UsageRecord[]>([]);

  useEffect(() => {
    loadStats();
  }, []);

  const loadStats = () => {
    const tracker = getCostTracker();
    setStats(tracker.getStats());
    setCostByModel(tracker.getCostByModel());
    setCacheByModel(tracker.getCacheByModel());
    setLimits(tracker.getLimits());
    /*
     * 历史页：**滚动 7 × 24 小时**内的最近 50 条 —— 这是「多久以前」的口径（一张按时间倒序的
     * 清单，没有「按本地日历日分格」），所以这里保留时长常量，并**逐条登记**在判据
     * `TIME-DST-4` 的例外表里（理由写明是「经过时长」而不是「日历日」）。
     */
    const sevenDaysAgo = Date.now() - HISTORY_LOOKBACK_DAYS * 24 * 60 * 60 * 1000;
    setRecords(tracker.getRecordsInRange(sevenDaysAgo, Date.now()).slice(-50).reverse());
    /*
     * 可视化取数（热力图 28 格 / 柱状图 7 格）：窗口必须与**本地日历日格子**同一处实现 ——
     * 否则「D 天前的本地 00:00」可能落在取数窗口之外（DST 跳变日差 1 小时）⇒ 取最旧那一格的起点。
     */
    const vizFrom = localDayWindows(VIZ_DAYS, Date.now())[0]?.start ?? Date.now();
    setVizRecords(tracker.getRecordsInRange(vizFrom, Date.now()));
  };

  // 缓存命中聚合（近 7 天 50 条内 provider 上报了 cache 的调用；未上报不显示）
  const cacheAgg = useMemo(() => {
    const reportable = records.filter(
      (r) => typeof r.cacheReadTokens === "number" && r.inputTokens > 0,
    );
    if (reportable.length === 0) return null;
    const hit = reportable.reduce((s, r) => s + (r.cacheReadTokens ?? 0), 0);
    const input = reportable.reduce((s, r) => s + r.inputTokens, 0);
    const pct = formatCacheHitPercent(hit, input, 1);
    if (pct === null) return null;
    return { pct, hit, input, calls: reportable.length };
  }, [records]);

  if (!stats) return null;

  const maxModelCost = Math.max(...Object.values(costByModel), 1);

  return (
    <div className="usage-stats">
      <div className="usage-stats-header">
        <div className="usage-stats-title">
          <span className="usage-stats-icon"><UsageIcon size={16} /></span>
          <span>用量统计</span>
        </div>
        {/* 纯图标按钮 ⇒ 必须有可访问名（只加属性，不动布局与样式） */}
        <button
          className="usage-stats-close"
          aria-label="关闭用量统计 / Close usage stats"
          onClick={onClose}
        ><CloseIcon size={16} /></button>
      </div>

      <div className="usage-tabs">
        {(["overview", "models", "history", "limits"] as const).map((tab) => (
          <button
            key={tab}
            className={`usage-tab ${activeTab === tab ? "active" : ""}`}
            onClick={() => setActiveTab(tab)}
          >
            {tab === "overview" ? "概览" : tab === "models" ? "模型" : tab === "history" ? "历史" : "限额"}
          </button>
        ))}
      </div>

      <div className="usage-content">
        {activeTab === "overview" && (
          <div className="usage-overview">
            {/* Conversation Overview */}
            <div className="usage-viz-section">
              <div className="usage-viz-section-header">
                <span className="usage-viz-section-title"><UsageIcon size={16} /> 对话概览</span>
              </div>
              <ConversationOverview sessionId={currentSession?.id} showCostBar={true} />
            </div>

            {/* Stat cards */}
            <div className="usage-stat-card">
              <span className="usage-stat-label">总费用</span>
              <span className="usage-stat-value">${stats.totalCost.toFixed(4)}</span>
            </div>
            {/*
              * ★ 第 184 波（G4）：**费用未知**的调用必须让用户看见。
              *
              * 为什么：表外模型（动态拉到、内置价目表里没有的）成本只能记 0，
              * 于是「总费用」会**系统性偏低**，而按金额判定的会话/每日上限在这些调用上
              * **不可能触发**。只显示一个更小的数字等于骗人 —— 这里如实说明它少算了多少次。
              */}
            {stats.uncostedCalls > 0 && (
              <div className="usage-stat-card is-advisory" data-testid="usage-uncosted-hint">
                <span className="usage-stat-label">费用未知的调用</span>
                <span className="usage-stat-value">{stats.uncostedCalls} 次</span>
                {/*
                  第 185 波：说明做成**值 span 的兄弟**（而不是嵌在里面）——
                  这样它继承卡片的常规字重，CSS 里就不必写死 `font-weight`
                  （写死会顶破 LIT 写死值棘轮）。
                */}
                <span className="usage-stat-note">
                  （累计计数，含已超出历史窗口的调用；这些模型没有价目，上面的金额少算了它们；按金额的成本上限可能未生效）
                </span>
              </div>
            )}
            <div className="usage-stat-card">
              <span className="usage-stat-label">今日费用</span>
              <span className="usage-stat-value today">${stats.todayCost.toFixed(4)}</span>
            </div>
            <div className="usage-stat-card">
              <span className="usage-stat-label">总调用次数</span>
              <span className="usage-stat-value">{stats.totalRecords}</span>
            </div>
            <div className="usage-stat-card">
              <span className="usage-stat-label">总会话数</span>
              <span className="usage-stat-value">{stats.totalSessions}</span>
            </div>
            {cacheAgg && (
              <div className="usage-stat-card" title={`缓存读 ${cacheAgg.hit.toLocaleString()} / 输入 ${cacheAgg.input.toLocaleString()}（近 7 天 ${cacheAgg.calls} 次上报调用）`}>
                <span className="usage-stat-label">缓存命中率</span>
                <span className="usage-stat-value is-success">{cacheAgg.pct}%</span>
              </div>
            )}
            {/*
              C03 可观测性：缓存读 / 写**累计值**。
              未上报时显示「未上报」而不是 0 —— 0 只在 provider 明确报过 0 时才是事实。
            */}
            <div className="usage-stat-card" data-testid="usage-cache-tokens">
              <span className="usage-stat-label">缓存读 / 写</span>
              <span className="usage-stat-value">
                {stats.cacheReported
                  ? `${stats.cacheReadTokens.toLocaleString()} / ${stats.cacheWriteTokens.toLocaleString()}`
                  : "provider 未上报"}
              </span>
            </div>
            <div className="usage-stat-card">
              <span className="usage-stat-label">输入 Tokens</span>
              <span className="usage-stat-value">{stats.totalInputTokens.toLocaleString()}</span>
            </div>
            <div className="usage-stat-card">
              <span className="usage-stat-label">输出 Tokens</span>
              <span className="usage-stat-value">{stats.totalOutputTokens.toLocaleString()}</span>
            </div>
            <div className="usage-stat-card" data-testid="usage-reasoning-tokens">
              <span className="usage-stat-label">推理 Tokens（含在输出内）</span>
              <span className="usage-stat-value">{(stats.totalReasoningTokens ?? 0).toLocaleString()}</span>
            </div>
            <div className="usage-stat-card">
              <span className="usage-stat-label">平均耗时</span>
              <span className="usage-stat-value">{formatDuration(stats.averageDuration)}</span>
            </div>
            <div className="usage-stat-card">
              <span className="usage-stat-label">平均费用</span>
              <span className="usage-stat-value">${stats.averageCostPerCall.toFixed(6)}</span>
            </div>

            {/* Token Activity Heatmap */}
            <div className="usage-viz-section">
              <div className="usage-viz-section-header">
                <Activity size={16} />
                <span>Token 活跃度（近 28 天）</span>
              </div>
              <TokenActivityGrid records={vizRecords} days={VIZ_DAYS} />
            </div>

            {/* Daily Usage Chart */}
            <div className="usage-viz-section">
              <div className="usage-viz-section-header">
                <UsageIcon size={16} />
                <span>每日用量趋势（近 7 天）</span>
              </div>
              <UsageChart records={vizRecords} days={7} />
            </div>
          </div>
        )}

        {activeTab === "models" && (
          <div className="usage-models">
            {Object.entries(costByModel).length === 0 && (
              <div className="empty-hint">暂无数据</div>
            )}
            {Object.entries(costByModel)
              .sort((a, b) => b[1] - a[1])
              .map(([model, cost]) => (
                <div key={model} className="usage-model-item">
                  <div className="usage-model-header">
                    <span className="usage-model-name">{model}</span>
                    <span className="usage-model-cost">${cost.toFixed(4)}</span>
                  </div>
                  {cacheByModel[model]?.cacheReported && (
                    <div className="usage-stat-note" data-testid="usage-model-cache">
                      缓存读 {cacheByModel[model].cacheReadTokens.toLocaleString()} / 写{" "}
                      {cacheByModel[model].cacheWriteTokens.toLocaleString()}
                    </div>
                  )}
                  <div className="usage-model-bar">
                    <div
                      className="usage-model-fill"
                      style={{ width: `${(cost / maxModelCost) * 100}%` }}
                    />
                  </div>
                </div>
              ))}
          </div>
        )}

        {activeTab === "history" && (
          <div className="usage-history">
            {records.length === 0 && (
              <div className="empty-hint">暂无记录</div>
            )}
            {records.map((record) => (
              <div key={record.id} className={`usage-record ${record.success ? "" : "error"}`}>
                <div className="usage-record-header">
                  <span className="usage-record-model">
                    {record.model}
                    {usageKindLabel(record.kind) && (
                      <span className="usage-record-kind">{usageKindLabel(record.kind)}</span>
                    )}
                  </span>
                  <span className="usage-record-cost">${record.cost.toFixed(6)}</span>
                </div>
                <div className="usage-record-meta">
                  <span>{formatTime(record.timestamp)}</span>
                  <span>{record.inputTokens}→{record.outputTokens} tokens</span>
                  {record.reasoningTokens !== undefined && (
                    <span>推理 {record.reasoningTokens.toLocaleString()}</span>
                  )}
                  <span>{formatDuration(record.duration)}</span>
                  {record.toolCalls > 0 && <span className="usage-record-tools"><Wrench size={16} /> {record.toolCalls}</span>}
                </div>
                {record.error && (
                  <div className="usage-record-error">{record.error}</div>
                )}
              </div>
            ))}
          </div>
        )}

        {activeTab === "limits" && limits && (
          <div className="usage-limits">
            <div className="usage-limits-hint">
              默认全部不限。填写的限额会在下一轮模型请求前检查；达到后当前 Agent 循环停止。
              按模型/供应商的限额使用今日累计，名称支持 modelId 或 provider/modelId。
            </div>

            {/* Per-session limit */}
            <div className="usage-stat-card usage-stat-card--limit">
              <div className="usage-limit-row">
                <span className="usage-stat-label usage-limit-label"><ClipboardList size={16} /> 每会话限额</span>
                <span className="usage-limit-used">
                  {stats.todayCost > 0 ? `今日累计 $${stats.todayCost.toFixed(4)}` : ""}
                </span>
              </div>
              <div className="usage-limit-input-row">
                <span className="usage-limit-currency">$</span>
                <input
                  type="number"
                  step="0.5"
                  min="0"
                  value={limits.perSession ?? ""}
                  onChange={(e) => setLimits({ ...limits, perSession: parseLimitInput(e.target.value) })}
                  placeholder="不限"
                  className="usage-limit-input"
                />
                <span className="usage-limit-unit">USD</span>
              </div>
              <div className="usage-limit-note">单次对话最高费用，默认不限</div>
            </div>

            {/* Per-day limit */}
            <div className="usage-stat-card usage-stat-card--limit">
              <div className="usage-limit-row">
                <span className="usage-stat-label usage-limit-label"><Calendar size={16} /> 每日限额</span>
                <span className="usage-limit-used">
                  {stats.todayCost > 0 ? `今日累计 $${stats.todayCost.toFixed(4)}` : ""}
                </span>
              </div>
              <div className="usage-limit-input-row">
                <span className="usage-limit-currency">$</span>
                <input
                  type="number"
                  step="1"
                  min="0"
                  value={limits.perDay ?? ""}
                  onChange={(e) => setLimits({ ...limits, perDay: parseLimitInput(e.target.value) })}
                  placeholder="不限"
                  className="usage-limit-input"
                />
                <span className="usage-limit-unit">USD</span>
              </div>
              <div className="usage-limit-note">每天累计最高费用，默认不限</div>
            </div>

            {/* Total limit */}
            <div className="usage-stat-card usage-stat-card--limit">
              <div className="usage-limit-row">
                <span className="usage-stat-label usage-limit-label"><InfinityIcon size={16} /> 总限额</span>
                <span className="usage-limit-used">
                  已用 $${stats.totalCost.toFixed(4)}
                </span>
              </div>
              <div className="usage-limit-input-row">
                <span className="usage-limit-currency">$</span>
                <input
                  type="number"
                  step="1"
                  min="0"
                  value={limits.total ?? ""}
                  onChange={(e) => setLimits({ ...limits, total: parseLimitInput(e.target.value) })}
                  placeholder="不限"
                  className="usage-limit-input"
                />
                <span className="usage-limit-unit">USD</span>
              </div>
              <div className="usage-limit-note">所有时间的总费用上限，默认不限</div>
            </div>

            <BudgetMapEditor
              title="按模型每日限额"
              hint="只限制指定模型（可填 modelId 或 provider/modelId）的今日累计费用。"
              namePlaceholder="模型 ID"
              value={limits.perModelDaily}
              onChange={(perModelDaily) => setLimits({ ...limits, perModelDaily })}
              testId="usage-model-daily-limits"
            />
            <BudgetMapEditor
              title="按供应商每日限额"
              hint="按 provider（如 aicodewith、deepseek）限制今日累计费用。"
              namePlaceholder="供应商 ID"
              value={limits.perProviderDaily}
              onChange={(perProviderDaily) => setLimits({ ...limits, perProviderDaily })}
              testId="usage-provider-daily-limits"
            />

            {/* Usage progress bars */}
            <div className="usage-progress-block">
              {limits.perDay && stats.todayCost > 0 && (
                <div>
                  <div className="usage-progress-head">
                    <span>每日用量</span>
                    <span>${stats.todayCost.toFixed(2)} / ${limits.perDay?.toFixed(2) ?? "∞"}</span>
                  </div>
                  <div className="usage-progress-track">
                    <div
                      className={`usage-progress-fill${limits.perDay && stats.todayCost / limits.perDay > 0.8 ? " is-over" : ""}`}
                      style={{ width: `${limits.perDay ? Math.min(100, (stats.todayCost / limits.perDay) * 100) : 0}%` }}
                    />
                  </div>
                </div>
              )}
              {limits.total && (
                <div>
                  <div className="usage-progress-head">
                    <span>总用量</span>
                    <span>${stats.totalCost.toFixed(2)} / ${limits.total.toFixed(2)}</span>
                  </div>
                  <div className="usage-progress-track">
                    <div
                      className={`usage-progress-fill${stats.totalCost / limits.total > 0.8 ? " is-over" : ""}`}
                      style={{ width: `${Math.min(100, (stats.totalCost / limits.total) * 100)}%` }}
                    />
                  </div>
                </div>
              )}
            </div>

            {/* Save button */}
            <button
              onClick={async () => {
                /**
                 * D-21：`setLimits` 是"内存即时生效 + 异步落库"（`setSettingJSON` 返回 void），
                 * 所以"已保存"不能无条件显示 —— 先记失败水位，等写队列排空后再决定显示什么。
                 *
                 * 每一步都在 try 里：`getCostTracker` / `setLimits` / 写队列确认任一环抛异常，
                 * 都要**先解除忙态**（否则按钮永远停在「保存中…」）并给出具体原因。
                 */
                setSavingLimits(true);
                setLimitsSaveError("");
                setLimitsSaveState("idle");
                try {
                  const tracker = getCostTracker();
                  const probe = beginSettingsWriteProbe();
                  // `null` 是刻意的哨兵（见 LimitDraft 的说明）：消费方按真值判断，null = 不限
                  tracker.setLimits(limits as unknown as CostLimits);
                  const report = await flushSettingsWrites(probe, 1500);
                  setLimitsSaveState(report.settled ? "saved" : "failed");
                  if (report.settled) {
                    setTimeout(() => setLimitsSaveState("idle"), 2000);
                  }
                } catch (e) {
                  setLimitsSaveState("idle");
                  setLimitsSaveError(
                    `保存限额失败：${e instanceof Error ? e.message : String(e)}。限额可能没有生效，请重试。`,
                  );
                } finally {
                  setSavingLimits(false);
                }
              }}
              className="usage-save-btn"
            >
              {savingLimits
                ? <span className="usage-saved">保存中…</span>
                : limitsSaveState === "saved"
                  ? <span className="usage-saved"><CheckCircle size={16} /> 已保存</span>
                  : limitsSaveState === "failed"
                    ? <span className="usage-saved">未确认保存（未落库）</span>
                    : "保存限额"}
            </button>
            {limitsSaveError && (
              <div className="usage-record-error" role="alert" data-testid="usage-limits-error">
                {limitsSaveError}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
