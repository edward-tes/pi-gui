import { useMemo, useState } from "react";
import { basename, relativeTime } from "../lib/format";
import type { Note } from "../lib/types";

type Scope = "project" | "session" | "all";

type Props = {
  notes: Note[];
  workspace: string;
  sessionPath: string | null;
  onDelete: (id: string) => void;
  onUpdate: (id: string, text: string) => void;
  onCopy: (text: string) => void;
  onClear: (ids: string[]) => void;
  onCollapse: () => void;
  onJumpProject: (path: string) => void;
  onTrace: (note: Note) => void;
};

/**
 * Right-hand pinboard, scoped to the current project by default so notes from
 * unrelated projects do not pile up. A session scope narrows further to the
 * current transcript; "全部" is the escape hatch with search.
 */
export function NotesPanel({
  notes,
  workspace,
  sessionPath,
  onDelete,
  onUpdate,
  onCopy,
  onClear,
  onCollapse,
  onJumpProject,
  onTrace,
}: Props) {
  const [scope, setScope] = useState<Scope>("project");
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [copied, setCopied] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);

  const scoped = useMemo(() => {
    if (scope === "all") return notes;
    if (scope === "session") {
      return notes.filter((note) => Boolean(sessionPath) && note.sessionPath === sessionPath);
    }
    // Legacy notes without a project belong to whichever project is open.
    return notes.filter((note) => !note.project || note.project === workspace);
  }, [notes, scope, sessionPath, workspace]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return scoped;
    return scoped.filter((note) => note.text.toLowerCase().includes(needle));
  }, [scoped, query]);

  const projectCount = notes.filter(
    (note) => !note.project || note.project === workspace,
  ).length;

  const copy = (note: Note) => {
    onCopy(note.text);
    setCopied(note.id);
    window.setTimeout(() => setCopied((value) => (value === note.id ? null : value)), 1200);
  };

  const startEdit = (note: Note) => {
    setEditing(note.id);
    setDraft(note.text);
  };

  const commitEdit = (note: Note) => {
    const next = draft.trim();
    setEditing(null);
    if (next && next !== note.text) onUpdate(note.id, next);
  };

  return (
    <aside className="notes-panel">
      <div className="notes-head">
        <div className="notes-title">
          <span className="notes-mark" aria-hidden>
            ★
          </span>
          <span>重要笔记</span>
          <span className="notes-count">{projectCount}</span>
        </div>
        <div className="notes-head-actions">
          <button
            className={`notes-clear${confirmClear ? " armed" : ""}`}
            onClick={() => {
              if (scoped.length === 0) return;
              if (!confirmClear) {
                setConfirmClear(true);
                window.setTimeout(() => setConfirmClear(false), 2600);
                return;
              }
              setConfirmClear(false);
              onClear(scoped.map((note) => note.id));
            }}
            disabled={scoped.length === 0}
            title={scope === "all" ? "清空全部笔记" : "清空当前范围笔记"}
          >
            {confirmClear ? "确认清空" : "清空"}
          </button>
          <button className="notes-collapse" onClick={onCollapse} title="收起笔记栏">
            ›
          </button>
        </div>
      </div>

      <div className="notes-scopes">
        {(["project", "session", "all"] as Scope[]).map((item) => (
          <button
            key={item}
            className={`notes-scope${scope === item ? " active" : ""}`}
            onClick={() => {
              setScope(item);
              setConfirmClear(false);
            }}
          >
            {item === "project" ? "本项目" : item === "session" ? "本次会话" : "全部"}
          </button>
        ))}
      </div>

      {notes.length > 0 && (
        <label className="notes-search">
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索笔记…"
            spellCheck={false}
          />
        </label>
      )}

      <div className="notes-list">
        {filtered.length === 0 && (
          <div className="notes-empty">
            {notes.length === 0 ? (
              <>
                在聊天里选中一段文字，点“＋ 收藏”即可固定到这里。
                <br />
                适合保存服务器地址、部署步骤、总结。
              </>
            ) : query.trim() ? (
              "没有匹配的笔记"
            ) : scope === "session" ? (
              "本次会话还没有笔记"
            ) : scope === "project" ? (
              "本项目还没有笔记"
            ) : (
              "还没有笔记"
            )}
          </div>
        )}

        {filtered.map((note) => (
          <article key={note.id} className="note-card">
            {editing === note.id ? (
              <textarea
                className="note-edit"
                value={draft}
                rows={Math.min(10, Math.max(3, draft.split("\n").length + 1))}
                autoFocus
                spellCheck={false}
                onChange={(event) => setDraft(event.target.value)}
                onBlur={() => commitEdit(note)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                    event.preventDefault();
                    commitEdit(note);
                  }
                  if (event.key === "Escape") {
                    event.preventDefault();
                    setEditing(null);
                  }
                }}
              />
            ) : (
              <div className="note-text" onDoubleClick={() => startEdit(note)}>
                {note.text}
              </div>
            )}

            <div className="note-foot">
              <span className="note-meta">
                {note.sessionPath ? (
                  <button
                    className="note-source"
                    onClick={() => onTrace(note)}
                    title="回到这条笔记的聊天位置"
                  >
                    {note.source || "聊天"}
                  </button>
                ) : (
                  note.source || "聊天"
                )}
                <span className="dot">·</span>
                {relativeTime(note.createdAt)}
              </span>
              <span className="note-controls">
                {note.project && note.project !== workspace && (
                  <button
                    className="note-jump"
                    onClick={() => onJumpProject(note.project!)}
                    title={`切换到项目：${note.project}`}
                  >
                    ↗ {basename(note.project)}
                  </button>
                )}
                <span className="note-actions">
                  <button onClick={() => copy(note)} title="复制">
                    {copied === note.id ? "已复制" : "复制"}
                  </button>
                  <button onClick={() => startEdit(note)} title="编辑">
                    编辑
                  </button>
                  <button className="danger" onClick={() => onDelete(note.id)} title="删除">
                    删除
                  </button>
                </span>
              </span>
            </div>
          </article>
        ))}
      </div>
    </aside>
  );
}
