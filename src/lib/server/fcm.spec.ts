import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';

const path = join(mkdtempSync(join(tmpdir(), 'fcm-')), 'key.json');
const env = vi.hoisted(() => ({ FIREBASE_KEY_PATH: '' as string | undefined }));
vi.mock('./env', () => ({ serverEnv: env }));
const { sendFcm } = await import('./fcm');

const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
writeFileSync(
	path,
	JSON.stringify({
		project_id: 'made-up',
		client_email: 'nobody@example.com',
		private_key: privateKey.export({ type: 'pkcs8', format: 'pem' })
	})
);

afterEach(() => vi.unstubAllGlobals());

function firebaseSays(status: number, reply: object) {
	const fetch = vi
		.fn()
		.mockResolvedValueOnce(Response.json({ access_token: 'made-up' }))
		.mockResolvedValueOnce(Response.json(reply, { status }));
	vi.stubGlobal('fetch', fetch);
	return fetch;
}

it('sends, notices a removed app, and never throws', async () => {
	env.FIREBASE_KEY_PATH = path;
	const fetch = firebaseSays(200, {});
	expect(await sendFcm('phone', 'Rip complete', 'Alien filed into Jellyfin.')).toBe('sent');
	const [url, init] = fetch.mock.calls[1];
	expect(url).toBe('https://fcm.googleapis.com/v1/projects/made-up/messages:send');
	expect(JSON.parse(init.body).message).toMatchObject({
		token: 'phone',
		notification: { title: 'Rip complete', body: 'Alien filed into Jellyfin.' }
	});

	vi.spyOn(console, 'error').mockImplementation(() => {});
	firebaseSays(404, { error: { details: [{ errorCode: 'UNREGISTERED' }] } });
	expect(await sendFcm('phone', 'a', 'b')).toBe('gone');
	firebaseSays(500, {});
	expect(await sendFcm('phone', 'a', 'b')).toBe('failed');
	env.FIREBASE_KEY_PATH = undefined;
	expect(await sendFcm('phone', 'a', 'b')).toBe('failed');
});
