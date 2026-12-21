// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatappDto, LineBackend } from "../backend/types";
import {
  liffIdFromChatappUrl,
  openPollLiff,
  pickPollLiffId,
  POLL_FALLBACK_LIFF_ID,
  resetPollLiffCache,
} from "./poll-liff";
import { OPEN_LIFF_EVENT, type LiffLaunch } from "./links";

const app = (partial: Partial<ChatappDto>): ChatappDto => ({
  chatappId: "",
  name: "",
  url: "",
  availableChatTypes: [],
  ...partial,
});

describe("poll liff resolution", () => {
  it("extracts liffId from launch urls", () => {
    expect(liffIdFromChatappUrl("https://liff.line.me/1477715170-Pl2JnXpR"))
      .toBe("1477715170-Pl2JnXpR");
    expect(liffIdFromChatappUrl("line://app/1477715170-AbCdEfGh?x=1"))
      .toBe("1477715170-AbCdEfGh");
    expect(liffIdFromChatappUrl("https://example.com/")).toBeNull();
  });

  it("picks the poll app by chatappId, ignoring others", () => {
    const apps = [
      app({ chatappId: "1655112642", url: "https://liff.line.me/1655112642-8v0aXBwM/event/chat/create" }),
      app({ chatappId: "1477715170", url: "https://liff.line.me/1477715170-NewId123" }),
    ];
    expect(pickPollLiffId(apps)).toBe("1477715170-NewId123");
  });

  it("picks by liffId channel prefix when chatappId differs", () => {
    const apps = [app({ chatappId: "x", url: "https://liff.line.me/1477715170-ZzYyXxWw" })];
    expect(pickPollLiffId(apps)).toBe("1477715170-ZzYyXxWw");
  });

  it("returns null when absent (caller falls back, still trusted)", () => {
    expect(pickPollLiffId([])).toBeNull();
    expect(POLL_FALLBACK_LIFF_ID).toBe("1477715170-Pl2JnXpR");
  });
  afterEach(() => {
    resetPollLiffCache();
    vi.unstubAllGlobals();
  });

  it("fallback launch is trusted (no confirm) when the API lookup fails", async () => {
    const dispatched: LiffLaunch[] = [];
    vi.stubGlobal("window", {
      dispatchEvent: (e: CustomEvent<LiffLaunch>) => {
        dispatched.push(e.detail);
        return true;
      },
    });
    const backend = {
      getChatapps: async () => { throw new Error("offline"); },
    } as never;
    await openPollLiff(backend);
    expect(dispatched).toEqual([
      { liffId: POLL_FALLBACK_LIFF_ID, trusted: true, context: {} },
    ]);
    expect(OPEN_LIFF_EVENT).toBe("linejs-app:open-liff");
  });
});

describe("openPollLiff context", () => {
  afterEach(() => {
    resetPollLiffCache();
    location.hash = "";
    vi.restoreAllMocks();
  });

  const backend = {
    getChatapps: async () => [
      app({ chatappId: "1477715170", url: "https://liff.line.me/1477715170-Pl2JnXpR" }),
    ],
  } as unknown as LineBackend;

  function captureLaunch(): Promise<LiffLaunch> {
    return new Promise((resolve) => {
      window.addEventListener(OPEN_LIFF_EVENT, (e) => {
        resolve((e as CustomEvent<LiffLaunch>).detail);
      }, { once: true });
    });
  }

  it("fixes the explicit room context in the launch", async () => {
    const launched = captureLaunch();
    await openPollLiff(backend, {
      squareMid: "s-hobby", squareChatMid: "m-hobby-talk",
    });
    expect(await launched).toEqual({
      liffId: "1477715170-Pl2JnXpR",
      trusted: true,
      context: { squareMid: "s-hobby", squareChatMid: "m-hobby-talk" },
    });
  });

  it("infers context from the current route when none is passed", async () => {
    location.hash = "#/chats/c-group-dev";
    const launched = captureLaunch();
    await openPollLiff(backend);
    expect((await launched).context).toEqual({ chatMid: "c-group-dev" });
  });
});
