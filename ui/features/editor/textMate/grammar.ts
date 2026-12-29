import { XMLValidator } from "fast-xml-parser";
import textMate, { type IOnigLib, type IRawGrammar } from "vscode-textmate";
import { validateIncludes } from "./grammarReferences.ts";
import type { TextMateBundleSource } from "../../../../src/modules/textMate/bundle.ts";
import {
  MAX_TEXT_MATE_SOURCE_UTF16,
  textMateScopeName,
  textMateSuffix,
  type TextMateBinding,
  type TextMateSpan,
} from "./protocol.ts";

const plistDoctype =
  /<!DOCTYPE\s+plist\s+PUBLIC\s+["']-\/\/Apple(?: Computer)?\/\/DTD PLIST 1\.0\/\/EN["']\s+["']https?:\/\/www\.apple\.com\/DTDs\/PropertyList-1\.0\.dtd["']\s*>/;
const MAX_RULE_DEPTH = 64;
const MAX_GRAMMAR_RULES = 16_384;
const MAX_CAPTURE_INDEX = 1_024;
const MAX_SPANS = 20_000;
const MAX_LINES = 10_000;
const MAX_LINE_UTF16 = 16_384;
const LINE_BUDGET_MS = 40;

function invalidGrammar(): never {
  throw Error("無効な TextMate 文法です。");
}

function rawGrammar(source: string): IRawGrammar {
  const content = source.trim();
  if (content.startsWith("{"))
    return textMate.parseRawGrammar(content, "grammar.json");
  const xml = content.replace(plistDoctype, "");
  if (
    /<!DOCTYPE|<!ENTITY/.test(xml) ||
    !/<plist(?:\s|>)/.test(xml) ||
    XMLValidator.validate(xml) !== true
  )
    invalidGrammar();
  return textMate.parseRawGrammar(xml, "grammar.plist");
}

function readGrammars(bundle: TextMateBundleSource) {
  const byScope = new Map<string, IRawGrammar>();
  for (const { source } of bundle.grammars) {
    const grammar = rawGrammar(source);
    if (
      typeof grammar?.scopeName !== "string" ||
      !textMateScopeName.test(grammar.scopeName) ||
      byScope.has(grammar.scopeName)
    )
      invalidGrammar();
    byScope.set(grammar.scopeName, grammar);
  }
  return byScope;
}

function record(value: unknown): Record<string, unknown> {
  if (
    !value ||
    typeof value !== "object" ||
    Object.getPrototypeOf(value) !== Object.prototype ||
    Object.hasOwn(value, "__proto__")
  )
    invalidGrammar();
  return value as Record<string, unknown>;
}

function validateRules(grammars: Map<string, IRawGrammar>, onigLib: IOnigLib) {
  const pending: { rule: unknown; depth: number }[] = [
    ...grammars.values(),
  ].map((rule) => ({ rule, depth: 1 }));
  let examined = 0;
  while (pending.length) {
    const current = pending.pop()!;
    if (++examined > MAX_GRAMMAR_RULES || current.depth > MAX_RULE_DEPTH)
      invalidGrammar();
    const rule = record(current.rule);
    for (const field of ["name", "contentName", "injectionSelector"]) {
      if (rule[field] !== undefined && typeof rule[field] !== "string")
        invalidGrammar();
    }
    if (
      Object.hasOwn(rule, "id") ||
      (rule.applyEndPatternLast !== undefined &&
        typeof rule.applyEndPatternLast !== "boolean")
    )
      invalidGrammar();
    for (const field of ["match", "begin", "end", "while"]) {
      const expression = rule[field];
      if (expression === undefined) continue;
      if (typeof expression !== "string") invalidGrammar();
      // TextMate substitutes captures from the begin rule before compiling end or while.
      const compiled =
        field === "end" || field === "while"
          ? expression.replace(/\\\d+/g, "(?:)")
          : expression;
      onigLib.createOnigScanner([compiled]).dispose?.();
    }
    if (rule.include !== undefined && typeof rule.include !== "string")
      invalidGrammar();
    if (rule.patterns !== undefined) {
      if (!Array.isArray(rule.patterns)) invalidGrammar();
      for (const child of rule.patterns)
        pending.push({ rule: child, depth: current.depth + 1 });
    }
    for (const field of [
      "repository",
      "injections",
      "captures",
      "beginCaptures",
      "endCaptures",
      "whileCaptures",
    ]) {
      const children = rule[field];
      if (children === undefined) continue;
      for (const [key, child] of Object.entries(record(children))) {
        // vscode-textmate allocates its capture table up to the largest index.
        if (
          field !== "repository" &&
          field !== "injections" &&
          (!/^\d{1,4}$/.test(key) || Number(key) > MAX_CAPTURE_INDEX)
        )
          invalidGrammar();
        pending.push({ rule: child, depth: current.depth + 1 });
      }
    }
  }
}

export function textMateBindings(
  bundle: TextMateBundleSource,
  onigLib: IOnigLib,
): TextMateBinding[] {
  const grammars = readGrammars(bundle);
  validateRules(grammars, onigLib);
  const bySuffix = new Map<string, string>();
  for (const [scope, grammar] of grammars) {
    if (grammar.fileTypes === undefined) continue;
    if (!Array.isArray(grammar.fileTypes)) invalidGrammar();
    for (const fileType of grammar.fileTypes) {
      if (typeof fileType !== "string" || fileType.length > 80)
        invalidGrammar();
      const suffix = `.${fileType.replace(/^\./, "").toLowerCase()}`;
      const previousScope = bySuffix.get(suffix);
      if (
        !textMateSuffix.test(suffix) ||
        (previousScope && previousScope !== scope)
      )
        invalidGrammar();
      bySuffix.set(suffix, scope);
    }
  }
  if (!bySuffix.size) invalidGrammar();
  validateIncludes(grammars, new Set(bySuffix.values()));
  return [...bySuffix]
    .map(([suffix, scope]) => ({ suffix, scope }))
    .sort((left, right) => left.suffix.localeCompare(right.suffix));
}

function tokenColor(scopes: string[]): TextMateSpan["color"] | undefined {
  for (let index = scopes.length - 1; index >= 0; index--) {
    const scope = scopes[index];
    if (/^comment(?:\.|$)/.test(scope)) return "comment";
    if (/^(?:keyword|storage)(?:\.|$)/.test(scope)) return "keyword";
    if (/^string(?:\.|$)/.test(scope)) return "string";
    if (/^constant\.numeric(?:\.|$)/.test(scope)) return "number";
  }
}

export class TextMateSourceLimit extends Error {}
export class TextMateLineTimeout extends Error {}

export async function analyzeTextMate(
  bundle: TextMateBundleSource,
  scope: string,
  source: string,
  onigLib: IOnigLib,
): Promise<TextMateSpan[]> {
  if (source.length > MAX_TEXT_MATE_SOURCE_UTF16)
    throw new TextMateSourceLimit("TextMate の表示上限を超えています。");
  const lines = source.split(/\r\n?|\n/);
  if (
    lines.length > MAX_LINES ||
    lines.some((line) => line.length > MAX_LINE_UTF16)
  )
    throw new TextMateSourceLimit("TextMate の表示上限を超えています。");
  const grammars = readGrammars(bundle);
  if (!grammars.has(scope)) invalidGrammar();
  const registry = new textMate.Registry({
    onigLib: Promise.resolve(onigLib),
    loadGrammar: async (name) => grammars.get(name) ?? null,
  });
  try {
    const grammar = await registry.loadGrammar(scope);
    if (!grammar) invalidGrammar();
    let state = textMate.INITIAL;
    const spans: TextMateSpan[] = [];
    for (const [index, text] of lines.entries()) {
      const { tokens, ruleStack, stoppedEarly } = grammar.tokenizeLine(
        text,
        state,
        LINE_BUDGET_MS,
      );
      if (stoppedEarly)
        throw new TextMateLineTimeout(
          "TextMate の字句解析が時間内に終わりませんでした。",
        );
      state = ruleStack;
      for (const token of tokens) {
        const color = tokenColor(token.scopes);
        const end = Math.min(token.endIndex, text.length);
        if (!color || end <= token.startIndex) continue;
        const previous = spans.at(-1);
        if (
          previous?.line === index + 1 &&
          previous.color === color &&
          previous.end === token.startIndex
        ) {
          previous.end = end;
        } else {
          if (spans.length === MAX_SPANS)
            throw new TextMateSourceLimit(
              "TextMate の表示上限を超えています。",
            );
          spans.push({ line: index + 1, start: token.startIndex, end, color });
        }
      }
    }
    return spans;
  } finally {
    registry.dispose();
  }
}
