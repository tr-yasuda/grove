import { Tokenizer } from "marked";
import {
  TableCellLimitError,
  TableParsingLimitError,
} from "./markdownTableLimit.ts";

export const maxTableCells = 10_000;

// Marked pads every short row to the delimiter width before rendering.
// Bound that allocation before tokenization, including tables nested in quotes.
export class BoundedTableTokenizer extends Tokenizer {
  // A lazy continuation in a blockquote can cause Marked to parse a list
  // again. Allow repeated parsing separately from the final output budget.
  private remainingWork = maxTableCells * 4;
  override table(source: string) {
    const header = this.rules.other.tableHeader.exec(source);
    if (!header || !this.rules.other.tableDelimiter.test(header[2])) return;
    const match = this.rules.block.table.exec(source);
    if (!match) return;
    const columns = match[2]
      .replace(this.rules.other.tableAlignChars, "")
      .split("|").length;
    const body = match[3] ?? "";
    const rows = this.rules.other.tableContent.test(body)
      ? body.replace(this.rules.other.tableRowBlankLine, "").split("\n").length
      : 0;
    const cells = columns * (rows + 1);
    if (cells > maxTableCells || cells > this.remainingWork) {
      // A mismatched header is a paragraph. Let Marked check escaped pipes
      // on the two header lines without expanding the body.
      if (!super.table(header[1] + "\n" + header[2])) return;
      if (cells > maxTableCells) throw new TableCellLimitError();
      throw new TableParsingLimitError("Markdown table parsing limit");
    }
    const table = super.table(source);
    if (table)
      this.remainingWork -= table.header.length * (table.rows.length + 1);
    return table;
  }
}
