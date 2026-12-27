export type JavaSourceLocation = {
  sourceTail: string;
  line: number;
  module?: string;
};

export type JavaTraceFrame = {
  label: string;
  start: number;
  end: number;
  location: JavaSourceLocation;
};

const javaIdentifier =
  /^[\p{L}\p{Nl}\p{Sc}\p{Pc}][\p{L}\p{Nl}\p{Sc}\p{Pc}\p{Nd}\p{Mn}\p{Mc}\p{Cf}]*$/u;

export const MAX_JAVA_TRACE_CODE_UNITS = 256 * 1024;
const MAX_JAVA_TRACE_LINKS = 256;

export function parseJavaTrace(trace: string) {
  const text = trace.slice(0, MAX_JAVA_TRACE_CODE_UNITS);
  const textLimited = trace.length > text.length;
  const complete = textLimited
    ? text.slice(
        0,
        Math.max(text.lastIndexOf("\n"), text.lastIndexOf("\r")) + 1,
      )
    : text;
  let linksLimited = false;
  const frames: JavaTraceFrame[] = [];
  for (const match of complete.matchAll(
    /^([ \t]*at[ \t]+)([^\s()]+)\(([^()\r\n]*)\)[ \t]*$/gm,
  )) {
    const [, prefix, member, source] = match;
    const qualified = member.split("/");
    if (qualified.length > 3) continue;
    const moduleName = qualified.at(-2)?.split("@", 1)[0];
    const classParts = qualified[qualified.length - 1].split(".");
    classParts.pop();
    if (
      !classParts.length ||
      !classParts.every((part) => javaIdentifier.test(part))
    )
      continue;
    const position = /^([^/\\:]+\.java):([0-9]+)$/.exec(source);
    if (!position || position[1].includes("\0")) continue;
    const line = Number(position[2]);
    if (!Number.isSafeInteger(line) || line < 1) continue;
    if (frames.length === MAX_JAVA_TRACE_LINKS) {
      linksLimited = true;
      break;
    }
    const label = member + "(" + source + ")";
    const start = match.index + prefix.length;
    frames.push({
      label,
      start,
      end: start + label.length,
      location: {
        sourceTail: [...classParts.slice(0, -1), position[1]].join("/"),
        line,
        ...(moduleName && { module: moduleName }),
      },
    });
  }
  return { text, frames, textLimited, linksLimited };
}
