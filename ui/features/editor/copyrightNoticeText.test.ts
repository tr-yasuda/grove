// @vitest-environment jsdom
import { expect, it } from "vitest";
import { planCopyrightNotice } from "./copyrightNoticeText.ts";

const oldNotice = "Copyright 2025 Grove contributors";
const notice = "Copyright 2026 Grove contributors";
const path = "script.ts";

function result(path: string, source: string, previous = "", next = notice) {
  const planned = planCopyrightNotice(path, source, next, previous);
  return planned.kind === "edit"
    ? source.slice(0, planned.start) + planned.text + source.slice(planned.end)
    : planned.kind;
}

it("自分の旧通知だけを完全一致で更新し、隣接する別の表記と SPDX ライセンスを保つ", () => {
  const source = `// Copyright 2025 Upstream\r\n// SPDX-License-Identifier: MIT\r\n// ${oldNotice}\r\nexport const rate = 2;\r\n`;
  expect(result(path, source, oldNotice)).toBe(
    source.replace(oldNotice, notice),
  );
  expect(result(path, source, "Copyright 2025 Grove")).toBe("oldNoticeMissing");
  expect(result(path, source)).toBe("existingNotice");
});

it("shebang と Python の文字コード指定を元の行に保ち、改行と複数行の通知を保持する", () => {
  const preamble = "#!/usr/bin/env python3\r\n# -*- coding: utf-8 -*-\r\n";
  const code = "print('日本語')";
  expect(result("run.py", preamble + code, "", `${notice}\n\nGrove`)).toBe(
    `${preamble}# ${notice}\r\n#\r\n# Grove\r\n\r\n${code}`,
  );
  expect(result("run.py", `\n# coding=utf-8\n${code}`)).toBe(
    `\n# coding=utf-8\n# ${notice}\n\n${code}`,
  );
  expect(result("run.sh", "#!/bin/sh")).toBe(`#!/bin/sh\n# ${notice}`);
  expect(result("run.zsh", "#compdef grove\nrun_command")).toBe(
    `#compdef grove\n# ${notice}\n\nrun_command`,
  );
  expect(result("run.mjs", "#!/usr/bin/env node\nexport {};")).toBe(
    `#!/usr/bin/env node\n// ${notice}\n\nexport {};`,
  );
  expect(result(path, "")).toBe(`// ${notice}`);
});

it("先頭のブロックコメントにある通知は保ち、ライセンスだけなら既存の行を保持したまま追加する", () => {
  const thirdParty = `/* Copyright 2021 Other Company */\nexport const rate = 4;`;
  expect(result(path, thirdParty)).toBe("existingNotice");
  expect(result(path, thirdParty, "Copyright 2021 Other Company")).toBe(
    "oldNoticeMissing",
  );
  const license =
    "/* SPDX-License-Identifier: MIT */\n// @ts-expect-error\nuse(unknownValue);";
  expect(result(path, license)).toBe(`// ${notice}\n\n${license}`);
});

it("一致しない通知、同じ旧通知が複数ある場合、すでにある通知の重複を止める", () => {
  const prior = `// ${oldNotice}\n`;
  const current = `// ${notice}\n`;
  expect(result(path, prior + prior, oldNotice)).toBe("ambiguousNotice");
  expect(result(path, current + prior, oldNotice)).toBe("ambiguousNotice");
  expect(result(path, current, oldNotice)).toBe("unchanged");
  expect(result(path, current)).toBe("unchanged");
  expect(result(path, current, notice)).toBe("unchanged");
  expect(result(path, `export {};\n${prior}`, oldNotice)).toBe(
    "oldNoticeMissing",
  );
});

it("行末や命令用コメントを通知文に混ぜた場合と、扱えない形式を拒否する", () => {
  expect(result(path, "use(4);\r\nuse(6);\n")).toBe("lineEndings");
  expect(result(path, "use(4);\ruse(6);\r")).toBe("lineEndings");
  expect(result("data.json", "{}\n")).toBe("unsupported");
  expect(result(path, "", "", "  \t\n")).toBe("invalidNotice");
  expect(result(path, "", "", `${notice}\u2028use(4);`)).toBe("invalidNotice");
  expect(
    result("Invoice.java", "class Invoice {}\n", "", `${notice} \\u000a`),
  ).toBe("invalidNotice");
  expect(result(path, "", "", `${notice}\n@ts-nocheck`)).toBe(
    "protectedComment",
  );
  const directive = `// ${oldNotice}\n// @ts-ignore\ncheck();`;
  expect(result(path, directive, `${oldNotice}\n@ts-ignore`)).toBe(
    "protectedComment",
  );
  const environment = `// ${oldNotice}\n// @vitest-environment jsdom\ncheck();`;
  expect(
    result(path, environment, `${oldNotice}\n@vitest-environment jsdom`),
  ).toBe("protectedComment");
  expect(result(path, "", "", `${notice} @vitest-environment jsdom`)).toBe(
    "protectedComment",
  );
  const license = `// ${oldNotice}\n// SPDX-License-Identifier: MIT\ncheck();`;
  expect(
    result(path, license, `${oldNotice}\nSPDX-License-Identifier: MIT`),
  ).toBe("protectedComment");
  expect(result("run.py", "pass", "", "coding: ascii")).toBe(
    "protectedComment",
  );
});

it("先頭の SPDX 著作権表記を検出し、同じ書式で完全一致する表記は明示して更新できる", () => {
  const spdx = "SPDX-FileCopyrightText: 2024 Upstream";
  expect(result(path, `// ${spdx}\nexport {};`)).toBe("existingNotice");
  expect(result(path, `/* ${spdx} */\nexport {};`)).toBe("existingNotice");
  expect(
    result(
      path,
      `// ${spdx}\nexport {};`,
      spdx,
      "SPDX-FileCopyrightText: 2024–2026 Upstream",
    ),
  ).toBe("// SPDX-FileCopyrightText: 2024–2026 Upstream\nexport {};");
});

it("元が CRLF の1行の下書きでも、プレビューの挿入改行にモデルの CRLF を使う", () => {
  expect(planCopyrightNotice(path, "export {};", notice, "", "\r\n")).toEqual({
    kind: "edit",
    start: 0,
    end: 0,
    text: `// ${notice}\r\n\r\n`,
  });
});

it("先頭の行コメントのインデントと記号直後の区切りを保って通知を更新する", () => {
  const source = `  //${oldNotice}\nexport {};`;
  expect(result(path, source, oldNotice)).toBe(`  //${notice}\nexport {};`);
  const multiline = `\t#\t${oldNotice}\n\t#\tGrove contributors\nprint(1)\n`;
  expect(
    result(
      "run.py",
      multiline,
      `${oldNotice}\nGrove contributors`,
      `${notice}\nGrove project`,
    ),
  ).toBe(`\t#\t${notice}\n\t#\tGrove project\nprint(1)\n`);
});

it("Python の3行目にある coding コメントが更新で有効になる場合は拒否する", () => {
  const source = `# ${oldNotice}\n# All rights reserved.\n# coding=ascii\nprint("日本語")\n`;
  expect(result("run.py", source, `${oldNotice}\nAll rights reserved.`)).toBe(
    "protectedComment",
  );
  expect(
    result(
      "run.py",
      source,
      `${oldNotice}\nAll rights reserved.`,
      `${notice}\nAll rights reserved.`,
    ),
  ).toBe(source.replace(oldNotice, notice));
});

it("TypeScript の三重スラッシュ指令を旧通知として置き換えない", () => {
  const reference = '/// <reference path="./types.d.ts" />';
  const source = `${reference}\nexport {};`;
  expect(result(path, source, '/ <reference path="./types.d.ts" />')).toBe(
    "oldNoticeMissing",
  );
  expect(result(path, source)).toBe(`// ${notice}\n\n${source}`);
});

it("旧通知文の入力にライセンス条項や別の権利者を含めても置き換えない", () => {
  const otherHolder = "Copyright 2024 External contributors";
  const license = "Licensed under the Apache License, Version 2.0";
  const source = `// ${oldNotice}\n// ${otherHolder}\n// ${license}\nexport {};`;
  expect(result(path, source, `${oldNotice}\n${otherHolder}`)).toBe(
    "protectedComment",
  );
  expect(
    result(
      path,
      `// ${oldNotice}\n// ${license}\nexport {};`,
      `${oldNotice}\n${license}`,
    ),
  ).toBe("protectedComment");
  expect(result(path, source, oldNotice)).toBe(
    source.replace(oldNotice, notice),
  );
});

it("空行で始まる複数行の通知も再挿入せず、同じ全行を指定して更新できる", () => {
  const file = `//\n// ${oldNotice}\n\nexport {};`;
  expect(result(path, file, "", `\n${oldNotice}`)).toBe("unchanged");
  expect(result(path, file, `\n${oldNotice}`, `\n${notice}`)).toBe(
    file.replace(oldNotice, notice),
  );
});

it("区切りなしの通知を更新するときも後続の三重スラッシュ指令と shebang を守る", () => {
  const reference = '/// <reference types="node" />';
  const source = `//${oldNotice}\n${reference}\nexport {};`;
  expect(
    result(path, source, `${oldNotice}\n/ <reference types="node" />`),
  ).toBe("protectedComment");
  expect(
    result(
      "setup.sh",
      `#${oldNotice}\necho ok\n`,
      oldNotice,
      `!/bin/false\n${notice}`,
    ),
  ).toBe("protectedComment");
});

it("他者の部分著作権や MIT ライセンスの行を旧通知文に含めても置き換えない", () => {
  for (const line of ["Portions copyright 2012 External", "MIT License"]) {
    const source = `// ${oldNotice}\n// ${line}\nexport {};`;
    expect(result(path, source, `${oldNotice}\n${line}`)).toBe(
      "protectedComment",
    );
    expect(result(path, source, oldNotice)).toBe(
      source.replace(oldNotice, notice),
    );
  }
});

it("Python 2行目の有効な文字コード指定より前の通知を同じ行数で更新できる", () => {
  const source = `# ${oldNotice}\n# coding: latin-1\npass\n`;
  expect(result("run.py", source, oldNotice)).toBe(
    source.replace(oldNotice, notice),
  );
  expect(result("run.py", source, oldNotice, `${notice}\nGrove`)).toBe(
    "protectedComment",
  );
});

it("先頭の Unicode 空白の後にブロック通知がある場合も重複挿入しない", () => {
  expect(
    result(path, "\u00A0/* Copyright 2024 External */\nexport {};\n"),
  ).toBe("existingNotice");
});
