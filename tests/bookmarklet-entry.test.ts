// @vitest-environment jsdom
// NOTE: no node:* imports in this file — the jsdom (web) transform pipeline
// applies vite.config.ts aliases that shim node:fs etc. for the browser.
import { describe, expect, it, vi } from "vitest";

// Isolate the entry from the real UI / CSS (other workstreams): the entry
// contract under test is mount/toggle + backend selection only.
vi.mock("../src/app", async () => {
  const { h } = await import("preact");
  return {
    App: ({ backend }: { backend: { kind: string } }) =>
      h("div", { id: "mock-app" }, backend.kind),
  };
});
vi.mock("../src/styles.css?inline", () => ({ default: "/* mock css */" }));
// Not exercised (settings select the mock backend), but the entry's dynamic
// import must resolve even while the linejs backend is unfinished.
vi.mock("../src/backend/linejs/index", () => ({
  LinejsBackend: class {
    kind = "linejs";
    dispose() {}
  },
}));

// The entry dynamic-imports the linejs backend; vite must resolve that
// specifier at transform time, so this test can only run once
// src/backend/linejs/index.ts exists (separate workstream). It enables
// itself automatically when the file lands.
const linejsBackendExists =
  Object.keys(import.meta.glob("../src/backend/linejs/index.ts")).length > 0;

describe("bookmarklet entry", () => {
  it.skipIf(!linejsBackendExists)(
    "auto-mounts replacing document.body, mount() toggles and restores the page",
    async () => {
    document.body.innerHTML = '<p id="orig">400 Bad Request</p>';
    localStorage.setItem(
      "linejs-app:settings",
      JSON.stringify({ backendKind: "mock" }),
    );

    const entry = await import("../src/bookmarklet-entry");
    await vi.waitFor(() => {
      expect(document.getElementById(entry.ROOT_ID)).not.toBeNull();
    });
    expect(document.getElementById("orig")).toBeNull(); // body replaced
    expect(document.getElementById("mock-app")?.textContent).toBe("mock");
    expect(document.getElementById("linejs-app-style")?.textContent).toContain("mock css");

    // Toggle off: original page restored.
    expect(await entry.mount()).toBe(false);
    expect(document.getElementById(entry.ROOT_ID)).toBeNull();
    expect(document.getElementById("orig")?.textContent).toBe("400 Bad Request");

    // Toggle on again, then off for cleanup.
    expect(await entry.mount()).toBe(true);
    expect(document.getElementById("mock-app")).not.toBeNull();
    expect(await entry.mount()).toBe(false);
    expect(document.getElementById("orig")).not.toBeNull();

    // backendKind=linejs selects the (mocked) LinejsBackend.
    localStorage.setItem(
      "linejs-app:settings",
      JSON.stringify({ backendKind: "linejs" }),
    );
    expect(await entry.mount()).toBe(true);
    expect(document.getElementById("mock-app")?.textContent).toBe("linejs");
    expect(await entry.mount()).toBe(false);
  });
});
