export class TableCellLimitError extends RangeError {
  constructor() {
    super("Markdown exceeds 10,000 table cells");
  }
}

export class TableParsingLimitError extends RangeError {}
