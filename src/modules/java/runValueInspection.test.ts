import { assert, test, vi } from "vitest";
import {
  JavaValueRequests,
  decodeJavaDebugValue,
} from "./runValueInspection.ts";

const field = (name: string, value: string, reference = "-", owner = "") =>
  [name, value]
    .map((text) => Buffer.from(text).toString("base64"))
    .concat(reference, Buffer.from(owner).toString("base64"));

test("Grove が読み取ったフィールドの名前・値・所属クラスを復元する", () => {
  assert.deepEqual(
    decodeJavaDebugValue(field("値", "abc\t\n日本語", "4", "反復")),
    {
      name: "値",
      value: "abc\t\n日本語",
      declaringType: "反復",
      reference: 4,
    },
  );
  assert.deepEqual(decodeJavaDebugValue(field("[24]", "Order @256", "limit")), {
    name: "[24]",
    value: "Order @256",
    referenceLimited: true,
  });
});

test("古い要求の応答を捨てて、現在の要求の応答だけを読み取る", async () => {
  const requests = new JavaValueRequests(() =>
    assert.fail("読み取り待ちが時間切れになりました"),
  );
  const send = vi.fn(() => true);
  const previous = requests.inspect(send, 7, 0);
  assert.deepEqual(await requests.inspect(send, 3, 0), { kind: "busy" });
  requests.close();
  assert.deepEqual(await previous, { kind: "stale" });

  const current = requests.inspect(send, 7, 24);
  assert.deepEqual(send.mock.calls, [
    ["inspect\t1\t7\t0"],
    ["inspect\t2\t7\t24"],
  ]);
  requests.reply(["1", "-", ...field("[0]", "古い値")]);
  requests.reply(["2", "-", ...field("[24]", "新しい値")], true);
  assert.deepEqual(await current, {
    kind: "values",
    values: [{ name: "[24]", value: "新しい値" }],
    listElements: true,
  });
});

test("再開要求の後も応答のない展開を監視し、時間切れの処理を呼ぶ", async () => {
  vi.useFakeTimers();
  try {
    const timedOut = vi.fn();
    const requests = new JavaValueRequests(timedOut);
    const send = vi.fn(() => true);
    const slow = requests.inspect(send, 1, 0);
    requests.resume();
    assert.deepEqual(await slow, { kind: "stale" });
    assert.deepEqual(await requests.inspect(send, 1, 0), { kind: "busy" });
    await vi.advanceTimersByTimeAsync(3000);
    assert.equal(timedOut.mock.calls.length, 1);
    requests.reply(["1", "-", ...field("[0]", "時間切れの値")]);
  } finally {
    vi.useRealTimers();
  }
});

test("再開要求後もヘルパーの応答が届けば実行の終了を要求しない", async () => {
  vi.useFakeTimers();
  try {
    const timedOut = vi.fn();
    const requests = new JavaValueRequests(timedOut);
    const waiting = requests.inspect(() => true, 1, 0);
    requests.resume();
    requests.reply(["1", "-", ...field("[0]", "再開した停止の値")]);
    await vi.advanceTimersByTimeAsync(3000);
    assert.equal(timedOut.mock.calls.length, 0);
    assert.deepEqual(await waiting, { kind: "stale" });
  } finally {
    vi.useRealTimers();
  }
});

test("ヘルパーへ送信できないときは停止と値の照合をやり直す", async () => {
  const requests = new JavaValueRequests(() =>
    assert.fail("読み取り待ちが時間切れになりました"),
  );
  assert.deepEqual(await requests.inspect(() => false, 1, 0), {
    kind: "stale",
  });
  const ready = requests.inspect(() => true, 1, 0);
  requests.reply(["2", "-"]);
  assert.deepEqual(await ready, { kind: "values", values: [] });
});

test("展開した配列要素だけから、次に読める範囲を確かめる", async () => {
  const requests = new JavaValueRequests(() =>
    assert.fail("読み取り待ちが時間切れになりました"),
  );
  const page = requests.inspect(() => true, 1, 24);
  const values = Array.from({ length: 24 }, (_, index) => ({
    name: `[${index + 24}]`,
    value: "1",
  }));
  requests.reply([
    "1",
    "48",
    ...values.flatMap(({ name, value }) => field(name, value)),
  ]);
  assert.deepEqual(await page, {
    kind: "values",
    values,
    nextOffset: 48,
  });
});

test.each([
  ["取得不可", ["unavailable"]],
  ["状態なし", [""]],
  ["行の列不足", ["-", "a"]],
  [
    "行数超過",
    ["-", ...Array.from({ length: 25 }, () => field("[0]", "1")).flat()],
  ],
  ["名前なし", ["-", ...field("", "1")]],
  ["範囲外の参照", ["-", ...field("[0]", "1", "1025")]],
  ["次の位置が範囲外", ["2147483648", ...field("[0]", "1")]],
  [
    "次の位置が一致しない",
    ["25", ...Array.from({ length: 24 }, () => field("[0]", "1")).flat()],
  ],
  ["件数が足りない", ["24", ...field("[0]", "1")]],
])("不完全な展開応答を表示しない（%s）", async (_condition, fields) => {
  const requests = new JavaValueRequests(() =>
    assert.fail("読み取り待ちが時間切れになりました"),
  );
  const result = requests.inspect(() => true, 1, 0);
  requests.reply(["1", ...fields]);
  assert.deepEqual(await result, { kind: "unavailable" });
});
