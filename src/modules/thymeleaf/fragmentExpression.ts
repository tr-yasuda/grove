const templateName = /^(?:[\w-]+\/)*[\w-]+(?:\.html)?$/;
const expressionHead =
  /^(?:'([^']+)'|([\w./-]+))[\t\n\f\r ]*::[\t\n\f\r ]*([A-Za-z_][\w-]*)/;
const reservedToken = /^(?:null|true|false)$/i;
const htmlWhitespace = "\t\n\f\r ";
const closingDelimiter = new Map([
  ["(", ")"],
  ["[", "]"],
  ["{", "}"],
]);

function hasOnlyArguments(value: string) {
  if (!value) return true;
  if (value[0] !== "(") return false;
  const expected = [")"];
  let quote = "";
  for (let index = 1; index < value.length; index++) {
    const character = value[index];
    if (quote) {
      if (character === "\\") index++;
      else if (character === quote) quote = "";
      continue;
    }
    if (character === "'" || character === '"') {
      quote = character;
      continue;
    }
    const closing = closingDelimiter.get(character);
    if (closing) expected.push(closing);
    else if (character === ")" || character === "]" || character === "}") {
      if (expected.pop() !== character) return false;
      if (!expected.length)
        return (
          index === value.length - 1 &&
          trimExpressionWhitespace(value.slice(1, index)).length > 0
        );
    }
  }
  return false;
}

function trimExpressionWhitespace(value: string) {
  let start = 0;
  let end = value.length;
  while (start < end && htmlWhitespace.includes(value[start])) start++;
  while (end > start && htmlWhitespace.includes(value[end - 1])) end--;
  return value.slice(start, end);
}

export function staticFragmentExpression(value: string) {
  const wrapped = trimExpressionWhitespace(value);
  if (!wrapped.startsWith("~{") || !wrapped.endsWith("}")) return;
  const firstMarker = wrapped.indexOf("__");
  if (firstMarker !== -1 && wrapped.indexOf("__", firstMarker + 2) !== -1)
    return;
  const body = trimExpressionWhitespace(wrapped.slice(2, -1));
  const head = expressionHead.exec(body);
  if (!head) return;
  const [prefix, literal, token, name] = head;
  const template = literal ?? token;
  const parameterList = trimExpressionWhitespace(body.slice(prefix.length));
  if (
    !templateName.test(template) ||
    template === "this" ||
    reservedToken.test(name) ||
    (token && (reservedToken.test(token) || /^[\d/-]+$/.test(token))) ||
    !hasOnlyArguments(parameterList)
  )
    return;
  return {
    name,
    file: template.endsWith(".html") ? template : `${template}.html`,
  };
}
