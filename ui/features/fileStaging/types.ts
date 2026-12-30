import type { Api } from "../../../src/service.ts";

export type Listing = Awaited<ReturnType<Api["fileStagePaths"]>>;
export type Preview = Awaited<ReturnType<Api["fileStagePreview"]>>;
export type UndoPreview = Awaited<ReturnType<Api["fileStageUndoPreview"]>>;
export type Undo = NonNullable<Awaited<ReturnType<Api["fileStageLast"]>>>;
export type Selection = Pick<Preview, "path" | "action">;
