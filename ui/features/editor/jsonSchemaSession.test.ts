// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { editor, languages } from "monaco-editor/editor/editor.api.js";
import { attachJsonSchema } from "./jsonSchemaSession.ts";
const workers = vi.hoisted(
  () =>
    [] as {
      postMessage: ReturnType<typeof vi.fn>;
      terminate: ReturnType<typeof vi.fn>;
      onmessage?: (event: { data: unknown }) => void;
      onerror?: () => void;
    }[],
);
vi.mock("./jsonSchema.worker.ts?worker", () => ({
  default: class {
    terminate = vi.fn();
    postMessage = vi.fn();
    constructor() {
      workers.push(this);
    }
  },
}));
afterEach(() => {
  workers.length = 0;
  vi.restoreAllMocks();
  vi.useRealTimers();
  for (const model of editor.getModels()) model.dispose();
});
function start() {
  vi.useFakeTimers();
  const model = editor.createModel("{}", "json");
  const register = vi.spyOn(languages, "registerCompletionItemProvider");
  const update = vi.fn();
  const detach = attachJsonSchema(
    model,
    "a.json",
    { path: "s.json", text: "{}" },
    update,
  );
  return { model, update, detach, provider: register.mock.calls.at(-1)![1] };
}
const reply = {
  diagnostics: [{ start: 0, end: 1, message: "missing" }],
  completions: [],
};
it("本文変更時に旧版の診断を破棄し、解除時にはこのスキーマの警告だけを消す", () => {
  const { model, detach } = start();
  const first = workers[0];
  model.setValue('{"n":1}');
  expect(first.terminate).toHaveBeenCalled();
  first.onmessage?.({ data: reply });
  const markers = () => editor.getModelMarkers({ resource: model.uri });
  expect(markers()).toHaveLength(0);
  vi.advanceTimersByTime(350);
  expect(workers[1].postMessage).toHaveBeenCalledWith(
    expect.objectContaining({ text: '{"n":1}' }),
  );
  workers[1].onmessage?.({ data: reply });
  expect(markers().map((item) => item.message)).toEqual(["missing"]);
  editor.setModelMarkers(model, "existing", markers());
  detach();
  expect(markers().map((item) => item.owner)).toEqual(["existing"]);
});
it("ワーカーが応答しない場合は診断済みにしない", () => {
  const { update, detach } = start();
  vi.advanceTimersByTime(3000);
  expect(workers[0].terminate).toHaveBeenCalledOnce();
  expect(update).toHaveBeenLastCalledWith("timeout");
  detach();
});

function complete(
  { model, provider }: ReturnType<typeof start>,
  token = { isCancellationRequested: false, onCancellationRequested: vi.fn() },
) {
  return provider.provideCompletionItems(
    model,
    model.getPositionAt(1),
    { triggerKind: languages.CompletionTriggerKind.Invoke },
    token,
  );
}
const response = {
  diagnostics: [],
  completions: [
    {
      label: "region",
      filterText: '"region"',
      insertText: '"region": "east"',
      start: 1,
      end: 1,
      snippet: false,
    },
  ],
};
it("同じファイル名でも別の作業先のモデルには候補を出さない", async () => {
  const active = start();
  const other = editor.createModel("{}", "json");
  expect(await complete({ ...active, model: other })).toBeUndefined();
  expect(workers).toHaveLength(1);
  const pending = complete(active);
  expect(workers[1].postMessage).toHaveBeenCalledWith({
    path: "a.json",
    schemaPath: "s.json",
    schema: "{}",
    text: "{}",
    offset: 1,
  });
  workers[1].onmessage?.({ data: response });
  expect((await pending)?.suggestions).toMatchObject([
    {
      label: "region",
      filterText: '"region"',
      insertText: '"region": "east"',
      range: { startColumn: 2, endColumn: 2 },
    },
  ]);
  active.detach();
});
it.each(["更新", "取消", "解除", "破棄"])(
  "補完中の%sでは候補を破棄する",
  async (kind) => {
    const active = start();
    const token = {
      isCancellationRequested: false,
      onCancellationRequested: vi.fn(),
    };
    const pending = complete(active, token);
    if (kind === "更新") active.model.setValue("[]");
    if (kind === "取消") token.isCancellationRequested = true;
    if (kind === "解除") active.detach();
    if (kind === "破棄") active.model.dispose();
    workers[1].onmessage?.({ data: response });
    expect(await pending).toBeUndefined();
    active.detach();
  },
);
it("起動失敗時に警告数を成功扱いせず、次の変更で再検査する", () => {
  const { model, update, detach } = start();
  workers[0].onerror?.();
  expect(update).toHaveBeenLastCalledWith("unavailable");
  model.setValue(" ".repeat(512 * 1024 + 1));
  vi.advanceTimersByTime(300);
  expect(update).toHaveBeenLastCalledWith("limit");
  expect(workers).toHaveLength(1);
  model.setValue("{}");
  vi.advanceTimersByTime(300);
  workers[1].onmessage?.({ data: response });
  expect(update).toHaveBeenLastCalledWith(0);
  detach();
});

it("選択先を検査できた本文だけで組み込みの取得失敗を除き、解除で元に戻す", async () => {
  const { model, detach } = start();
  const other = editor.createModel("{}", "json");
  const marker = {
    startLineNumber: 1,
    startColumn: 1,
    endLineNumber: 1,
    endColumn: 2,
    severity: 4,
    message: "unresolved",
    code: "768",
  };
  const syntax = { ...marker, code: "514", message: "syntax" };
  const codes = (target = model) =>
    editor
      .getModelMarkers({ owner: "json", resource: target.uri })
      .map(({ code }) => code);
  editor.setModelMarkers(model, "json", [marker, syntax]);
  editor.setModelMarkers(other, "json", [marker]);
  expect(codes()).toEqual(["768", "514"]);
  workers[0].onmessage?.({ data: reply });
  expect(codes()).toEqual(["514"]);
  editor.setModelMarkers(model, "json", [marker]);
  await vi.advanceTimersByTimeAsync(10);
  expect(codes()).toEqual([]);
  expect(codes(other)).toEqual(["768"]);
  detach();
  expect(codes()).toEqual(["768"]);
});

it.each([
  ["失敗した", "unavailable"],
  ["時間切れになった", "timeout"],
])(
  "補完が%sときはスキーマの警告を消し、組み込みの取得失敗を戻す",
  async (_, status) => {
    const active = start();
    const markers = () =>
      editor.getModelMarkers({ resource: active.model.uri });
    editor.setModelMarkers(active.model, "json", [
      {
        startLineNumber: 1,
        startColumn: 1,
        endLineNumber: 1,
        endColumn: 2,
        severity: 4,
        message: "unresolved",
        code: "768",
      },
    ]);
    workers[0].onmessage?.({ data: reply });
    expect(markers().map(({ message }) => message)).toEqual(["missing"]);

    const completion = complete(active);
    if (status === "timeout") vi.advanceTimersByTime(3000);
    else workers[1].onerror?.();

    expect(await completion).toBeUndefined();
    expect(active.update).toHaveBeenLastCalledWith(status);
    expect(markers().map(({ message }) => message)).toEqual(["unresolved"]);
    active.detach();
  },
);

it("候補を省略したときは一覧を閉じずに追加入力で絞り直せる", async () => {
  const active = start();
  const first = complete(active);
  workers[1].onmessage?.({ data: { ...response, incomplete: true } });
  expect((await first)?.incomplete).toBe(true);
  active.model.setValue('{"reg"}');
  const next = active.provider.provideCompletionItems(
    active.model,
    active.model.getPositionAt(5),
    {
      triggerKind:
        languages.CompletionTriggerKind.TriggerForIncompleteCompletions,
    },
    { isCancellationRequested: false, onCancellationRequested: vi.fn() },
  );
  expect(workers[2].postMessage).toHaveBeenCalledWith(
    expect.objectContaining({ text: '{"reg"}', offset: 5 }),
  );
  active.model.setValue('{"regi"}');
  await vi.advanceTimersByTimeAsync(0);
  expect(workers[3].postMessage).toHaveBeenCalledWith(
    expect.objectContaining({ text: '{"regi"}', offset: 6 }),
  );
  workers[3].onmessage?.({
    data: {
      ...response,
      completions: [{ ...response.completions[0], start: 1, end: 7 }],
    },
  });
  expect((await next)?.suggestions[0]).toMatchObject({
    label: "region",
    range: { startColumn: 2, endColumn: 7 },
  });
  active.detach();
});

it.each(['{"r":1}', '{"sre"}', '{"re"} ', '{"re-"}'])(
  "候補を絞る途中でキーの続き以外に変更があれば候補を破棄する %s",
  async (text) => {
    const active = start();
    active.model.setValue('{"re"}');
    const next = active.provider.provideCompletionItems(
      active.model,
      active.model.getPositionAt(4),
      {
        triggerKind:
          languages.CompletionTriggerKind.TriggerForIncompleteCompletions,
      },
      { isCancellationRequested: false, onCancellationRequested: vi.fn() },
    );
    active.model.setValue(text);
    expect(await next).toBeUndefined();
    active.detach();
  },
);
