type PointcutReference = { type?: string; method: string };

const designators = new Set([
  "adviceexecution",
  "args",
  "bean",
  "call",
  "cflow",
  "cflowbelow",
  "execution",
  "get",
  "handler",
  "if",
  "initialization",
  "lock",
  "preinitialization",
  "set",
  "staticinitialization",
  "target",
  "this",
  "unlock",
  "within",
  "withincode",
]);

const identifier = String.raw`[\p{L}\p{Nl}\p{Sc}\p{Pc}][\p{L}\p{Nl}\p{Sc}\p{Pc}\p{Nd}\p{Mn}\p{Mc}\p{Cf}]*`;
const qualifiedName = String.raw`@?[ \t\r\n]*${identifier}(?:[ \t\r\n]*\.[ \t\r\n]*${identifier})*`;

export function pointcutReferenceAt(
  sourceExpression: string,
  cursor: number,
): PointcutReference | undefined {
  // Spring は空白で囲んだ and、or、not を置き換える。余分な空白で元のカーソル位置を保つ。
  const expression = sourceExpression
    .replaceAll(" and ", " &&  ")
    .replaceAll(" or ", " || ")
    .replaceAll(" not ", " !   ");
  const whitespace = /[ \t\r\n]*/y;
  const invocation = new RegExp(
    String.raw`(${qualifiedName})[ \t\r\n]*\(`,
    "uy",
  );
  let awaitingTerm = true;
  let groupDepth = 0;
  let offset = 0;
  let selected: PointcutReference | undefined;
  for (;;) {
    whitespace.lastIndex = offset;
    whitespace.exec(expression);
    offset = whitespace.lastIndex;
    if (offset === expression.length) break;

    const character = expression[offset];
    if (awaitingTerm) {
      if (character === "!" || character === "(") {
        if (character === "(") groupDepth++;
        offset++;
        continue;
      }
      invocation.lastIndex = offset;
      const call = invocation.exec(expression);
      if (!call) return undefined;
      const argumentStart = invocation.lastIndex;
      const close = closingParenthesis(expression, argumentStart);
      if (close === undefined) return undefined;
      const name = call[1];
      if (
        offset <= cursor &&
        cursor < offset + name.length &&
        !name.startsWith("@") &&
        /^[ \t\r\n]*$/u.test(expression.slice(argumentStart, close))
      ) {
        const segments = name.replace(/[ \t\r\n]/gu, "").split(".");
        if (!designators.has(segments[0])) {
          const method = segments.pop()!;
          selected = segments.length
            ? { type: segments.join("."), method }
            : { method };
        }
      }
      offset = close + 1;
      awaitingTerm = false;
    } else if (character === ")" && groupDepth > 0) {
      groupDepth--;
      offset++;
    } else if (
      expression.startsWith("&&", offset) ||
      expression.startsWith("||", offset)
    ) {
      offset += 2;
      awaitingTerm = true;
    } else {
      return undefined;
    }
  }
  return !awaitingTerm && groupDepth === 0 ? selected : undefined;
}

function closingParenthesis(expression: string, start: number) {
  // デザイネーターの引数に現れるメソッド名は独立したポイントカット参照ではない。
  const argumentToken = /"[^"]*"|[()"]/gu;
  argumentToken.lastIndex = start;
  let depth = 1;
  for (
    let token = argumentToken.exec(expression);
    token;
    token = argumentToken.exec(expression)
  ) {
    if (token[0] === "(") depth++;
    else if (token[0] === ")" && --depth === 0) return token.index;
    else if (token[0] === '"') return undefined;
  }
  return undefined;
}
