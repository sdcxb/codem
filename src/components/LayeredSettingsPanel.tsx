import { useState, useEffect } from "react";
import {
  getSettingsManager,
  type SettingsSource,
  type SettingsSourceConfig,
} from "../core/settings/settings";
import { useProjectStore } from "../core/store";
import { useLang } from "../core/i18n/lang";
import { Layers, ShieldCheck, FolderUp, Copy } from "lucide-react";

/**
 * 分层设置管理面板。
 *
 * 样式：第 16 波把内联样式收口成 `.layered-*` 具名类（见 src/styles.css），
 * 按钮复用共享 `.panel-btn`，等宽文本复用 `.mono`。
 */

const SOURCE_LABELS_ZH: Record<SettingsSource, string> = {
  cli: "命令行参数",
  policy: "企业策略",
  flag: "功能标志",
  user: "用户全局",
  project: "项目设置",
  local: "本地项目",
  default: "内置默认",
};

const SOURCE_LABELS_EN: Record<SettingsSource, string> = {
  cli: "CLI Args",
  policy: "Enterprise Policy",
  flag: "Feature Flags",
  user: "User Global",
  project: "Project Settings",
  local: "Local Project",
  default: "Built-in Default",
};

const SOURCE_PRIORITY_DESC_ZH: Record<SettingsSource, string> = {
  cli: "最高优先级 — 命令行启动参数",
  policy: "企业管理策略，由组织统一下发",
  flag: "功能标志（GrowthBook 等），远程控制",
  user: "用户全局设置 (~/.codem/settings.json)",
  project: "项目设置 (.codem/settings.json)，团队共享",
  local: "本地项目设置 (.codem/settings.local.json)，不提交",
  default: "内置默认值，最低优先级",
};

const SOURCE_PRIORITY_DESC_EN: Record<SettingsSource, string> = {
  cli: "Highest priority — command line arguments",
  policy: "Enterprise policy, distributed by organization",
  flag: "Feature flags (GrowthBook etc.), remote controlled",
  user: "User global settings (~/.codem/settings.json)",
  project: "Project settings (.codem/settings.json), shared with team",
  local: "Local project settings (.codem/settings.local.json), not committed",
  default: "Built-in defaults, lowest priority",
};

export function LayeredSettingsPanel() {
  const lang = useLang();
  const zh = lang === "zh";
  const { currentProject } = useProjectStore();
  const [sources, setSources] = useState<SettingsSourceConfig[]>([]);
  const [selectedSource, setSelectedSource] = useState<SettingsSource | null>(null);
  const [exportData, setExportData] = useState<string>("");
  const [showExport, setShowExport] = useState(false);

  const refresh = () => {
    const mgr = getSettingsManager(currentProject?.path || ".");
    if (mgr) {
      setSources(mgr.getAllSources());
    }
  };

  /**
   * 装载所有来源（第 45 轮 D-7）。
   *
   * 原实现从不装载：`loadAll()` 全仓零调用，于是来源列表永远"无数据"、
   * 「导出所有设置」永远导出 `{}`（一个直接对用户撒谎的按钮）。
   * 这里在挂载 / 项目变化时真正读一次文件来源（策略来源由 `applyPolicyFromDb` 从 DB 装载），
   * 装载完再 `refresh()`，让页面显示真实数据。
   */
  useEffect(() => {
    let cancelled = false;
    const mgr = getSettingsManager(currentProject?.path || ".");
    if (!mgr) return;
    refresh();
    void mgr.loadAll().then(() => {
      if (!cancelled) refresh();
    });
    return () => {
      cancelled = true;
    };
  }, [currentProject?.path]);

  const mgr = getSettingsManager(currentProject?.path || ".");

  const sortedSources = [...sources].sort((a, b) => b.priority - a.priority);

  const selectedConfig = sources.find(s => s.source === selectedSource);

  const handleExport = async () => {
    if (!mgr) return;
    // D-7：exportSettings 现在是 async（导出前先装载来源），必须 await ——
    // 旧写法拿到的是 Promise，`JSON.stringify(promise)` 会导出 `{}`。
    const data = await mgr.exportSettings();
    refresh();
    setExportData(JSON.stringify(data, null, 2));
    setShowExport(true);
  };

  // 一次算好，避免同一个 getter 在渲染里被反复调用（原代码每处都调了两遍）
  const blockedModels = mgr ? mgr.getBlockedModels() : [];
  const blockedProviders = mgr ? mgr.getBlockedProviders() : [];
  /** 策略来源（DB 的 codem-policy）—— 用于区分"未配置策略"与"策略为空" */
  const policySource = sources.find((s) => s.source === "policy");

  return (
    <div className="layered-panel">
      <div>
        <div className="layered-title">
          <Layers size={16} aria-hidden /> {zh ? "分层设置管理" : "Layered Settings Management"}
        </div>
        <div className="layered-subtitle">
          {zh
            ? "查看设置来源优先级链。高优先级来源覆盖低优先级。当前项目: "
            : "View settings source priority chain. Higher priority overrides lower. Current project: "}
          <span className="layered-path">
            {currentProject?.path || (zh ? "(未选择)" : "(none)")}
          </span>
        </div>
      </div>

      {/* Priority chain visualization */}
      <div className="layered-card">
        <div className="layered-card-title">
          {zh ? "优先级链（从高到低）" : "Priority Chain (high to low)"}
        </div>
        <div className="layered-chain">
          {sortedSources.map((s) => {
            const isActive = selectedSource === s.source;
            return (
              <div
                key={s.source}
                onClick={() => setSelectedSource(isActive ? null : s.source)}
                className={`layered-item${isActive ? " is-active" : ""}`}
              >
                <span className={`layered-priority${s.enabled ? "" : " is-off"}`}>
                  {s.priority}
                </span>
                <div className="layered-item-main">
                  <div className="layered-item-name">
                    {zh ? SOURCE_LABELS_ZH[s.source] : SOURCE_LABELS_EN[s.source]}
                    {!s.enabled && <span className="layered-item-disabled">({zh ? "已禁用" : "disabled"})</span>}
                  </div>
                  <div className="layered-item-desc">
                    {zh ? SOURCE_PRIORITY_DESC_ZH[s.source] : SOURCE_PRIORITY_DESC_EN[s.source]}
                  </div>
                </div>
                {s.path && (
                  <span className="layered-item-path">
                    {s.path}
                  </span>
                )}
                {s.lastLoaded && (
                  <span className="layered-item-note">
                    {zh ? "已加载" : "loaded"}
                  </span>
                )}
                {s.data && Object.keys(s.data).length > 0 && (
                  <span className="layered-item-count">
                    {Object.keys(s.data).length} {zh ? "项" : "keys"}
                  </span>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Selected source detail */}
      {selectedConfig && (
        <div className="layered-card">
          <div className="layered-card-title is-strong">
            {zh ? SOURCE_LABELS_ZH[selectedConfig.source] : SOURCE_LABELS_EN[selectedConfig.source]} — {zh ? "详情" : "Details"}
          </div>

          <div className="layered-detail-grid">
            <div>
              <label className="layered-label">{zh ? "来源" : "Source"}</label>
              <div className="layered-value layered-value--mono">{selectedConfig.source}</div>
            </div>
            <div>
              <label className="layered-label">{zh ? "优先级" : "Priority"}</label>
              <div className="layered-value">{selectedConfig.priority}</div>
            </div>
            <div>
              <label className="layered-label">{zh ? "路径" : "Path"}</label>
              <div className="layered-value layered-value--mono layered-value--muted">{selectedConfig.path || "-"}</div>
            </div>
            <div>
              <label className="layered-label">{zh ? "已加载" : "Last Loaded"}</label>
              <div className="layered-value">
                {selectedConfig.lastLoaded ? new Date(selectedConfig.lastLoaded).toLocaleString() : "-"}
              </div>
            </div>
          </div>

          {selectedConfig.data && Object.keys(selectedConfig.data).length > 0 && (
            <div>
              <label className="layered-label">{zh ? "数据" : "Data"}</label>
              <pre className="layered-pre">
                {JSON.stringify(selectedConfig.data, null, 2)}
              </pre>
            </div>
          )}

          {(!selectedConfig.data || Object.keys(selectedConfig.data).length === 0) && (
            <div className="empty-hint is-compact">
              {selectedConfig.loadError
                ? (zh ? `无数据（读取失败：${selectedConfig.loadError}）` : `No data (read failed: ${selectedConfig.loadError})`)
                : selectedConfig.path
                  ? (zh ? "无数据（文件不存在或为空）" : "No data (file missing or empty)")
                  : (zh ? "无数据（该来源不来自磁盘文件）" : "No data (this source is not file-backed)")}
            </div>
          )}
        </div>
      )}

      {/* Policy info */}
      {mgr && (
        <div className="layered-card">
          <div className="layered-card-title">
            <ShieldCheck size={16} aria-hidden /> {zh ? "策略限制" : "Policy Restrictions"}
          </div>
          {/*
            D-7：策略来源是 DB 的 `codem-policy` 键（不是磁盘文件，也没有默认内容）。
            读不到时必须**说清"没有策略"而不是暗示"策略为空"** —— 旧的恒定 `❌ 否 / None`
            既骗用户也骗审计（看起来像"检查过了，没有限制"）。
          */}
          {policySource?.loadError ? (
            <div className="empty-hint is-compact">
              {zh ? `策略读取失败：${policySource.loadError}` : `Policy read failed: ${policySource.loadError}`}
            </div>
          ) : !policySource?.data || Object.keys(policySource.data).length === 0 ? (
            <div className="empty-hint is-compact">
              {zh
                ? "未配置组织策略（DB 键 codem-policy 不存在）—— 以下限制不适用，不代表已检查通过"
                : "No organization policy configured (DB key codem-policy absent) — restrictions below do not apply"}
            </div>
          ) : (
          <div className="layered-policy">
            <div>
              <span className="layered-policy-key">{zh ? "绕过权限禁用" : "Bypass disabled"}: </span>
              <span className={`layered-policy-value ${mgr.isBypassDisabled() ? "is-bad" : "is-ok"}`}>
                {mgr.isBypassDisabled() ? "✓ " + (zh ? "是" : "Yes") : "✗ " + (zh ? "否" : "No")}
              </span>
            </div>
            <div>
              <span className="layered-policy-key">{zh ? "屏蔽模型" : "Blocked models"}: </span>
              <span className={`layered-policy-value ${blockedModels.length > 0 ? "is-warn" : "is-ok"}`}>
                {blockedModels.length > 0 ? blockedModels.join(", ") : (zh ? "无" : "None")}
              </span>
            </div>
            <div>
              <span className="layered-policy-key">{zh ? "屏蔽供应商" : "Blocked providers"}: </span>
              <span className={`layered-policy-value ${blockedProviders.length > 0 ? "is-warn" : "is-ok"}`}>
                {blockedProviders.length > 0 ? blockedProviders.join(", ") : (zh ? "无" : "None")}
              </span>
            </div>
          </div>
          )}
        </div>
      )}

      {/* Export */}
      <div className="layered-actions">
        <button onClick={handleExport} className="panel-btn">
          <FolderUp size={16} aria-hidden /> {zh ? "导出所有设置" : "Export All Settings"}
        </button>
        {showExport && (
          <button onClick={() => { navigator.clipboard?.writeText(exportData); }} className="panel-btn">
            <Copy size={16} aria-hidden /> {zh ? "复制到剪贴板" : "Copy to Clipboard"}
          </button>
        )}
      </div>

      {showExport && (
        <pre className="layered-pre layered-pre--export">
          {exportData}
        </pre>
      )}
    </div>
  );
}
