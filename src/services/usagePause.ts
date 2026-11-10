import { Knex } from "knex";
import { ClaudeLimit, LimitKind } from "../interfaces";
import { deleteSetting, getSetting, setSetting } from "../db/appSettings";

// Process-wide "stop claiming work until <time>" switch, set when a Claude run
// stops on a usage / rate limit. Persisted in app_settings so a restart does
// not resume early, and read straight from the DB on every check so an
// orchestrator-only API instance reports the same pause the worker sees.
export const USAGE_PAUSE_KEY = "usage_limit_paused_until";

// Slack added on top of a parsed reset time so we don't race the limit window.
export const RESET_SLACK_MS = 2 * 60 * 1000;

// Backoff used when the limit message carried no reset time: 5, 15, 30, then
// 60 minutes for every further consecutive limit. Resets after a successful run.
export const BACKOFF_MINUTES: readonly number[] = [5, 15, 30, 60];

export interface UsagePause {
  pausedUntil: Date;
  kind: LimitKind;
}

// Index into BACKOFF_MINUTES for the next null-resetAt limit. Kept in memory
// only: after a restart the persisted pausedUntil still holds, the next
// backoff just starts again from 5 minutes.
let backoffStep = 0;

export function computePausedUntil(
  limit: ClaudeLimit,
  now: Date,
  step: number
): Date {
  if (limit.resetAt) {
    // A reset time already in the past still gets the slack from now, so a
    // stale timestamp can't turn into an immediate retry loop.
    const base = Math.max(limit.resetAt.getTime(), now.getTime());
    return new Date(base + RESET_SLACK_MS);
  }
  const minutes = BACKOFF_MINUTES[Math.min(step, BACKOFF_MINUTES.length - 1)];
  return new Date(now.getTime() + minutes * 60 * 1000);
}

// Records a limit and persists the resulting pause. Returns the pause so the
// caller can log it.
export async function enterUsagePause(
  db: Knex,
  limit: ClaudeLimit,
  now: Date = new Date()
): Promise<UsagePause> {
  const pausedUntil = computePausedUntil(limit, now, backoffStep);
  if (!limit.resetAt) backoffStep++;
  await setSetting(
    db,
    USAGE_PAUSE_KEY,
    JSON.stringify({ pausedUntil: pausedUntil.toISOString(), kind: limit.kind })
  );
  return { pausedUntil, kind: limit.kind };
}

// Returns the active pause, or null. An expired (or unreadable) entry is
// cleared from storage as a side effect.
export async function getUsagePause(
  db: Knex,
  now: Date = new Date()
): Promise<UsagePause | null> {
  const raw = await getSetting(db, USAGE_PAUSE_KEY);
  if (!raw) return null;

  let pause: UsagePause | null = null;
  try {
    const parsed = JSON.parse(raw) as { pausedUntil?: unknown; kind?: unknown };
    const until = new Date(String(parsed.pausedUntil));
    if (!Number.isNaN(until.getTime())) {
      pause = { pausedUntil: until, kind: (parsed.kind as LimitKind) ?? "usage" };
    }
  } catch {
    pause = null;
  }

  if (!pause || pause.pausedUntil.getTime() <= now.getTime()) {
    await deleteSetting(db, USAGE_PAUSE_KEY);
    return null;
  }
  return pause;
}

export function noteSuccessfulRun(): void {
  backoffStep = 0;
}

export function getBackoffStep(): number {
  return backoffStep;
}

export function resetUsagePauseStateForTests(): void {
  backoffStep = 0;
}
