import { FileEditor, type FileEditorProps } from "../editor/FileEditor.tsx";
import { DiffReview, type DiffReviewProps } from "../review/DiffReview.tsx";

type Props = FileEditorProps &
	Omit<DiffReviewProps, "before"> & { before?: string };

export function Code(props: Props) {
	return props.before === undefined ? (
		<FileEditor {...props} />
	) : (
		<DiffReview {...props} before={props.before} />
	);
}
