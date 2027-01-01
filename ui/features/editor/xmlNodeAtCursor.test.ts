import { parseXmlDocument } from "slimdom";
import { expect, test } from "vitest";
import { xmlNodeAtCursor } from "./xmlNodeAtCursor.ts";
import { xmlTagRanges } from "./xmlTagRanges.ts";

test.each([
  ["<r><a/></r>", "<r><b/></r>"],
  ['<r id="a"/>', '<r name="a"/>'],
  ["<r/>", "<r>extra</r>"],
  ["<r></r>", "<r><extra/></r>"],
  ["<r>text</r>", "<r><!--text--></r>"],
  ["<r><!--text--></r>", "<r>text</r>"],
  ["<r><?a b?></r>", "<r><?aa b?></r>"],
  ["<r><?a b?></r>", "<r><?b b?></r>"],
  ["<r/><!--end-->", "<r/>"],
  ["<r/>", "<r/><!--end-->"],
])(
  "解析した文書と原稿でノードの対応が取れないときは別のノードを使わない（%#）",
  (source, parsed) => {
    const cursor = source.indexOf("id=") === -1 ? 1 : source.indexOf("id=");
    const ranges = xmlTagRanges(source, cursor);
    if (typeof ranges === "string")
      throw Error("テストの XML からタグを読めませんでした");
    const document = parseXmlDocument(parsed, { treatCDataAsText: true });
    expect(xmlNodeAtCursor(source, cursor, document, ranges.tags)).toBe(
      "unverified",
    );
  },
);
