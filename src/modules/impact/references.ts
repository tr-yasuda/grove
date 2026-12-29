import { posix } from "node:path";
import { RUST_LINE_BREAK, SCRIPT_LINE_BREAK } from "./sourceLines.ts";

type Token = {
  value: string;
  line: number;
  string?: boolean;
  startsStatement?: boolean;
};
export const supported = /\.(?:[cm]?[jt]sx?|rs)$/;
export function isTest(path: string) {
  return /(?:^|\/)(?:__tests__|tests?|spec)\/|\.(?:test|spec)\.[cm]?[jt]sx?$|(?:^|\/)(?:tests|.+_test)\.rs$/.test(
    path,
  );
}

function blockCommentEnd(text: string, start: number, rust: boolean) {
  const delimiter = rust ? /\/\*|\*\//g : /\*\//g;
  delimiter.lastIndex = start;
  let depth = 1;
  for (let match = delimiter.exec(text); match; match = delimiter.exec(text)) {
    depth += match[0] === "/*" ? 1 : -1;
    if (!depth) return delimiter.lastIndex;
  }
  return text.length;
}

// At an expression start a slash can open a literal. After an operand it
// normally means division. Never let an unfinished pattern swallow later lines.
function canStartExpression(tokens: Token[], opener: "/" | "<") {
  const previous = tokens.at(-1);
  const prefix = tokens.at(-2);
  if (!prefix?.string && (prefix?.value === "." || prefix?.value === "#"))
    return false;
  // After a comparison, allow a regex without treating a shift (<<) as JSX.
  if (previous?.value === "<" && !previous.string) return opener === "/";
  return (
    !previous ||
    previous.startsStatement ||
    (!previous.string &&
      /^(?:[({[=,:;!?&|+*%~^>/-]|return|throw|case|typeof|void|yield|await|in|of|delete|instanceof)$/.test(
        previous.value,
      ))
  );
}
function opensStatementHeader(tokens: Token[]) {
  const keyword = tokens.at(-1);
  const prefix = tokens.at(-2);
  // A method named if/for/etc. still ends an expression, e.g. obj.if(x) / y.
  if (
    !keyword ||
    keyword.string ||
    prefix?.value === "." ||
    prefix?.value === "#"
  )
    return false;
  // A named function declaration ends a statement, whereas the same
  // function after an assignment is an operand in a larger expression.
  if (prefix?.value === "function" && !prefix.string) {
    const before = tokens.at(-3);
    return (
      !before ||
      !!before.startsStatement ||
      (!before.string && /^(?:;|export|\{)$/.test(before.value))
    );
  }
  return (
    /^(?:if|while|for|with|switch|catch)$/.test(keyword.value) ||
    (keyword.value === "await" && prefix?.value === "for" && !prefix.string)
  );
}
function regexEnd(text: string, start: number) {
  let inClass = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const char = text[i];
    if (/[\n\r\u2028\u2029]/.test(char)) return i;
    if (escaped) escaped = false;
    else if (char === "\\") escaped = true;
    else if (char === "[") inClass = true;
    else if (char === "]") inClass = false;
    else if (char === "/" && !inClass) {
      let end = i + 1;
      while (end < text.length && /[a-z]/i.test(text[end])) end++;
      return end;
    }
  }
  return text.length;
}

// Consume even an unfinished string once. Retrying from every escaped
// quote would repeatedly scan the same suffix of an incomplete edit.
function quotedEnd(text: string, start: number, rust: boolean) {
  const quote = text[start];
  let end = start + 1;
  while (end < text.length) {
    const char = text[end];
    // ECMAScript permits raw LS and PS in strings, but not raw CR or LF.
    if (!rust && (char === "\r" || char === "\n")) break;
    end++;
    if (char === quote) return { end, closed: true };
    if (char === "\\" && end < text.length) {
      if (text[end] === "\r" && text[end + 1] === "\n") end++;
      end++;
    }
  }
  return { end, closed: false };
}

// Keep strings as single tokens so comments and quoted example code do not
// generate imports. Only literal module names are resolved. No project code runs.
function tokenize(text: string, rust: boolean, jsx: boolean) {
  const tokens: Token[] = [];
  const statementHeaders: boolean[] = [];
  const blocks: boolean[] = [];
  const lineBreak = rust ? RUST_LINE_BREAK : SCRIPT_LINE_BREAK;
  const countLines = (chunk: string) => chunk.match(lineBreak)?.length ?? 0;
  const pattern = rust
    ? /\/\/[^\n]*|\/\*|[bc]?r(#{0,255})"|[\w]+|::|\n|[^\s]/g
    : /\/\/[^\n\r\u2028\u2029]*|\/\*|`(?:[^`\\$]|\$(?!\{)|\\[\s\S])*`|\.\.\.|\+\+|--|[\w$]+|\r\n|[\n\r\u2028\u2029]|[^\s]/g;
  // A Rust lifetime has no closing quote after one scalar or escape.
  const charEnd =
    /(?:[^'\\\n\r\t]|\\(?:x[\da-fA-F]{2}|u\{[\da-fA-F_]+\}|[nrt0'"\\]))'/uy;
  // A stack rather than recursion keeps deeply nested untrusted files safe.
  type Mode = "code" | "template" | "tag" | "children";
  const modes: Mode[] = ["code"];
  const boundaries = {
    template: /\\(?:\r\n|[\s\S])|\$\{|`/g,
    tag: /"[^"]*"|'[^']*'|\{|\/?>/g,
    children: /<\/[^>]*>|<|\{/g,
  };
  // Common TSX generic arrow functions also begin with "<" in expression position.
  const generic = /[\w$]+\s*(?:,|extends\b)/y;
  let line = 1;
  while (pattern.lastIndex < text.length) {
    const mode = modes[modes.length - 1];
    if (mode !== "code") {
      const boundary = boundaries[mode];
      boundary.lastIndex = pattern.lastIndex;
      const match = boundary.exec(text);
      if (!match) break;
      line += countLines(text.slice(pattern.lastIndex, boundary.lastIndex));
      pattern.lastIndex = boundary.lastIndex;
      const part = match[0];
      if (part === "{" || part === "${") {
        modes.push("code");
        blocks.push(false);
        tokens.push({ value: "{", line });
      } else if (part === "<") modes.push("tag");
      else if (part === ">") modes[modes.length - 1] = "children";
      else if (part === "`" || part === "/>" || part.startsWith("</")) {
        modes.pop();
        tokens.push({ value: "/literal/", line });
      }
      continue;
    }
    const match = pattern.exec(text);
    if (!match) break;
    const value = match[0];
    // The only whitespace tokens emitted by pattern are line terminators.
    if (/^\s/.test(value)) {
      line++;
      continue;
    }
    if (value.startsWith("//")) continue;
    if (rust && value === "'") {
      charEnd.lastIndex = pattern.lastIndex;
      if (charEnd.test(text)) pattern.lastIndex = charEnd.lastIndex;
      continue;
    }
    if (value === '"' || (!rust && value === "'")) {
      const { end, closed } = quotedEnd(text, match.index, rust);
      if (closed)
        tokens.push({
          value: text.slice(match.index + 1, end - 1),
          line,
          string: true,
        });
      else tokens.push({ value: "/unfinished/", line });
      line += countLines(text.slice(match.index, end));
      pattern.lastIndex = end;
      continue;
    }
    let startsStatement = false;
    if (!rust) {
      const previous = tokens.at(-1);
      // Only the matching outer ')' starts a statement. Calls and grouped
      // expressions nested inside the condition can still precede division.
      if (value === "(") statementHeaders.push(opensStatementHeader(tokens));
      else if (value === ")") startsStatement = statementHeaders.pop() ?? false;
      else if (value === "{") {
        // A statement block can be followed by a regex. Object literals and
        // function expressions can be divided by the following expression.
        blocks.push(
          !previous ||
            !!previous.startsStatement ||
            (!previous.string &&
              (previous.value === ";" ||
                (previous.value === "{" && !!blocks.at(-1)))),
        );
      } else if (value === "}") startsStatement = blocks.pop() ?? false;
      else if (/^(?:else|do|try|catch|finally)$/.test(value))
        startsStatement = previous?.value !== "." && previous?.value !== "#";
      if (value === "`") {
        modes.push("template");
        continue;
      }
      if (
        jsx &&
        value === "<" &&
        canStartExpression(tokens, value) &&
        /[a-zA-Z_$>]/.test(text.charAt(pattern.lastIndex))
      ) {
        generic.lastIndex = pattern.lastIndex;
        if (!generic.test(text)) {
          modes.push("tag");
          continue;
        }
      }
      if (modes.length > 1) {
        if (value === "{") modes.push("code");
        else if (value === "}") modes.pop();
      }
    }
    if (!rust && value === "/" && canStartExpression(tokens, value)) {
      pattern.lastIndex = regexEnd(text, pattern.lastIndex);
      tokens.push({ value: "/regex/", line });
      continue;
    }
    if (value === "/*" || match[1] !== undefined) {
      if (value === "/*")
        pattern.lastIndex = blockCommentEnd(text, pattern.lastIndex, rust);
      else {
        const close = '"' + match[1];
        const end = text.indexOf(close, pattern.lastIndex);
        if (end < 0) break;
        pattern.lastIndex = end + close.length;
      }
      line += countLines(text.slice(match.index, pattern.lastIndex));
      continue;
    }
    if (!rust && value.startsWith("`")) {
      tokens.push({ value: value.slice(1, -1), line, string: true });
      line += countLines(value);
    } else if (startsStatement) tokens.push({ value, line, startsStatement });
    else tokens.push({ value, line });
  }
  return tokens;
}

export function scriptModuleCandidates(
  path: string,
  reference: string,
  resolution: "impact" | "static" = "impact",
) {
  const base = posix.join(posix.dirname(path), reference);
  if (base === ".." || base.startsWith("../")) return [];
  const extensions = [
    ".ts",
    ".tsx",
    ".mts",
    ".cts",
    ".js",
    ".jsx",
    ".mjs",
    ".cjs",
  ];
  if (resolution === "static") extensions.push(".d.ts", ".d.mts", ".d.cts");
  const indexes = extensions.map((end) => posix.join(base, "index" + end));
  if (/(?:\/|(?:^|\/)\.{1,2})$/.test(reference)) return indexes;

  const replacements: Record<string, string[]> = {
    ".js": [".ts", ".tsx"],
    ".jsx": [".tsx"],
    ".mjs": [".mts"],
    ".cjs": [".cts"],
  };
  if (resolution === "static") {
    replacements[".js"].push(".d.ts");
    replacements[".jsx"].push(".d.ts");
    replacements[".mjs"].push(".d.mts");
    replacements[".cjs"].push(".d.cts");
  }
  const extension = posix.extname(base);
  const stem = base.slice(0, base.length - extension.length);
  const namedCandidates = [
    ...(replacements[extension] ?? []).map((suffix) => stem + suffix),
    base,
  ];
  if (resolution === "static" && extensions.includes(extension))
    return namedCandidates;
  return [
    ...namedCandidates,
    ...extensions.map((end) => base + end),
    ...indexes,
  ];
}
function rustModule(
  path: string,
  parts: Token[],
  files: Set<string>,
  declaration: boolean,
) {
  const src = path.lastIndexOf("/src/");
  const root =
    src >= 0 ? path.slice(0, src + 4) : path.startsWith("src/") ? "src" : "";
  let dir = /(?:^|\/)(?:lib|mod|main)\.rs$/.test(path)
    ? posix.dirname(path)
    : path.slice(0, -3);
  let resolved: { path: string; line: number } | undefined;
  if (!declaration) {
    let parent: Token | undefined;
    if (parts[0]?.value === "crate") {
      if (!root) return;
      dir = root;
      parent = parts.shift();
    } else if (parts[0]?.value === "self") parts.shift();
    else if (parts[0]?.value === "super") {
      while (parts[0]?.value === "super") {
        if (dir === root) return;
        dir = posix.dirname(dir);
        parent = parts.shift();
      }
    } else return;
    // A use path can name a type declared directly in its starting module.
    // Prefer any more specific module found while walking the remaining path.
    if (parent && dir !== ".") {
      const candidates =
        dir === root
          ? [root + "/lib.rs", root + "/main.rs"]
          : [dir + ".rs", dir + "/mod.rs"];
      const module = candidates.find((file) => files.has(file));
      if (module) resolved = { path: module, line: parent.line };
    }
  }
  for (const part of parts) {
    dir = posix.join(dir, part.value);
    const module = [dir + ".rs", dir + "/mod.rs"].find((file) =>
      files.has(file),
    );
    if (module) resolved = { path: module, line: part.line };
  }
  return resolved;
}

function relativeScriptReference(literal: Token) {
  const continuations: { index: number; length: number }[] = [];
  const value = literal.value.replace(
    /(\\\\)|\\(?:\r\n|[\n\r\u2028\u2029])/g,
    (sequence, escaped: string | undefined, index: number) => {
      if (escaped) return escaped;
      continuations.push({ index, length: sequence.length });
      return "";
    },
  );
  if (!/^\.\.?(?:\/|$)/.test(value)) return;

  // The normalized path can have its filename several physical lines after
  // the opening quote. Map its first character back across removed escapes.
  let offset = Math.min(value.lastIndexOf("/") + 1, value.length - 1);
  for (const continuation of continuations) {
    if (continuation.index > offset) break;
    offset += continuation.length;
  }
  const precedingLines =
    literal.value.slice(0, offset).match(SCRIPT_LINE_BREAK)?.length ?? 0;
  return { value, line: literal.line + precedingLines };
}

// Limit scanning to one ordinary declaration, including multiline import lists.
const MAX_REFERENCE_TOKENS = 128;
export function references(path: string, content: string, files: Set<string>) {
  const rust = path.endsWith(".rs");
  const tokens = tokenize(content, rust, /\.[cm]?(?:jsx?|tsx)$/.test(path));
  const edges = new Map<string, number>();
  const referenceLines = new Map<string, number>();
  let unresolved = 0;
  function add(
    target: { path: string; line: number } | undefined,
    line: number,
  ) {
    if (!target) unresolved++;
    else if (target.path !== path && !edges.has(target.path)) {
      edges.set(target.path, line);
      if (target.line !== line) referenceLines.set(target.path, target.line);
    }
  }
  for (const [index, token] of tokens.entries()) {
    if (token.string) continue;
    const next = tokens[index + 1];
    if (!next) break;
    if (rust) {
      if (
        token.value === "mod" &&
        /^\w+$/.test(next.value) &&
        tokens[index + 2]?.value === ";"
      )
        add(rustModule(path, [next], files, true), token.line);
      if (
        token.value !== "use" ||
        !["crate", "super", "self"].includes(next.value)
      )
        continue;
      const parts: Token[] = [];
      for (
        let i = index + 1;
        i < tokens.length && i - index <= MAX_REFERENCE_TOKENS;
        i += 2
      ) {
        if (!/^\w+$/.test(tokens[i].value)) break;
        parts.push(tokens[i]);
        if (tokens[i + 1]?.value !== "::") break;
      }
      add(rustModule(path, parts, files, false), token.line);
      continue;
    }
    if (!["import", "export", "require"].includes(token.value)) continue;
    const prefix = tokens[index - 1];
    if (!prefix?.string && (prefix?.value === "." || prefix?.value === "#"))
      continue;
    let literal: Token | undefined;
    if (
      next.value === "(" &&
      token.value !== "export" &&
      (tokens[index + 3]?.value === ")" ||
        (tokens[index + 3]?.value === "," &&
          (token.value === "import" || tokens[index + 4]?.value === ")")))
    )
      literal = tokens[index + 2];
    else if (next.string && token.value === "import") literal = next;
    else if (token.value !== "require") {
      for (
        let i = index + 1;
        i < tokens.length && i - index <= MAX_REFERENCE_TOKENS;
        i++
      ) {
        if ([";", "import", "export", "="].includes(tokens[i].value)) break;
        if (tokens[i].value === "from" && tokens[i + 1]?.string) {
          literal = tokens[i + 1];
          break;
        }
      }
    }
    if (!literal?.string) continue;
    const reference = relativeScriptReference(literal);
    if (reference) {
      const file = scriptModuleCandidates(path, reference.value).find((file) =>
        files.has(file),
      );
      add(file ? { path: file, line: reference.line } : undefined, token.line);
    }
  }
  return { edges, referenceLines, unresolved };
}
