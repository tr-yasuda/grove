import { expect, test } from "vitest";
import {
  parsePom,
  overridesTreeOutput,
  directDependencyLine,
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

const api = { groupId: "org.example", artifactId: "api", type: "jar" };
const entry =
  "<dependency><groupId>org.example</groupId>\n<artifactId>api</artifactId></dependency>";
const declared = "<dependencies>\n" + entry + "</dependencies>";
const profile =
  "<profiles><profile><id>dev</id>" + declared + "</profile></profiles>";

test("管理対象ではなく通常の直接依存の artifactId 行を元の改行で返す", () => {
  const source =
    open +
    model +
    "<dependencyManagement>" +
    declared +
    "</dependencyManagement>\n" +
    declared +
    "</project>";
  expect(directDependencyLine(source, api)).toBe(6);
  expect(directDependencyLine(source, { ...api, type: "pom" })).toBeUndefined();
  expect(
    directDependencyLine(source, { ...api, classifier: "tests" }),
  ).toBeUndefined();
  expect(
    directDependencyLine(source, { ...api, groupId: "different" }),
  ).toBeUndefined();
});
test.each([
  declared + profile,
  profile,
  "<dependencies>" + entry + entry + "</dependencies>",
  declared.replace("org.example", "${group}"),
  "<dependencies>" +
    entry +
    entry.replace("org.example", "${group}") +
    "</dependencies>",
  declared.replace("api", "other"),
  "<dependencies>",
])("直接依存の宣言を一つに絞れない場合は別の行を案内しない（%s）", (body) => {
  expect(
    directDependencyLine(open + model + body + "</project>", api),
  ).toBeUndefined();
});

test("有効なプロファイルのプロパティ参照で上書きされ得る通常宣言の行を返さない", () => {
  const interpolatedProfile = profile
    .replace(
      "<id>dev</id>",
      "<id>dev</id><activation><activeByDefault>true</activeByDefault></activation>",
    )
    .replace(
      "<artifactId>api</artifactId>",
      "<artifactId>${library}</artifactId><version>2</version>",
    );
  const source =
    open +
    model +
    "<properties><library>api</library></properties>" +
    declared.replace("</dependency>", "<version>1</version></dependency>") +
    interpolatedProfile +
    "</project>";
  expect(directDependencyLine(source, api)).toBeUndefined();
});

test.each([
  ["test-jar", "tests"],
  ["ejb-client", "client"],
  ["java-source", "sources"],
  ["javadoc", "javadoc"],
])(
  "Maven が型 %s に補う classifier %s を宣言の行と照合する",
  (type, classifier) => {
    const dependency = declared.replace(
      "</dependency>",
      `<type>${type}</type></dependency>`,
    );
    const source = open + model + dependency + "</project>";
    expect(directDependencyLine(source, { ...api, type, classifier })).toBe(3);
    expect(
      directDependencyLine(source, { ...api, type, classifier: "custom" }),
    ).toBeUndefined();

    const explicit = source.replace(
      "</dependency>",
      "<classifier>custom</classifier></dependency>",
    );
    expect(
      directDependencyLine(explicit, { ...api, type, classifier: "custom" }),
    ).toBe(3);
    expect(
      directDependencyLine(explicit, { ...api, type, classifier }),
    ).toBeUndefined();
  },
);

test("直書きの groupId が異なるプロファイルの依存があっても直接依存の行を返す", () => {
  const unrelatedProfile = profile
    .replace("org.example", "org.unrelated")
    .replace(
      "<artifactId>api</artifactId>",
      "<artifactId>${library}</artifactId>",
    );
  const source = open + model + declared + unrelatedProfile + "</project>";
  expect(directDependencyLine(source, api)).toBe(3);
});

test("暗黙と明示の classifier が同じ二つの依存を区別できない場合は行を返さない", () => {
  const defaultClassifier = entry.replace(
    "</dependency>",
    "<type>test-jar</type></dependency>",
  );
  const explicitClassifier = defaultClassifier.replace(
    "</dependency>",
    "<classifier>tests</classifier></dependency>",
  );
  const source =
    open +
    model +
    "<dependencies>" +
    defaultClassifier +
    explicitClassifier +
    "</dependencies></project>";
  expect(
    directDependencyLine(source, {
      ...api,
      type: "test-jar",
      classifier: "tests",
    }),
  ).toBeUndefined();
});

test("明示的な空の classifier で型の既定値を使わない依存の行を返す", () => {
  const dependency = declared.replace(
    "</dependency>",
    "<type>test-jar</type><classifier/></dependency>",
  );
  const source = open + model + dependency + "</project>";
  expect(directDependencyLine(source, { ...api, type: "test-jar" })).toBe(3);
  expect(
    directDependencyLine(source, {
      ...api,
      type: "test-jar",
      classifier: "tests",
    }),
  ).toBeUndefined();
});

test.each(["includes", "excludes", "scope"])(
  "プロファイルのプロパティ %s が依存ツリーの範囲を変える場合を検出する",
  (key) => {
    const property = "<" + key + ">org.example:api</" + key + ">";
    const source =
      open +
      model +
      "<profiles><profile><id>custom</id><properties>" +
      property +
      "</properties></profile></profiles></project>";
    expect(overridesTreeOutput(parsePom(source))).toBe(true);
  },
);
