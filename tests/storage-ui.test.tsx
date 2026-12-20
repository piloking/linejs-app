// @vitest-environment jsdom
// 設定 > storage: warning + confirmation flow for export/import.
// MockBackend shares the real BrowserStorage (localStorage in jsdom).
import { render } from "preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MockBackend } from "../src/backend/mock";
import { DEFAULT_SETTINGS } from "../src/backend/types";
import { serializeStorageExport } from "../src/backend/linejs/storage-transfer";
import { StorageTransferPage } from "../src/ui/StorageTransfer";

let backend: MockBackend | undefined;
let container: HTMLDivElement | undefined;

afterEach(() => {
  if (container) render(null, container);
  container?.remove();
  backend?.dispose();
  backend = undefined;
  container = undefined;
  vi.restoreAllMocks();
});

const flush = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 10));
};

function mount() {
  backend = new MockBackend({ ...DEFAULT_SETTINGS, backendKind: "mock" });
  container = document.createElement("div");
  document.body.appendChild(container);
  render(<StorageTransferPage backend={backend} />, container);
  return container;
}

function button(el: HTMLElement, text: string): HTMLButtonElement {
  const found = [...el.querySelectorAll("button")].find((b) => b.textContent?.includes(text));
  if (!found) throw new Error(`button not found: ${text}`);
  return found as HTMLButtonElement;
}

describe("storage export/import UI", () => {
  it("shows the credential warning and exports only after confirmation", async () => {
    const el = mount();
    await backend!.importStorage({ authToken: "fictional", reqseq: { talk: 1 } }, "replace");
    expect(el.textContent).toContain("authToken");
    expect(el.querySelector(".warning-box")?.textContent).toContain("認証情報");

    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const createObjectURL = vi.fn(() => "blob:mock");
    URL.createObjectURL = createObjectURL as typeof URL.createObjectURL;
    URL.revokeObjectURL = vi.fn();
    button(el, "エクスポート").click();
    await flush();
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("authToken"));
    expect(createObjectURL).not.toHaveBeenCalled();

    confirm.mockReturnValue(true);
    const clicked: string[] = [];
    const origClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () { clicked.push(this.download); };
    try {
      button(el, "エクスポート").click();
      await flush();
    } finally {
      HTMLAnchorElement.prototype.click = origClick;
    }
    expect(createObjectURL).toHaveBeenCalled();
    expect(clicked[0]).toMatch(/^linejs-app-storage-.*\.json$/);
    expect(el.textContent).toContain("2件のキーをエクスポートしました");
    // The token value itself is never rendered.
    expect(el.textContent).not.toContain("fictional");
  });

  it("validates the file, warns, and imports (replace) after confirmation", async () => {
    const el = mount();
    await backend!.importStorage({ authToken: "old", stale: 1 }, "replace");
    const input = el.querySelector('input[type="file"]') as HTMLInputElement;

    const bad = new File(["not json"], "bad.json", { type: "application/json" });
    Object.defineProperty(input, "files", { value: [bad], configurable: true });
    input.dispatchEvent(new Event("change", { bubbles: true }));
    await flush();
    expect(el.textContent).toContain("取り込めません");
    expect(await backend!.exportStorage()).toEqual({ authToken: "old", stale: 1 });

    const good = new File(
      [serializeStorageExport({ authToken: "restored", expire: 42 })],
      "backup.json",
      { type: "application/json" },
    );
    Object.defineProperty(input, "files", { value: [good], configurable: true });
    input.dispatchEvent(new Event("change", { bubbles: true }));
    await flush();
    expect(el.textContent).toContain("2件のキー");
    expect(el.textContent).toContain("authToken含む");
    expect(el.textContent).toContain("全置換");
    expect(el.textContent).not.toContain("restored");

    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    button(el, "インポートを実行").click();
    await flush();
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("認証情報"));
    expect(await backend!.exportStorage()).toEqual({ authToken: "old", stale: 1 });

    confirm.mockReturnValue(true);
    button(el, "インポートを実行").click();
    await flush();
    expect(await backend!.exportStorage()).toEqual({ authToken: "restored", expire: 42 });
    expect(el.textContent).toContain("再読み込み");
  });
});
