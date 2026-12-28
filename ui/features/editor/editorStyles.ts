// Shared by the editable buffer and read-only diff. The host must shrink in both
// directions so Monaco can measure the remaining space after panels open.
export const editorFrame =
  "grove-code flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-[#121514] text-[12px] text-[#a8b6ae]";
export const editorHost =
  "gc-host relative min-h-0 min-w-0 flex-1 overflow-hidden";
export const editorToolbar =
  "gc-bar flex h-[34px] min-h-[34px] flex-none items-center gap-[5px] overflow-x-auto whitespace-nowrap border-0 border-b border-solid border-grove-line px-[9px] [&>button]:shrink-0";
// Reserve at most four 25px rows, three 5px gaps, 8px padding and a 1px border.
export const fileEditorToolbar = `${editorToolbar} @container h-auto! max-h-[124px] flex-wrap content-start overflow-y-auto py-[4px]`;
export const editorAction =
  "inline-flex h-[25px] items-center gap-[6px] rounded-[4px] px-[5px] py-0 text-[#c3d2cb] enabled:hover:bg-[#29342e] enabled:hover:text-white disabled:opacity-55";
export const editorError =
  "gc-error wrap-anywhere px-[12px] py-[6px] text-[#ffaaa2]";
export const editorPanel =
  "max-h-[40%] overflow-auto wrap-anywhere border-0 border-t border-solid border-[#3c4d45] bg-[#141b18] px-[14px] py-[9px]";
