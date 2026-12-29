import { editor } from "monaco-editor/editor/editor.api.js";

// Monaco's unchanged-line folding is expensive on large documents. Only
// these comparisons merit retaining a model, and at most one per editor.
// Bound the raw UTF-16 payload, not Monaco's total native or JS heap.
export const FOLDING_LIMIT_UTF16 = 1_000_000;
const RETAINED_TEXT_BYTES = 8 * 1024 * 1024;
const UTF16_UNIT_BYTES = 2;

export type ReviewText = {
  session?: string;
  revisionKey: string;
  before: string;
  after: string;
};

type ComparisonLanguages = { original: string; modified: string };

export class Comparison {
  readonly viewModel: editor.IDiffEditorViewModel;
  readonly original: editor.ITextModel;
  readonly modified: editor.ITextModel;
  readonly snapshot: ReviewText;
  readonly retainable: boolean;
  private readonly languages: ComparisonLanguages;
  constructor(
    view: editor.IStandaloneDiffEditor,
    { session, revisionKey, before, after }: ReviewText,
    languages: ComparisonLanguages,
  ) {
    // Keep only immutable inputs, never React callbacks or review drafts.
    this.snapshot = { session, revisionKey, before, after };
    this.languages = languages;
    const units = before.length + after.length;
    this.retainable =
      units >= FOLDING_LIMIT_UTF16 &&
      units * UTF16_UNIT_BYTES <= RETAINED_TEXT_BYTES;
    this.original = editor.createModel(before, languages.original);
    this.modified = editor.createModel(after, languages.modified);
    this.viewModel = view.createViewModel({
      original: this.original,
      modified: this.modified,
    });
  }

  matches(text: ReviewText, languages: ComparisonLanguages) {
    return (
      this.snapshot.session === text.session &&
      this.snapshot.revisionKey === text.revisionKey &&
      this.languages.original === languages.original &&
      this.languages.modified === languages.modified &&
      this.snapshot.before === text.before &&
      this.snapshot.after === text.after
    );
  }

  dispose() {
    // Cancel the diff worker's requests before releasing its source models.
    this.viewModel.dispose();
    this.original.dispose();
    this.modified.dispose();
  }
}
