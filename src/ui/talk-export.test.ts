import { describe, expect, it } from "vitest";
import type { LineBackend, MessageDto } from "../backend/types";
import {
  exportFileName,
  fetchAllMessagesForExport,
  formatTalkTxt,
  formatThriftJson,
  stripChunksForJson,
} from "./talk-export";

const msg = (partial: Partial<MessageDto>): MessageDto => ({
  id: "1",
  chatMid: "c1",
  fromMid: "u1",
  kind: "text",
  createdAt: new Date(2026, 11, 16, 9, 5).getTime(),
  e2eeState: "plain",
  ...partial,
});

describe("formatTalkTxt", () => {
  it("date line on date change, HH:MM name body, kind labels", () => {
    const messages = [
      msg({ id: "3", kind: "video", createdAt: new Date(2026, 11, 17, 0, 1).getTime() }),
      msg({ id: "1", text: "おはよう", createdAt: new Date(2026, 11, 16, 9, 5).getTime() }),
      msg({ id: "2", kind: "image", fromMid: "u2", createdAt: new Date(2026, 11, 16, 9, 6).getTime() }),
      msg({ id: "4", kind: "sticker", createdAt: new Date(2026, 11, 17, 0, 2).getTime() }),
    ];
    const names: Record<string, string> = { u1: "圭介", u2: "相手" };
    expect(formatTalkTxt(messages, (mid) => names[mid] ?? mid)).toBe(
      "2026.12.16 水曜日\n"
      + "09:05 圭介 おはよう\n"
      + "09:06 相手 画像\n"
      + "2026.12.17 木曜日\n"
      + "00:01 圭介 動画\n"
      + "00:02 圭介 スタンプ\n",
    );
  });

  it("unsent body is not exported", () => {
    const out = formatTalkTxt(
      [msg({ text: "秘密", unsent: true })],
      () => "圭介",
    );
    expect(out).toContain("送信を取り消しました");
    expect(out).not.toContain("秘密");
  });
});

describe("stripChunksForJson / formatThriftJson", () => {
  it("removes chunks at any depth, BigInt to string, binary to base64", () => {
    const raw = {
      id: 123n,
      text: "hi",
      chunks: [new Uint8Array([1, 2, 3])],
      nested: { chunks: ["x"], bin: new Uint8Array([104, 105]) },
    };
    expect(stripChunksForJson(raw)).toEqual({
      id: "123",
      text: "hi",
      nested: { bin: { $binary: "aGk=" } },
    });
  });

  it("json array oldest first, raw-less messages omitted", () => {
    const out = formatThriftJson([
      { dto: msg({ id: "2", createdAt: 2000 }), raw: { id: "2", chunks: [1] } },
      { dto: msg({ id: "1", createdAt: 1000 }), raw: { id: "1" } },
      { dto: msg({ id: "3", createdAt: 3000 }) },
    ]);
    expect(JSON.parse(out)).toEqual([{ id: "1" }, { id: "2" }]);
  });
});

describe("fetchAllMessagesForExport", () => {
  it("pages until no cursor, dedupes, unwraps square raw, counts missing", async () => {
    const pages: Record<string, { messages: MessageDto[]; nextCursor?: string }> = {
      "": {
        messages: [msg({ id: "3", createdAt: 3000 }), msg({ id: "2", createdAt: 2000 })],
        nextCursor: "c2",
      },
      c2: {
        messages: [msg({ id: "2", createdAt: 2000 }), msg({ id: "1", createdAt: 1000 })],
      },
    };
    const backend = {
      listSquareMessages: async (_mid: string, cursor?: string) => pages[cursor ?? ""],
      getRawData: async (target: { messageId: string }) => {
        if (target.messageId === "1") throw new Error("not in cache");
        return { message: { id: target.messageId, chunks: [new Uint8Array([9])] }, state: "NORMAL" };
      },
    } as unknown as LineBackend;
    const progress: number[] = [];
    const result = await fetchAllMessagesForExport(backend, "m1", true, {
      withRaw: true,
      onProgress: (n) => progress.push(n),
    });
    expect(result.messages.map((m) => m.dto.id)).toEqual(["1", "2", "3"]);
    expect(result.messages[1].raw).toEqual({ id: "2", chunks: [new Uint8Array([9])] });
    expect(result.rawMissing).toBe(1);
    expect(progress).toEqual([2, 3]);
  });
});

describe("exportFileName", () => {
  it("sanitizes hostile characters", () => {
    expect(exportFileName("a/b:c", "txt")).toBe("a_b_c.txt");
    expect(exportFileName("  ", "json")).toBe("talk.json");
  });
});
