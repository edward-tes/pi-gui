import { useCallback, useEffect, useRef, useState } from "react";
import { ChatWindow } from "./components/ChatWindow";
import { Composer } from "./components/Composer";
import { ExtensionsPanel } from "./components/ExtensionsPanel";
import { ExtensionPrompt } from "./components/ExtensionPrompt";
import { ModelPicker } from "./components/ModelPicker";
import { NotesPanel } from "./components/NotesPanel";
import { PluginPanelView } from "./components/PluginPanel";
import { Sidebar } from "./components/Sidebar";
import { StatusStrip } from "./components/StatusStrip";
import { basename, compactNumber } from "./lib/format";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import {
  answerDialog,
  cmd,
  deleteSession,
  exportHtml,
  getAvailableModels,
  getCommands,
  getMessages,
  getState,
  getStats,
  listExtensions,
  listFiles,
  listPlugins,
  listProjects,
  listSessions,
  onPiEvent,
  onPiLog,
  onPiStatus,
  openExternal,
  pickWorkspace,
  readImage,
  readPluginPanel,
  removeProject,
  restartPi,
  revealInFinder,
  searchSessions,
  setSessionName,
  switchProject,
  type SlashCommand,
} from "./lib/rpc";
import { resultText, textOfContent } from "./lib/markdown";
import type {
  AgentMode,
  Attachment,
  Block,
  ExtensionDialog,
  ExtensionInfo,
  ModelInfo,
  Note,
  PiStatus,
  PluginDraft,
  PluginManifest,
  PluginPanel,
  ProjectInfo,
  SearchHit,
  SessionStats,
  SessionSummary,
  ToolEntry,
} from "./lib/types";

type Draft = {
  key: string;
  text: string;
  thinking: string;
  tools: Map<string, ToolEntry>;
};

/** Everything that belongs to one project. Kept in a ref map so a background
 * project's stream can keep updating while another project is on screen. */
type ProjectRecord = {
  key: string;
  blocks: Block[];
  draft: Draft | null;
  streaming: boolean;
  queue: number;
  status: PiStatus;
  sessionPath: string | null;
  model: ModelInfo | null;
  thinking: string;
  stats: SessionStats | null;
  commands: SlashCommand[];
  files: string[];
  filesTruncated: boolean;
  statuses: Record<string, string>;
  widgets: Record<string, string[]>;
  sessions: SessionSummary[];
  sessionTotal: number;
  sessionsLoaded: boolean;
  input: string;
  attachments: Attachment[];
  lastUserText: string;
};

let blockSeq = 0;
const nextKey = (prefix: string) => `${prefix}-${++blockSeq}`;

const blankRecord = (key: string): ProjectRecord => ({
  key,
  blocks: [],
  draft: null,
  streaming: false,
  queue: 0,
  status: { phase: "starting", workspace: key },
  sessionPath: null,
  model: null,
  thinking: "",
  stats: null,
  commands: [],
  files: [],
  filesTruncated: false,
  statuses: {},
  widgets: {},
  sessions: [],
  sessionTotal: 0,
  sessionsLoaded: false,
  input: "",
  attachments: [],
  lastUserText: "",
});

const PLAN_PREFIX =
  "【计划模式】请只做分析与规划：先用只读方式查看相关代码，输出可执行的方案（步骤、涉及文件、风险、验证方式）。不要修改文件，也不要执行会改变系统状态的命令。\n\n---\n\n";

const CREATOR_PREFIX =
  "【创造者模式 · 插件开发】你的任务是把用户需求做成一个桌面端可见的 Pi 插件（一个目录），而不是修改业务代码。\n\n" +
  "插件目录结构：\n" +
  "  <extensions>/<name>/plugin.json   —— 清单，决定侧边栏按钮和面板\n" +
  "  <extensions>/<name>/panel.md      —— 面板内容（markdown；也可用 panel.json + type=json）\n" +
  "  <extensions>/<name>/index.ts      —— 可选，Pi 扩展（命令/工具/事件）\n\n" +
  "plugin.json 至少包含：\n" +
  "{ \"id\": \"<name>\", \"title\": \"显示名称\", \"icon\": \"▦\", \"description\": \"一句话说明\", \"panel\": { \"type\": \"markdown\", \"path\": \"panel.md\" } }\n\n" +
  "要求：\n" +
  "1. 全局插件写到 ~/.pi/agent/extensions/<name>/；仅当前项目用的写到 .pi/extensions/<name>/。write 不允许工作区外时用 bash 写入。\n" +
  "2. panel.md 是给用户看的仪表盘内容，结构清晰；如果需要命令/工具，再配 index.ts（pi.registerCommand / pi.registerTool / pi.on）。\n" +
  "3. 只依赖 Pi API 和 Node 内置模块，不新增 npm 依赖，不改 src-tauri 或前端代码。\n" +
  "4. 完成后输出：插件目录、plugin.json、面板文件、可选命令名，以及是否需要“重新加载 Pi”。\n\n" +
  "需求：\n";

const MODE_PREFIX: Record<AgentMode, string> = {
  build: "",
  plan: PLAN_PREFIX,
  creator: CREATOR_PREFIX,
};

/** Turn a session transcript into chat blocks (also used after reload). */
function blocksFromMessages(messages: any[]): Block[] {
  const next: Block[] = [];
  for (const message of messages) {
    const role = message?.role;
    if (role === "user") {
      const text = textOfContent(message.content).trim();
      const images = Array.isArray(message.content)
        ? message.content
            .filter((block: any) => block?.type === "image" && typeof block?.data === "string")
            .map((block: any) => `data:${block.mimeType ?? "image/png"};base64,${block.data}`)
        : [];
      if (text || images.length > 0) {
        next.push({
          key: nextKey("user"),
          kind: "user",
          text,
          images: images.length ? images : undefined,
        });
      }
    } else if (role === "assistant") {
      const text = Array.isArray(message.content)
        ? message.content
            .filter((block: any) => block?.type === "text")
            .map((block: any) => block.text)
            .join("")
        : "";
      const thinkingText = Array.isArray(message.content)
        ? message.content
            .filter((block: any) => block?.type === "thinking")
            .map((block: any) => block.thinking)
            .join("\n\n")
        : "";
      const tools: ToolEntry[] = Array.isArray(message.content)
        ? message.content
            .filter((block: any) => block?.type === "toolCall")
            .map((block: any) => ({
              id: block.id,
              name: block.name,
              args: block.arguments,
              status: "ok" as const,
            }))
        : [];
      if (text || thinkingText || tools.length) {
        next.push({
          key: nextKey("assistant"),
          kind: "assistant",
          text,
          thinking: thinkingText,
          tools,
          streaming: false,
        });
      }
    }
  }
  return next;
}

const NOTES_KEY = "pi-notes";
const NOTES_OPEN_KEY = "pi-notes-open";
const MODE_KEY = "pi-mode";
const THEME_KEY = "pi-theme";

export default function App() {
  const records = useRef<Map<string, ProjectRecord>>(new Map());
  const activeRef = useRef<string>("");
  const modeRef = useRef<AgentMode>("build");

  const [, setRev] = useState(0);
  const [activeWs, setActiveWs] = useState("");
  const [projects, setProjects] = useState<ProjectInfo[]>([]);
  const [theme, setTheme] = useState<"light" | "dark">(
    () => (localStorage.getItem(THEME_KEY) as "light" | "dark") || "light",
  );
  const [mode, setMode] = useState<AgentMode>(() => {
    const stored = localStorage.getItem(MODE_KEY);
    return stored === "plan" || stored === "creator" ? stored : "build";
  });
  const [notes, setNotes] = useState<Note[]>(() => {
    try {
      const parsed = JSON.parse(localStorage.getItem(NOTES_KEY) ?? "[]");
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  });
  const [notesOpen, setNotesOpen] = useState(() => localStorage.getItem(NOTES_OPEN_KEY) !== "0");
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const [selection, setSelection] = useState<{ text: string; x: number; y: number } | null>(null);
  const [focusNote, setFocusNote] = useState<{ text: string; nonce: number } | null>(null);
  const [extensions, setExtensions] = useState<ExtensionInfo[]>([]);
  const [extensionDirs, setExtensionDirs] = useState<{ global?: string | null; project?: string | null }>({});
  const [extOpen, setExtOpen] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [plugins, setPlugins] = useState<PluginManifest[]>([]);
  const [openPluginDir, setOpenPluginDir] = useState<string | null>(null);
  const [pluginPanel, setPluginPanel] = useState<PluginPanel | null>(null);
  const [pluginLoading, setPluginLoading] = useState(false);
  const [pluginError, setPluginError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  const [models, setModels] = useState<ModelInfo[]>([]);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [dialog, setDialog] = useState<ExtensionDialog | null>(null);

  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [searching, setSearching] = useState(false);

  useEffect(() => {
    modeRef.current = mode;
    localStorage.setItem(MODE_KEY, mode);
  }, [mode]);

  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle("dark", theme === "dark");
    localStorage.setItem(THEME_KEY, theme);
  }, [theme]);

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (event: MouseEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setMenuOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [menuOpen]);

  useEffect(() => {
    try {
      localStorage.setItem(NOTES_KEY, JSON.stringify(notes));
    } catch {
      /* quota / private mode */
    }
  }, [notes]);

  useEffect(() => {
    localStorage.setItem(NOTES_OPEN_KEY, notesOpen ? "1" : "0");
  }, [notesOpen]);

  // Notes saved before projects were tracked have no owner. Adopt them into the
  // currently open project once, instead of showing them in every project.
  useEffect(() => {
    if (!activeWs) return;
    setNotes((prev) => {
      let changed = false;
      const next = prev.map((note) => {
        if (note.project) return note;
        changed = true;
        return { ...note, project: activeWs };
      });
      return changed ? next : prev;
    });
  }, [activeWs]);

  /* ---------------------------------------------------------------- */
  /* per-project record helpers                                        */
  /* ---------------------------------------------------------------- */

  const bump = useCallback(() => setRev((value) => value + 1), []);

  const rec = useCallback((key: string) => {
    let record = records.current.get(key);
    if (!record) {
      record = blankRecord(key);
      records.current.set(key, record);
    }
    return record;
  }, []);

  const update = useCallback(
    (key: string, mutate: (record: ProjectRecord) => void) => {
      const record = rec(key);
      mutate(record);
      if (key === activeRef.current) bump();
    },
    [rec, bump],
  );

  const ensureDraft = useCallback(
    (key: string) => {
      const record = rec(key);
      if (!record.draft) {
        record.draft = { key: nextKey("assistant"), text: "", thinking: "", tools: new Map() };
      }
      return record.draft;
    },
    [rec],
  );

  const syncDraft = useCallback(
    (key: string) => {
      const draft = rec(key).draft;
      if (!draft) return;
      const snapshot: Block = {
        key: draft.key,
        kind: "assistant",
        text: draft.text,
        thinking: draft.thinking,
        tools: [...draft.tools.values()],
        streaming: true,
      };
      update(key, (record) => {
        const index = record.blocks.findIndex((block) => block.key === draft.key);
        if (index === -1) record.blocks.push(snapshot);
        else record.blocks[index] = snapshot;
      });
    },
    [rec, update],
  );

  const finalizeDraft = useCallback(
    (key: string) => {
      const record = rec(key);
      const draft = record.draft;
      record.draft = null;
      if (!draft) return;
      update(key, (next) => {
        next.blocks = next.blocks.map((block) =>
          block.key === draft.key && block.kind === "assistant" ? { ...block, streaming: false } : block,
        );
      });
    },
    [rec, update],
  );

  const pushNotice = useCallback(
    (key: string, text: string, tone: "error" | "info" = "info") => {
      update(key, (record) => {
        record.blocks.push({ key: nextKey("notice"), kind: "notice", text, tone });
      });
    },
    [update],
  );

  /* ---------------------------------------------------------------- */
  /* data refresh                                                      */
  /* ---------------------------------------------------------------- */

  const loadHistory = useCallback(
    async (key: string) => {
      if (key !== activeRef.current) return;
      // A background project already streamed its live blocks into the record;
      // replacing them with a transcript that lacks the partial turn would lose
      // text. Only hydrate when nothing is on screen yet.
      if (rec(key).blocks.length > 0) return;
      try {
        const data = await getMessages();
        if (key !== activeRef.current) return;
        const next = blocksFromMessages(Array.isArray(data?.messages) ? data.messages : []);
        update(key, (record) => {
          record.blocks = next;
          record.draft = null;
        });
      } catch {
        /* history is best-effort */
      }
    },
    [rec, update],
  );

  const refreshState = useCallback(
    async (key: string) => {
      if (key !== activeRef.current) return;
      try {
        const data = await getState();
        if (key !== activeRef.current) return;
        update(key, (record) => {
          if (data.model) record.model = data.model;
          if (data.thinkingLevel) record.thinking = data.thinkingLevel;
          if (data.sessionFile) record.sessionPath = data.sessionFile;
          record.streaming = Boolean(data.isStreaming);
          record.queue = data.pendingMessageCount ?? 0;
        });
      } catch {
        /* not ready */
      }
      try {
        const stats = await getStats();
        update(key, (record) => {
          record.stats = stats;
        });
      } catch {
        /* ignore */
      }
    },
    [update],
  );

  const refreshSessions = useCallback(
    async (key: string) => {
      try {
        const data = await listSessions();
        update(key, (record) => {
          record.sessions = data.sessions ?? [];
          record.sessionTotal = data.total ?? 0;
          record.sessionsLoaded = true;
        });
      } catch {
        update(key, (record) => {
          record.sessionsLoaded = true;
        });
      }
    },
    [update],
  );

  const refreshCommands = useCallback(
    async (key: string) => {
      if (key !== activeRef.current) return;
      try {
        const data = await getCommands();
        update(key, (record) => {
          record.commands = data.commands ?? [];
        });
      } catch {
        /* optional */
      }
    },
    [update],
  );

  const refreshFiles = useCallback(
    async (key: string) => {
      if (key !== activeRef.current) return;
      try {
        const data = await listFiles(5000);
        update(key, (record) => {
          record.files = data.files ?? [];
          record.filesTruncated = Boolean(data.truncated);
        });
      } catch {
        /* ignore */
      }
    },
    [update],
  );

  const refreshExtensions = useCallback(async () => {
    try {
      const data = await listExtensions();
      setExtensions(data.extensions ?? []);
      setExtensionDirs({ global: data.globalDir, project: data.projectDir });
    } catch {
      /* ignore */
    }
  }, []);

  /** Discover UI plugins (extension dirs with `plugin.json`). Each result is a
   * sidebar button; the active one is cleared when it disappears on a project
   * switch or after the user deletes it. */
  const refreshPlugins = useCallback(async () => {
    try {
      const data = await listPlugins();
      const list = data.plugins ?? [];
      setPlugins(list);
      setOpenPluginDir((current) =>
        current && list.some((plugin) => plugin.dir === current) ? current : null,
      );
      return list;
    } catch {
      return [];
    }
  }, []);

  const openPlugin = useCallback(async (plugin: PluginManifest) => {
    setOpenPluginDir(plugin.dir);
    setPluginPanel(null);
    setPluginError(null);
    setPluginLoading(true);
    try {
      setPluginPanel(await readPluginPanel(plugin.dir));
    } catch (error) {
      setPluginError(String(error));
    } finally {
      setPluginLoading(false);
    }
  }, []);

  const reloadOpenPlugin = useCallback(async () => {
    if (!openPluginDir) return;
    setPluginLoading(true);
    setPluginError(null);
    try {
      setPluginPanel(await readPluginPanel(openPluginDir));
    } catch (error) {
      setPluginError(String(error));
    } finally {
      setPluginLoading(false);
    }
  }, [openPluginDir]);

  const closePlugin = useCallback(() => {
    setOpenPluginDir(null);
    setPluginPanel(null);
    setPluginError(null);
  }, []);

  const refreshProjectList = useCallback(async () => {
    try {
      const data = await listProjects();
      setProjects(data.projects ?? []);
      return data;
    } catch {
      return null;
    }
  }, []);

  const refreshAll = useCallback(
    (key: string) => {
      void refreshState(key);
      void refreshSessions(key);
      void refreshCommands(key);
      void refreshFiles(key);
      void loadHistory(key);
      void refreshExtensions();
      void refreshPlugins();
    },
    [
      loadHistory,
      refreshCommands,
      refreshExtensions,
      refreshFiles,
      refreshPlugins,
      refreshSessions,
      refreshState,
    ],
  );

  /* ---------------------------------------------------------------- */
  /* event stream                                                      */
  /* ---------------------------------------------------------------- */

  const handleEvent = useCallback(
    (event: any) => {
      const key = String(event?.workspace || activeRef.current || "");
      if (!key) return;

      switch (event?.type) {
        case "agent_start":
          update(key, (record) => {
            record.streaming = true;
          });
          break;

        case "agent_settled":
          update(key, (record) => {
            record.streaming = false;
          });
          finalizeDraft(key);
          if (event.aborted) pushNotice(key, "已停止");
          if (key === activeRef.current) {
            void refreshState(key);
            void refreshSessions(key);
            void refreshPlugins();
            void refreshExtensions();
          }
          break;

        case "message_start": {
          if (event.message?.role === "assistant") {
            ensureDraft(key);
            syncDraft(key);
          }
          break;
        }

        case "message_update": {
          const stream = event.assistantMessageEvent ?? {};
          const draft = ensureDraft(key);
          switch (stream.type) {
            case "text_delta":
              draft.text += stream.delta ?? "";
              break;
            case "text_end":
              if (typeof stream.content === "string") draft.text = stream.content;
              break;
            case "thinking_delta":
              draft.thinking += stream.delta ?? "";
              break;
            case "thinking_end":
              if (typeof stream.content === "string") draft.thinking = stream.content;
              break;
            case "toolcall_start":
              if (stream.id) {
                draft.tools.set(stream.id, {
                  id: stream.id,
                  name: stream.toolName ?? "tool",
                  status: "running",
                });
              }
              break;
            case "toolcall_end":
              if (stream.toolCall) {
                draft.tools.set(stream.toolCall.id, {
                  id: stream.toolCall.id,
                  name: stream.toolCall.name ?? "tool",
                  args: stream.toolCall.arguments,
                  status: "running",
                });
              }
              break;
            case "error":
              pushNotice(key, String(stream.error ?? stream.reason ?? "流式输出出错"), "error");
              break;
            default:
              break;
          }
          syncDraft(key);
          break;
        }

        case "message_end": {
          const message = event.message;
          if (!message) break;
          if (message.role === "user") {
            const text = textOfContent(message.content).trim();
            const record = rec(key);
            if (!text || text === record.lastUserText) {
              record.lastUserText = "";
              break;
            }
            update(key, (next) => {
              next.blocks.push({ key: nextKey("user"), kind: "user", text });
            });
          } else if (message.role === "assistant") {
            const draft = ensureDraft(key);
            const content = Array.isArray(message.content) ? message.content : [];
            const text = content
              .filter((block: any) => block?.type === "text")
              .map((block: any) => block.text)
              .join("");
            const thinkingText = content
              .filter((block: any) => block?.type === "thinking")
              .map((block: any) => block.thinking)
              .join("\n\n");
            if (text) draft.text = text;
            if (thinkingText) draft.thinking = thinkingText;
            for (const block of content) {
              if (block?.type === "toolCall") {
                const existing = draft.tools.get(block.id);
                draft.tools.set(block.id, {
                  id: block.id,
                  name: block.name,
                  args: block.arguments,
                  status: existing?.status ?? "ok",
                  result: existing?.result,
                  durationMs: existing?.durationMs,
                });
              }
            }
            syncDraft(key);
            finalizeDraft(key);
          }
          break;
        }

        case "tool_execution_start": {
          const draft = ensureDraft(key);
          draft.tools.set(event.toolCallId, {
            id: event.toolCallId,
            name: event.toolName ?? "tool",
            args: event.args,
            status: "running",
          });
          syncDraft(key);
          break;
        }

        case "tool_execution_update": {
          const draft = ensureDraft(key);
          const existing = draft.tools.get(event.toolCallId);
          const text = resultText(event.partialResult);
          draft.tools.set(event.toolCallId, {
            id: event.toolCallId,
            name: event.toolName ?? existing?.name ?? "tool",
            args: existing?.args ?? event.args,
            status: "running",
            result: text || existing?.result,
          });
          syncDraft(key);
          break;
        }

        case "tool_execution_end": {
          const draft = ensureDraft(key);
          const existing = draft.tools.get(event.toolCallId);
          draft.tools.set(event.toolCallId, {
            id: event.toolCallId,
            name: event.toolName ?? existing?.name ?? "tool",
            args: existing?.args ?? event.args,
            status: event.isError ? "error" : "ok",
            result: resultText(event.result) || existing?.result,
            durationMs: event.durationMs,
          });
          syncDraft(key);
          break;
        }

        case "thinking_level_changed":
          update(key, (record) => {
            record.thinking = event.level ?? "";
          });
          break;

        case "queue_update":
          update(key, (record) => {
            record.queue = (event.steering?.length ?? 0) + (event.followUp?.length ?? 0);
          });
          break;

        case "compaction_start":
          pushNotice(key, `正在压缩上下文（${event.reason ?? "manual"}）`);
          break;

        case "compaction_end":
          if (event.errorMessage) pushNotice(key, `压缩失败：${event.errorMessage}`, "error");
          else if (event.result) pushNotice(key, "上下文已压缩");
          break;

        case "auto_retry_start":
          pushNotice(key, `重试 ${event.attempt}/${event.maxAttempts} · ${event.errorMessage ?? ""}`);
          break;

        case "auto_retry_end":
          if (!event.success) pushNotice(key, event.finalError ?? "重试失败", "error");
          break;

        case "extension_error":
          pushNotice(key, `扩展错误（${event.event}）：${event.error}`, "error");
          break;

        case "extension_ui_request": {
          const method = event.method;
          if (key !== activeRef.current) break;
          if (method === "select" || method === "confirm" || method === "input" || method === "editor") {
            setDialog({
              id: event.id,
              method,
              title: event.title,
              message: event.message,
              options: event.options,
              placeholder: event.placeholder,
              prefill: event.prefill,
              timeout: event.timeout,
            });
          } else if (method === "notify") {
            pushNotice(key, String(event.message ?? ""), event.notifyType === "error" ? "error" : "info");
          } else if (method === "setTitle" && typeof event.title === "string") {
            document.title = event.title;
          } else if (method === "set_editor_text" && typeof event.text === "string") {
            update(key, (record) => {
              record.input = event.text;
            });
          } else if (method === "setStatus" && typeof event.statusKey === "string") {
            update(key, (record) => {
              if (typeof event.statusText === "string" && event.statusText.trim()) {
                record.statuses[event.statusKey] = event.statusText;
              } else {
                delete record.statuses[event.statusKey];
              }
            });
          } else if (method === "setWidget" && typeof event.widgetKey === "string") {
            update(key, (record) => {
              if (Array.isArray(event.widgetLines) && event.widgetLines.length > 0) {
                record.widgets[event.widgetKey] = event.widgetLines.map((line: unknown) => String(line));
              } else {
                delete record.widgets[event.widgetKey];
              }
            });
          }
          break;
        }

        default:
          break;
      }
    },
    [
      ensureDraft,
      finalizeDraft,
      pushNotice,
      rec,
      refreshExtensions,
      refreshPlugins,
      refreshSessions,
      refreshState,
      syncDraft,
      update,
    ],
  );

  const handleStatus = useCallback(
    (next: PiStatus) => {
      const key = next.workspace || activeRef.current;
      if (!key) return;
      if (!activeRef.current) {
        activeRef.current = key;
        setActiveWs(key);
      }
      update(key, (record) => {
        record.status = next;
      });
      if (next.phase === "ready") {
        refreshAll(key);
        void refreshProjectList();
      }
      if (next.phase === "error") {
        pushNotice(key, next.error ?? "Pi 启动失败", "error");
      }
      if (next.phase === "exited") {
        update(key, (record) => {
          record.streaming = false;
        });
        finalizeDraft(key);
        const detail = next.stderr?.trim();
        pushNotice(
          key,
          `Pi 进程已退出（${next.signal ?? next.code}）${detail ? `：${detail}` : ""}，点击左上角即可重启`,
          "error",
        );
      }
    },
    [finalizeDraft, pushNotice, refreshAll, refreshProjectList, update],
  );

  useEffect(() => {
    let disposed = false;
    const unlisteners: Array<() => void> = [];

    (async () => {
      unlisteners.push(
        await onPiEvent((event) => {
          if (!disposed) handleEvent(event);
        }),
      );
      unlisteners.push(
        await onPiStatus((next) => {
          if (!disposed) handleStatus(next);
        }),
      );
      unlisteners.push(
        await onPiLog((entry) => {
          if (!disposed && entry.stream === "stderr" && /error|panic/i.test(entry.text)) {
            console.warn("[pi]", entry.text);
          }
        }),
      );
    })();

    return () => {
      disposed = true;
      unlisteners.forEach((unlisten) => unlisten());
    };
  }, [handleEvent, handleStatus]);

  /* initial project list */
  useEffect(() => {
    let disposed = false;
    void (async () => {
      const data = await refreshProjectList();
      if (disposed || !data) return;
      const list = data.projects ?? [];
      const initial =
        data.active && list.some((project) => project.path === data.active)
          ? data.active
          : list[0]?.path ?? "";
      if (!initial) return;
      activeRef.current = initial;
      setActiveWs(initial);
      rec(initial);
      refreshAll(initial);
    })();
    return () => {
      disposed = true;
    };
  }, [rec, refreshAll, refreshProjectList]);

  /* ---------------------------------------------------------------- */
  /* notes                                                             */
  /* ---------------------------------------------------------------- */

  const addNote = useCallback(
    (text: string) => {
      const clean = text.trim();
      if (!clean) return;
      const key = activeRef.current;
      const record = records.current.get(key);
      const session = record?.sessions.find((item) => item.path === record.sessionPath);
      const title = session?.name || session?.title;
      setNotes((prev) => [
        {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          text: clean,
          source: `${basename(key) || "Pi"}${title ? ` · ${title}` : ""}`,
          project: key,
          sessionPath: record?.sessionPath ?? undefined,
          anchor: clean.replace(/\s+/g, " ").slice(0, 160),
          createdAt: Date.now(),
        },
        ...prev,
      ]);
      window.getSelection()?.removeAllRanges();
      setSelection(null);
    },
    [],
  );

  useEffect(() => {
    const onMouseUp = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest(".notes-panel, .composer-wrap, .suggest, .note-edit")) return;
      const selected = window.getSelection();
      const text = selected?.toString().trim() ?? "";
      if (!text || text.length < 2 || !selected || selected.rangeCount === 0) {
        setSelection(null);
        return;
      }
      const anchor = selected.anchorNode;
      const element =
        anchor?.nodeType === Node.TEXT_NODE ? anchor.parentElement : (anchor as HTMLElement | null);
      if (!element?.closest(".chat-scroll")) {
        setSelection(null);
        return;
      }
      const rect = selected.getRangeAt(0).getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) {
        setSelection(null);
        return;
      }
      setSelection({
        text,
        x: Math.min(window.innerWidth - 90, Math.max(90, rect.left + rect.width / 2)),
        y: Math.max(52, rect.top - 12),
      });
    };
    document.addEventListener("mouseup", onMouseUp);
    return () => document.removeEventListener("mouseup", onMouseUp);
  }, []);

  /* ---------------------------------------------------------------- */
  /* actions                                                           */
  /* ---------------------------------------------------------------- */

  const resolveDialog = useCallback(
    (payload: Record<string, unknown>) => {
      setDialog(null);
      void answerDialog(payload, activeRef.current).catch((error) =>
        pushNotice(activeRef.current, String(error), "error"),
      );
    },
    [pushNotice],
  );

  const sendPrompt = useCallback(
    async (raw: string) => {
      const key = activeRef.current;
      const record = rec(key);
      const text = raw.trim();
      if (!text && record.attachments.length === 0) return;
      if (record.status.phase !== "ready") {
        pushNotice(key, "Pi 还没连接好", "error");
        return;
      }
      const attachments = record.attachments;
      const images = attachments.map((att) => ({
        type: "image" as const,
        data: att.data,
        mimeType: att.mimeType,
      }));
      const thumbs = attachments.map((att) => att.dataUrl);
      const prefix = MODE_PREFIX[modeRef.current];
      const message = prefix && text ? `${prefix}${text}` : text;
      update(key, (next) => {
        next.input = "";
        next.attachments = [];
        // Compare against what actually reaches pi (plan mode prepends a
        // directive), otherwise the echoed message would duplicate the bubble.
        next.lastUserText = message;
        next.blocks.push({
          key: nextKey("user"),
          kind: "user",
          text,
          images: thumbs.length ? thumbs : undefined,
        });
      });
      try {
        await cmd(
          {
            type: "prompt",
            message: message || "(image attached)",
            ...(images.length > 0 ? { images } : {}),
            ...(record.streaming ? { streamingBehavior: "steer" } : {}),
          },
          120_000,
          key,
        );
        update(key, (next) => {
          next.streaming = true;
        });
      } catch (error) {
        pushNotice(key, String(error), "error");
      }
    },
    [pushNotice, rec, update],
  );

  const submit = useCallback(() => {
    const record = rec(activeRef.current);
    void sendPrompt(record.input);
  }, [rec, sendPrompt]);

  /** Turn a clipboard / drop payload into attachments via the Rust reader. */
  const addAttachmentFiles = useCallback(
    async (incoming: File[]) => {
      const key = activeRef.current;
      const images = incoming.filter((file) => file.type.startsWith("image/"));
      if (images.length === 0) return;
      const loaded: Attachment[] = [];
      for (const file of images) {
        const path = (file as File & { path?: string }).path;
        try {
          if (path) {
            const info = await readImage(path);
            loaded.push({
              id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
              name: info.name,
              mimeType: info.mimeType,
              data: info.data,
              dataUrl: info.dataUrl,
              bytes: info.bytes,
            });
          } else {
            const dataUrl = await new Promise<string>((resolve, reject) => {
              const reader = new FileReader();
              reader.onload = () => resolve(String(reader.result ?? ""));
              reader.onerror = () => reject(reader.error);
              reader.readAsDataURL(file);
            });
            const data = dataUrl.slice(dataUrl.indexOf(",") + 1);
            loaded.push({
              id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
              name: file.name || "clipboard-image",
              mimeType: file.type || "image/png",
              data,
              dataUrl,
              bytes: file.size,
            });
          }
        } catch (error) {
          pushNotice(key, `无法读取图片：${error}`, "error");
        }
      }
      if (loaded.length > 0) {
        update(key, (record) => {
          record.attachments = [...record.attachments, ...loaded];
        });
      }
    },
    [pushNotice, update],
  );

  const dropAttachmentPaths = useCallback(
    async (paths: string[]) => {
      const key = activeRef.current;
      for (const path of paths) {
        try {
          const info = await readImage(path);
          update(key, (record) => {
            record.attachments = [
              ...record.attachments,
              {
                id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
                name: info.name,
                mimeType: info.mimeType,
                data: info.data,
                dataUrl: info.dataUrl,
                bytes: info.bytes,
              },
            ];
          });
        } catch {
          /* non-images are dropped silently */
        }
      }
    },
    [update],
  );

  const detach = useCallback(
    (id: string) => {
      update(activeRef.current, (record) => {
        record.attachments = record.attachments.filter((att) => att.id !== id);
      });
    },
    [update],
  );

  // Tauri intercepts OS drops before the DOM sees them.
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void (async () => {
      try {
        const stopListening = await getCurrentWebview().onDragDropEvent((event) => {
          if (disposed) return;
          if (event.payload.type === "enter") setDragging(true);
          if (event.payload.type === "leave") setDragging(false);
          if (event.payload.type === "drop") {
            setDragging(false);
            void dropAttachmentPaths(event.payload.paths ?? []);
          }
        });
        if (disposed) stopListening();
        else unlisten = stopListening;
      } catch {
        /* webview drag API unavailable */
      }
    })();
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [dropAttachmentPaths]);

  const stop = useCallback(async () => {
    try {
      await cmd({ type: "abort" }, 60_000, activeRef.current);
    } catch (error) {
      pushNotice(activeRef.current, String(error), "error");
    }
  }, [pushNotice]);

  const compact = useCallback(async () => {
    try {
      await cmd({ type: "compact" }, 300_000, activeRef.current);
    } catch (error) {
      pushNotice(activeRef.current, String(error), "error");
    }
  }, [pushNotice]);

  const cycleThinking = useCallback(async () => {
    try {
      const data = await cmd<{ level?: string } | null>(
        { type: "cycle_thinking_level" },
        30_000,
        activeRef.current,
      );
      if (data?.level) {
        update(activeRef.current, (record) => {
          record.thinking = data.level ?? "";
        });
      }
    } catch {
      pushNotice(activeRef.current, "当前模型不支持思考级别");
    }
  }, [pushNotice, update]);

  const openModels = useCallback(async () => {
    const key = activeRef.current;
    if (rec(key).streaming) {
      pushNotice(key, "先停止当前回合再切换模型");
      return;
    }
    if (models.length === 0) {
      try {
        const data = await getAvailableModels();
        setModels(data.models ?? []);
      } catch (error) {
        pushNotice(key, String(error), "error");
        return;
      }
    }
    setPickerOpen(true);
  }, [models.length, pushNotice, rec]);

  const pickModel = useCallback(
    async (picked: ModelInfo) => {
      setPickerOpen(false);
      try {
        const data = await cmd<ModelInfo>(
          { type: "set_model", provider: picked.provider, modelId: picked.id },
          30_000,
          activeRef.current,
        );
        update(activeRef.current, (record) => {
          record.model = data ?? picked;
        });
      } catch (error) {
        pushNotice(activeRef.current, String(error), "error");
      }
    },
    [pushNotice, update],
  );

  const newSession = useCallback(async () => {
    closePlugin();
    const key = activeRef.current;
    try {
      await cmd({ type: "new_session" }, 60_000, key);
      update(key, (record) => {
        record.blocks = [];
        record.draft = null;
        record.lastUserText = "";
      });
      await refreshState(key);
      await refreshSessions(key);
    } catch (error) {
      pushNotice(key, String(error), "error");
    }
  }, [closePlugin, pushNotice, refreshSessions, refreshState, update]);

  /**
   * Switching into or out of creator mode crosses a context boundary: the
   * plugin-authoring conversation shares nothing useful with the project task,
   * so start a fresh session instead of carrying the old transcript along.
   * build <-> plan keeps context (plan then implement is the normal flow).
   */
  const switchMode = useCallback(
    async (next: AgentMode) => {
      const current = modeRef.current;
      if (next === current) return;
      modeRef.current = next;
      setMode(next);

      const crossesCreator = next === "creator" || current === "creator";
      if (!crossesCreator) return;

      const key = activeRef.current;
      const record = rec(key);
      if (record.blocks.length === 0 && !record.sessionPath) {
        if (next === "creator") {
          pushNotice(key, "创造者模式：描述你想让 Pi 制作的插件");
        }
        return;
      }
      if (record.streaming) {
        try {
          await cmd({ type: "abort" }, 60_000, key);
        } catch {
          /* the mode switch should still land */
        }
      }
      await newSession();
      pushNotice(
        key,
        next === "creator"
          ? "已新建会话，进入创造者模式：描述你想让 Pi 制作的插件"
          : "已退出创造者模式，并为新任务新建了会话（旧会话仍在左侧列表）",
      );
    },
    [newSession, pushNotice, rec],
  );

  const selectSession = useCallback(
    async (session: SessionSummary) => {
      closePlugin();
      const key = activeRef.current;
      try {
        await cmd({ type: "switch_session", sessionPath: session.path }, 60_000, key);
        update(key, (record) => {
          record.sessionPath = session.path;
          record.blocks = [];
          record.draft = null;
          record.lastUserText = "";
        });
        await loadHistory(key);
        await refreshState(key);
      } catch (error) {
        pushNotice(key, String(error), "error");
      }
    },
    [closePlugin, loadHistory, pushNotice, refreshState, update],
  );

  /**
   * Trace a note back to its origin: switch project and session if needed, then
   * hand the anchor snippet to ChatWindow to scroll to and flash that block.
   */
  const traceNote = useCallback(
    async (note: Note) => {
      const anchor = (note.anchor || note.text).replace(/\s+/g, " ").trim();
      let key = activeRef.current;
      if (note.project && note.project !== key) {
        try {
          await switchProject(note.project);
          activeRef.current = note.project;
          setActiveWs(note.project);
          closePlugin();
          setQuery("");
          setHits([]);
          rec(note.project);
          await refreshProjectList();
          key = note.project;
        } catch (error) {
          pushNotice(key, String(error), "error");
          return;
        }
      }

      if (note.sessionPath) {
        const record = rec(key);
        if (note.sessionPath !== record.sessionPath) {
          try {
            await cmd({ type: "switch_session", sessionPath: note.sessionPath }, 60_000, key);
            update(key, (next) => {
              next.sessionPath = note.sessionPath!;
              next.blocks = [];
              next.draft = null;
              next.lastUserText = "";
            });
          } catch (error) {
            pushNotice(key, `无法打开原会话：${error}`, "error");
          }
        }
      }

      await loadHistory(key);
      await refreshState(key);
      await refreshSessions(key);
      void refreshCommands(key);
      void refreshFiles(key);
      closePlugin();
      setFocusNote({ text: anchor, nonce: Date.now() });
    },
    [
      closePlugin,
      loadHistory,
      pushNotice,
      rec,
      refreshCommands,
      refreshFiles,
      refreshProjectList,
      refreshSessions,
      refreshState,
      update,
    ],
  );

  const chooseWorkspace = useCallback(async () => {
    try {
      const picked = await pickWorkspace();
      if (!picked) return;
      activeRef.current = picked;
      setActiveWs(picked);
      closePlugin();
      rec(picked);
      await refreshProjectList();
      setQuery("");
      setHits([]);
      refreshAll(picked);
    } catch (error) {
      pushNotice(activeRef.current, String(error), "error");
    }
  }, [closePlugin, pushNotice, rec, refreshAll, refreshProjectList]);

  const switchProjectTo = useCallback(
    async (path: string) => {
      if (path === activeRef.current) return;
      try {
        await switchProject(path);
        activeRef.current = path;
        setActiveWs(path);
        closePlugin();
        setQuery("");
        setHits([]);
        rec(path);
        await refreshProjectList();
        refreshAll(path);
      } catch (error) {
        pushNotice(activeRef.current, String(error), "error");
      }
    },
    [closePlugin, pushNotice, rec, refreshAll, refreshProjectList],
  );

  const removeProjectEntry = useCallback(
    async (path: string) => {
      try {
        const data = await removeProject(path);
        records.current.delete(path);
        await refreshProjectList();
        if (data.active && data.active !== activeRef.current) {
          activeRef.current = data.active;
          setActiveWs(data.active);
          rec(data.active);
          refreshAll(data.active);
        }
      } catch (error) {
        pushNotice(activeRef.current, String(error), "error");
      }
    },
    [pushNotice, rec, refreshAll, refreshProjectList],
  );

  const restart = useCallback(async () => {
    const key = activeRef.current;
    try {
      setRestarting(true);
      pushNotice(key, "正在重启 Pi…");
      await restartPi(key);
    } catch (error) {
      pushNotice(key, String(error), "error");
    } finally {
      setRestarting(false);
    }
  }, [pushNotice]);

  const renameSession = useCallback(
    async (session: SessionSummary, name: string) => {
      const key = activeRef.current;
      try {
        if (session.path !== rec(key).sessionPath) {
          await cmd({ type: "switch_session", sessionPath: session.path }, 60_000, key);
          update(key, (record) => {
            record.sessionPath = session.path;
            record.blocks = [];
          });
          await loadHistory(key);
        }
        await setSessionName(name);
        await refreshSessions(key);
      } catch (error) {
        pushNotice(key, String(error), "error");
      }
    },
    [loadHistory, pushNotice, rec, refreshSessions, update],
  );

  const deleteSessionEntry = useCallback(
    async (session: SessionSummary) => {
      const key = activeRef.current;
      try {
        const trashed = await deleteSession(session.path);
        if (session.path === rec(key).sessionPath) {
          closePlugin();
          await cmd({ type: "new_session" }, 60_000, key);
          update(key, (record) => {
            record.sessionPath = null;
            record.blocks = [];
            record.draft = null;
            record.lastUserText = "";
          });
          await refreshState(key);
        }
        await refreshSessions(key);
        pushNotice(key, `已删除会话（移到废纸篓：${basename(trashed) || trashed}）`);
      } catch (error) {
        pushNotice(key, String(error), "error");
      }
    },
    [closePlugin, pushNotice, rec, refreshSessions, refreshState, update],
  );

  const exportSession = useCallback(async () => {
    const key = activeRef.current;
    try {
      const data = await exportHtml();
      const path = data?.path ?? data?.outputPath;
      pushNotice(key, path ? `已导出 ${path}` : "已导出会话");
      if (path) void revealInFinder(path).catch(() => undefined);
    } catch (error) {
      pushNotice(key, String(error), "error");
    }
  }, [pushNotice]);

  const createPlugin = useCallback(
    async (draft: PluginDraft) => {
      setExtOpen(false);
      // Creator mode already starts a fresh session; ask for it before sending
      // so the new prompt lands in the new transcript.
      await switchMode("creator");
      const target =
        draft.scope === "global"
          ? "~/.pi/agent/extensions/"
          : ".pi/extensions/";
      const folder = draft.name ? draft.name : "<name>";
      const lines = [
        draft.name ? `插件名称：${draft.name}` : "",
        `作用范围：${draft.scope === "global" ? "全局" : "当前项目"}`,
        `目标目录：${target}${folder}/`,
        `必须文件：${target}${folder}/plugin.json 和 ${target}${folder}/panel.md`,
        "",
        "需求：",
        draft.description,
      ].filter((line) => line !== "");
      await sendPrompt(lines.join("\n"));
      void refreshExtensions();
      void refreshPlugins();
    },
    [refreshExtensions, refreshPlugins, sendPrompt, switchMode],
  );

  /* keyboard shortcuts */
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const meta = event.metaKey || event.ctrlKey;
      if (meta && event.key.toLowerCase() === "n") {
        event.preventDefault();
        void newSession();
      }
      if (meta && event.key.toLowerCase() === "k") {
        event.preventDefault();
        void openModels();
      }
      if (meta && event.shiftKey && event.key.toLowerCase() === "p") {
        event.preventDefault();
        const order: AgentMode[] = ["build", "plan", "creator"];
        const index = order.indexOf(modeRef.current);
        void switchMode(order[(index + 1) % order.length]);
      }
      if (meta && event.shiftKey && event.key.toLowerCase() === "s") {
        const text = window.getSelection()?.toString().trim();
        if (text) {
          event.preventDefault();
          addNote(text);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [addNote, newSession, openModels]);

  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      const target = (event.target as HTMLElement)?.closest?.("a[data-external]");
      if (target) {
        event.preventDefault();
        const href = target.getAttribute("href");
        if (href) void openExternal(href);
      }
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, []);

  /* ---------------------------------------------------------------- */
  /* full-text session search                                          */
  /* ---------------------------------------------------------------- */

  useEffect(() => {
    const needle = query.trim();
    if (needle.length < 2) {
      setHits([]);
      setSearching(false);
      return;
    }
    let cancelled = false;
    setSearching(true);
    const timer = window.setTimeout(() => {
      searchSessions(needle)
        .then((data) => {
          if (!cancelled) setHits(data.hits ?? []);
        })
        .catch(() => {
          if (!cancelled) setHits([]);
        })
        .finally(() => {
          if (!cancelled) setSearching(false);
        });
    }, 220);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query]);

  /* ---------------------------------------------------------------- */
  /* render                                                            */
  /* ---------------------------------------------------------------- */

  const project: ProjectRecord = records.current.get(activeWs) ?? blankRecord(activeWs);

  const needle = query.trim().toLowerCase();
  const snippets: Record<string, string> = {};
  for (const hit of hits) snippets[hit.summary.path] = hit.snippet;

  const listed: SessionSummary[] =
    needle.length >= 2 && hits.length > 0
      ? hits.map((hit) => hit.summary)
      : project.sessions.filter((session) =>
          needle
            ? `${session.title} ${session.name ?? ""}`.toLowerCase().includes(needle)
            : true,
        );

  const contextPercent = project.stats?.contextUsage?.percent ?? null;
  const projectName = basename(activeWs) || "Pi";
  const totalTokens = project.stats?.tokens?.total ?? 0;
  const projectNoteCount = notes.filter(
    (note) => !note.project || note.project === activeWs,
  ).length;
  const streamingProjects = projects
    .filter((item) => records.current.get(item.path)?.streaming)
    .map((item) => item.path);
  const backgroundProcessing = streamingProjects.length - (project.streaming ? 1 : 0);
  const activePlugin = plugins.find((plugin) => plugin.dir === openPluginDir) ?? null;

  return (
    <div className={`app${notesOpen ? " with-notes" : " notes-collapsed"}`}>
      <Sidebar
        sessions={listed}
        snippets={snippets}
        searching={searching}
        total={project.sessionTotal}
        currentPath={project.sessionPath}
        workspace={activeWs}
        projects={projects}
        streamingProjects={streamingProjects}
        query={query}
        loading={!project.sessionsLoaded}
        onQuery={setQuery}
        onSelect={selectSession}
        onRename={renameSession}
        onDelete={deleteSessionEntry}
        onNew={newSession}
        onWorkspace={chooseWorkspace}
        onOpenExtensions={() => setExtOpen(true)}
        plugins={plugins}
        activePluginDir={openPluginDir}
        onOpenPlugin={(plugin) => void openPlugin(plugin)}
        onSwitchProject={switchProjectTo}
        onRemoveProject={removeProjectEntry}
        onRestart={restart}
      />

      <main className="main">
        <header className="topbar" data-tauri-drag-region>
          <div className="topbar-left" data-tauri-drag-region>
            <h2>{projectName}</h2>
            <span className="topbar-path">{activeWs}</span>
            {backgroundProcessing > 0 && (
              <span className="status-pill processing" title="其它项目正在处理任务">
                <span className="spinner" />
                {backgroundProcessing} 个后台处理中
              </span>
            )}
          </div>
          <div className="topbar-right">
            <span
              className={`status-pill${project.status.phase === "ready" && !project.streaming ? " ok" : ""}${
                project.streaming ? " processing" : ""
              }`}
            >
              {project.streaming ? <span className="spinner" /> : <span className="pip" />}
              {project.streaming
                ? "处理中"
                : project.status.phase === "ready"
                  ? "已连接"
                  : project.status.phase === "starting"
                    ? "连接中…"
                    : "未连接"}
            </span>
            {project.queue > 0 && <span className="status-pill queue">队列 {project.queue}</span>}
            <span className="status-pill subtle">{compactNumber(totalTokens)} tokens</span>
            <div className="topbar-menu" ref={menuRef}>
              <button
                className={`status-pill action menu-trigger${menuOpen ? " on" : ""}`}
                onClick={() => setMenuOpen((value) => !value)}
                title="更多操作"
              >
                ⋯
              </button>
              {menuOpen && (
                <div className="overflow-menu">
                  <button
                    onClick={() => {
                      setMenuOpen(false);
                      void exportSession();
                    }}
                    disabled={project.status.phase !== "ready" || project.blocks.length === 0}
                  >
                    导出会话
                  </button>
                  <button
                    onClick={() => {
                      setMenuOpen(false);
                      setExtOpen(true);
                    }}
                  >
                    插件市场…
                  </button>
                  <button
                    onClick={() => {
                      setMenuOpen(false);
                      setNotesOpen((value) => !value);
                    }}
                  >
                    笔记栏{notesOpen ? "收起" : "展开"}
                    {projectNoteCount > 0 ? `（${projectNoteCount}）` : ""}
                  </button>
                  <button
                    onClick={() => {
                      setMenuOpen(false);
                      setTheme(theme === "dark" ? "light" : "dark");
                    }}
                  >
                    切换为{theme === "dark" ? "浅色" : "深色"}主题
                  </button>
                  <button
                    onClick={() => {
                      setMenuOpen(false);
                      void restart();
                    }}
                  >
                    重启 Pi
                  </button>
                </div>
              )}
            </div>
          </div>
        </header>

        {activePlugin ? (
          <PluginPanelView
            plugin={activePlugin}
            panel={pluginPanel}
            loading={pluginLoading}
            error={pluginError}
            onBack={closePlugin}
            onRefresh={() => void reloadOpenPlugin()}
          />
        ) : (
          <>
            <ChatWindow
              blocks={project.blocks}
              streaming={project.streaming}
              focus={focusNote}
            />

            <div className="below-chat">
              <StatusStrip statuses={project.statuses} widgets={project.widgets} />
              <Composer
                value={project.input}
                streaming={project.streaming}
                model={project.model}
                thinking={project.thinking}
                contextPercent={contextPercent}
                disabled={project.status.phase !== "ready"}
                mode={mode}
                commands={project.commands}
                files={project.files}
                filesTruncated={project.filesTruncated}
                attachments={project.attachments}
                dragging={dragging}
                onChange={(value) =>
                  update(activeRef.current, (record) => {
                    record.input = value;
                  })
                }
                onSubmit={submit}
                onStop={stop}
                onOpenModels={openModels}
                onCycleThinking={cycleThinking}
                onCompact={compact}
                onSetMode={(next) => void switchMode(next)}
                onAttach={(files) => void addAttachmentFiles(files)}
                onDetach={detach}
              />
            </div>
          </>
        )}
      </main>

      {notesOpen ? (
        <NotesPanel
          notes={notes}
          workspace={activeWs}
          sessionPath={project.sessionPath}
          onDelete={(id) => setNotes((prev) => prev.filter((note) => note.id !== id))}
          onUpdate={(id, text) =>
            setNotes((prev) => prev.map((note) => (note.id === id ? { ...note, text } : note)))
          }
          onCopy={(text) => void navigator.clipboard?.writeText(text)}
          onClear={(ids) => {
            const drop = new Set(ids);
            setNotes((prev) => prev.filter((note) => !drop.has(note.id)));
          }}
          onJumpProject={(path) => {
            if (path !== activeWs) void switchProjectTo(path);
          }}
          onTrace={(note) => void traceNote(note)}
          onCollapse={() => setNotesOpen(false)}
        />
      ) : (
        <button className="notes-rail" onClick={() => setNotesOpen(true)} title="打开重要笔记">
          <span className="notes-rail-star">★</span>
          <span className="notes-rail-label">笔记</span>
          {projectNoteCount > 0 && <span className="notes-rail-count">{projectNoteCount}</span>}
        </button>
      )}

      {selection && (
        <button
          className="pin-fab"
          style={{ left: selection.x, top: selection.y }}
          onMouseDown={(event) => {
            event.preventDefault();
            event.stopPropagation();
            addNote(selection.text);
          }}
        >
          ＋ 收藏
        </button>
      )}

      {pickerOpen && (
        <ModelPicker
          models={models}
          current={project.model ? `${project.model.provider}/${project.model.id}` : ""}
          onPick={pickModel}
          onClose={() => setPickerOpen(false)}
        />
      )}

      {extOpen && (
        <ExtensionsPanel
          extensions={extensions}
          plugins={plugins}
          globalDir={extensionDirs.global}
          projectDir={extensionDirs.project}
          busy={restarting}
          onReveal={(path) => void revealInFinder(path).catch(() => undefined)}
          onRefresh={() => {
            void refreshExtensions();
            void refreshPlugins();
          }}
          onReload={() => {
            setExtOpen(false);
            void restart();
          }}
          onCreate={(draft) => void createPlugin(draft)}
          onOpenPlugin={(plugin) => {
            setExtOpen(false);
            void openPlugin(plugin);
          }}
          onClose={() => setExtOpen(false)}
        />
      )}

      {dialog && (
        <ExtensionPrompt
          dialog={dialog}
          onAnswer={resolveDialog}
          onCancel={() => resolveDialog({ id: dialog.id, cancelled: true })}
        />
      )}
    </div>
  );
}
