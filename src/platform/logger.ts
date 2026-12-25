import loglevel from "loglevel";
export const logger = loglevel.getLogger("grove");
logger.setDefaultLevel("info");

// Provider errors may contain prompts or subprocess output.
export function logSessionFailure(sessionId: string, failure: unknown) {
  logger.error("Failed to persist session", {
    sessionId,
    category: failure instanceof Error ? failure.constructor.name : "Unknown",
  });
}
