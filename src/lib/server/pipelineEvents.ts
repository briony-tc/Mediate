import { and, eq, isNull } from 'drizzle-orm';
import { db } from './db';
import { pipelineEvents } from './db/schema';
import type { PipelineEventKind } from '$lib/types';

/**
 * Fire-and-forget (mirrors push.ts's notifyAll shape) - a logging failure
 * must never break the actual request/boot path calling this.
 *
 * Boot-time misconfiguration warnings are limited to one undismissed row per
 * kind, or every restart would add another. The rest are each about one disc
 * or file, so only an exact repeat is folded into the row already showing
 * (with its time brought up to date) - a second disc's problem gets its own.
 */
const ONE_AT_A_TIME: PipelineEventKind[] = [
	'staging_path_misconfigured',
	'jellyfin_path_misconfigured'
];

export function logPipelineEvent(kind: PipelineEventKind, message: string): void {
	try {
		const existing = db
			.select()
			.from(pipelineEvents)
			.where(
				and(
					eq(pipelineEvents.kind, kind),
					isNull(pipelineEvents.dismissedAt),
					ONE_AT_A_TIME.includes(kind) ? undefined : eq(pipelineEvents.message, message)
				)
			)
			.get();
		if (existing) {
			if (!ONE_AT_A_TIME.includes(kind))
				db.update(pipelineEvents)
					.set({ createdAt: Date.now() })
					.where(eq(pipelineEvents.id, existing.id))
					.run();
			return;
		}
		db.insert(pipelineEvents).values({ kind, message }).run();
	} catch (err) {
		console.error(`[pipelineEvents] failed to persist "${kind}" event:`, err);
	}
}
