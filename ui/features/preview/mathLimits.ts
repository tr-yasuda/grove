// Match the amount of input accepted by a live Markdown preview and leave room
// in a batch for other equations when one equation is large.
export const MAX_MATH_FORMULAS = 128;
export const MAX_MATH_FORMULA_SOURCE_CODE_UNITS = 4_096;
export const MAX_MATH_SOURCE_CODE_UNITS = 32_768;

// The source remains readable while a preview refresh waits for a whole batch.
export const MATH_RENDER_TIMEOUT_MS = 3_000;

export type MathFormula = { tex: string; display: boolean };

export function isMathFormula(value: unknown): value is MathFormula {
  return (
    typeof value === "object" &&
    value !== null &&
    "tex" in value &&
    typeof value.tex === "string" &&
    value.tex.length <= MAX_MATH_FORMULA_SOURCE_CODE_UNITS &&
    "display" in value &&
    typeof value.display === "boolean"
  );
}

export function isBoundedMathRequest(data: unknown): data is MathFormula[] {
  if (!Array.isArray(data) || data.length > MAX_MATH_FORMULAS) return false;
  let sourceCodeUnits = 0;
  for (const formula of data) {
    if (!isMathFormula(formula)) return false;
    sourceCodeUnits += formula.tex.length;
    if (sourceCodeUnits > MAX_MATH_SOURCE_CODE_UNITS) return false;
  }
  return true;
}

// The renderer parses the returned markup on the UI thread. Limit both UTF-16
// text and element count because compact MathML can still create many nodes.
export const MAX_MATH_FORMULA_MARKUP_CODE_UNITS = 32_768;
export const MAX_MATH_MARKUP_CODE_UNITS = 262_144;
export const MAX_MATH_FORMULA_ELEMENTS = 1_024;
export const MAX_MATH_ELEMENTS = 8_192;

// Enough for local abbreviations and sized delimiters without allowing a
// long macro expansion or unusually large individual spaces and boxes.
export const MAX_MATH_MACRO_EXPANSIONS = 256;
export const MAX_MATH_SIZE_EM = 10;

export function createMathMarkupBudget() {
  let remainingCodeUnits = MAX_MATH_MARKUP_CODE_UNITS;
  let remainingElements = MAX_MATH_ELEMENTS;

  return {
    take(markup: unknown): markup is string {
      if (
        typeof markup !== "string" ||
        markup.length >
          Math.min(remainingCodeUnits, MAX_MATH_FORMULA_MARKUP_CODE_UNITS) ||
        !markup.startsWith("<math ") ||
        !markup.endsWith("</math>")
      ) {
        return false;
      }

      const maxElements = Math.min(
        remainingElements,
        MAX_MATH_FORMULA_ELEMENTS,
      );
      let elements = 0;
      for (
        let index = markup.indexOf("<");
        index >= 0;
        index = markup.indexOf("<", index + 1)
      ) {
        if (markup[index + 1] === "/") continue;
        elements++;
        if (elements > maxElements) return false;
      }

      // KaTeX maxSize caps positive dimensions but does not cap negative ones.
      for (const [, dimension] of markup.matchAll(
        / (?:width|height|depth|lspace|voffset|rowspacing)="([^"]+)em"/g,
      )) {
        const em = Number(dimension);
        if (!Number.isFinite(em) || Math.abs(em) > MAX_MATH_SIZE_EM)
          return false;
      }

      remainingCodeUnits -= markup.length;
      remainingElements -= elements;
      return true;
    },
  };
}
