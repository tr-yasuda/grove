export const PROMPT_COPY_PREFIX = "grove.prompt.copy.";

export function storageQuotaExceeded(error: unknown) {
  return error instanceof DOMException && error.name === "QuotaExceededError";
}

export class ProtectedPromptCopyQuotaError extends Error {}

function copyConfirmation(key: string) {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null")?.confirmed === 1;
  } catch {
    return false;
  }
}

export function setItemProtectingDrafts(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch (error) {
    if (!storageQuotaExceeded(error)) throw error;
    const keys = Array.from({ length: localStorage.length }, (_, index) =>
      localStorage.key(index),
    );
    let protectedCopy = false;
    for (const candidate of keys) {
      if (
        candidate === null ||
        candidate === key ||
        !candidate.startsWith(PROMPT_COPY_PREFIX)
      )
        continue;
      if (!copyConfirmation(candidate)) {
        protectedCopy = true;
        continue;
      }
      localStorage.removeItem(candidate);
      try {
        localStorage.setItem(key, value);
        return;
      } catch (retry) {
        if (!storageQuotaExceeded(retry)) throw retry;
      }
    }
    if (protectedCopy)
      throw new ProtectedPromptCopyQuotaError(
        "未確定の依頼文の控えが残っています。",
      );
    throw error;
  }
}
