import type { Database, SqlValue, Statement } from "sql.js";

// Bound the Worker reply even for schemas with long index names.
const MAX_PLAN_STEPS = 64;
const MAX_PLAN_CHARACTERS = 16_384;

export type PlanStep = { id: number; parent: number; detail: string };

export function explainSelection(
  database: Database,
  sql: string,
  parameters: SqlValue[],
): PlanStep[] | null {
  try {
    const statement = database.prepare(`EXPLAIN QUERY PLAN ${sql}`, parameters);
    try {
      return readPlan(statement);
    } finally {
      statement.free();
    }
  } catch {
    return null;
  }
}

function readPlan(statement: Statement) {
  const steps: PlanStep[] = [];
  const seen = new Set([0]);
  let characters = 0;
  while (statement.step()) {
    const [id, parent, , detail] = statement.get();
    if (
      typeof id !== "number" ||
      seen.has(id) ||
      typeof parent !== "number" ||
      !seen.has(parent) ||
      typeof detail !== "string" ||
      steps.length === MAX_PLAN_STEPS
    )
      return null;
    characters += detail.length;
    if (characters > MAX_PLAN_CHARACTERS) return null;
    steps.push({ id, parent, detail });
    seen.add(id);
  }
  return steps.length ? steps : null;
}
