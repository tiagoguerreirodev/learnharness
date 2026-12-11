import { notFound } from "next/navigation";
import { Chat } from "@/components/chat";
import { ClearOpeningChat } from "@/components/opening-chat";
import { chatOpeningView, resolveSettings, slotsConfigured } from "@/src/core";
import { compactionInFlight, getChat, isTurnRunning, readSettingsRecord, sessionCost, sessionCoverage, turnFailure } from "@/src/server";

export const dynamic = "force-dynamic";

export default async function ChatPage({
	params,
	searchParams,
}: {
	params: Promise<{ id: string }>;
	searchParams: Promise<{ prompt?: string }>;
}) {
	const [{ id }, { prompt }] = await Promise.all([params, searchParams]);
	const chat = getChat(id);
	if (!chat) notFound();
	// The persistent setup CTA's seed (BYOK, owner 2026-09-22): slotsConfigured
	// over the settings record, server-read — the same gate home/new read. The
	// server's 503 stays the truth; this only decides whether the pill rides.
	const record = readSettingsRecord();
	const graph = chat.kind !== "practice" ? resolveSettings(record).graph : undefined;
	const initiallyInFlight = isTurnRunning(chat.id);
	const initiallyCompacting = compactionInFlight(chat.id);
	// Long, heavy idle sessions open on a safe tail; the client fetches the rest. A
	// running turn, a compaction or a ?prompt= seed needs the whole record up front.
	const view = chatOpeningView(chat.messages, { inFlight: initiallyInFlight, compacting: initiallyCompacting, prompt });
	return (
		<>
		<ClearOpeningChat id={chat.id} />
		<Chat
			key={chat.id}
			chatId={chat.id}
			title={chat.title}
			kind={chat.kind ?? "teach"}
			initialMessages={view.messages}
			historyComplete={view.complete}
			initialStats={{ turns: chat.turns, pricing: sessionCost(chat) }}
			initialError={turnFailure(chat.id)}
			initialConfigured={slotsConfigured(record?.models)}
			initialModelControl={{ session: chat.settings, models: record?.models }}
			initialCoverage={graph && {
				graph: { enabled: graph.enabled, chunkTokens: graph.extractionChunkTokens },
				coverage: graph.enabled ? sessionCoverage(chat.id, chat) : null,
			}}
			initialPrompt={prompt}
			// A teacher turn that outlived its client: the remounted view must
			// attach (busy shimmer + poll), never resurrect the stale record.
			initiallyInFlight={initiallyInFlight}
			initiallyCompacting={initiallyCompacting}
		/>
		</>
	);
}
