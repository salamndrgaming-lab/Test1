import { NextResponse } from "next/server";
import type { PredictionRecord } from "@/lib/predictions";
import { scorePredictions, scoreClv } from "@/lib/predictions";
import { appendToLog, readLog, storeConfigured } from "@/lib/predictionStore";

export const dynamic = "force-dynamic";
export const revalidate = 0;

/**
 * The shared prediction log: read it, or add to it.
 *
 * GET returns every record plus the same score the panel used to compute from
 * localStorage, so the report card can read one number from one place however
 * many devices contributed to it.
 *
 * POST takes picks from a browser and merges them in. It is deliberately
 * additive-only — see mergeRecords — so a client cannot erase a result or
 * un-grade a settled pick by posting a stale copy of it.
 *
 * When no store is configured this answers honestly with `stored: false`
 * rather than pretending to persist, and the client keeps its local log.
 */

const MAX_INCOMING = 500;

export async function GET() {
  if (!storeConfigured()) {
    return NextResponse.json({
      stored: false,
      records: [],
      score: null,
      clv: null,
      reason: "no-store-configured",
    });
  }
  try {
    const log = await readLog();
    return NextResponse.json({
      stored: true,
      records: log.records,
      score: scorePredictions(log.records),
      clv: scoreClv(log.records),
      updatedAt: log.updatedAt,
      revision: log.revision,
    });
  } catch (err) {
    return NextResponse.json(
      {
        stored: true,
        records: [],
        score: null,
        clv: null,
        error: err instanceof Error ? err.message : "read-failed",
      },
      { status: 503 },
    );
  }
}

export async function POST(req: Request) {
  if (!storeConfigured()) {
    return NextResponse.json({ stored: false, added: 0, updated: 0 });
  }
  let incoming: PredictionRecord[] = [];
  try {
    const body = await req.json();
    incoming = Array.isArray(body?.records)
      ? body.records.slice(0, MAX_INCOMING)
      : [];
  } catch {
    return NextResponse.json({ error: "bad-json" }, { status: 400 });
  }
  // A record without the fields needed to grade it later is not a prediction,
  // it is a row that will sit pending forever.
  const usable = incoming.filter(
    (r) =>
      r &&
      typeof r.id === "string" &&
      typeof r.gameId === "string" &&
      typeof r.recordedAt === "string" &&
      (r.kind === "margin" || r.kind === "total"),
  );
  if (usable.length === 0) {
    return NextResponse.json({ stored: true, added: 0, updated: 0 });
  }
  try {
    const result = await appendToLog(usable);
    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "write-failed" },
      { status: 503 },
    );
  }
}
