import { describe, expect, it } from "vitest";
import type { ChatappDto } from "../backend/types";
import {
  liffIdFromChatappUrl,
  pickPollLiffId,
  POLL_FALLBACK_LIFF_ID,
} from "./poll-liff";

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

  it("returns null when absent (caller falls back with confirm)", () => {
    expect(pickPollLiffId([])).toBeNull();
    expect(POLL_FALLBACK_LIFF_ID).toBe("1477715170-Pl2JnXpR");
  });
});
