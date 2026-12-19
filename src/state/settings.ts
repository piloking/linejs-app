import { DEFAULT_SETTINGS, type ConnectionSettings } from "../backend/types";

const KEY = "linejs-app:settings";
const UI_KEY = "linejs-app:ui";

export interface UiSettings {
  locale: string;
  sendKey: "enter" | "ctrl-enter";
  notifications: boolean;
  theme: "light" | "dark";
}

export const DEFAULT_UI: UiSettings = { locale: "ja", sendKey: "enter", notifications: true, theme: "light" };

function load<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? { ...fallback, ...JSON.parse(raw) } : fallback;
  } catch { return fallback; }
}

export const loadSettings = (): ConnectionSettings => load(KEY, DEFAULT_SETTINGS);
export const saveSettings = (s: ConnectionSettings) => { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch {} };
export const loadUi = (): UiSettings => load(UI_KEY, DEFAULT_UI);
export const saveUi = (s: UiSettings) => { try { localStorage.setItem(UI_KEY, JSON.stringify(s)); } catch {} };

/** Effective RPC endpoint host (may include scheme/port for legy-mock-proxy). */
export function effectiveEndpoint(s: ConnectionSettings): string {
  return s.endpoint.trim() || s.launchHost.trim() || DEFAULT_SETTINGS.launchHost;
}
