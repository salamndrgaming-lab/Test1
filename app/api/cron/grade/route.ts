import { NextResponse } from "next/server";
import type { League } from "@/types";
import { fetchGameSnapshot } from "@/lib/providers/espn";
import {
  applyClosingLine,
  gradePrediction,
  type PredictionRecord,
} from "@/lib/predictions";
import { appendToLog, readLog, storeConfigured } from "@/lib/predictionStore";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Settle the log on a schedule, with nobody watching.
 *
 * This is the half of the fix that a database alone does not buy. Grading used
 * to run only while a reader had the page open, so a month of unattended
 * running produced a month of nothing. Storage makes the record durable; this
 * makes it ADVANCE. Between them, "the model has run for weeks with no update
 * to its accuracy" stops being possible for want of an observer.
 *
 * Two different questions get answered on two different clocks, which is why
 * both run here. A closing line is readable within the hour and tells us
 * whether the market moved toward our number — low variance, meaningful
 * within tens of picks. A final score takes hours and tells us far less per
 * pick. The cron does not care about either delay; it simply retries every
 * day until each is answerable, which is the thing a human visit could never
 * promise.
 */

/** Games per run. ESPN is keyless but not free of latency. */
const BATCH = 60;
/** A pick is not worth asking about until the game has had time to finish. */
const SETTLE_DELAY_MS = 3 * 60 * 60 * 1000;
const CLOSE_DELAY_MS = 45 * 60 * 1000;
/**
 * Stop asking eventually. A game whose id never resolves would otherwise be
 * retried daily forever, crowding out picks that can still be settled.
 */
const ABANDON_AFTER_MS = 21 * 24 * 60 * 60 * 1000;

function authorised(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  // Vercel signs scheduled invocations with CRON_SECRET when it is set. With
  // no secret configured the route stays open, which is the documented
  // default — it only ever reads public scores and writes our own log.
  if (!secret) return true;
  const header = req.headers.get("authorization");
  return header === `Bearer ${secret}`;
}

export async function GET(req: Request) {
  if (!authorised(req)) {
    return NextResponse.json({ error: "unauthorised" }, { status: 401 });
  }
  if (!storeConfigured()) {
    return NextResponse.json({
      stored: false,
      reason: "no-store-configured",
      graded: 0,
      priced: 0,
    });
  }

  const now = Date.now();
  const log = await readLog();
  const age = (r: PredictionRecord) => now - +new Date(r.recordedAt);

  const needsGrade = log.records.filter(
    (r) => !r.graded && age(r) > SETTLE_DELAY_MS && age(r) < ABANDON_AFTER_MS,
  );
  const needsClose = log.records.filter(
    (r) =>
      r.lineValue === undefined &&
      r.probabilityValue === undefined &&
      age(r) > CLOSE_DELAY_MS &&
      age(r) < ABANDON_AFTER_MS,
  );

  // One snapshot per GAME, however many picks sit on it.
  const games = new Map<string, League>();
  for (const r of [...needsGrade, ...needsClose]) {
    if (games.size >= BATCH) break;
    games.set(r.gameId, r.league);
  }
  if (games.size === 0) {
    return NextResponse.json({
      stored: true,
      pending: needsGrade.length,
      unpriced: needsClose.length,
      graded: 0,
      priced: 0,
      total: log.records.length,
    });
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45_000);
  try {
    const settled = await Promise.allSettled(
      [...games.entries()].map(([gameId, league]) =>
        fetchGameSnapshot(league, gameId, controller.signal),
      ),
    );
    const results = new Map<string, NonNullable<(typeof snapshots)[number]["result"]>>();
    const closings = new Map<string, NonNullable<(typeof snapshots)[number]["closing"]>>();
    const snapshots = settled
      .filter((s) => s.status === "fulfilled")
      .map((s) => (s as PromiseFulfilledResult<Awaited<ReturnType<typeof fetchGameSnapshot>>>).value);
    for (const s of snapshots) {
      if (s.result) results.set(s.gameId, s.result);
      if (s.closing) closings.set(s.gameId, s.closing);
    }

    const changed: PredictionRecord[] = [];
    let graded = 0;
    let priced = 0;
    for (const r of log.records) {
      let next = r;
      const res = results.get(r.gameId);
      if (!next.graded && res) {
        const g = gradePrediction(next, res);
        if (g.graded) {
          next = g;
          graded++;
        }
      }
      const close = closings.get(r.gameId);
      if (
        next.lineValue === undefined &&
        next.probabilityValue === undefined &&
        close
      ) {
        const c = applyClosingLine(next, close);
        if (c !== next) {
          next = c;
          priced++;
        }
      }
      if (next !== r) changed.push(next);
    }

    const write =
      changed.length > 0
        ? await appendToLog(changed)
        : { added: 0, updated: 0, total: log.records.length, stored: true };

    return NextResponse.json({
      stored: true,
      gamesChecked: games.size,
      graded,
      priced,
      written: write.updated,
      pending: needsGrade.length - graded,
      unpriced: needsClose.length - priced,
      total: write.total,
      at: new Date().toISOString(),
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "cron-failed" },
      { status: 503 },
    );
  } finally {
    clearTimeout(timer);
  }
}
