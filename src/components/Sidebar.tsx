import { useEffect, useRef, useState } from "react";
import { basename, relativeTime, shortPath } from "../lib/format";
import type { PluginManifest, ProjectInfo, SessionSummary } from "../lib/types";

type Props = {
  sessions: SessionSummary[];
  snippets: Record<string, string>;
  searching: boolean;
  total: number;
  currentPath: string | null;
  workspace: string;
  projects: ProjectInfo[];
  streamingProjects: string[];
  query: string;
  loading: boolean;
  onQuery: (value: string) => void;
  onSelect: (session: SessionSummary) => void;
  onRename: (session: SessionSummary, name: string) => void;
  onDelete: (session: SessionSummary) => void;
  onNew: () => void;
  onWorkspace: () => void;
  onOpenExtensions: () => void;
  plugins: PluginManifest[];
  activePluginDir: string | null;
  onOpenPlugin: (plugin: PluginManifest) => void;
  onSwitchProject: (path: string) => void;
  onRemoveProject: (path: string) => void;
  onRestart: () => void;
};

export function Sidebar({
  sessions,
  snippets,
  searching,
  total,
  currentPath,
  workspace,
  projects,
  streamingProjects,
  query,
  loading,
  onQuery,
  onSelect,
  onRename,
  onDelete,
  onNew,
  onWorkspace,
  onOpenExtensions,
  plugins,
  activePluginDir,
  onOpenPlugin,
  onSwitchProject,
  onRemoveProject,
  onRestart,
}: Props) {
  const [renaming, setRenaming] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);
  const [projectsOpen, setProjectsOpen] = useState(false);
  const renameRef = useRef<HTMLInputElement>(null);
  const projectsRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!projectsOpen) return;
    const onDown = (event: MouseEvent) => {
      if (!projectsRef.current?.contains(event.target as Node)) setProjectsOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [projectsOpen]);

  useEffect(() => {
    if (renaming) {
      renameRef.current?.focus();
      renameRef.current?.select();
    }
  }, [renaming]);

  const startRename = (session: SessionSummary) => {
    setRenaming(session.path);
    setDraft(session.name || session.title);
  };

  const commitRename = (session: SessionSummary) => {
    const next = draft.trim();
    setRenaming(null);
    if (next && next !== (session.name || session.title)) onRename(session, next);
  };
  return (
    <aside className="sidebar">
      <div className="sidebar-drag" data-tauri-drag-region />

      <div className="brand-row">
        <div className="brand-mark" aria-hidden>
          π
        </div>
        <div className="brand-copy">
          <strong>Pi Agent Desktop</strong>
          <span>{basename(workspace) || "workspace"}</span>
        </div>
        <button className="ghost-round" onClick={onRestart} title="重启 Pi 进程">
          <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.5">
            <path d="M13 8a5 5 0 1 1-1.6-3.7" strokeLinecap="round" />
            <path d="M13 2.5V5h-2.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      </div>

      <button className="new-session" onClick={onNew}>
        <span className="plus">+</span> 新建会话
      </button>

      <button className="nav-item" onClick={onOpenExtensions}>
        <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.5">
          <path d="M8 1.8 9.7 5l3.5.5-2.6 2.5.6 3.6L8 9.9l-3.2 1.7.6-3.6L2.8 5.5 6.3 5Z" strokeLinejoin="round" />
        </svg>
        插件市场
      </button>

      {plugins.length > 0 && (
        <div className="plugin-buttons">
          {plugins.map((plugin) => (
            <button
              key={plugin.dir}
              className={`nav-item plugin-button${activePluginDir === plugin.dir ? " active" : ""}`}
              onClick={() => onOpenPlugin(plugin)}
              title={plugin.description || plugin.dir}
            >
              <span className="plugin-button-icon" aria-hidden>
                {plugin.icon || "▦"}
              </span>
              <span className="plugin-button-title">{plugin.title}</span>
            </button>
          ))}
        </div>
      )}

      <div className="project-switcher" ref={projectsRef}>
        <button
          className={`workspace-chip${projectsOpen ? " open" : ""}`}
          onClick={() => setProjectsOpen((value) => !value)}
          title={workspace}
        >
          <span className="workspace-chip-name">{basename(workspace) || "选择项目"}</span>
          <span className="workspace-chip-path">{shortPath(workspace, 2)}</span>
          <svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="1.6">
            <path d="M5 6.5 8 9.5l3-3" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>

        {projectsOpen && (
          <div className="project-menu">
            <div className="project-menu-head">项目</div>
            {projects.map((project) => {
              const active = project.path === workspace;
              const streaming = streamingProjects.includes(project.path);
              return (
                <div key={project.path} className={`project-row${active ? " active" : ""}`}>
                  <button
                    className="project-main"
                    onClick={() => {
                      setProjectsOpen(false);
                      if (!active) onSwitchProject(project.path);
                    }}
                    title={project.path}
                  >
                    <span
                      className={`project-dot${
                        streaming ? " streaming" : project.running ? " running" : ""
                      }`}
                    />
                    <span className="project-copy">
                      <span className="project-name">{basename(project.path)}</span>
                      <span className="project-path">{shortPath(project.path, 3)}</span>
                    </span>
                    {active && <span className="project-badge">当前</span>}
                  </button>
                  {projects.length > 1 && (
                    <button
                      className="project-remove"
                      title="移除项目（不会删除文件）"
                      onClick={(event) => {
                        event.stopPropagation();
                        onRemoveProject(project.path);
                      }}
                    >
                      ×
                    </button>
                  )}
                </div>
              );
            })}
            <button
              className="project-add"
              onClick={() => {
                setProjectsOpen(false);
                onWorkspace();
              }}
            >
              + 添加项目
            </button>
          </div>
        )}
      </div>

      <div className="section-head">
        <span>会话</span>
        <span className="section-count">{total}</span>
      </div>

      <label className="search">
        <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.6">
          <circle cx="7" cy="7" r="4.2" />
          <path d="m10.2 10.2 3 3" strokeLinecap="round" />
        </svg>
        <input
          value={query}
          onChange={(event) => onQuery(event.target.value)}
          placeholder="搜索会话…"
          spellCheck={false}
        />
      </label>

      <div className="session-list">
        {loading && <div className="list-empty">正在读取会话…</div>}
        {!loading && searching && sessions.length === 0 && (
          <div className="list-empty">正在搜索会话正文…</div>
        )}
        {!loading && !searching && sessions.length === 0 && (
          <div className="list-empty">
            {query ? "没有匹配的会话" : "此工作区还没有会话"}
          </div>
        )}
        {sessions.map((session) => {
          const active = currentPath === session.path;
          if (renaming === session.path) {
            return (
              <div key={session.path} className="session-item renaming">
                <input
                  ref={renameRef}
                  className="session-rename"
                  value={draft}
                  spellCheck={false}
                  onChange={(event) => setDraft(event.target.value)}
                  onBlur={() => commitRename(session)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      commitRename(session);
                    }
                    if (event.key === "Escape") {
                      event.preventDefault();
                      setRenaming(null);
                    }
                  }}
                />
              </div>
            );
          }
          return (
            <button
              key={session.path}
              className={`session-item${active ? " active" : ""}`}
              onClick={() => onSelect(session)}
              onDoubleClick={() => startRename(session)}
              onMouseLeave={() =>
                setPendingDelete((current) => (current === session.path ? null : current))
              }
              title={`${session.path}\n双击重命名`}
            >
              <span className="session-title">{session.name || session.title}</span>
              {snippets[session.path] && (
                <span className="session-snippet">{snippets[session.path]}</span>
              )}
              <span className="session-meta">
                {relativeTime(session.updated_ms)}
                {session.messages > 0 && <span className="dot">·</span>}
                {session.messages > 0 && `${session.messages} 条`}
              </span>
              <span
                className={`session-del${pendingDelete === session.path ? " armed" : ""}`}
                role="button"
                tabIndex={-1}
                title={
                  pendingDelete === session.path
                    ? "再点一次确认删除（移到废纸篓）"
                    : "删除会话（移到废纸篓）"
                }
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  if (pendingDelete === session.path) {
                    setPendingDelete(null);
                    onDelete(session);
                  } else {
                    setPendingDelete(session.path);
                  }
                }}
              >
                {pendingDelete === session.path ? (
                  "确认删除"
                ) : (
                  <svg
                    viewBox="0 0 16 16"
                    width="11"
                    height="11"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                  >
                    <path d="M3 4.5h10" strokeLinecap="round" />
                    <path d="M6.5 4.5V3h3v1.5" strokeLinejoin="round" />
                    <path d="M4.5 4.5 5 13h6l.5-8.5" strokeLinejoin="round" />
                  </svg>
                )}
              </span>
            </button>
          );
        })}
      </div>

      <div className="sidebar-foot">
        <span className="pip" />
        <span>Tauri · RPC</span>
      </div>
    </aside>
  );
}
