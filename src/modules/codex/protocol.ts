export type AgentEvent = {
  kind: string;
  text: string;
  id?: string;
  options?: string[];
  fileApproval?: { changes: FileChange[]; reason?: string };
};
export type FileChange = { path: string; diff?: string };
export type PendingPatch = { json: string; changes: FileChange[] };
export type RequestId = string | number;
export type Question = {
  id: string;
  question: string;
  isSecret?: boolean;
  options?: { label: string; description?: string }[];
};
export type TurnError = {
  message: string;
  authenticationRejected?: boolean;
};
export type Turn = { id: string; status: string; error?: TurnError };
export type TurnItem = {
  id: string;
  type: string;
  text?: string;
  status?: string;
  command?: string;
  exitCode?: number | null;
  aggregatedOutput?: string;
  tool?: string;
  server?: string;
  changes?: FileChange[];
};
export type ServerParams = {
  reason?: unknown;
  willRetry?: boolean;
  threadId?: string;
  turnId?: string;
  turn?: Turn;
  item?: TurnItem;
  itemId?: string;
  changes?: TurnItem["changes"];
  requestId?: RequestId;
  questions?: Question[];
  permissions?: object;
  availableDecisions?: unknown[];
  delta?: string;
  error?: TurnError;
  message?: string;
};
export type ServerMessage = {
  id?: RequestId;
  method?: string;
  params?: ServerParams;
  error?: { message: string };
  result?: { thread?: { id: string }; cwd?: string; turn?: Turn };
};
