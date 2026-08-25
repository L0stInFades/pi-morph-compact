import assert from "node:assert/strict";
import test from "node:test";
import morphCompact, { wrapLongLines } from "./index.ts";

test("the Pi hook sends structured history to Morph and returns a cumulative compaction", async () => {
	assert.deepEqual(wrapLongLines("abcdef", 3).split("\n"), ["abc", "def"]);

	const originalFetch = globalThis.fetch;
	const originalKey = process.env.MORPH_API_KEY;
	let handler: ((event: any, ctx: any) => Promise<any>) | undefined;
	let request: Record<string, any> | undefined;
	const notifications: string[] = [];

	process.env.MORPH_API_KEY = "test-key";
	globalThis.fetch = (async (_url, init) => {
		request = JSON.parse(String(init?.body));
		return new Response(
			JSON.stringify({
				model: "morph-compactor",
				messages: [{ role: "user", content: "[User]\nKeep the auth decision." }],
				usage: { input_tokens: 100, output_tokens: 40, compression_ratio: 0.4, processing_time_ms: 12 },
			}),
			{ status: 200, headers: { "Content-Type": "application/json" } },
		);
	}) as typeof fetch;

	try {
		morphCompact({
			on(name: string, fn: typeof handler) {
				if (name === "session_before_compact") handler = fn;
			},
		} as any);
		assert.ok(handler);

		const result = await handler(
			{
				preparation: {
					firstKeptEntryId: "keep-me",
					tokensBefore: 50_000,
					previousSummary: "Earlier decision",
					messagesToSummarize: [
						{ role: "user", content: [{ type: "text", text: "x".repeat(2500) }] },
						{
							role: "assistant",
							content: [{ type: "toolCall", name: "edit", arguments: { path: "edited.ts" } }],
						},
					],
					turnPrefixMessages: [],
					fileOps: {
						read: new Set(["read.ts", "edited.ts"]),
						edited: new Set(["edited.ts"]),
						written: new Set<string>(),
					},
				},
				branchEntries: [
					{
						type: "compaction",
						details: { provider: "morph", readFiles: ["old.ts"], modifiedFiles: ["done.ts"] },
					},
					{ type: "message", message: { role: "user", content: "Fix auth middleware" } },
				],
				reason: "threshold",
				signal: new AbortController().signal,
			},
			{
				ui: {
					notify(message: string) {
						notifications.push(message);
					},
					setStatus() {},
				},
			},
		);

		assert.equal(request?.query, "Fix auth middleware");
		assert.equal(request?.preserve_recent, 0);
		assert.equal(request?.compression_ratio, 0.5);
		assert.ok(request?.messages[0].content.includes("Earlier decision"));
		assert.ok(request?.messages[1].content.split("\n").every((line: string) => line.length <= 2000));
		assert.match(request?.messages[2].content, /\[Tool call: edit\][\s\S]*path:\nedited\.ts/);
		assert.equal(result.compaction.firstKeptEntryId, "keep-me");
		assert.deepEqual(result.compaction.details.readFiles, ["old.ts", "read.ts"]);
		assert.deepEqual(result.compaction.details.modifiedFiles, ["done.ts", "edited.ts"]);
		assert.match(result.compaction.summary, /<modified-files>[\s\S]*edited\.ts/);
		assert.match(notifications[0], /60% removed/);
	} finally {
		globalThis.fetch = originalFetch;
		if (originalKey === undefined) delete process.env.MORPH_API_KEY;
		else process.env.MORPH_API_KEY = originalKey;
	}
});
