import type { Store } from "../../../store.ts";
import { MarkupInspections } from "../markupInspections.ts";
import { resolveFxmlReferences } from "./references.ts";

export class FxmlInspections extends MarkupInspections<
  Awaited<ReturnType<typeof resolveFxmlReferences>>
> {
  constructor(store: Store) {
    super(store, resolveFxmlReferences);
  }

  readonly api = {
    fxmlReferences: this.inspect,
    cancelFxmlReferences: this.cancel,
  };
}
