import { expect, test } from "vitest";
import {
  parsePom,
  pomProperties,
  pomReferenceAt,
  UnsupportedPom,
} from "./pom.ts";

const model = "<modelVersion>4.0.0</modelVersion>";
const open = '<project xmlns="http://maven.apache.org/POM/4.0.0">';
const inherited =
  "<parent><groupId>org.example</groupId><artifactId>base</artifactId><version>1</version></parent>";

test.each([
  '<version xmlns="">9</version>',
  '<m:version xmlns:m="http://maven.apache.org/POM/4.0.0">9</m:version>',
])("名前空間が異なる版 %s を省略とみなして親の版を補わない", (field) => {
  expect(() =>
    parsePom(open + model + inherited + field + "</project>"),
  ).toThrow(UnsupportedPom);
});

test.each([
  "<root>" + model + "</root>",
  '<project xmlns="urn:other">' + model + "</project>",
  "<project><modelVersion>4.1.0</modelVersion></project>",
  "<project>" + model + "<version><invalid/></version></project>",
])("対応する親の情報を取り出せない XML を拒否する（%s）", (source) => {
  expect(() => parsePom(source)).toThrow(UnsupportedPom);
});

test.each([
  ['<name value="${key}"/>', true],
  ["<name a='sample' b='${key}'/>", true],
  ["<name><![CDATA[${key}]]></name>", true],
  ['<name xmlns:p="${key}"/>', false],
  ["<name><!--${key}--></name>", false],
  ["<name>${key<!-- -->}</name>", false],
])("プロパティ参照の位置を XML の構造で判断する（%s）", (body, found) => {
  const source = open + model + body + "</project>";
  expect(
    pomReferenceAt(source, parsePom(source), source.indexOf("key")),
  ).toEqual(found ? { kind: "property", name: "key" } : undefined);
});

test.each([
  "<profile><id/></profile>",
  "<profile/><profile><id>default</id></profile>",
])("識別できないプロファイルを混同しない（%s）", (profiles) => {
  const pom = parsePom(
    open + model + "<profiles>" + profiles + "</profiles></project>",
  );
  expect(() => pomProperties(pom, "key")).toThrow(UnsupportedPom);
});
