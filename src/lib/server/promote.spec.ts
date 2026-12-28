import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { createDb } from './db/client';
import { discs, pipelineEvents, unmatchedFiles } from './db/schema';

const testDb = createDb(':memory:');
migrate(testDb, { migrationsFolder: 'drizzle' });
vi.mock('./db', () => ({ db: testDb }));

const mockEnv: Record<string, string | undefined> = {};
vi.mock('$env/dynamic/private', () => ({ env: mockEnv }));

const { promoteToJellyfin } = await import('./promote');

let stagingFolder: string;
let jellyfinRoot: string;

function seedDisc(overrides: Partial<typeof discs.$inferInsert> = {}) {
	const [disc] = testDb
		.insert(discs)
		.values({
			title: 'Inception',
			mediaType: 'movie',
			watchmodeId: Math.floor(Math.random() * 1_000_000),
			status: 'ripping',
			...overrides
		})
		.returning()
		.all();
	return disc;
}

beforeEach(() => {
	const root = mkdtempSync(join(tmpdir(), 'mls-promote-'));
	stagingFolder = join(root, 'staging-rip');
	jellyfinRoot = join(root, 'jellyfin');
	mkdirSync(stagingFolder, { recursive: true });
	mkdirSync(jellyfinRoot, { recursive: true });
	mockEnv.JELLYFIN_PATH = jellyfinRoot;
});

afterEach(() => {
	rmSync(join(stagingFolder, '..'), { recursive: true, force: true });
	testDb.delete(discs).run();
	testDb.delete(unmatchedFiles).run();
	testDb.delete(pipelineEvents).run();
});

describe('promoteToJellyfin - movies', () => {
	it('moves the single ripped file to movies/<Title>/<Title>.mkv and marks the disc complete', () => {
		writeFileSync(join(stagingFolder, 'title_t00.mkv'), 'x');
		const disc = seedDisc({ title: 'Inception', mediaType: 'movie' });

		const result = promoteToJellyfin(disc, stagingFolder);

		expect(result).toBe('promoted');
		const dest = join(jellyfinRoot, 'movies', 'Inception', 'Inception.mkv');
		expect(readdirSync(join(jellyfinRoot, 'movies', 'Inception'))).toEqual(['Inception.mkv']);

		const updated = testDb.select().from(discs).all()[0];
		expect(updated.status).toBe('complete');
		expect(updated.completePath).toBe(dest);
	});

	it('moves the largest file as the main feature, the rest into "behind the scenes", and removes the now-empty staging folder', () => {
		writeFileSync(join(stagingFolder, 'main.mkv'), 'x'.repeat(100));
		writeFileSync(join(stagingFolder, 'extra.mkv'), 'x');
		const disc = seedDisc({ title: 'Inception', mediaType: 'movie' });

		const result = promoteToJellyfin(disc, stagingFolder);

		expect(result).toBe('promoted');
		expect(readdirSync(join(jellyfinRoot, 'movies', 'Inception')).sort()).toEqual([
			'Inception.mkv',
			'behind the scenes'
		]);
		expect(readdirSync(join(jellyfinRoot, 'movies', 'Inception', 'behind the scenes'))).toEqual([
			'Inception - Behind the Scenes.mkv'
		]);
		expect(existsSync(stagingFolder)).toBe(false);
	});

	it('numbers multiple extras when there is more than one', () => {
		writeFileSync(join(stagingFolder, 'main.mkv'), 'x'.repeat(100));
		writeFileSync(join(stagingFolder, 'extra1.mkv'), 'x'.repeat(50));
		writeFileSync(join(stagingFolder, 'extra2.mkv'), 'x'.repeat(20));
		const disc = seedDisc({ title: 'Inception', mediaType: 'movie' });

		promoteToJellyfin(disc, stagingFolder);

		expect(
			readdirSync(join(jellyfinRoot, 'movies', 'Inception', 'behind the scenes')).sort()
		).toEqual(['Inception - Behind the Scenes 1.mkv', 'Inception - Behind the Scenes 2.mkv']);
	});

	it('sanitizes filesystem-unsafe characters out of the title', () => {
		writeFileSync(join(stagingFolder, 'title_t00.mkv'), 'x');
		const disc = seedDisc({ title: 'Ocean: The Sequel', mediaType: 'movie' });

		promoteToJellyfin(disc, stagingFolder);

		expect(readdirSync(join(jellyfinRoot, 'movies'))).toEqual(['Ocean The Sequel']);
	});

	it('includes the release year in the folder and file name when the disc has one', () => {
		writeFileSync(join(stagingFolder, 'title_t00.mkv'), 'x');
		const disc = seedDisc({ title: 'Inception', mediaType: 'movie', year: 2010 });

		const result = promoteToJellyfin(disc, stagingFolder);

		expect(result).toBe('promoted');
		const dest = join(jellyfinRoot, 'movies', 'Inception (2010)', 'Inception (2010).mkv');
		expect(readdirSync(join(jellyfinRoot, 'movies', 'Inception (2010)'))).toEqual([
			'Inception (2010).mkv'
		]);
		expect(testDb.select().from(discs).all()[0].completePath).toBe(dest);
	});

	it('uses Jellyfin multi-part naming (bare title, no year) when the disc has a discNumber', () => {
		writeFileSync(join(stagingFolder, 'title_t00.mkv'), 'x');
		const disc = seedDisc({ title: 'Inception', mediaType: 'movie', year: 2010, discNumber: 2 });

		const result = promoteToJellyfin(disc, stagingFolder);

		expect(result).toBe('promoted');
		const dest = join(jellyfinRoot, 'movies', 'Inception (2010)', 'Inception-cd2.mkv');
		expect(readdirSync(join(jellyfinRoot, 'movies', 'Inception (2010)'))).toEqual([
			'Inception-cd2.mkv'
		]);
		expect(testDb.select().from(discs).all()[0].completePath).toBe(dest);
	});

	it('does not let a second disc of the same movie overwrite the first', () => {
		writeFileSync(join(stagingFolder, 'title_t00.mkv'), 'part one');
		const disc1 = seedDisc({ title: 'Inception', mediaType: 'movie', discNumber: 1 });
		promoteToJellyfin(disc1, stagingFolder);

		mkdirSync(stagingFolder, { recursive: true });
		writeFileSync(join(stagingFolder, 'title_t00.mkv'), 'part two');
		const disc2 = seedDisc({ title: 'Inception', mediaType: 'movie', discNumber: 2 });
		promoteToJellyfin(disc2, stagingFolder);

		expect(readdirSync(join(jellyfinRoot, 'movies', 'Inception')).sort()).toEqual([
			'Inception-cd1.mkv',
			'Inception-cd2.mkv'
		]);
	});

	it("tags extras with the disc number so a later disc does not overwrite an earlier disc's extras", () => {
		writeFileSync(join(stagingFolder, 'main.mkv'), 'x'.repeat(100));
		writeFileSync(join(stagingFolder, 'extra.mkv'), 'x');
		const disc1 = seedDisc({ title: 'Inception', mediaType: 'movie', discNumber: 1 });
		promoteToJellyfin(disc1, stagingFolder);

		mkdirSync(stagingFolder, { recursive: true });
		writeFileSync(join(stagingFolder, 'main.mkv'), 'x'.repeat(100));
		writeFileSync(join(stagingFolder, 'extra.mkv'), 'x');
		const disc2 = seedDisc({ title: 'Inception', mediaType: 'movie', discNumber: 2 });
		promoteToJellyfin(disc2, stagingFolder);

		expect(
			readdirSync(join(jellyfinRoot, 'movies', 'Inception', 'behind the scenes')).sort()
		).toEqual([
			'Inception - Behind the Scenes (Disc 1).mkv',
			'Inception - Behind the Scenes (Disc 2).mkv'
		]);
	});
});

describe('promoteToJellyfin - tv', () => {
	it('numbers multiple ripped titles sequentially from E01 in disc/track order', () => {
		writeFileSync(join(stagingFolder, 'title_t00.mkv'), 'x');
		writeFileSync(join(stagingFolder, 'title_t01.mkv'), 'x');
		const disc = seedDisc({ title: 'Breaking Bad', mediaType: 'tv', season: 1 });

		const result = promoteToJellyfin(disc, stagingFolder);

		expect(result).toBe('promoted');
		const seasonDir = join(jellyfinRoot, 'tv', 'Breaking Bad', 'Season 1');
		expect(readdirSync(seasonDir).sort()).toEqual([
			'Breaking Bad - S01E01.mkv',
			'Breaking Bad - S01E02.mkv'
		]);

		const updated = testDb.select().from(discs).all()[0];
		expect(updated.status).toBe('complete');
		expect(updated.completePath).toBe(seasonDir);
	});

	it('continues episode numbering from what is already filed instead of restarting at E01', () => {
		writeFileSync(join(stagingFolder, 'title_t00.mkv'), 'x');
		writeFileSync(join(stagingFolder, 'title_t01.mkv'), 'x');
		const disc1 = seedDisc({ title: 'Breaking Bad', mediaType: 'tv', season: 1, discNumber: 1 });
		promoteToJellyfin(disc1, stagingFolder);

		mkdirSync(stagingFolder, { recursive: true });
		writeFileSync(join(stagingFolder, 'title_t00.mkv'), 'x');
		const disc2 = seedDisc({ title: 'Breaking Bad', mediaType: 'tv', season: 1, discNumber: 2 });
		const result = promoteToJellyfin(disc2, stagingFolder);

		expect(result).toBe('promoted');
		const seasonDir = join(jellyfinRoot, 'tv', 'Breaking Bad', 'Season 1');
		expect(readdirSync(seasonDir).sort()).toEqual([
			'Breaking Bad - S01E01.mkv',
			'Breaking Bad - S01E02.mkv',
			'Breaking Bad - S01E03.mkv'
		]);
	});

	it('excludes a dramatically-smaller title from episode numbering and leaves it for manual review', () => {
		// e.g. Criminal Minds S3D3: 4 real ~40min episodes plus a ~12min "next
		// time on" reel that cleared auto-rip.sh's own length filter.
		writeFileSync(join(stagingFolder, 'title_t00.mkv'), 'x'.repeat(1000));
		writeFileSync(join(stagingFolder, 'title_t01.mkv'), 'x'.repeat(1000));
		writeFileSync(join(stagingFolder, 'title_t02.mkv'), 'x'.repeat(1000));
		writeFileSync(join(stagingFolder, 'title_t03.mkv'), 'x'.repeat(300)); // the outlier
		const disc = seedDisc({ title: 'Criminal Minds', mediaType: 'tv', season: 3 });

		const result = promoteToJellyfin(disc, stagingFolder);

		expect(result).toBe('promoted');
		const seasonDir = join(jellyfinRoot, 'tv', 'Criminal Minds', 'Season 3');
		expect(readdirSync(seasonDir).sort()).toEqual([
			'Criminal Minds - S03E01.mkv',
			'Criminal Minds - S03E02.mkv',
			'Criminal Minds - S03E03.mkv'
		]);
		expect(readdirSync(stagingFolder)).toEqual(['title_t03.mkv']);

		const unmatched = testDb.select().from(unmatchedFiles).all();
		expect(unmatched).toHaveLength(1);
		expect(unmatched[0].path).toBe(join(stagingFolder, 'title_t03.mkv'));

		const events = testDb.select().from(pipelineEvents).all();
		expect(events).toHaveLength(1);
		expect(events[0].kind).toBe('tv_bonus_content_excluded');
	});

	it('still finishes when an earlier rip in a same-named folder left a notice at that path', () => {
		// Two discs can share a volume label, so the held-back file's path can
		// already have a (say, ignored) notice from an older rip.
		const outlier = join(stagingFolder, 'title_t03.mkv');
		testDb
			.insert(unmatchedFiles)
			.values({ path: outlier, tree: 'staging', resolution: 'ignored' })
			.run();
		writeFileSync(join(stagingFolder, 'title_t00.mkv'), 'x'.repeat(1000));
		writeFileSync(join(stagingFolder, 'title_t01.mkv'), 'x'.repeat(1000));
		writeFileSync(join(stagingFolder, 'title_t02.mkv'), 'x'.repeat(1000));
		writeFileSync(outlier, 'x'.repeat(300));
		const disc = seedDisc({ title: 'Criminal Minds', mediaType: 'tv', season: 3 });

		expect(promoteToJellyfin(disc, stagingFolder)).toBe('promoted');
		expect(testDb.select().from(discs).get()?.status).toBe('complete');
		const notices = testDb.select().from(unmatchedFiles).all();
		expect(notices).toHaveLength(1);
		expect(notices[0].resolution).toBe('unresolved');
	});

	it('does not flag anything when there are fewer than 3 titles, even if sizes differ a lot', () => {
		writeFileSync(join(stagingFolder, 'title_t00.mkv'), 'x'.repeat(1000));
		writeFileSync(join(stagingFolder, 'title_t01.mkv'), 'x'.repeat(50));
		const disc = seedDisc({ title: 'Breaking Bad', mediaType: 'tv', season: 1 });

		const result = promoteToJellyfin(disc, stagingFolder);

		expect(result).toBe('promoted');
		const seasonDir = join(jellyfinRoot, 'tv', 'Breaking Bad', 'Season 1');
		expect(readdirSync(seasonDir).sort()).toEqual([
			'Breaking Bad - S01E01.mkv',
			'Breaking Bad - S01E02.mkv'
		]);
		expect(testDb.select().from(unmatchedFiles).all()).toHaveLength(0);
	});

	it('does not flag anything when title sizes are all reasonably close', () => {
		writeFileSync(join(stagingFolder, 'title_t00.mkv'), 'x'.repeat(1000));
		writeFileSync(join(stagingFolder, 'title_t01.mkv'), 'x'.repeat(950));
		writeFileSync(join(stagingFolder, 'title_t02.mkv'), 'x'.repeat(1050));
		const disc = seedDisc({ title: 'Breaking Bad', mediaType: 'tv', season: 1 });

		const result = promoteToJellyfin(disc, stagingFolder);

		expect(result).toBe('promoted');
		expect(readdirSync(join(jellyfinRoot, 'tv', 'Breaking Bad', 'Season 1'))).toHaveLength(3);
		expect(testDb.select().from(unmatchedFiles).all()).toHaveLength(0);
	});

	it('flags for manual review (status -> staged) when the disc has no season', () => {
		writeFileSync(join(stagingFolder, 'title_t00.mkv'), 'x');
		const disc = seedDisc({ title: 'Breaking Bad', mediaType: 'tv', season: null });

		const result = promoteToJellyfin(disc, stagingFolder);

		expect(result).toBe('needs_attention');
		expect(readdirSync(stagingFolder)).toEqual(['title_t00.mkv']);
		expect(testDb.select().from(discs).all()[0].status).toBe('staged');
	});
});

describe('promoteToJellyfin - no rippable files', () => {
	it('flags for manual review (status -> staged) when the staging folder has no .mkv files', () => {
		writeFileSync(join(stagingFolder, 'readme.txt'), 'x');
		const disc = seedDisc({ title: 'Inception', mediaType: 'movie' });

		const result = promoteToJellyfin(disc, stagingFolder);

		expect(result).toBe('needs_attention');
		expect(readdirSync(stagingFolder)).toEqual(['readme.txt']);
		expect(testDb.select().from(discs).all()[0].status).toBe('staged');
	});
});

describe('promoteToJellyfin - filesystem error', () => {
	it('flags for manual review (status -> staged) instead of throwing when the staging folder is unreadable', () => {
		const disc = seedDisc({ title: 'Inception', mediaType: 'movie' });

		const result = promoteToJellyfin(disc, join(stagingFolder, 'does-not-exist'));

		expect(result).toBe('needs_attention');
		expect(testDb.select().from(discs).all()[0].status).toBe('staged');
	});
});
