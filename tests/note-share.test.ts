import { describe, expect, it } from "vitest";
import { messageToDto, noteShareOf } from "../src/backend/linejs/dto";
import { MockBackend } from "../src/backend/mock";

const raw = (over: Record<string, unknown>) => ({
  id: "1", from: "u1", to: "m1", toType: "SQUARE_CHAT",
  createdTime: 1700000000000, contentType: "POSTNOTIFICATION",
  hasContent: true, contentMetadata: {}, ...over,
}) as never;

describe("note share message", () => {
  it("square form (serviceType SN) is a normal note message", () => {
    const dto = messageToDto(raw({
      text: "{{ノートのプレビューテキスト}}",
      contentMetadata: {
        serviceType: "SN",
        "push-temp-key": "QPS",
        postEndUrl: "line://square/post?squareMid=s-dummy&postId=123&sourceType=TALKROOM_HOME",
        "push-action-uri": "line://square/post?squareMid=s-dummy&postId=123&sourceType=TALKROOM_HOME",
        text: "ノート本文プレビュー",
        officialName: "表示名",
        contentType: "P",
        sticonMeta: "[]",
      },
    }), { chatMid: "m1", e2eeState: "plain" });
    expect(dto.kind).toBe("note");
    expect(dto.text).toBe("ノート本文プレビュー");
    expect(dto.note).toEqual({ homeId: "s-dummy", postId: "123" });
  });

  it("talk form (推測: serviceType NT + homeId/postId) is a note message", () => {
    const dto = messageToDto(raw({
      to: "c1", toType: "GROUP",
      text: "{{ノートのプレビューテキスト}}",
      contentMetadata: {
        serviceType: "NT",
        postEndUrl: "line://group/posts?homeId=c-dummy&postId=456",
        text: "グループノートのプレビュー",
      },
    }), { chatMid: "c1", e2eeState: "plain" });
    expect(dto.kind).toBe("note");
    expect(dto.text).toBe("グループノートのプレビュー");
    expect(dto.note).toEqual({ homeId: "c-dummy", postId: "456" });
  });

  it("album POSTNOTIFICATION stays system", () => {
    expect(noteShareOf("POSTNOTIFICATION", {
      serviceType: "AB", albumId: "a1", albumName: "x",
    })).toBeNull();
    const dto = messageToDto(raw({
      contentMetadata: { serviceType: "AB", albumId: "a1" },
    }), { chatMid: "c1", e2eeState: "plain" });
    expect(dto.kind).toBe("system");
  });

  it("placeholder text is dropped without metadata preview", () => {
    const dto = messageToDto(raw({
      text: "{{ノートのプレビューテキスト}}",
      contentMetadata: { serviceType: "SN", postId: "9" },
    }), { chatMid: "m1", e2eeState: "plain" });
    expect(dto.kind).toBe("note");
    expect(dto.text).toBeUndefined();
  });

  it("mock seeds note-share messages in group and square chats", async () => {
    const backend = new MockBackend();
    await backend.loginWithToken("mock-token");
    const group = (await backend.listMessages("c-group-dev")).messages;
    const g = group.find((m) => m.kind === "note");
    expect(g?.text).toContain("明日のレビューの議題");
    expect(g?.note?.homeId).toBe("c-group-dev");
    expect(g?.note?.postId).toBeTruthy();
    const square = (await backend.listSquareMessages("m-hobby-talk")).messages;
    const s = square.find((m) => m.kind === "note");
    expect(s?.text).toContain("週末登山の持ち物リスト");
    expect(s?.note?.homeId).toBe("s-hobby");
    expect(s?.note?.postId).toBeTruthy();
  });
});
