import { xoroshiro128plus } from "pure-rand/generator/xoroshiro128plus";
import { uniformInt } from "pure-rand/distribution/uniformInt";

import { lineLimit } from "./framing.ts";

const maxSize = lineLimit * 4;
const replacements = [
  "null",
  "0",
  "-1",
  "true",
  '""',
  '"😀"',
  '"accept"',
  '"\\ud800"',
  "{}",
  "[]",
  "[null]",
  '{"id":false}',
];
const dictionary = [
  "\r",
  "\n",
  "\r\n",
  '"',
  ":",
  "[",
  "]",
  "\\",
  ...replacements,
].map((token) => Buffer.from(token));
const pick = <T>(choices: readonly T[], draw: (n: number) => number) =>
  choices[draw(choices.length)];

export function createMutator(
  seed: number,
  structuredPayloads: readonly Buffer[],
  resizeLongInput?: (difference: number) => Buffer,
) {
  const rng = xoroshiro128plus(seed);
  const draw = (count: number) => uniformInt(rng, 0, count - 1);
  return (corpus: readonly Buffer[]) => {
    const source = pick(corpus, draw);
    const offset = draw(source.length + 1);
    const end = offset + draw(source.length - offset + 1);
    const splice = (insert: Buffer, removeTo = offset) =>
      Buffer.concat([
        source.subarray(0, offset),
        insert,
        source.subarray(removeTo),
      ]).subarray(0, maxSize);
    if (source.length > maxSize && resizeLongInput) {
      return resizeLongInput(draw(7) - 3);
    }
    switch (draw(8)) {
      case 0:
        return splice(Buffer.alloc(0), end);
      case 1:
        return splice(Buffer.from([draw(256)]), offset + 1);
      case 2:
        return splice(pick(dictionary, draw));
      case 3:
        return splice(source.subarray(offset, end));
      case 4:
        return Buffer.concat([
          source,
          Buffer.from(draw(2) ? "\n" : "\r\n"),
          pick(corpus, draw),
        ]).subarray(0, maxSize);
      case 5:
        return splice(Buffer.alloc(draw(lineLimit + 1), draw(256)));
      default: {
        // Replace a value token, preserving the containing JSON more often than
        // byte-only mutation. Keep keys unchanged.
        const text = pick(structuredPayloads, draw).toString();
        const tokens = [
          ...text.matchAll(/"(?:[^"\\]|\\.)*"|true|false|\d+/g),
        ].filter((match) => text[match.index + match[0].length] !== ":");
        const token = pick(tokens, draw);
        return Buffer.from(
          text.slice(0, token.index) +
            pick(replacements, draw) +
            text.slice(token.index + token[0].length),
        );
      }
    }
  };
}
