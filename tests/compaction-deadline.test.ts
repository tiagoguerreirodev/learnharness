/**
 * The summary call is bounded: the structural gate holds every turn of the
 * chat while a compaction runs, so a summarizer that never returns must fail
 * the compaction (record untouched, gate released) instead of freezing the
 * session. The summarizer also runs at a capped thinking level.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it, type TestContext } from "node:test";
import { createAssistantMessageEventStream, createProvider, fauxAssistantMessage, normalizeContext, type Api, type Model, type SimpleStreamOptions, type StreamFunction } from "@earendil-works/pi-ai";
import { CLAUDE_CODE_MODELS } from "../src/agent/claude-code/provider.ts";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-compaction-deadline-"));
process.env.LH_DATA_DIR = TMP_DATA;

const { chatStore } = await import("../src/store/chats.ts");
const { ensureCompacted, kickCompaction, awaitCompaction, compactionInFlight, compactionEngineForSpec } = await import("../src/server/compaction.ts");
import type { CompactionDeps } from "../src/server/compaction.ts";
const { subscribe } = await import("../src/core/events.ts");
const { activeCompactionOf, newUserMessage } = await import("../src/core/index.ts");
const { piEngineForSpec, piModels } = await import("../src/agent/models.ts");

after(() => {
	fs.rmSync(TMP_DATA, { recursive: true, force: true });
});

function overThresholdChat(label: string): string {
	const chat = chatStore.createChat(label);
	chatStore.saveMessages(chat.id, [
		...["m1", "m2", "m3"].map((text) => newUserMessage(`${text}: ${"x".repeat(100 * 1024)}`)),
		newUserMessage("recent"),
	]);
	return chat.id;
}

const usage = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };

function depsOf(summarize: CompactionDeps["summarize"], summaryTimeoutMs?: number): CompactionDeps {
	return {
		chatStore,
		engine: { model: { provider: "faux", id: "test", contextWindow: 1_000_000 } } as never,
		modelId: "faux:test",
		kind: "teach",
		thresholdTokens: 40_000,
		systemPromptTokens: 100,
		summarize,
		summaryTimeoutMs,
	};
}

const provider = "compaction-test";

function recordProviderRequests(t: TestContext, catalog: Model<Api>[]) {
	const requests: { model: string; reasoning: SimpleStreamOptions["reasoning"] }[] = [];
	const stream: StreamFunction<Api, SimpleStreamOptions> = (model, _context, options) => {
		requests.push({ model: model.id, reasoning: options?.reasoning });
		const events = createAssistantMessageEventStream();
		const message = { ...fauxAssistantMessage("test summary"), api: model.api, model: model.id, provider: model.provider };
		events.push({ type: "done", reason: "stop", message });
		return events;
	};
	const models = piModels();
	models.setProvider(createProvider({
		id: provider,
		name: "Compaction test provider",
		auth: { apiKey: { name: "Offline", resolve: async () => ({ auth: {}, source: "offline" }) } },
		models: catalog,
		api: { stream, streamSimple: stream },
	}));
	t.after(() => { models.deleteProvider(provider); });
	return requests;
}

describe("the compaction summary deadline", () => {
	it("a summarizer that never returns is aborted, and the gate is released with the record untouched", async () => {
		const chatId = overThresholdChat("stalled gate");
		const before = JSON.stringify(chatStore.getChat(chatId)!.messages);
		const events: boolean[] = [];
		const unsubscribe = subscribe((event) => {
			if (event.type === "compaction-changed" && event.chatId === chatId) events.push(event.running);
		});
		let aborted = false;
		const started = Date.now();
		await ensureCompacted(depsOf((_prompt, _engine, signal) => new Promise(() => {
			signal?.addEventListener("abort", () => { aborted = true; });
		}), 60), chatId);
		unsubscribe();
		assert.ok(Date.now() - started < 5_000, "the gate must not wait for the stalled summary");
		assert.equal(aborted, true);
		assert.equal(compactionInFlight(chatId), false);
		assert.deepEqual(events, [true, false]);
		assert.equal(JSON.stringify(chatStore.getChat(chatId)!.messages), before);
		assert.equal(chatStore.getChat(chatId)!.turns?.length ?? 0, 0);
	});

	it("a stalled background kick stops blocking later turns, and a later attempt can succeed", async () => {
		const chatId = overThresholdChat("stalled kick");
		kickCompaction(() => depsOf(() => new Promise(() => {}), 60), chatId);
		assert.equal(compactionInFlight(chatId), true);
		await awaitCompaction(chatId);
		assert.equal(compactionInFlight(chatId), false);
		assert.equal(activeCompactionOf(chatStore.getChat(chatId)!.messages), null);
		await ensureCompacted(depsOf(async () => ({ summary: "the learner knows X", usage })), chatId);
		assert.ok(activeCompactionOf(chatStore.getChat(chatId)!.messages)?.content.endsWith("the learner knows X"));
	});

	it("a summary that finishes inside the deadline is unaffected", async () => {
		const chatId = overThresholdChat("fast summary");
		await ensureCompacted(depsOf(async (_prompt, _engine, signal) => {
			assert.equal(signal?.aborted, false);
			return { summary: "fast", usage };
		}, 5_000), chatId);
		assert.ok(activeCompactionOf(chatStore.getChat(chatId)!.messages)?.content.endsWith("fast"));
	});

	it("both compaction triggers send medium while the conversation engine still sends xhigh", async (t) => {
		const model = { ...CLAUDE_CODE_MODELS[0]!, provider };
		const requests = recordProviderRequests(t, [model]);
		const spec = { provider, id: model.id, thinkingLevel: "xhigh" } as const;
		const deps: CompactionDeps = { ...depsOf(undefined), engine: compactionEngineForSpec(spec), modelId: `${provider}:${model.id}` };

		// The preflight gate skips real summarizers under NODE_ENV=test.
		const env: Record<string, string | undefined> = process.env;
		const previous = env.NODE_ENV;
		env.NODE_ENV = "development";
		try {
			const preflight = overThresholdChat("preflight summary");
			await ensureCompacted(deps, preflight);
			assert.ok(activeCompactionOf(chatStore.getChat(preflight)!.messages)?.content.endsWith("test summary"));

			const background = overThresholdChat("background summary");
			kickCompaction(() => deps, background);
			await awaitCompaction(background);
			assert.ok(activeCompactionOf(chatStore.getChat(background)!.messages)?.content.endsWith("test summary"));
		} finally {
			if (previous === undefined) delete env.NODE_ENV;
			else env.NODE_ENV = previous;
		}

		const conversation = piEngineForSpec(spec);
		const context = normalizeContext({ messages: [newUserMessage("normal turn")] });
		await conversation.streamFn(conversation.model, context).result();
		assert.deepEqual(requests, [
			{ model: model.id, reasoning: "medium" },
			{ model: model.id, reasoning: "medium" },
			{ model: model.id, reasoning: "xhigh" },
		]);
	});

	it("summary requests use supported levels when medium is missing", async (t) => {
		const base = { ...CLAUDE_CODE_MODELS[0]!, provider };
		const catalog = [
			{ ...base, id: "standard" },
			{ ...base, id: "no-medium", thinkingLevelMap: { ...base.thinkingLevelMap, medium: null } },
			{ ...base, id: "high-only", thinkingLevelMap: { ...base.thinkingLevelMap, low: null, medium: null } },
			{ ...base, id: "no-reasoning", reasoning: false },
		];
		const requests = recordProviderRequests(t, catalog);
		const context = normalizeContext({ messages: [newUserMessage("test summary request")] });
		for (const [id, thinkingLevel] of [["standard", "low"], ["no-medium", "xhigh"], ["high-only", "xhigh"], ["no-reasoning", "xhigh"]] as const) {
			const engine = compactionEngineForSpec({ provider, id, thinkingLevel });
			await engine.streamFn(engine.model, context).result();
		}
		assert.deepEqual(requests, [
			{ model: "standard", reasoning: "low" },
			{ model: "no-medium", reasoning: "low" },
			{ model: "high-only", reasoning: "high" },
			{ model: "no-reasoning", reasoning: undefined },
		]);
	});
});
