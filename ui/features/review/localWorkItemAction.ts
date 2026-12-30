import type {
  LocalWorkItemOperation,
  LocalWorkItemSelection,
} from "../../../src/modules/localWorkItems/contracts.ts";
import { textVersion } from "../editor/textVersion.ts";

export type DisplayedWorkItemDiff = Omit<
  LocalWorkItemSelection,
  "beforeVersion" | "afterVersion"
> & {
  before: string;
  after: string;
};
type DisplayedLink = { id: string; selection: DisplayedWorkItemDiff };
type Create = Extract<LocalWorkItemOperation, { kind: "create" }>;
type AddLink = Extract<LocalWorkItemOperation, { kind: "link" }>;
export type WorkItemAction =
  | (Omit<Create, "link"> & { link?: DisplayedLink })
  | (Omit<AddLink, "link"> & { link: DisplayedLink })
  | Extract<LocalWorkItemOperation, { kind: "status" }>;

async function versionLink({ id, selection }: DisplayedLink) {
  const { before, after, ...file } = selection;
  const [beforeVersion, afterVersion] = await Promise.all([
    textVersion(before),
    textVersion(after),
  ]);
  return { id, selection: { ...file, beforeVersion, afterVersion } };
}

export async function versionWorkItemAction(
  action: WorkItemAction,
): Promise<LocalWorkItemOperation> {
  if (action.kind === "status") return action;
  if (action.kind === "create")
    return { ...action, link: action.link && (await versionLink(action.link)) };
  return { ...action, link: await versionLink(action.link) };
}
