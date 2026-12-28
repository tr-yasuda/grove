import { fc, test } from "@fast-check/vitest";
import { expect } from "vitest";
import { propertySettings } from "../../../test/properties/settings.ts";
import { FileSlots } from "./fileSlots.ts";
import type { Result } from "./search.ts";
import { createSearchIndex } from "./searchIndex.ts";

const phrase = fc
  .array(fc.constantFrom(...Array.from("AaB_/. 　名💡😁🌀🜀İe\u0301")), {
    maxLength: 10,
  })
  .map((symbols) => symbols.join(""));

// Independent membership oracle: walk Unicode code points once, without an
// index, score, or substring search. Stay below the top-60 cutoff here.
function containsSubsequence(label: string, query: string) {
  const wanted = Array.from(query.toLowerCase().replace(/\s/g, ""));
  let next = 0;
  for (const symbol of label.toLowerCase()) if (symbol === wanted[next]) next++;
  return next === wanted.length;
}

test.prop(
  [
    fc.array(phrase, { maxLength: 24 }),
    fc.oneof(phrase, fc.constantFrom("💡", "😁", "🌀", "🜀")),
  ],
  propertySettings(300),
)(
  "文字の間隔や繰り返しにかかわらずUnicodeの部分列に一致する候補だけを返す",
  (paths, query) => {
    const response = createSearchIndex()({
      id: 1,
      slot: 0,
      files: paths,
      query,
    });
    expect(response.results.map((result) => result.label).sort()).toEqual(
      paths.filter((path) => containsSubsequence(path, query)).sort(),
    );
  },
);

test.prop(
  [
    fc.constantFrom("ab", "名簿", "🌱緑", "e\u0301", "ŋŋ"),
    fc.integer({ min: 1, max: 3 }),
    fc.integer({ min: 1, max: 10 }),
    fc.boolean(),
  ],
  propertySettings(100),
)(
  "一致文字が隣接する候補、語頭にある候補、間隔や表記が短い候補をそれぞれ優先する",
  (query, gapLength, suffixLength, reverse) => {
    const [first, last] = Array.from(query);
    const gap = "x".repeat(gapLength);
    const suffix = "x".repeat(suffixLength);
    const preferences = [
      ["隣接", `x${gap}${query}${suffix}`, `x${first}${gap}${last}${suffix}`],
      ["語頭", `x/${query}${suffix}`, `xx${query}${suffix}`],
      [
        "一致までの間隔",
        `x${query}${gap}${suffix}`,
        `x${gap}${query}${suffix}`,
      ],
      [
        "一致した文字の間隔",
        `xx${first}${gap}${last}x${suffix}`,
        `x${first}xx${gap}${last}${suffix}`,
      ],
      ["表記の長さ", `${query}${suffix}`, `${query}${suffix}${gap}`],
      ["長いパスでの連続一致", `${query}${suffix}xxxxx`, `${first}x${last}`],
    ];

    for (const [criterion, preferred, other] of preferences) {
      const response = createSearchIndex()({
        id: 1,
        slot: 0,
        files: reverse ? [other, preferred] : [preferred, other],
        query,
      });
      expect(
        response.results.map((result) => result.label),
        criterion,
      ).toEqual([preferred, other]);
    }
  },
);

test.prop(
  [fc.integer({ min: 61, max: 90 }), fc.boolean()],
  propertySettings(60),
)("同じ評価の候補は入力順に並べ、先頭の60件を返す", (count, reverse) => {
  const paths = Array.from(
    { length: count },
    (_, index) => `src/file-${String(index).padStart(2, "0")}.ts`,
  );
  if (reverse) paths.reverse();
  const response = createSearchIndex()({
    id: 1,
    slot: 0,
    files: paths,
    query: "src",
  });
  expect(response.results.map((result) => result.label)).toEqual(
    paths.slice(0, 60),
  );
});

const searchStep = fc.record({
  snapshot: fc.integer({ min: 0, max: 2 }),
  replace: fc.boolean(),
  appendHistory: fc.boolean(),
});

test.prop(
  [fc.array(searchStep, { maxLength: 15 }), fc.integer({ min: 1, max: 75 })],
  propertySettings(60),
)(
  "作業ツリーの切替と索引の入替後もその作業先の候補と追加済みの履歴を返す",
  (additionalSteps, fileCount) => {
    const search = createSearchIndex();
    const slots = new FileSlots();
    const serial = (number: number) => String(number).padStart(2, "0");
    const listing = (generation: number) =>
      Array.from(
        { length: fileCount },
        (_, index) => `文/${serial(generation)}/${serial(index)}.ts`,
      );
    const snapshots = [listing(0), listing(1), listing(2)];
    const initialSnapshots = [0, 1, 0, 2, 0];
    const steps = [
      ...initialSnapshots.map((snapshot, index) => ({
        snapshot,
        replace: index === initialSnapshots.length - 1,
        appendHistory: index % 2 === 0,
      })),
      ...additionalSteps,
    ];
    const history: Result[] = [];
    let id = 0;
    for (const [position, step] of steps.entries()) {
      if (step.replace) snapshots[step.snapshot] = listing(3 + position);
      const files = snapshots[step.snapshot];
      const session = {
        type: "Session",
        id: String(step.snapshot),
        label: `会 ${position}`,
      };
      const command = { type: "Command", label: "Search", alias: "令" };
      const sameAlias = { type: "Command", label: "扱", alias: "扱" };
      const historyEntries = step.appendHistory
        ? [{ type: "History", label: `履 ${serial(position)}`, seq: position }]
        : undefined;
      if (historyEntries) history.unshift(...historyEntries);
      const fileResults = files.map((label) => ({ type: "File", label }));

      // These query symbols belong to one group each. All files tie with
      // one another, as do all history entries, regardless of score weights.
      const view = slots.select(files);
      const workspaceEntries = [session, command, sameAlias];
      const allResults = [...workspaceEntries, ...fileResults, ...history];
      const queries = {
        "": allResults,
        " \t　": allResults,
        文: fileResults,
        会: [session],
        履: history,
        令: [command],
        令Search: [command],
        扱: [sameAlias],
        扱扱: [],
        外: [],
        undefined: [],
      };
      for (const [query, results] of Object.entries(queries)) {
        const update =
          query === ""
            ? { ...view, workspaceEntries, historyEntries }
            : { slot: view.slot };
        expect(search({ id, query, ...update })).toEqual({
          id,
          query,
          results: results.slice(0, 60),
        });
        id++;
      }
    }
  },
);
