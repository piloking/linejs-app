// Capture + delete any GM bridge globals at startup (fetch-router
// module evaluation does the handoff; normally absent in this form).
import "./fetch-router";
import { render } from "preact";
import { App } from "./app";
import { loadSettings, loadUi } from "./state/settings";
import { setLocale } from "./i18n";
import { MockBackend } from "./backend/mock";
import type { LineBackend } from "./backend/types";
import "./styles.css";
import { installConsoleCapture } from "./debug/log";
installConsoleCapture();

async function createBackend(): Promise<LineBackend> {
  const settings = loadSettings();
  // ?backend=mock forces MockBackend (display check without legy-mock-proxy).
  const params = new URLSearchParams(location.search);
  const forced = params.get("backend");
  if (forced === "mock" || settings.backendKind === "mock") {
    // ?bulkHistory=3000&bulkChats=300 seeds large data (virtual list QA).
    return new MockBackend(settings, {
      bulkHistory: Number(params.get("bulkHistory") ?? 0) || 0,
      bulkChats: Number(params.get("bulkChats") ?? 0) || 0,
    });
  }
  const { LinejsBackend } = await import("./backend/linejs/index");
  return new LinejsBackend(settings);
}

const root = document.getElementById("root");
if (root) {
  setLocale(loadUi().locale).finally(async () => {
    render(<App backend={await createBackend()} />, root);
  });
}
