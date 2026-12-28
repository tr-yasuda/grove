import { expect, test } from "vitest";
import { flywaySqlName, type FlywaySqlRequest } from "./names.ts";

const request: FlywaySqlRequest = {
  kind: "versioned",
  folder: ".",
  version: "1.2",
  description: "add currency",
};

test.each([
  { ...request, version: "1..2" },
  { ...request, description: " \t " },
  { ...request, description: "outside/file" },
  { ...request, description: "受注".repeat(44) },
  { ...request, naming: { prefix: "V", separator: "", suffixes: [".sql"] } },
  { ...request, naming: { prefix: "V", separator: ".", suffixes: [".sql"] } },
  {
    ...request,
    naming: { prefix: "V", separator: "__", suffixes: ["../sql"] },
  },
  { ...request, naming: { prefix: ".V", separator: "__", suffixes: [".sql"] } },
])("ファイル名や版の解釈を壊す命名規則を拒否する %#", (invalid) => {
  expect(flywaySqlName(invalid)).toBeUndefined();
});

test("数値として同じ版を照合し、別接頭辞や別拡張子は対象から外す", () => {
  const named = flywaySqlName(request);
  expect(named?.filename).toBe("V1.2__add_currency.sql");
  expect(named?.conflictsWith("V01_02.0__other.SQL")).toBe(true);
  expect(named?.conflictsWith("V1_2_1__other.sql")).toBe(false);
  expect(named?.conflictsWith("R__something.sql")).toBe(false);
  expect(named?.conflictsWith("V1.2__other.txt")).toBe(false);
});

test("版の途中にあるゼロを区別し、末尾のゼロだけの区切りはすべて無視する", () => {
  const named = flywaySqlName(request);
  expect(named?.conflictsWith("V1.2.0.0__same.sql")).toBe(true);
  expect(named?.conflictsWith("V1.0.2__other.sql")).toBe(false);
  expect(named?.conflictsWith("X1.2__other.sql")).toBe(false);
  const twelve = flywaySqlName({ ...request, version: "12" });
  expect(twelve?.conflictsWith("V1002__other.sql")).toBe(false);
});
