export type ComparisonMode = "bytes" | "text" | "size" | "modified";
export type FolderRow = {
  id: number;
  path: string;
  directory?: true;
  status: "left" | "right" | "different" | "same" | "unavailable";
  reason?:
    | "unsupported"
    | "unreadable"
    | "limit"
    | "changed"
    | "encoding"
    | "nameEncoding"
    | "type";
  left?: { size: number; modifiedNs: string };
  right?: { size: number; modifiedNs: string };
};
export type FolderResult = {
  revision: string;
  left: string;
  right: string;
  mode: ComparisonMode;
  incomplete: boolean;
  rows: FolderRow[];
};
export type FolderDetail =
  | { status: "ready"; left: string; right: string }
  | { status: "changed" | "binary" | "large" | "unavailable" };
export type FolderApi = {
  chooseComparisonFolders: (
    session: string,
  ) => Promise<FolderResult | undefined>;
  refreshComparisonFolders: (
    session: string,
    mode: ComparisonMode,
  ) => Promise<FolderResult>;
  readFolderDifference: (
    session: string,
    revision: string,
    id: number,
  ) => Promise<FolderDetail>;
  closeFolderComparison: (session: string) => void;
};
