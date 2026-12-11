import type { ImageContent } from "@earendil-works/pi-ai";
import type { LhMessage } from "./native-messages.ts";

type ToolResult = Extract<LhMessage, { role: "toolResult" }>;
type ViewResult = Omit<ToolResult, "content"> & { content: (ToolResult["content"][number] | number)[] };
export type SessionViewMessage = Exclude<LhMessage, ToolResult> | ViewResult;
export const SESSION_VIEW_MEDIA_TYPE = "application/vnd.learnharness.session-view+json";

// The record stores submission images for both provider replay and the learner's
// answer/thinking UI. On the wire an integer content block points into these channels.
function submissionImages(details: unknown): ImageContent[] {
	const images = (details as { images?: Record<string, unknown> } | null)?.images;
	if (!images) return [];
	return ["answer", "thinking", "readingThinking", "submission"].flatMap(channel => {
		const entries = images[channel];
		return Array.isArray(entries) ? entries.filter((image): image is ImageContent =>
			image?.type === "image" && typeof image.data === "string" && typeof image.mimeType === "string"
			&& Object.keys(image).length === 3) : [];
	});
}

export function packSessionMessages(messages: readonly LhMessage[]): SessionViewMessage[] {
	return messages.map(message => {
		if (message.role === "assistant" && message.content.some(b => b.type === "thinking" && "thinkingSignature" in b)) {
			return { ...message, content: message.content.map(block => {
				if (block.type !== "thinking") return block;
				const { thinkingSignature: _signature, ...visible } = block;
				return visible;
			}) };
		}
		if (message.role !== "toolResult" || !message.content.some(b => b.type === "image")) return message;
		const images = submissionImages(message.details);
		if (!images.length) return message;
		return { ...message, content: message.content.map(block => {
			if (block.type !== "image" || Object.keys(block).length !== 3) return block;
			const index = images.findIndex(image => image.mimeType === block.mimeType && image.data === block.data);
			return index < 0 ? block : index;
		}) };
	});
}

export function unpackSessionMessages(messages: readonly SessionViewMessage[]): LhMessage[] {
	return messages.map(message => {
		if (message.role !== "toolResult") return message;
		let images: ImageContent[] | undefined;
		return { ...message, content: message.content.map(block => {
			if (typeof block !== "number") return block;
			images ??= submissionImages(message.details);
			const image = images[block];
			if (!image) throw new Error("Missing session image reference");
			return image;
		}) };
	});
}

export const PREVIEW_TAIL_MESSAGES = 60;

// The suffix a long session opens with. The cut starts at the latest assistant or
// user message at or before `length - size`, so a tool call is never parted from
// its results. Without such a cut (or when the tail would be everything) the
// history is already complete.
export function previewTail(messages: readonly LhMessage[], size = PREVIEW_TAIL_MESSAGES): { messages: readonly LhMessage[]; complete: boolean } {
	for (let i = messages.length - size; i > 0; i--) {
		const role = messages[i]?.role;
		if (role === "assistant" || role === "user") return { messages: messages.slice(i), complete: false };
	}
	return { messages, complete: true };
}

// Below this serialized size the double render of a preview costs more than it saves.
// Measured in JSON characters (UTF-16 code units), a cheap heuristic for the payload
// size; the name keeps "BYTES" for the public constant.
export const PREVIEW_MIN_BYTES = 2 * 1024 * 1024;

// What a session opens with: the packed full history unless it is both long and heavy.
export function previewSessionView(messages: readonly LhMessage[]): { messages: SessionViewMessage[]; complete: boolean } {
	const full = packSessionMessages(messages);
	if (messages.length <= PREVIEW_TAIL_MESSAGES || JSON.stringify(full).length <= PREVIEW_MIN_BYTES) return { messages: full, complete: true };
	const tail = previewTail(messages);
	// Packing is a per-message map, so the tail is a suffix of the packed history.
	return { messages: full.slice(full.length - tail.messages.length), complete: tail.complete };
}

// The opening view of a chat page: a running turn, a compaction in flight or a ?prompt=
// seed needs the whole record up front; otherwise long, heavy sessions open on a tail.
export function chatOpeningView(
	messages: readonly LhMessage[],
	bypass: { inFlight: boolean; compacting: boolean; prompt?: string },
): { messages: SessionViewMessage[]; complete: boolean } {
	if (bypass.inFlight || bypass.compacting || bypass.prompt) return { messages: packSessionMessages(messages), complete: true };
	return previewSessionView(messages);
}
