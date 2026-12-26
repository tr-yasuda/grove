export type SpecLink = { role: "implementation" | "test"; path: string };
function isLink(value: unknown): value is SpecLink {
  return (
    !!value &&
    typeof value === "object" &&
    "role" in value &&
    (value.role === "implementation" || value.role === "test") &&
    "path" in value &&
    typeof value.path === "string" &&
    !!value.path
  );
}
export function restoreLinks(value: unknown) {
  return Array.isArray(value) ? value.filter(isLink) : [];
}
export function updateLinks(
  links: SpecLink[],
  link: SpecLink,
  remove: boolean,
) {
  const remaining = links.filter(
    (row) => row.path !== link.path || row.role !== link.role,
  );
  return remove ? remaining : [...remaining, link];
}
