import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { db } from '$lib/server/db';
import { pushDevices } from '$lib/server/db/schema';

/** The Android app sends its Firebase address here each time it opens. */
export const POST: RequestHandler = async ({ request }) => {
	const body = await request.json().catch(() => null);
	const token: unknown = body?.token;
	if (typeof token !== 'string' || token.length < 20 || token.length > 4096) {
		return json({ error: 'token is required' }, { status: 400 });
	}
	db.insert(pushDevices).values({ token }).onConflictDoNothing().run();
	return json({ ok: true }, { status: 201 });
};
