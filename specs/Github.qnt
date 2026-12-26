module Github {
  pure def allowed(mask: int): bool = mask == 15
  pure def complete(count: int): bool = 1.to(99).contains(count)

  // Same repository (ignoring case) and PR number share a single slot,
  // independent of the requested merge method.
  pure def dispatch(method: str, sameRepo: bool, sameNumber: bool, busy: bool): str =
    if (not(Set("merge","squash","rebase").contains(method))) "invalid"
    else if (busy and sameRepo and sameNumber) "busy"
    else method
}
