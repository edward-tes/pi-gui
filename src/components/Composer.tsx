import { useEffect, useMemo, useRef, useState } from "react";
import type { AgentMode, Attachment, ModelInfo } from "../lib/types";
import type { SlashCommand } from "../lib/rpc";

type Props = {
  value: string;
  streaming: boolean;
  model: ModelInfo | null;
  thinking: string;
  contextPercent: number | null;
  disabled: boolean;
  mode: AgentMode;
  commands: SlashCommand[];
  files: string[];
  filesTruncated: boolean;
  attachments: Attachment[];
  dragging: boolean;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onStop: () => void;
  onOpenModels: () => void;
  onCycleThinking: () => void;
  onCompact: () => void;
  onSetMode: (mode: AgentMode) => void;
  onAttach: (files: File[]) => void;
  onDetach: (id: string) => void;
};

const MODES: Array<{ id: AgentMode; label: string; desc: string }> = [
  { id: "build", label: "Build", desc: "直接改代码、跑命令" },
  { id: "plan", label: "计划", desc: "只读分析，先出方案" },
  { id: "creator", label: "创造", desc: "用对话制作 Pi 插件（新建会话）" },
];

const modeLabel = (mode: AgentMode) => MODES.find((item) => item.id === mode)?.label ?? "Build";

type Trigger =
  | { kind: "slash"; start: number; query: string }
  | { kind: "file"; start: number; query: string };

type Item = { key: string; label: string; hint?: string; insert: string };

const MAX_SUGGESTIONS = 8;

/** Detect `/cmd` or `@path` immediately before the caret. */
function detectTrigger(text: string, caret: number): Trigger | null {
  const before = text.slice(0, caret);
  const slash = /(^|\s)\/([^\s/]*)$/.exec(before);
  if (slash) {
    return { kind: "slash", start: before.length - slash[2].length - 1, query: slash[2] };
  }
  const file = /(^|\s)@([^\s@]*)$/.exec(before);
  if (file) {
    return { kind: "file", start: before.length - file[2].length - 1, query: file[2] };
  }
  return null;
}

export function Composer({
  value,
  streaming,
  model,
  thinking,
  contextPercent,
  disabled,
  mode,
  commands,
  files,
  filesTruncated,
  attachments,
  dragging,
  onChange,
  onSubmit,
  onStop,
  onOpenModels,
  onCycleThinking,
  onCompact,
  onSetMode,
  onAttach,
  onDetach,
}: Props) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [caret, setCaret] = useState(0);
  const [highlight, setHighlight] = useState(0);
  const [dismissed, setDismissed] = useState<string | null>(null);
  // Chinese/Japanese IMEs commit with Enter. macOS reports `isComposing: false`
  // by the time the keydown fires, so remember composition state ourselves and
  // ignore Enter for a beat after `compositionend` too.
  const composingRef = useRef(false);
  const compositionEndAt = useRef(0);
  const [modeMenu, setModeMenu] = useState(false);
  const modeMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!modeMenu) return;
    const onDown = (event: MouseEvent) => {
      if (!modeMenuRef.current?.contains(event.target as Node)) setModeMenu(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [modeMenu]);

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    node.style.height = "auto";
    node.style.height = `${Math.min(node.scrollHeight, 220)}px`;
  }, [value]);

  useEffect(() => {
    ref.current?.focus();
  }, []);

  const trigger = useMemo(() => detectTrigger(value, caret), [value, caret]);

  const items = useMemo<Item[]>(() => {
    if (!trigger) return [];
    const needle = trigger.query.toLowerCase();
    if (trigger.kind === "slash") {
      return commands
        .filter((command) => !needle || command.name.toLowerCase().includes(needle))
        .slice(0, MAX_SUGGESTIONS)
        .map((command) => ({
          key: `cmd-${command.name}`,
          label: `/${command.name}`,
          hint: command.description ?? command.source,
          insert: `/${command.name} `,
        }));
    }
    return files
      .filter((file) => !needle || file.toLowerCase().includes(needle))
      .slice(0, MAX_SUGGESTIONS)
      .map((file) => ({
        key: `file-${file}`,
        label: file,
        insert: `${file} `,
      }));
  }, [trigger, commands, files]);

  const signature = `${trigger?.kind ?? ""}:${trigger?.query ?? ""}`;
  const open = Boolean(trigger) && items.length > 0 && dismissed !== signature;

  useEffect(() => {
    setHighlight(0);
  }, [signature]);

  const syncCaret = () => {
    const node = ref.current;
    if (node) setCaret(node.selectionStart ?? 0);
  };

  const accept = (item: Item) => {
    if (!trigger) return;
    const next = value.slice(0, trigger.start) + item.insert + value.slice(caret);
    const nextCaret = trigger.start + item.insert.length;
    setDismissed(null);
    onChange(next);
    requestAnimationFrame(() => {
      const node = ref.current;
      if (!node) return;
      node.focus();
      node.setSelectionRange(nextCaret, nextCaret);
      setCaret(nextCaret);
    });
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const native = event.nativeEvent as KeyboardEvent & { keyCode?: number };
    const composing =
      composingRef.current ||
      native.isComposing ||
      native.keyCode === 229 ||
      performance.now() - compositionEndAt.current < 80;
    if (open && !composing) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setHighlight((index) => (index + 1) % items.length);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setHighlight((index) => (index - 1 + items.length) % items.length);
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        accept(items[highlight] ?? items[0]);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setDismissed(signature);
        return;
      }
    }
    if (event.key === "Enter" && !event.shiftKey && !composing) {
      event.preventDefault();
      onSubmit();
      return;
    }
    if (event.key === "Escape" && streaming) {
      event.preventDefault();
      onStop();
    }
  };

  return (
    <div className="composer-wrap">
      {open && (
        <div className="suggest" role="listbox">
          <div className="suggest-head">
            {trigger?.kind === "slash" ? "命令" : "文件"}
            {trigger?.kind === "file" && filesTruncated && <span className="suggest-note">已截断索引</span>}
          </div>
          {items.map((item, index) => (
            <button
              key={item.key}
              className={`suggest-item${index === highlight ? " active" : ""}`}
              onMouseEnter={() => setHighlight(index)}
              onMouseDown={(event) => {
                event.preventDefault();
                accept(item);
              }}
            >
              <span className="suggest-label">{item.label}</span>
              {item.hint && <span className="suggest-hint">{item.hint}</span>}
            </button>
          ))}
        </div>
      )}

      <div className={`composer${streaming ? " busy" : ""}${dragging ? " dropping" : ""}`}>
        {attachments.length > 0 && (
          <div className="attach-tray">
            {attachments.map((att) => (
              <div key={att.id} className="attach-chip" title={`${att.name} · ${Math.round(att.bytes / 1024)} KB`}>
                <img src={att.dataUrl} alt={att.name} />
                <span className="attach-name">{att.name}</span>
                <button className="attach-x" onClick={() => onDetach(att.id)} title="移除">
                  ×
                </button>
              </div>
            ))}
          </div>
        )}

        <textarea
          ref={ref}
          value={value}
          rows={1}
          spellCheck={false}
          placeholder={
            dragging
              ? "松手即可添加图片"
              : streaming
                ? "继续补充指令（会插入当前回合）…"
                : mode === "creator"
                  ? "描述你想让 Pi 制作的插件…"
                  : mode === "plan"
                    ? "描述要规划的需求…"
                    : "输入消息…  / 命令 · @ 引用文件 · 可粘贴或拖入图片"
          }
          onChange={(event) => {
            onChange(event.target.value);
            setCaret(event.target.selectionStart ?? 0);
          }}
          onKeyDown={onKeyDown}
          onCompositionStart={() => {
            composingRef.current = true;
          }}
          onCompositionEnd={() => {
            composingRef.current = false;
            compositionEndAt.current = performance.now();
          }}
          onKeyUp={syncCaret}
          onClick={syncCaret}
          onPaste={(event) => {
            const picked: File[] = [];
            for (const item of Array.from(event.clipboardData?.items ?? [])) {
              if (item.kind !== "file" || !item.type.startsWith("image/")) continue;
              const file = item.getAsFile();
              if (file) picked.push(file);
            }
            // Only hijack the paste when it actually carries an image;
            // plain text paste must stay native.
            if (picked.length > 0) {
              event.preventDefault();
              onAttach(picked);
            }
          }}
        />

        <div className="composer-foot">
          <div className="foot-left">
            <div className="mode-switch" ref={modeMenuRef}>
              <button
                className={`mode-chip ${mode}`}
                onClick={() => setModeMenu((value) => !value)}
                title="切换模式（⌘⇧P）"
              >
                {modeLabel(mode)}
                <span className="mode-caret">▾</span>
              </button>
              {modeMenu && (
                <div className="mode-menu">
                  {MODES.map((item) => (
                    <button
                      key={item.id}
                      className={`mode-option${item.id === mode ? " active" : ""}`}
                      onClick={() => {
                        onSetMode(item.id);
                        setModeMenu(false);
                      }}
                    >
                      <span className="mode-option-label">{item.label}</span>
                      <span className="mode-option-desc">{item.desc}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
            <button className="chip" onClick={onOpenModels} title="切换模型">
              <span className="chip-dot" />
              {model ? model.id : "选择模型"}
            </button>
            <button className="chip ghost" onClick={onCycleThinking} title="切换思考级别">
              {thinking || "off"}
            </button>
            {contextPercent != null && (
              <span className="context" title="上下文占用">
                <span className="context-track">
                  <span
                    className="context-fill"
                    style={{ width: `${Math.min(100, Math.max(2, contextPercent))}%` }}
                  />
                </span>
                {Math.round(contextPercent)}%
              </span>
            )}
          </div>

          <div className="foot-right">
            <button className="chip ghost" onClick={onCompact} title="压缩上下文">
              压缩
            </button>
            {streaming ? (
              <button className="send stop" onClick={onStop} title="停止 (Esc)">
                <span className="stop-square" />
              </button>
            ) : (
              <button className="send" onClick={onSubmit} disabled={disabled || !value.trim()} title="发送 (⏎)">
                <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8">
                  <path d="M8 13V3.5M4 7l4-4 4 4" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
