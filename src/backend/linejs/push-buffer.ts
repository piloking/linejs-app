// Buffered-body conversion for the /PUSH subscription fetch.
//
// Chrome's fetch with a streaming request body requires
// duplex:"half", and half means half: the response (headers and
// body) is not delivered to JS until the request body stream is
// closed. linejs' Conn writes the status + sign-on frames and then
// keeps the body open for ping acks and the next talk sign-on, so
// in a browser no push event ever arrives while connected; events
// only surface after a disconnect/reconnect sign-on sync. There is
// no full-duplex mode (duplex:"full" is not an enum value, and no
// Chrome flag enables it).
//
// This layer converts one subscription into the shape Chrome can
// stream: collect the initial frames (status type 0 + sign-on
// type 2 for each service in the ?m= mask) from linejs' request
// stream, send them as one buffered Uint8Array body (no duplex),
// and hand the response back untouched so Conn's reader loop reads
// events as they arrive. The price is that nothing more can be
// written on this connection: ping/push acks linejs writes later
// are dropped, and when linejs writes the next talk sign-on (its
// sync long-poll round finished) we abort the response instead.
// Conn's read loop then ends, the polling reconnect loop re-signs
// on with the updated cursor, and that is the next round.
//
// Frame format: [u16be payload length][u8 type][payload].
// Sign-on payload: [u16 request id][u8 service][u8 0][u16 len][req].

export interface PushFrame {
  type: number;
  payload: Uint8Array;
  /** Whole frame including the 3-byte header. */
  raw: Uint8Array;
}

/** Incremental parser for the push frame stream. */
export class PushFrameParser {
  #buffer = new Uint8Array(0);

  push(chunk: Uint8Array): PushFrame[] {
    if (chunk.length) {
      const merged = new Uint8Array(this.#buffer.length + chunk.length);
      merged.set(this.#buffer);
      merged.set(chunk, this.#buffer.length);
      this.#buffer = merged;
    }
    const frames: PushFrame[] = [];
    for (;;) {
      if (this.#buffer.length < 3) break;
      const len = (this.#buffer[0] << 8) | this.#buffer[1];
      if (this.#buffer.length < 3 + len) break;
      const raw = this.#buffer.slice(0, 3 + len);
      frames.push({ type: raw[2], payload: raw.slice(3), raw });
      this.#buffer = this.#buffer.slice(3 + len);
    }
    return frames;
  }

  /** Bytes of an incomplete trailing frame, if any. */
  get pendingBytes(): number {
    return this.#buffer.length;
  }
}

/**
 * Services that send a sign-on frame, derived from the ?m= mask
 * (service s sets bit s-1). Only 3 (square fetchMyEvents) and
 * 5/8 (talk sync) sign on; other services in the mask never write
 * an initial frame.
 */
export function expectedSignOnServices(url: URL): Set<number> {
  const services = new Set<number>();
  const m = Number(url.searchParams.get("m"));
  if (!Number.isInteger(m) || m <= 0) return services;
  for (const service of [3, 5, 8]) {
    if (m & (1 << (service - 1))) services.add(service);
  }
  return services;
}

export interface BufferedPushOptions {
  /** Send after this long without a new chunk (fallback path). */
  quietMs?: number;
  /** Hard cap on the initial-frame collection window. */
  maxCollectMs?: number;
  /** Debug log sink; reasons only, never frame contents. */
  log?: (message: string) => void;
}

/**
 * Send the buffered initial frames and return the live response.
 * `signal` aborts the response when the next sign-on round starts
 * or linejs closes its request stream.
 */
export type BufferedPushSend = (
  body: Uint8Array<ArrayBuffer>,
  signal: AbortSignal,
) => Promise<Response>;

const DEFAULT_QUIET_MS = 300;
const DEFAULT_MAX_COLLECT_MS = 10000;

/**
 * Convert one streaming-body /PUSH request into a buffered-body
 * request plus a response-abort watcher on the original stream.
 */
export async function bufferedPushFetch(
  request: Request,
  send: BufferedPushSend,
  options: BufferedPushOptions = {},
): Promise<Response> {
  const log = options.log ?? (() => {});
  const quietMs = options.quietMs ?? DEFAULT_QUIET_MS;
  const maxCollectMs = options.maxCollectMs ?? DEFAULT_MAX_COLLECT_MS;
  if (!request.body) throw new TypeError("bufferedPushFetch: request has no body");
  const reader = request.body.getReader();
  const parser = new PushFrameParser();
  const expected = expectedSignOnServices(new URL(request.url));
  const seenSignOn = new Set<number>();
  const initialFrames: PushFrame[] = [];
  // Complete frames that arrived after the initial set was complete
  // (same chunk); handled by the watcher logic after sending.
  const overflowFrames: PushFrame[] = [];
  let collected = false;
  let streamDone = false;
  let streamError: unknown = null;

  const initialComplete = () =>
    expected.size > 0 && [...expected].every((s) => seenSignOn.has(s));

  // --- collect initial frames -------------------------------------------
  const collectDeadline = Date.now() + maxCollectMs;
  let lastChunkAt = 0;
  while (!initialComplete()) {
    if (request.signal.aborted) {
      await reader.cancel().catch(() => {});
      throw request.signal.reason ?? new DOMException("Aborted", "AbortError");
    }
    const now = Date.now();
    // Quiet timeout only arms after the first chunk: linejs starts
    // the fetch before writing status/sign-on (sync cursor restore
    // happens in between), so silence at the start is normal.
    const quietDeadline = lastChunkAt ? lastChunkAt + quietMs : Infinity;
    const waitMs = Math.min(collectDeadline, quietDeadline) - now;
    if (waitMs <= 0) break;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const result = await Promise.race([
      reader.read().then(
        (r) => ({ kind: "read" as const, ...r }),
        (error) => ({ kind: "error" as const, error }),
      ),
      new Promise<{ kind: "timeout" }>((resolve) => {
        timer = setTimeout(() => resolve({ kind: "timeout" }), waitMs);
      }),
    ]);
    clearTimeout(timer);
    if (result.kind === "timeout") break;
    if (result.kind === "error") {
      streamError = result.error;
      streamDone = true;
      break;
    }
    if (result.done) {
      streamDone = true;
      break;
    }
    if (!result.value?.length) continue;
    lastChunkAt = Date.now();
    for (const frame of parser.push(result.value)) {
      if (collected) {
        overflowFrames.push(frame);
        continue;
      }
      initialFrames.push(frame);
      if (frame.type === 2 && frame.payload.length >= 3) {
        seenSignOn.add(frame.payload[2]);
      }
      if (initialComplete()) collected = true;
    }
  }

  const bodyLength = initialFrames.reduce((n, f) => n + f.raw.length, 0);
  const body = new Uint8Array(bodyLength);
  let offset = 0;
  for (const frame of initialFrames) {
    body.set(frame.raw, offset);
    offset += frame.raw.length;
  }
  log(
    `push buffered send: ${bodyLength} bytes, frames [${initialFrames.map((f) => f.type).join(",")}], ` +
      `sign-on services [${[...seenSignOn].join(",")}] expected [${[...expected].join(",")}]` +
      (initialComplete() ? "" : " (collection timed out)"),
  );

  // --- send + watcher -----------------------------------------------------
  const abort = new AbortController();
  const abortResponse = (reason: string) => {
    if (abort.signal.aborted) return;
    log(`push buffered abort: ${reason}`);
    abort.abort(new DOMException(`push round ended: ${reason}`, "AbortError"));
  };
  const onRequestAbort = () => abortResponse("linejs closed the subscription");
  if (request.signal.aborted) onRequestAbort();
  else request.signal.addEventListener("abort", onRequestAbort, { once: true });

  const handleFrame = (frame: PushFrame): boolean => {
    // Returns false when the round is over.
    if (frame.type === 2) {
      // Next talk sign-on: this connection cannot carry it, so end
      // the round and let the reconnect loop re-sign-on.
      abortResponse("next sign-on frame");
      return false;
    }
    // Ping ack (1), push ack (4) and anything else cannot be sent
    // on a buffered-body connection; drop them.
    return true;
  };

  const watch = async (): Promise<void> => {
    try {
      for (const frame of overflowFrames) {
        if (!handleFrame(frame)) return;
      }
      if (streamDone) {
        abortResponse(streamError ? "request stream error" : "request stream closed");
        return;
      }
      for (;;) {
        const { done, value } = await reader.read();
        if (done) {
          abortResponse("request stream closed");
          return;
        }
        if (!value?.length) continue;
        for (const frame of parser.push(value)) {
          if (!handleFrame(frame)) return;
        }
      }
    } catch {
      abortResponse("request stream error");
    } finally {
      request.signal.removeEventListener("abort", onRequestAbort);
      await reader.cancel().catch(() => {});
    }
  };
  // The watcher owns the request stream from here; it ends by
  // aborting the response or by the stream closing.
  void watch();

  return send(body, abort.signal);
}
