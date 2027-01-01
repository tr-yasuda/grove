import { registerJson5Language } from "./json5Language.ts";
import { registerGroovyLanguage } from "./groovyLanguage.ts";
import { registerPostcssLanguage } from "./postcssLanguage.ts";
import {
  javascriptDefaults,
  typescriptDefaults,
} from "monaco-editor/languages/features/typescript/register.js";
import CssWorker from "monaco-editor/language/css/css.worker.js?worker";
import HtmlWorker from "monaco-editor/language/html/html.worker.js?worker";
import JsonWorker from "monaco-editor/language/json/json.worker.js?worker";
import TypeScriptWorker from "./typescript.worker.ts?worker";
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
// FileEditor publishes diagnostics from the worktree project or the Monaco worker.
for (const defaults of [javascriptDefaults, typescriptDefaults])
  defaults.setModeConfiguration({
    ...defaults.modeConfiguration,
    diagnostics: false,
    rename:
      defaults === javascriptDefaults
        ? defaults.modeConfiguration.rename
        : false,
  });
self.MonacoEnvironment = {
  getWorker: (_, label) => {
    switch (label) {
      case "javascript":
      case "typescript":
        return new TypeScriptWorker();
      case "json":
        return new JsonWorker();
      case "html":
      case "razor":
      case "handlebars":
        return new HtmlWorker();
      case "css":
      case "scss":
      case "less":
        return new CssWorker();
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

import { languages } from "monaco-editor/editor/editor.api.js";
registerPostcssLanguage();
registerGroovyLanguage();
registerJson5Language();

// Reviewing two snapshots must not spin up semantic analysis for either one.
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
