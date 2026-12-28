import type { JpaSource } from "./jpaSources.ts";
import type {
  SpringRepositoryType,
  SpringRepositoryUnit,
} from "./springRepositoryParser.ts";

type JavaType = {
  declaration: SpringRepositoryType;
  unit: SpringRepositoryUnit;
  file: JpaSource;
};

export type RepositoryProperty = {
  name: string;
  path: string;
  line: number;
  version: string;
};

export type RepositoryMethod = {
  name: string;
  line: number;
  properties: RepositoryProperty[];
};

const MAX_QUERY_METHOD_NAME_UNITS = 256;
const MAX_QUERY_PROPERTY_LINKS = 1024;
const JPA_REPOSITORY = "org.springframework.data.jpa.repository.JpaRepository";
const CONDITION = /^findBy([A-Z][A-Za-z0-9]*(?:_[A-Z][A-Za-z0-9]*)*)$/;
const PREDICATE_OPERATOR = /(?:And|Or|OrderBy)(?=[A-Z])|Ignor(?:ing|e)Case/;
const PREDICATE_SUFFIX =
  /(?:Between|Null|LessThan|LessThanEqual|GreaterThan|GreaterThanEqual|Before|After|Like|StartingWith|StartsWith|EndingWith|EndsWith|Empty|Containing|Contains|In|Near|Within|Matches|Regex|Exists|True|False|Not|Is|Equals)$/;

function qualify(packageName: string, name: string) {
  return packageName ? `${packageName}.${name}` : name;
}

function javaBeansName(name: string) {
  return /^[A-Z][A-Z]/.test(name)
    ? name
    : name[0].toLowerCase() + name.slice(1);
}

type PropertyField = SpringRepositoryType["fields"][number];

function propertyNames(declaration: SpringRepositoryType) {
  const properties = new Map<string, PropertyField | undefined>([
    ["class", undefined],
  ]);
  for (const field of declaration.fields) {
    const [name] = field;
    properties.set(name, properties.has(name) ? undefined : field);
  }
  for (const accessor of declaration.accessors) {
    const match = /^(?:get|set|is)([A-Za-z_$].*)$/.exec(accessor);
    if (!match) continue;
    const name = javaBeansName(match[1]);
    // Reflection looks for a field before consulting a bean property descriptor.
    if (!properties.has(name)) properties.set(name, undefined);
  }
  return properties;
}

export function repositoryProperties(
  sources: readonly { file: JpaSource; unit: SpringRepositoryUnit }[],
  activePath: string,
): RepositoryMethod[] | undefined {
  const index = new Map<string, JavaType[]>();
  const propertyCache = new WeakMap<
    SpringRepositoryType,
    ReturnType<typeof propertyNames>
  >();
  for (const { file, unit } of sources) {
    for (const declaration of unit.types) {
      const name = qualify(unit.packageName, declaration.name);
      const occurrences = index.get(name) ?? [];
      occurrences.push({ file, unit, declaration });
      index.set(name, occurrences);
    }
  }

  function resolveName(unit: SpringRepositoryUnit, name: string) {
    if (!/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/.test(name))
      return undefined;
    const head = name.split(".")[0];
    const local = qualify(unit.packageName, head);
    const imports = [
      ...new Set(
        unit.imports.filter((imported) => imported.endsWith(`.${head}`)),
      ),
    ];
    if (name !== head) {
      if (index.has(local) || imports.length) return undefined;
      return name;
    }
    if (imports.length > 1 || imports[0]?.startsWith("static "))
      return undefined;
    if (imports.length === 1) {
      if (
        unit.types.some((declaration) => declaration.name === head) &&
        imports[0] !== local
      )
        return undefined;
      return imports[0];
    }
    return local;
  }

  function resolveType(owner: JavaType, name: string) {
    const qualified = resolveName(owner.unit, name);
    if (qualified === undefined) return undefined;
    const found = index.get(qualified);
    return found?.length === 1 ? found[0] : undefined;
  }

  function resolveProperties(
    type: JavaType,
    expression: string,
    following: string[],
  ): RepositoryProperty[] | undefined {
    const { declaration } = type;
    if (declaration.opaque) return undefined;
    let names = propertyCache.get(declaration);
    if (!names) {
      names = propertyNames(declaration);
      propertyCache.set(declaration, names);
    }
    let candidate = expression;
    let tail = "";
    for (;;) {
      const standard = javaBeansName(candidate);
      const fallback = candidate[0].toLowerCase() + candidate.slice(1);
      for (const name of new Set([standard, fallback])) {
        if (!names.has(name)) continue;
        const field = names.get(name);
        if (!field) return undefined;
        const [, fieldType, line, navigable] = field;
        if (!navigable) return undefined;
        // Older Spring Data Commons versions resume after "_" from this segment's head.
        // Newer versions resume from its leaf, so a split here can change the target.
        if (tail && following.length > 0) return undefined;
        const property = {
          name,
          line,
          path: type.file.path,
          version: type.file.version,
        };
        const [next, ...rest] = tail ? [tail, ...following] : following;
        if (!next) return [property];
        const nextType = resolveType(type, fieldType);
        const nested = nextType && resolveProperties(nextType, next, rest);
        // Spring Data stops splitting once a property exists, even if its tail fails.
        return nested ? [property, ...nested] : undefined;
      }
      const boundary = candidate.search(/[A-Z][a-z0-9]*$/);
      if (boundary <= 0) return undefined;
      tail = candidate.slice(boundary) + tail;
      candidate = candidate.slice(0, boundary);
    }
  }

  const result: RepositoryMethod[] = [];
  let links = 0;
  if (index.has(JPA_REPOSITORY)) return result;
  for (const occurrences of index.values()) {
    if (occurrences.length !== 1) continue;
    const [repository] = occurrences;
    if (repository.file.path !== activePath) continue;
    const [base, entity] = repository.declaration.bases;
    if (!base || resolveName(repository.unit, base) !== JPA_REPOSITORY)
      continue;
    const domain = resolveType(repository, entity);
    if (!domain) continue;
    for (const [name, line] of repository.declaration.methods) {
      if (name.length > MAX_QUERY_METHOD_NAME_UNITS) continue;
      const predicate = CONDITION.exec(name)?.[1];
      if (
        !predicate ||
        name === "findById" ||
        PREDICATE_OPERATOR.test(predicate) ||
        PREDICATE_SUFFIX.test(predicate)
      )
        continue;
      const [first, ...rest] = predicate.split("_");
      const properties = resolveProperties(domain, first, rest);
      if (!properties) continue;
      links += properties.length;
      if (links > MAX_QUERY_PROPERTY_LINKS) return undefined;
      result.push({ name, line, properties });
    }
  }
  return result;
}
