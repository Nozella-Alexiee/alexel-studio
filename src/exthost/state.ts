// Keadaan sisi renderer untuk extension host: proses, perintah, provider, status bar, tampilan pohon.

import { create } from "zustand";

export interface StatusItem {
  id: number;
  owner?: string;
  text?: string;
  tooltip?: string;
  command?: string;
  args?: unknown[];
  alignment: number;
  priority: number;
  visible: boolean;
  color?: string;
  backgroundColor?: string;
}

export interface HostProvider {
  id: number;
  kind: string;
  selector: { language?: string; scheme?: string; pattern?: string | { base?: string; pattern: string } }[];
  owner?: string;
  triggerCharacters?: string[];
}

export interface HostCommand {
  id: string;
  owner?: string;
}

export interface QuickInputButtonWire {
  idx: number;
  tooltip?: string;
  icon?: string;
  isBack?: boolean;
}

export interface InputBoxSessionState {
  id: number;
  owner?: string;
  title?: string;
  step?: number;
  totalSteps?: number;
  enabled: boolean;
  busy: boolean;
  ignoreFocusOut: boolean;
  buttons: QuickInputButtonWire[];
  value: string;
  valueSelection?: [number, number];
  placeHolder?: string;
  password: boolean;
  prompt?: string;
  validationMessage?: string;
  validationSeverity?: number;
  visible: boolean;
}

export interface QuickPickSessionItem {
  label: string;
  description?: string;
  detail?: string;
  picked?: boolean;
  separator?: boolean;
  alwaysShow?: boolean;
}

export interface QuickPickSessionState {
  id: number;
  owner?: string;
  title?: string;
  step?: number;
  totalSteps?: number;
  enabled: boolean;
  busy: boolean;
  ignoreFocusOut: boolean;
  buttons: QuickInputButtonWire[];
  value: string;
  placeHolder?: string;
  canSelectMany: boolean;
  matchOnDescription: boolean;
  matchOnDetail: boolean;
  keepScrollPosition?: boolean;
  items: QuickPickSessionItem[];
  activeIndices: number[];
  selectedIndices: number[];
  visible: boolean;
}

export interface HostLmTool {
  name: string;
  owner?: string;
  displayName?: string;
  description?: string;
  inputSchema?: unknown;
  tags?: string[];
}

export interface HostExtMcpDef {
  providerId: string;
  owner?: string;
  label: string;
  kind: "stdio" | "http";
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  url?: string;
  headers?: Record<string, string>;
  version?: string;
}

export interface HostChatParticipant {
  id: string;
  owner?: string;
  name?: string;
  fullName?: string;
  description?: string;
  commands?: { name: string; description?: string }[];
}

export interface HostNotebookController {
  id: string;
  notebookType: string;
  label: string;
  description?: string;
  detail?: string;
  supportedLanguages?: string[];
  owner?: string;
}

export interface ExtHostState {
  running: boolean;
  starting: boolean;
  /** Jumlah ekstensi yang dimuat host. */
  count: number;
  activated: Record<string, number>;
  failed: Record<string, string>;
  status: Record<number, StatusItem>;
  commands: Record<string, HostCommand>;
  providers: Record<number, HostProvider>;
  treeViews: Record<string, { owner?: string; version: number; title?: string; description?: string; message?: string }>;
  /** Tampilan webview di sidebar yang sudah didaftarkan ekstensi (viewId → pemilik). */
  webviewViews: Record<string, { owner?: string }>;
  progress: Record<number, { title?: string; message?: string; percent?: number; location: number }>;
  contexts: Record<string, unknown>;
  languageConfigs: Record<string, unknown>;
  fileDecorationsVersion: number;
  fileDecorations: Record<string, { badge?: string; tooltip?: string; color?: string }>;
  scmControllers: Record<string, { id: string; label?: string; owner?: string; count?: number; groups?: unknown[] }>;
  commentThreads: Record<string, { id: string; uri?: string; range?: unknown; comments?: unknown[]; label?: string; canReply?: boolean; owner?: string }>;
  debugProviders: Record<number, { id: number; kind: string; debugType: string; owner?: string }>;
  envCollections: Record<string, { persistent: boolean; description?: string; entries: { variable: string; type: 1 | 2 | 3; value: string }[] }>;
  inputBoxSession: InputBoxSessionState | null;
  quickPickSession: QuickPickSessionState | null;
  lmTools: Record<string, HostLmTool>;
  extMcpDefinitions: Record<string, HostExtMcpDef[]>;
  chatParticipants: Record<string, HostChatParticipant>;
  notebookControllers: Record<string, HostNotebookController>;
}

const initial: ExtHostState = {
  running: false,
  starting: false,
  count: 0,
  activated: {},
  failed: {},
  status: {},
  commands: {},
  providers: {},
  treeViews: {},
  webviewViews: {},
  progress: {},
  contexts: {},
  languageConfigs: {},
  fileDecorationsVersion: 0,
  fileDecorations: {},
  scmControllers: {},
  commentThreads: {},
  debugProviders: {},
  envCollections: {},
  inputBoxSession: null,
  quickPickSession: null,
  lmTools: {},
  extMcpDefinitions: {},
  chatParticipants: {},
  notebookControllers: {},
};

export const useExtHost = create<ExtHostState>(() => initial);
export const resetExtHost = () => useExtHost.setState({ ...initial });
