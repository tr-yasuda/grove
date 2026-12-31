import { expect, it } from "vitest";
import { convertMarkdownList } from "./markdownListConversion.ts";

it("選択した文書直下の箇条書き全体を番号付きリストに変える", () => {
  const source = "導入\n\n- 表示する\n- 確認する\n\n結び";
  expect(convertMarkdownList(source, 3, 4, "ordered")).toBe(
    "1. 表示する\n2. 確認する",
  );
});

it.each([
  ["- 一番目\n- 二番目", 2, 2],
  ["- 親\n  - 子", 1, 1],
  ["- 親\n  - 子", 2, 2],
  ["段落\n\n- 項目", 1, 3],
  ["- 項目\n\n+ 別のリスト", 1, 3],
] as const)(
  "リストの一部や別のブロックとの混在を拒否する（%#）",
  (source, start, end) => {
    expect(() => convertMarkdownList(source, start, end, "ordered")).toThrow(
      "structure",
    );
  },
);

it("選択の前後および項目間の空行を残す", () => {
  const source = "導入\n \n- 項目\n\n- 次\n\n結び";
  expect(convertMarkdownList(source, 2, 6, "ordered")).toBe(
    " \n1. 項目\n\n2. 次\n",
  );
});

it("文書直下のリストを含まない選択は本文の変換に委ねる", () => {
  const source = "- 選択外\n\n本文\n\n> - 引用内";
  expect(convertMarkdownList(source, 3, 5, "ordered")).toBeUndefined();
});

it("桁が増えても同じ親の子項目と続きの行を残す", () => {
  const firstNine = Array.from(
    { length: 9 },
    (_, index) => `- 手順${index + 1}`,
  );
  const source = [...firstNine, "- 親", "  - 子", "    続き"].join("\n");
  expect(convertMarkdownList(source, 1, 12, "ordered")).toBe(
    [
      ...firstNine.map((_, index) => `${index + 1}. 手順${index + 1}`),
      "10. 親",
      "    - 子",
      "      続き",
    ].join("\n"),
  );
});

it("開始時の字下げと、マーカーの後のタブの幅を保つ", () => {
  const source = "  30.\t親\n        - 子\n  31.\t次";
  expect(convertMarkdownList(source, 1, 3, "bullet")).toBe(
    "  -   親\n      - 子\n  -   次",
  );
});

it("チェックリストにするときは各親にチェック欄を追加し、既存の完了と子を保つ", () => {
  const source = "1. [X] 済\n2. 次\n   - [x] 確認済みの子\n\n3. 最後";
  expect(convertMarkdownList(source, 1, 5, "task")).toBe(
    "- [X] 済\n- [ ] 次\n  - [x] 確認済みの子\n\n- [ ] 最後",
  );
});

it("番号付きにするときも子と各項目のチェック状態を変えない", () => {
  const source = "- [X] 済\n  - [ ] 子\n- [ ] 次";
  expect(convertMarkdownList(source, 1, 3, "ordered")).toBe(
    "1. [X] 済\n   - [ ] 子\n2. [ ] 次",
  );
});

it.each([
  ["0) 最初\n2) 次", "ordered"],
  ["* 一つ\n* 二つ", "bullet"],
  ["+ [x] 済\n+ [ ] 次", "task"],
] as const)("同じ形式を選んだときは元の記号を保つ（%#）", (source, style) => {
  expect(convertMarkdownList(source, 1, 2, style)).toBe(source);
});

it.each([
  ["1. 選択\n\n- 残す", "bullet"],
  ["- 選択\n\n9. 残す", "ordered"],
  ["- # 見出し", "task"],
  ["-     コード", "task"],
  ["-", "task"],
] as const)(
  "周囲のリストや項目の構造を変える場合は拒否する（%#）",
  (source, style) => {
    expect(() => convertMarkdownList(source, 1, 1, style)).toThrow("structure");
  },
);

it("参照リンクと、段落や入れ子を持つ項目をチェックリストにできる", () => {
  const source =
    "- [リンク][ref]\n\n  続き\n\n- **確認**\n  - 子\n\n[ref]: /target";
  expect(convertMarkdownList(source, 1, 6, "task")).toBe(
    "- [ ] [リンク][ref]\n\n  続き\n\n- [ ] **確認**\n  - 子",
  );
});

it.each([
  [1, 1],
  [2, 2],
])("同じ形式でも範囲が不完全なら拒否する（%#）", (first, last) => {
  expect(() =>
    convertMarkdownList("- 親1\n- 親2", first, last, "bullet"),
  ).toThrow("structure");
});
it("空行のない箇条書きにチェック欄を足し、完了済みを維持する", () => {
  expect(convertMarkdownList("- 本文\n- [x] 完了", 1, 2, "task")).toBe(
    "- [ ] 本文\n- [x] 完了",
  );
});

it.each([
  ["- 前 </ol>\n- 後\n\n周囲", "ordered"],
  ["1. 前 </ul>\n2. 後", "bullet"],
  ["<ul>\n\n- 親\n- 次\n\n</ul>", "ordered"],
] as const)(
  "HTML で項目がリストの外に出るおそれがある場合は保護する（%#）",
  (source, style) => {
    const start = source.startsWith("<ul>") ? 3 : 1;
    expect(() => convertMarkdownList(source, start, start + 1, style)).toThrow(
      "html",
    );
  },
);

it.each(["A <!-- TODO -->", "A <br>", "A <em>B</em>"])(
  "行内で閉じた装飾をそのまま引き継ぐ（%s）",
  (body) => {
    const source = "- " + body + "\n- B";
    expect(convertMarkdownList(source, 1, 2, "ordered")).toBe(
      "1. " + body + "\n2. B",
    );
    expect(convertMarkdownList(source, 1, 2, "task")).toBe(
      "- [ ] " + body + "\n- [ ] B",
    );
  },
);
