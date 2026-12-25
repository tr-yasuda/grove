import { useEffect, useState } from "react";
import { call } from "../../shared/bridge.ts";

type PreviewSource = {
	id: string;
	current?: string;
	previous?: string;
	editing: boolean;
	base: string;
	rev: string;
};

export function usePreview({
	id,
	current,
	previous,
	editing,
	base,
	rev,
}: PreviewSource) {
	const [preview, setPreview] = useState<{
		key: string;
		before?: string;
		after: string;
	}>();
	const [failure, setFailure] = useState<{ key: string; message: string }>();
	const [attempt, setAttempt] = useState(0);
	const isImage = editing && /\.(png|jpe?g|gif|webp|ico)$/i.test(current || "");
	const compiled = editing && /\.class$/i.test(current || "");
	const key = JSON.stringify([
		id,
		current,
		previous,
		editing ? null : [base, rev],
	]);
	const warning = failure?.key === key ? failure.message : "";
	function setWarning(message: string) {
		setFailure({ key, message });
	}
	function retryPreview() {
		if (!warning) return;
		// An image may load from disk but fail to decode. Drop only the
		// affected image; an editable model must never be discarded on retry.
		if (isImage)
			setPreview((loaded) => (loaded?.key === key ? undefined : loaded));
		setFailure(undefined);
		setAttempt((previousAttempt) => previousAttempt + 1);
	}
	// biome-ignore lint/correctness/useExhaustiveDependencies: the key covers source identity, excluding Git revisions for mutable editor buffers. Retry only failed requests.
	useEffect(() => {
		let live = true;
		setFailure(undefined);
		if (!current || preview?.key === key) return;
		const read = isImage
			? call("image", id, current).then((after) => ({ after }))
			: compiled
				? call("bytecode", id, current).then((after) => ({ after }))
				: editing
					? call("read", id, current).then((after) => ({ after }))
					: call("diff", id, base, rev, current, previous ?? current);
		void read
			.then((content) => {
				if (live) setPreview({ ...content, key });
			})
			.catch((error) => {
				if (live) setWarning(String(error));
			});
		return () => {
			live = false;
		};
	}, [key, attempt]);
	return {
		preview,
		setPreview,
		key,
		compiled,
		isImage,
		warning,
		setWarning,
		retryPreview,
	};
}
