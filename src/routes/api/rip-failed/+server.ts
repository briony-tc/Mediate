import { join } from 'node:path';
import { json } from '@sveltejs/kit';
import { and, eq, isNull } from 'drizzle-orm';
import type { RequestHandler } from './$types';
import { db } from '$lib/server/db';
import { discs, pipelineEvents } from '$lib/server/db/schema';
import { serverEnv } from '$lib/server/env';
import { isAuthorizedRipWebhook } from '$lib/server/webhookAuth';
import { logPipelineEvent } from '$lib/server/pipelineEvents';
import { notifyAll } from '$lib/server/push';

/**
 * Called by the auto-rip script when it gives up on a disc (unreadable
 * label, or makemkvcon failing). Before this existed a failed rip left its
 * disc showing 'ripping' for good with nothing to say why - confirmed live:
 * an expired MakeMKV beta failed every rip from 2026-10 to 2026-12 unseen.
 *
 * The disc's own status is deliberately left alone: re-inserting it carries
 * on from 'ripping' exactly as before. The failure is recorded as a
 * pipeline event (one open rip_failed event at a time, refreshed to the
 * latest failure) and pushed; /api/widget/status stops calling the disc
 * ripping until a newer progress report arrives, and /api/rip-complete
 * clears the event once a rip gets all the way through.
 */
export const POST: RequestHandler = async ({ request }) => {
	if (!isAuthorizedRipWebhook(request)) {
		return json({ error: 'unauthorized' }, { status: 401 });
	}

	const body = await request.json().catch(() => null);
	const stagingFolderName =
		typeof body?.stagingFolderName === 'string' ? body.stagingFolderName : '';
	const reason = String(body?.reason || 'unknown error').slice(0, 300);

	const disc = stagingFolderName
		? db
				.select()
				.from(discs)
				.where(
					and(
						eq(discs.stagedPath, join(serverEnv.STAGING_PATH, stagingFolderName)),
						eq(discs.status, 'ripping')
					)
				)
				.get()
		: undefined;

	const which = disc
		? [
				disc.title,
				disc.season && `season ${disc.season}`,
				disc.discNumber && `disc ${disc.discNumber}`
			]
				.filter(Boolean)
				.join(', ')
		: stagingFolderName || 'A disc';
	const message = `${which}: ${reason}`;

	const open = db
		.select()
		.from(pipelineEvents)
		.where(and(eq(pipelineEvents.kind, 'rip_failed'), isNull(pipelineEvents.dismissedAt)))
		.get();
	if (open) {
		db.update(pipelineEvents)
			.set({ message, createdAt: Date.now() })
			.where(eq(pipelineEvents.id, open.id))
			.run();
	} else {
		logPipelineEvent('rip_failed', message);
	}

	await notifyAll('Rip failed', message);
	return json({ outcome: 'logged', discId: disc?.id ?? null });
};
