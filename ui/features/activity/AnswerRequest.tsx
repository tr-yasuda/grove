import { useRef, useState } from "react";
import { call } from "../../shared/bridge.ts";
import { ja, tr } from "../../shared/ja.ts";
import type { Detail } from "./Activity.tsx";

export function AnswerRequest({
	sessionId,
	request,
}: {
	sessionId: string;
	request: Detail["asks"][number];
}) {
	const locked = useRef(false);
	const [submitted, setSubmitted] = useState(false);
	const [failure, setFailure] = useState("");
	async function respond(answer: string) {
		// Keep this request locked after success until the session refresh replaces it.
		if (locked.current) return;
		locked.current = true;
		setSubmitted(true);
		setFailure("");
		try {
			await call("answer", sessionId, request.id, answer);
		} catch (error) {
			locked.current = false;
			setSubmitted(false);
			setFailure(
				String(error) ||
					tr("回答できませんでした。", "Couldn't send your reply."),
			);
		}
	}
	return (
		<div className="ask">
			<strong>
				{ja(request.kind)}
				{request.approvalSeq && ` #${request.approvalSeq}`}
			</strong>
			<pre>{request.text}</pre>
			{failure && <div role="alert">{failure}</div>}
			{request.options?.length ? (
				request.options.map((option) => (
					<button
						type="button"
						key={option}
						disabled={submitted}
						onClick={() => void respond(option)}
					>
						{ja(option)}
					</button>
				))
			) : (
				<form
					onSubmit={(submitEvent) => {
						submitEvent.preventDefault();
						const answer = new FormData(submitEvent.currentTarget).get(
							"answer",
						);
						if (typeof answer === "string") void respond(answer);
					}}
				>
					<input
						aria-label={tr("回答", "Reply")}
						name="answer"
						readOnly={submitted}
					/>
					<button type="submit" disabled={submitted}>
						{tr("回答", "Reply")}
					</button>
				</form>
			)}
		</div>
	);
}
