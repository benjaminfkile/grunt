// app_settings stand-in: a Map that outlives module reloads, so a "restart"
// (fresh usagePause module) reads back what the previous process stored.
const mockStore = new Map<string, string>();
jest.mock("../src/db/appSettings", () => ({
  getSetting: jest.fn(async (_db: unknown, key: string) => mockStore.get(key)),
  setSetting: jest.fn(async (_db: unknown, key: string, value: string) => {
    mockStore.set(key, value);
  }),
  deleteSetting: jest.fn(async (_db: unknown, key: string) => {
    mockStore.delete(key);
  }),
}));

import {
  BACKOFF_MINUTES,
  RESET_SLACK_MS,
  USAGE_PAUSE_KEY,
  computePausedUntil,
  enterUsagePause,
  getBackoffStep,
  getUsagePause,
  noteSuccessfulRun,
  resetUsagePauseStateForTests,
} from "../src/services/usagePause";

const db = {} as any;

beforeEach(() => {
  mockStore.clear();
  resetUsagePauseStateForTests();
});

const now = new Date("2026-11-10T18:00:00Z");
const minutes = (n: number) => n * 60 * 1000;

describe("computePausedUntil", () => {
  it("uses the parsed reset time plus two minutes of slack", () => {
    const resetAt = new Date("2026-11-10T21:00:00Z");
    expect(computePausedUntil({ kind: "usage", resetAt }, now, 0)).toEqual(
      new Date(resetAt.getTime() + RESET_SLACK_MS)
    );
  });

  it("never pauses for less than the slack when the reset time is already past", () => {
    const resetAt = new Date("2026-11-10T17:00:00Z");
    expect(computePausedUntil({ kind: "usage", resetAt }, now, 0)).toEqual(
      new Date(now.getTime() + RESET_SLACK_MS)
    );
  });

  it("backs off 5, 15, 30, 60 minutes and caps at 60 when no reset time is given", () => {
    const limit = { kind: "rate" as const, resetAt: null };
    const delays = [0, 1, 2, 3, 4, 9].map(
      (step) => computePausedUntil(limit, now, step).getTime() - now.getTime()
    );
    expect(delays).toEqual([5, 15, 30, 60, 60, 60].map(minutes));
    expect(BACKOFF_MINUTES).toEqual([5, 15, 30, 60]);
  });
});

describe("enterUsagePause / getUsagePause", () => {
  it("persists the pause in app_settings", async () => {
    const resetAt = new Date("2026-11-10T21:00:00Z");
    const pause = await enterUsagePause(db, { kind: "usage", resetAt }, now);

    expect(pause.pausedUntil).toEqual(new Date("2026-11-10T21:02:00Z"));
    const raw = mockStore.get(USAGE_PAUSE_KEY);
    expect(JSON.parse(raw!)).toEqual({
      pausedUntil: "2026-11-10T21:02:00.000Z",
      kind: "usage",
    });
    expect(await getUsagePause(db, new Date("2026-11-10T20:00:00Z"))).toEqual({
      pausedUntil: new Date("2026-11-10T21:02:00Z"),
      kind: "usage",
    });
  });

  it("returns null and clears the stored entry once the pause has expired", async () => {
    await enterUsagePause(
      db,
      { kind: "usage", resetAt: new Date("2026-11-10T21:00:00Z") },
      now
    );

    expect(await getUsagePause(db, new Date("2026-11-10T21:02:00Z"))).toBeNull();
    expect(mockStore.has(USAGE_PAUSE_KEY)).toBe(false);
  });

  it("returns null when no pause was ever set", async () => {
    expect(await getUsagePause(db, now)).toBeNull();
  });

  it("clears an unreadable stored value", async () => {
    mockStore.set(USAGE_PAUSE_KEY, "garbage");
    expect(await getUsagePause(db, now)).toBeNull();
    expect(mockStore.has(USAGE_PAUSE_KEY)).toBe(false);
  });

  it("survives a restart: a freshly loaded module still sees the stored pause", async () => {
    await enterUsagePause(db, { kind: "rate", resetAt: null }, now);

    let reloaded: typeof import("../src/services/usagePause") | undefined;
    jest.isolateModules(() => {
      reloaded = require("../src/services/usagePause");
    });

    expect(await reloaded!.getUsagePause(db, new Date(now.getTime() + minutes(4)))).toEqual({
      pausedUntil: new Date(now.getTime() + minutes(5)),
      kind: "rate",
    });
    expect(await reloaded!.getUsagePause(db, new Date(now.getTime() + minutes(5)))).toBeNull();
  });

  it("advances the backoff for consecutive limits without a reset time and resets after a successful run", async () => {
    const limit = { kind: "overloaded" as const, resetAt: null };
    const delays: number[] = [];
    for (let i = 0; i < 5; i++) {
      const p = await enterUsagePause(db, limit, now);
      delays.push(p.pausedUntil.getTime() - now.getTime());
    }
    expect(delays).toEqual([5, 15, 30, 60, 60].map(minutes));

    noteSuccessfulRun();
    expect(getBackoffStep()).toBe(0);
    const p = await enterUsagePause(db, limit, now);
    expect(p.pausedUntil.getTime() - now.getTime()).toBe(minutes(5));
  });

  it("does not advance the backoff when the limit carried a reset time", async () => {
    await enterUsagePause(
      db,
      { kind: "usage", resetAt: new Date("2026-11-10T21:00:00Z") },
      now
    );
    expect(getBackoffStep()).toBe(0);
  });
});
