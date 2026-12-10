import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import test from "node:test";
import { Chat } from "../components/chat.tsx";
import { SessionModel } from "../components/session-core.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const user = (id: string, text: string, timestamp: number): LhMessage => ({ id, role: "user", content: [{ type: "text", text }], timestamp } as LhMessage);
const reply = (id: string, text: string, timestamp: number): LhMessage => ({ id, role: "assistant", api: "openai-completions", provider: "fixture", model: "fixture", timestamp, stopReason: "stop", usage, content: [{ type: "text", text }] } as LhMessage);
const earlier = [user("u0", "Earlier question marker", 1), reply("a0", "Earlier reply marker", 2)];
const shown = [user("u1", "Recent question marker", 3), reply("a1", "Recent reply marker", 4)];
// The session ends on a fulfilled tool: a continuation is owed. The test proves timing (none before
// the full history is adopted, exactly one after), not that the decision reads the full base.
const owedTail: LhMessage[] = [
	user("u1", "Recent question marker", 3),
	{ id: "a1", role: "assistant", api: "openai-completions", provider: "fixture", model: "fixture", timestamp: 4, stopReason: "toolUse", usage, content: [{ type: "text", text: "Recent reply marker" }, { type: "toolCall", id: "call1", name: "web_search", arguments: { query: "x" } }] } as LhMessage,
	{ id: "r1", role: "toolResult", toolCallId: "call1", toolName: "web_search", content: [{ type: "text", text: "found" }], isError: false, timestamp: 5 } as LhMessage,
];

async function mount(tail: LhMessage[], full: LhMessage[], opts: { historyComplete?: boolean; status?: number; strictMode?: boolean; failFirst?: boolean } = {}) {
	const posts: unknown[] = [];
	const gets: string[] = [];
	let failNext = opts.failFirst === true;
	let release!: () => void;
	const gate = new Promise<void>(resolve => { release = resolve; });
	const savedObserver = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
	Object.assign(globalThis, { ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
	const fixture = await mountPluginChrome({ activate() {} }, <Chat chatId="c1" title="Long" initialMessages={tail as never} initialStats={{ turns: [] }} {...(opts.historyComplete === undefined ? {} : { historyComplete: opts.historyComplete })} />, {
		pathname: "/chat/c1", strictMode: opts.strictMode, prepareDom(dom) {
			const prototype = dom.window.HTMLElement.prototype;
			const values = new Map<string, string>();
			Object.defineProperty(dom.window, "location", { configurable: true, value: new URL("http://fixture/chat/c1") });
			Object.defineProperty(dom.window, "localStorage", { configurable: true, value: { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key) } });
			Object.defineProperty(prototype, "getAnimations", { configurable: true, value: () => [] });
		}, fetch: async (input, init) => {
			const url = String(input);
			if (init?.method === "POST") { posts.push(JSON.parse(String(init.body))); return new Response("data: [DONE]\n\n"); }
			if (url === "/api/chats/c1") { gets.push(url); await gate; if (failNext) { failNext = false; return new Response("boom", { status: 500 }); } return opts.status ? new Response("boom", { status: opts.status }) : Response.json({ id: "c1", messages: full }); }
			if (url === "/api/models") return Response.json({ providers: [], models: [], slots: {} });
			if (url === "/api/settings") return Response.json({});
			if (url === "/api/chats/c1/settings") return Response.json({ settings: null });
			if (url === "/api/chats/c1?view=coverage") return Response.json({ coverage: null });
			if (url === "/api/chats/c1/side-chats") return Response.json({ threads: [] });
			if (url === "/api/jobs?chatId=c1") return Response.json({ jobs: [], turnInFlight: false });
			return Response.json({});
		},
	});
	const text = () => fixture.document.body.textContent ?? "";
	const send = () => fixture.document.querySelector<HTMLButtonElement>('button[aria-label="Send"]');
	const type = async (value: string) => { await act(async () => { const editor = fixture.document.querySelector<HTMLElement>("form [data-file-path-input]")!; editor.textContent = value; editor.dispatchEvent(new window.Event("input", { bubbles: true })); }); };
	const settle = async () => { for (let i = 0; i < 5; i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); }); };
	const close = async () => { await fixture.close(); if (savedObserver) Object.defineProperty(globalThis, "ResizeObserver", savedObserver); else Reflect.deleteProperty(globalThis, "ResizeObserver"); };
	return { fixture, posts, gets, release, text, send, type, settle, close };
}

test("a tail preview is read-only until the full history is adopted", async () => {
	const m = await mount(shown, [...earlier, ...shown], { historyComplete: false });
	try {
		await m.settle();
		assert.ok(m.text().includes("Recent reply marker"), "the tail renders");
		assert.ok(!m.text().includes("Earlier question marker"));
		await m.type("a follow-up");
		assert.ok(m.send(), "the composer stays visible");
		assert.equal(m.send()!.disabled, true, "send waits for the full history");
		m.release(); await m.settle();
		assert.ok(m.text().includes("Earlier question marker"), "earlier messages appear after adoption");
		assert.ok(m.text().includes("Recent reply marker"));
		assert.equal(m.send()!.disabled, false);
	} finally { m.release(); await m.close(); }
});

test("an owed continuation runs once, only after the full history", async () => {
	const full = [...earlier, ...owedTail];
	assert.equal(SessionModel.needsContinuation(full), true, "fixture sanity: the full record owes a turn");
	const m = await mount(owedTail, full, { historyComplete: false });
	try {
		await m.settle();
		assert.deepEqual(m.posts, [], "no turn before the history is adopted");
		m.release(); await m.settle();
		assert.deepEqual(m.posts.filter(p => (p as { input?: { type?: string } }).input?.type === "continue").length, 1);
		assert.equal(m.posts.length, 1);
	} finally { m.release(); await m.close(); }
});

test("a failed full read keeps the preview read-only and offers a retry", async () => {
	const m = await mount(shown, [...earlier, ...shown], { historyComplete: false, status: 500 });
	try {
		m.release(); await m.settle();
		await m.type("a follow-up");
		assert.ok(m.text().includes("Could not sync the saved session"));
		assert.equal(m.send()!.disabled, true);
		assert.deepEqual(m.posts, []);
	} finally { m.release(); await m.close(); }
});

test("a complete Chat never reads the full record on mount", async () => {
	for (const historyComplete of [undefined, true]) {
		const m = await mount(shown, shown, { historyComplete });
		try { m.release(); await m.settle(); await m.type("hello"); assert.deepEqual(m.gets, []); assert.equal(m.send()?.disabled, false); }
		finally { await m.close(); }
	}
});

test("StrictMode replay still adopts the history and continues exactly once", async () => {
	const m = await mount(owedTail, [...earlier, ...owedTail], { historyComplete: false, strictMode: true });
	try {
		await m.settle();
		assert.deepEqual(m.posts, []);
		m.release(); await m.settle();
		assert.equal(m.posts.length, 1);
		assert.equal((m.posts[0] as unknown as { input: { type: string } }).input.type, "continue");
		assert.ok(m.text().includes("Earlier question marker"));
	} finally { m.release(); await m.close(); }
});

test("Retry syncing adopts the history and then runs the owed continuation once", async () => {
	const m = await mount(owedTail, [...earlier, ...owedTail], { historyComplete: false, failFirst: true });
	try {
		m.release(); await m.settle();
		assert.ok(m.text().includes("Could not sync the saved session"));
		assert.deepEqual(m.posts, []);
		const retry = [...m.fixture.document.querySelectorAll("button")].find(b => b.textContent === "Retry syncing")!;
		await m.fixture.click(retry as HTMLElement); await m.settle();
		assert.equal(m.posts.length, 1);
		assert.ok(m.text().includes("Earlier question marker"));
	} finally { m.release(); await m.close(); }
});

test("session find ignores its shortcut until the full history is adopted", async () => {
	const { kbdEventForAction } = await import("../src/core/index.ts");
	const m = await mount(shown, [...earlier, ...shown], { historyComplete: false });
	// linkedom lacks HTMLInputElement#select.
	Object.defineProperty(window.HTMLInputElement.prototype, "select", { configurable: true, value() {} });
	const find = async () => { await act(async () => { window.dispatchEvent(new window.Event(kbdEventForAction("find"))); }); };
	try {
		await m.settle();
		await find();
		assert.equal(m.fixture.document.querySelector('[role="search"]'), null, "preview ignores find");
		m.release(); await m.settle();
		await find();
		assert.ok(m.fixture.document.querySelector('[role="search"]'), "find opens after adoption");
	} finally { m.release(); await m.close(); }
});

test("Esc during the preview does not offer an abort", async () => {
	const m = await mount(shown, [...earlier, ...shown], { historyComplete: false });
	const esc = async () => { await act(async () => { window.dispatchEvent(new window.Event("lh:kbd-abort-turn")); }); };
	try {
		await m.settle();
		await esc();
		assert.ok(!m.text().includes("Abort this turn?"), "no abort dialog while syncing");
		m.release(); await m.settle();
		await esc();
		assert.ok(!m.text().includes("Abort this turn?"), "no abort dialog after adoption with no turn");
		assert.deepEqual(m.posts, []);
	} finally { m.release(); await m.close(); }
});

test("Esc after a failed full read does not offer an abort", async () => {
	const m = await mount(shown, [...earlier, ...shown], { historyComplete: false, status: 500 });
	try {
		m.release(); await m.settle();
		assert.ok(m.text().includes("Could not sync the saved session"));
		await act(async () => { window.dispatchEvent(new window.Event("lh:kbd-abort-turn")); });
		assert.ok(!m.text().includes("Abort this turn?"));
		assert.deepEqual(m.posts, []);
	} finally { m.release(); await m.close(); }
});
