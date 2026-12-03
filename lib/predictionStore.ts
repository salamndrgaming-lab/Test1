import { mergeRecords, type PredictionRecord } from "@/lib/predictions";

export { mergeRecords };

/**
 * Durable storage for the prediction log.
 *
 * Why this exists. The report card was localStorage only, which meant the
 * model's accuracy accumulated solely while someone had the page open, on one
 * device, until they cleared site data. The site ran for weeks and the record
 * stayed empty — not because the model had nothing to say but because nobody
 * was there to write it down. A model you never grade is a guess with extra
 * steps, and a log that only exists in one browser tab is barely a log.
 *
 * The shape is deliberately boring: ONE JSON document holding every record,
 * read whole and written whole. At the volume this produces — tens of picks a
 * day, a few hundred KB a season — a document is simpler than a schema and
 * has no migration story to get wrong. If it ever outgrows that, the seam is
 * `Driver` and nothing above it needs to change.
 *
 * Concurrency is handled by making lost writes HARMLESS rather than
 * impossible. Two writers can interleave and one can lose its update; the
 * merge below is idempotent and field-wise, so a lost append is re-appended on
 * the next visit (ids dedupe) and a lost grade is re-graded on the next cron
 * pass. Nothing is destroyed, because no write ever deletes a record or
 * un-grades one. That is a weaker guarantee than a transaction and an honest
 * one for a single-user research tool; a busy multi-writer version would want
 * a real database, and the seam is here when it does.
 */

export interface PredictionLog {
  records: PredictionRecord[];
  updatedAt: string;
  /** How many times the log has been written, for a cheap sanity read. */
  revision: number;
}

export const EMPTY_LOG: PredictionLog = {
  records: [],
  updatedAt: new Date(0).toISOString(),
  revision: 0,
};

/** The one path the log lives at. */
export const LOG_KEY = "predictions/log.json";

export interface Driver {
  name: string;
  read(): Promise<PredictionLog | null>;
  write(log: PredictionLog): Promise<void>;
}

/**
 * Vercel Blob driver.
 *
 * Null when BLOB_READ_WRITE_TOKEN is absent, so the app runs exactly as
 * before until the store is connected — no error pages, no half-configured
 * state, just the local-only behaviour it already had.
 */
function blobDriver(): Driver | null {
  const token = process.env.BLOB_READ_WRITE_TOKEN;
  if (!token) return null;
  return {
    name: "vercel-blob",
    async read() {
      const { list } = await import("@vercel/blob");
      const found = await list({ prefix: LOG_KEY, limit: 1, token });
      const hit = found.blobs.find((b) => b.pathname === LOG_KEY);
      if (!hit) return null;
      // Cache-busted: a stale read would silently drop whatever the last
      // writer learned, which is the one failure the merge cannot repair.
      const res = await fetch(`${hit.url}?t=${Date.now()}`, {
        cache: "no-store",
      });
      if (!res.ok) return null;
      return (await res.json()) as PredictionLog;
    },
    async write(log) {
      const { put } = await import("@vercel/blob");
      await put(LOG_KEY, JSON.stringify(log), {
        access: "public",
        token,
        addRandomSuffix: false,
        allowOverwrite: true,
        contentType: "application/json",
cacheControlMaxAge: 0,
      });
    },
  };
}

/**
 * Filesystem driver, for local development and for the tests.
 *
 * Not a production path — a serverless filesystem is per-instance and
 * ephemeral — which is why it only activates when explicitly pointed at a
 * directory. Its value is that every piece of logic above the driver can be
 * exercised for real without credentials.
 */
function fileDriver(): Driver | null {
  const dir = process.env.PREDICTION_LOG_DIR;
  if (!dir) return null;
  return {
    name: "file",
    async read() {
      const fs = await import("node:fs/promises");
      const path = await import("node:path");
      try {
        const raw = await fs.readFile(path.join(dir, "log.json"), "utf8");
        return JSON.parse(raw) as PredictionLog;
      } catch {
        return null;
      }
    },
    async write(log) {
      const fs = await import("node:fs/promises");
      const path = await import("node:path");
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(
        path.join(dir, "log.json"),
        JSON.stringify(log, null, 1),
        "utf8",
      );
    },
  };
}

export function getDriver(): Driver | null {
  return blobDriver() ?? fileDriver();
}

export function storeConfigured(): boolean {
  return getDriver() !== null;
}

export async function readLog(): Promise<PredictionLog> {
  const driver = getDriver();
  if (!driver) return EMPTY_LOG;
  return (await driver.read()) ?? EMPTY_LOG;
}

/**
 * Read, merge, write. Returns what changed so a caller can report honestly
 * rather than claiming a save that added nothing.
 */
export async function appendToLog(
  incoming: PredictionRecord[],
): Promise<{ added: number; updated: number; total: number; stored: boolean }> {
  const driver = getDriver();
  if (!driver) return { added: 0, updated: 0, total: 0, stored: false };
  const current = (await driver.read()) ?? EMPTY_LOG;
  const { records, added, updated } = mergeRecords(current.records, incoming);
  if (added === 0 && updated === 0) {
    return { added: 0, updated: 0, total: records.length, stored: true };
  }
  await driver.write({
    records,
    updatedAt: new Date().toISOString(),
    revision: (current.revision ?? 0) + 1,
  });
  return { added, updated, total: records.length, stored: true };
}
