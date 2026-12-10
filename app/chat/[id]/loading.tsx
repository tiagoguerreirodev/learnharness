"use client";

import { ChatSkeleton } from "@/components/chat-skeleton";
import { useOpeningChat } from "@/components/opening-chat";

export default function Loading() {
	return <ChatSkeleton title={useOpeningChat().opening?.title} />;
}
