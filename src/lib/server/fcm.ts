import { createSign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { serverEnv } from './env';

const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');

/**
 * Sends one notification to one phone through Firebase, using the service
 * account key at FIREBASE_KEY_PATH. 'gone' means the app was removed from
 * that phone. Never throws: a notification must not break filing a rip.
 */
export async function sendFcm(
	token: string,
	title: string,
	body: string
): Promise<'sent' | 'gone' | 'failed'> {
	try {
		if (!serverEnv.FIREBASE_KEY_PATH) throw new Error('FIREBASE_KEY_PATH is not set');
		const key = JSON.parse(readFileSync(serverEnv.FIREBASE_KEY_PATH, 'utf8'));

		const now = Math.floor(Date.now() / 1000);
		const claims = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({
			iss: key.client_email,
			scope: 'https://www.googleapis.com/auth/firebase.messaging',
			aud: 'https://oauth2.googleapis.com/token',
			iat: now,
			exp: now + 600
		})}`;
		const signature = createSign('RSA-SHA256').update(claims).sign(key.private_key, 'base64url');
		const auth = await fetch('https://oauth2.googleapis.com/token', {
			method: 'POST',
			body: new URLSearchParams({
				grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
				assertion: `${claims}.${signature}`
			}),
			signal: AbortSignal.timeout(20_000)
		});
		if (!auth.ok) throw new Error(`Google sign-in returned ${auth.status}`);
		const { access_token } = await auth.json();

		const res = await fetch(
			`https://fcm.googleapis.com/v1/projects/${key.project_id}/messages:send`,
			{
				method: 'POST',
				headers: { Authorization: `Bearer ${access_token}`, 'Content-Type': 'application/json' },
				body: JSON.stringify({
					message: {
						token,
						notification: { title, body },
						android: { priority: 'HIGH', notification: { channel_id: 'rips' } }
					}
				}),
				signal: AbortSignal.timeout(20_000)
			}
		);
		if (res.ok) return 'sent';
		const reply = await res.text();
		if (reply.includes('UNREGISTERED')) return 'gone';
		throw new Error(`Firebase returned ${res.status}: ${reply.slice(0, 300)}`);
	} catch (err) {
		console.error('[push] Firebase send failed:', err instanceof Error ? err.message : err);
		return 'failed';
	}
}
