import { useEffect, useRef } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { call } from "./bridge.ts";
import { tr } from "./ja.ts";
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
		const off = window.grove.on((sid, data) => {
			if (sid === id && data !== undefined) term.write(data);
		});
		// xterm can receive keystrokes before the ownership check and PTY spawn finish.
		// Never carry these keystrokes into a later shell after a failed attach.
		let state: "opening" | "ready" | "failed" = "opening";
		let queued = "";
		let disposed = false;
		let epoch = 0;
		function fail(attempt: number, error: unknown) {
			if (disposed || attempt !== epoch || state === "failed") return;
			state = "failed";
			queued = "";
			term.writeln(
				"\r\n" +
					tr(
						"入力を送信できません。ターミナルを開き直してください。",
						"Couldn't send input. Reopen the terminal.",
					) +
					" " +
					String(error).replace(/[\p{Cc}]/gu, " "),
			);
		}
		function input(data: string) {
			const attempt = epoch;
			if (state === "opening") {
				if (queued.length + data.length > 1048576)
					fail(attempt, tr("入力が長すぎます。", "Input too long."));
				else queued += data;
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
			const attempt = epoch;
			if (!shown) {
				shown = true;
				term.focus();
				const { cols, rows } = term;
				void call("terminal", id, cols, rows)
					.then(() => {
						if (disposed || epoch !== attempt || state !== "opening") return;
						state = "ready";
						if (queued) input(queued);
						queued = "";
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
					epoch++;
					state = "opening";
					queued = "";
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
			off();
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
