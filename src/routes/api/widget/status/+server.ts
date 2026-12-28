import { json } from '@sveltejs/kit';
import { and, desc, eq, isNotNull, isNull } from 'drizzle-orm';
import type { RequestHandler } from './$types';
import { db } from '$lib/server/db';
import { discs, pipelineEvents } from '$lib/server/db/schema';

/**
 * Small, unauthenticated status summary polled by the Android home-screen
 * widget (and anything else that just wants "what's happening right now"
 * without the full rip-queue page load). Same no-auth model as the rest of
 * the app - this is trusted-home-network-only, like everything else here.
 *
 * A failed rip leaves its disc at 'ripping' (see api/rip-failed), so a disc
 * only counts as ripping here if its last progress report is newer than the
 * open rip_failed event; otherwise that failure is reported instead.
 */
export const GET: RequestHandler = async () => {
	const armed = db.select().from(discs).where(isNotNull(discs.armedAt)).get();
	// Newest report first: an earlier failed rip also sits at 'ripping', and
	// must not hide the one that's actually running.
	const ripping = db
		.select()
		.from(discs)
		.where(eq(discs.status, 'ripping'))
		.orderBy(desc(discs.updatedAt))
		.get();
	const failure = db
		.select()
		.from(pipelineEvents)
		.where(and(eq(pipelineEvents.kind, 'rip_failed'), isNull(pipelineEvents.dismissedAt)))
		.orderBy(desc(pipelineEvents.createdAt))
		.get();
	const retriedSince = !!ripping && !!failure && ripping.updatedAt > failure.createdAt;
	const stillRipping = !!ripping && (!failure || retriedSince);

	return json({
		armed: armed
			? {
					id: armed.id,
					title: armed.title,
					mediaType: armed.mediaType,
					season: armed.season,
					discNumber: armed.discNumber
				}
			: null,
		ripping: stillRipping
			? {
					id: ripping.id,
					title: ripping.title,
					mediaType: ripping.mediaType,
					ripTitlesCompleted: ripping.ripTitlesCompleted,
					ripTitlesTotal: ripping.ripTitlesTotal
				}
			: null,
		failed: failure && !retriedSince ? { message: failure.message, at: failure.createdAt } : null
	});
};
