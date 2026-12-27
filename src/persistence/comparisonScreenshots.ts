import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type { ScreenshotOutcome } from "../modules/build/comparisonScreenshot.ts";
import type { JobEvidence } from "../modules/build/jobResult.ts";

const MAX_COMPARISON_PNG_MIB = 2;
export const MAX_COMPARISON_PNG_BYTES = MAX_COMPARISON_PNG_MIB * 1024 * 1024;

export const screenshotStatus = z.enum([
  "requested",
  "saved",
  "exists",
  "unsafe",
  "missing",
  "changed",
  "tooLarge",
  "invalid",
  "expired",
  "removed",
]);

export const MAX_RECENT_COMPARISON_PAIRS = 10;
const MAX_PAIRS_WITH_IMAGES = 20;

export function ensureComparisonScreenshots(database: DatabaseSync) {
  database.exec(`CREATE TABLE IF NOT EXISTS job_comparison_screenshots(
    child TEXT PRIMARY KEY REFERENCES job_comparisons(child), path TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'requested', width INTEGER, height INTEGER, png BLOB,
    CHECK ((status='saved')=(png IS NOT NULL)));
    CREATE INDEX IF NOT EXISTS saved_comparison_screenshots ON job_comparison_screenshots(child) WHERE status='saved';`);
  // An older Grove can add comparison rows without applying image retention.
  const sourcesWithImages = database
    .prepare(`SELECT DISTINCT comparison.source
    FROM job_comparison_screenshots AS capture JOIN job_comparisons AS comparison ON capture.child=comparison.child
    WHERE capture.status='saved'`)
    .all();
  for (const { source } of sourcesWithImages)
    if (typeof source === "string") expireSourceScreenshots(database, source);
}

export function expireSourceScreenshots(
  database: DatabaseSync,
  source: string,
) {
  database
    .prepare(`UPDATE job_comparison_screenshots SET status='expired',width=NULL,height=NULL,png=NULL
    WHERE status='saved' AND child IN (
      SELECT child FROM job_comparisons WHERE source=? AND batch NOT IN (
        SELECT batch FROM job_comparisons WHERE source=? AND side=0
        ORDER BY created DESC,batch LIMIT ?
      )
    )`)
    .run(source, source, MAX_RECENT_COMPARISON_PAIRS);
}

export function saveComparisonScreenshot(
  database: DatabaseSync,
  child: string,
  state: "completed" | "failed" | "interrupted",
  outcome: ScreenshotOutcome,
  evidence?: JobEvidence,
) {
  const comparison = database
    .prepare(`SELECT source,target,command FROM job_comparisons
    WHERE child=? AND batch=? AND state='running'`)
    .get(child, outcome.batch);
  if (!comparison || typeof comparison.source !== "string") return;
  const capture = outcome.capture;
  if (capture.status !== "saved") {
    database
      .prepare(`UPDATE job_comparison_screenshots SET status=?
      WHERE child=? AND path=? AND status='requested'`)
      .run(capture.status, child, outcome.path);
    return;
  }
  if (
    state !== "completed" ||
    !evidence ||
    evidence.revision !== comparison.target ||
    evidence.command !== comparison.command
  )
    return;

  const expired = database
    .prepare(`SELECT 1 FROM job_comparison_screenshots AS capture
    JOIN job_comparisons AS comparison ON comparison.child=capture.child
    WHERE comparison.batch=? AND capture.status='expired'`)
    .get(outcome.batch);
  const updated = database
    .prepare(`UPDATE job_comparison_screenshots SET status=?,width=?,height=?,png=?
    WHERE child=? AND path=? AND status='requested'`)
    .run(
      expired ? "expired" : "saved",
      expired ? null : capture.width,
      expired ? null : capture.height,
      expired ? null : capture.png,
      child,
      outcome.path,
    );
  if (expired || !updated.changes) return;
  // A clock adjustment can place a newly finished pair outside its source's visible history.
  expireSourceScreenshots(database, comparison.source);
  database.exec(`UPDATE job_comparison_screenshots SET status='expired',width=NULL,height=NULL,png=NULL
    WHERE status='saved' AND child IN (
      SELECT child FROM job_comparisons WHERE batch IN (
        SELECT comparison.batch FROM job_comparisons AS comparison
        JOIN job_comparison_screenshots AS capture ON capture.child=comparison.child
        WHERE capture.status='saved' GROUP BY comparison.batch
        ORDER BY MAX(comparison.created) DESC,comparison.batch LIMIT -1 OFFSET ${MAX_PAIRS_WITH_IMAGES}
      )
    )`);
}

const imageRow = z.object({
  side: z.union([z.literal(0), z.literal(1)]),
  status: screenshotStatus,
  width: z.int().positive().nullable(),
  height: z.int().positive().nullable(),
  png: z.instanceof(Uint8Array).nullable(),
});

export function readComparisonScreenshots(
  database: DatabaseSync,
  source: string,
  batch: string,
) {
  return database
    .prepare(`SELECT comparison.side,capture.status,capture.width,capture.height,
    CASE WHEN comparison.state='completed' AND capture.status='saved' AND length(capture.png)<=? THEN capture.png END AS png
    FROM job_comparison_screenshots AS capture JOIN job_comparisons AS comparison ON capture.child=comparison.child
    WHERE comparison.source=? AND comparison.batch=? ORDER BY comparison.side`)
    .all(MAX_COMPARISON_PNG_BYTES, source, batch)
    .map((row) => {
      const { side, status, width, height, png } = imageRow.parse(row);
      if (status !== "saved") return { side, status };
      if (!png || !width || !height)
        return { side, status: "invalid" as const };
      return {
        side,
        status,
        width,
        height,
        url: `data:image/png;base64,${Buffer.from(png).toString("base64")}`,
      };
    });
}

export function removeComparisonScreenshots(
  database: DatabaseSync,
  source: string,
  batch: string,
) {
  database
    .prepare(`UPDATE job_comparison_screenshots SET status='removed',width=NULL,height=NULL,png=NULL
    WHERE status='saved' AND child IN (
      SELECT child FROM job_comparisons WHERE source=? AND batch=?
    ) AND NOT EXISTS (
      SELECT 1 FROM job_comparisons WHERE source=? AND batch=? AND state='running'
    )`)
    .run(source, batch, source, batch);
}
