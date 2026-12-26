export function canMerge(
  current: boolean,
  mergeable: boolean,
  approved: boolean,
  checksPassed: boolean,
) {
  return current && mergeable && approved && checksPassed;
}
