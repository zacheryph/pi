import { setImmediate as waitForImmediate } from "node:timers/promises";
import { describe, expect, test } from "vitest";

import type { AgentUsage } from "./agent-types.js";
import type { PiSessionStats } from "./rpc-types.js";
import { PiUsagePoller, type PiUsagePollScheduler } from "./usage-poller.js";

class ManualPollScheduler implements PiUsagePollScheduler {
  private readonly polls: Array<{ active: boolean; callback: () => void }> = [];

  schedulePoll(callback: () => void): () => void {
    const poll = { active: true, callback };
    this.polls.push(poll);
    return () => {
      poll.active = false;
    };
  }

  poll(): void {
    const poll = this.polls.shift();
    if (!poll) throw new Error("No context usage poll is scheduled");
    if (poll.active) poll.callback();
  }

  activePollCount(): number {
    return this.polls.filter((poll) => poll.active).length;
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

describe("Pi usage poller", () => {
  test("emits only changed usage while active", async () => {
    const scheduler = new ManualPollScheduler();
    const updates: AgentUsage[] = [];
    let stats: PiSessionStats = {
      tokens: { input: 100, cacheRead: 10, output: 20 },
      cost: 0.01,
      contextUsage: { contextWindow: 200_000, tokens: 130 },
    };
    const poller = new PiUsagePoller({
      scheduler,
      readStats: async () => stats,
      onUsage: (update) => updates.push(update),
      onPollError: (error) => {
        throw error;
      },
    });

    poller.startTurn();
    scheduler.poll();
    await waitForImmediate();
    scheduler.poll();
    await waitForImmediate();
    stats = { ...stats, contextUsage: { contextWindow: 200_000, tokens: 150 } };
    scheduler.poll();
    await waitForImmediate();

    expect(updates).toEqual([
      {
        inputTokens: 100,
        cachedInputTokens: 10,
        outputTokens: 20,
        totalCostUsd: 0.01,
        contextWindowMaxTokens: 200_000,
        contextWindowUsedTokens: 130,
      },
      {
        inputTokens: 100,
        cachedInputTokens: 10,
        outputTokens: 20,
        totalCostUsd: 0.01,
        contextWindowMaxTokens: 200_000,
        contextWindowUsedTokens: 150,
      },
    ]);
    expect(scheduler.activePollCount()).toBe(1);
    poller.stopTurn();
    expect(scheduler.activePollCount()).toBe(0);
  });

  test("drops an in-flight poll without hiding the final refresh", async () => {
    const scheduler = new ManualPollScheduler();
    const inFlightStats = deferred<PiSessionStats>();
    const finalStats = { contextUsage: { contextWindow: 200_000, tokens: 150 } };
    const finalUsage = {
      inputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 0,
      totalCostUsd: 0,
      contextWindowMaxTokens: 200_000,
      contextWindowUsedTokens: 150,
    };
    const updates: Array<{ usage: AgentUsage; turnId?: string }> = [];
    let readCount = 0;
    const poller = new PiUsagePoller({
      scheduler,
      readStats: async () => {
        readCount += 1;
        return readCount === 1 ? inFlightStats.promise : finalStats;
      },
      onUsage: (usage, turnId) => updates.push({ usage, turnId }),
      onPollError: (error) => {
        throw error;
      },
    });

    poller.startTurn();
    scheduler.poll();
    await expect(poller.completeTurn("turn-1")).resolves.toBeUndefined();
    inFlightStats.resolve({
      contextUsage: { contextWindow: 200_000, tokens: 130 },
    });
    await waitForImmediate();

    expect(updates).toEqual([{ usage: finalUsage, turnId: "turn-1" }]);
    await expect(poller.completeTurn()).resolves.toBeUndefined();
    expect(updates).toEqual([{ usage: finalUsage, turnId: "turn-1" }]);
  });

  test("drops a final refresh when a newer turn starts", async () => {
    const scheduler = new ManualPollScheduler();
    const finalStats = deferred<PiSessionStats>();
    const updates: AgentUsage[] = [];
    const poller = new PiUsagePoller({
      scheduler,
      readStats: () => finalStats.promise,
      onUsage: (usage) => updates.push(usage),
      onPollError: (error) => {
        throw error;
      },
    });

    poller.startTurn();
    const completion = poller.completeTurn();
    poller.startTurn();
    finalStats.resolve({ contextUsage: { contextWindow: 200_000, tokens: 150 } });

    await expect(completion).resolves.toBeUndefined();
    expect(updates).toEqual([]);
    expect(scheduler.activePollCount()).toBe(1);
    poller.stopTurn();
  });

  test("close permanently suppresses pending usage", async () => {
    const scheduler = new ManualPollScheduler();
    const finalStats = deferred<PiSessionStats>();
    const updates: AgentUsage[] = [];
    const poller = new PiUsagePoller({
      scheduler,
      readStats: () => finalStats.promise,
      onUsage: (usage) => updates.push(usage),
      onPollError: (error) => {
        throw error;
      },
    });

    poller.startTurn();
    const completion = poller.completeTurn();
    poller.close();
    poller.startTurn();
    finalStats.resolve({ contextUsage: { contextWindow: 200_000, tokens: 150 } });

    await expect(completion).resolves.toBeUndefined();
    expect(updates).toEqual([]);
    expect(scheduler.activePollCount()).toBe(0);
  });

  describe("seed", () => {
    const stats: PiSessionStats = {
      cost: 0.5,
      contextUsage: { contextWindow: 200_000, tokens: 37_000 },
    };
    const seededUsage = {
      inputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 0,
      totalCostUsd: 0.5,
      contextWindowMaxTokens: 200_000,
      contextWindowUsedTokens: 37_000,
    };

    function create(
      readStats: () => Promise<PiSessionStats>,
      updates: Array<{ usage: AgentUsage; seeded: boolean }>,
    ) {
      return new PiUsagePoller({
        scheduler: new ManualPollScheduler(),
        readStats,
        onUsage: (usage, _turnId, _stats, seeded) => updates.push({ usage, seeded }),
        onPollError: (error) => {
          throw error;
        },
      });
    }

    test("publishes usage once, flagged as seeded", async () => {
      const updates: Array<{ usage: AgentUsage; seeded: boolean }> = [];
      let reads = 0;
      const poller = create(async () => {
        reads += 1;
        return stats;
      }, updates);

      await poller.seed();
      await poller.seed();

      expect(updates).toEqual([{ usage: seededUsage, seeded: true }]);
      expect(reads).toBe(1);
    });

    test("publishes nothing for a session with no usage or when stats fail", async () => {
      const updates: Array<{ usage: AgentUsage; seeded: boolean }> = [];
      await create(async () => ({}), updates).seed();
      await create(async () => {
        throw new Error("stats unavailable");
      }, updates).seed();
      expect(updates).toEqual([]);
    });

    test("is dropped once a turn has started, published or the poller closed", async () => {
      const updates: Array<{ usage: AgentUsage; seeded: boolean }> = [];

      const slow = deferred<PiSessionStats>();
      const starting = create(() => slow.promise, updates);
      const seeding = starting.seed();
      starting.startTurn();
      slow.resolve(stats);
      await seeding;
      starting.stopTurn();

      const published = create(async () => stats, updates);
      await published.completeTurn("turn-1");
      await published.seed();

      const closing = deferred<PiSessionStats>();
      const closed = create(() => closing.promise, updates);
      const closeSeeding = closed.seed();
      closed.close();
      closing.resolve(stats);
      await closeSeeding;

      expect(updates).toEqual([{ usage: seededUsage, seeded: false }]);
    });

    test("does not stop the first turn from publishing the same usage", async () => {
      const updates: Array<{ usage: AgentUsage; seeded: boolean }> = [];
      const poller = create(async () => stats, updates);
      await poller.seed();
      await poller.completeTurn("turn-1");
      expect(updates.map((update) => update.seeded)).toEqual([true, false]);
    });
  });
});
