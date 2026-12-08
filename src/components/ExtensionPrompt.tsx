import { useEffect, useRef, useState } from "react";
import type { ExtensionDialog } from "../lib/types";

type Props = {
  dialog: ExtensionDialog;
  onAnswer: (payload: Record<string, unknown>) => void;
  onCancel: () => void;
};

/**
 * Renders the four blocking extension dialogs (`select`, `confirm`, `input`,
 * `editor`) that pi expects an `extension_ui_response` for. Pi auto-resolves
 * on its own timeout, so a dismissal here is only a UI concern.
 */
export function ExtensionPrompt({ dialog, onAnswer, onCancel }: Props) {
  const [text, setText] = useState(dialog.prefill ?? "");
  const [highlight, setHighlight] = useState(0);
  const inputRef = useRef<HTMLTextAreaElement | HTMLInputElement | null>(null);
  const options = dialog.options ?? [];
  const cancelRef = useRef(onCancel);
  cancelRef.current = onCancel;
  // Guard against a stray click that was already queued when the overlay
  // mounted — clicking through it used to cancel every dialog instantly.
  const mountedAt = useRef(performance.now());
  const canDismissByClick = () => performance.now() - mountedAt.current > 250;

  useEffect(() => {
    mountedAt.current = performance.now();
    setText(dialog.prefill ?? "");
    setHighlight(0);
  }, [dialog.id, dialog.prefill]);

  useEffect(() => {
    const node = inputRef.current;
    if (!node) return;
    node.focus();
    if (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement) {
      node.setSelectionRange(node.value.length, node.value.length);
    }
  }, [dialog.id]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        cancelRef.current();
        return;
      }
      if (dialog.method === "select") {
        if (event.key === "ArrowDown" || event.key === "j") {
          event.preventDefault();
          setHighlight((value) => (options.length ? (value + 1) % options.length : 0));
        } else if (event.key === "ArrowUp" || event.key === "k") {
          event.preventDefault();
          setHighlight((value) => (options.length ? (value - 1 + options.length) % options.length : 0));
        } else if (event.key === "Enter") {
          event.preventDefault();
          const picked = options[highlight];
          if (picked != null) onAnswer({ id: dialog.id, value: picked });
        }
      } else if (dialog.method === "confirm") {
        if (event.key === "Enter") {
          event.preventDefault();
          onAnswer({ id: dialog.id, confirmed: true });
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [dialog.id, dialog.method, highlight, options, onAnswer]);

  const title = dialog.title?.trim() || dialog.method;

  return (
    <div
      className="overlay prompt-overlay"
      onMouseDown={() => {
        if (canDismissByClick()) cancelRef.current();
      }}
    >
      <div className="prompt" onMouseDown={(event) => event.stopPropagation()}>
        <header className="prompt-head">
          <span className="prompt-kind">{dialog.method}</span>
          <h3>{title}</h3>
        </header>

        {dialog.message && <p className="prompt-message">{dialog.message}</p>}

        {dialog.method === "select" && (
          <div className="prompt-options">
            {options.map((option, index) => (
              <button
                key={`${option}-${index}`}
                className={`prompt-option${index === highlight ? " active" : ""}`}
                onMouseEnter={() => setHighlight(index)}
                onClick={() => onAnswer({ id: dialog.id, value: option })}
              >
                <span className="prompt-index">{index + 1}</span>
                <span className="prompt-label">{option}</span>
              </button>
            ))}
            {options.length === 0 && <div className="prompt-empty">没有可选项</div>}
          </div>
        )}

        {(dialog.method === "input" || dialog.method === "editor") && (
          <div className="prompt-field">
            {dialog.method === "editor" ? (
              <textarea
                ref={inputRef as React.RefObject<HTMLTextAreaElement>}
                value={text}
                rows={Math.min(14, Math.max(6, text.split("\n").length + 1))}
                spellCheck={false}
                onChange={(event) => setText(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                    event.preventDefault();
                    onAnswer({ id: dialog.id, value: text });
                  }
                }}
              />
            ) : (
              <input
                ref={inputRef as React.RefObject<HTMLInputElement>}
                value={text}
                placeholder={dialog.placeholder ?? ""}
                spellCheck={false}
                onChange={(event) => setText(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    onAnswer({ id: dialog.id, value: text });
                  }
                }}
              />
            )}
          </div>
        )}

        <footer className="prompt-foot">
          <span className="prompt-hint">
            {dialog.method === "select" && "↑↓ 选择 · ⏎ 确认 · esc 取消"}
            {dialog.method === "confirm" && "⏎ 确认 · esc 取消"}
            {(dialog.method === "input" || dialog.method === "editor") && "⏎ 提交 · esc 取消"}
            {dialog.timeout ? ` · ${Math.round(dialog.timeout / 1000)}s 后自动选择` : ""}
          </span>
          <div className="prompt-actions">
            <button className="chip ghost" onClick={onCancel}>
              取消
            </button>
            {dialog.method !== "select" && (
              <button
                className="chip"
                onClick={() =>
                  dialog.method === "confirm"
                    ? onAnswer({ id: dialog.id, confirmed: true })
                    : onAnswer({ id: dialog.id, value: text })
                }
              >
                {dialog.method === "confirm" ? "确认" : "提交"}
              </button>
            )}
          </div>
        </footer>
      </div>
    </div>
  );
}
