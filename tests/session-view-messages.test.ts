import assert from "node:assert/strict";
import { test } from "node:test";
import type { LhMessage } from "../src/core/native-messages.ts";
import { chatOpeningView, PREVIEW_MIN_BYTES, packSessionMessages, previewSessionView, previewTail, unpackSessionMessages } from "../src/core/session-view-messages.ts";

test("session transport shares matching images, keeps unmatched blocks, and leaves provider replay intact", () => {
	const answer = { type: "image" as const, mimeType: "image/png", data: "first-image-bytes" };
	const drawing = { ...answer, data: "second-image-bytes" };
	const unmatched = { ...answer, data: "other-image-bytes" };
	const result = {
		role: "toolResult" as const, id: "result", toolCallId: "call", toolName: "question", isError: false, timestamp: 1,
		content: [drawing, { type: "text" as const, text: "answer" }, answer, unmatched],
		details: { images: { answer: [answer], thinking: [drawing] } },
	};
	const assistant = { id: "message", role: "assistant", content: [{ type: "thinking", thinking: "visible", thinkingSignature: "provider-replay-only" }] } as Extract<LhMessage, {role: "assistant"}>;
	const persisted = [assistant, result];
	const encoded = JSON.stringify(packSessionMessages(persisted));
	for (const block of [answer, drawing, unmatched]) assert.equal(encoded.split(block.data).length, 2);
	assert.ok(!encoded.includes("provider-replay-only"));
	assert.deepEqual(unpackSessionMessages(JSON.parse(encoded)), [
		{ ...assistant, content: [{ type: "thinking", thinking: "visible" }] }, result,
	]);
	assert.ok(JSON.stringify(persisted).includes("provider-replay-only"));
	assert.deepEqual(unpackSessionMessages([result]), [result]);
});

const msg = (role: string, i: number) => ({ id: `m${i}`, role, timestamp: i, content: [] }) as unknown as LhMessage;

test("previewTail keeps short histories whole, by reference", () => {
	const messages = Array.from({ length: 59 }, (_, i) => msg("user", i));
	const tail = previewTail(messages);
	assert.equal(tail.messages, messages);
	assert.equal(tail.complete, true);
});

test("previewTail starts the tail on an assistant message", () => {
	const messages = Array.from({ length: 200 }, (_, i) => msg(i % 2 ? "toolResult" : "assistant", i));
	const tail = previewTail(messages);
	assert.equal(tail.complete, false);
	assert.equal(tail.messages[0]?.role, "assistant");
	assert.ok(tail.messages.length >= 60);
	assert.equal(tail.messages.at(-1), messages.at(-1));
});

test("previewTail never separates a tool batch from its assistant call", () => {
	const messages = Array.from({ length: 200 }, (_, i) => msg("custom", i));
	const start = 200 - 60 - 1;
	messages[start] = msg("assistant", start);
	for (let i = 1; i <= 3; i++) messages[start + i] = msg("toolResult", start + i);
	const tail = previewTail(messages);
	assert.equal(tail.messages[0], messages[start]);
	assert.equal(tail.complete, false);
});

test("previewTail falls back to the full history when no safe start exists", () => {
	const messages = [msg("user", 0), ...Array.from({ length: 99 }, (_, i) => msg(i % 2 ? "custom" : "toolResult", i + 1))];
	// Only index 0 is safe, and it is at or before the cut: the tail would be the whole array.
	const tail = previewTail(messages);
	assert.equal(tail.messages, messages);
	assert.equal(tail.complete, true);
});

const alternating = (n: number, bigAt?: number) => Array.from({ length: n }, (_, i) => {
	const m = msg(i % 2 ? "toolResult" : "assistant", i) as unknown as { content: unknown[] };
	if (i === bigAt) m.content = [{ type: "text", text: "x".repeat(2 * 1024 * 1024 + 1) }];
	return m as unknown as LhMessage;
});

test("previewSessionView keeps light histories whole", () => {
	const messages = alternating(200);
	const view = previewSessionView(messages);
	assert.equal(view.complete, true);
	assert.equal(view.messages.length, 200);
});

test("previewSessionView cuts heavy long histories to a safe tail", () => {
	const view = previewSessionView(alternating(200, 5));
	assert.equal(view.complete, false);
	assert.ok(view.messages.length >= 60 && view.messages.length < 200);
	assert.ok(["assistant", "user"].includes(view.messages[0]?.role ?? ""));
});

test("previewSessionView keeps short histories whole even when heavy", () => {
	const view = previewSessionView(alternating(60, 5));
	assert.equal(view.complete, true);
	assert.equal(view.messages.length, 60);
});

// A message whose padding makes the packed history serialize to exactly `chars` characters.
const sized = (n: number, chars: number) => {
	const messages = alternating(n);
	const base = JSON.stringify(packSessionMessages(messages)).length;
	(messages[5] as unknown as { content: unknown[] }).content = [{ type: "text", text: "x".repeat(chars - base - (JSON.stringify([{ type: "text", text: "" }]).length - 2)) }];
	assert.equal(JSON.stringify(packSessionMessages(messages)).length, chars);
	return messages;
};

test("previewSessionView: exactly PREVIEW_MIN_BYTES serialized characters stays complete", () => {
	assert.equal(previewSessionView(sized(200, PREVIEW_MIN_BYTES)).complete, true);
});

test("previewSessionView: one character over PREVIEW_MIN_BYTES previews", () => {
	assert.equal(previewSessionView(sized(200, PREVIEW_MIN_BYTES + 1)).complete, false);
});

test("previewSessionView: 61 heavy messages preview with a safe cut", () => {
	const messages = Array.from({ length: 61 }, (_, i) => msg(i === 1 ? "assistant" : "toolResult", i));
	(messages[5] as unknown as { content: unknown[] }).content = [{ type: "text", text: "x".repeat(PREVIEW_MIN_BYTES) }];
	const view = previewSessionView(messages);
	assert.equal(view.complete, false);
	assert.equal(view.messages.length, 60);
	assert.ok(["assistant", "user"].includes(view.messages[0]?.role ?? ""));
});

test("chatOpeningView previews an idle heavy chat", () => {
	assert.equal(chatOpeningView(alternating(200, 5), { inFlight: false, compacting: false }).complete, false);
});

for (const bypass of [{ inFlight: true, compacting: false }, { inFlight: false, compacting: true }, { inFlight: false, compacting: false, prompt: "hello" }])
	test(`chatOpeningView sends the whole record when ${JSON.stringify(bypass)}`, () => {
		const view = chatOpeningView(alternating(200, 5), bypass);
		assert.equal(view.complete, true);
		assert.equal(view.messages.length, 200);
	});
