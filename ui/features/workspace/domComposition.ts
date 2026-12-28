export function observeDomComposition(
  begin: (event: CompositionEvent) => void,
  end: (event: CompositionEvent) => void,
) {
  window.addEventListener("compositionstart", begin, true);
  window.addEventListener("compositionend", end, true);
  return () => {
    window.removeEventListener("compositionstart", begin, true);
    window.removeEventListener("compositionend", end, true);
  };
}
