import type {
  MarkedExtension,
  Token,
  TokenizerExtension,
  Tokens,
} from "marked";

const markdownMath = Symbol("markdownMath");

type MathToken = (Tokens.Code | Tokens.Codespan) & {
  [markdownMath]: { tex: string; display: boolean };
};

type MathSpan = {
  start: number;
  end: number;
  raw: string;
  tex: string;
};

type MathRun = {
  source: string;
  spans: Iterator<MathSpan, undefined>;
  next?: MathSpan;
};

export function isMarkdownMath(token: Token): token is MathToken {
  return markdownMath in token;
}

export function mathTokenSource(token: MathToken) {
  return { ...token[markdownMath], raw: token.text };
}

function* inlineMathSpans(
  source: string,
  masked = source,
): Generator<MathSpan, undefined> {
  let open: number | undefined;
  for (const match of source.matchAll(
    /\\[\\$]|\$+|\n|<(?:code|kbd|pre|script)(?=[\s>])/gi,
  )) {
    const delimiter = match[0];
    const index = match.index;
    if (delimiter[0] === "<") {
      if (masked[index] === "[") open = undefined;
      continue;
    }
    if (
      delimiter.startsWith("\\") ||
      (delimiter[0] === "$" && masked[index] !== "$")
    )
      continue;
    if (delimiter !== "$") {
      open = undefined;
      continue;
    }
    const previous = source[index - 1] ?? "";
    const following = source[index + 1] ?? "";
    if (open !== undefined && !/\s/.test(previous) && !/\d/.test(following)) {
      yield {
        start: open,
        end: index + 1,
        raw: source.slice(open, index + 1),
        tex: source.slice(open + 1, index),
      };
    }
    open =
      previous !== "$" &&
      following &&
      !/\s/.test(following) &&
      !/^\d+(?:[.,]\d+)*(?:[、。，！？\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|<\/)/u.test(
        source.slice(index + 1),
      )
        ? index
        : undefined;
  }
}

function maskMarkdownMath(source: string) {
  const parts: string[] = [];
  let next = 0;
  for (const span of inlineMathSpans(source)) {
    if (span.start < next) continue;
    // Marked aligns the masked source to the original by its UTF-16 length.
    parts.push(
      source.slice(next, span.start + 1),
      "a".repeat(span.tex.length),
      "$",
    );
    next = span.end;
  }
  return parts.length ? parts.join("") + source.slice(next) : source;
}

function* displayMathSpans(source: string): Generator<MathSpan, undefined> {
  const markers = source.matchAll(/^ {0,3}\$\$[ \t]*(?:\n|$)/gm);
  let closing = markers.next().value;
  for (const line of source.matchAll(/^ {0,3}\$\$(?!\$)[^\n]*(?:\n|$)/gm)) {
    const start = line.index;
    const offset = line[0].indexOf("$$");
    const body = line[0].slice(offset + 2).trimEnd();
    if (body) {
      if (!/(?:^|[^$\\])(?:\\\\)*\$\$$/.test(body)) continue;
      const tex = body.slice(0, -2).trim();
      if (tex)
        yield {
          start,
          end: start + line[0].length,
          raw: line[0].trim(),
          tex,
        };
      continue;
    }
    while (closing && closing.index <= start) closing = markers.next().value;
    if (!closing) return;
    const bodyStart = start + line[0].length;
    const bodyLines = source.slice(bodyStart, closing.index);
    // A dollar pair inside a fenced code example cannot close a preceding equation.
    if (/^ {0,3}(?:```|~~~)/m.test(bodyLines)) continue;
    const tex = bodyLines.trim();
    if (tex)
      yield {
        start,
        end: closing.index + closing[0].length,
        raw: source
          .slice(start + offset, closing.index + closing[0].length)
          .trimEnd(),
        tex,
      };
  }
}

function mathTokenizer(
  level: "inline" | "block",
  scan: (source: string) => Iterator<MathSpan, undefined>,
): TokenizerExtension {
  const runs = new WeakMap<Token[], MathRun>();
  let rootTokens: Token[] | undefined;
  let activeRun: MathRun | undefined;
  let currentLength = 0;

  function spanAtOrAfter(run: MathRun, offset: number) {
    while (run.next && run.next.start < offset)
      run.next = run.spans.next().value;
    return run.next;
  }

  return {
    name:
      level === "block"
        ? "groveMarkdownDisplayMath"
        : "groveMarkdownInlineMath",
    level,
    start(source) {
      if (level === "inline" && this.lexer.state.inRawBlock) return;
      // Marked calls start with the current remainder minus its first character.
      if (!activeRun || source.length + 1 !== currentLength)
        return scan(source).next().value?.start;
      const offset = activeRun.source.length - source.length;
      const span = spanAtOrAfter(activeRun, offset);
      return span === undefined ? undefined : span.start - offset;
    },
    tokenizer(source, tokens) {
      // Marked can reuse a nested block token array for a new source after a lazy quote continuation.
      rootTokens ??= tokens;
      let run = runs.get(tokens);
      if (
        !run ||
        (level === "block" &&
          tokens !== rootTokens &&
          !run.source.endsWith(source))
      ) {
        const spans = scan(source);
        run = { source, spans, next: spans.next().value };
        runs.set(tokens, run);
      }
      activeRun = run;
      currentLength = source.length;
      if (level === "inline" && this.lexer.state.inRawBlock) return;
      const offset = run.source.length - currentLength;
      const span = spanAtOrAfter(run, offset);
      if (span?.start !== offset) return;
      // Marked preserves codespan text verbatim when projecting headings and image alt text.
      return {
        type: level === "block" ? "code" : "codespan",
        raw: source.slice(0, span.end - offset),
        text: span.raw,
        [markdownMath]: { tex: span.tex, display: level === "block" },
      } satisfies MathToken;
    },
  };
}

export function markdownMathExtension(): MarkedExtension {
  let maskedInlineSource = "";
  return {
    hooks: {
      emStrongMask(source) {
        // Marked has already hidden escapes, code spans and HTML tags before this hook.
        maskedInlineSource = source;
        return maskMarkdownMath(source);
      },
    },
    extensions: [
      mathTokenizer("inline", (source) =>
        inlineMathSpans(
          source,
          source.length === maskedInlineSource.length
            ? maskedInlineSource
            : source,
        ),
      ),
      mathTokenizer("block", displayMathSpans),
    ],
  };
}
