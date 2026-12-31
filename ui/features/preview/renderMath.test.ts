import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { renderMath } from "./renderMath.ts";

function message(data: unknown): MessageEvent<unknown> {
  return new MessageEvent("message", { data: structuredClone(data) });
}

const mathConsole = { log: vi.fn(), warn: vi.fn(), error: vi.fn() };
const mathWorkerScope = {
  console: { ...console, ...mathConsole },
  onmessage: null as ((event: MessageEvent<unknown>) => void) | null,
  postMessage: vi.fn<(reply: unknown) => void>(),
};

class MathWorkerPort {
  static instances: MathWorkerPort[] = [];
  static automaticReply = true;

  onmessage: ((event: MessageEvent<unknown>) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onmessageerror: ((event: MessageEvent<unknown>) => void) | null = null;
  terminate = vi.fn();
  postMessage = vi.fn((request: unknown) => {
    if (!MathWorkerPort.automaticReply) return;
    queueMicrotask(() => {
      mathWorkerScope.postMessage.mockImplementation((reply) => {
        this.onmessage?.(message(reply));
      });
      const hostConsole = globalThis.console;
      vi.stubGlobal("console", mathWorkerScope.console);
      try {
        mathWorkerScope.onmessage?.(message(request));
      } finally {
        vi.stubGlobal("console", hostConsole);
      }
    });
  });

  readonly url: URL;
  readonly options: WorkerOptions;

  constructor(url: URL, options: WorkerOptions) {
    this.url = url;
    this.options = options;
    MathWorkerPort.instances.push(this);
  }
}

it("Worker を起動できなくても変換待ちを終了する", async () => {
  vi.stubGlobal(
    "Worker",
    class {
      constructor() {
        throw new Error("unavailable");
      }
    },
  );
  await expect(
    renderMath([{ tex: "x", display: false }], new AbortController().signal),
  ).rejects.toThrow("Markdown math rendering failed");
});

beforeAll(async () => {
  vi.stubGlobal("self", mathWorkerScope);
  await import("./math.worker.ts");
  vi.unstubAllGlobals();
});

beforeEach(() => {
  MathWorkerPort.instances = [];
  MathWorkerPort.automaticReply = true;
  vi.stubGlobal("Worker", MathWorkerPort);
  vi.stubGlobal("self", mathWorkerScope);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("インライン式と別行の式をまとめて静的な MathML にする", async () => {
  const mathml = await renderMath(
    [
      { tex: String.raw`\frac{1}{2}`, display: false },
      { tex: String.raw`\text{合計}`, display: true },
    ],
    new AbortController().signal,
  );

  expect(mathml).toEqual([
    expect.stringMatching(
      /^<math xmlns="http:\/\/www\.w3\.org\/1998\/Math\/MathML"><semantics><mrow><mfrac><mn>1<\/mn><mn>2<\/mn><\/mfrac>/,
    ),
    expect.stringMatching(/<math [^>]* display="block">.*<mtext>合計<\/mtext>/),
  ]);
  expect(MathWorkerPort.instances).toHaveLength(1);
  const mathWorker = MathWorkerPort.instances[0]!;
  expect(mathWorker.url.pathname).toMatch(/\/math\.worker\.ts$/);
  expect(mathWorker.options.type).toBe("module");
  expect(mathWorker.terminate).toHaveBeenCalledOnce();
});

it("描画できない式の位置に null を返し、同じ文書の式を描画する", async () => {
  const mathml = await renderMath(
    [
      { tex: String.raw`\frac{`, display: false },
      { tex: String.raw`\href{https://example.invalid/}{x}`, display: false },
      {
        tex: String.raw`\includegraphics{https://example.invalid/logo.png}`,
        display: false,
      },
      { tex: String.raw`\htmlClass{sample}{x}`, display: false },
      { tex: "x", display: false },
    ],
    new AbortController().signal,
  );

  expect(mathml).toEqual([
    null,
    null,
    null,
    null,
    expect.stringContaining("<mi>x</mi>"),
  ]);
});

it("TeX の診断命令が数式をログに出さない", async () => {
  await expect(
    renderMath(
      [
        {
          tex: String.raw`\gdef\sample{private}\message{private}\errmessage{private}\show\sample x`,
          display: false,
        },
      ],
      new AbortController().signal,
    ),
  ).resolves.toEqual([expect.stringContaining("<mi>x</mi>")]);

  expect(mathConsole.log).not.toHaveBeenCalled();
  expect(mathConsole.warn).not.toHaveBeenCalled();
  expect(mathConsole.error).not.toHaveBeenCalled();
});

it("上限を超えた式を Worker に送らず、該当する位置だけを空ける", async () => {
  const tooLong = { tex: "x".repeat(4_097), display: false };
  const small = { tex: "y", display: true };
  const mathml = await renderMath(
    [tooLong, small],
    new AbortController().signal,
  );

  expect(mathml).toEqual([null, expect.stringContaining("<mi>y</mi>")]);
  expect(MathWorkerPort.instances[0]?.postMessage).toHaveBeenCalledWith([
    small,
  ]);
});

it.each([
  [
    "式数",
    Array.from({ length: 129 }, () => ({ tex: "x", display: false })),
    "Too many Markdown formulas",
  ],
  [
    "TeX の合計長",
    Array.from({ length: 9 }, () => ({
      tex: "x".repeat(4_096),
      display: false,
    })),
    "Markdown formula input is too large",
  ],
])(
  "%s が上限を超えた文書で Worker を作成しない",
  async (_kind, formulas, error) => {
    await expect(
      renderMath(formulas, new AbortController().signal),
    ).rejects.toThrow(error);
    expect(MathWorkerPort.instances).toHaveLength(0);
  },
);

it.each([
  ["配列以外", "x"],
  ["不正な式", [{ tex: "x", display: 0 }]],
  ["長すぎる式", [{ tex: "x".repeat(4_097), display: false }]],
])("Worker が %s の要求を拒否する", (_kind, request) => {
  mathWorkerScope.postMessage.mockReset();
  mathWorkerScope.onmessage?.(message(request));
  expect(mathWorkerScope.postMessage).toHaveBeenCalledExactlyOnceWith(null);
});

it("式の間でマクロを共有せず、展開回数を制限する", async () => {
  const definition = String.raw`\gdef\sample{x}`;
  const mathml = await renderMath(
    [
      { tex: definition + String.raw`\sample`, display: false },
      { tex: String.raw`\sample`, display: false },
      {
        tex:
          definition +
          Array.from({ length: 257 }, () => String.raw`\sample `).join(""),
        display: false,
      },
    ],
    new AbortController().signal,
  );

  expect(mathml.map((result) => result !== null)).toEqual([true, false, false]);
});

it("大きな寸法を制限し、負の寸法も確認する", async () => {
  const mathml = await renderMath(
    [
      { tex: String.raw`x\kern200em y`, display: false },
      { tex: String.raw`x\kern-200em y`, display: false },
    ],
    new AbortController().signal,
  );

  expect(mathml).toEqual([expect.stringContaining('width="10em"'), null]);
});

it("MathML が要素数か文字数の上限を超えた式を返さない", async () => {
  const repeatedText =
    String.raw`\def\copy#1{#1#1#1#1#1#1#1#1#1#1}\text{\copy{` +
    "a".repeat(3_500) +
    "}}";
  const mathml = await renderMath(
    [
      { tex: "x".repeat(1_021), display: false },
      { tex: repeatedText, display: false },
      { tex: "x".repeat(1_020), display: false },
    ],
    new AbortController().signal,
  );

  expect(mathml.map((result) => result !== null)).toEqual([false, false, true]);
});

it.each([
  ["要素数", "x".repeat(1_020)],
  [
    "文字数",
    String.raw`\def\copy#1{#1#1#1#1#1#1#1#1#1#1}\text{\copy{` +
      "a".repeat(2_900) +
      "}}",
  ],
])(
  "文書全体の MathML の%sを制限し、先に描画できた式は返す",
  async (_kind, tex) => {
    const mathml = await renderMath(
      Array.from({ length: 9 }, () => ({ tex, display: false })),
      new AbortController().signal,
    );

    expect(mathml.map((result) => result !== null)).toEqual([
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      false,
    ]);
  },
);

const x = { tex: "x", display: false };

it("中止済みの要求は送信せず、処理中の中止では Worker を止める", async () => {
  const abort = new AbortController();
  abort.abort("利用者のデータを含むかもしれない中止理由");
  await expect(renderMath([x], abort.signal)).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(MathWorkerPort.instances).toHaveLength(0);

  MathWorkerPort.automaticReply = false;
  const active = new AbortController();
  const result = renderMath([x], active.signal);
  const mathWorker = MathWorkerPort.instances[0]!;
  const receive = mathWorker.onmessage;
  active.abort();
  receive?.(
    message([
      '<math xmlns="http://www.w3.org/1998/Math/MathML"><mi>x</mi></math>',
    ]),
  );

  await expect(result).rejects.toMatchObject({ name: "AbortError" });
  expect(mathWorker.onmessage).toBeNull();
  expect(mathWorker.terminate).toHaveBeenCalledOnce();
});

it("3秒以内に応答がなければ Worker を止める", async () => {
  vi.useFakeTimers();
  MathWorkerPort.automaticReply = false;
  const result = renderMath([x], new AbortController().signal);
  const mathWorker = MathWorkerPort.instances[0]!;

  vi.advanceTimersByTime(2_999);
  expect(mathWorker.terminate).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  await expect(result).rejects.toMatchObject({ name: "TimeoutError" });
  expect(mathWorker.terminate).toHaveBeenCalledOnce();
});

it("Worker の例外の内容を使わずに描画を失敗させる", async () => {
  MathWorkerPort.automaticReply = false;
  const result = renderMath([x], new AbortController().signal);
  const mathWorker = MathWorkerPort.instances[0]!;
  const error = new Event("error", { cancelable: true });
  mathWorker.onerror?.(error);

  await expect(result).rejects.toThrow("Markdown math rendering failed");
  expect(error.defaultPrevented).toBe(true);
  expect(mathWorker.terminate).toHaveBeenCalledOnce();
});

it.each([
  ["配列以外", null],
  ["式数の不一致", []],
  ["文字列以外", [0]],
  ["MathML 以外", ["<p>x</p>"]],
  [
    "文字数超過",
    [
      "<math xmlns='http://www.w3.org/1998/Math/MathML'><mtext>" +
        "x".repeat(32_768) +
        "</mtext></math>",
    ],
  ],
  [
    "要素数超過",
    [
      "<math xmlns='http://www.w3.org/1998/Math/MathML'>" +
        "<mi>x</mi>".repeat(1_024) +
        "</math>",
    ],
  ],
])("%s の応答を受け入れず Worker を止める", async (_kind, reply) => {
  MathWorkerPort.automaticReply = false;
  const result = renderMath([x], new AbortController().signal);
  const mathWorker = MathWorkerPort.instances[0]!;
  mathWorker.onmessage?.(message(reply));

  await expect(result).rejects.toThrow("Markdown math rendering failed");
  expect(mathWorker.terminate).toHaveBeenCalledOnce();
});
