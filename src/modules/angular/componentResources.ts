import { parse, type ParserPlugin, type parseExpression } from "@babel/parser";
import { posix } from "node:path";
import { validatePath } from "../git/validation.ts";

export type ComponentResource = {
  kind: "template" | "style";
  path: string;
};

type Component = {
  name: string;
  offset: number;
  resources: ComponentResource[];
  unresolved: boolean;
};

type Expression = ReturnType<typeof parseExpression>;
type Call = Extract<Expression, { type: "CallExpression" }>;
type ObjectLiteral = Extract<Expression, { type: "ObjectExpression" }>;
type Property = Extract<
  ObjectLiteral["properties"][number],
  { type: "ObjectProperty" }
>;
type ArrayLiteral = Extract<Expression, { type: "ArrayExpression" }>;

function withoutTypeSyntax(
  value:
    | Call["arguments"][number]
    | Property["value"]
    | ArrayLiteral["elements"][number]
    | undefined,
) {
  while (
    value?.type === "TSAsExpression" ||
    value?.type === "TSSatisfiesExpression" ||
    value?.type === "TSNonNullExpression" ||
    value?.type === "TSTypeAssertion"
  )
    value = value.expression;
  return value;
}

function resourcePath(sourcePath: string, reference: string) {
  if (
    !reference ||
    /[\\\0\r\n]/.test(reference) ||
    posix.isAbsolute(reference) ||
    /^[a-z][a-z0-9+.-]*:/i.test(reference)
  )
    return;
  const path = posix.join(posix.dirname(sourcePath), reference);
  try {
    validatePath(path);
    return path;
  } catch {
    return;
  }
}

function angularSyntax(sourcePath: string, text: string) {
  const languagePlugins: ParserPlugin[] = [];
  if (/\.(?:[cm]?ts|tsx)$/i.test(sourcePath))
    languagePlugins.push("typescript");
  if (/\.[jt]sx$/i.test(sourcePath)) languagePlugins.push("jsx");
  try {
    return parse(text, {
      sourceType: "unambiguous",
      plugins: ["decorators-legacy", ...languagePlugins],
    }).program.body;
  } catch (legacyError) {
    // Legacy mode rejects decorators after export. The newer parser can retain
    // Angular's TypeScript parameter decorators when recovering that syntax alone.
    const parsed = parse(text, {
      sourceType: "unambiguous",
      plugins: ["decorators", ...languagePlugins],
      errorRecovery: true,
    });
    if (
      parsed.errors?.some(
        (error) => error.reasonCode !== "UnsupportedParameterDecorator",
      )
    )
      throw legacyError;
    return parsed.program.body;
  }
}

export function angularComponents(sourcePath: string, text: string) {
  const body = angularSyntax(sourcePath, text);
  const componentImports = new Set<string>();
  const namespaceImports = new Set<string>();
  for (const node of body) {
    if (
      node.type !== "ImportDeclaration" ||
      node.importKind === "type" ||
      node.source.value !== "@angular/core"
    )
      continue;
    for (const binding of node.specifiers) {
      if (binding.type === "ImportNamespaceSpecifier")
        namespaceImports.add(binding.local.name);
      if (
        binding.type === "ImportSpecifier" &&
        binding.importKind !== "type" &&
        (binding.imported.type === "Identifier"
          ? binding.imported.name
          : binding.imported.value) === "Component"
      )
        componentImports.add(binding.local.name);
    }
  }

  const components: Component[] = [];
  for (const node of body) {
    const declaration =
      node.type === "ExportNamedDeclaration" ||
      node.type === "ExportDefaultDeclaration"
        ? node.declaration
        : node;
    if (declaration?.type !== "ClassDeclaration") continue;
    for (const { expression } of declaration.decorators ?? []) {
      if (expression.type !== "CallExpression") continue;
      const { callee } = expression;
      if (
        !(callee.type === "Identifier" && componentImports.has(callee.name)) &&
        !(
          callee.type === "MemberExpression" &&
          !callee.computed &&
          callee.object.type === "Identifier" &&
          namespaceImports.has(callee.object.name) &&
          callee.property.type === "Identifier" &&
          callee.property.name === "Component"
        )
      )
        continue;
      const metadata = withoutTypeSyntax(expression.arguments[0]);
      const component: Component = {
        name: declaration.id?.name ?? "default",
        offset: declaration.id?.start ?? declaration.start ?? 0,
        resources: [],
        unresolved: false,
      };
      components.push(component);
      if (
        metadata?.type !== "ObjectExpression" ||
        metadata.properties.some(
          (property) => property.type === "SpreadElement" || property.computed,
        )
      ) {
        component.unresolved = true;
        continue;
      }
      const namedProperties = metadata.properties.filter(
        (property) => property.type !== "SpreadElement",
      );
      const fields = new Set<string>();
      const resources = new Map<string, ComponentResource>();
      for (const property of namedProperties) {
        const field =
          property.key.type === "Identifier"
            ? property.key.name
            : property.key.type === "StringLiteral"
              ? property.key.value
              : undefined;
        if (
          field !== "templateUrl" &&
          field !== "styleUrl" &&
          field !== "styleUrls"
        )
          continue;
        if (
          fields.has(field) ||
          (field === "styleUrl" && fields.has("styleUrls")) ||
          (field === "styleUrls" && fields.has("styleUrl"))
        ) {
          resources.clear();
          component.unresolved = true;
          break;
        }
        fields.add(field);
        if (property.type !== "ObjectProperty") {
          component.unresolved = true;
          continue;
        }
        const fieldValue = withoutTypeSyntax(property.value);
        const values =
          field === "styleUrls"
            ? fieldValue?.type === "ArrayExpression" && fieldValue.elements
            : [fieldValue];
        if (!values) {
          component.unresolved = true;
          continue;
        }
        const kind = field === "templateUrl" ? "template" : "style";
        for (const entry of values) {
          const value = withoutTypeSyntax(entry);
          const reference =
            value?.type === "StringLiteral"
              ? value.value
              : value?.type === "TemplateLiteral" &&
                  value.expressions.length === 0
                ? value.quasis[0]?.value.cooked
                : undefined;
          const path = reference && resourcePath(sourcePath, reference);
          if (!path) {
            component.unresolved = true;
            continue;
          }
          resources.set(`${kind}:${path}`, { kind, path });
        }
      }
      component.resources = [...resources.values()];
    }
  }
  return components;
}
