import assert from "node:assert/strict";
import { logger } from "../src/platform/logger.ts";
import { quintLines, typecheckQuint } from "./quintCli.ts";

const spec = "specs/FileStaging.qnt";
typecheckQuint(spec);
assert.deepEqual(
  quintLines(
    spec + "::FileStaging",
    "summary",
    "reached",
    'check("wrongRequest", "index").failures',
    'check("stale", "index").failures',
    'check("stale", "sameIndex").failures',
    'check("ignoreLock", "lock").failures',
    'check("reuse", "index").failures',
    'check("reuseAfterUndo", "index").failures',
    'check("uncheckedPublish", "head").failures',
    'check("noJournal", "index").failures',
    'check("noRetention", "index").failures',
    'check("lostPartial", "index").failures',
    'check("otherIndex", "other").failures',
    'check("trustContents", "sameDestination").failures',
    'check("noUndoConfirmation", "index").failures',
    'check("uncheckedUndo", "mode").failures',
    'check("uncheckedUndoIndex", "sameIndex").failures',
  ),
  [
    "[740, 2034, 11, 0, 0]",
    "true",
    'Set("Confirmation")',
    'Set("Confirmation")',
    'Set("Confirmation")',
    'Set("Confirmation")',
    'Set("Confirmation")',
    'Set("Confirmation")',
    'Set("Publish")',
    'Set("Recovery")',
    'Set("Recovery")',
    'Set("PartialUndo")',
    'Set("OtherPath")',
    'Set("UnknownWrite")',
    'Set("Undo")',
    'Set("Undo")',
    'Set("Undo")',
  ],
);
logger.info(
  "ファイルのステージと復元のモデルを全探索し、15種類の故障で反例を検出",
);
