/**
 * The Sunday Chat window's bridge: only what a chat needs. It is a separate
 * preload from the IDE's on purpose: a reply is shown as text in this page,
 * and nothing in it can reach the IDE's files, terminal or agent tools.
 */
import { contextBridge, ipcRenderer } from 'electron';
import type { VoiceResult, VoiceStatus } from './voiceService.js';
import type { SundaySettings } from './preload.js';
import type { AgentModelOption } from '../src/services/agentModels.js';
import type { ChatSearchHit, ChatSummary, SavedChat, SavedMessage } from './chatHistory.js';

export type { ChatSearchHit, ChatSummary, SavedChat, SavedMessage };

export interface ChatReply {
  content: string;
  /** The raw error, when the reply is an error explanation. */
  error?: string;
  /** signin | offline | local | budget | daemon | ... (agentErrors.ts). */
  errorKind?: string;
  budgetPaused?: boolean;
  /** The daemon session this conversation runs in (kept with a saved chat). */
  sessionId?: string;
}

export interface ChatModels {
  /** Cloud models to offer: free ones, plus paid ones with the user's own keys. */
  cloud: AgentModelOption[];
  /** Local (Ollama) models found on this computer. */
  local: { id: string; label: string }[];
  /** Settings > Local-only: answers come from local models only. */
  localOnly: boolean;
}

export interface ChatAccess {
  signedIn: boolean;
  ownKey: boolean;
  signInAvailable: boolean;
  /** The signed-in account's display name, for the greeting. */
  name?: string;
}

export interface SundayChatAPI {
  send(req: { message: string; model: string }): Promise<ChatReply>;
  /** Each piece of the reply as it is written. Returns an unsubscribe. */
  onDelta(cb: (text: string) => void): () => void;
  /** Stop the reply being written. */
  cancel(): Promise<void>;
  /** Start a new conversation. */
  newChat(): Promise<void>;
  /** Saved chats, on this computer only (newest first; pinned ones flagged). */
  list(): Promise<ChatSummary[]>;
  search(query: string): Promise<ChatSearchHit[]>;
  /** Save the conversation (a new one gets an id once it has a reply). */
  save(req: { id?: string; messages: SavedMessage[] }): Promise<ChatSummary | null>;
  /** Open a saved chat; resumed says whether it continues its own session. */
  open(id: string): Promise<{ chat: SavedChat; resumed: boolean } | null>;
  rename(id: string, title: string): Promise<ChatSummary | null>;
  pin(id: string, pinned: boolean): Promise<ChatSummary | null>;
  remove(id: string): Promise<boolean>;
  models(): Promise<ChatModels>;
  access(): Promise<ChatAccess>;
  signIn(): Promise<{ signedIn: boolean; error?: string }>;
  /** A sign-in or sign-out happened (in this window or the IDE). */
  onAccount(cb: () => void): () => void;
  /** A provider key was saved or removed in the IDE's Settings. */
  onKeys(cb: () => void): () => void;
  settings(): Promise<SundaySettings>;
  onSettings(cb: (settings: SundaySettings) => void): () => void;
  /** Voice input, as in the IDE window. */
  voice: {
    status(): Promise<VoiceStatus>;
    prepare(): Promise<boolean>;
    transcribe(samples: Float32Array): Promise<VoiceResult>;
  };
}

const api: SundayChatAPI = {
  send: (req) => ipcRenderer.invoke('sunday:chat:send', req),
  onDelta: (cb) => {
    const listener = (_e: unknown, text: string): void => cb(text);
    ipcRenderer.on('sunday:chat-delta', listener);
    return () => ipcRenderer.removeListener('sunday:chat-delta', listener);
  },
  cancel: () => ipcRenderer.invoke('sunday:chat:cancel'),
  newChat: () => ipcRenderer.invoke('sunday:chat:new'),
  list: () => ipcRenderer.invoke('sunday:chat:list'),
  search: (query) => ipcRenderer.invoke('sunday:chat:search', query),
  save: (req) => ipcRenderer.invoke('sunday:chat:save', req),
  open: (id) => ipcRenderer.invoke('sunday:chat:open-saved', id),
  rename: (id, title) => ipcRenderer.invoke('sunday:chat:rename', id, title),
  pin: (id, pinned) => ipcRenderer.invoke('sunday:chat:pin', id, pinned),
  remove: (id) => ipcRenderer.invoke('sunday:chat:delete', id),
  models: () => ipcRenderer.invoke('sunday:chat:models'),
  access: () => ipcRenderer.invoke('sunday:chat:access'),
  signIn: () => ipcRenderer.invoke('sunday:chat:sign-in'),
  onAccount: (cb) => {
    const listener = (): void => cb();
    ipcRenderer.on('sunday:account-changed', listener);
    return () => ipcRenderer.removeListener('sunday:account-changed', listener);
  },
  onKeys: (cb) => {
    const listener = (): void => cb();
    ipcRenderer.on('sunday:keys-changed', listener);
    return () => ipcRenderer.removeListener('sunday:keys-changed', listener);
  },
  settings: () => ipcRenderer.invoke('sunday:chat:settings'),
  onSettings: (cb) => {
    const listener = (_e: unknown, s: SundaySettings): void => cb(s);
    ipcRenderer.on('sunday:settings-changed', listener);
    return () => ipcRenderer.removeListener('sunday:settings-changed', listener);
  },
  voice: {
    status: () => ipcRenderer.invoke('sunday:chat:voice-status'),
    prepare: () => ipcRenderer.invoke('sunday:chat:voice-prepare'),
    transcribe: (samples) => ipcRenderer.invoke('sunday:chat:transcribe', samples),
  },
};

contextBridge.exposeInMainWorld('sundayChat', api);
