import assert from "node:assert/strict";
import * as fc from "fast-check";
import { it } from "vitest";
import { propertySettings } from "../../../test/properties/settings.ts";
import { OutputFlow } from "./outputFlow.ts";

// A parser may have up to 128 Ki UTF-16 units outstanding, plus the
// remainder of the chunk crossing that boundary. Bias toward split windows.
const windowUnits = 128 * 1024;
const chunkUnits = fc.oneof(
	fc.constantFrom(
		1,
		2,
		windowUnits / 2,
		windowUnits - 1,
		windowUnits,
		windowUnits + 1,
	),
	fc.integer({ min: 1, max: 2 * windowUnits }),
);
const operation = fc.oneof(
	chunkUnits,
	fc.constantFrom("drain", "stale", "reattach", "reload"),
);

it("resumes exactly once per paused window, only for its own receipt or a replacement renderer", () => {
	return fc.assert(
		fc.property(
			fc.array(operation, { maxLength: 100, size: "max" }),
			(trace) => {
				let paused = false;
				const flow = new OutputFlow(
					{
						pause() {
							assert.equal(paused, false, "paused twice");
							paused = true;
						},
						resume() {
							assert.equal(paused, true, "resumed a running PTY");
							paused = false;
						},
					},
					"0",
				);
				let renderer = 0;
				let remaining = windowUnits;
				let receipt: string | undefined;
				let staleReceipt = "foreign";
				const issued = new Set<string>();
				for (const step of trace) {
					if (typeof step === "number") {
						// A paused node-pty socket doesn't deliver a new data event.
						if (paused) continue;
						const token = flow.receive("x".repeat(step));
						remaining -= step;
						if (remaining > 0) assert.equal(token, undefined);
						else {
							assert.ok(
								token && !issued.has(token),
								"missing or reused receipt",
							);
							issued.add(token);
							receipt = token;
						}
					} else if (step === "stale") {
						flow.acknowledge(staleReceipt);
					} else if (step === "reattach") {
						flow.reconnect(String(renderer));
					} else {
						if (step === "reload") flow.reconnect(String(++renderer));
						else if (receipt) flow.acknowledge(receipt);
						else continue;
						if (receipt) staleReceipt = receipt;
						remaining = windowUnits;
						receipt = undefined;
					}
					assert.equal(
						paused,
						remaining <= 0,
						"PTY and parser budget diverged",
					);
				}
			},
		),
		propertySettings(300),
	);
});
