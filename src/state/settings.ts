import { DEFAULT_SETTINGS, type ConnectionSettings } from "../backend/types";
import { hasCrossOriginFetch, isExtensionRuntime, isUserscriptGmRuntime } from "./runtime";

const KEY = "linejs-app:settings";
const UI_KEY = "linejs-app:ui";
// One-time migration (2026-12-20): OBS direct became the default in the
// Chrome extension build (host_permissions avoid CORS). Existing extension
// installs have obsMode:"disabled" stored from when direct was opt-in;
// flip those to "direct" once. A configured user proxy is kept, and the
// bookmarklet form is untouched (OBS stays disabled/proxy there).
const OBS_DIRECT_MIGRATED_KEY = "linejs-app:obs-direct-migrated-v1";
// Same one-time flip for the userscript (GM bridge) form, which shares
// storage with the bookmarklet on the legy origin: a stored "disabled"
// from the bookmarklet era becomes "direct" once, because GM fetch
// reaches OBS without CORS. Separate key so the bookmarklet form (which
// downgrades direct in memory only, never persisting it) and a later
// explicit "disabled" choice in the GM form are both left alone.
const OBS_DIRECT_GM_MIGRATED_KEY = "linejs-app:obs-direct-gm-migrated-v1";
// One-time migration (2026-12-20): LEGY /enc unified onto the legy
// (RPC) host; the old gf.line.naver.jp/enc default is cleared so the
// endpoint follows the RPC host. Explicitly re-entering it later in
// settings still works (migration runs once).
const LEGY_HOST_MIGRATED_KEY = "linejs-app:legy-host-migrated-v1";

export interface UiSettings {
  locale: string;
  sendKey: "enter" | "ctrl-enter";
  notifications: boolean;
  /**
   * 表示モード3状態。表示は設定切替でのみ変わる:
   * light=ライト（標準） / dark=ダーク（ブラック）（どちらも
   * 本体所有・書き換え不能）/ extension=拡張着せ替えデータ
   * （本体保持、未設定部分はライト（標準）で埋まる）。
   */
  theme: "light" | "dark" | "extension";
  /** URL preview cards in text messages (official isPreviewUrl). */
  urlPreview: boolean;
}

export const DEFAULT_UI: UiSettings = { locale: "ja", sendKey: "enter", notifications: true, theme: "light", urlPreview: true };

function load<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? { ...fallback, ...JSON.parse(raw) } : fallback;
  } catch { return fallback; }
}

export const loadSettings = (): ConnectionSettings => {
  const extension = isExtensionRuntime();
  const userscriptGm = isUserscriptGmRuntime();
  const defaults: ConnectionSettings = {
    ...DEFAULT_SETTINGS,
    // Extension / userscript-GM: OBS direct by default (host_permissions
    // resp. GM_xmlhttpRequest avoid CORS). Bookmarklet/web: disabled
    // (cross-origin OBS fetch is CORS-blocked there).
    obsMode: hasCrossOriginFetch() ? "direct" : "disabled",
    // Extension has no same-origin constraint: a Token V3 device with
    // LEGY encryption to the legy host /enc is usable as-is. The bookmarklet
    // and the userscript form keep IOSIPAD (legacy token, direct
    // same-origin RPC) as their default.
    device: extension ? "DESKTOPWIN" : "IOSIPAD",
  };
  const settings = load(KEY, defaults);
  try {
    if (!localStorage.getItem(LEGY_HOST_MIGRATED_KEY)) {
      localStorage.setItem(LEGY_HOST_MIGRATED_KEY, "1");
      if (settings.legyEndpoint.trim() === "https://gf.line.naver.jp/enc") {
        settings.legyEndpoint = "";
        saveSettings(settings);
      }
    }
  } catch { /* storage unavailable: default already follows RPC host */ }
  if (extension || userscriptGm) {
    try {
      const migratedKey = extension
        ? OBS_DIRECT_MIGRATED_KEY
        : OBS_DIRECT_GM_MIGRATED_KEY;
      if (!localStorage.getItem(migratedKey)) {
        localStorage.setItem(migratedKey, "1");
        if (settings.obsMode === "disabled") {
          settings.obsMode = "direct";
          saveSettings(settings);
        }
      }
    } catch { /* storage unavailable: defaults already direct */ }
  } else if (settings.obsMode === "direct" && !/^http:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(settings.endpoint.trim())) {
    // Direct cannot work without host_permissions / a GM bridge (CORS);
    // do not pretend. Keep a configured proxy usable, otherwise fall
    // back to disabled. Exception: a local legy-mock-proxy endpoint,
    // where OBS requests are rewritten onto the mock origin
    // (development/QA). The downgrade is in-memory only, so the stored
    // "direct" still applies when the same origin is opened in the
    // userscript form.
    settings.obsMode = settings.obsProxyUrl.trim() ? "proxy" : "disabled";
  }
  return settings;
};
export const saveSettings = (s: ConnectionSettings) => { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch {} };
export const loadUi = (): UiSettings => {
  const ui = load(UI_KEY, DEFAULT_UI);
  if (ui.theme !== "light" && ui.theme !== "dark" && ui.theme !== "extension") {
    ui.theme = DEFAULT_UI.theme;
  }
  return ui;
};
export const saveUi = (s: UiSettings) => { try { localStorage.setItem(UI_KEY, JSON.stringify(s)); } catch {} };

/** Effective RPC endpoint host (may include scheme/port for legy-mock-proxy). */
export function effectiveEndpoint(s: ConnectionSettings): string {
  return s.endpoint.trim() || s.launchHost.trim() || DEFAULT_SETTINGS.launchHost;
}
