import { stripAnsi } from "../lib/format";

type Props = {
  statuses: Record<string, string>;
  widgets: Record<string, string[]>;
};

/**
 * Mirrors the TUI footer: `ctx.ui.setStatus` keys and `setWidget` blocks that
 * extensions push at us. Both are fire-and-forget, so empty means "nothing".
 */
export function StatusStrip({ statuses, widgets }: Props) {
  const statusEntries = Object.entries(statuses).filter(([, text]) => stripAnsi(text).trim());
  const widgetLines = Object.entries(widgets).flatMap(([key, lines]) =>
    (lines ?? []).map((line, index) => ({ key: `${key}-${index}`, text: stripAnsi(line) })),
  );
  const visibleWidgets = widgetLines.filter((line) => line.text.trim());

  if (statusEntries.length === 0 && visibleWidgets.length === 0) return null;

  return (
    <div className="status-strip">
      {statusEntries.map(([key, text]) => (
        <span key={key} className="status-entry" title={key}>
          {stripAnsi(text)}
        </span>
      ))}
      {visibleWidgets.length > 0 && (
        <div className="status-widget">
          {visibleWidgets.map((line) => (
            <span key={line.key} className="status-widget-line">
              {line.text}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
