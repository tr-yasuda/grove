const REFERENCE_COMPANION_KEYS = new Set([
  "$ref",
  "$id",
  "$schema",
  "$comment",
  "definitions",
]);
const UNSUPPORTED_SCHEMA_KEYWORDS = [
  "$defs",
  "$anchor",
  "$dynamicAnchor",
  "$dynamicRef",
  "$recursiveAnchor",
  "$recursiveRef",
  "$vocabulary",
  "dependentRequired",
  "dependentSchemas",
  "maxContains",
  "minContains",
  "prefixItems",
  "unevaluatedItems",
  "unevaluatedProperties",
];
const APPLICATOR_MAPS = ["properties", "patternProperties", "dependencies"];
const APPLICATOR_LISTS = ["allOf", "anyOf", "oneOf", "items"];
const APPLICATOR_SCHEMAS = [
  "additionalItems",
  "additionalProperties",
  "contains",
  "if",
  "then",
  "else",
  "not",
  "propertyNames",
];

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const countKeywords = [
  "maxItems",
  "minItems",
  "maxLength",
  "minLength",
  "maxProperties",
  "minProperties",
];

type SchemaPointer = {
  schema: Record<string, unknown> | boolean;
  normalizeBoolean?: () => void;
};
type PatternOwner = {
  schema: Record<string, unknown>;
  path: string;
  patterns: Record<string, unknown>;
};
type Applicator = {
  schema: Record<string, unknown>;
  kind: "child" | "sameValue" | "alternative";
};

function pointerSegment(key: string) {
  return key.replaceAll("~", "~0").replaceAll("/", "~1");
}

function runtimeSchemaIssue(
  root: Record<string, unknown>,
  node: Record<string, unknown>,
  schemaPointers: ReadonlyMap<string, SchemaPointer>,
): "reference" | "schema" | "unsupported" | undefined {
  if (
    UNSUPPORTED_SCHEMA_KEYWORDS.some((keyword) =>
      Object.hasOwn(node, keyword),
    ) ||
    (node !== root && typeof node.$id === "string" && !node.$id.startsWith("#"))
  ) {
    return "unsupported";
  }

  const reference = node.$ref;
  if (typeof reference === "string") {
    if (!reference.startsWith("#")) return "reference";
    // 5.3.11 は Draft 7 が無視する $ref の兄弟キーワードも制約に含めてしまう。
    if (Object.keys(node).some((key) => !REFERENCE_COMPANION_KEYS.has(key)))
      return "unsupported";
    try {
      const fragment = decodeURIComponent(reference.slice(1));
      if (fragment.startsWith("/")) {
        const pointer = schemaPointers.get(fragment);
        if (!pointer) return "reference";
        pointer.normalizeBoolean?.();
      }
    } catch {
      return "reference";
    }
  }

  if (Object.hasOwn(node, "__proto__") || Object.hasOwn(node, "hasOwnProperty"))
    return "schema";
  if (
    countKeywords.some(
      (key) => Object.hasOwn(node, key) && !Number.isInteger(node[key]),
    )
  )
    return "schema";
  const patterns = isObject(node.patternProperties)
    ? Object.keys(node.patternProperties)
    : [];
  if (typeof node.pattern === "string") patterns.push(node.pattern);
  try {
    for (const pattern of patterns) new RegExp(pattern, "u");
  } catch {
    return "schema";
  }
}

function schemasPreservingPatternMatches(
  root: Record<string, unknown>,
  nodes: readonly Record<string, unknown>[],
  pointers: ReadonlyMap<string, SchemaPointer>,
  patternOwners: readonly PatternOwner[],
) {
  const anchors = new Map<string, Record<string, unknown>>();
  for (const node of nodes) {
    const id = node.$id || node.id;
    if (typeof id === "string" && id.startsWith("#"))
      anchors.set(id.slice(1), node);
  }

  const applicators = new Map<Record<string, unknown>, Applicator[]>();
  const parents = new Map<Record<string, unknown>, Record<string, unknown>[]>();
  for (const node of nodes) {
    const conditions: Applicator[] = [];
    applicators.set(node, conditions);
    function addApplicator(schema: unknown, kind: Applicator["kind"]) {
      if (!isObject(schema)) return;
      conditions.push({ schema, kind });
      const owners = parents.get(schema);
      if (owners) owners.push(node);
      else parents.set(schema, [node]);
    }
    if (typeof node.$ref === "string") {
      const reference = node.$ref.slice(1);
      const fragment = decodeURIComponent(reference);
      const target = !fragment
        ? root
        : fragment.startsWith("/")
          ? pointers.get(fragment)?.schema
          : anchors.get(reference);
      addApplicator(target, "sameValue");
    }
    for (const key of APPLICATOR_MAPS) {
      const group = node[key];
      if (isObject(group))
        for (const child of Object.values(group))
          addApplicator(child, key === "dependencies" ? "sameValue" : "child");
    }
    for (const key of APPLICATOR_LISTS) {
      const clauses = node[key];
      if (Array.isArray(clauses)) {
        const kind =
          key === "items"
            ? "child"
            : key === "allOf"
              ? "sameValue"
              : "alternative";
        for (const clause of clauses) addApplicator(clause, kind);
      } else if (key === "items") addApplicator(clauses, "child");
    }
    for (const key of APPLICATOR_SCHEMAS)
      addApplicator(
        node[key],
        key === "if" || key === "then" || key === "else" || key === "not"
          ? "sameValue"
          : "child",
      );
  }

  const evaluated = new Set([root]);
  const ranked = new Set<Record<string, unknown>>();
  for (const node of evaluated)
    for (const { schema, kind } of applicators.get(node) ?? []) {
      evaluated.add(schema);
      if (kind === "alternative") ranked.add(schema);
    }
  // 分岐の順位に影響するのは、同じ値に適用される条件の一致数。
  for (const node of ranked)
    for (const { schema, kind } of applicators.get(node) ?? [])
      if (kind !== "child") ranked.add(schema);

  const rankedOwners = patternOwners.filter(({ schema }) => ranked.has(schema));
  const reachesRankedPattern = new Set(
    rankedOwners.map(({ schema }) => schema),
  );
  for (const node of reachesRankedPattern)
    for (const parent of parents.get(node) ?? [])
      reachesRankedPattern.add(parent);

  // 内側の分岐に使う一致数を優先する。自身に戻るパターンでも重複は残さない。
  return new Set(
    rankedOwners
      .filter(
        ({ patterns }) =>
          !Object.values(patterns).some(
            (schema) => isObject(schema) && reachesRankedPattern.has(schema),
          ),
      )
      .map(({ schema }) => schema),
  );
}

function separatePatterns(
  { schema, path, patterns }: PatternOwner,
  preserveMatches: boolean,
  movedPatterns: Map<string, number>,
) {
  const originalConditions = Array.isArray(schema.allOf) ? schema.allOf : [];
  const { additionalProperties, errorMessage } = schema;
  // 5.3.11 は properties または最初のパターンに一致したキーを後の検査から除く。
  const conditions = Object.entries(patterns).map(([key, value], index) => {
    if (!preserveMatches) {
      movedPatterns.set(
        `${path}/patternProperties/${pointerSegment(key)}`,
        originalConditions.length + index,
      );
      // additionalProperties の対象から除外する条件には、値の一致を加算する true を使わない。
      if (additionalProperties === undefined || additionalProperties === true)
        delete patterns[key];
      else patterns[key] = {};
    }
    return { patternProperties: { [key]: value }, errorMessage };
  });
  schema.allOf = [...originalConditions, ...conditions];
}

function rewritePatternReference(
  schema: Record<string, unknown>,
  movedPatterns: ReadonlyMap<string, number>,
) {
  if (typeof schema.$ref !== "string") return;
  const fragment = decodeURIComponent(schema.$ref.slice(1));
  if (!fragment.startsWith("/")) return;
  let originalPath = "";
  let runtimePath = "";
  for (const segment of fragment.slice(1).split("/")) {
    originalPath += `/${segment}`;
    const index = movedPatterns.get(originalPath);
    if (index !== undefined)
      runtimePath =
        runtimePath.slice(0, -"/patternProperties".length) +
        `/allOf/${index}/patternProperties`;
    runtimePath += `/${segment}`;
  }
  if (runtimePath !== fragment)
    schema.$ref =
      "#" + runtimePath.split("/").map(encodeURIComponent).join("/");
}

// 5.3.11 は小数点の有無で integer を判定するため、1.0 と 1e-1 を取り違える。
function normalizeIntegerType(schema: Record<string, unknown>) {
  const types = Array.isArray(schema.type) ? schema.type : [schema.type];
  if (!types.includes("integer") || types.includes("number")) return;
  const allowed = types.map((type) => (type === "integer" ? "number" : type));
  schema.type = allowed.length === 1 ? allowed[0] : allowed;
  // multipleOf は数値以外には適用されないため、null などの併記も維持できる。
  schema.allOf = [
    ...(Array.isArray(schema.allOf) ? schema.allOf : []),
    { multipleOf: 1 },
  ];
}

// 5.3.11 は小数の multipleOf を共通桁の整数に拡大して剰余を取る。
// 原稿と除数をその桁まで拡大した値が安全な整数に収まる場合だけ判定する。
function canScaleDecimals(divisors: number[], value: unknown) {
  let digits = 0;
  let largest = 0;
  const pending: unknown[] = [value, ...divisors];
  while (pending.length) {
    const item = pending.pop();
    if (typeof item === "number") {
      const [mantissa, exponent] = String(item).split("e");
      digits = Math.max(
        digits,
        (mantissa.split(".")[1]?.length ?? 0) - Number(exponent ?? 0),
      );
      largest = Math.max(largest, Math.abs(item));
    } else if (isObject(item) || Array.isArray(item)) {
      for (const child of Object.values(item)) pending.push(child);
    }
  }
  return largest <= Number.MAX_SAFE_INTEGER / 10 ** digits;
}

export function prepareRuntimeSchema(
  root: Record<string, unknown>,
  value: unknown,
) {
  const pointers = new Map<string, SchemaPointer>();
  const nodes: Record<string, unknown>[] = [];
  const patternOwners: PatternOwner[] = [];
  // examples や uniqueItems の値までスキーマと解釈しない。原稿の深さは読み込み時に制限済み。
  function collect(node: Record<string, unknown>, path: string) {
    nodes.push(node);
    const patterns = node.patternProperties;
    if (isObject(patterns)) {
      const count = Object.keys(patterns).length;
      if (count > 1 || (count === 1 && isObject(node.properties)))
        patternOwners.push({ schema: node, path, patterns });
    }
    function child(
      parent: Record<string, unknown> | unknown[],
      key: string,
      childPath: string,
    ) {
      const value: unknown = Reflect.get(parent, key);
      if (isObject(value)) {
        pointers.set(childPath, { schema: value });
        collect(value, childPath);
      } else if (typeof value === "boolean") {
        // 5.3.11 が参照先の false を空の条件に変えないよう同値のオブジェクトにする。
        pointers.set(childPath, {
          schema: value,
          normalizeBoolean: () => {
            Reflect.set(parent, key, value ? {} : { not: {} });
          },
        });
      }
    }
    for (const key of ["definitions", ...APPLICATOR_MAPS]) {
      const group = node[key];
      if (isObject(group))
        for (const name of Object.keys(group))
          child(group, name, `${path}/${key}/${pointerSegment(name)}`);
    }
    for (const key of APPLICATOR_LISTS) {
      const group = node[key];
      if (Array.isArray(group))
        group.forEach((_, i) => child(group, String(i), `${path}/${key}/${i}`));
      else if (key === "items" && Object.hasOwn(node, key))
        child(node, key, `${path}/${key}`);
    }
    for (const key of APPLICATOR_SCHEMAS) {
      if (Object.hasOwn(node, key)) child(node, key, `${path}/${key}`);
    }
  }
  collect(root, "");
  const divisors: number[] = [];
  for (const schema of nodes) {
    const issue = runtimeSchemaIssue(root, schema, pointers);
    if (issue) return issue;
    if (
      typeof schema.multipleOf === "number" &&
      !Number.isInteger(schema.multipleOf)
    )
      divisors.push(schema.multipleOf);
  }
  if (divisors.length && !canScaleDecimals(divisors, value)) return "number";
  // 元の参照先を確認してから、言語サービスの判定に影響する表現を変換する。
  const movedPatterns = new Map<string, number>();
  if (patternOwners.length) {
    const preserveMatches = schemasPreservingPatternMatches(
      root,
      nodes,
      pointers,
      patternOwners,
    );
    for (const owner of patternOwners)
      separatePatterns(owner, preserveMatches.has(owner.schema), movedPatterns);
  }
  for (const schema of nodes) {
    if (movedPatterns.size) rewritePatternReference(schema, movedPatterns);
    // 5.3.11 は非推奨の注釈を oneOf などの不一致として数える。
    delete schema.deprecated;
    delete schema.deprecationMessage;
    normalizeIntegerType(schema);
  }
}
