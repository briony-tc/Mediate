import { json, type Handle } from '@sveltejs/kit';
import { runMigrations } from '$lib/server/db/migrate';
import { startWatcher } from '$lib/server/watcher/watcher';

runMigrations();
startWatcher();

export const handle: Handle = async ({ event, resolve }) => {
	// Another website can make the browser send a POST with no content-type (or
	// a form one, which SvelteKit already refuses) without asking first, but not
	// a JSON one. Everything here that changes something is sent as JSON, so
	// this is what stops a random page from removing discs.
	if (
		event.url.pathname.startsWith('/api/') &&
		event.request.method !== 'GET' &&
		event.request.method !== 'HEAD' &&
		!event.request.headers.get('content-type')?.startsWith('application/json')
	)
		return json({ error: 'JSON only' }, { status: 415 });
	return resolve(event);
};
