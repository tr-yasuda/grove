import { link, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  fileTextVersion,
  readWorktreeLocation,
} from "../src/modules/editor/location.ts";
import * as worktreeFiles from "../src/modules/git/files.ts";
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

test("セッション内の JSP または JSPX 以外の参照元は探索しない", async () => {
  const signal = new AbortController().signal;
  await expect(
    findJspInclude(checkout, `${root}/index.html`, "", 1, 1, signal),
  ).resolves.toEqual({ kind: "noReference" });
  await expect(
    findJspInclude(checkout, "views/index.jsp", "", 1, 1, signal),
  ).resolves.toEqual({ kind: "noReference" });
});

test("画面を閉じた検索はファイルを読み込む前に中止する", async () => {
  const controller = new AbortController();
  const cancellation = Error("求められた検索は取り消されました。");
  controller.abort(cancellation);
  const read = vi.spyOn(worktreeFiles, "read");
  try {
    await expect(
      findJspInclude(checkout, standardSourcePath, "", 1, 1, controller.signal),
    ).rejects.toBe(cancellation);
    expect(read).not.toHaveBeenCalled();
  } finally {
    read.mockRestore();
  }
});

test("エディターの位置が本文の行や列を越えると移動先を返さない", async () => {
  const source = '先頭行\n<%@ include file="/WEB-INF/parts/banner.jspf" %>';
  await create(standardSourcePath, source);
  await create(fragmentPath, fragment);
  for (const [line, column] of [
    [3, 1],
    [1, source.indexOf("banner.jspf") + 1],
  ]) {
    await expect(
      findJspInclude(
        checkout,
        standardSourcePath,
        fileTextVersion(source),
        line,
        column,
        new AbortController().signal,
      ),
    ).resolves.toEqual({ kind: "noReference" });
  }
});

test("検索前に削除された参照元は古い表示として、UTF-8 として読めない参照元は読込エラーとして知らせる", async () => {
  const reference = "/WEB-INF/parts/banner.jspf";
  const source = `<%@ include file="${reference}" %>`;
  await expect(lookup(standardSourcePath, source, reference)).resolves.toEqual({
    kind: "stale",
  });
  await create(standardSourcePath, Buffer.from([0xff, 0xfe]));
  await expect(lookup(standardSourcePath, source, reference)).resolves.toEqual({
    kind: "unreadable",
  });
});

test("WEB-INF がディレクトリーとして読めなければ JSP 設定を推測しない", async () => {
  const reference = "../fragment.jspf";
  const source = `<%@ include file="${reference}" %>`;
  await create(standardSourcePath, source);
  await create(`${root}/fragment.jspf`, fragment);
  await create(`${root}/WEB-INF`, "誤って作られた通常ファイル");
  await expect(lookup(standardSourcePath, source, reference)).resolves.toEqual({
    kind: "unsupportedConfiguration",
  });
});

test("設定の版が同じでも、異なる webapp の移動先は一致としない", async () => {
  await create(standardSourcePath, "注文");
  await expect(
    matchesJspConfiguration(
      checkout,
      standardSourcePath,
      "other/src/main/webapp/header.jspf",
      null,
    ),
  ).resolves.toBe(false);
});

const safeDirective = '<%@ include file="../WEB-INF/./parts/banner.jspf" %>';
test.each([
  [
    "XML 宣言が異なる文字コードを指定する",
    '<?xml version="1.0" encoding="Windows-31J"?><web-app/>',
  ],
  [
    "DTD を含む",
    '<!DOCTYPE web-app SYSTEM "https://example.invalid/web-app.dtd"><web-app/>',
  ],
  ["web-app とは異なるルートを持つ", "<context/>"],
  ["XML 名前空間が別の文書である", '<web-app xmlns="urn:example:unrelated"/>'],
  ["正しい XML として読めない", "<web-app>"],
  [
    "URL パターンがない",
    deployment(
      "<jsp-property-group><is-xml>true</is-xml></jsp-property-group>",
    ),
  ],
  [
    "URL パターンに無効なワイルドカードがある",
    deployment(propertyGroup("/v*iews/*", "<is-xml>true</is-xml>")),
  ],
  [
    "URL パターンが子要素を持つ",
    deployment(
      propertyGroup("<pattern>*.jsp</pattern>", "<is-xml>true</is-xml>"),
    ),
  ],
  [
    "適用先に prelude が設定されている",
    deployment(
      propertyGroup(
        "/views/*",
        "<include-prelude>/layout.jspf</include-prelude>",
      ),
    ),
  ],
  [
    "適用先に coda が設定されている",
    deployment(
      propertyGroup("/views/*", "<include-coda>/layout.jspf</include-coda>"),
    ),
  ],
  [
    "プロパティが重複している",
    deployment(
      propertyGroup("*.jsp", "<is-xml>true</is-xml><is-xml>false</is-xml>"),
    ),
  ],
  [
    "真偽値が不明である",
    deployment(propertyGroup("*.jsp", "<el-ignored>enabled</el-ignored>")),
  ],
  [
    "文字コード名が空である",
    deployment(propertyGroup("*.jsp", "<page-encoding/>")),
  ],
  [
    "タグライブラリーの URI が未宣言である",
    deployment(
      "<taglib><taglib-location>/WEB-INF/header.tld</taglib-location></taglib>",
    ),
  ],
  [
    "より具体的なサーブレットへの割り当てがある",
    "<web-app><jsp-config>" +
      propertyGroup("*.jsp", "<is-xml>false</is-xml>") +
      "</jsp-config><servlet-mapping><servlet-name>orders</servlet-name><url-pattern>/views/page.jsp</url-pattern></servlet-mapping></web-app>",
  ],
])("web.xml が %s場合は設定を推測しない", async (_case, descriptor) => {
  await create(standardSourcePath, safeDirective);
  await create(fragmentPath, fragment);
  await create(configPath, descriptor);
  await expect(
    lookup(standardSourcePath, safeDirective, "../WEB-INF/./parts/banner.jspf"),
  ).resolves.toEqual({ kind: "unsupportedConfiguration" });
});

test("別ページにだけ当てはまる JSP 設定では、選んだページを標準構文として解釈する", async () => {
  const descriptor = deployment(
    propertyGroup("", "<is-xml>true</is-xml>"),
    propertyGroup("/", "<is-xml>true</is-xml>"),
    propertyGroup("/other/*", "<is-xml>true</is-xml>"),
    propertyGroup("/views/other.jsp", "<is-xml>true</is-xml>"),
  );
  await create(standardSourcePath, safeDirective);
  await create(fragmentPath, fragment);
  await create(configPath, descriptor);
  await expect(
    lookup(standardSourcePath, safeDirective, "../WEB-INF/./parts/banner.jspf"),
  ).resolves.toMatchObject({
    kind: "found",
    path: fragmentPath,
    configVersion: fileTextVersion(descriptor),
  });
});

test("完全一致の JSP 設定がサーブレットの広い URL パターンより優先される", async () => {
  await create(standardSourcePath, safeDirective);
  await create(fragmentPath, fragment);
  await create(
    configPath,
    "<web-app><jsp-config>" +
      propertyGroup("/views/page.jsp", "<is-xml>false</is-xml>") +
      "</jsp-config><servlet-mapping><servlet-name>orders</servlet-name><url-pattern>*.jsp</url-pattern></servlet-mapping></web-app>",
  );
  await expect(
    lookup(standardSourcePath, safeDirective, "../WEB-INF/./parts/banner.jspf"),
  ).resolves.toMatchObject({ kind: "found", path: fragmentPath });
});

test.each([
  ["file の引用符がない", "<%@ include file=REFERENCE %>"],
  ["ディレクティブの終端がない", '<%@ include file="REFERENCE"'],
  ["別のディレクティブである", '<%@ unknown file="REFERENCE" %>'],
  [
    "XML 形式の指示の終端タグがない",
    '<jsp:directive.include file="REFERENCE">',
  ],
  [
    "XML 形式の指示の属性が引用されていない",
    "<jsp:directive.include file=REFERENCE/>",
  ],
  [
    "XML 形式のスクリプトの CDATA が閉じていない",
    '<jsp:scriptlet><![CDATA[<%@ include file="REFERENCE" %>',
  ],
  ["接頭辞付きタグの終端がない", '<x:box value="REFERENCE"'],
  [
    "EL のエスケープした引用符と入れ子の波括弧の内側にある",
    "${{'it\\'s':\"<%@ include file='REFERENCE' %>\"}}",
  ],
])("標準構文の %s記述から移動しない", async (_case, markup) => {
  const reference = "/WEB-INF/parts/banner.jspf";
  const source = markup.replace("REFERENCE", reference);
  await create(standardSourcePath, source);
  await create(fragmentPath, fragment);
  await expect(lookup(standardSourcePath, source, reference)).resolves.toEqual({
    kind: "noReference",
  });
});

test.each([
  ["メディアタイプに charset がない", '<%@ page contentType="text/html" %>'],
  ["メディアタイプが不正である", '<%@ page contentType="html" %>'],
])(
  "標準 JSP の %s場合は非 ASCII のパスを推測しない",
  async (_case, pageDirective) => {
    const reference = "/WEB-INF/注文.jspf";
    const source = `${pageDirective}\n<%@ include file="${reference}" %>`;
    await create(standardSourcePath, source);
    await create(`${root}${reference}`, fragment);
    await expect(
      lookup(standardSourcePath, source, reference),
    ).resolves.toEqual({ kind: "unsupportedEncoding" });
  },
);

test.each([
  [
    "宣言済みの拡張タグを閉じた後",
    '<%@ taglib prefix="m" uri="urn:example" %><m:outer><m:inner/></m:outer>',
  ],
  ["EL の開始記号を引用した後", "<pre>\\${</pre>"],
  [
    "遅延構文をリテラルとする設定の箇所",
    '<%@ page deferredSyntaxAllowedAsLiteral="true" %><pre>#{</pre>',
  ],
])("標準 JSP で %sにある include を解決する", async (_case, before) => {
  const source = before + safeDirective;
  await create(standardSourcePath, source);
  await create(fragmentPath, fragment);
  await expect(
    lookup(standardSourcePath, source, "../WEB-INF/./parts/banner.jspf"),
  ).resolves.toMatchObject({ kind: "found", path: fragmentPath });
});

test.each([
  [
    "コメントの終端がない",
    '<!-- <j:directive.include file="REFERENCE"/>',
    "unsupportedMarkup",
  ],
  [
    "タグの終端がない",
    '<j:directive.include file="REFERENCE"',
    "unsupportedMarkup",
  ],
  [
    "テキストの子がある",
    '<j:directive.include file="REFERENCE">断片</j:directive.include>',
    "unsupportedMarkup",
  ],
  [
    "要素の子がある",
    '<j:directive.include file="REFERENCE"><p/></j:directive.include>',
    "unsupportedMarkup",
  ],
  [
    "file 以外の属性を持つ",
    '<j:directive.include file="REFERENCE" other="value"/>',
    "unsupportedMarkup",
  ],
  [
    "別の文字コードのページ宣言がある",
    '<j:directive.page pageEncoding="Shift_JIS"/><j:directive.include file="REFERENCE"/>',
    "unsupportedEncoding",
  ],
  [
    "JSP のスクリプトの中にある",
    '<j:scriptlet><j:directive.include file="REFERENCE"/></j:scriptlet>',
    "unsupportedTagBody",
  ],
])("JSPX で %s記述から移動しない", async (_case, markup, kind) => {
  const reference = "/WEB-INF/parts/banner.jspf";
  const source = `<root xmlns:j="${xmlNamespace}">${markup.replace("REFERENCE", reference)}</root>`;
  await create(xmlSourcePath, source);
  await create(fragmentPath, fragment);
  await expect(lookup(xmlSourcePath, source, reference)).resolves.toEqual({
    kind,
  });
});

test("JSPX で file 属性名の上にいるだけでは参照を開かない", async () => {
  const source = `<j:directive.include xmlns:j="${xmlNamespace}" file="/WEB-INF/parts/banner.jspf"/>`;
  await create(xmlSourcePath, source);
  await create(fragmentPath, fragment);
  await expect(lookup(xmlSourcePath, source, "file=")).resolves.toEqual({
    kind: "noReference",
  });
});

test.each([xmlNamespace, xmlNamespace.replace("Page", "&#80;age")])(
  "DTD を含む JSP ルートの名前空間 %s で XML コメントを標準構文として扱わない",
  async (namespace) => {
    const reference = "/WEB-INF/parts/banner.jspf";
    const source = `<!DOCTYPE j:root><j:root xmlns:j="${namespace}"><!-- <%@ include file="${reference}" %> --></j:root>`;
    await create(standardSourcePath, source);
    await create(fragmentPath, fragment);
    await expect(
      lookup(standardSourcePath, source, reference),
    ).resolves.toEqual({
      kind: "unsupportedMarkup",
    });
  },
);

test.each([
  '<!DOCTYPE html><html><body><!-- <root> --><%@ include file="/WEB-INF/parts/banner.jspf" %></body></html>',
  '<root order="<%= order.id() %>"><%@ include file="/WEB-INF/parts/banner.jspf" %></root>',
])(
  "標準構文の本文中の root を JSP のルート宣言と混同しない %s",
  async (source) => {
    await create(fragmentPath, fragment);
    await create(standardSourcePath, source);
    await expect(
      lookup(standardSourcePath, source, "banner.jspf"),
    ).resolves.toMatchObject({
      kind: "found",
      path: fragmentPath,
    });
  },
);
