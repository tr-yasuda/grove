import { codeLanguage, codeSpans } from "./markdownCodeTokens.ts";
import { highlightMarkdownCode } from "./markdownCodeHighlights.ts";

// 自動更新のたびに同期解析する量と、描画中に保持する範囲の数を制限する。
// 上限を超えた例も元のテキストのまま表示する。
const maxFences = 48;
const maxTotalCharacters = 32768;
const maxLineCharacters = 2048;
const maxHighlightRanges = 4096;

type CodeFence = { node: Text; language: string };
export function markdownCodeFences(marker: string) {
  const languages = new Map<string, string>();
  function tag(html: string, info: string) {
    if (!info || languages.size >= maxFences) return html;
    const language = codeLanguage(info);
    if (!language) return html;
    const id = marker + "-code-" + languages.size;
    languages.set(id, language);
    return html.replace(
      /^<pre><code(?=[ >])/,
      '<pre><code data-grove-code="' + id + '"',
    );
  }
  function collect(container: HTMLElement) {
    const fences: CodeFence[] = [];
    let remaining = maxTotalCharacters;
    for (const code of container.querySelectorAll<HTMLElement>(
      "pre > code[data-grove-code]",
    )) {
      const language = languages.get(code.dataset.groveCode ?? "");
      code.removeAttribute("data-grove-code");
      const node = code.firstChild;
      if (
        !language ||
        !(node instanceof Text) ||
        node.nextSibling ||
        node.length > remaining ||
        node.data.split("\n").some((line) => line.length > maxLineCharacters)
      )
        continue;
      remaining -= node.length;
      fences.push({ node, language });
    }
    return fences;
  }
  return { tag, collect };
}

export function displayCodeColors(fences: CodeFence[]) {
  const controller = new AbortController();
  const { signal } = controller;
  const clear: Array<() => void> = [];
  async function paint() {
    let remaining = maxHighlightRanges;
    for (const { node, language } of fences) {
      if (signal.aborted || !remaining) return;
      const text = node.data;
      try {
        const spans = await codeSpans(text, language, remaining, signal);
        if (signal.aborted) return;
        if (!spans.length || node.data !== text || !node.isConnected) continue;
        clear.push(highlightMarkdownCode(node, spans));
        remaining -= spans.length;
      } catch {
        // 言語定義の読込失敗で他の言語や原稿の表示を止めない。
        continue;
      }
    }
  }
  if (
    fences.length &&
    typeof Highlight === "function" &&
    typeof StaticRange === "function" &&
    globalThis.CSS?.highlights
  )
    void paint();
  return () => {
    controller.abort();
    for (const release of clear) release();
  };
}
