"use client";

/**
 * The chat the sidebar is opening right now. The sidebar sets it on click so
 * `app/chat/[id]/loading.tsx` can paint the skeleton WITH the row's title
 * before the session's data arrives. It clears itself once the path reaches
 * that chat.
 */

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";

export type OpeningChat = { id: string; title: string };

type OpeningChatValue = {
	opening: OpeningChat | null;
	setOpening: (next: OpeningChat | null) => void;
};

const OpeningChatContext = createContext<OpeningChatValue>({ opening: null, setOpening() {} });

export function OpeningChatProvider({ children }: { children: ReactNode }) {
	const pathname = usePathname();
	const [stored, setStored] = useState<OpeningChat | null>(null);
	// Derived so the stale value is never visible, even for one render.
	const opening = stored && pathname !== `/chat/${stored.id}` ? stored : null;
	useEffect(() => {
		if (stored && pathname === `/chat/${stored.id}`) setStored(null);
	}, [stored, pathname]);
	const setOpening = useCallback((next: OpeningChat | null) => setStored(next), []);
	const value = useMemo(() => ({ opening, setOpening }), [opening, setOpening]);
	return <OpeningChatContext.Provider value={value}>{children}</OpeningChatContext.Provider>;
}

export function useOpeningChat(): OpeningChatValue {
	return useContext(OpeningChatContext);
}

/** The sidebar's open action: no-op on the chat already shown, else mark it
 *  as opening (title for the skeleton) and navigate. */
export function openChatFromRow({ id, title, pathname, setOpening, push }: {
	id: string;
	title: string;
	pathname: string | null;
	setOpening: (next: OpeningChat | null) => void;
	push: (href: string) => void;
}): void {
	if (pathname === `/chat/${id}`) return;
	setOpening({ id, title });
	push(`/chat/${id}`);
}

/** Prefetch a chat route at most once per id (hover/focus can repeat). */
export function createPrefetchOnce(prefetch: (href: string) => void): (id: string) => void {
	const done = new Set<string>();
	return (id) => {
		if (done.has(id)) return;
		done.add(id);
		prefetch(`/chat/${id}`);
	};
}

/** Stable per-component prefetch-once callback bound to a router. */
export function usePrefetchChatOnce(prefetch: (href: string) => void): (id: string) => void {
	const ref = useRef<((id: string) => void) | null>(null);
	const latest = useRef(prefetch);
	latest.current = prefetch;
	ref.current ??= createPrefetchOnce((href) => latest.current(href));
	return ref.current;
}
