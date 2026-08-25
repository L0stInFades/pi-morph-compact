import { execFileSync } from "node:child_process";
import { createProvider, envApiKeyAuth } from "@earendil-works/pi-ai";
import type { ExtensionAPI, SessionEntry } from "@earendil-works/pi-coding-agent";

const API_URL = "https://api.morphllm.com/v1/compact";
const PROVIDER_ID = "morph-compact";
const KEYCHAIN_SERVICE = "com.morphllm.pi-compact";
const LINE_WIDTH = 2000;

type MorphMessage = { role: "user" | "assistant"; content: string };
type MorphUsage = {
	input_tokens?: number;
	output_tokens?: number;
	compression_ratio?: number;
	processing_time_ms?: number;
};
type MorphResult = {
	model?: string;
	output?: string;
	messages?: Array<{ role?: string; content?: string }>;
	usage?: MorphUsage;
};

function record(value: unknown): Record<string, unknown> | undefined {
	return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : undefined;
}

export function wrapLongLines(text: string, width = LINE_WIDTH): string {
	if (!Number.isInteger(width) || width < 1) throw new Error("line width must be a positive integer");
	const chunk = new RegExp(`.{1,${width}}`, "gu");
	return text
		.split(/\r?\n/u)
		.flatMap((line) => line.match(chunk) ?? [""])
		.join("\n");
}

function contentText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.flatMap((value) => {
			const block = record(value);
			if (block?.type === "text" && typeof block.text === "string") return [block.text];
			if (block?.type === "image") {
				const mime = typeof block.mimeType === "string" ? ` (${block.mimeType})` : "";
				return [`[Image omitted from text compaction${mime}]`];
			}
			return [];
		})
		.join("\n");
}

function keptLabel(label: string): string {
	return `<keepContext>\n${label}\n</keepContext>`;
}

function toolArguments(value: unknown): string {
	const args = record(value);
	if (!args) return "";
	return Object.entries(args)
		.map(([key, argument]) => `${key}:\n${typeof argument === "string" ? argument : JSON.stringify(argument, null, 2)}`)
		.join("\n");
}

function assistantText(content: unknown): string {
	if (!Array.isArray(content)) return "";
	return content
		.flatMap((value) => {
			const block = record(value);
			if (block?.type === "text" && typeof block.text === "string") return [block.text];
			if (block?.type === "thinking" && typeof block.thinking === "string") {
				return [`[Thinking]\n${block.thinking}`];
			}
			if (block?.type === "toolCall") {
				const name = typeof block.name === "string" ? block.name : "unknown";
				return [`${keptLabel(`[Tool call: ${name}]`)}\n${toolArguments(block.arguments)}`];
			}
			return [];
		})
		.join("\n\n");
}

function framed(label: string, body: string): string {
	const text = wrapLongLines(body.trim());
	return `${keptLabel(label)}${text ? `\n${text}` : ""}`;
}

export function toMorphMessage(value: unknown): MorphMessage | undefined {
	const message = record(value);
	if (!message || typeof message.role !== "string") return undefined;

	switch (message.role) {
		case "user":
			return { role: "user", content: framed("[User]", contentText(message.content)) };
		case "assistant":
			return { role: "assistant", content: framed("[Assistant]", assistantText(message.content)) };
		case "toolResult": {
			const name = typeof message.toolName === "string" ? message.toolName.replace(/\s+/gu, " ") : "unknown";
			const suffix = message.isError === true ? " (error)" : "";
			return { role: "user", content: framed(`[Tool result: ${name}${suffix}]`, contentText(message.content)) };
		}
		case "bashExecution": {
			if (message.excludeFromContext === true) return undefined;
			const command = typeof message.command === "string" ? message.command : "";
			const output = typeof message.output === "string" ? message.output : "";
			const exit = typeof message.exitCode === "number" ? `\nExit code: ${message.exitCode}` : "";
			return { role: "user", content: framed("[Shell execution]", `$ ${command}\n${output}${exit}`) };
		}
		case "custom": {
			const type = typeof message.customType === "string" ? message.customType.replace(/\s+/gu, " ") : "unknown";
			return { role: "user", content: framed(`[Extension context: ${type}]`, contentText(message.content)) };
		}
		case "branchSummary":
			return { role: "user", content: framed("[Previous branch summary]", String(message.summary ?? "")) };
		case "compactionSummary":
			return { role: "user", content: framed("[Previous Pi summary]", String(message.summary ?? "")) };
		default:
			return undefined;
	}
}

export function buildMorphMessages(messages: unknown[], previousSummary?: string): MorphMessage[] {
	const result: MorphMessage[] = [];
	if (previousSummary?.trim()) {
		result.push({ role: "user", content: framed("[Previously compacted history]", previousSummary) });
	}
	for (const message of messages) {
		const converted = toMorphMessage(message);
		if (converted) result.push(converted);
	}
	return result;
}

export function latestUserQuery(entries: SessionEntry[]): string | undefined {
	for (let index = entries.length - 1; index >= 0; index--) {
		const entry = entries[index];
		if (entry.type !== "message" || entry.message.role !== "user") continue;
		const text = contentText(entry.message.content).replace(/\s+/gu, " ").trim();
		if (text) return text.slice(0, 2000);
	}
	return undefined;
}

export function parseCompressionRatio(value = process.env.MORPH_COMPACT_RATIO): number {
	const ratio = value === undefined || value.trim() === "" ? 0.5 : Number(value);
	if (!Number.isFinite(ratio) || ratio < 0.05 || ratio > 1) {
		throw new Error("MORPH_COMPACT_RATIO must be between 0.05 and 1");
	}
	return ratio;
}

function readKeychainApiKey(): string | undefined {
	if (process.platform !== "darwin") return undefined;
	try {
		return execFileSync(
			"/usr/bin/security",
			["find-generic-password", "-w", "-s", KEYCHAIN_SERVICE],
			{ encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
		).trim();
	} catch {
		return undefined;
	}
}

function unsupportedModelStream(): never {
	throw new Error("Morph Compact is a compactor, not a chat model");
}

function responseError(value: unknown): string | undefined {
	const error = record(record(value)?.error);
	return typeof error?.message === "string" ? error.message : undefined;
}

export async function compactWithMorph(options: {
	apiKey: string;
	messages: MorphMessage[];
	query?: string;
	compressionRatio: number;
	signal: AbortSignal;
	fetchImpl?: typeof fetch;
}): Promise<{ summary: string; model: string; usage: MorphUsage }> {
	const response = await (options.fetchImpl ?? fetch)(API_URL, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${options.apiKey}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify({
			messages: options.messages,
			...(options.query ? { query: options.query } : {}),
			compression_ratio: options.compressionRatio,
			// Pi already keeps its recent token window outside this summarized span.
			preserve_recent: 0,
			include_line_ranges: false,
			include_markers: true,
			model: "morph-compactor",
		}),
		signal: AbortSignal.any([options.signal, AbortSignal.timeout(120_000)]),
	});
	const data = (await response.json()) as MorphResult;
	if (!response.ok) throw new Error(`HTTP ${response.status}${responseError(data) ? `: ${responseError(data)}` : ""}`);

	const parts = Array.isArray(data.messages)
		? data.messages.flatMap((message) => (typeof message.content === "string" && message.content.trim() ? [message.content.trim()] : []))
		: [];
	const summary = (parts.length > 0 ? parts.join("\n\n") : typeof data.output === "string" ? data.output : "").trim();
	if (!summary) throw new Error("Morph returned an empty compaction");
	return { summary, model: data.model ?? "morph-compactor", usage: data.usage ?? {} };
}

function addStrings(target: Set<string>, value: unknown): void {
	if (!value || typeof (value as { [Symbol.iterator]?: unknown })[Symbol.iterator] !== "function") return;
	for (const item of value as Iterable<unknown>) if (typeof item === "string") target.add(item);
}

export function cumulativeFileOperations(
	fileOps: unknown,
	entries: SessionEntry[],
): { readFiles: string[]; modifiedFiles: string[] } {
	const read = new Set<string>();
	const modified = new Set<string>();

	for (let index = entries.length - 1; index >= 0; index--) {
		const entry = entries[index];
		if (entry.type !== "compaction") continue;
		const details = record(entry.details);
		if (details?.provider === "morph") {
			addStrings(read, details.readFiles);
			addStrings(modified, details.modifiedFiles);
		}
		break;
	}

	const current = record(fileOps);
	addStrings(read, current?.read);
	addStrings(modified, current?.edited);
	addStrings(modified, current?.written);
	for (const path of modified) read.delete(path);
	return { readFiles: [...read].sort(), modifiedFiles: [...modified].sort() };
}

function formatFileOperations(readFiles: string[], modifiedFiles: string[]): string {
	const sections: string[] = [];
	if (readFiles.length) sections.push(`<read-files>\n${readFiles.join("\n")}\n</read-files>`);
	if (modifiedFiles.length) sections.push(`<modified-files>\n${modifiedFiles.join("\n")}\n</modified-files>`);
	return sections.length ? `\n\n${sections.join("\n\n")}` : "";
}

function usageNotice(usage: MorphUsage): string {
	if (typeof usage.input_tokens !== "number" || typeof usage.output_tokens !== "number") {
		return "Morph Compact finished";
	}
	const removed = Math.round((1 - usage.output_tokens / Math.max(usage.input_tokens, 1)) * 100);
	const elapsed = typeof usage.processing_time_ms === "number" ? ` in ${usage.processing_time_ms} ms` : "";
	return `Morph Compact: ${usage.input_tokens.toLocaleString()} → ${usage.output_tokens.toLocaleString()} tokens (${removed}% removed)${elapsed}`;
}

export default function morphCompact(pi: ExtensionAPI) {
	pi.registerProvider(
		createProvider({
			id: PROVIDER_ID,
			name: "Morph Compact",
			auth: { apiKey: envApiKeyAuth("Morph API key", ["MORPH_API_KEY"]) },
			models: [],
			api: { stream: unsupportedModelStream, streamSimple: unsupportedModelStream },
		}),
	);

	pi.on("session_before_compact", async (event, ctx) => {
		try {
			const apiKey =
				process.env.MORPH_API_KEY?.trim() ||
				(await ctx.modelRegistry.getApiKeyForProvider(PROVIDER_ID))?.trim() ||
				readKeychainApiKey();
			if (!apiKey) {
				ctx.ui.notify("Morph Compact has no API key; run /login morph-compact or use MORPH_API_KEY", "warning");
				return;
			}

			ctx.ui.setStatus("morph-compact", `Morph compacting ${event.preparation.tokensBefore.toLocaleString()} tokens…`);
			const messages = buildMorphMessages(
				[...event.preparation.messagesToSummarize, ...event.preparation.turnPrefixMessages],
				event.preparation.previousSummary,
			);
			if (!messages.length) return;

			const query = event.customInstructions?.trim() || latestUserQuery(event.branchEntries);
			const compacted = await compactWithMorph({
				apiKey,
				messages,
				query,
				compressionRatio: parseCompressionRatio(),
				signal: event.signal,
			});
			if (event.signal.aborted) return { cancel: true };

			const files = cumulativeFileOperations(event.preparation.fileOps, event.branchEntries);
			ctx.ui.notify(usageNotice(compacted.usage), "info");
			return {
				compaction: {
					summary: compacted.summary + formatFileOperations(files.readFiles, files.modifiedFiles),
					firstKeptEntryId: event.preparation.firstKeptEntryId,
					tokensBefore: event.preparation.tokensBefore,
					details: {
						provider: "morph",
						model: compacted.model,
						reason: event.reason,
						queryConditioned: Boolean(query),
						usage: compacted.usage,
						...files,
					},
				},
			};
		} catch (error) {
			if (event.signal.aborted) return { cancel: true };
			const message = error instanceof Error ? error.message : String(error);
			ctx.ui.notify(`Morph Compact failed (${message}); using Pi fallback`, "warning");
			return;
		} finally {
			ctx.ui.setStatus("morph-compact", undefined);
		}
	});
}
