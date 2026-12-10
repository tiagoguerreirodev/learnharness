"use client";

/**
 * The chat the sidebar is opening right now. The sidebar sets it on click so
 * `app/chat/[id]/loading.tsx` can paint the skeleton WITH the row's title
 * before the session's data arrives. The chat page clears it on mount.
 */

import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

export type OpeningChat = { id: string; title: string };

type OpeningChatValue = {
	opening: OpeningChat | null;
	setOpening: (next: OpeningChat | null | ((current: OpeningChat | null) => OpeningChat | null)) => void;
};

const OpeningChatContext = createContext<OpeningChatValue>({ opening: null, setOpening() {} });

export function OpeningChatProvider({ children }: { children: ReactNode }) {
	// Kept until the real chat page mounts (ClearOpeningChat): the new path and
	// the loading fallback render together, so the path cannot signal "done".
	const [opening, setOpening] = useState<OpeningChat | null>(null);
	const value = useMemo(() => ({ opening, setOpening }), [opening]);
	return <OpeningChatContext.Provider value={value}>{children}</OpeningChatContext.Provider>;
}

/** Rendered by the chat page: once it mounts, the skeleton is gone. */
export function ClearOpeningChat({ id }: { id: string }) {
	const { setOpening } = useOpeningChat();
	useEffect(() => {
		setOpening((current) => (current?.id === id ? null : current));
	}, [id, setOpening]);
	return null;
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
