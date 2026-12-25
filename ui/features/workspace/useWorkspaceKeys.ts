import { useEffect, useEffectEvent } from "react";
import {
	type Action,
	chord,
	isCompositionKey,
	type shortcuts,
} from "../settings/keyboard.ts";

const DOUBLE_SHIFT_WINDOW_MS = 400;
type Options = {
	modal: string;
	bindings: typeof shortcuts;
	action: (command: Action) => void;
	cycleSession: (back: boolean) => void;
	dismiss: () => void;
};
export function useWorkspaceKeys({
	modal,
	bindings,
	action,
	cycleSession,
	dismiss,
}: Options) {
	const cycle = useEffectEvent(cycleSession);
	const close = useEffectEvent(dismiss);
	const runCommand = useEffectEvent(action);
	useEffect(() => {
		let previousShiftAt = Number.NEGATIVE_INFINITY,
			shiftOnly = false;
		function clearShiftPair() {
			shiftOnly = false;
			previousShiftAt = Number.NEGATIVE_INFINITY;
		}
		function captureNavigation(event: KeyboardEvent) {
			if (isCompositionKey(event) || modal) {
				clearShiftPair();
				return;
			}
			if (event.key !== "Shift") clearShiftPair();
			else if (!event.repeat)
				shiftOnly = !event.ctrlKey && !event.altKey && !event.metaKey;
			if (event.repeat) return;
			if (event.ctrlKey && event.key === "Tab") {
				event.preventDefault();
				event.stopPropagation();
				cycle(event.shiftKey);
				return;
			}
			if (event.key !== "F6" || event.ctrlKey || event.metaKey || event.altKey)
				return;
			event.preventDefault();
			event.stopPropagation();
			const paneSelectors = [
				".sessions",
				".tree",
				".activity",
				".work .canvas",
				".work .xterm",
			];
			const focusedIndex = paneSelectors.findIndex((selector) =>
				document.activeElement?.closest(selector),
			);
			const startIndex = focusedIndex < 0 && event.shiftKey ? 0 : focusedIndex;
			for (let offset = 1; offset <= paneSelectors.length; offset++) {
				const index =
					(startIndex +
						(event.shiftKey ? -offset : offset) +
						paneSelectors.length) %
					paneSelectors.length;
				const visiblePane = Array.from(
					document.querySelectorAll(paneSelectors[index]),
				).find((pane) => pane.getClientRects().length);
				if (!visiblePane) continue;
				const field =
					visiblePane.querySelector<HTMLElement>(
						"#prompt, .selected, textarea",
					) ??
					visiblePane.querySelector<HTMLElement>(
						'button:not(:disabled),[tabindex="0"]',
					);
				if (field) {
					field.focus();
					return;
				}
			}
		}
		function handleKeyDown(event: KeyboardEvent) {
			if (isCompositionKey(event) || event.repeat || event.defaultPrevented)
				return;
			if (event.key === "Escape") {
				close();
				return;
			}
			if (event.key === "Shift") {
				// Shift is tracked during capture, including events consumed by Monaco.
				return;
			}
			clearShiftPair();
			if (modal) return;
			const pressedChord = chord(event);
			const command = (Object.keys(bindings) as Action[]).find(
				(candidate) => bindings[candidate] === pressedChord,
			);
			if (command) {
				event.preventDefault();
				runCommand(command);
			}
		}
		function handleKeyUp(event: KeyboardEvent) {
			if (isCompositionKey(event)) {
				clearShiftPair();
				return;
			}
			if (event.key === "Shift" && shiftOnly && !modal) {
				// Use input timestamps even if a busy renderer delivers keyups late.
				const releasedAt = event.timeStamp;
				if (
					releasedAt >= previousShiftAt &&
					releasedAt - previousShiftAt < DOUBLE_SHIFT_WINDOW_MS
				)
					runCommand("Search everywhere");
				previousShiftAt = releasedAt;
				shiftOnly = false;
			}
		}
		window.addEventListener("blur", clearShiftPair);
		window.addEventListener("keydown", captureNavigation, true);
		window.addEventListener("keydown", handleKeyDown);
		window.addEventListener("keyup", handleKeyUp, true);
		return () => {
			window.removeEventListener("blur", clearShiftPair);
			window.removeEventListener("keydown", captureNavigation, true);
			window.removeEventListener("keydown", handleKeyDown);
			window.removeEventListener("keyup", handleKeyUp, true);
		};
	}, [modal, bindings]);
}
