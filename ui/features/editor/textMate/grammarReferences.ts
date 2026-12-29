import type { IRawGrammar } from "vscode-textmate";

type Rule = IRawGrammar["patterns"][number];
type Repository = IRawGrammar["repository"];
const MAX_REFERENCE_CONTEXTS = 16_384;
const MAX_REPOSITORY_LAYERS = 64;
const MAX_INCLUDE_DEPTH = 256;

type IncludeStep = {
  rule: Rule;
  context: string;
  previous?: IncludeStep;
  depth: number;
};

type Visit = {
  rule: Rule;
  repositories: readonly Repository[];
  pattern: boolean;
  self: IRawGrammar;
  base: IRawGrammar;
  chain?: IncludeStep;
};

export function validateIncludes(
  grammars: ReadonlyMap<string, IRawGrammar>,
  entryScopes: ReadonlySet<string>,
) {
  const pending: Visit[] = [];
  const repositoryIds = new Map<Repository, number>();
  const checked = new Map<Rule, Set<string>>();
  let visits = 0;
  const invalidInclude = () => Error("TextMate 文法の参照を解決できません。");

  function grammarRoot(
    grammar: IRawGrammar,
    base = grammar,
    chain?: IncludeStep,
  ) {
    const repositories = grammar.repository ? [grammar.repository] : [];
    const context = { repositories, pattern: false, self: grammar, base };
    pending.push({ ...context, rule: grammar, chain });
    for (const injection of Object.values(grammar.injections ?? {}))
      pending.push({ ...context, rule: injection });
  }

  for (const scope of entryScopes) grammarRoot(grammars.get(scope)!);
  while (pending.length) {
    const { rule, repositories, pattern, self, base, chain } = pending.pop()!;
    if (
      ++visits > MAX_REFERENCE_CONTEXTS ||
      repositories.length > MAX_REPOSITORY_LAYERS
    )
      throw invalidInclude();
    const identity = repositories.map((repository) => {
      if (!repositoryIds.has(repository))
        repositoryIds.set(repository, repositoryIds.size);
      return repositoryIds.get(repository);
    });
    const context = `${self.scopeName}:${base.scopeName}:${pattern}:${identity.join(",")}`;
    for (let step = chain; step; step = step.previous)
      if (step.rule === rule && step.context === context)
        throw Error("TextMate 文法の参照が循環しています。");
    const depth = (chain?.depth ?? 0) + 1;
    if (depth > MAX_INCLUDE_DEPTH) throw invalidInclude();
    const contexts = checked.get(rule) ?? new Set<string>();
    if (contexts.has(context)) continue;
    contexts.add(context);
    checked.set(rule, contexts);

    // TextMate processes includes in pattern arrays before compiling the child
    // rule. Other includes can see the repository of the rule being compiled.
    const compiledRepositories =
      !pattern || !rule.include
        ? withRepository(
            repositories,
            !rule.match && rule.begin === undefined
              ? rule.repository
              : undefined,
          )
        : repositories;
    const include = rule.include;
    const frame = { self, base };
    const next = { rule, context, previous: chain, depth };
    if (
      include !== undefined &&
      (pattern || (!rule.patterns && !rule.match && rule.begin === undefined))
    ) {
      if (include === "$self" || include === "$base") {
        const owner = include === "$self" ? self : base;
        pending.push({
          ...frame,
          self: owner,
          rule: owner,
          repositories: compiledRepositories,
          pattern: false,
          chain: next,
        });
        continue;
      }
      const separator = include.indexOf("#");
      if (separator === 0) {
        const name = include.slice(1);
        const repository = compiledRepositories.find((candidate) =>
          Object.hasOwn(candidate, name),
        );
        if (!name || !repository) throw invalidInclude();
        pending.push({
          ...frame,
          rule: repository[name],
          repositories: compiledRepositories,
          pattern: false,
          chain: next,
        });
      } else {
        const target = grammars.get(
          separator < 0 ? include : include.slice(0, separator),
        );
        if (!target) throw invalidInclude();
        if (separator < 0) {
          grammarRoot(target, base, next);
        } else {
          const name = include.slice(separator + 1);
          if (
            !name ||
            !target.repository ||
            !Object.hasOwn(target.repository, name)
          )
            throw invalidInclude();
          pending.push({
            self: target,
            base,
            rule: target.repository[name],
            repositories: [target.repository],
            pattern: false,
            chain: next,
          });
        }
      }
      continue;
    }
    // Include-only rules are flattened recursively before searching the text.
    // A begin rule starts its child scan separately, so its children start a new chain.
    if (!rule.match)
      for (const child of rule.patterns ?? [])
        pending.push({
          ...frame,
          rule: child,
          repositories: compiledRepositories,
          pattern: true,
          chain: rule.begin === undefined ? next : undefined,
        });
    for (const captures of [
      rule.captures,
      rule.beginCaptures,
      rule.endCaptures,
      rule.whileCaptures,
    ])
      for (const capture of Object.values(captures ?? {}))
        pending.push({
          ...frame,
          rule: capture,
          repositories: compiledRepositories,
          pattern: false,
        });
  }
}

function withRepository(
  repositories: readonly Repository[],
  local?: Repository,
) {
  if (!local || repositories[0] === local) return repositories;
  return [local, ...repositories.filter((repository) => repository !== local)];
}
