import { useState } from "react";
import type { ExtensionInfo, PluginDraft, PluginManifest } from "../lib/types";

type Props = {
  extensions: ExtensionInfo[];
  plugins: PluginManifest[];
  globalDir?: string | null;
  projectDir?: string | null;
  busy: boolean;
  onReveal: (path: string) => void;
  onRefresh: () => void;
  onReload: () => void;
  onCreate: (draft: PluginDraft) => void;
  onOpenPlugin: (plugin: PluginManifest) => void;
  onClose: () => void;
};

/**
 * Plugin management surface. Creation is a UI flow: a full-width "新建插件"
 * button opens a small form (name / scope / description), and submitting it
 * switches the composer into creator mode. The installed list is secondary.
 */
export function ExtensionsPanel({
  extensions,
  plugins,
  globalDir,
  projectDir,
  busy,
  onReveal,
  onRefresh,
  onReload,
  onCreate,
  onOpenPlugin,
  onClose,
}: Props) {
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [scope, setScope] = useState<"global" | "project">("project");
  const [description, setDescription] = useState("");

  const submit = () => {
    const text = description.trim();
    if (!text) return;
    onCreate({ name: name.trim(), scope, description: text });
    setCreating(false);
    setName("");
    setDescription("");
  };

  return (
    <div className="overlay" onMouseDown={onClose}>
      <div className="ext-panel" onMouseDown={(event) => event.stopPropagation()}>
        <header className="ext-head">
          <div>
            <h3>插件市场</h3>
            <span className="ext-sub">发现、安装、创建插件</span>
          </div>
          <button className="ghost-round" onClick={onClose} title="关闭">
            ×
          </button>
        </header>

        {creating ? (
          <div className="ext-form">
            <label>插件名称（可选）</label>
            <input
              value={name}
              spellCheck={false}
              placeholder="例如 serverinfo"
              onChange={(event) => setName(event.target.value)}
            />

            <label>作用范围</label>
            <div className="ext-scope-pick">
              <button
                className={scope === "project" ? "active" : ""}
                onClick={() => setScope("project")}
              >
                当前项目
              </button>
              <button
                className={scope === "global" ? "active" : ""}
                onClick={() => setScope("global")}
              >
                全局
              </button>
            </div>

            <label>这个插件要做什么</label>
            <textarea
              value={description}
              rows={4}
              spellCheck={false}
              autoFocus
              placeholder="例如：加一个 /serverinfo 命令，把 ~/.ssh/config 里的主机整理成表格"
              onChange={(event) => setDescription(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                  event.preventDefault();
                  submit();
                }
              }}
            />

            <div className="ext-form-actions">
              <span className="ext-hint">创建后进入创造者模式并新建会话，由 Agent 生成扩展文件。</span>
              <button
                className="chip primary"
                disabled={!description.trim()}
                onClick={submit}
              >
                创建
              </button>
            </div>
            <button className="ext-form-cancel" onClick={() => setCreating(false)}>
              取消
            </button>
          </div>
        ) : (
          <>
            <button className="ext-create-cta" onClick={() => setCreating(true)}>
              <span className="ext-create-plus">＋</span>
              <span className="ext-create-copy">
                <strong>新建插件</strong>
                <small>填写需求，Agent 会生成并安装扩展</small>
              </span>
              <span className="ext-create-go">→</span>
            </button>

            <div className="ext-list-head">
              <span>已安装插件</span>
              <span className="ext-list-tools">
                <span className="ext-count">{plugins.length}</span>
                <button className="ext-link" onClick={onRefresh}>
                  刷新
                </button>
              </span>
            </div>

            <section className="ext-list">
              {plugins.length === 0 && (
                <div className="ext-empty">
                  还没有插件。点上面的“＋ 新建插件”，Agent 会生成一个带面板的插件。
                </div>
              )}
              {plugins.map((plugin) => (
                <div key={plugin.dir} className="ext-row plugin-row">
                  <span className="plugin-row-icon" aria-hidden>
                    {plugin.icon || "▦"}
                  </span>
                  <span className="plugin-row-copy">
                    <span className="ext-name" title={plugin.dir}>
                      {plugin.title}
                    </span>
                    <span className="plugin-row-desc">
                      {plugin.description || (plugin.scope === "global" ? "全局" : "项目")}
                    </span>
                  </span>
                  <button className="ext-link" onClick={() => onOpenPlugin(plugin)}>
                    打开
                  </button>
                </div>
              ))}
            </section>

            <div className="ext-list-head">
              <span>CLI 扩展</span>
              <span className="ext-count">{extensions.length}</span>
            </div>

            <section className="ext-list">
              {extensions.length === 0 && (
                <div className="ext-empty">没有检测到 CLI 扩展。</div>
              )}
              {extensions.map((ext) => (
                <div key={ext.path} className="ext-row">
                  <span className={`ext-scope ${ext.scope}`}>
                    {ext.scope === "global" ? "全局" : "项目"}
                  </span>
                  <span className="ext-name" title={ext.path}>
                    {ext.name}
                  </span>
                  <span className="ext-size">{Math.max(1, Math.round(ext.bytes / 1024))} KB</span>
                  <button className="ext-link" onClick={() => onReveal(ext.path)}>
                    定位
                  </button>
                </div>
              ))}
            </section>

            <div className="ext-dirs">
              <span title={globalDir ?? undefined}>全局：{globalDir || "~/.pi/agent/extensions"}</span>
              <span title={projectDir ?? undefined}>项目：{projectDir || ".pi/extensions"}</span>
            </div>

            <footer className="ext-foot">
              <button className="chip ghost" onClick={onReload} disabled={busy}>
                {busy ? "重启中…" : "重新加载 Pi"}
              </button>
              <span className="ext-hint">新建或修改扩展后，点“重新加载”即可生效</span>
            </footer>
          </>
        )}
      </div>
    </div>
  );
}
