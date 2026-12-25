import { useState, useEffect } from "react";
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
			localStorage.setItem(key, JSON.stringify(value));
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
export function Grip({
	value,
	set,
	min,
	max,
	vertical = false,
	label,
}: {
	value: number;
	set: (v: number) => void;
	min: number;
	max: number;
	vertical?: boolean;
	label?: string;
}) {
	const resize = (v: number) => set(Math.max(min, Math.min(max, v)));
	const name =
		label ??
		(vertical
			? tr("ターミナルの高さ", "Terminal height")
			: min === 180
				? tr("サイドバーの幅", "Sidebar width")
				: tr("履歴の幅", "Activity width"));
	return (
		<hr
			className={vertical ? "grip vertical" : "grip"}
			aria-label={name}
			aria-orientation={vertical ? "horizontal" : "vertical"}
			aria-valuemin={min}
			aria-valuemax={max}
			aria-valuenow={value}
			aria-valuetext={`${value} px`}
			tabIndex={0}
			title={`${name} · ${tr("矢印キーで調整、Shift で微調整", "Use arrows to resize, hold Shift for fine adjustment")}`}
			style={{ touchAction: "none", margin: 0, border: 0 }}
			onKeyDown={(e) => {
				const step = e.shiftKey ? 1 : 12;
				if (e.key === "Home") resize(min);
				else if (e.key === "End") resize(max);
				else if (e.key === (vertical ? "ArrowUp" : "ArrowRight"))
					resize(value + step);
				else if (e.key === (vertical ? "ArrowDown" : "ArrowLeft"))
					resize(value - step);
				else return;
				e.preventDefault();
			}}
			onPointerDown={(e) => {
				if (e.button !== 0) return;
				const start = vertical ? -e.clientY : e.clientX,
					el = e.currentTarget;
				el.setPointerCapture(e.pointerId);
				el.onpointermove = (p) =>
					resize(
						Math.round(value + (vertical ? -p.clientY : p.clientX) - start),
					);
				el.onlostpointercapture = () => {
					el.onpointermove = null;
				};
			}}
		/>
	);
}
export const short = (p: string) => p.split(/[\\/]/).at(-1);
const format = new Intl.DateTimeFormat(english ? "en-GB" : "ja-JP", {
	hour: "2-digit",
	minute: "2-digit",
	second: "2-digit",
	hourCycle: "h23",
});
export const clock = (n: number) => format.format(n);
