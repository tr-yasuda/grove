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

function runtimeSchemaIssue(
  root: Record<string, unknown>,
  node: Record<string, unknown>,
  schemaPointers: ReadonlyMap<string, (() => void) | null>,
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
        const normalize = schemaPointers.get(fragment);
        if (normalize === undefined) return "reference";
        normalize?.();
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

// 5.3.11 は properties または最初のパターンに一致したキーを後の検査から除く。
// 各条件を独立に検査し、内部参照と additionalProperties のために元の定義も残す。
function separatePatterns(schema: Record<string, unknown>) {
  const patterns = schema.patternProperties;
  if (!isObject(patterns)) return;
  const entries = Object.entries(patterns);
  if (entries.length < 2 && !schema.properties) return;
  const conditions = entries.map(([key, value]) => ({
    patternProperties: { [key]: value },
  }));
  schema.allOf = [
    ...(Array.isArray(schema.allOf) ? schema.allOf : []),
    ...conditions,
  ];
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
  const pointers = new Map<string, (() => void) | null>();
  const nodes: Record<string, unknown>[] = [];
  // examples や uniqueItems の値までスキーマと解釈しない。原稿の深さは読み込み時に制限済み。
  function collect(node: Record<string, unknown>, path: string) {
    nodes.push(node);
    function child(
      parent: Record<string, unknown> | unknown[],
      key: string,
      path: string,
    ) {
      const value: unknown = Reflect.get(parent, key);
      if (isObject(value)) {
        pointers.set(path, null);
        collect(value, path);
      } else if (typeof value === "boolean") {
        // 5.3.11 が参照先の false を空の条件に変えないよう同値のオブジェクトにする。
        pointers.set(path, () => {
          Reflect.set(parent, key, value ? {} : { not: {} });
        });
      }
    }
    for (const key of [
      "definitions",
      "properties",
      "patternProperties",
      "dependencies",
    ]) {
      const group = node[key];
      if (isObject(group))
        for (const name of Object.keys(group)) {
          const segment = name.replaceAll("~", "~0").replaceAll("/", "~1");
          child(group, name, path + "/" + key + "/" + segment);
        }
    }
    for (const key of ["allOf", "anyOf", "oneOf", "items"]) {
      const group = node[key];
      if (Array.isArray(group))
        group.forEach((_, i) =>
          child(group, String(i), path + "/" + key + "/" + i),
        );
      else if (key === "items" && Object.hasOwn(node, key))
        child(node, key, path + "/" + key);
    }
    for (const key of [
      "additionalItems",
      "additionalProperties",
      "contains",
      "if",
      "then",
      "else",
      "not",
      "propertyNames",
    ]) {
      if (Object.hasOwn(node, key)) child(node, key, path + "/" + key);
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
  for (const schema of nodes) {
    // 5.3.11 は非推奨の注釈を oneOf などの不一致として数える。
    delete schema.deprecated;
    delete schema.deprecationMessage;
    separatePatterns(schema);
    normalizeIntegerType(schema);
  }
}
