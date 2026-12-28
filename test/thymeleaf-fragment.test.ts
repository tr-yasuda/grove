import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { Worker } from "node:worker_threads";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, test, vi } from "vitest";
import {
  fileTextVersion,
  readWorktreeLocation,
} from "../src/modules/editor/location.ts";
import {
  MAX_TEMPLATE_BYTES,
  findThymeleafFragment,
} from "../src/modules/thymeleaf/fragmentNavigation.ts";

import { Service } from "../src/service.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { deferred } from "./deferred.ts";

const root = "shop/src/main/resources/templates";
const sourcePath = `${root}/order/details.html`;
const targetPath = `${root}/shared/header.html`;
const reference = `<main th:replace="~{shared/header :: siteNav}">使用元</main>`;
const declaration = '<section th:fragment="siteNav">宣言</section>';

async function fixture() {
  const cwd = await mkdtemp(join(tmpdir(), "grove-thymeleaf-"));
  const write = async (path: string, text: string) => {
    const file = join(cwd, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, text);
  };
  const search = (
    source = reference,
    path = sourcePath,
    line = 1,
    column = 26,
  ) =>
    findThymeleafFragment(
      cwd,
      "test-session",
      path,
      fileTextVersion(source),
      line,
      column,
    );
  return {
    cwd,
    write,
    search,
    cleanup: () => rm(cwd, { recursive: true, force: true }),
  };
}

test.each([
  '<section th:fragment="siteNav">重複</section>',
  '<section data-th-ref="siteNav">参照</section>',
  "<SITENAV>同名のタグ</SITENAV>",
  "<br th:fragment=siteNav/>",
  "<svg><path th:ref=siteNav/></svg>",
])(
  "別の要素にもセレクターが一致する場合は移動先を返さない (%s)",
  async (other) => {
    const { write, search, cleanup } = await fixture();
    try {
      await write(sourcePath, reference);
      await write(targetPath, `${declaration}\n${other}`);
      expect(await search()).toEqual({ kind: "ambiguous" });
    } finally {
      await cleanup();
    }
  },
);

test.each([
  '<!--/*/<section th:fragment="siteNav">実行時だけ使う宣言</section>/*/-->',
  '<textarea><section th:fragment="siteNav">実行時はタグとして解釈</section></textarea>',
  '<html data-th-ref="siteNav">HTML の構文修復で参照が消える</html>',
  '<section th:fragment="other" th:fragment="siteNav">重複属性</section>',
  '<section th:fragment="siteNav(active">閉じ括弧がない宣言</section>',
  '<section th:fragment="siteNav(active)garbage">宣言の末尾が不正</section>',
  '<!-- proto --!><section th:fragment="siteNav">コメント内の宣言</section> -->',
  '<!--><section th:fragment="siteNav">空コメント内の宣言</section> -->',
  '<![CDATA[ > <section th:fragment="siteNav">CDATA 内の宣言</section> ]]>',
  '<?x > <section th:fragment="siteNav">処理命令内の宣言</section> ?>',
  '<!DOCTYPE test [ > <section th:fragment="siteNav">DOCTYPE 内の宣言</section> ]>',
])(
  "パーサーごとに対象が変わりうるテンプレートで移動を止める (%s)",
  async (other) => {
    const { write, search, cleanup } = await fixture();
    try {
      await write(sourcePath, reference);
      await write(
        targetPath,
        `<html><body>${declaration}\n${other}</body></html>`,
      );
      expect(await search()).toEqual({ kind: "unsupportedMarkup" });
    } finally {
      await cleanup();
    }
  },
);

test.each([
  '<section th:fragment="site&#78;av">照合時にデコードされない</section>',
  '<section th:fragment=" siteNav">先頭の空白は名前に含まれる</section>',
  '<section tpl:fragment="siteNav" xmlns:tpl="http://www.thymeleaf.org">標準プレフィックスの別名は使えない</section>',
  '<!-- <section th:fragment="siteNav">コメント</section> -->',
  "<siteNav>名前だけが同じタグ</siteNav>",
])("Thymeleaf の明示宣言に一致しない要素に移動しない (%s)", async (markup) => {
  const { write, search, cleanup } = await fixture();
  try {
    await write(sourcePath, reference);
    await write(targetPath, markup);
    expect(await search()).toEqual({ kind: "missing" });
  } finally {
    await cleanup();
  }
});

test("デフォルトのテンプレート位置で静的なパスと名前に一致する属性行を返す", async () => {
  const { cwd, write, search, cleanup } = await fixture();
  try {
    const source =
      "\uFEFF<!DOCTYPE html>\r\n<main DATA-TH-INSERT=\"~{'shared/header.html' &#58;&#58; siteNav(active=${order.getTitle()}, title=~{::title})}\">使用元</main>\r\n";
    const target =
      '<!-- <section th:fragment="siteNav">コメント</section> -->\r\n<template>\r\n  <SITENAV title="🍃"\r\n    DATA-TH-FRAGMENT="siteNav (active, title)">宣言</SITENAV>\r\n</template>\r\n';
    await write(sourcePath, source);
    await write(targetPath, target);
    await write("src/main/resources/templates/shared/header.html", declaration);
    await write(
      "other/src/main/resources/templates/shared/header.html",
      declaration,
    );
    const result = await search(source, sourcePath, 2);
    expect(result).toEqual({
      kind: "found",
      name: "siteNav",
      location: {
        path: targetPath,
        line: 4,
        column: 5,
        session: "test-session",
        version: fileTextVersion(target),
        sourceFile: { path: sourcePath, version: fileTextVersion(source) },
      },
    });
    if (result.kind !== "found") throw Error("宣言を取得できませんでした");
    expect(await readWorktreeLocation(cwd, result.location)).toEqual({
      content: target,
    });
    await write(targetPath, `\n${target}`);
    expect(await readWorktreeLocation(cwd, result.location)).toBeUndefined();
    await write(targetPath, target);
    await write(sourcePath, `\n${source}`);
    expect(await readWorktreeLocation(cwd, result.location)).toBeUndefined();
    expect(await search(source, sourcePath, 2)).toEqual({ kind: "stale" });
  } finally {
    await cleanup();
  }
});

test.each([
  "~{../shared/header :: siteNav}",
  "~{/shared/header :: siteNav}",
  "~{shared//header :: siteNav}",
  "~{shared/.git/header :: siteNav}",
  "~{https://example.test/header :: siteNav}",
  "~{${name} :: siteNav}",
  "~{shared/header :: ${name}}",
  "~{shared/header :: #siteNav}",
  "~{shared/header :: siteNav()} ?: ~{shared/header :: siteNav}",
  "~{shared/header :: siteNav(value=(x)}",
  "~{shared/header :: siteNav()}",
  "~{shared/header :: siteNav( )}",
  "~{12/3 :: siteNav}",
  "~{6-4 :: siteNav}",
  "~{12-3/3 :: siteNav}",
  "~{shared/header :: siteNav(__${selector}__)}",
  "~{shared/header :: siteNav(____)}",
  "~{this :: siteNav}",
  "~{null :: siteNav}",
  "~{shared/header :: null}",
  "~{shared/header :: NULL}",
  "~{shared/header :: True}",
  "~{sHaReD/header :: FaLsE}",
])("静的な単一パスと名前以外を解決しない (%s)", async (expression) => {
  const { write, search, cleanup } = await fixture();
  try {
    const source = `<main th:replace="${expression}">使用元</main>`;
    await write(sourcePath, source);
    await write(
      targetPath,
      `${declaration}<section th:fragment="null">全体を読む式</section><section th:fragment="NULL">大文字の予約語</section><section th:fragment="True">真偽値</section>`,
    );
    expect(await search(source)).toEqual({ kind: "noReference" });
  } finally {
    await cleanup();
  }
});

test("テンプレート外へのリンクを読まずルートの同名ファイルにも移動しない", async () => {
  const { cwd, write, search, cleanup } = await fixture();
  try {
    const real = "other/src/main/resources/templates/shared/header.html";
    await write(sourcePath, reference);
    await write(real, declaration);
    await write("src/main/resources/templates/shared/header.html", declaration);
    expect(await search()).toEqual({ kind: "unreadable" });
    await mkdir(dirname(join(cwd, targetPath)), { recursive: true });
    await symlink(join(cwd, real), join(cwd, targetPath));
    expect(await search()).toEqual({ kind: "unreadable" });
  } finally {
    await cleanup();
  }
});

test("BOM と補助文字があっても Monaco で宣言属性の先頭に移動できる", async () => {
  const { cwd, write, search, cleanup } = await fixture();
  try {
    const target = '\uFEFF<nav title="🍃" th:fragment="siteNav">メニュー</nav>';
    await write(sourcePath, reference);
    await write(targetPath, target);
    const result = await search();
    expect(result).toMatchObject({
      kind: "found",
      location: { line: 1, column: 17 },
    });
    if (result.kind !== "found") throw Error("宣言を取得できませんでした");
    expect(await readWorktreeLocation(cwd, result.location)).toEqual({
      content: target,
    });
  } finally {
    await cleanup();
  }
});

test("独自プレフィックスやコメントの中では参照を解決しない", async () => {
  const { write, search, cleanup } = await fixture();
  try {
    await write(targetPath, declaration);
    const unsupported = [
      `<!--/*/${reference}/*/-->`,
      `<!-- proto --!>${reference} -->`,
      `<!-->${reference} -->`,
      `<![CDATA[ > ${reference} ]]>`,
      `<?x > ${reference} ?>`,
      `<!DOCTYPE test [ > ${reference} ]>`,
    ];
    for (const source of [
      reference
        .replace("th:replace", "x:replace")
        .replace("<main", '<main xmlns:x="http://www.thymeleaf.org"'),
      `<!-- ${reference} -->`,
      reference.replace("th:replace", 'th:insert="other" th:replace'),
      ...unsupported,
    ]) {
      await write(sourcePath, source);
      const column = source.indexOf("shared/header") + 3;
      expect(await search(source, sourcePath, 1, column)).toEqual({
        kind: unsupported.includes(source)
          ? "unsupportedMarkup"
          : "noReference",
      });
    }
  } finally {
    await cleanup();
  }
});

test("作業ツリー直下の既定の配置から明示した自分自身の宣言へ移動できる", async () => {
  const { write, search, cleanup } = await fixture();
  try {
    const path = "src/main/resources/templates/shared/header.html";
    const source = `${reference}\r\n${declaration}`;
    await write(path, source);
    expect(await search(source, path)).toMatchObject({
      kind: "found",
      location: { path, line: 2, column: 10 },
    });
    expect(await search(source, path, 1, 300)).toEqual({ kind: "noReference" });
    expect(await search(source, path, 9)).toEqual({ kind: "noReference" });
    expect(
      await search(source, "src/main/resources/static/header.html"),
    ).toEqual({ kind: "noReference" });
    expect(
      await search(
        source,
        "src/main/resources/templates/src/main/resources/templates/header.html",
      ),
    ).toEqual({ kind: "noReference" });
  } finally {
    await cleanup();
  }
});

test("テンプレートは UTF-8 のバイト数で読み込み上限を適用する", async () => {
  const { write, search, cleanup } = await fixture();
  try {
    const largeText = "猫".repeat(Math.ceil(MAX_TEMPLATE_BYTES / 3));
    const largeSource = `${reference}\n${largeText}`;
    await write(sourcePath, largeSource);
    await write(targetPath, declaration);
    expect(await search(largeSource)).toEqual({ kind: "unreadable" });
    await write(sourcePath, reference);
    await write(targetPath, `${declaration}\n${largeText}`);
    expect(await search()).toEqual({ kind: "unreadable" });
  } finally {
    await cleanup();
  }
});

async function serviceFixture(
  onTestFinished: (cleanup: () => Promise<void>) => void,
) {
  const scratch = await mkdtemp(join(tmpdir(), "grove-thymeleaf-service-"));
  const repository = join(scratch, "repo");
  vi.stubEnv("ADE_WORKTREES", join(scratch, "trees"));
  const service = new Service(join(scratch, "profile.sqlite"), () => {});
  onTestFinished(async () => {
    await service.shutdown();
    service.store.db.close();
    vi.unstubAllEnvs();
    await rm(scratch, { recursive: true, force: true });
  });
  await mkdir(dirname(join(repository, sourcePath)), { recursive: true });
  await mkdir(dirname(join(repository, targetPath)), { recursive: true });
  await writeFile(join(repository, sourcePath), reference);
  await writeFile(join(repository, targetPath), declaration);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repository });
  git("init", "-q");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "Initial");
  return { service, repository };
}

test("Service は選んだセッションの作業ツリーにある宣言の版と位置を返す", async ({
  onTestFinished,
}) => {
  const { service, repository } = await serviceFixture(onTestFinished);
  const session = await service.api.create(repository, "注文ページ");
  const target = `\n${declaration}`;
  await writeFile(join(session.cwd, targetPath), target);
  const version = fileTextVersion(reference);
  expect(
    await service.api.thymeleafFragment(
      session.id,
      sourcePath,
      version,
      1,
      5,
      randomUUID(),
    ),
  ).toEqual({ kind: "noReference" });
  const result = await service.api.thymeleafFragment(
    session.id,
    sourcePath,
    version,
    1,
    26,
    randomUUID(),
  );
  expect(result).toEqual({
    kind: "found",
    name: "siteNav",
    location: {
      session: session.id,
      path: targetPath,
      line: 2,
      column: 10,
      version: fileTextVersion(target),
      sourceFile: { path: sourcePath, version },
    },
  });
  if (result.kind !== "found") throw Error("宣言を取得できませんでした");
  expect(await service.api.readWorktreeLocation(result.location)).toEqual({
    content: target,
  });
});

test.each([
  ["kelvin", "kelvın"],
  ["links", "lİnKſ"],
  ["_menu", "_menu"],
])(
  "Thymeleaf のタグ名の比較で別の要素に一致する場合は移動しない (%s / %s)",
  async (name, tag) => {
    const { write, search, cleanup } = await fixture();
    try {
      const source = reference.replace("siteNav", name);
      await write(sourcePath, source);
      await write(
        targetPath,
        `<${tag}>別の要素</${tag}><section th:fragment="${name}">宣言</section>`,
      );
      expect((await search(source)).kind).not.toBe("found");
    } finally {
      await cleanup();
    }
  },
);

test("解析中も別の作業ツリーを読み込み、検索を中止すると解析の Worker が終了する", async ({
  onTestFinished,
}) => {
  const { service, repository } = await serviceFixture(onTestFinished);
  const waiting = await service.api.create(repository, "検索するセッション");
  const other = await service.api.create(repository, "読み込むセッション");
  const started = deferred<void>();
  const post = vi
    .spyOn(Worker.prototype, "postMessage")
    .mockImplementationOnce(() => started.resolve());
  const terminate = vi.spyOn(Worker.prototype, "terminate");
  onTestFinished(() => {
    post.mockRestore();
    terminate.mockRestore();
  });
  const requestId = randomUUID();
  const scan = service.api.thymeleafFragment(
    waiting.id,
    sourcePath,
    fileTextVersion(reference),
    1,
    26,
    requestId,
  );
  void scan.catch(() => {});
  await Promise.race([
    started.promise,
    scan.then(() => {
      throw Error("フラグメントの解析が Worker で開始されませんでした。");
    }),
  ]);
  expect(await service.api.read(other.id, sourcePath)).toBe(reference);
  service.api.cancelThymeleafFragment(waiting.id, randomUUID());
  expect(terminate).not.toHaveBeenCalled();
  service.api.cancelThymeleafFragment(waiting.id, requestId);
  await expect(scan).rejects.toMatchObject({ name: "AbortError" });
  expect(terminate).toHaveBeenCalledOnce();
});

test("引用符なしの参照で /> のスラッシュを参照式に含めない", async () => {
  const { write, search, cleanup } = await fixture();
  try {
    const source = "<main th:replace=~{shared/header::siteNav}/>";
    await write(sourcePath, source);
    await write(targetPath, declaration);
    expect(await search(source)).toMatchObject({
      kind: "found",
      name: "siteNav",
    });
  } finally {
    await cleanup();
  }
});

test("解析の期限を超えた Worker を終了し、同じ作業ツリーで再検索できる", async ({
  onTestFinished,
}) => {
  const { service, repository } = await serviceFixture(onTestFinished);
  const session = await service.api.create(
    repository,
    "検索を再試行するセッション",
  );
  const realTimeout = AbortSignal.timeout;
  const timeout = vi
    .spyOn(AbortSignal, "timeout")
    .mockImplementationOnce(() => realTimeout(10));
  const post = vi
    .spyOn(Worker.prototype, "postMessage")
    .mockImplementationOnce(() => {});
  const terminate = vi.spyOn(Worker.prototype, "terminate");
  onTestFinished(() => {
    timeout.mockRestore();
    post.mockRestore();
    terminate.mockRestore();
  });
  const search = () =>
    service.api.thymeleafFragment(
      session.id,
      sourcePath,
      fileTextVersion(reference),
      1,
      26,
      randomUUID(),
    );
  expect(await search()).toEqual({ kind: "timeout" });
  expect(timeout).toHaveBeenCalledExactlyOnceWith(5_000);
  const worker = post.mock.contexts[0];
  expect(terminate.mock.contexts).toEqual([worker]);
  expect(worker).toMatchObject({ threadId: -1 });
  expect(await search()).toMatchObject({
    kind: "found",
    name: "siteNav",
    location: { path: targetPath, line: 1, column: 10 },
  });
});
