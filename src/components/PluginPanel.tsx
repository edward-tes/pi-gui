import type { ReactNode } from "react";
import { renderMarkdown } from "../lib/markdown";
import type { PluginManifest, PluginPanel } from "../lib/types";

type Props = {
  plugin: PluginManifest;
  panel: PluginPanel | null;
  loading: boolean;
  error: string | null;
  onBack: () => void;
  onRefresh: () => void;
};

/**
 * Renders one plugin's dashboard. A plugin ships `plugin.json` with a `panel`
 * declaration, so each entry in the sidebar maps to its own panel file instead
 * of sharing the chat transcript.
 */
export function PluginPanelView({
  plugin,
  panel,
  loading,
  error,
  onBack,
  onRefresh,
}: Props) {
  let body: ReactNode = null;
  if (panel) {
    if (panel.type === "markdown") {
      body = (
        <div
          className="markdown"
          dangerouslySetInnerHTML={{ __html: renderMarkdown(panel.content) }}
        />
      );
    } else if (panel.type === "json") {
      let pretty = panel.content;
      try {
        pretty = JSON.stringify(JSON.parse(panel.content), null, 2);
      } catch {
        /* keep raw */
      }
      body = <pre className="plugin-pre">{pretty}</pre>;
    } else {
      body = <pre className="plugin-pre">{panel.content}</pre>;
    }
  }

  return (
    <div className="plugin-view">
      <header className="plugin-view-head">
        <button className="plugin-back" onClick={onBack} title="回到对话">
          ← 对话
        </button>
        <span className="plugin-view-icon" aria-hidden>
          {plugin.icon || "▦"}
        </span>
        <div className="plugin-view-title">
          <h2>{plugin.title}</h2>
          <span title={plugin.dir}>
            {plugin.scope === "global" ? "全局" : "项目"} · {plugin.dir}
          </span>
        </div>
        <button className="chip ghost" onClick={onRefresh} disabled={loading}>
          {loading ? "刷新中…" : "刷新"}
        </button>
      </header>

      <div className="plugin-view-body">
        {error && <div className="notice error">{error}</div>}
        {!error && !panel && loading && <div className="plugin-loading">正在读取面板…</div>}
        {!error && !panel && !loading && (
          <div className="plugin-loading">没有可显示的面板内容</div>
        )}
        {!error && body}
      </div>
    </div>
  );
}
