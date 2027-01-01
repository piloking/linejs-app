// Unit tests for the buffered-body /PUSH conversion. No network:
// the send function is injected and the request body is a
// controllable stream standing in for linejs' Conn writer.

import { describe, expect, it } from "vitest";
import {
  bufferedPushFetch,
  expectedSignOnServices,
  PushFrameParser,
} from "./push-buffer";

function frame(type: number, payload: number[] = []): Uint8Array {
  const out = new Uint8Array(3 + payload.length);
  out[0] = (payload.length >> 8) & 0xff;
  out[1] = payload.length & 0xff;
  out[2] = type;
  out.set(payload, 3);
  return out;
}

function statusFrame(): Uint8Array {
  return frame(0, [0, 0, 30]);
}

function signOnFrame(service: number, id = 1): Uint8Array {
  // [id u16][service][0][req len u16][req bytes]
  return frame(2, [(id >> 8) & 0xff, id & 0xff, service, 0, 0, 2, 0xaa, 0xbb]);
}

function pingAckFrame(): Uint8Array {
  return frame(1, [1, 0, 7]);
}

interface Harness {
  request: Request;
  enqueue: (chunk: Uint8Array) => void;
  closeBody: () => void;
  sent: { body: Uint8Array; signal: AbortSignal }[];
  send: (body: Uint8Array, signal: AbortSignal) => Promise<Response>;
}

function harness(url = "https://legy-jp.line-apps.com/PUSH/1/subs?m=132"): Harness {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  const request = new Request(url, {
    method: "POST",
    body,
    // @ts-expect-error duplex is required by the fetch spec for streams
    duplex: "half",
  });
  const sent: Harness["sent"] = [];
  return {
    request,
    enqueue: (chunk) => controller.enqueue(chunk),
    closeBody: () => controller.close(),
    sent,
    send: async (sentBody, signal) => {
      sent.push({ body: sentBody, signal });
      return new Response("events", { status: 200 });
    },
  };
}

const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));

describe("PushFrameParser", () => {
  it("parses frames split across chunks", () => {
    const parser = new PushFrameParser();
    const bytes = signOnFrame(8);
    expect(parser.push(bytes.slice(0, 2))).toEqual([]);
    expect(parser.pendingBytes).toBe(2);
    const frames = parser.push(bytes.slice(2));
    expect(frames).toHaveLength(1);
    expect(frames[0].type).toBe(2);
    expect(frames[0].payload[2]).toBe(8);
    expect(frames[0].raw).toEqual(bytes);
  });

  it("parses multiple frames in one chunk", () => {
    const parser = new PushFrameParser();
    const frames = parser.push(new Uint8Array([...statusFrame(), ...signOnFrame(3)]));
    expect(frames.map((f) => f.type)).toEqual([0, 2]);
  });
});

describe("expectedSignOnServices", () => {
  it("derives sign-on services from the m mask", () => {
    expect(expectedSignOnServices(new URL("https://x/PUSH/1/subs?m=132"))).toEqual(
      new Set([3, 8]),
    );
    expect(expectedSignOnServices(new URL("https://x/PUSH/1/subs?m=128"))).toEqual(
      new Set([8]),
    );
    expect(expectedSignOnServices(new URL("https://x/PUSH/1/subs"))).toEqual(new Set());
  });
});

describe("bufferedPushFetch", () => {
  it("collects status + both sign-ons and sends one buffered body", async () => {
    const h = harness();
    const pending = bufferedPushFetch(h.request, h.send);
    h.enqueue(statusFrame());
    h.enqueue(signOnFrame(3));
    await tick();
    expect(h.sent).toHaveLength(0); // talk sign-on still missing
    h.enqueue(signOnFrame(8, 2));
    const response = await pending;
    expect(response.status).toBe(200);
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0].body).toEqual(
      new Uint8Array([...statusFrame(), ...signOnFrame(3), ...signOnFrame(8, 2)]),
    );
    expect(h.sent[0].signal.aborted).toBe(false);
  });

  it("handles split chunks and a single-service mask", async () => {
    const h = harness("https://legy-jp.line-apps.com/PUSH/1/subs?m=128");
    const pending = bufferedPushFetch(h.request, h.send);
    const bytes = new Uint8Array([...statusFrame(), ...signOnFrame(8)]);
    h.enqueue(bytes.slice(0, 5));
    h.enqueue(bytes.slice(5));
    await pending;
    expect(h.sent[0].body).toEqual(bytes);
  });

  it("falls back to the quiet timeout when a sign-on never comes", async () => {
    const h = harness();
    const pending = bufferedPushFetch(h.request, h.send, { quietMs: 30 });
    h.enqueue(statusFrame());
    h.enqueue(signOnFrame(3));
    await pending;
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0].body).toEqual(new Uint8Array([...statusFrame(), ...signOnFrame(3)]));
  });

  it("aborts the response on the next sign-on frame, dropping acks", async () => {
    const h = harness();
    const pending = bufferedPushFetch(h.request, h.send);
    h.enqueue(new Uint8Array([...statusFrame(), ...signOnFrame(3), ...signOnFrame(8, 2)]));
    await pending;
    h.enqueue(pingAckFrame());
    await tick();
    expect(h.sent[0].signal.aborted).toBe(false);
    h.enqueue(signOnFrame(8, 3)); // next talk round
    await tick();
    expect(h.sent[0].signal.aborted).toBe(true);
  });

  it("aborts the response when the request stream closes", async () => {
    const h = harness();
    const pending = bufferedPushFetch(h.request, h.send);
    h.enqueue(new Uint8Array([...statusFrame(), ...signOnFrame(3), ...signOnFrame(8, 2)]));
    await pending;
    h.closeBody();
    await tick();
    expect(h.sent[0].signal.aborted).toBe(true);
  });

  it("sends what it has when the stream closes during collection", async () => {
    const h = harness();
    const pending = bufferedPushFetch(h.request, h.send);
    h.enqueue(statusFrame());
    h.closeBody();
    await pending;
    expect(h.sent[0].body).toEqual(statusFrame());
    await tick();
    expect(h.sent[0].signal.aborted).toBe(true);
  });
});
