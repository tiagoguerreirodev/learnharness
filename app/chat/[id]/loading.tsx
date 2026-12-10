"use client";

import { useParams } from "next/navigation";
import { ChatSkeleton } from "@/components/chat-skeleton";
import { useOpeningChat } from "@/components/opening-chat";

export default function Loading() {
	const { id } = useParams<{ id: string }>();
	const { opening } = useOpeningChat();
	// Only the chat being loaded may lend its title (an interrupted navigation
	// can leave another chat's value behind).
	return <ChatSkeleton title={opening?.id === id ? opening.title : undefined} />;
}
