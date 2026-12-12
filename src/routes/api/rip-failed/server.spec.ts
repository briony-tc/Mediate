import { afterEach, describe, expect, it, vi } from 'vitest';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { createDb } from '$lib/server/db/client';
import { discs, pipelineEvents } from '$lib/server/db/schema';

const testDb = createDb(':memory:');
migrate(testDb, { migrationsFolder: 'drizzle' });
vi.mock('$lib/server/db', () => ({ db: testDb }));

const SECRET = 'test-webhook-secret';
const mockEnv: Record<string, string | undefined> = {
	RIP_WEBHOOK_SECRET: SECRET,
	STAGING_PATH: '/media/staging'
};
vi.mock('$env/dynamic/private', () => ({ env: mockEnv }));

const notifyAll = vi.fn();
vi.mock('$lib/server/push', () => ({ notifyAll: (...a: unknown[]) => notifyAll(...a) }));

const { POST } = await import('./+server');

function makeRequest(body: unknown, authorization = `Bearer ${SECRET}`) {
	return {
		request: {
			json: async () => body,
			headers: {
				get: (name: string) => (name.toLowerCase() === 'authorization' ? authorization : null)
			}
		}
	} as Parameters<typeof POST>[0];
}

const openEvents = () =>
	testDb
		.select()
		.from(pipelineEvents)
		.all()
		.filter((e) => e.kind === 'rip_failed' && e.dismissedAt === null);

afterEach(() => {
	testDb.delete(discs).run();
	testDb.delete(pipelineEvents).run();
	notifyAll.mockReset();
});

describe('POST /api/rip-failed', () => {
	it('returns 401 when the bearer secret is wrong', async () => {
		const response = await POST(makeRequest({ reason: 'x' }, 'Bearer wrong'));
		expect(response.status).toBe(401);
		expect(openEvents()).toHaveLength(0);
	});

	it('names the ripping disc, logs one event and pushes it', async () => {
		const [disc] = testDb
			.insert(discs)
			.values({
				title: 'Criminal Minds',
				mediaType: 'tv',
				watchmodeId: 1,
				season: 9,
				discNumber: 1,
				status: 'ripping',
				stagedPath: '/media/staging/CRIMINAL_MINDS_S9_D1'
			})
			.returning()
			.all();

		const response = await POST(
			makeRequest({
				stagingFolderName: 'CRIMINAL_MINDS_S9_D1',
				reason: 'This application version is too old.'
			})
		);

		expect(await response.json()).toEqual({ outcome: 'logged', discId: disc.id });
		const message = 'Criminal Minds, season 9, disc 1: This application version is too old.';
		expect(openEvents().map((e) => e.message)).toEqual([message]);
		expect(notifyAll).toHaveBeenCalledWith('Rip failed', message);
		// left at 'ripping' on purpose, so re-inserting the disc carries on as before
		expect(testDb.select().from(discs).get()?.status).toBe('ripping');
	});

	it('keeps one open event, refreshed to the latest failure', async () => {
		await POST(makeRequest({ reason: 'first' }));
		await POST(makeRequest({ stagingFolderName: 'SOME_DISC', reason: 'second' }));

		expect(openEvents().map((e) => e.message)).toEqual(['SOME_DISC: second']);
	});

	it('copes with no folder (the label could not be read)', async () => {
		const response = await POST(makeRequest({ reason: "Couldn't read the disc's volume label" }));

		expect((await response.json()).discId).toBeNull();
		expect(openEvents()[0].message).toBe("A disc: Couldn't read the disc's volume label");
	});
});
