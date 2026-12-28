// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { parseJaCoCo } from "./jacoco.ts";

function report(body: string) {
  return `<report name="Coverage">${body}</report>`;
}

function source(lines: string, pkg = "shop") {
  return `<package name="${pkg}"><sourcefile name="Totals.java">${lines}</sourcefile></package>`;
}

it("命令だけが部分実行された行も含め、行と分岐を別々に数える", () => {
  expect(
    parseJaCoCo(
      report(
        source(`
          <line nr="9" ci="3" cb="2"/>
          <line nr="8" mi="1" ci="2"/>
          <line nr="7" ci="3" mb="1" cb="1"/>
          <line nr="3" mi="2"/>
          <line nr="2" mi="2" mb="2"/>
          <line nr="1"/>
        `),
      ),
    ),
  ).toMatchObject({
    files: [
      {
        path: "shop/Totals.java",
        lineCount: 5,
        missedCount: 2,
        missedRanges: ["2–3"],
        partialCount: 2,
        partialRanges: ["7–8"],
        branches: [
          { line: 2, covered: 0, total: 2 },
          { line: 7, covered: 1, total: 2 },
          { line: 9, covered: 2, total: 2 },
        ],
      },
    ],
  });
});

it("同名のグループやファイルを混ぜず、修飾名で区別する", () => {
  expect(
    parseJaCoCo(
      report(`
        <group name="Store &amp; Support">
          <group name="core">${source('<line nr="5" mi="2"/>')}</group>
          <group name="core">${source('<line nr="8" ci="2"/>')}</group>
        </group>
        <group name="Tools">${source('<line nr="10" mi="1"/>', "")}</group>
      `),
    ),
  ).toMatchObject({
    files: [
      {
        path: "shop/Totals.java",
        groupPath: [
          { name: "Store & Support", position: 1 },
          { name: "core", position: 1 },
        ],
        missedRanges: ["5"],
      },
      {
        path: "shop/Totals.java",
        groupPath: [
          { name: "Store & Support", position: 1 },
          { name: "core", position: 2 },
        ],
        missedRanges: [],
      },
      {
        path: "Totals.java",
        groupPath: [{ name: "Tools", position: 2 }],
        missedRanges: ["10"],
      },
    ],
  });
});

it("ソースファイルの LINE 集計を命令の記録と照合する", () => {
  const observed = '<line nr="1" mi="1"/><line nr="2" ci="1" mb="1" cb="1"/>';
  expect(
    parseJaCoCo(
      report(
        source(observed + '<counter type="LINE" missed="1" covered="1"/>'),
      ),
    ),
  ).toMatchObject({ files: [{ missedRanges: ["1"], partialRanges: ["2"] }] });
  expect(
    parseJaCoCo(
      report(
        source(
          '<line nr="2" ci="1"/><counter type="LINE" missed="1" covered="1"/>',
        ),
      ),
    ),
  ).toEqual({ error: "invalid" });
  expect(
    parseJaCoCo(
      report(
        source(observed + '<counter type="LINE" missed="0" covered="2"/>'),
      ),
    ),
  ).toEqual({ error: "invalid" });
});

it.each(["1.0", "1.1"])(
  "公式 DOCTYPE %s は DOM に渡さず、コメントの字面は許容する",
  (version) => {
    const parse = vi.spyOn(DOMParser.prototype, "parseFromString");
    try {
      expect(
        parseJaCoCo(
          `\uFEFF<?xml version="1.0"?><!-- <!DOCTYPE fake> -->
           <!DOCTYPE report PUBLIC '-//JACOCO//DTD Report ${version}//EN' "report.dtd">
           ${report(source('<line nr="3" ci="1"/>'))}`,
        ),
      ).toMatchObject({ files: [{ lineCount: 1 }] });
      expect(parse).toHaveBeenCalledOnce();
      expect(parse.mock.calls[0]?.[0]).not.toContain("report.dtd");
    } finally {
      parse.mockRestore();
    }
  },
);

it.each([
  '<!DOCTYPE report SYSTEM "https://example.invalid/coverage.dtd">',
  '<!DOCTYPE report PUBLIC "-//JACOCO//DTD Report 1.1//EN" "https://example.invalid/report.dtd">',
  '<!DOCTYPE report PUBLIC "-//JACOCO//DTD Report 1.1//EN" "report.dtd" [<!ENTITY hidden "value">]>',
  '<!ENTITY hidden SYSTEM "https://example.invalid/value">',
  '<?xml-stylesheet href="https://example.invalid/styles.xsl"?>',
])("外部参照や独自の宣言 %s を解析する前に拒否する", (declaration) => {
  const parse = vi.spyOn(DOMParser.prototype, "parseFromString");
  try {
    expect(parseJaCoCo(declaration + report(""))).toEqual({
      error: "untrustedDeclaration",
    });
    expect(parse).not.toHaveBeenCalled();
  } finally {
    parse.mockRestore();
  }
});

it("サイズや要素数が上限を超えた XML を解析する前に拒否する", () => {
  const parse = vi.spyOn(DOMParser.prototype, "parseFromString");
  try {
    expect(parseJaCoCo(report(" ".repeat(8 * 1024 * 1024)))).toEqual({
      error: "tooLarge",
    });
    expect(parseJaCoCo(report("<counter/>".repeat(125_000)))).toEqual({
      error: "tooLarge",
    });
    expect(parseJaCoCo(report("<!---->".repeat(125_000)))).toEqual({
      error: "tooLarge",
    });
    expect(parseJaCoCo(report("<![CDATA[]]>".repeat(125_000)))).toEqual({
      error: "tooLarge",
    });
    expect(parse).not.toHaveBeenCalled();
  } finally {
    parse.mockRestore();
  }
});

it("深いグループや長過ぎるラベルを持つレポートを拒否する", () => {
  expect(
    parseJaCoCo(
      report('<group name="nested">'.repeat(33) + "</group>".repeat(33)),
    ),
  ).toEqual({ error: "tooLarge" });
  expect(parseJaCoCo(report(`<group name="${"a".repeat(4097)}"/>`))).toEqual({
    error: "tooLarge",
  });
  expect(parseJaCoCo(report(source("", "a".repeat(4086))))).toEqual({
    error: "tooLarge",
  });
});

it.each([
  "<report/>",
  '<report xmlns="urn:unrelated" name="Coverage"/>',
  "<testsuite/>",
  '<report name="Incomplete"><package name="shop">',
  '<report name="Incomplete"><!-- incomplete comment',
  report("&undeclared;"),
  report("<testsuite/>"),
  report("<package/>"),
  report("<group/>"),
  report('<package xmlns="urn:unrelated" name="shop"/>'),
  report(
    '<package name="shop"><sourcefile xmlns="urn:unrelated" name="Totals.java"/></package>',
  ),
  report('<package name="shop"><sourcefile/></package>'),
  report('<package name="shop"><sourcefile name="../Totals.java"/></package>'),
  report('<package name="shop"><unknown/></package>'),
  report(source("", "shop/../other")),
  report(source('<line xmlns="urn:unrelated" nr="5" mi="1"/>')),
  report(source('<line nr="5" mi="1"><unknown/></line>')),
  report(source("<unknown/>")),
  report(source('<counter type="LINE" missed="0"/>')),
  report(source('<counter type="LINE" covered="0"/>')),
  report(source('<counter type="LINE" missed="0" covered="0"/>'.repeat(2))),
  report(source('<line mi="1"/>')),
  report(source('<line nr="5" mi="-1"/>')),
  report(source('<line nr="5" ci="9007199254740992"/>')),
  report(source('<line nr="5" mb="-1"/>')),
  report(source('<line nr="5" cb="-1"/>')),
  report(source('<line nr="5" cb="9007199254740991" mb="1"/>')),
  report(source('<line nr="5" mi="1"/><line nr="5" ci="1"/>')),
  report(source('<line nr="5" mi="1"/>') + source('<line nr="6" ci="1"/>')),
])("不正なファイル識別子や行の記録 %s は読み込まない", (input) => {
  expect(parseJaCoCo(input)).toEqual({ error: "invalid" });
});

it("クラスや命令の集計をソースの行数に加えず、分岐だけを計測した行を残す", () => {
  const text = report(`
    <sessioninfo id="test" start="0" dump="1"/>
    <package name="shop">
      <class name="shop/Totals" sourcefilename="Totals.java"/>
      <sourcefile name="Totals.java">
        <line nr="7" cb="1"/>
        <line nr="8" mb="1"/>
        <counter type="INSTRUCTION" covered="0" missed="0"/>
        <counter type="LINE" covered="0" missed="0"/>
      </sourcefile>
      <counter type="BRANCH" covered="1" missed="1"/>
    </package>
  `);
  expect(parseJaCoCo(text)).toEqual({
    files: [
      {
        path: "shop/Totals.java",
        groupPath: [],
        lineCount: 2,
        missedCount: 1,
        missedRanges: ["8"],
        partialCount: 0,
        partialRanges: [],
        branches: [
          { line: 7, covered: 1, total: 1 },
          { line: 8, covered: 0, total: 1 },
        ],
      },
    ],
  });
});
