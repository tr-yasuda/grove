import { useEffect, useState } from "react";
import { createClock } from "./time.ts";
import { english, tr } from "./ja.ts";

const failed = new Set<string>();
export function usePref<T>(key: string, fallback: T) {
	const [value, set] = useState<T>(() => {
		try {
			return JSON.parse(localStorage.getItem(key) ?? "null") ?? fallback;
		} catch {
			return fallback;
		}
	});
	useEffect(() => {
		try {
			const serialized = JSON.stringify(value);
			if (localStorage.getItem(key) !== serialized) {
				localStorage.setItem(key, serialized);
				// Chromium batches localStorage writes. Ask Electron to flush
				// draft changes and the selection needed to reopen them.
				if (
					key.startsWith("draft") ||
					key === "current" ||
					key === "selected" ||
					key === "editing"
				)
					void window.grove?.flushDraftStorage?.();
			}
			failed.delete(key);
		} catch {
			// A quota error must not unmount Monaco and discard other open work.
			if (failed.has(key)) return;
			failed.add(key);
			window.alert(
				tr(
					"空き容量または権限の問題で、設定や依頼の下書きを保存できません。画面を離れる前に入力内容をコピーしてください。",
					"Couldn't save settings or your prompt. Check storage space and permissions. Copy your text before leaving this view.",
				),
			);
		}
	}, [key, value]);
	return [value, set] as const;
}
export const short = (path: string) => path.split(/[\\/]/).at(-1);
export const clock = createClock(english ? "en-GB" : "ja-JP");
