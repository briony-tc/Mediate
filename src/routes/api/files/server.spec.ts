import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	utimesSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { createDb } from '$lib/server/db/client';
import { discs, pipelineEvents, unmatchedFiles } from '$lib/server/db/schema';

const testDb = createDb(':memory:');
migrate(testDb, { migrationsFolder: 'drizzle' });
const env = { STAGING_PATH: '', JELLYFIN_PATH: '' };
vi.mock('$lib/server/db', () => ({ db: testDb }));
vi.mock('$lib/server/env', () => ({ serverEnv: env }));

const { GET, POST } = await import('./+server');
const { suggestionsFor } = await import('$lib/server/files');

let root: string;
const staging = (...p: string[]) => join(env.STAGING_PATH, ...p);
const library = (...p: string[]) => join(env.JELLYFIN_PATH, ...p);

function put(path: string, content = 'x', ageMinutes = 60) {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, content);
	const then = new Date(Date.now() - ageMinutes * 60_000);
	utimesSync(path, then, then);
}

async function post(body: unknown, contentType = 'application/json') {
	const request = new Request('http://x/api/files', {
		method: 'POST',
		headers: { 'content-type': contentType },
		body: JSON.stringify(body)
	});
	const response = await POST({ request } as Parameters<typeof POST>[0]);
	return { status: response.status, ...(await response.json()) };
}

const move = (path: string, folder: string, name?: string, from = 'staging', to = 'jellyfin') =>
	post({ action: 'move', tree: from, path, to: { tree: to, folder, name } });
const remove = (tree: string, path: string) => post({ action: 'delete', tree, path });

function makeDisc(overrides: Partial<typeof discs.$inferInsert> = {}) {
	return testDb
		.insert(discs)
		.values({ title: 'Criminal Minds', mediaType: 'tv', season: 9, watchmodeId: 1, ...overrides })
		.returning()
		.get();
}

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), 'mediate-files-'));
	env.STAGING_PATH = join(root, 'staging');
	env.JELLYFIN_PATH = join(root, 'jellyfin');
	mkdirSync(staging());
	mkdirSync(library('movies'), { recursive: true });
	mkdirSync(library('tv'));
	put(join(root, 'secret.txt'), 'secret');
});

afterEach(() => {
	testDb.delete(unmatchedFiles).run();
	testDb.delete(pipelineEvents).run();
	testDb.delete(discs).run();
	rmSync(root, { recursive: true, force: true });
});

describe('staying inside the two folders', () => {
	it.each(['../secret.txt', 'RIP/../../secret.txt', './x', 'a\0b'])('refuses %j', async (path) => {
		put(staging('RIP', 'a.mkv'));
		expect((await remove('staging', path)).status).toBe(400);
		expect((await move('RIP/a.mkv', path)).status).toBe(400);
		expect(readFileSync(join(root, 'secret.txt'), 'utf8')).toBe('secret');
	});

	it('refuses to follow a symlink out', async () => {
		symlinkSync(root, staging('out'));
		expect((await remove('staging', 'out/secret.txt')).status).toBe(400);
		const url = new URL('http://x/api/files?tree=staging&path=out');
		expect((await GET({ url } as Parameters<typeof GET>[0])).status).toBe(400);
	});

	it.each(['a/b', '..', '.hidden', ''])('refuses the name %j', async (name) => {
		put(staging('RIP', 'a.mkv'));
		expect((await move('RIP/a.mkv', 'movies/X', name)).status).toBe(400);
	});

	it('refuses anything but a JSON post, which other websites cannot send', async () => {
		put(staging('a.mkv'));
		const result = await post({ action: 'delete', tree: 'staging', path: 'a.mkv' }, 'text/plain');
		expect(result.status).toBe(415);
		expect(existsSync(staging('a.mkv'))).toBe(true);
	});
});

describe('moving', () => {
	it('files a held-back bonus video and clears every trace of it', async () => {
		put(staging('RIP', 'G1.mkv'), 'video');
		put(staging('RIP', '.DS_Store'));
		testDb
			.insert(unmatchedFiles)
			.values([
				{ path: staging('RIP', 'G1.mkv'), tree: 'staging' },
				{ path: staging('RIP'), tree: 'staging' },
				{ path: staging('RIP2'), tree: 'staging' }
			])
			.run();
		testDb
			.insert(pipelineEvents)
			.values([
				{
					kind: 'tv_bonus_content_excluded',
					message: `left in Needs Attention at ${staging('RIP', 'G1.mkv')}.`
				},
				{ kind: 'rip_failed', message: staging('RIP', 'G1.mkv') + '.' }
			])
			.run();

		const folder = 'tv/Criminal Minds/Season 9/behind the scenes';
		mkdirSync(library('tv/Criminal Minds/Season 9'), { recursive: true });
		const result = await move('RIP/G1.mkv', folder, 'Bonus');

		expect(result).toMatchObject({ status: 200, tree: 'jellyfin', path: `${folder}/Bonus.mkv` });
		expect(readFileSync(library(folder, 'Bonus.mkv'), 'utf8')).toBe('video');
		expect(existsSync(staging('RIP'))).toBe(false);
		expect(testDb.select().from(unmatchedFiles).all()).toMatchObject([{ path: staging('RIP2') }]);
		const open = testDb.select().from(pipelineEvents).all();
		expect(open.filter((e) => e.dismissedAt === null).map((e) => e.kind)).toEqual(['rip_failed']);
	});

	it('leaves the rip folder while other files are in it', async () => {
		put(staging('RIP', 'a.mkv'));
		put(staging('RIP', 'b.mkv'));
		expect((await move('RIP/a.mkv', 'movies/X')).status).toBe(200);
		expect(existsSync(staging('RIP', 'b.mkv'))).toBe(true);
	});

	it('never overwrites', async () => {
		put(staging('RIP', 'a.mkv'), 'new');
		put(library('movies/X/a.mkv'), 'old');
		expect((await move('RIP/a.mkv', 'movies/X')).status).toBe(409);
		expect(readFileSync(library('movies/X/a.mkv'), 'utf8')).toBe('old');
		expect(readFileSync(staging('RIP', 'a.mkv'), 'utf8')).toBe('new');
	});

	it('keeps a disc linked when its filed copy is moved or renamed', async () => {
		put(library('movies/Old/Film.mkv'));
		const disc = makeDisc({
			mediaType: 'movie',
			status: 'complete',
			completePath: library('movies/Old/Film.mkv')
		});
		expect((await move('movies/Old', 'movies', 'New', 'jellyfin')).status).toBe(200);
		const after = testDb.select().from(discs).get();
		expect(after).toMatchObject({
			id: disc.id,
			status: 'complete',
			completePath: library('movies/New/Film.mkv')
		});
	});

	it("won't take a disc's filed copy out of the library", async () => {
		put(library('movies/X/Film.mkv'));
		makeDisc({ status: 'complete', completePath: library('movies/X/Film.mkv') });
		const result = await move('movies/X/Film.mkv', '', undefined, 'jellyfin', 'staging');
		expect(result.status).toBe(409);
		expect(existsSync(library('movies/X/Film.mkv'))).toBe(true);
	});

	it("won't make folders in staging, which would look like a new rip", async () => {
		put(library('movies/X/a.mkv'));
		expect((await move('movies/X', '', 'X', 'jellyfin', 'staging')).status).toBe(409);
		expect((await move('movies/X/a.mkv', 'NEW', 'a', 'jellyfin', 'staging')).status).toBe(409);
		expect(existsSync(staging('NEW'))).toBe(false);
	});

	it("won't touch a rip in progress, or the movies and tv folders", async () => {
		put(staging('RIP', 'a.mkv'));
		put(staging('OTHER', 'fresh.mkv'), 'x', 0);
		makeDisc({ status: 'ripping', stagedPath: staging('RIP') });
		expect((await move('RIP/a.mkv', 'movies/X')).status).toBe(409);
		expect((await move('RIP', 'movies')).status).toBe(409);
		expect((await remove('staging', 'OTHER/fresh.mkv')).status).toBe(409);
		expect((await move('tv', 'movies', 'tv', 'jellyfin')).status).toBe(409);
		expect((await remove('jellyfin', 'movies')).status).toBe(409);
	});

	it("won't put a folder inside itself", async () => {
		put(library('movies/X/a.mkv'));
		expect((await move('movies/X', 'movies/X/deeper', 'X', 'jellyfin')).status).toBe(409);
	});
});

describe('deleting', () => {
	it('deletes a staging file and its emptied folder', async () => {
		put(staging('RIP', 'a.mkv'));
		expect((await remove('staging', 'RIP/a.mkv')).status).toBe(200);
		expect(existsSync(staging('RIP'))).toBe(false);
		expect(existsSync(staging())).toBe(true);
	});

	it('refuses library files and any folder with something in it', async () => {
		put(library('movies/X/a.mkv'));
		put(staging('RIP', 'a.mkv'));
		mkdirSync(library('movies/Empty'));
		expect((await remove('jellyfin', 'movies/X/a.mkv')).status).toBe(409);
		expect((await remove('jellyfin', 'movies/X')).status).toBe(409);
		expect((await remove('staging', 'RIP')).status).toBe(409);
		expect((await remove('jellyfin', 'movies/Empty')).status).toBe(200);
		expect(existsSync(library('movies/X/a.mkv'))).toBe(true);
	});
});

describe('suggestions', () => {
	it('offers the season the rip was filed under, with free names', async () => {
		const season = 'tv/Criminal Minds/Season 9';
		put(staging('RIP', 'G1.mkv'));
		put(library(season, 'Criminal Minds - S09E16.mkv'));
		put(library(season, 'behind the scenes/Criminal Minds - Season 9 - Behind the Scenes.mkv'));
		makeDisc({ status: 'complete', stagedPath: staging('RIP'), completePath: library(season) });

		expect(await suggestionsFor('staging', 'RIP/G1.mkv')).toMatchObject({
			bonus: {
				folder: `${season}/behind the scenes`,
				name: 'Criminal Minds - Season 9 - Behind the Scenes 2.mkv'
			},
			episode: { folder: season, name: 'Criminal Minds - S09E17.mkv' }
		});
	});

	it('offers nothing when no finished disc used that folder', async () => {
		put(staging('RIP', 'G1.mkv'));
		expect(await suggestionsFor('staging', 'RIP/G1.mkv')).toBeNull();
	});
});
