// Pixel dimensions persisted between sessions. The viewport caps keep room for the editor.
export const sidebar = { initial: 234, min: 180, max: 400, cap: "25vw" };
export const activityPane = { initial: 375, min: 280, max: 680, cap: "36vw" };
export const terminalPane = { initial: 225, min: 110, max: 450, cap: "45vh" };
const grip = "4px";
export function columns(left: number, middle: number) {
  return `min(${left}px,${sidebar.cap}) ${grip} min(${middle}px,${activityPane.cap}) ${grip} 1fr`;
}
