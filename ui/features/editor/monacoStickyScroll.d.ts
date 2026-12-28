declare module "monaco-editor/editor/contrib/stickyScroll/browser/stickyScrollController.js" {
  export class StickyScrollController {
    static readonly ID: string;
    focus(): void;
    focusPrevious(): void;
    focusNext(): void;
    goToFocused(): void;
    _disposeFocusStickyScrollStore(): void;
    dispose(): void;
  }
}
