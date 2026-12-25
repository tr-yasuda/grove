import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import { useEffect, useRef } from "react";
import "@xterm/xterm/css/xterm.css";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";

// Cap pastes waiting for a PTY to attach.
const MAX_BUFFERED_INPUT_UTF16 = 1_048_576;

Terminal.strings.promptLabel = tr("ターミナル入力", "Terminal input");
Terminal.strings.tooMuchOutput = tr(
  "出力が多いため読み上げを停止しました。",
  "Too much output to announce.",
);
export default function Shell({ id }: { id: string }) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const term = new Terminal({
      fontSize: 13,
      fontFamily: "monospace",
      theme: {
        background: "#101312",
        foreground: "#d8dedb",
        cursor: "#58c794",
      },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
    term.focus();
    let consumer = crypto.randomUUID();
    const unsubscribe = window.grove.on((sid, data, drainToken) => {
      if (sid !== id || data === undefined) return;
      if (!drainToken) term.write(data);
      else
        term.write(data, () => {
          if (disposed) return;
          void call("terminalDrained", id, drainToken).catch((error) => {
            if (disposed) return;
            // The PTY can still be paused on this token even if visibility
            // changed while the acknowledgement was in flight. Reattach as
            // a fresh consumer next time, leaving normal toggles untouched.
            consumer = crypto.randomUUID();
            if (shown) fail(attachGeneration, error, true);
          });
        });
    });
    // xterm can receive keystrokes before the ownership check and PTY spawn finish.
    // Never carry these keystrokes into a later shell after a failed attach.
    let state: "opening" | "ready" | "failed" = "opening";
    let queuedInput = "";
    let disposed = false;
    let attachGeneration = 0;
    function fail(attempt: number, error: unknown, outputStalled = false) {
      if (disposed || attempt !== attachGeneration || state === "failed")
        return;
      state = "failed";
      queuedInput = "";
      term.writeln(
        "\r\n" +
          (outputStalled
            ? tr(
                "出力の受信に失敗しました。ターミナルを開き直してください。",
                "Couldn't receive output. Reopen the terminal.",
              )
            : tr(
                "入力を送信できません。ターミナルを開き直してください。",
                "Couldn't send input. Reopen the terminal.",
              )) +
          " " +
          String(error).replace(/[\p{Cc}]/gu, " "),
      );
    }
    function input(data: string) {
      const attempt = attachGeneration;
      if (state === "opening") {
        if (queuedInput.length + data.length > MAX_BUFFERED_INPUT_UTF16)
          fail(attempt, tr("入力が長すぎます。", "Input too long."));
        else queuedInput += data;
      } else if (state === "ready") {
        void call("input", id, data).catch((error) => fail(attempt, error));
      }
    }
    term.onData(input);
    let frame = 0;
    let shown = false;
    function resize() {
      if (!el?.clientWidth || !el.clientHeight || disposed) return;
      fit.fit();
      const attempt = attachGeneration;
      if (!shown) {
        shown = true;
        term.focus();
        const { cols, rows } = term;
        void call("terminal", id, cols, rows, false, consumer)
          .then(() => {
            if (disposed || attachGeneration !== attempt || state !== "opening")
              return;
            state = "ready";
            if (queuedInput) input(queuedInput);
            queuedInput = "";
            if (cols !== term.cols || rows !== term.rows) resize();
          })
          .catch((error) => fail(attempt, error));
      } else if (state === "ready") {
        void call("terminal", id, term.cols, term.rows, true).catch((error) =>
          fail(attempt, error),
        );
      }
    }
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      if (!el.clientWidth || !el.clientHeight) {
        if (shown) {
          attachGeneration++;
          state = "opening";
          queuedInput = "";
          shown = false;
        }
        return;
      }
      frame = requestAnimationFrame(resize);
    });
    observer.observe(el);
    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      unsubscribe();
      observer.disconnect();
      term.dispose();
    };
  }, [id]);
  return (
    <section
      aria-label={tr("ターミナル", "Terminal")}
      ref={ref}
      style={{ height: "100%", padding: 6 }}
    />
  );
}
