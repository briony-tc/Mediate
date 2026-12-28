import { describe, expect, it, vi } from 'vitest';

vi.mock('$lib/server/db/migrate', () => ({ runMigrations: () => {} }));
vi.mock('$lib/server/watcher/watcher', () => ({ startWatcher: () => {} }));

const { handle } = await import('./hooks.server');

function call(method: string, path: string, headers: Record<string, string> = {}) {
	const request = new Request(`http://mediate.lan${path}`, {
		method,
		headers,
		body: method === 'GET' ? undefined : '{"discId":1}'
	});
	const resolve = vi.fn(async () => new Response('ok'));
	const event = { request, url: new URL(request.url) };
	return { resolve, response: handle({ event, resolve } as never) };
}

describe('another website posting to the API', () => {
	// A page on any site can send a POST with no content-type (a Blob body)
	// without the browser asking first. SvelteKit only blocks form types.
	it('is refused when the body is not marked as JSON', async () => {
		const { resolve, response } = call('POST', '/api/remove');
		expect((await response).status).toBe(415);
		expect(resolve).not.toHaveBeenCalled();
	});

	it('lets the app’s own JSON requests through', async () => {
		const { resolve, response } = call('POST', '/api/remove', {
			'content-type': 'application/json'
		});
		expect((await response).status).toBe(200);
		expect(resolve).toHaveBeenCalled();
	});

	it('leaves reads and pages alone', async () => {
		expect((await call('GET', '/api/widget/status').response).status).toBe(200);
		expect((await call('GET', '/collection').response).status).toBe(200);
	});
});
