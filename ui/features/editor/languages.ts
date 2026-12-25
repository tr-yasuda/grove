import EditorWorker from "monaco-editor/editor/editor.worker.js?worker";
import "monaco-editor/language/typescript/monaco.contribution.js";
import "monaco-editor/language/json/monaco.contribution.js";
import "monaco-editor/language/html/monaco.contribution.js";
import "monaco-editor/language/css/monaco.contribution.js";
import "monaco-editor/editor/contrib/suggest/browser/suggestController.js";
import "monaco-editor/editor/contrib/format/browser/formatActions.js";
import "monaco-editor/editor/contrib/hover/browser/hoverContribution.js";
import "monaco-editor/editor/contrib/rename/browser/rename.js";
import "monaco-editor/editor/contrib/gotoSymbol/browser/goToCommands.js";
import "monaco-editor/editor/contrib/parameterHints/browser/parameterHints.js";
import "monaco-editor/editor/contrib/folding/browser/folding.js";
import "monaco-editor/editor/contrib/gotoError/browser/gotoError.js";
import "monaco-editor/editor/contrib/snippet/browser/snippetController2.js";
import "monaco-editor/editor/contrib/wordHighlighter/browser/wordHighlighter.js";
self.MonacoEnvironment = {
  getWorker: (_, label) => {
    switch (label) {
      case "javascript":
      case "typescript":
        return new Worker("./workers/typescript.js");
      case "json":
        return new Worker("./workers/json.js");
      case "html":
      case "razor":
      case "handlebars":
        return new Worker("./workers/html.js");
      case "css":
      case "scss":
      case "less":
        return new Worker("./workers/css.js");
      default:
        return new EditorWorker();
    }
  },
};
import "monaco-editor/editor/contrib/codelens/browser/codeLensCache.js";
import "monaco-editor/editor/contrib/documentSymbols/browser/outlineModel.js";
import "monaco-editor/editor/common/services/treeViewsDndService.js";
import "monaco-editor/editor/contrib/contextmenu/browser/contextmenu.js";
import "monaco-editor/editor/standalone/browser/quickAccess/standaloneGotoLineQuickAccess.js";
import "monaco-editor/editor/standalone/browser/quickAccess/standaloneGotoSymbolQuickAccess.js";
import "monaco-editor/editor/standalone/browser/quickAccess/standaloneCommandsQuickAccess.js";

// Reviewing two snapshots must not spin up semantic analysis for either one.
import { languages } from "monaco-editor/editor/editor.api.js";
for (const id of ["grove-ts", "grove-js"]) {
  languages.register({ id });
  languages.registerTokensProviderFactory(id, {
    create: async () =>
      id === "grove-ts"
        ? (
            await import("monaco-editor/languages/definitions/typescript/typescript.js")
          ).language
        : (
            await import("monaco-editor/languages/definitions/javascript/javascript.js")
          ).language,
  });
}
export function reviewLanguage(id: string) {
  if (id === "typescript") return "grove-ts";
  if (id === "javascript" || id === "json") return "grove-js";
  return id;
}
