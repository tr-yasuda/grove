import { FileEditor, type FileEditorProps } from "../editor/FileEditor.tsx";
import {
  DiffReview,
  type DiffReviewProps,
  type LoadingReview,
} from "../review/DiffReview.tsx";

type Props = FileEditorProps &
  Omit<DiffReviewProps, "before"> & { before?: string };

export function Code(props: Props | LoadingReview) {
  if ("loading" in props) return <DiffReview {...props} />;
  return props.before === undefined ? (
    <FileEditor key={props.revisionKey} {...props} />
  ) : (
    <DiffReview {...props} before={props.before} />
  );
}
