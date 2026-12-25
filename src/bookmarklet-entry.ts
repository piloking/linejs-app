// Bookmarklet bundle entry (vite.bookmarklet.config.ts, IIFE single file).
//
// Loading this bundle mounts the app by replacing document.body of the host
// error page (e.g. https://legy-jp.line-apps.com/sn). Loading it again
// toggles the app off and restores the original page. The loader
// (bookmarklet/loader.txt) cache-busts the bundle URL on every click so the
// bundle re-executes; cross-execution state (original body nodes, dispose
// callback) therefore lives on `window`, not in module scope.
// Capture + delete the userscript loader's GM bridge globals before
// anything else runs (fetch-router module evaluation does the handoff).
import "./fetch-router";
import { h, render } from "preact";
import { App } from "./app";
import { MockBackend } from "./backend/mock";
import type { LineBackend } from "./backend/types";
import { loadSettings, loadUi } from "./state/settings";
import { setLocale } from "./i18n";
import cssText from "./styles.css?inline";
import { installConsoleCapture } from "./debug/log";
installConsoleCapture();

export const ROOT_ID = "linejs-app-root";
const STYLE_ID = "linejs-app-style";

interface BookmarkletWindowState {
  /** Original body children, stashed while the app is mounted. */
  originalBody?: DocumentFragment;
  originalBodyClass?: string;
  originalBodyStyle?: string;
  /** Unmount + dispose the running app (from the execution that mounted it). */
  dispose?: () => void;
  mounting?: boolean;
}

const stateKey = "__linePreactBookmarklet";
type WindowWithState = Window & { [stateKey]?: BookmarkletWindowState };

function windowState(): BookmarkletWindowState {
  const w = window as WindowWithState;
  w[stateKey] ??= {};
  return w[stateKey];
}

async function createBackend(): Promise<{ backend: LineBackend; fellBackToMock: boolean }> {
  const settings = loadSettings();
  if (settings.backendKind === "mock") {
    return { backend: new MockBackend(settings), fellBackToMock: false };
  }
  try {
    // Dynamic import so a missing / broken linejs backend does not prevent
    // the bookmarklet from opening at all; fall back to the mock instead.
    const { LinejsBackend } = await import("./backend/linejs/index");
    return { backend: new LinejsBackend(settings), fellBackToMock: false };
  } catch (e) {
    console.warn("[linejs-app] LinejsBackend unavailable, falling back to MockBackend:", e);
    return { backend: new MockBackend(settings), fellBackToMock: true };
  }
}

/**
 * Mount the app, replacing document.body. If the app is already mounted,
 * unmount it and restore the original page (toggle).
 * Returns true when mounted, false when toggled off.
 */
export async function mount(): Promise<boolean> {
  const state = windowState();
  const existing = document.getElementById(ROOT_ID);
  if (existing) {
    state.dispose?.();
    state.dispose = undefined;
    existing.remove();
    document.getElementById(STYLE_ID)?.remove();
    if (state.originalBody) {
      document.body.replaceChildren(state.originalBody);
      state.originalBody = undefined;
    }
    document.body.className = state.originalBodyClass ?? "";
    document.body.setAttribute("style", state.originalBodyStyle ?? "");
    return false;
  }
  if (state.mounting) return true;
  state.mounting = true;
  try {
    await setLocale(loadUi().locale).catch(() => undefined);
    const { backend, fellBackToMock } = await createBackend();

    const fragment = document.createDocumentFragment();
    while (document.body.firstChild) fragment.append(document.body.firstChild);
    state.originalBody = fragment;
    state.originalBodyClass = document.body.className;
    state.originalBodyStyle = document.body.getAttribute("style") ?? "";
    document.body.className = "";
    document.body.removeAttribute("style");

    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = cssText;
    document.head.append(style);

    const root = document.createElement("div");
    root.id = ROOT_ID;
    root.dataset.backend = backend.kind;
    if (fellBackToMock) root.dataset.backendFallback = "mock";
    root.style.cssText =
      "position:fixed;inset:0;overflow:auto;background:#fff;color:#111;z-index:2147483647";
    document.body.append(root);

    state.dispose = () => {
      render(null, root);
      backend.dispose();
    };
    render(h(App, { backend }), root);
    return true;
  } finally {
    state.mounting = false;
  }
}

// Auto-mount (or toggle off) on bundle load.
if (typeof document !== "undefined" && document.body) {
  void mount().catch((e) => console.error("[linejs-app] mount failed:", e));
}
