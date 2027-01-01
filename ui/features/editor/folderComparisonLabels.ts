import type {
  ComparisonMode,
  FolderRow,
} from "../../../src/modules/folderComparison/contract.ts";
import { tr } from "../../shared/ja.ts";
export function statusLabel(status: FolderRow["status"], mode: ComparisonMode) {
  switch (status) {
    case "left":
      return tr("左のみ", "Left only");
    case "right":
      return tr("右のみ", "Right only");
    case "different":
      return mode === "bytes" || mode === "text"
        ? tr("内容が異なる", "Contents differ")
        : tr("この基準で異なる", "Different by this criterion");
    case "same":
      return tr("この基準で一致", "Match by this criterion");
    case "unavailable":
      return tr("比較できません", "Could not compare");
  }
}

export function shownStatus(status: FolderRow["status"], swapped: boolean) {
  if (!swapped) return status;
  if (status === "left") return "right";
  if (status === "right") return "left";
  return status;
}
