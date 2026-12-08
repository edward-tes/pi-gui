import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  ExtensionDialog,
  ExtensionInfo,
  ModelInfo,
  PiStatus,
  PluginManifest,
  PluginPanel,
  ProjectInfo,
  SearchHit,
  SessionStats,
  SessionSummary,
} from "./types";

export async function cmd<T = unknown>(
  command: Record<string, unknown>,
  timeoutMs = 30_000,
  workspace?: string,
): Promise<T> {
  return invoke<T>("pi_send", { command, timeoutMs, workspace });
}

/**
 * Answer an extension dialog. Pi never acknowledges these, so this is a raw
 * write to its stdin rather than a request/response round trip.
 */
export const answerDialog = (payload: Record<string, unknown>, workspace?: string) =>
  invoke<void>("pi_send_raw", {
    payload: { type: "extension_ui_response", ...payload },
    workspace,
  });

/** Fire-and-forget replies that still go out on the same channel. */
export const sendRaw = (payload: Record<string, unknown>, workspace?: string) =>
  invoke<void>("pi_send_raw", { payload, workspace });

export type { ExtensionDialog };

export const getState = () =>
  cmd<{
    model?: ModelInfo;
    thinkingLevel?: string;
    isStreaming?: boolean;
    sessionFile?: string;
    sessionId?: string;
    sessionName?: string;
    messageCount?: number;
    pendingMessageCount?: number;
  }>({ type: "get_state" }, 15_000);

export const getMessages = () =>
  cmd<{ messages: any[] }>({ type: "get_messages" }, 20_000);

export const getStats = () => cmd<SessionStats>({ type: "get_session_stats" }, 15_000);

export const getAvailableModels = () =>
  cmd<{ models: ModelInfo[] }>({ type: "get_available_models" }, 20_000);

export const listSessions = () =>
  invoke<{ workspace: string; sessions: SessionSummary[]; total: number }>("list_sessions");

export const listFiles = (limit?: number) =>
  invoke<{ workspace: string; files: string[]; truncated: boolean }>("list_files", { limit });

/** Moves the transcript to the OS trash and returns where it landed. */
export const deleteSession = (path: string) => invoke<string>("delete_session", { path });

/** Full-text search over this workspace's transcripts, with snippets. */
export const searchSessions = (query: string, limit?: number) =>
  invoke<{ workspace: string; hits: SearchHit[] }>("search_sessions", { query, limit });

export type SlashCommand = {
  name: string;
  description?: string;
  source: "extension" | "prompt" | "skill";
};

export const getCommands = () =>
  cmd<{ commands: SlashCommand[] }>({ type: "get_commands" }, 20_000);

export const setSessionName = (name: string) =>
  cmd({ type: "set_session_name", name }, 15_000);

export const exportHtml = (outputPath?: string) =>
  cmd<{ path?: string; outputPath?: string }>(
    outputPath ? { type: "export_html", outputPath } : { type: "export_html" },
    60_000,
  );

export const pickWorkspace = () => invoke<string | null>("pick_workspace");

export const restartPi = (workspace?: string) =>
  invoke<{ workspace: string }>("pi_restart", { workspace });

/* ---------------------------------------------------------------- */
/* projects (each owns a pi process)                                 */
/* ---------------------------------------------------------------- */

export const listProjects = () =>
  invoke<{ active: string; projects: ProjectInfo[] }>("list_projects");

export const switchProject = (workspace: string) =>
  invoke<{ workspace: string }>("switch_project", { workspace });

export const removeProject = (workspace: string) =>
  invoke<{ active: string; projects: string[] }>("remove_project", { workspace });

/* ---------------------------------------------------------------- */
/* extensions                                                        */
/* ---------------------------------------------------------------- */

export const listExtensions = () =>
  invoke<{
    extensions: ExtensionInfo[];
    globalDir?: string | null;
    projectDir?: string | null;
  }>("list_extensions");

/** UI plugins: extension directories that ship a `plugin.json` manifest. */
export const listPlugins = () =>
  invoke<{ plugins: PluginManifest[] }>("list_plugins");

/** Read the manifest's panel file (markdown / json / text). */
export const readPluginPanel = (dir: string) =>
  invoke<PluginPanel>("read_plugin_panel", { dir });

export const revealInFinder = (path: string) =>
  invoke<void>("reveal_in_finder", { path });

export type ImageFile = {
  path: string;
  name: string;
  mimeType: string;
  data: string;
  bytes: number;
  dataUrl: string;
};

/** Read a dropped/selected image from disk as base64 (pi wants bare base64). */
export const readImage = (path: string) => invoke<ImageFile>("read_image", { path });

export const openExternal = (url: string) => invoke<void>("open_external", { url });

export const onPiEvent = (cb: (event: any) => void): Promise<UnlistenFn> =>
  listen<any>("pi:event", (e) => cb(e.payload));

export const onPiStatus = (cb: (status: PiStatus) => void): Promise<UnlistenFn> =>
  listen<PiStatus>("pi:status", (e) => cb(e.payload));

export const onPiLog = (cb: (entry: { stream: string; text: string }) => void): Promise<UnlistenFn> =>
  listen<{ stream: string; text: string }>("pi:log", (e) => cb(e.payload));
