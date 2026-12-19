import { render } from "preact";
import { App } from "./app";
import { loadSettings, loadUi } from "./state/settings";
import { setLocale } from "./i18n";
import { MockBackend } from "./backend/mock";
import type { LineBackend } from "./backend/types";
import "./styles.css";

async function createBackend(): Promise<LineBackend> {
  const settings = loadSettings();
  // ?backend=mock forces MockBackend (display check without legy-mock-proxy).
  const forced = new URLSearchParams(location.search).get("backend");
  if (forced === "mock" || settings.backendKind === "mock") return new MockBackend(settings);
  const { LinejsBackend } = await import("./backend/linejs/index");
  return new LinejsBackend(settings);
}

const root = document.getElementById("root");
if (root) {
  setLocale(loadUi().locale).finally(async () => {
    render(<App backend={await createBackend()} />, root);
  });
}
