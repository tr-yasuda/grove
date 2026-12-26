// Limit one explicit request to four billable turns and four new disk checkouts.
export const MAX_CANDIDATES = 4;
export function reviewAllowed(
  archived: boolean,
  busy: boolean,
  current: string | undefined,
  requested: string,
  reviewed: string | null,
) {
  return (
    !archived &&
    !busy &&
    !!current &&
    current === requested &&
    reviewed !== requested
  );
}
