import { describe, expect, it } from "vitest";
import {
  POLL_LISTEN,
  runPollLoop,
  runTalkPollRound,
} from "../src/backend/linejs/poll-listen";

/** Sleep stub recording delays; resolves immediately. */
function recordingSleep(delays: number[]) {
  return async (ms: number) => {
    delays.push(ms);
  };
}

describe("runPollLoop", () => {
  it("polls immediately, then waits the visible interval", async () => {
    const delays: number[] = [];
    let rounds = 0;
    await runPollLoop({
      intervalMs: POLL_LISTEN.talkIntervalMs,
      hiddenIntervalMs: POLL_LISTEN.talkHiddenIntervalMs,
      signal: new AbortController().signal,
      isActive: () => rounds < 3,
      isHidden: () => false,
      sleep: recordingSleep(delays),
      poll: async () => {
        rounds++;
      },
    });
    expect(rounds).toBe(3);
    expect(delays).toEqual([3000, 3000]);
  });

  it("uses the hidden interval while hidden", async () => {
    const delays: number[] = [];
    let rounds = 0;
    await runPollLoop({
      intervalMs: POLL_LISTEN.squareIntervalMs,
      hiddenIntervalMs: POLL_LISTEN.squareHiddenIntervalMs,
      signal: new AbortController().signal,
      isActive: () => rounds < 2,
      isHidden: () => true,
      sleep: recordingSleep(delays),
      poll: async () => {
        rounds++;
      },
    });
    expect(delays).toEqual([30000]);
  });

  it("backs off exponentially on failure and resets on success", async () => {
    const delays: number[] = [];
    const outcomes = [false, false, false, true, false, true];
    let rounds = 0;
    const failuresSeen: number[] = [];
    await runPollLoop({
      intervalMs: 3000,
      hiddenIntervalMs: 15000,
      signal: new AbortController().signal,
      isActive: () => rounds < outcomes.length,
      isHidden: () => false,
      sleep: recordingSleep(delays),
      poll: async () => {
        if (!outcomes[rounds++]) throw new Error("boom");
      },
      onError: (_error, failures) => {
        failuresSeen.push(failures);
      },
    });
    expect(failuresSeen).toEqual([1, 2, 3, 1]);
    expect(delays).toEqual([5000, 10000, 20000, 3000, 5000]);
  });

  it("caps backoff at backoffMaxMs", async () => {
    const delays: number[] = [];
    let rounds = 0;
    await runPollLoop({
      intervalMs: 3000,
      hiddenIntervalMs: 15000,
      signal: new AbortController().signal,
      isActive: () => rounds < 6,
      sleep: recordingSleep(delays),
      poll: async () => {
        rounds++;
        throw new Error("boom");
      },
    });
    expect(delays).toEqual([5000, 10000, 20000, 40000, 60000]);
  });

  it("stops when onError returns stop (auth rejection)", async () => {
    let rounds = 0;
    await runPollLoop({
      intervalMs: 3000,
      hiddenIntervalMs: 15000,
      signal: new AbortController().signal,
      isActive: () => true,
      sleep: recordingSleep([]),
      poll: async () => {
        rounds++;
        throw new Error("NOT_AUTHORIZED");
      },
      onError: () => "stop",
    });
    expect(rounds).toBe(1);
  });

  it("discards a round finishing after the session ended", async () => {
    // Mirrors the backend generation check: the poll callback sees
    // isActive() false after its RPC and drops the results; the
    // loop must not schedule another round.
    let active = true;
    let rounds = 0;
    const applied: number[] = [];
    await runPollLoop({
      intervalMs: 3000,
      hiddenIntervalMs: 15000,
      signal: new AbortController().signal,
      isActive: () => active,
      sleep: recordingSleep([]),
      poll: async () => {
        rounds++;
        active = false; // generation replaced during the RPC
        if (active) applied.push(rounds);
      },
    });
    expect(rounds).toBe(1);
    expect(applied).toEqual([]);
  });

  it("sleep is interrupted by abort (stop)", async () => {
    const abort = new AbortController();
    let rounds = 0;
    const loop = runPollLoop({
      intervalMs: 60000,
      hiddenIntervalMs: 60000,
      signal: abort.signal,
      isActive: () => true,
      // Real pollSleep via the default.
      poll: async () => {
        rounds++;
      },
    });
    // Let the first round finish and the loop enter its sleep.
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(rounds).toBe(1);
    abort.abort();
    await loop; // resolves promptly instead of after 60s
    expect(rounds).toBe(1);
  });
});

describe("runTalkPollRound", () => {
  it("applies a round's operations without waiting for another round", async () => {
    // Long-poll regression: the first round delivers operations;
    // a second round would be held until the next event, so the
    // poll must return (delay 0) after applying round one.
    let resyncCalls = 0;
    const applied: number[] = [];
    const delay = await runTalkPollRound({
      resync: async () => {
        resyncCalls++;
        return [1, 2, 3];
      },
      apply: async (op) => {
        applied.push(op);
      },
      isActive: () => true,
      now: () => 0,
    });
    expect(resyncCalls).toBe(1);
    expect(applied).toEqual([1, 2, 3]);
    expect(delay).toBe(0);
  });

  it("continues rounds while a full backlog page returns", async () => {
    const pages = [
      Array.from({ length: POLL_LISTEN.talkSyncLimit }, (_, i) => i),
      Array.from({ length: POLL_LISTEN.talkSyncLimit }, (_, i) => 100 + i),
      [200],
    ];
    let resyncCalls = 0;
    const applied: number[] = [];
    const delay = await runTalkPollRound({
      resync: async () => pages[resyncCalls++],
      apply: async (op) => {
        applied.push(op);
      },
      isActive: () => true,
      now: () => 0,
    });
    expect(resyncCalls).toBe(3);
    expect(applied.length).toBe(201);
    expect(applied[100]).toBe(100);
    expect(delay).toBe(0);
  });

  it("re-polls immediately after a held (long-poll) empty round", async () => {
    let clock = 0;
    const delay = await runTalkPollRound({
      resync: async () => {
        clock += 60000; // server held the round
        return [];
      },
      apply: async () => {},
      isActive: () => true,
      now: () => clock,
    });
    expect(delay).toBe(0);
  });

  it("sleeps the interval after an immediately-answered empty round", async () => {
    let clock = 0;
    const delay = await runTalkPollRound({
      resync: async () => {
        clock += 50;
        return [];
      },
      apply: async () => {},
      isActive: () => true,
      now: () => clock,
    });
    expect(delay).toBeUndefined();
  });

  it("one bad operation does not stop the rest", async () => {
    const applied: number[] = [];
    await runTalkPollRound({
      resync: async () => [1, 2, 3],
      apply: async (op) => {
        if (op === 2) throw new Error("bad op");
        applied.push(op);
      },
      isActive: () => true,
      now: () => 0,
    });
    expect(applied).toEqual([1, 3]);
  });
});

describe("runPollLoop delay override", () => {
  it("poll returning 0 skips the sleep; undefined sleeps interval", async () => {
    const delays: number[] = [];
    const overrides: (number | undefined)[] = [0, undefined, 0];
    let rounds = 0;
    await runPollLoop({
      intervalMs: 3000,
      hiddenIntervalMs: 15000,
      signal: new AbortController().signal,
      isActive: () => rounds < overrides.length,
      isHidden: () => false,
      sleep: recordingSleep(delays),
      poll: async () => overrides[rounds++],
    });
    expect(rounds).toBe(3);
    expect(delays).toEqual([3000]);
  });
});
