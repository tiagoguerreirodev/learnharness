/**
 * Layout-only placeholder for a chat session while it opens. It reuses the
 * Chat surface's classes (top bar, transcript column, composer dock) so the
 * swap to the real session does not jump; theme tokens only, no behavior.
 */

import { TopBar } from "@/components/top-bar";

const COLUMN = "lh-transcript-column mx-auto w-full px-6";
const DOCK = "mx-auto w-full max-w-[46rem] px-4";
const MESSAGE_WIDTHS = ["w-2/3", "w-full", "w-5/6", "w-3/5"];

export function ChatSkeleton({ title }: { title?: string }) {
	return (
		<div data-testid="chat-skeleton" aria-busy="true" data-session-surface="" className="flex h-dvh">
			<div className="flex min-w-0 flex-1 flex-col">
				<TopBar>
					{title
						? <span className="min-w-4 shrink truncate font-title text-3xl tracking-tight">{title}</span>
						: <div aria-hidden="true" className="h-6 w-48 animate-pulse rounded-md bg-muted" />}
					<div className="min-w-4 flex-1" aria-hidden="true" />
				</TopBar>
				<div className="relative flex min-h-0 flex-1">
					<div className="h-full min-w-0 flex-1 overflow-hidden">
						<div className={`${COLUMN} flex flex-col gap-4 pt-4`}>
							{MESSAGE_WIDTHS.map((width, i) => (
								<div key={i} aria-hidden="true" className={`h-16 animate-pulse rounded-2xl bg-muted ${width} ${i % 2 === 0 ? "" : "self-end"}`} />
							))}
						</div>
					</div>
					<div className="pointer-events-none absolute inset-x-0 bottom-0">
						<div className="relative bg-background pb-5">
							<div className={DOCK}>
								<div aria-disabled="true" className="overflow-hidden rounded-2xl border bg-card shadow-lg">
									<div className="flex items-end gap-1.5 p-1.5">
										<div className="min-h-10 flex-1 px-2.5 py-2" />
									</div>
								</div>
							</div>
						</div>
					</div>
				</div>
			</div>
		</div>
	);
}
