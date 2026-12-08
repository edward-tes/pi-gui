export type ToolEntry = {
  id: string;
  name: string;
  args?: unknown;
  status: "running" | "ok" | "error";
  result?: string;
  durationMs?: number;
};

/** An image attached to a prompt, in the shape `prompt.images` expects. */
export type Attachment = {
  id: string;
  name: string;
  mimeType: string;
  /** Raw base64, no `data:` prefix — this is what pi wants. */
  data: string;
  /** Convenience for `<img src>` and thumbnails. */
  dataUrl: string;
  bytes: number;
};

export type Block =
  | { key: string; kind: "user"; text: string; images?: string[] }
  | {
      key: string;
      kind: "assistant";
      text: string;
      thinking: string;
      tools: ToolEntry[];
      streaming: boolean;
    }
  | { key: string; kind: "notice"; text: string; tone?: "error" | "info" };

export type ModelInfo = {
  provider: string;
  id: string;
  name?: string;
  contextWindow?: number;
};

export type SessionSummary = {
  id: string;
  path: string;
  cwd: string;
  title: string;
  name: string | null;
  updated_ms: number;
  messages: number;
};

/** One transcript that matched a full-text search, with context around the hit. */
export type SearchHit = {
  summary: SessionSummary;
  snippet: string;
  role: string;
};

export type PiStatus = {
  phase: "starting" | "ready" | "error" | "exited";
  workspace?: string;
  bin?: string | null;
  error?: string;
  code?: number | null;
  signal?: string | null;
  stderr?: string | null;
};

export type SessionStats = {
  tokens?: { input?: number; output?: number; total?: number };
  cost?: number;
  contextUsage?: { tokens: number | null; contextWindow: number; percent: number | null } | null;
  userMessages?: number;
  assistantMessages?: number;
  toolCalls?: number;
};

/** Dialog methods that block pi until the client answers (rpc-extension-ui). */
export type ExtensionDialog = {
  id: string;
  method: "select" | "confirm" | "input" | "editor";
  title?: string;
  message?: string;
  options?: string[];
  placeholder?: string;
  prefill?: string;
  timeout?: number;
};

/** One workspace the app remembers. Each owns its own pi process. */
export type ProjectInfo = {
  path: string;
  running: boolean;
};

/** How the next prompt is framed: normal build, read-only planning, or
 * extension authoring. */
export type AgentMode = "build" | "plan" | "creator";

/** A pinned note saved from chat selection. */
export type Note = {
  id: string;
  text: string;
  source?: string;
  /** Workspace the note was pinned in, so notes do not leak across projects. */
  project?: string;
  sessionPath?: string;
  /** Plain-text snippet kept at pin time so the note can be traced back to the
   * exact chat block, even after the note body is edited. */
  anchor?: string;
  createdAt: number;
};

export type ExtensionInfo = {
  name: string;
  path: string;
  scope: "global" | "project";
  bytes: number;
};

/** What the plugin-creation form collects before handing the task to pi. */
export type PluginDraft = {
  name: string;
  scope: "global" | "project";
  description: string;
};

/** A UI plugin discovered from `<extensions>/<name>/plugin.json`. */
export type PluginManifest = {
  id: string;
  title: string;
  icon?: string | null;
  description?: string | null;
  scope: "global" | "project";
  dir: string;
  panelType: string;
  updatedMs: number;
};

/** Rendered content of a plugin's panel file. */
export type PluginPanel = {
  type: string;
  content: string;
  updatedMs: number;
};
