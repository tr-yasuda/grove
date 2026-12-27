import { errorWithMessage } from "./errorWithMessage.ts";
import { expect, it } from "vitest";
import { browserSelection } from "./chromium.ts";

it("既定ではPlaywrightのChromiumを使い、CIではインストール済みのChromeを選択する", () => {
  expect(browserSelection()).toEqual({});
  expect(browserSelection(undefined, "chrome")).toEqual({ channel: "chrome" });
  expect(() => browserSelection(undefined, "invalid")).toThrow(
    errorWithMessage(/CHROMIUM_CHANNEL/),
  );
});
it("実行ファイルが明示されたらChromeチャンネルと二重指定しない", () => {
  const executablePath = "/tmp/ブラウザー 検査/chromium";
  expect(browserSelection(executablePath, "chrome")).toEqual({
    executablePath,
  });
});
