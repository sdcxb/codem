import { Eye, EyeOff } from "lucide-react";
import { WEILAIAPI_CHANNELS } from "../core/llm/weilaiapi-catalog";

/**
 * Weilai API is one provider group with several provider-scoped key slots.
 * The backend still stores one sealed key per channel id, but the settings
 * UI is a single pane: one shared Base URL, one refresh action and one save
 * action. Each channel only needs its own key row.
 */
export interface WeilaiProviderEntry {
  id: string;
  apiKey: string;
  baseUrl: string;
}

interface WeilaiApiSettingsGroupProps {
  providers: WeilaiProviderEntry[];
  lang: string;
  showKeys: Record<string, boolean>;
  dynamicModels: Record<string, Array<{ id: string }>>;
  refreshingModels: Record<string, boolean>;
  refreshStatus: Record<string, string>;
  onUpdateApiKey: (id: string, apiKey: string) => void;
  onToggleShowKey: (id: string) => void;
  onUpdateSharedBaseUrl: (baseUrl: string) => void;
  onRefreshAll: () => void | Promise<void>;
  onSaveAndRefreshAll: () => void | Promise<void>;
}

function channelLabel(channelId: string, fallback: string): string {
  if (channelId === "weilaiapi") return "OpenAI";
  return fallback.replace(/^Weilai API\s*·\s*/, "") || channelId;
}

export function WeilaiApiSettingsGroup({
  providers,
  lang,
  showKeys,
  dynamicModels,
  refreshingModels,
  refreshStatus,
  onUpdateApiKey,
  onToggleShowKey,
  onUpdateSharedBaseUrl,
  onRefreshAll,
  onSaveAndRefreshAll,
}: WeilaiApiSettingsGroupProps) {
  const zh = lang === "zh";
  const providerById = new Map(providers.map((provider) => [provider.id, provider]));
  const channels = WEILAIAPI_CHANNELS.map((channel) => ({
    id: channel.id,
    label: channelLabel(channel.id, channel.label),
    provider: providerById.get(channel.id),
  }));
  const configuredCount = channels.filter((channel) => channel.provider?.apiKey?.trim()).length;
  const sharedBaseUrl = providerById.get("weilaiapi")?.baseUrl
    || channels.find((channel) => channel.provider)?.provider?.baseUrl
    || "https://weilaiapi.xyz/v1";
  const busy = channels.some((channel) => refreshingModels[channel.id]);

  const statuses = channels
    .map((channel) => {
      if (!channel.provider) return undefined;
      // Keep the settings status consistent with the selector: cache presence is
      // not configuration once this provider-scoped key has been cleared.
      if (!channel.provider.apiKey?.trim()) return undefined;
      if (refreshingModels[channel.id]) return `${channel.label}：${zh ? "获取中…" : "loading…"}`;
      const status = refreshStatus[channel.id];
      if (status) return `${channel.label}：${status}`;
      const count = dynamicModels[channel.id]?.length ?? 0;
      return count > 0
        ? `${channel.label}：✓ ${zh ? `${count} 个动态模型` : `${count} models`}`
        : undefined;
    })
    .filter((value): value is string => Boolean(value));

  return (
    <div className="provider-group weilai-provider-group" data-testid="weilai-api-settings">
      <div className="provider-header">
        <span className="provider-name">Weilai API</span>
        <span className={configuredCount > 0 ? "provider-status" : "sp-hint"}>
          {configuredCount > 0
            ? `✓ ${zh ? `${configuredCount}/${channels.length} 已配置` : `${configuredCount}/${channels.length} configured`}`
            : (zh ? "未配置" : "Not configured")}
        </span>
      </div>

      <div className="sp-hint">
        {zh
          ? "一个 Weilai API 配置窗格：每个服务商 Key 只对所属分组生效，可只填其中几项。"
          : "One Weilai API pane: each provider-scoped key only works for its own group; fill any subset."}
      </div>

      <div className="setting-group setting-group--wide">
        <label>Base URL</label>
        <input
          type="text"
          value={sharedBaseUrl}
          onChange={(event) => onUpdateSharedBaseUrl(event.target.value)}
          aria-label={zh ? "Weilai API Base URL（全部分组共用）" : "Weilai API Base URL (shared by all groups)"}
        />
      </div>

      <div className="weilai-key-list">
        {channels.map((channel) => {
          const provider = channel.provider;
          if (!provider) return null;
          const inputId = `weilai-key-input-${channel.id}`;
          return (
            <div className="weilai-key-row" key={channel.id} data-testid={`weilai-key-row-${channel.id}`}>
              <label className="weilai-key-label" htmlFor={inputId}>{channel.label}</label>
              <div className="api-key-input">
                <input
                  id={inputId}
                  type={showKeys[provider.id] ? "text" : "password"}
                  value={provider.apiKey}
                  onChange={(event) => onUpdateApiKey(provider.id, event.target.value)}
                  placeholder={zh ? `输入 Weilai API · ${channel.label} API Key` : `Enter Weilai API · ${channel.label} API key`}
                />
                <button
                  type="button"
                  className="api-key-toggle"
                  onClick={() => onToggleShowKey(provider.id)}
                  title={showKeys[provider.id] ? (zh ? "隐藏" : "Hide") : (zh ? "显示" : "Show")}
                  aria-label={showKeys[provider.id] ? (zh ? `隐藏 ${channel.label} API Key` : `Hide ${channel.label} API key`) : (zh ? `显示 ${channel.label} API Key` : `Show ${channel.label} API key`)}
                >
                  {showKeys[provider.id] ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </div>
          );
        })}
      </div>

      <div className="setting-group sp-row sp-row--wrap">
        <button
          type="button"
          onClick={() => void onRefreshAll()}
          disabled={busy}
          className={`sp-btn sp-btn--sm ${busy ? "sp-btn--busy" : "sp-btn--primary"}`}
        >
          {busy ? (zh ? "获取中..." : "Loading...") : (zh ? "刷新模型列表" : "Refresh models")}
        </button>
        <button
          type="button"
          onClick={() => void onSaveAndRefreshAll()}
          disabled={busy}
          className="sp-btn sp-btn--sm sp-btn--primary sp-btn--spaced"
        >
          {zh ? "保存并刷新模型" : "Save & refresh models"}
        </button>
      </div>

      {statuses.length > 0 && (
        <div className="weilai-key-statuses" role="status">
          {statuses.map((status) => <span key={status}>{status}</span>)}
        </div>
      )}
    </div>
  );
}
