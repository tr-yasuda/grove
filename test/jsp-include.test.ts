import { link, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import {
  fileTextVersion,
  readWorktreeLocation,
} from "../src/modules/editor/location.ts";
import { findJspInclude } from "../src/modules/jsp/includeNavigation.ts";
import { matchesJspConfiguration } from "../src/modules/jsp/webConfigurationFile.ts";

let checkout: string;
beforeEach(async () => {
  checkout = await mkdtemp(join(tmpdir(), "grove-test-jsp-"));
});
afterEach(async () => {
  await rm(checkout, { recursive: true, force: true });
});

async function create(path: string, body: string | Buffer) {
  await mkdir(dirname(join(checkout, path)), { recursive: true });
  await writeFile(join(checkout, path), body);
}

const root = "orders/src/main/webapp";
const xmlSourcePath = `${root}/views/page.jspx`;
const targetPath = `${root}/WEB-INF/parts/banner & order.html`;
const xmlNamespace = "http://java.sun.com/JSP/Page";

test("JSPX の名前空間と文字参照を解釈し、webapp ルートから HTML を開く", async () => {
  const reference = "/WEB-INF/parts/banner &amp; order.html";
  const firstLine = '<page xmlns:tpl="http://java.sun.com/JSP/Page">';
  const secondLine = `  <tpl:directive.include file='${reference}'/>`;
  const xml = `\ufeff${firstLine}\r\n${secondLine}\r\n</page>`;
  const target = "<p>注文のお知らせ</p>\n";
  await create(xmlSourcePath, xml);
  await create(targetPath, target);
  await create(
    "other/src/main/webapp/WEB-INF/parts/banner & order.html",
    "<p>別モジュール</p>",
  );
  await expect(
    findJspInclude(
      checkout,
      xmlSourcePath,
      fileTextVersion(xml),
      2,
      secondLine.indexOf(reference) + 2,
      new AbortController().signal,
    ),
  ).resolves.toEqual({
    kind: "found",
    path: targetPath,
    version: fileTextVersion(target),
    configVersion: null,
  });
});

const standardSourcePath = `${root}/views/page.jsp`;
const fragmentPath = `${root}/WEB-INF/parts/banner.jspf`;
const fragment = "注文ヘッダー\n";

function lookup(
  path: string,
  source: string,
  reference: string,
  version = fileTextVersion(source),
) {
  const offset = source.indexOf(reference);
  const precedingLines = source.slice(0, offset).split(/\r\n?|\n/);
  return findJspInclude(
    checkout,
    path,
    version,
    precedingLines.length,
    precedingLines.at(-1)!.length + 1,
    new AbortController().signal,
  );
}

test.each([
  '<%@ include\r\n file = "../WEB-INF/parts/banner.jspf" %>',
  "<!-- <%@ include file='../WEB-INF/parts/banner.jspf' %> -->",
])("標準 JSP で file 属性から断片を解決する（%s）", async (source) => {
  await create(standardSourcePath, source);
  await create(fragmentPath, fragment);
  await expect(
    lookup(standardSourcePath, source, "../WEB-INF/parts/banner.jspf"),
  ).resolves.toEqual({
    kind: "found",
    path: fragmentPath,
    version: fileTextVersion(fragment),
    configVersion: null,
  });
});

test.each([
  '<%-- <%@ include file="PLACEHOLDER" %> --%>',
  '<jsp:include page="PLACEHOLDER"/>',
  '<\\%@ include file="PLACEHOLDER" %>',
  '<%@ include file="PLACEHOLDER" file="/other.jspf" %>',
  "${'<%@ include file=\"PLACEHOLDER\" %>'}",
])("標準 JSP で静的指示以外から移動しない（%s）", async (markup) => {
  const reference = "/WEB-INF/parts/banner.jspf";
  const source = markup.replace("PLACEHOLDER", reference);
  await create(standardSourcePath, source);
  await create(fragmentPath, fragment);
  await expect(lookup(standardSourcePath, source, reference)).resolves.toEqual({
    kind: "noReference",
  });
});

test.each([
  '<page xmlns:jsp="other"><jsp:directive.include file="PLACEHOLDER"/></page>',
  `<page xmlns:jsp="${xmlNamespace}"><nested xmlns:jsp="other"><jsp:directive.include file="PLACEHOLDER"/></nested></page>`,
  `<page xmlns:jsp="${xmlNamespace}"><jsp:include page="PLACEHOLDER"/></page>`,
  `<page xmlns:jsp="${xmlNamespace}"><!-- <jsp:directive.include file="PLACEHOLDER"/> --></page>`,
  `<page xmlns:jsp="${xmlNamespace}"><![CDATA[<jsp:directive.include file="PLACEHOLDER"/>]]></page>`,
])(
  "JSPX で名前空間が違う要素やコメントの記述から移動しない（%s）",
  async (markup) => {
    const reference = "/WEB-INF/parts/banner.jspf";
    const source = markup.replace("PLACEHOLDER", reference);
    await create(xmlSourcePath, source);
    await create(fragmentPath, fragment);
    await expect(lookup(xmlSourcePath, source, reference)).resolves.toEqual({
      kind: "noReference",
    });
  },
);

test.each([
  "../..",
  "../../webapp/WEB-INF/parts/banner.jspf",
  "/nested/src/main/webapp/parts/banner.jspf",
  "//host/parts/banner.jspf",
  "https://host/parts/banner.jspf",
  "/%2e%2e/WEB-INF/parts/banner.jspf",
  "/WEB-INF%2fparts/banner.jspf",
  "/WEB-INF/parts/banner.jspf?x=1",
  "/WEB-INF\\parts\\banner.jspf",
  "/.git/config",
  "${section}",
  "#mark",
])("一意な webapp のテキストパス以外を拒否する（%s）", async (reference) => {
  const source = `<%@ include file="${reference}" %>`;
  await create(standardSourcePath, source);
  await create(fragmentPath, fragment);
  await create(`${root}/nested/src/main/webapp/parts/banner.jspf`, fragment);
  await expect(lookup(standardSourcePath, source, reference)).resolves.toEqual({
    kind: "unsupportedPath",
  });
});

test("標準 JSP の非 ASCII 参照は UTF-8 を確認して解決する", async () => {
  const reference = "/WEB-INF/注文.jspf";
  const directive = `<%@ include file="${reference}" %>`;
  await create(`${root}${reference}`, fragment);
  await create(standardSourcePath, directive);
  await expect(
    lookup(standardSourcePath, directive, reference),
  ).resolves.toEqual({ kind: "unsupportedEncoding" });
  const source = `<%@ page pageEncoding="UTF-8" %>\n${directive}`;
  await create(standardSourcePath, source);
  await expect(lookup(standardSourcePath, source, reference)).resolves.toEqual({
    kind: "found",
    path: `${root}${reference}`,
    version: fileTextVersion(fragment),
    configVersion: null,
  });
});

test("JSPX の DTD と UTF-8 以外の XML 宣言を拒否する", async () => {
  const reference = "/WEB-INF/parts/banner.jspf";
  const document = `<p xmlns:j="${xmlNamespace}"><j:directive.include file="${reference}"/></p>`;
  await create(fragmentPath, fragment);
  for (const [declaration, kind] of [
    [
      '<!DOCTYPE p SYSTEM "https://example.invalid/p.dtd">',
      "unsupportedMarkup",
    ],
    ['<?xml version="1.0" encoding="shift_jis"?>', "unsupportedEncoding"],
  ]) {
    const source = `${declaration}\n${document}`;
    await create(xmlSourcePath, source);
    await expect(lookup(xmlSourcePath, source, reference)).resolves.toEqual({
      kind,
    });
  }
});

test("JSP のルート要素が JSP 名前空間なら XML として解釈する", async () => {
  const reference = "/WEB-INF/parts/banner.jspf";
  const source = `<?xml version="1.0"?>
<!-- JSP document -->
<tpl:root xmlns:tpl="${xmlNamespace}" version="4.0">
  <tpl:directive.include file="${reference}"/>
</tpl:root>`;
  await create(fragmentPath, fragment);
  await create(standardSourcePath, source);
  await expect(lookup(standardSourcePath, source, reference)).resolves.toEqual({
    kind: "found",
    path: fragmentPath,
    version: fileTextVersion(fragment),
    configVersion: null,
  });
});

test("シンボリックリンクとハードリンクの移動先を拒否する", async () => {
  const reference = "/WEB-INF/parts/banner.jspf";
  const source = `<%@ include file="${reference}" %>`;
  await create(standardSourcePath, source);
  await mkdir(dirname(join(checkout, fragmentPath)), { recursive: true });
  const elsewhere = "other/src/main/webapp/banner.jspf";
  await create(elsewhere, fragment);
  for (const createLink of [symlink, link]) {
    await createLink(join(checkout, elsewhere), join(checkout, fragmentPath));
    await expect(
      lookup(standardSourcePath, source, reference),
    ).resolves.toEqual({ kind: "unreadable" });
    await rm(join(checkout, fragmentPath));
  }
});

test("参照元の版、移動先の存在、UTF-8 の読み込みを照合する", async () => {
  const reference = "/WEB-INF/parts/banner.jspf";
  const source = `<%@ include file="${reference}" %>`;
  await create(standardSourcePath, source);
  await expect(
    lookup(standardSourcePath, source, reference, fileTextVersion("古い本文")),
  ).resolves.toEqual({ kind: "stale" });
  await expect(lookup(standardSourcePath, source, reference)).resolves.toEqual({
    kind: "missing",
  });
  await create(fragmentPath, Buffer.from([0xff, 0xfe, 0x3c, 0x00]));
  await expect(lookup(standardSourcePath, source, reference)).resolves.toEqual({
    kind: "unreadable",
  });
});

test("検索後に参照元や移動先が変わると共通の位置照合が失敗する", async () => {
  const reference = "/WEB-INF/parts/banner.jspf";
  const source = `<%@ include file="${reference}" %>`;
  await create(standardSourcePath, source);
  await create(fragmentPath, fragment);
  const result = await lookup(standardSourcePath, source, reference);
  expect(result.kind).toBe("found");
  if (result.kind !== "found") throw Error("移動先が見つかりません。");
  const location = {
    session: "orders",
    path: result.path,
    line: 1,
    column: 1,
    version: result.version,
    sourceFile: { path: standardSourcePath, version: fileTextVersion(source) },
  };
  await expect(readWorktreeLocation(checkout, location)).resolves.toEqual({
    content: fragment,
  });
  await create(fragmentPath, "新しいヘッダー");
  await expect(
    readWorktreeLocation(checkout, location),
  ).resolves.toBeUndefined();
  await create(fragmentPath, fragment);
  await create(standardSourcePath, source.replace("banner.jspf", "other.jspf"));
  await expect(
    readWorktreeLocation(checkout, location),
  ).resolves.toBeUndefined();
});

test("標準 JSP の引用符の文字参照を別名のファイルに誤解しない", async () => {
  const reference = "/WEB-INF/order&apos;s &quot;summary&quot;.jspf";
  const source = `<%@ include file="${reference}" %>`;
  const destination = `${root}/WEB-INF/order's "summary".jspf`;
  await create(standardSourcePath, source);
  await create(destination, fragment);
  await expect(lookup(standardSourcePath, source, reference)).resolves.toEqual({
    kind: "found",
    path: destination,
    version: fileTextVersion(fragment),
    configVersion: null,
  });
});

test("EL を無視するページでは式に見えるテキストの後も静的 include を解決する", async () => {
  const reference = "/WEB-INF/parts/banner.jspf";
  const source =
    '<%@ page isELIgnored="true" %>\n<pre>Literal ${</pre>\n' +
    `<%@ include file="${reference}" %>`;
  await create(standardSourcePath, source);
  await create(fragmentPath, fragment);
  await expect(lookup(standardSourcePath, source, reference)).resolves.toEqual({
    kind: "found",
    path: fragmentPath,
    version: fileTextVersion(fragment),
    configVersion: null,
  });
});

test("標準 JSP の contentType の UTF-8 が非 ASCII の参照に適用される", async () => {
  const reference = "/WEB-INF/注文.jspf";
  const source = `<%@ page contentType="text/html; charset=UTF-8" %>\n<%@ include file="${reference}" %>`;
  await create(standardSourcePath, source);
  await create(`${root}${reference}`, fragment);
  await expect(lookup(standardSourcePath, source, reference)).resolves.toEqual({
    kind: "found",
    path: `${root}${reference}`,
    version: fileTextVersion(fragment),
    configVersion: null,
  });
});

const configPath = `${root}/WEB-INF/web.xml`;
function propertyGroup(pattern: string, settings: string) {
  return `<jsp-property-group><url-pattern>${pattern}</url-pattern>${settings}</jsp-property-group>`;
}
function deployment(...groups: string[]) {
  return `<web-app xmlns="https://jakarta.ee/xml/ns/jakartaee" version="6.1"><jsp-config>${groups.join("")}</jsp-config></web-app>`;
}

test("候補検索後に web.xml を新設・変更・削除すると設定の版は一致しない", async () => {
  await create(standardSourcePath, "<p>注文</p>");
  const matches = (version: string | null) =>
    matchesJspConfiguration(
      checkout,
      standardSourcePath,
      fragmentPath,
      version,
    );
  await expect(matches(null)).resolves.toBe(true);
  const initial = deployment();
  await create(configPath, initial);
  await expect(matches(null)).resolves.toBe(false);
  await expect(matches(fileTextVersion(initial))).resolves.toBe(true);
  await create(
    configPath,
    deployment(propertyGroup("*.jsp", "<is-xml>true</is-xml>")),
  );
  await expect(matches(fileTextVersion(initial))).resolves.toBe(false);
  await rm(join(checkout, configPath));
  await expect(matches(fileTextVersion(initial))).resolves.toBe(false);
});

test("適用される最も具体的な is-xml で .jsp のコメントを解釈する", async () => {
  const reference = "/WEB-INF/parts/banner.jspf";
  const source = `<page><!-- <%@ include file="${reference}" %> --></page>`;
  await create(standardSourcePath, source);
  await create(fragmentPath, fragment);
  await create(
    configPath,
    deployment(
      propertyGroup("*.jsp", "<is-xml>false</is-xml>"),
      propertyGroup("/views/*", "<is-xml>true</is-xml>"),
    ),
  );
  await expect(lookup(standardSourcePath, source, reference)).resolves.toEqual({
    kind: "noReference",
  });
});

test("web.xml を読んで .jspx の標準構文、EL、ページ文字コードを判断する", async () => {
  const reference = "/WEB-INF/注文.jspf";
  const source =
    "<main>literal ${</main>\n" + `<%@ include file="${reference}" %>`;
  const destination = `${root}${reference}`;
  const configuration = deployment(
    propertyGroup(
      "*.jspx",
      "<is-xml>false</is-xml><el-ignored>true</el-ignored><page-encoding>UTF-8</page-encoding>",
    ),
  );
  await create(xmlSourcePath, source);
  await create(destination, fragment);
  await create(configPath, configuration);
  await expect(lookup(xmlSourcePath, source, reference)).resolves.toMatchObject(
    {
      kind: "found",
      path: destination,
      configVersion: fileTextVersion(configuration),
    },
  );
});

test("競合する JSP 設定がある場合は断片へ移動しない", async () => {
  const reference = "/WEB-INF/parts/banner.jspf";
  const source = `<%@ include file="${reference}" %>`;
  await create(standardSourcePath, source);
  await create(fragmentPath, fragment);
  await create(
    configPath,
    deployment(
      propertyGroup("*.jsp", "<is-xml>false</is-xml>"),
      propertyGroup("*.jsp", "<is-xml>true</is-xml>"),
    ),
  );
  await expect(lookup(standardSourcePath, source, reference)).resolves.toEqual({
    kind: "unsupportedConfiguration",
  });
});

test("宣言済みのカスタムタグの本文で include の意味が未確認なら移動しない", async () => {
  const reference = "/WEB-INF/parts/banner.jspf";
  const source = `<%@ taglib prefix="m" uri="urn:example" %>
<m:literal><%@ include file="${reference}" %></m:literal>`;
  await create(standardSourcePath, source);
  await create(fragmentPath, fragment);
  await expect(lookup(standardSourcePath, source, reference)).resolves.toEqual({
    kind: "unsupportedTagBody",
  });
});

test("標準 JSP の XML 形式の静的指示は XML 名前空間宣言を必要としない", async () => {
  const reference = "/WEB-INF/parts/banner.jspf";
  const source = `<html><jsp:directive.include file="${reference}">\n</jsp:directive.include></html>`;
  await create(standardSourcePath, source);
  await create(fragmentPath, fragment);
  await expect(
    lookup(standardSourcePath, source, reference),
  ).resolves.toMatchObject({
    kind: "found",
    path: fragmentPath,
  });
});

test("JSPX で通常の XML 名前空間を持つ親要素内の静的 include を解決する", async () => {
  const reference = "/WEB-INF/parts/banner.jspf";
  const source = `<root><page xmlns="http://namespace1"><j:directive.include xmlns:j="${xmlNamespace}" file="${reference}"/></page></root>`;
  await create(xmlSourcePath, source);
  await create(fragmentPath, fragment);
  await expect(lookup(xmlSourcePath, source, reference)).resolves.toMatchObject(
    {
      kind: "found",
      path: fragmentPath,
    },
  );
});

test("JSPX で明示されたカスタムタグの本文は移動を止める", async () => {
  const reference = "/WEB-INF/parts/banner.jspf";
  const xml = (uri: string) =>
    `<t:literal xmlns:t="${uri}" xmlns:j="${xmlNamespace}"><j:directive.include file="${reference}"/></t:literal>`;
  await create(fragmentPath, fragment);
  const direct = xml("urn:jsptld:/WEB-INF/literal.tld");
  await create(xmlSourcePath, direct);
  await expect(lookup(xmlSourcePath, direct, reference)).resolves.toEqual({
    kind: "unsupportedTagBody",
  });

  const uri = "http://example.test/tags";
  await create(
    configPath,
    deployment(
      `<taglib><taglib-uri>${uri}</taglib-uri><taglib-location>/WEB-INF/literal.tld</taglib-location></taglib>`,
    ),
  );
  const mapped = xml(uri);
  await create(xmlSourcePath, mapped);
  await expect(lookup(xmlSourcePath, mapped, reference)).resolves.toEqual({
    kind: "unsupportedTagBody",
  });
});

test.each([
  ["", "svg:text", "found"],
  [
    '<%@ taglib prefix="svg" uri="urn:example" %>\n',
    "svg:text",
    "unsupportedTagBody",
  ],
])(
  "標準 JSP の接頭辞つきタグの属性にある記述をタグライブラリーの宣言で判別する (%s)",
  async (taglib, tag, kind) => {
    const reference = "/WEB-INF/parts/banner.jspf";
    const source = `${taglib}<${tag} value='<%@ include file="${reference}" %>'/>`;
    await create(standardSourcePath, source);
    await create(fragmentPath, fragment);
    await expect(
      lookup(standardSourcePath, source, reference),
    ).resolves.toMatchObject({ kind });
  },
);

test.each(["scriptlet", "expression", "declaration"])(
  "標準 JSP の jsp:%s に含まれる Java の文字列から移動しない",
  async (scripting) => {
    const reference = "/WEB-INF/parts/banner.jspf";
    const source = `<jsp:${scripting}><![CDATA["<%@ include file='${reference}' %>"]]></jsp:${scripting}>`;
    await create(standardSourcePath, source);
    await create(fragmentPath, fragment);
    await expect(
      lookup(standardSourcePath, source, reference),
    ).resolves.toEqual({ kind: "noReference" });
  },
);

test("先行する静的 include が接頭辞を導入しうる場合にタグ本文で移動しない", async () => {
  const reference = "/WEB-INF/parts/banner.jspf";
  const source = `<%@ include file="taglibs.jspf" %>
<m:literal><%@ include file="${reference}" %></m:literal>`;
  await create(standardSourcePath, source);
  await create(
    `${root}/views/taglibs.jspf`,
    '<%@ taglib prefix="m" uri="urn:example" %>',
  );
  await create(fragmentPath, fragment);
  await expect(lookup(standardSourcePath, source, reference)).resolves.toEqual({
    kind: "unsupportedTagBody",
  });
});

test("web.xml の拡張子パターンをファイル名の最後のピリオドで照合する", async () => {
  const reference = "/WEB-INF/parts/banner.jspf";
  const sourcePath = `${root}/views/story.tag.jsp`;
  const source = "${'<%@ include file=\"" + reference + "\" %>'}";
  await create(sourcePath, source);
  await create(fragmentPath, fragment);
  await create(
    configPath,
    deployment(propertyGroup("*.tag.jsp", "<el-ignored>true</el-ignored>")),
  );
  await expect(lookup(sourcePath, source, reference)).resolves.toEqual({
    kind: "noReference",
  });
});
