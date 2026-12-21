// MockBackend announcements: seed, create/delete round-trip and
// the announcements BackendEvent (Talk + SquareChat).

import { afterEach, describe, expect, it } from "vitest";
import { MockBackend } from "../src/backend/mock";
import {
  DEFAULT_SETTINGS,
  type BackendEvent,
  type MessageDto,
} from "../src/backend/types";

const FAST = {
  qrPinDelayMs: 5,
  qrReadyDelayMs: 15,
  tokenReadyDelayMs: 5,
  replyDelayMs: 10,
};

let backend: MockBackend | undefined;
afterEach(() => {
  backend?.dispose();
  backend = undefined;
});

async function makeReady(): Promise<MockBackend> {
  backend = new MockBackend(
    { ...DEFAULT_SETTINGS, backendKind: "mock" },
    FAST,
  );
  await backend.loginWithToken("mock-token");
  return backend;
}

function textMessage(chatMid: string, text: string): MessageDto {
  return {
    id: "9001",
    chatMid,
    fromMid: "u-self",
    kind: "text",
    text,
    createdAt: 1_700_000_000_000,
    e2eeState: "plain",
  };
}

describe("MockBackend announcements", () => {
  it("seeds one Talk group and one SquareChat announcement", async () => {
    const b = await makeReady();
    const talk = await b.listAnnouncements("c-group-dev");
    expect(talk).toHaveLength(1);
    expect(talk[0].text).toBe("明日のレビュー、10時からでいいですか？");
    expect(talk[0].seq).toBeTruthy();
    expect(talk[0].messageId).toBeTruthy();

    const square = await b.listAnnouncements("m-hobby-talk", true);
    expect(square).toHaveLength(1);
    expect(square[0].text).toBe("山に登る予定です");

    expect(await b.listAnnouncements("c-ken")).toEqual([]);
  });

  it("create -> list -> delete, emitting announcements events", async () => {
    const b = await makeReady();
    const events: BackendEvent[] = [];
    b.subscribe((e) => events.push(e));

    const created = await b.createAnnouncement(
      "c-group-dev",
      textMessage("c-group-dev", "集合は10時です"),
    );
    expect(created.text).toBe("集合は10時です");
    expect(created.messageId).toBe("9001");
    expect(
      (await b.listAnnouncements("c-group-dev")).map((a) => a.seq),
    ).toContain(created.seq);
    expect(events).toContainEqual({
      type: "announcements",
      chatMid: "c-group-dev",
      square: false,
    });

    await b.deleteAnnouncement("c-group-dev", created.seq);
    expect(
      (await b.listAnnouncements("c-group-dev")).map((a) => a.seq),
    ).not.toContain(created.seq);
    expect(
      events.filter((e) => e.type === "announcements"),
    ).toHaveLength(2);
  });

  it("SquareChat create/delete derive square=true from the mid", async () => {
    const b = await makeReady();
    const events: BackendEvent[] = [];
    b.subscribe((e) => events.push(e));

    const created = await b.createAnnouncement(
      "m-hobby-talk",
      textMessage("m-hobby-talk", "持ち物リスト確認"),
    );
    await b.deleteAnnouncement("m-hobby-talk", created.seq);
    expect(events).toEqual([
      { type: "announcements", chatMid: "m-hobby-talk", square: true },
      { type: "announcements", chatMid: "m-hobby-talk", square: true },
    ]);
  });

  it("rejects non-text messages and unknown seq", async () => {
    const b = await makeReady();
    await expect(
      b.createAnnouncement("c-group-dev", {
        ...textMessage("c-group-dev", ""),
        kind: "sticker",
        text: undefined,
      }),
    ).rejects.toThrow("テキストメッセージのみ");
    await expect(
      b.deleteAnnouncement("c-group-dev", "99999"),
    ).rejects.toThrow("announcement not found");
  });
});
