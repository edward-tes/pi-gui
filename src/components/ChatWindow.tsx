import { Fragment, useEffect, useRef, useState } from "react";
import { renderMarkdown, shortArg } from "../lib/markdown";
import type { Block, ToolEntry } from "../lib/types";

type AssistantBlock = Extract<Block, { kind: "assistant" }>;

/** Map pi's tool names to the noun shown in the collapsed summary line. */
function toolLabel(name: string): string {
  const key = name.toLowerCase();
  if (/bash|shell|exec|terminal/.test(key)) return "Shell";
  if (/edit|write|patch|apply/.test(key)) return "编辑";
  if (/read|view|cat/.test(key)) return "读取";
  if (/grep|search|find|glob|rg/.test(key)) return "搜索";
  if (/fetch|web/.test(key)) return "检索";
  if (/todo|plan/.test(key)) return "待办";
  if (/browser|playwright|screenshot/.test(key)) return "浏览器";
  return name.charAt(0).toUpperCase() + name.slice(1);
}

function duration(tool: ToolEntry): string {
  if (typeof tool.durationMs !== "number") return "";
  return tool.durationMs >= 1000
    ? `${(tool.durationMs / 1000).toFixed(1)}s`
    : `${Math.round(tool.durationMs)}ms`;
}

function summarize(tools: ToolEntry[]): string {
  const counts = new Map<string, number>();
  for (const tool of tools) {
    const label = toolLabel(tool.name);
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  const labels = [...counts.keys()];
  if (labels.length === 0) return "";
  return labels.length === 1
    ? `使用了 ${tools.length} 个 ${labels[0]}`
    : `使用了 ${tools.length} 个 ${labels.join("和")}`;
}

function ProcessThinking({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const first = text.trim().split("\n").find((line) => line.trim()) ?? "";
  return (
    <div className={`proc-row-wrap thinking${open ? " open" : ""}`}>
      <button className="proc-row" onClick={() => setOpen((value) => !value)} title={text}>
        <span className="proc-caret">▸</span>
        <span className="proc-kind">思考</span>
        <span className="proc-detail">{first}</span>
      </button>
      {open && <pre className="proc-output">{text}</pre>}
    </div>
  );
}

function ProcessTool({ tool }: { tool: ToolEntry }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={`proc-row-wrap tool ${tool.status}${open ? " open" : ""}`}>
      <button className="proc-row" onClick={() => setOpen((value) => !value)}>
        <span className="proc-caret">▸</span>
        <span className={`proc-dot ${tool.status}`} />
        <span className="proc-kind">{toolLabel(tool.name)}</span>
        <span className="proc-detail">{shortArg(tool.args)}</span>
        <span className="proc-time">{duration(tool)}</span>
      </button>
      {open && (
        <pre className="proc-output">
          {tool.result || (tool.status === "running" ? "运行中…" : "无输出")}
        </pre>
      )}
    </div>
  );
}

/**
 * One whole assistant turn: every intermediate step pi emits (thinking, tool
 * batches) is folded into a single collapsible process timeline, while the
 * assistant's text stays visible. This is the opencode convention: show the
 * task and its result, hide the machinery until asked.
 */
function AssistantTurn({ blocks }: { blocks: AssistantBlock[] }) {
  const [open, setOpen] = useState(false);
  const tools = blocks.flatMap((block) => block.tools);
  const hasThinking = blocks.some((block) => block.thinking.trim());
  const text = blocks
    .map((block) => block.text)
    .filter((value) => value.trim())
    .join("\n\n");
  const streaming = blocks.some((block) => block.streaming);
  const failed = tools.filter((tool) => tool.status === "error").length;
  const summary = summarize(tools);
  const head = [summary, hasThinking ? "思考" : ""].filter(Boolean).join(" · ");

  return (
    <div className="turn">
      <div className="turn-avatar">π</div>
      <div className="turn-body">
        {head && (
          <div className={`process${open ? " open" : ""}`}>
            <button className="process-head" onClick={() => setOpen((value) => !value)}>
              <span className="process-chevron">▸</span>
              <span
                className={`process-dot${streaming ? " running" : failed > 0 ? " error" : ""}`}
              />
              <span className="process-label">{head}</span>
              {failed > 0 && <span className="process-fail">{failed} 个失败</span>}
              {streaming && <span className="process-live">运行中</span>}
            </button>
            {open && (
              <div className="process-timeline">
                {blocks.map((block) => (
                  <Fragment key={block.key}>
                    {block.thinking.trim() && <ProcessThinking text={block.thinking} />}
                    {block.tools.map((tool) => (
                      <ProcessTool key={tool.id} tool={tool} />
                    ))}
                  </Fragment>
                ))}
              </div>
            )}
          </div>
        )}

        {text ? (
          <div
            className="markdown"
            dangerouslySetInnerHTML={{
              __html: renderMarkdown(text) + (streaming ? '<span class="caret"></span>' : ""),
            }}
          />
        ) : (
          streaming && (
            <div className="markdown">
              <span className="caret" />
            </div>
          )
        )}
      </div>
    </div>
  );
}

function UserBlock({ block }: { block: Extract<Block, { kind: "user" }> }) {
  const images = block.images ?? [];
  if (!block.text && images.length === 0) return null;
  return (
    <div className="msg user">
      <div className="bubble">
        {block.text && <div className="bubble-text">{block.text}</div>}
        {images.length > 0 && (
          <div className="bubble-images">
            {images.map((src, index) => (
              <img key={`${block.key}-img-${index}`} src={src} alt="" loading="lazy" />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

type Group =
  | { kind: "user"; block: Extract<Block, { kind: "user" }> }
  | { kind: "notice"; block: Extract<Block, { kind: "notice" }> }
  | { kind: "turn"; blocks: AssistantBlock[] };

/** Merge consecutive assistant messages into one turn so repeated avatars and
 * duplicate process cards disappear. */
function groupBlocks(blocks: Block[]): Group[] {
  const groups: Group[] = [];
  for (const block of blocks) {
    if (block.kind === "assistant") {
      const last = groups[groups.length - 1];
      if (last?.kind === "turn") last.blocks.push(block);
      else groups.push({ kind: "turn", blocks: [block] });
    } else if (block.kind === "user") {
      groups.push({ kind: "user", block });
    } else {
      groups.push({ kind: "notice", block });
    }
  }
  return groups;
}

export function ChatWindow({
  blocks,
  streaming,
  focus,
}: {
  blocks: Block[];
  streaming: boolean;
  focus?: { text: string; nonce: number } | null;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);
  const groups = groupBlocks(blocks);

  useEffect(() => {
    const node = scrollRef.current;
    if (!node) return;
    const onScroll = () => {
      stickRef.current = node.scrollHeight - node.scrollTop - node.clientHeight < 160;
    };
    node.addEventListener("scroll", onScroll, { passive: true });
    return () => node.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    const node = scrollRef.current;
    if (node && stickRef.current) {
      node.scrollTop = node.scrollHeight;
    }
  }, [blocks]);

  // Trace a pinned note back to the block it was selected from.
  useEffect(() => {
    if (!focus) return;
    const root = scrollRef.current;
    if (!root) return;
    const needle = focus.text.replace(/\s+/g, " ").trim().slice(0, 120);
    if (needle.length < 2) return;
    const candidates = [
      ...root.querySelectorAll<HTMLElement>(".turn, .msg.user .bubble, .notice"),
    ];
    const target = candidates.find((element) =>
      (element.textContent || "").replace(/\s+/g, " ").includes(needle),
    );
    if (!target) return;
    stickRef.current = false;
    if (typeof target.scrollIntoView === "function") {
      target.scrollIntoView({ block: "center", behavior: "smooth" });
    }
    target.classList.add("flash");
    const timer = window.setTimeout(() => target.classList.remove("flash"), 1900);
    return () => window.clearTimeout(timer);
  }, [focus?.nonce, focus?.text]);

  return (
    <div className="chat-scroll" ref={scrollRef}>
      <div className="chat-column">
        {blocks.length === 0 ? (
          <div className="welcome">
            <div className="welcome-mark">π</div>
            <h1>Pi Agent Desktop</h1>
            <p>在你选择的工作区里读文件、改代码、跑命令。</p>
            <div className="welcome-hints">
              <span>输入消息，输入 / 查看命令，输入 @ 引用文件</span>
            </div>
          </div>
        ) : (
          groups.map((group) => {
            if (group.kind === "turn") {
              return <AssistantTurn key={group.blocks[0].key} blocks={group.blocks} />;
            }
            if (group.kind === "user") {
              return <UserBlock key={group.block.key} block={group.block} />;
            }
            return (
              <div
                key={group.block.key}
                className={`notice${group.block.tone === "error" ? " error" : ""}`}
              >
                {group.block.text}
              </div>
            );
          })
        )}
        {streaming && blocks.length > 0 && <div className="stream-spacer" />}
      </div>
    </div>
  );
}
