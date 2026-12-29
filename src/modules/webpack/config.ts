import { parse, type ParserOptions } from "@babel/parser";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

type Statement = ReturnType<typeof parse>["program"]["body"][number];
type Expression = Extract<
  Statement,
  { type: "ExpressionStatement" }
>["expression"];
type ObjectProperty = Extract<
  Extract<Expression, { type: "ObjectExpression" }>["properties"][number],
  { type: "ObjectProperty" }
>;
type ConfigValue = ObjectProperty["value"];
type PathOperation = "resolve" | "join" | "dirname" | "fileURLToPath";

type Bindings = {
  filename: string;
  commonJs: boolean;
  pathModules: Set<string>;
  operations: Map<string, PathOperation>;
  constants: Map<string, string>;
};

const defaultExtensions = [".js", ".json", ".wasm"];
const supportedResolveOptions = new Set(["alias", "extensions"]);

function staticProperties(expression: ConfigValue) {
  if (expression.type !== "ObjectExpression") return;
  const properties = new Map<string, ConfigValue>();
  for (const property of expression.properties) {
    if (property.type !== "ObjectProperty" || property.computed) return;
    const key =
      property.key.type === "Identifier"
        ? property.key.name
        : property.key.type === "StringLiteral"
          ? property.key.value
          : property.key.type === "NumericLiteral"
            ? String(property.key.value)
            : undefined;
    if (key === undefined || properties.has(key) || key === "__proto__") return;
    properties.set(key, property.value);
  }
  return properties;
}

function commonJsExport(statement: Statement) {
  if (statement.type !== "ExpressionStatement") return;
  const { expression } = statement;
  if (expression.type !== "AssignmentExpression" || expression.operator !== "=")
    return;
  const target = expression.left;
  if (
    target.type === "MemberExpression" &&
    !target.computed &&
    target.object.type === "Identifier" &&
    target.object.name === "module" &&
    target.property.type === "Identifier" &&
    target.property.name === "exports"
  )
    return expression.right;
}

function pathModule(name: string) {
  return name === "path" || name === "node:path";
}

function pathOperation(name: string) {
  if (name === "resolve" || name === "join" || name === "dirname") return name;
}

function pathRequire(initializer: Expression | undefined | null) {
  return (
    initializer?.type === "CallExpression" &&
    initializer.callee.type === "Identifier" &&
    initializer.callee.name === "require" &&
    initializer.arguments.length === 1 &&
    initializer.arguments[0].type === "StringLiteral" &&
    pathModule(initializer.arguments[0].value)
  );
}

function bindImport(
  statement: Extract<Statement, { type: "ImportDeclaration" }>,
  bindings: Bindings,
) {
  if (statement.importKind === "type") return;
  const moduleName = statement.source.value;
  for (const item of statement.specifiers) {
    const name = item.local.name;
    if (item.type === "ImportSpecifier") {
      if (item.importKind === "type" || item.imported.type !== "Identifier")
        continue;
      const imported = item.imported.name;
      const operation = pathModule(moduleName)
        ? pathOperation(imported)
        : (moduleName === "node:url" || moduleName === "url") &&
            imported === "fileURLToPath"
          ? imported
          : undefined;
      if (operation) bindings.operations.set(name, operation);
    } else if (pathModule(moduleName)) {
      bindings.pathModules.add(name);
    }
  }
}

function importedPathOperation(expression: Expression, bindings: Bindings) {
  if (expression.type === "Identifier")
    return bindings.operations.get(expression.name);
  if (
    expression.type === "MemberExpression" &&
    !expression.computed &&
    expression.object.type === "Identifier" &&
    bindings.pathModules.has(expression.object.name) &&
    expression.property.type === "Identifier"
  )
    return pathOperation(expression.property.name);
}

function staticString(
  expression: ConfigValue,
  bindings: Bindings,
): string | undefined {
  if (expression.type === "StringLiteral") return expression.value;
  if (expression.type === "Identifier") {
    if (bindings.commonJs && expression.name === "__dirname")
      return dirname(bindings.filename);
    return bindings.constants.get(expression.name);
  }
  if (expression.type === "MemberExpression") {
    if (
      !bindings.commonJs &&
      !expression.computed &&
      expression.object.type === "MetaProperty" &&
      expression.object.meta.name === "import" &&
      expression.object.property.name === "meta" &&
      expression.property.type === "Identifier"
    ) {
      if (expression.property.name === "url")
        return pathToFileURL(bindings.filename).href;
      if (expression.property.name === "dirname")
        return dirname(bindings.filename);
    }
    return;
  }
  if (
    expression.type !== "CallExpression" ||
    expression.callee.type === "Super" ||
    expression.callee.type === "Import" ||
    expression.callee.type === "V8IntrinsicIdentifier"
  )
    return;
  const operation = importedPathOperation(expression.callee, bindings);
  if (!operation) return;
  const args: string[] = [];
  for (const argument of expression.arguments) {
    if (
      argument.type === "SpreadElement" ||
      argument.type === "ArgumentPlaceholder"
    )
      return;
    const value = staticString(argument, bindings);
    if (value === undefined || value.includes("\0")) return;
    args.push(value);
  }
  switch (operation) {
    case "resolve":
      if (args.some((path) => isAbsolute(path))) return resolve(...args);
      return;
    case "join":
      if (args.length) return join(...args);
      return;
    case "dirname":
      if (args.length === 1) return dirname(args[0]);
      return;
    case "fileURLToPath":
      if (
        args.length === 1 &&
        args[0] === pathToFileURL(bindings.filename).href
      )
        return fileURLToPath(args[0]);
  }
}

function configuredExtensions(value: ConfigValue | undefined) {
  if (value === undefined) return defaultExtensions;
  if (value.type !== "ArrayExpression") return;
  const extensions: string[] = [];
  for (const extension of value.elements) {
    if (extension?.type !== "StringLiteral") return;
    if (extension.value === "...") extensions.push(...defaultExtensions);
    else if (/^\.[^/\\\0?#]+$/.test(extension.value))
      extensions.push(extension.value);
    else return;
  }
  return extensions;
}

function configObject(statements: readonly Statement[], bindings: Bindings) {
  const last = statements.at(-1);
  if (!last) return;
  const exported = bindings.commonJs
    ? commonJsExport(last)
    : last.type === "ExportDefaultDeclaration" &&
        last.declaration.type === "ObjectExpression"
      ? last.declaration
      : undefined;
  if (!exported) return;

  for (const statement of statements.slice(0, -1)) {
    if (statement.type === "ImportDeclaration") {
      bindImport(statement, bindings);
      continue;
    }
    if (statement.type !== "VariableDeclaration" || statement.kind !== "const")
      return;
    for (const { id, init } of statement.declarations) {
      if (
        id.type !== "Identifier" ||
        ["module", "require"].includes(id.name) ||
        (bindings.commonJs && id.name === "__dirname")
      )
        return;
      if (bindings.commonJs && pathRequire(init)) {
        bindings.pathModules.add(id.name);
      } else if (init) {
        const value = staticString(init, bindings);
        if (value !== undefined) bindings.constants.set(id.name, value);
      }
    }
  }
  return staticProperties(exported);
}

function aliasPaths(value: ConfigValue, bindings: Bindings) {
  if (value.type === "BooleanLiteral" && !value.value) return [];
  const targets = value.type === "ArrayExpression" ? value.elements : [value];
  const paths: string[] = [];
  for (const target of targets) {
    if (!target || target.type === "SpreadElement") return;
    const path = staticString(target, bindings);
    if (path === undefined) return;
    paths.push(path);
  }
  return paths;
}

function ruleMayOverrideResolution(rules: ConfigValue | undefined): boolean {
  if (!rules) return false;
  if (rules.type !== "ArrayExpression") return true;
  return rules.elements.some((rule) => {
    if (!rule || rule.type === "SpreadElement") return true;
    if (
      rule.type === "NullLiteral" ||
      (rule.type === "BooleanLiteral" && !rule.value)
    )
      return false;
    const properties = staticProperties(rule);
    return (
      !properties ||
      properties.has("resolve") ||
      ruleMayOverrideResolution(properties.get("rules")) ||
      ruleMayOverrideResolution(properties.get("oneOf"))
    );
  });
}

export function readWebpackConfig(path: string, source: string) {
  const options: ParserOptions = {
    sourceType: "unambiguous",
    plugins: /\.[cm]?ts$/i.test(path) ? ["typescript"] : [],
  };
  let program;
  try {
    program = parse(source, options).program;
  } catch {
    return;
  }
  const bindings: Bindings = {
    filename: path,
    commonJs: program.sourceType !== "module",
    pathModules: new Set(),
    operations: new Map(),
    constants: new Map(),
  };
  const properties = configObject(program.body, bindings);
  if (!properties) return;
  const resolver = properties.get("resolve");
  const settings = resolver
    ? staticProperties(resolver)
    : new Map<string, ConfigValue>();
  if (!settings) return;
  const alias = settings.get("alias");
  const entries = alias
    ? staticProperties(alias)
    : new Map<string, ConfigValue>();
  const extensions = configuredExtensions(settings.get("extensions"));
  if (!entries || !extensions) return;
  const plugins = properties.get("plugins");
  const hasPlugins =
    plugins !== undefined &&
    (plugins.type !== "ArrayExpression" || plugins.elements.length > 0);
  const moduleOptions = properties.get("module");
  const moduleSettings = moduleOptions
    ? staticProperties(moduleOptions)
    : new Map<string, ConfigValue>();
  const aliases = new Map<string, string[] | undefined>();
  for (const [name, value] of Object.entries(Object.fromEntries(entries)))
    aliases.set(name, aliasPaths(value, bindings));
  return {
    aliases,
    extensions,
    hasCustomResolution:
      hasPlugins ||
      [...settings.keys()].some(
        (option) => !supportedResolveOptions.has(option),
      ) ||
      !moduleSettings ||
      moduleSettings.has("defaultRules") ||
      ruleMayOverrideResolution(moduleSettings.get("rules")),
  };
}
