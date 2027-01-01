/**
 * Self-driven polling listen loops (talk sync / square fetchMyEvents).
 *
 * Chrome's fetch `duplex: "half"` is literally half-duplex: while the
 * /PUSH request body stream stays open, no response is delivered to
 * JS, so PUSH events only surfaced at disconnect+reconnect. Sending
 * the sign-on frames as a buffered body instead made the real server
 * close the stream after ~32ms. PUSH therefore cannot deliver events
 * in the browser at all, and the app polls the same RPCs the PUSH
 * sign-on would have driven (talk sync via linejs resyncTalk, square
 * fetchMyEvents without subscriptionId -- the official client's
 * one-shot RPC form; event continuity is carried by syncToken).
 *
 * Intervals are constants so they can be retuned against observed
 * rate limiting without touching loop logic.
 */
export const POLL_LISTEN = {
  /** Talk sync interval while the page is visible. */
  talkIntervalMs: 3000,
  /** Square fetchMyEvents interval while the page is visible. */
  squareIntervalMs: 5000,
  /** Talk interval while document.hidden. */
  talkHiddenIntervalMs: 15000,
  /** Square interval while document.hidden. */
  squareHiddenIntervalMs: 30000,
  /** First error retry delay; doubles per consecutive failure. */
  backoffBaseMs: 5000,
  /** Error retry delay cap. */
  backoffMaxMs: 60000,
  /** Consecutive talk failures before reporting disconnected. */
  disconnectAfterFailures: 3,
  /**
   * Talk sync is a long poll on the real server: an empty round
   * that took at least this long was held by the server, so the
   * next round starts immediately instead of sleeping. Only an
   * empty round answered faster than this sleeps the interval,
   * which keeps a non-holding server from busy-looping.
   */
  talkLongPollThresholdMs: 1000,
  /** Operations per talk sync round (linejs resyncTalk limit). */
  talkSyncLimit: 100,
} as const;

export interface PollLoopOptions {
  intervalMs: number;
  hiddenIntervalMs: number;
  /**
   * One poll round. Throwing counts as a failure (backoff).
   * Returning a number overrides the success delay in ms
   * (0 = next round immediately, no sleep).
   */
  poll: () => Promise<number | void>;
  /** False once the owning listen session is gone; loop exits. */
  isActive: () => boolean;
  /** Aborted by the owner to interrupt the sleep between rounds. */
  signal: AbortSignal;
  onSuccess?: () => void;
  /**
   * Called on a failed round. Return "stop" to end the loop
   * (e.g. auth rejection); anything else backs off and retries.
   */
  onError?: (error: unknown, consecutiveFailures: number) => "stop" | void;
  /** Injectable for tests; defaults to document.hidden. */
  isHidden?: () => boolean;
  /** Injectable for tests; defaults to an abortable timer that also
   * wakes early when the page becomes visible again. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

function documentHidden(): boolean {
  return typeof document !== "undefined" && document.hidden;
}

/**
 * Abortable sleep. Also resolves early when the page becomes
 * visible, so returning to the tab does not wait out a hidden
 * interval before the next poll.
 */
export function pollSleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisible);
      }
      resolve();
    };
    const onVisible = () => {
      if (!documentHidden()) done();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisible);
    }
  });
}

/**
 * Run poll rounds until isActive() goes false, the signal aborts,
 * or onError returns "stop". The first round runs immediately.
 * Success waits intervalMs (hiddenIntervalMs while hidden);
 * failure waits backoffBaseMs doubling per consecutive failure,
 * capped at backoffMaxMs. A round that finishes after the session
 * ended does not schedule another round; discarding its results
 * is the poll callback's job (generation check).
 */
export async function runPollLoop(options: PollLoopOptions): Promise<void> {
  const isHidden = options.isHidden ?? documentHidden;
  const sleep = options.sleep ?? pollSleep;
  let failures = 0;
  while (options.isActive() && !options.signal.aborted) {
    let delay: number;
    try {
      const override = await options.poll();
      failures = 0;
      options.onSuccess?.();
      delay = override ??
        (isHidden() ? options.hiddenIntervalMs : options.intervalMs);
    } catch (error) {
      failures++;
      if (options.onError?.(error, failures) === "stop") return;
      delay = Math.min(
        POLL_LISTEN.backoffMaxMs,
        POLL_LISTEN.backoffBaseMs * 2 ** (failures - 1),
      );
    }
    if (!options.isActive() || options.signal.aborted) return;
    if (delay > 0) await sleep(delay, options.signal);
  }
}

export interface TalkPollRoundOptions<Operation> {
  /** One sync round; must be called with maxRounds=1 semantics. */
  resync: () => Promise<Operation[]>;
  /** Apply one operation; errors are caught per operation. */
  apply: (operation: Operation) => Promise<void>;
  isActive: () => boolean;
  /** Injectable for tests. */
  now?: () => number;
}

/**
 * One talk poll: sync rounds of a single resyncTalk(1) call each,
 * applying operations as soon as a round returns. resyncTalk()
 * with its default 10 rounds must not be used here: sync is a
 * long poll, so after a round delivers operations the next round
 * is held until the following event, and nothing would be
 * applied in between. A full round (talkSyncLimit operations)
 * means backlog, so rounds continue until a partial/empty one.
 *
 * Returns the next-round delay for runPollLoop: 0 (immediate)
 * when operations arrived or the empty round was held by the
 * server (long poll), undefined (normal interval sleep) only
 * for an immediately-answered empty round.
 */
export async function runTalkPollRound<Operation>(
  options: TalkPollRoundOptions<Operation>,
): Promise<number | undefined> {
  const now = options.now ?? Date.now;
  let received = 0;
  let lastRoundMs = 0;
  while (options.isActive()) {
    const started = now();
    const operations = await options.resync();
    lastRoundMs = now() - started;
    received += operations.length;
    for (const operation of operations) {
      if (!options.isActive()) return undefined;
      try {
        await options.apply(operation);
      } catch {
        // One bad operation must not kill the loop.
      }
    }
    if (operations.length < POLL_LISTEN.talkSyncLimit) break;
  }
  if (received > 0) return 0;
  return lastRoundMs >= POLL_LISTEN.talkLongPollThresholdMs
    ? 0
    : undefined;
}
