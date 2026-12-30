import webPush from 'web-push';
import { eq } from 'drizzle-orm';
import { db } from './db';
import { pushDevices, pushSubscriptions } from './db/schema';
import { serverEnv } from './env';
import { sendFcm } from './fcm';

webPush.setVapidDetails(
	serverEnv.VAPID_SUBJECT,
	serverEnv.VAPID_PUBLIC_KEY,
	serverEnv.VAPID_PRIVATE_KEY
);

/**
 * Sends a push notification to every phone with the Android app and every
 * subscribed browser. One that's gone (uninstalled, cleared data, etc.) is
 * pruned rather than retried forever.
 */
export async function notifyAll(title: string, body: string): Promise<void> {
	const subscriptions = db.select().from(pushSubscriptions).all();

	const devices = db.select().from(pushDevices).all();

	await Promise.all([
		...devices.map(async ({ token }) => {
			if ((await sendFcm(token, title, body)) === 'gone') {
				db.delete(pushDevices).where(eq(pushDevices.token, token)).run();
			}
		}),
		...subscriptions.map(async (sub) => {
			try {
				await webPush.sendNotification(
					{
						endpoint: sub.endpoint,
						keys: { p256dh: sub.p256dh, auth: sub.auth }
					},
					JSON.stringify({ title, body })
				);
			} catch (err) {
				const statusCode = (err as { statusCode?: number }).statusCode;
				if (statusCode === 404 || statusCode === 410) {
					db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, sub.id)).run();
				} else {
					console.error(`[push] failed to notify subscription ${sub.id}:`, err);
				}
			}
		})
	]);
}
