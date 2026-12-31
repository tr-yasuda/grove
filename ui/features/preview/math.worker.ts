import katex from "katex";
import {
  createMathMarkupBudget,
  isBoundedMathRequest,
  MAX_MATH_MACRO_EXPANSIONS,
  MAX_MATH_SIZE_EM,
} from "./mathLimits.ts";

// KaTeX's TeX diagnostics (such as \show) can log the entire source.
self.console.log = self.console.error = self.console.warn = () => undefined;

self.onmessage = ({ data }: MessageEvent<unknown>) => {
  if (!isBoundedMathRequest(data)) {
    self.postMessage(null);
    return;
  }
  const budget = createMathMarkupBudget();
  const mathml = data.map(({ tex, display }) => {
    try {
      const rendered = katex.renderToString(tex, {
        displayMode: display,
        output: "mathml",
        trust: false,
        errorColor: "",
        macros: Object.create(null),
        maxExpand: MAX_MATH_MACRO_EXPANSIONS,
        maxSize: MAX_MATH_SIZE_EM,
        strict: "ignore",
      });
      // KaTeX formats denied commands with errorColor even with throwOnError.
      if (rendered.includes('mathcolor=""')) return null;
      const markup = rendered.slice(
        rendered.indexOf("<math"),
        rendered.lastIndexOf("</math>") + "</math>".length,
      );
      return budget.take(markup) ? markup : null;
    } catch {
      return null;
    }
  });
  self.postMessage(mathml);
};
