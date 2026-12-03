"use client";

import { useCallback, useMemo, useState } from "react";
import type { League, SgpLeg } from "@/types";
import { usePersistentState } from "@/lib/usePersistentState";
import {
  applyClosingLine,
  mergeRecords,
  gradePrediction,
  scoreClv,
  scorePredictions,
  toPrediction,
  type GameResult,
  type PredictionRecord,
} from "@/lib/predictions";
import type { ClosingLine } from "@/types";

const CAP = 500;
/** Don't bother asking for a result until the game has had time to finish. */
const SETTLE_DELAY_MS = 3 * 60 * 60 * 1000;
/**
 * How long after a pick we start looking for the closing line. The market has
 * to have moved and settled, but we want this long before the final score —
 * that earlier read is the whole point of tracking CLV.
 */
const CLOSE_DELAY_MS = 45 * 60 * 1000;

export function usePredictions() {
  const [records, setRecords] = usePersistentState<PredictionRecord[]>(
    "newsscope.predictions",
    [],
  );
  /**
   * Whether a durable log is behind this, and when it last changed.
   *
   * null until asked. `stored: false` means the server has no store wired up
   * and this is the old browser-only behaviour, which the panel then says out
   * loud rather than implying a permanence that is not there.
   */
  const [server, setServer] = useState<{
    stored: boolean;
    updatedAt?: string;
    total?: number;
  } | null>(null);

  /**
   * Push what this browser knows to the shared log.
   *
   * Fire-and-forget on purpose: a failed push costs nothing because the
   * records stay local and the next push re-sends them, and the merge on the
   * server is idempotent. Blocking a render on it would trade a real feature
   * for an imaginary one.
   */
  const push = useCallback(async (toSend: PredictionRecord[]) => {
    if (toSend.length === 0) return;
    try {
      await fetch("/api/predictions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ records: toSend.slice(0, 500) }),
      });
    } catch {
      /* retried on the next sync */
    }
  }, []);

  /**
   * Pull the shared log in and merge it with this browser's.
   *
   * Both directions matter. The server holds what every device and every cron
   * pass has learned, including grades settled while nobody was looking; this
   * browser may hold picks made offline or before the store existed. Merging
   * is additive both ways, so neither can erase the other.
   */
  const syncServer = useCallback(async () => {
    let incoming: PredictionRecord[] = [];
    try {
      const res = await fetch("/api/predictions");
      const json = await res.json();
      if (!json?.stored) {
        setServer({ stored: false });
        return 0;
      }
      setServer({
        stored: true,
        updatedAt: json.updatedAt,
        total: (json.records ?? []).length,
      });
      incoming = json.records ?? [];
    } catch {
      return 0;
    }
    let changed = 0;
    let localOnly: PredictionRecord[] = [];
    setRecords((prev) => {
      const serverIds = new Set(incoming.map((r) => r.id));
      localOnly = prev.filter((r) => !serverIds.has(r.id));
      const { records: merged, added, updated } = mergeRecords(prev, incoming);
      changed = added + updated;
      return merged.slice(0, CAP);
    });
    // Anything this browser has that the server does not, send up.
    void push(localOnly);
    return changed;
  }, [setRecords, push]);

  /** Log any legs we haven't seen before. Safe to call on every render. */
  const record = useCallback(
    (legs: SgpLeg[]) => {
      setRecords((prev) => {
        const seen = new Set(prev.map((r) => r.id));
        const additions = legs
          .map(toPrediction)
          .filter((p): p is PredictionRecord => p !== null && !seen.has(p.id));
        if (additions.length === 0) return prev;
        void push(additions);
        return [...additions, ...prev].slice(0, CAP);
      });
    },
    [setRecords, push],
  );

  /** Ungraded picks, for display. */
  const pendingCount = useMemo(
    () => records.filter((r) => !r.graded).length,
    [records],
  );

  /** Picks still waiting on a closing line. */
  const unpricedCount = useMemo(
    () =>
      records.filter(
        (r) => r.lineValue === undefined && r.probabilityValue === undefined,
      ).length,
    [records],
  );

  /**
   * Read the market's closing number for picks that have had time to settle.
   *
   * Deliberately separate from grading: a pick gets its CLV verdict within the
   * hour, while the score can be hours away and tells us far less per pick.
   */
  const checkClosingLines = useCallback(async () => {
    const ready = records.filter(
      (r) =>
        r.lineValue === undefined &&
        r.probabilityValue === undefined &&
        Date.now() - +new Date(r.recordedAt) > CLOSE_DELAY_MS,
    );
    if (ready.length === 0) return 0;

    const byGame = new Map<string, League>();
    for (const r of ready) byGame.set(r.gameId, r.league);
    const payload = [...byGame.entries()]
      .slice(0, 25)
      .map(([gameId, league]) => ({ gameId, league }));

    let closingLines: ClosingLine[] = [];
    try {
      const res = await fetch("/api/sgp/grade", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pending: payload }),
      });
      closingLines = (await res.json()).closingLines ?? [];
    } catch {
      return 0;
    }
    if (closingLines.length === 0) return 0;

    const byId = new Map(closingLines.map((c) => [c.gameId, c]));
    let priced = 0;
    const pushed: PredictionRecord[] = [];
    setRecords((prev) =>
      prev.map((r) => {
        if (r.lineValue !== undefined || r.probabilityValue !== undefined) {
          return r;
        }
        const closing = byId.get(r.gameId);
        if (!closing) return r;
        const next = applyClosingLine(r, closing);
        if (next !== r) { priced++; pushed.push(next); }
        return next;
      }),
    );
    void push(pushed);
    return priced;
  }, [records, setRecords, push]);

  /** Ask the server for final scores and settle whatever has finished. */
  const grade = useCallback(async () => {
    // the settle delay is evaluated here, not during render, so the hook stays pure
    const ready = records.filter(
      (r) => !r.graded && Date.now() - +new Date(r.recordedAt) > SETTLE_DELAY_MS,
    );
    if (ready.length === 0) return 0;
    const byGame = new Map<string, League>();
    for (const r of ready) byGame.set(r.gameId, r.league);
    const payload = [...byGame.entries()]
      .slice(0, 25)
      .map(([gameId, league]) => ({ gameId, league }));

    let results: GameResult[] = [];
    try {
      const res = await fetch("/api/sgp/grade", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pending: payload }),
      });
      results = (await res.json()).results ?? [];
    } catch {
      return 0;
    }
    if (results.length === 0) return 0;

    const byId = new Map(results.map((r) => [r.gameId, r]));
    let graded = 0;
    const pushed: PredictionRecord[] = [];
    setRecords((prev) =>
      prev.map((r) => {
        if (r.graded) return r;
        const result = byId.get(r.gameId);
        if (!result) return r;
        graded++;
        const next = gradePrediction(r, result);
        pushed.push(next);
        return next;
      }),
    );
    // Share the settlement: a grade learned on one device belongs to the log,
    // not to the browser that happened to be open when the game ended.
    void push(pushed);
    return graded;
  }, [records, setRecords, push]);

  const score = useMemo(() => scorePredictions(records), [records]);
  const clv = useMemo(() => scoreClv(records), [records]);

  return {
    records,
    record,
    grade,
    checkClosingLines,
    score,
    clv,
    pendingCount,
    unpricedCount,
    /** Durable-store state: null until synced, { stored: false } when absent. */
    server,
    syncServer,
    clear: () => setRecords([]),
  };
}
