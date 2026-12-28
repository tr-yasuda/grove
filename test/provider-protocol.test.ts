import { expect, test } from "vitest";
import { checkClaudeExample, claudeSeeds } from "./fuzz/claudeSeeds.ts";
import { exerciseClaude } from "./fuzz/claudeTarget.ts";
import { checkExample, seeds } from "./fuzz/seeds.ts";
import { exercise } from "./fuzz/target.ts";

test.each(seeds)(
  "Codex の標準出力を受け取り、期待した表示・返信に変換するか拒否する $name",
  (example) =>
    expect(() => checkExample(example, exercise(example.bytes))).not.toThrow(),
);

test.each(claudeSeeds)(
  "Claude Code の標準出力を受け取り、期待した表示・返信に変換するか拒否する $name",
  (example) =>
    expect(() =>
      checkClaudeExample(example, exerciseClaude(example.bytes)),
    ).not.toThrow(),
);
