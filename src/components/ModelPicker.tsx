import { useEffect, useMemo, useRef, useState } from "react";
import type { ModelInfo } from "../lib/types";

type Props = {
  models: ModelInfo[];
  current: string;
  onPick: (model: ModelInfo) => void;
  onClose: () => void;
};

export function ModelPicker({ models, current, onPick, onClose }: Props) {
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const grouped = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const map = new Map<string, ModelInfo[]>();
    for (const model of models) {
      const haystack = `${model.provider}/${model.id} ${model.name ?? ""}`.toLowerCase();
      if (needle && !haystack.includes(needle)) continue;
      const list = map.get(model.provider) ?? [];
      list.push(model);
      map.set(model.provider, list);
    }
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [models, query]);

  return (
    <div className="overlay" onMouseDown={onClose}>
      <div className="picker" onMouseDown={(event) => event.stopPropagation()}>
        <header>
          <input
            ref={inputRef}
            value={query}
            placeholder="筛选模型…"
            spellCheck={false}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                const first = grouped[0]?.[1][0];
                if (first) onPick(first);
              }
            }}
          />
          <span className="picker-count">{models.length} 个可用</span>
        </header>
        <div className="picker-body">
          {grouped.length === 0 && <div className="picker-empty">没有匹配的模型</div>}
          {grouped.map(([provider, list]) => (
            <section key={provider}>
              <h4>{provider}</h4>
              {list.map((model) => {
                const key = `${model.provider}/${model.id}`;
                return (
                  <button
                    key={key}
                    className={`picker-item${key === current ? " current" : ""}`}
                    onClick={() => onPick(model)}
                  >
                    <span className="picker-id">{model.id}</span>
                    {model.contextWindow ? (
                      <span className="picker-ctx">{Math.round(model.contextWindow / 1000)}k</span>
                    ) : null}
                  </button>
                );
              })}
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
