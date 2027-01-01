export const compareGitCommits = "Compare Git commits";
export const compareFoldersCommand = "Compare folders";
export const compareBinaryCommand = "Compare binary files";
export const compareTextsCommand = "Compare texts";
export const reviewPractice = "Practice reviewing changes";
export const createSpringProject = "Create with Spring Initializr";
export const importWordCommand = "Import Word as Markdown";
export const createFlywaySql = "Create Flyway SQL";
export const goToFile = "Go to File";
export const nearbyFiles = "Open nearby files";
export const runningProgramsCommand = "Run and debug";
export const scratchNotes = "Scratch notes";

export const shortcuts = {
  "Run tasks": "Ctrl+Shift+F10",
  [runningProgramsCommand]: "",
  "Spring cron preview": "",
  [importWordCommand]: "",
  [createFlywaySql]: "",
  [createSpringProject]: "",
  "Inspect Docker Compose configuration": "",
  "Docker Compose services": "",
  "Kubernetes Pod": "",
  "Open JFR recording": "",
  "Search everywhere": "Ctrl+K",
  [goToFile]: "",
  "Find in worktree": "",
  "Open Next.js file routes": "",
  "Recent locations": "",
  [nearbyFiles]: "",
  "TODO & FIXME": "",
  Commands: "Ctrl+Shift+P",
  "New session": "Ctrl+Alt+N",
  "Refresh changes": "Ctrl+Alt+R",
  "Toggle terminal": "Ctrl+`",
  Files: "Ctrl+Alt+F",
  Review: "Ctrl+Alt+D",
  [compareGitCommits]: "",
  [compareFoldersCommand]: "",
  [compareBinaryCommand]: "",
  [compareTextsCommand]: "",
  [scratchNotes]: "",
  [reviewPractice]: "",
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

export function editorCommand(binding: string) {
  if (binding === "Ctrl+S") return "save";
  if (binding === "Alt+C") return "comment";
  return undefined;
}

export function restoreBindings(saved: Partial<typeof shortcuts> | null) {
  const bindings = { ...shortcuts };
  const actions = Object.keys(shortcuts) as Action[];
  for (const action of actions) {
    const binding = saved?.[action];
    if (
      typeof binding === "string" &&
      (binding.startsWith("Ctrl+") || binding.startsWith("Alt+")) &&
      !editorCommand(binding) &&
      !binding.endsWith("+Tab")
    )
      bindings[action] = binding;
  }
  // Restoring one default can displace a custom binding, including chains.
  // Each pass restores at least one more default or terminates.
  let changed;
  do {
    changed = false;
    for (const action of actions) {
      if (
        bindings[action] !== shortcuts[action] &&
        actions.some(
          (other) => other !== action && bindings[other] === bindings[action],
        )
      ) {
        bindings[action] = shortcuts[action];
        changed = true;
      }
    }
  } while (changed);
  return bindings;
}
