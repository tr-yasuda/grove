export type AgentEvent = {
  kind: string;
  text: string;
  id?: string;
  options?: string[];
};
export type ReviewHooks = {
  prepare: (dispatch: (commit?: () => void) => void) => Promise<void>;
  success: () => void;
};
export interface TurnAgent {
  run(prompt: string, thread?: string, hooks?: ReviewHooks): Promise<void>;
  answer(id: string, value: string, before: () => void): void;
  interrupt(): void;
  close(): void;
}
