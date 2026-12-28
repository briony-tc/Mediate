import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { createDb } from '../db/client';
import { discs, unmatchedFiles } from '../db/schema';

const testDb = createDb(':memory:');
migrate(testDb, { migrationsFolder: 'drizzle' });

vi.mock('../db', () => ({ db: testDb }));

const mockEnv: Record<string, string | undefined> = { STAGING_PATH: '/staging' };
vi.mock('$env/dynamic/private', () => ({ env: mockEnv }));

const {
	ARMED_STALE_FOLDER_MS,
	onFileSeen,
	parseJellyfinPath,
	parseStagingPath,
	recheckUnresolvedStaging
} = await import('./reconcile');

function seedDisc(overrides: Partial<typeof discs.$inferInsert> = {}) {
	const [disc] = testDb
		.insert(discs)
		.values({
			title: 'Inception',
			mediaType: 'movie',
			watchmodeId: Math.floor(Math.random() * 1_000_000),
			...overrides
		})
		.returning()
		.all();
	return disc;
}

afterEach(() => {
	testDb.delete(unmatchedFiles).run();
	testDb.delete(discs).run();
});

describe('parseJellyfinPath', () => {
	it.each([
		'tv/Lost/Season 3/behind the scenes',
		'tv/Lost/Extras',
		'tv/Lost/Season 3/Featurettes/a.mkv'
	])('ignores TV extras: %s', (path) => {
		expect(parseJellyfinPath(path.split('/').join(sep))).toBeNull();
	});

	it('parses a movie path', () => {
		expect(parseJellyfinPath(['movies', 'Inception (2010)', 'Inception.mkv'].join(sep))).toEqual({
			mediaType: 'movie',
			title: 'Inception (2010)',
			season: null,
			year: 2010
		});
	});

	it('returns a null year for a bare movie folder with no "(Year)" suffix', () => {
		expect(parseJellyfinPath(['movies', 'Inception', 'Inception.mkv'].join(sep))).toEqual({
			mediaType: 'movie',
			title: 'Inception',
			season: null,
			year: null
		});
	});

	it('parses a tv path, extracting the season number', () => {
		expect(parseJellyfinPath(['tv', 'Breaking Bad', 'Season 1', 'S01E01.mkv'].join(sep))).toEqual({
			mediaType: 'tv',
			title: 'Breaking Bad',
			season: 1
		});
	});

	it('recognizes "Series N" and bare "SN" season folder names', () => {
		expect(parseJellyfinPath(['tv', 'Doctor Who', 'Series 2', 'x.mkv'].join(sep))?.season).toBe(2);
		expect(parseJellyfinPath(['tv', 'Breaking Bad', 'S03', 'x.mkv'].join(sep))?.season).toBe(3);
	});

	it('returns a null season when the season folder name is unrecognized', () => {
		expect(parseJellyfinPath(['tv', 'Breaking Bad', 'Disc 1', 'x.mkv'].join(sep))).toEqual({
			mediaType: 'tv',
			title: 'Breaking Bad',
			season: null
		});
	});

	it('returns null for a bare tv show folder with no season segment yet', () => {
		expect(parseJellyfinPath(['tv', 'Breaking Bad'].join(sep))).toBeNull();
	});

	it('returns null for paths outside the movies/tv convention', () => {
		expect(parseJellyfinPath('.DS_Store')).toBeNull();
		expect(parseJellyfinPath('random-file.txt')).toBeNull();
	});

	it("ignores files nested under a Jellyfin extras subfolder (not the movie's own file)", () => {
		expect(
			parseJellyfinPath(
				['movies', 'Inception (2010)', 'behind the scenes', 'making-of.mkv'].join(sep)
			)
		).toBeNull();
		expect(
			parseJellyfinPath(['movies', 'Inception (2010)', 'deleted scenes', 'cut.mkv'].join(sep))
		).toBeNull();
		expect(
			parseJellyfinPath(['movies', 'Inception (2010)', 'Behind The Scenes', 'x.mkv'].join(sep))
		).toBeNull();
	});
});

describe('parseStagingPath', () => {
	it('treats the top-level folder name as the title, verbatim', () => {
		expect(parseStagingPath('THE_VICAR_OF_DIBLEY_XMAS_SPECIAL')).toEqual({
			title: 'THE_VICAR_OF_DIBLEY_XMAS_SPECIAL'
		});
	});

	it('returns null for anything nested deeper than the top-level rip folder', () => {
		expect(parseStagingPath(['Inception', 'Inception.mkv'].join(sep))).toBeNull();
	});

	it('returns null for the root itself', () => {
		expect(parseStagingPath('')).toBeNull();
	});
});

describe('onFileSeen - staging tree (flat MakeMKV output)', () => {
	it('auto-links an unambiguous clean match and promotes not_started -> ripping', () => {
		const disc = seedDisc({ title: 'Inception', status: 'not_started' });
		const absolute = '/staging/Inception';

		onFileSeen(absolute, 'Inception', 'staging');

		const updated = testDb
			.select()
			.from(discs)
			.all()
			.find((d) => d.id === disc.id);
		expect(updated?.status).toBe('ripping');
		expect(updated?.stagedPath).toBe(absolute);
		expect(testDb.select().from(unmatchedFiles).all()).toHaveLength(0);
	});

	it("flips a 'wanted' wishlist disc to 'owned' the moment it actually starts ripping", () => {
		const disc = seedDisc({ title: 'Inception', status: 'not_started', ownership: 'wanted' });

		onFileSeen('/staging/Inception', 'Inception', 'staging');

		const updated = testDb
			.select()
			.from(discs)
			.all()
			.find((d) => d.id === disc.id);
		expect(updated?.ownership).toBe('owned');
	});

	it('resets leftover title-progress counts from a previous attempt when a disc starts ripping again', () => {
		const disc = seedDisc({
			title: 'Inception',
			status: 'not_started',
			ripTitlesCompleted: 2,
			ripTitlesTotal: 3
		});

		onFileSeen('/staging/Inception', 'Inception', 'staging');

		const updated = testDb
			.select()
			.from(discs)
			.all()
			.find((d) => d.id === disc.id);
		expect(updated?.status).toBe('ripping');
		expect(updated?.ripTitlesCompleted).toBeNull();
		expect(updated?.ripTitlesTotal).toBeNull();
	});

	it('matches a messy real-world MakeMKV disc-label folder name', () => {
		const disc = seedDisc({ title: 'FernGully: The Last Rainforest', status: 'not_started' });
		const absolute = '/staging/FERNGULLY_THE_LAST_RAINFOREST';

		onFileSeen(absolute, 'FERNGULLY_THE_LAST_RAINFOREST', 'staging');

		expect(testDb.select().from(discs).all()[0].status).toBe('ripping');
	});

	it('does not auto-link when multiple not_started discs share the same title (ambiguous season)', () => {
		const season1 = seedDisc({ title: 'The Vicar of Dibley', mediaType: 'tv', season: 1 });
		const season2 = seedDisc({ title: 'The Vicar of Dibley', mediaType: 'tv', season: 2 });
		const absolute = '/staging/THE_VICAR_OF_DIBLEY_XMAS_SPECIAL';

		onFileSeen(absolute, 'THE_VICAR_OF_DIBLEY_XMAS_SPECIAL', 'staging');

		const rows = testDb.select().from(discs).all();
		expect(rows.find((d) => d.id === season1.id)?.status).toBe('not_started');
		expect(rows.find((d) => d.id === season2.id)?.status).toBe('not_started');

		const unmatched = testDb.select().from(unmatchedFiles).all();
		expect(unmatched).toHaveLength(1);
		expect(unmatched[0].resolution).toBe('unresolved');
		expect(unmatched[0].bestGuessDiscId).not.toBeNull();
	});

	it('records an unmatched file with a suggestion for a near-miss score', () => {
		seedDisc({ title: 'Inception', status: 'not_started' });

		onFileSeen('/staging/Inception Trailer', 'Inception Trailer', 'staging');

		const rows = testDb.select().from(unmatchedFiles).all();
		expect(rows).toHaveLength(1);
		expect(rows[0].resolution).toBe('unresolved');
		expect(rows[0].bestGuessDiscId).not.toBeNull();
	});

	it('records an unmatched file with no guess when nothing scores above the suggest threshold', () => {
		seedDisc({ title: 'Inception', status: 'not_started' });

		onFileSeen('/staging/Completely Different Movie', 'Completely Different Movie', 'staging');

		const rows = testDb.select().from(unmatchedFiles).all();
		expect(rows).toHaveLength(1);
		expect(rows[0].bestGuessDiscId).toBeNull();
	});

	it('ignores anything nested deeper than the top-level rip folder', () => {
		onFileSeen('/staging/Inception/extras', ['Inception', 'extras'].join(sep), 'staging');
		expect(testDb.select().from(unmatchedFiles).all()).toHaveLength(0);
	});

	describe('armed disc fast path', () => {
		it('links an armed disc unconditionally, even when the folder name does not fuzzy-match its title at all', () => {
			const armed = seedDisc({
				title: 'The Vicar of Dibley',
				status: 'not_started',
				armedAt: Date.now()
			});
			// A completely unrelated-looking MakeMKV volume label - would never
			// fuzzy-match "The Vicar of Dibley" on its own.
			const absolute = '/staging/DISC_4_SIDE_B';

			onFileSeen(absolute, 'DISC_4_SIDE_B', 'staging');

			const updated = testDb
				.select()
				.from(discs)
				.all()
				.find((d) => d.id === armed.id);
			expect(updated?.status).toBe('ripping');
			expect(updated?.stagedPath).toBe(absolute);
			expect(testDb.select().from(unmatchedFiles).all()).toHaveLength(0);
		});

		it('clears armedAt once the armed disc is linked', () => {
			const armed = seedDisc({ status: 'not_started', armedAt: Date.now() });

			onFileSeen('/staging/Anything', 'Anything', 'staging');

			const updated = testDb
				.select()
				.from(discs)
				.all()
				.find((d) => d.id === armed.id);
			expect(updated?.armedAt).toBeNull();
		});

		it('ignores an armed disc that is no longer not_started, falling back to fuzzy matching', () => {
			// Defensive: arming is only ever allowed on a not_started disc via
			// /api/arm, but the fast path should not trust a stale armedAt on a
			// disc that has since moved on.
			seedDisc({ title: 'Completely Different Show', status: 'ripping', armedAt: Date.now() });
			const match = seedDisc({ title: 'Inception', status: 'not_started' });

			onFileSeen('/staging/Inception', 'Inception', 'staging');

			const updated = testDb
				.select()
				.from(discs)
				.all()
				.find((d) => d.id === match.id);
			expect(updated?.status).toBe('ripping');
		});

		it("falls back to today's fuzzy matching when nothing is armed", () => {
			const disc = seedDisc({ title: 'Inception', status: 'not_started' });

			onFileSeen('/staging/Inception', 'Inception', 'staging');

			const updated = testDb
				.select()
				.from(discs)
				.all()
				.find((d) => d.id === disc.id);
			expect(updated?.status).toBe('ripping');
		});

		it('links an armed disc even when an old, already-complete disc has the exact same stagedPath (reused MakeMKV volume label)', () => {
			// e.g. two different physical Blu-rays both burned as "CAPTAIN_AMERICA" -
			// MakeMKV names the staging folder after the disc's own volume label, so
			// a brand new rip can land in a path string a previous, unrelated disc
			// already finished at. The old disc's stagedPath is never cleared after
			// promotion, so it must not be mistaken for "this path is already
			// spoken for" when a new disc claims it.
			const oldDisc = seedDisc({
				title: 'Captain America: The Winter Soldier',
				status: 'complete',
				stagedPath: '/staging/CAPTAIN_AMERICA'
			});
			const armed = seedDisc({
				title: 'Captain America: The First Avenger',
				status: 'not_started',
				armedAt: Date.now()
			});

			onFileSeen('/staging/CAPTAIN_AMERICA', 'CAPTAIN_AMERICA', 'staging');

			const rows = testDb.select().from(discs).all();
			expect(rows.find((d) => d.id === armed.id)?.status).toBe('ripping');
			expect(rows.find((d) => d.id === armed.id)?.stagedPath).toBe('/staging/CAPTAIN_AMERICA');
			expect(rows.find((d) => d.id === armed.id)?.armedAt).toBeNull();
			expect(rows.find((d) => d.id === oldDisc.id)?.status).toBe('complete');
		});
	});
});

describe('onFileSeen - jellyfin tree (movies/tv/season convention)', () => {
	it('promotes staged -> complete when seen in the jellyfin tree', () => {
		const disc = seedDisc({
			status: 'staged',
			stagedPath: '/staging/Inception'
		});
		const absolute = '/jellyfin/movies/Inception/Inception.mkv';

		onFileSeen(absolute, ['movies', 'Inception', 'Inception.mkv'].join(sep), 'jellyfin');

		const updated = testDb
			.select()
			.from(discs)
			.all()
			.find((d) => d.id === disc.id);
		expect(updated?.status).toBe('complete');
		expect(updated?.completePath).toBe(absolute);
	});

	it('leaves a filed film alone when the watcher sees its folder, even with a second copy listed', () => {
		const folder = join('/jellyfin/movies', 'Inception (2010)');
		const filed = seedDisc({
			year: 2010,
			discNumber: 1,
			status: 'complete',
			completePath: join(folder, 'Inception-cd1.mkv')
		});
		seedDisc({ year: 2010, discNumber: 2 });
		// Left over from before this was fixed: goes away by itself.
		testDb.insert(unmatchedFiles).values({ path: folder, tree: 'jellyfin' }).run();

		onFileSeen(folder, join('movies', 'Inception (2010)'), 'jellyfin');

		expect(testDb.select().from(unmatchedFiles).all()).toHaveLength(0);
		const rows = testDb.select().from(discs).all();
		expect(rows.find((d) => d.id === filed.id)?.completePath).toBe(filed.completePath);
		expect(rows.find((d) => d.id !== filed.id)?.status).toBe('not_started');
	});

	it('re-matches a renamed folder for an already-complete disc instead of flagging it unmatched', () => {
		const disc = seedDisc({
			title: 'Inception',
			status: 'complete',
			completePath: '/jellyfin/movies/Inception/Inception.mkv'
		});
		// e.g. manually renamed on disk to match Jellyfin's "Title (Year)" convention.
		const renamed = '/jellyfin/movies/Inception (2010)/Inception.mkv';

		onFileSeen(renamed, ['movies', 'Inception (2010)', 'Inception.mkv'].join(sep), 'jellyfin');

		const updated = testDb
			.select()
			.from(discs)
			.all()
			.find((d) => d.id === disc.id);
		expect(updated?.status).toBe('complete');
		expect(updated?.completePath).toBe(renamed);
		expect(testDb.select().from(unmatchedFiles).all()).toHaveLength(0);
	});

	it('does not overwrite an already-complete disc\'s completePath when seeing a file in its "behind the scenes" extras folder', () => {
		const originalPath = '/jellyfin/movies/Inception (2010)/Inception (2010).mkv';
		const disc = seedDisc({
			title: 'Inception',
			year: 2010,
			status: 'complete',
			completePath: originalPath
		});
		const extrasPath = '/jellyfin/movies/Inception (2010)/behind the scenes/making-of.mkv';

		onFileSeen(
			extrasPath,
			['movies', 'Inception (2010)', 'behind the scenes', 'making-of.mkv'].join(sep),
			'jellyfin'
		);

		const updated = testDb
			.select()
			.from(discs)
			.all()
			.find((d) => d.id === disc.id);
		expect(updated?.completePath).toBe(originalPath);
		expect(testDb.select().from(unmatchedFiles).all()).toHaveLength(0);
	});

	it('promotes ripping -> complete when seen in the jellyfin tree', () => {
		// e.g. the automated rip-complete webhook's promoteToJellyfin() failed
		// to run (or hasn't yet) but the file made it into Jellyfin some other way.
		const disc = seedDisc({
			status: 'ripping',
			stagedPath: '/staging/Inception'
		});
		const absolute = '/jellyfin/movies/Inception/Inception.mkv';

		onFileSeen(absolute, ['movies', 'Inception', 'Inception.mkv'].join(sep), 'jellyfin');

		const updated = testDb
			.select()
			.from(discs)
			.all()
			.find((d) => d.id === disc.id);
		expect(updated?.status).toBe('complete');
	});

	it('promotes not_started -> complete directly when content is found in jellyfin without ever being staged', () => {
		// e.g. content ripped/placed before this app existed, scanned in afterward
		const disc = seedDisc({ status: 'not_started' });
		const absolute = '/jellyfin/movies/Inception/Inception.mkv';

		onFileSeen(absolute, ['movies', 'Inception', 'Inception.mkv'].join(sep), 'jellyfin');

		const updated = testDb
			.select()
			.from(discs)
			.all()
			.find((d) => d.id === disc.id);
		expect(updated?.status).toBe('complete');
		expect(updated?.completePath).toBe(absolute);
	});

	it('links a season folder to the matching season row, not other seasons of the same show', () => {
		const season1 = seedDisc({ title: 'Breaking Bad', mediaType: 'tv', season: 1 });
		const season2 = seedDisc({ title: 'Breaking Bad', mediaType: 'tv', season: 2 });
		const absolute = '/jellyfin/tv/Breaking Bad/Season 2';

		onFileSeen(absolute, ['tv', 'Breaking Bad', 'Season 2'].join(sep), 'jellyfin');

		const rows = testDb.select().from(discs).all();
		expect(rows.find((d) => d.id === season2.id)?.status).toBe('complete');
		expect(rows.find((d) => d.id === season1.id)?.status).toBe('not_started');
	});

	it('does not auto-link a season folder when two discs of the same title/season differ only by discNumber', () => {
		const disc1 = seedDisc({
			title: 'The Vicar of Dibley',
			mediaType: 'tv',
			season: 2,
			discNumber: 1
		});
		const disc2 = seedDisc({
			title: 'The Vicar of Dibley',
			mediaType: 'tv',
			season: 2,
			discNumber: 2
		});
		const absolute = '/jellyfin/tv/The Vicar of Dibley/Season 2';

		onFileSeen(absolute, ['tv', 'The Vicar of Dibley', 'Season 2'].join(sep), 'jellyfin');

		const rows = testDb.select().from(discs).all();
		expect(rows.find((d) => d.id === disc1.id)?.status).toBe('not_started');
		expect(rows.find((d) => d.id === disc2.id)?.status).toBe('not_started');
		expect(testDb.select().from(unmatchedFiles).all()).toHaveLength(1);
	});

	it('ignores a bare tv show folder with no season info', () => {
		seedDisc({ title: 'Breaking Bad', mediaType: 'tv', season: 1 });

		onFileSeen('/jellyfin/tv/Breaking Bad', ['tv', 'Breaking Bad'].join(sep), 'jellyfin');

		expect(testDb.select().from(unmatchedFiles).all()).toHaveLength(0);
		expect(testDb.select().from(discs).all()[0].status).toBe('not_started');
	});

	it('ignores paths that do not follow the movies/tv convention', () => {
		onFileSeen('/jellyfin/.DS_Store', '.DS_Store', 'jellyfin');
		expect(testDb.select().from(unmatchedFiles).all()).toHaveLength(0);
	});

	describe('movie year disambiguation', () => {
		it('links a year-suffixed folder to the matching-year disc, not other releases of the same title', () => {
			const version1954 = seedDisc({ title: 'A Star Is Born', mediaType: 'movie', year: 1954 });
			const version2018 = seedDisc({ title: 'A Star Is Born', mediaType: 'movie', year: 2018 });
			const absolute = '/jellyfin/movies/A Star Is Born (2018)/A Star Is Born (2018).mkv';

			onFileSeen(
				absolute,
				['movies', 'A Star Is Born (2018)', 'A Star Is Born (2018).mkv'].join(sep),
				'jellyfin'
			);

			const rows = testDb.select().from(discs).all();
			expect(rows.find((d) => d.id === version2018.id)?.status).toBe('complete');
			expect(rows.find((d) => d.id === version1954.id)?.status).toBe('not_started');
		});

		it('still matches a disc with no stored year when it is the only candidate (renamed-folder case)', () => {
			// e.g. a disc scanned before this convention existed, whose Jellyfin
			// folder later got manually renamed to "Title (Year)" - the disc's own
			// `year` column is still null, but it should still be treated as a
			// plausible candidate rather than excluded.
			const disc = seedDisc({ title: 'Inception', mediaType: 'movie', year: null });
			const absolute = '/jellyfin/movies/Inception (2010)/Inception.mkv';

			onFileSeen(absolute, ['movies', 'Inception (2010)', 'Inception.mkv'].join(sep), 'jellyfin');

			expect(
				testDb
					.select()
					.from(discs)
					.all()
					.find((d) => d.id === disc.id)?.status
			).toBe('complete');
		});
	});
});

describe('onFileSeen - idempotency (applies to both trees)', () => {
	it('is idempotent for a path already linked to a disc', () => {
		const absolute = '/staging/Inception';
		seedDisc({
			title: 'Inception',
			status: 'ripping',
			stagedPath: absolute,
			stagedAt: 123,
			updatedAt: 123
		});

		onFileSeen(absolute, 'Inception', 'staging');

		expect(testDb.select().from(unmatchedFiles).all()).toHaveLength(0);
		const disc = testDb.select().from(discs).all()[0];
		expect(disc.stagedAt).toBe(123);
	});

	it('does not reprocess a path already resolved (linked) in unmatchedFiles', () => {
		const absolute = '/staging/Unknown';
		testDb
			.insert(unmatchedFiles)
			.values({ path: absolute, tree: 'staging', resolution: 'linked' })
			.run();

		onFileSeen(absolute, 'Unknown', 'staging');

		expect(testDb.select().from(unmatchedFiles).all()).toHaveLength(1);
	});

	it('does not reprocess a path already resolved (ignored) in unmatchedFiles', () => {
		const absolute = '/staging/Unknown';
		testDb
			.insert(unmatchedFiles)
			.values({ path: absolute, tree: 'staging', resolution: 'ignored' })
			.run();

		onFileSeen(absolute, 'Unknown', 'staging');

		expect(testDb.select().from(unmatchedFiles).all()).toHaveLength(1);
	});

	it('retries a path still unresolved and auto-links it if it now matches (e.g. after a matching-logic fix)', () => {
		const disc = seedDisc({ title: 'Inception', status: 'not_started' });
		const absolute = '/staging/Inception';
		const [existing] = testDb
			.insert(unmatchedFiles)
			.values({ path: absolute, tree: 'staging', resolution: 'unresolved' })
			.returning()
			.all();

		onFileSeen(absolute, 'Inception', 'staging');

		const updated = testDb
			.select()
			.from(discs)
			.all()
			.find((d) => d.id === disc.id);
		expect(updated?.status).toBe('ripping');
		// the stale unmatched row is cleaned up once it resolves
		expect(
			testDb
				.select()
				.from(unmatchedFiles)
				.all()
				.find((u) => u.id === existing.id)
		).toBeUndefined();
	});

	it('retries a still-unresolved path and refreshes its best guess without duplicating the row', () => {
		const absolute = '/staging/Unknown';
		const [existing] = testDb
			.insert(unmatchedFiles)
			.values({ path: absolute, tree: 'staging', resolution: 'unresolved' })
			.returning()
			.all();

		onFileSeen(absolute, 'Unknown', 'staging');

		const rows = testDb.select().from(unmatchedFiles).all();
		expect(rows).toHaveLength(1);
		expect(rows[0].id).toBe(existing.id);
	});
});

describe('recheckUnresolvedStaging', () => {
	it('links an armed disc to a staging folder that was recorded unresolved before the disc existed', () => {
		// e.g. a first rip attempt for a disc nobody had added/armed yet - the
		// folder sat unresolved, and the passive watcher never fires 'addDir'
		// again for a path it's already seen once.
		const absolute = '/staging/CRIMINAL_MINDS_S3_D4';
		testDb
			.insert(unmatchedFiles)
			.values({ path: absolute, tree: 'staging', resolution: 'unresolved' })
			.run();
		const armed = seedDisc({
			title: 'Criminal Minds',
			mediaType: 'tv',
			season: 3,
			status: 'not_started',
			armedAt: Date.now()
		});

		recheckUnresolvedStaging();

		const updated = testDb
			.select()
			.from(discs)
			.all()
			.find((d) => d.id === armed.id);
		expect(updated?.status).toBe('ripping');
		expect(updated?.stagedPath).toBe(absolute);
		expect(testDb.select().from(unmatchedFiles).all()).toHaveLength(0);
	});

	describe('real folders on disk', () => {
		let root: string;
		// a staging folder holding one ripped file, both last written `ageMs` ago
		function folder(name: string, ageMs: number) {
			const dir = join(root, name);
			mkdirSync(dir);
			writeFileSync(join(dir, 't00.mkv'), '');
			const t = (Date.now() - ageMs) / 1000;
			utimesSync(join(dir, 't00.mkv'), t, t);
			utimesSync(dir, t, t);
			testDb
				.insert(unmatchedFiles)
				.values({ path: dir, tree: 'staging', resolution: 'unresolved' })
				.run();
			return dir;
		}
		afterEach(() => rmSync(root, { recursive: true, force: true }));

		it('does not hand an armed disc a leftover folder nobody has written to in months', () => {
			root = mkdtempSync(join(tmpdir(), 'mls-reconcile-'));
			mockEnv.STAGING_PATH = root;
			const leftover = folder('C5M-0E-UT6.1_DES', 70 * 24 * 3600 * 1000);
			const armed = seedDisc({
				title: 'Criminal Minds',
				mediaType: 'tv',
				season: 9,
				status: 'not_started',
				armedAt: Date.now()
			});

			recheckUnresolvedStaging();

			const disc = testDb
				.select()
				.from(discs)
				.all()
				.find((d) => d.id === armed.id);
			expect(disc?.status).toBe('not_started');
			expect(disc?.armedAt).not.toBeNull();
			expect(
				testDb
					.select()
					.from(unmatchedFiles)
					.all()
					.map((u) => u.path)
			).toEqual([leftover]);
			mockEnv.STAGING_PATH = '/staging';
		});

		it('still links an armed disc to a rip that was already running when it was armed', () => {
			root = mkdtempSync(join(tmpdir(), 'mls-reconcile-'));
			mockEnv.STAGING_PATH = root;
			folder('C5M-0E-UT6.1_DES', 70 * 24 * 3600 * 1000);
			const live = folder('CRIMINAL_MINDS_S9_D1', 60 * 1000);
			const armed = seedDisc({
				title: 'Criminal Minds',
				mediaType: 'tv',
				season: 9,
				status: 'not_started',
				armedAt: Date.now()
			});

			recheckUnresolvedStaging();

			const disc = testDb
				.select()
				.from(discs)
				.all()
				.find((d) => d.id === armed.id);
			expect(disc?.status).toBe('ripping');
			expect(disc?.stagedPath).toBe(live);
			mockEnv.STAGING_PATH = '/staging';
		});

		it('allows a folder written to a little before arming (rip started, then armed)', () => {
			root = mkdtempSync(join(tmpdir(), 'mls-reconcile-'));
			const live = folder('JUST_STARTED', ARMED_STALE_FOLDER_MS / 2);
			const armed = seedDisc({ status: 'not_started', armedAt: Date.now() });

			onFileSeen(live, 'JUST_STARTED', 'staging');

			expect(
				testDb
					.select()
					.from(discs)
					.all()
					.find((d) => d.id === armed.id)?.stagedPath
			).toBe(live);
		});
	});

	it('is a no-op when there are no unresolved staging entries', () => {
		expect(() => recheckUnresolvedStaging()).not.toThrow();
	});

	it('does not touch unresolved jellyfin-tree entries', () => {
		const absolute = '/jellyfin/movies/Something';
		testDb
			.insert(unmatchedFiles)
			.values({ path: absolute, tree: 'jellyfin', resolution: 'unresolved' })
			.run();

		recheckUnresolvedStaging();

		expect(testDb.select().from(unmatchedFiles).all()).toHaveLength(1);
	});

	it('leaves an already-resolved staging entry alone', () => {
		const absolute = '/staging/Already Linked';
		testDb
			.insert(unmatchedFiles)
			.values({ path: absolute, tree: 'staging', resolution: 'linked' })
			.run();
		seedDisc({ status: 'not_started', armedAt: Date.now() });

		recheckUnresolvedStaging();

		const rows = testDb.select().from(unmatchedFiles).all();
		expect(rows).toHaveLength(1);
		expect(rows[0].resolution).toBe('linked');
	});
});
