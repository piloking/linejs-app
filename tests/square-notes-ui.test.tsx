// @vitest-environment jsdom
// Minimal display checks for the Square / Notes UI against MockBackend.
// Full visual QA is done separately; this only pins that the lists render
// real mock data (names, unread, last message, note cards).
import { render } from "preact";
import { afterEach, describe, expect, it } from "vitest";
import { MockBackend } from "../src/backend/mock";
import { DEFAULT_SETTINGS, NOTE_PAGE_SIZE } from "../src/backend/types";
import { NotesPage } from "../src/ui/Notes";
import { SquaresList } from "../src/ui/Square";

const FAST = {
  qrPinDelayMs: 1,
  qrReadyDelayMs: 2,
  passwordPinDelayMs: 1,
  passwordReadyDelayMs: 2,
  tokenReadyDelayMs: 1,
  replyDelayMs: 60_000,
};

let backend: MockBackend | undefined;
let container: HTMLDivElement | undefined;

afterEach(() => {
  if (container) render(null, container);
  container?.remove();
  backend?.dispose();
  backend = undefined;
  container = undefined;
  location.hash = "";
});

async function loggedInBackend() {
  backend = new MockBackend({ ...DEFAULT_SETTINGS, backendKind: "mock" }, FAST);
  const state = await backend.loginWithQr({});
  if (state.status !== "ready") throw new Error("mock login failed");
  return { backend, profile: state.profile };
}

const flush = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 10));
};

function mount(node: Parameters<typeof render>[0]) {
  container = document.createElement("div");
  document.body.appendChild(container);
  render(node, container);
  return container;
}

describe("Square UI (mock data)", () => {
  it("Square list shows squares with unread + last message; drill-in shows chats", async () => {
    const { backend: b } = await loggedInBackend();
    const squares = await b.listSquares();
    const squareChats = await b.listSquareChats();

    let el = mount(
      <SquaresList squares={squares} squareChats={squareChats} error="" onRetry={() => {}} />,
    );
    expect(el.textContent).toContain("趣味の広場（モック）");
    expect(el.textContent).toContain("開発コミュニティ（モック）");
    // Last-message preview + unread badge from the seed.
    expect(el.textContent).toContain("天気も良さそうですね");
    expect(el.querySelector(".badge")?.textContent).toBeTruthy();

    render(null, el);
    el = mount(
      <SquaresList
        squares={squares}
        squareChats={squareChats}
        error=""
        squareMid={squares[0].mid}
        onRetry={() => {}}
      />,
    );
    expect(el.textContent).toContain("雑談");
    expect(el.textContent).toContain("写真共有");
    expect(el.textContent).toContain("天気も良さそうですね");
  });
});

describe("Notes UI (mock data)", () => {
  it("group note list renders seed notes; detail shows body/comments/like", async () => {
    const { backend: b, profile } = await loggedInBackend();
    const scope = { kind: "group" as const, chatMid: "c-group-dev" };
    const notes = await b.listNotes(scope);
    const target = notes.find((n) => n.commentCount > 0)!;

    let el = mount(
      <NotesPage backend={b} scope={scope} view="list" profile={profile} title="開発チーム" onBack={() => {}} />,
    );
    await flush();
    expect(el.textContent).toContain("ノート");
    expect(el.textContent).toContain(target.text.split("\n")[0]);
    expect(el.textContent).toContain("新規作成");
    // Media-only seed note shows the placeholder, not a blank card.
    expect(notes.some((n) => n.hasMedia && !n.text)).toBe(true);
    expect(el.textContent).toContain("（メディア）");

    render(null, el);
    el = mount(
      <NotesPage
        backend={b}
        scope={scope}
        view="detail"
        postId={target.postId}
        profile={profile}
        title="開発チーム"
        onBack={() => {}}
      />,
    );
    await flush();
    expect(el.textContent).toContain(target.text.split("\n")[0]);
    expect(el.textContent).toContain("いいね");
    expect(el.textContent).toContain("コメント");
    // Embedded comments render without a comment-list fetch.
    expect(target.comments.length).toBeGreaterThan(0);
    expect(el.textContent).toContain(target.comments[0].text);
    // Someone else's note: no edit/delete affordances.
    expect(el.textContent).not.toContain("削除");

    // Media-only note detail: placeholder instead of a blank body.
    const mediaOnly = notes.find((n) => n.hasMedia && !n.text)!;
    render(null, el);
    el = mount(
      <NotesPage
        backend={b}
        scope={scope}
        view="detail"
        postId={mediaOnly.postId}
        profile={profile}
        title="開発チーム"
        onBack={() => {}}
      />,
    );
    await flush();
    expect(el.textContent).toContain("（メディア）");
    expect(el.textContent).toContain("コメントはまだありません");
  });

  it("square note list renders from the Square scope", async () => {
    const { backend: b, profile } = await loggedInBackend();
    const squareChat = (await b.listSquareChats()).find((c) => c.name === "雑談")!;
    const scope = {
      kind: "square" as const, chatMid: squareChat.mid, squareMid: squareChat.squareMid,
    };
    const el = mount(
      <NotesPage backend={b} scope={scope} view="list" profile={profile} title="雑談" onBack={() => {}} />,
    );
    await flush();
    expect(el.textContent).toContain("週末登山の持ち物リスト");
  });

  // jsdom has no layout; fake a scrolled-to-bottom notes-body.
  function scrollNotesToBottom(el: HTMLElement) {
    const body = el.querySelector(".notes-body") as HTMLElement;
    Object.defineProperty(body, "scrollHeight", { value: 1000, configurable: true });
    Object.defineProperty(body, "clientHeight", { value: 200, configurable: true });
    Object.defineProperty(body, "scrollTop", { value: 900, configurable: true });
    body.dispatchEvent(new Event("scroll"));
  }

  it("list loads the next page on scroll to the bottom, then stops", async () => {
    const { backend: b, profile } = await loggedInBackend();
    const scope = { kind: "group" as const, chatMid: "c-group-dev" };
    const el = mount(
      <NotesPage backend={b} scope={scope} view="list" profile={profile} title="開発チーム" onBack={() => {}} />,
    );
    await flush();
    // Seeded group list exceeds one page; only the first page shows.
    expect(el.querySelectorAll(".note-card")).toHaveLength(NOTE_PAGE_SIZE);
    scrollNotesToBottom(el);
    await flush();
    const cards = el.querySelectorAll(".note-card");
    expect(cards.length).toBeGreaterThan(NOTE_PAGE_SIZE);
    expect(el.textContent).toContain("過去のノート 20");
    // Short second page = end of list; scrolling adds nothing.
    scrollNotesToBottom(el);
    await flush();
    expect(el.querySelectorAll(".note-card")).toHaveLength(cards.length);
  });

  it("load-more failure keeps the list and offers a retry", async () => {
    const { backend: b, profile } = await loggedInBackend();
    const scope = { kind: "group" as const, chatMid: "c-group-dev" };
    const orig = b.listNotes.bind(b);
    let failOnce = true;
    b.listNotes = async (s, cursor) => {
      if (cursor && failOnce) {
        failOnce = false;
        throw new Error("boom");
      }
      return orig(s, cursor);
    };
    const el = mount(
      <NotesPage backend={b} scope={scope} view="list" profile={profile} title="開発チーム" onBack={() => {}} />,
    );
    await flush();
    expect(el.querySelectorAll(".note-card")).toHaveLength(NOTE_PAGE_SIZE);
    scrollNotesToBottom(el);
    await flush();
    expect(el.querySelectorAll(".note-card")).toHaveLength(NOTE_PAGE_SIZE);
    expect(el.textContent).toContain("追加取得できませんでした");
    const retry = [...el.querySelectorAll("button")].find((btn) =>
      btn.textContent?.includes("再試行"),
    )!;
    retry.click();
    await flush();
    expect(el.querySelectorAll(".note-card").length).toBeGreaterThan(NOTE_PAGE_SIZE);
    expect(el.textContent).not.toContain("追加取得できませんでした");
  });
});
