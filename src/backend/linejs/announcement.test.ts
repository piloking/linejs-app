// Announcement DTO conversion + event type names.
// Wire shapes: line-26.18.2.thrift ChatRoomAnnouncement /
// SquareChatAnnouncement; Talk op RECEIVE_ANNOUNCEMENT (30),
// Square event NOTIFIED_UPDATE_SQUARE_CHAT_ANNOUNCEMENT (37).
// No network, no real account.

import { describe, expect, it } from "vitest";
import type * as LINETypes from "@evex-dev/linejs-types";
import { operationTypeName, squareEventTypeName } from "./backend";
import {
  chatRoomAnnouncementToDto,
  squareChatAnnouncementToDto,
} from "./dto";

describe("chatRoomAnnouncementToDto", () => {
  it("maps seq/text/creator/createdTime/link", () => {
    const raw = {
      announcementSeq: 42n,
      type: 0,
      contents: { displayFields: 1, text: "集合は10時", link: "https://example.com" },
      creatorMid: "u-creator",
      createdTime: 1_700_000_000_000n,
    } as unknown as LINETypes.ChatRoomAnnouncement;
    expect(chatRoomAnnouncementToDto(raw)).toEqual({
      seq: "42",
      text: "集合は10時",
      creatorMid: "u-creator",
      createdAt: 1_700_000_000_000,
      link: "https://example.com",
    });
  });

  it("omits empty optional fields", () => {
    const raw = {
      announcementSeq: 7,
      type: 0,
      contents: { text: "hi" },
      creatorMid: "",
      createdTime: 0,
    } as unknown as LINETypes.ChatRoomAnnouncement;
    expect(chatRoomAnnouncementToDto(raw)).toEqual({ seq: "7", text: "hi" });
  });
});

describe("squareChatAnnouncementToDto", () => {
  it("maps text-message contents (sender/messageId/createdAt)", () => {
    const raw = {
      announcementSeq: 9n,
      type: 0,
      contents: {
        textMessageAnnouncementContents: {
          messageId: "1001",
          text: "山に登る予定です",
          senderSquareMemberMid: "p-sender",
          createdAt: 1_700_000_000_000n,
        },
      },
      createdAt: 1_700_000_100_000n,
      creator: "p-creator",
    } as unknown as LINETypes.SquareChatAnnouncement;
    expect(squareChatAnnouncementToDto(raw)).toEqual({
      seq: "9",
      text: "山に登る予定です",
      creatorMid: "p-sender",
      createdAt: 1_700_000_000_000,
      messageId: "1001",
    });
  });

  it("falls back to creator / announcement createdAt", () => {
    const raw = {
      announcementSeq: 10,
      type: 0,
      contents: { textMessageAnnouncementContents: { text: "hi" } },
      createdAt: 1_700_000_100_000,
      creator: "p-creator",
    } as unknown as LINETypes.SquareChatAnnouncement;
    expect(squareChatAnnouncementToDto(raw)).toEqual({
      seq: "10",
      text: "hi",
      creatorMid: "p-creator",
      createdAt: 1_700_000_100_000,
    });
  });
});

describe("announcement event type names", () => {
  it("Talk operation 30 / Square event 37 (numeric and named)", () => {
    expect(operationTypeName(30 as never)).toBe("RECEIVE_ANNOUNCEMENT");
    expect(operationTypeName("RECEIVE_ANNOUNCEMENT" as never)).toBe(
      "RECEIVE_ANNOUNCEMENT",
    );
    expect(squareEventTypeName(37 as never)).toBe(
      "NOTIFIED_UPDATE_SQUARE_CHAT_ANNOUNCEMENT",
    );
    expect(
      squareEventTypeName("NOTIFIED_UPDATE_SQUARE_CHAT_ANNOUNCEMENT" as never),
    ).toBe("NOTIFIED_UPDATE_SQUARE_CHAT_ANNOUNCEMENT");
  });
});
