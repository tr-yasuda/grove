import { languages } from "monaco-editor/editor/editor.api.js";
import { groovyTokens } from "./groovyTokens.ts";

export function registerGroovyLanguage() {
  const id = "groovy";
  languages.register({
    id,
    extensions: [".groovy", ".gradle"],
    aliases: ["Groovy"],
  });
  languages.setTokensProvider(id, groovyTokens);
}
