/**
 * Chat-switch skeleton: the titled placeholder shown while a session opens,
 * the opening-chat context that carries its title, and the sidebar's pure
 * open/prefetch helpers (the full Sidebar has no router-mock harness).
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime.js";
import { ChatSkeleton } from "../components/chat-skeleton.tsx";
import { OpeningChatProvider, createPrefetchOnce, openChatFromRow, useOpeningChat } from "../components/opening-chat.tsx";
import { SessionRow } from "../components/sidebar.tsx";
import type { ChatListItem } from "../src/core/index.ts";

describe("ChatSkeleton", () => {
	it("shows the title and the skeleton test id", () => {
		const html = renderToStaticMarkup(<ChatSkeleton title="Revisão" />);
		assert.match(html, /data-testid="chat-skeleton"/);
		assert.match(html, /Revisão/);
		assert.match(html, /aria-disabled="true"/);
		assert.equal((html.match(/animate-pulse/g) ?? []).length >= 4, true);
	});

	it("renders no title text without a title", () => {
		const html = renderToStaticMarkup(<ChatSkeleton />);
		assert.match(html, /data-testid="chat-skeleton"/);
		assert.doesNotMatch(html, /font-title[^>]*>[^<]+</);
	});
});

type Opening = ReturnType<typeof useOpeningChat>;

async function mountProvider(initialPath: string) {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true });
	const root = createRoot(dom.document.querySelector("#root") as unknown as Element);
	let latest: Opening | undefined;
	const Probe = () => { latest = useOpeningChat(); return null; };
	const render = (pathname: string) => act(async () => {
		root.render(<PathnameContext.Provider value={pathname}><OpeningChatProvider><Probe /></OpeningChatProvider></PathnameContext.Provider>);
	});
	await render(initialPath);
	return { get: () => latest!, render, close: () => act(async () => { root.unmount(); }) };
}

describe("OpeningChatProvider", () => {
	it("keeps the latest opening chat and clears it when the path reaches that chat", async () => {
		const h = await mountProvider("/chat/z");
		await act(async () => { h.get().setOpening({ id: "a", title: "A" }); });
		await act(async () => { h.get().setOpening({ id: "b", title: "B" }); });
		assert.equal(h.get().opening?.title, "B");
		await h.render("/chat/b");
		assert.equal(h.get().opening, null);
		await h.close();
	});
});

describe("sidebar open and prefetch helpers", () => {
	it("openChatFromRow sets the opening chat with the row title, then pushes", () => {
		const calls: string[] = [];
		openChatFromRow({
			id: "c1", title: "Row title", pathname: "/chat/other",
			setOpening: (next) => calls.push(`opening:${next?.id}:${next?.title}`),
			push: (href) => calls.push(`push:${href}`),
		});
		assert.deepEqual(calls, ["opening:c1:Row title", "push:/chat/c1"]);
	});

	it("openChatFromRow does nothing when already on that chat", () => {
		const calls: string[] = [];
		openChatFromRow({ id: "c1", title: "T", pathname: "/chat/c1", setOpening: () => calls.push("o"), push: () => calls.push("p") });
		assert.deepEqual(calls, []);
	});

	it("createPrefetchOnce prefetches each id a single time", () => {
		const seen: string[] = [];
		const prefetch = createPrefetchOnce((href) => seen.push(href));
		prefetch("a"); prefetch("a"); prefetch("b");
		assert.deepEqual(seen, ["/chat/a", "/chat/b"]);
	});

	it("SessionRow calls onPrefetch on pointer enter (React maps it from pointerover) and focus", async () => {
		const dom = parseHTML("<html><body><div id='root'></div></body></html>");
		Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true });
		const root = createRoot(dom.document.querySelector("#root") as unknown as Element);
		let count = 0;
		const chat: ChatListItem = {
			id: "c1", title: "T", kind: "teach", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-02T00:00:00.000Z",
			messageCount: 1, phase: "probe", pendingQuestion: false, pendingProblem: false, busy: false, compacting: false,
		};
		await act(async () => { root.render(<SessionRow chat={chat} active={false} onOpen={() => {}} onPrefetch={() => { count++; }} />); });
		const button = dom.document.querySelector("button") as unknown as HTMLElement;
		await act(async () => { button.dispatchEvent(new dom.window.Event("pointerover", { bubbles: true })); });
		await act(async () => { button.dispatchEvent(new dom.window.Event("focusin", { bubbles: true })); });
		assert.equal(count, 2);
		await act(async () => { root.unmount(); });
	});
});
