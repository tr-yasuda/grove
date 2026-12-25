export const shortcuts = {
	"Run tasks": "Ctrl+Shift+F10",
	"Search everywhere": "Ctrl+K",
	Commands: "Ctrl+Shift+P",
	"New session": "Ctrl+Alt+N",
	"Refresh changes": "Ctrl+Alt+R",
	"Toggle terminal": "Ctrl+`",
	Files: "Ctrl+Alt+F",
	Review: "Ctrl+Alt+D",
	"Focus prompt": "Ctrl+Enter",
	"Key bindings": "Ctrl+Alt+K",
};
export type Action = keyof typeof shortcuts;
export function chord(keyEvent: KeyboardEvent) {
	return [
		keyEvent.metaKey || keyEvent.ctrlKey ? "Ctrl" : "",
		keyEvent.altKey ? "Alt" : "",
		keyEvent.shiftKey ? "Shift" : "",
		keyEvent.key.length === 1 ? keyEvent.key.toUpperCase() : keyEvent.key,
	]
		.filter(Boolean)
		.join("+");
}

// Some IMEs clear isComposing on the keystroke that commits a candidate.
const IME_PROCESS_KEY = 229;
export function isCompositionKey(event: KeyboardEvent) {
	return (
		event.isComposing ||
		event.keyCode === IME_PROCESS_KEY ||
		event.getModifierState("AltGraph") ||
		["Dead", "Process", "Unidentified", "AltGraph"].includes(event.key)
	);
}
