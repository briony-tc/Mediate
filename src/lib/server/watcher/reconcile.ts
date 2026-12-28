import { readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { and, eq, gte, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';
import { db } from '../db';
import { discs, pipelineEvents, unmatchedFiles } from '../db/schema';
import { AUTO_MATCH_THRESHOLD, SUGGEST_THRESHOLD, findBestDiscMatch } from '../matching/match';
import { emit } from '../events';
import { serverEnv } from '../env';

export type Tree = 'staging' | 'jellyfin';

type ParsedJellyfinPath =
	| { mediaType: 'movie'; title: string; season: null; year: number | null }
	| { mediaType: 'tv'; title: string; season: number | null };

type MatchCandidate = { id: number; title: string };
type MatchResult = { disc: MatchCandidate; score: number };

/** Matches "Season 1", "Season 01", "Series 1" (UK boxsets), and "S1"/"S01". */
function parseSeasonNumber(folderName: string): number | null {
	const match = folderName.match(/(?:season|series)\s*0*(\d+)/i) ?? folderName.match(/^s0*(\d+)$/i);
	return match ? Number(match[1]) : null;
}

/** Matches a trailing "(YYYY)" - the convention promoteToJellyfin now files movies under. */
function parseMovieYear(title: string): number | null {
	const match = title.match(/\((\d{4})\)\s*$/);
	return match ? Number(match[1]) : null;
}

/**
 * Jellyfin's recognized "extras" subfolder names (shown as Special Features
 * on a movie's page) - promoteToJellyfin now files bonus content into
 * "behind the scenes". A file nested under one of these must not be treated
 * as a match candidate for the movie itself, or the watcher could re-match
 * it and overwrite the disc's completePath with the extras file instead of
 * the real movie.
 */
const JELLYFIN_EXTRAS_FOLDERS = new Set([
	'behind the scenes',
	'deleted scenes',
	'interviews',
	'scenes',
	'shorts',
	'featurettes',
	'trailers',
	'other',
	'extras',
	'clips',
	'samples'
]);

/**
 * Jellyfin's library strictly follows movies/<title>/*.mkv and
 * tv/<title>/<season #>/*.mkv (confirmed against the real server layout).
 * TV is tracked per season, so a bare tv/<title>/ folder with no season
 * segment yet carries no actionable info and is ignored (returns null).
 */
export function parseJellyfinPath(relativePath: string): ParsedJellyfinPath | null {
	const segments = relativePath.split(sep).filter(Boolean);
	if (segments.length < 2) return null;

	const [category, title] = segments;

	if (category === 'movies') {
		if (segments.length > 2 && JELLYFIN_EXTRAS_FOLDERS.has(segments[2].toLowerCase())) {
			return null;
		}
		return { mediaType: 'movie', title, season: null, year: parseMovieYear(title) };
	}

	if (category === 'tv') {
		if (segments.length < 3) return null;
		// A show's or a season's extras: not a season to match, nor "unmatched".
		if (segments.slice(2, 4).some((name) => JELLYFIN_EXTRAS_FOLDERS.has(name.toLowerCase()))) {
			return null;
		}
		return { mediaType: 'tv', title, season: parseSeasonNumber(segments[2]) };
	}

	return null;
}

/**
 * Staging is MakeMKV's raw output: one flat folder per rip, named after the
 * disc's own volume label (e.g. "THE_VICAR_OF_DIBLEY_XMAS_SPECIAL") - no
 * movies/tv/season structure exists yet, that only gets created once when
 * content is moved into Jellyfin. Only the top-level rip folder is
 * meaningful; anything nested deeper inside it is ignored.
 */
export function parseStagingPath(relativePath: string): { title: string } | null {
	const segments = relativePath.split(sep).filter(Boolean);
	if (segments.length !== 1) return null;
	return { title: segments[0] };
}

function applyStatusTransition(discId: number, tree: Tree, path: string) {
	const now = Date.now();
	// Staging is detected the moment MakeMKV *creates* the destination folder -
	// i.e. at the start of a rip, not the end - so this means "actively
	// ripping", not "ripped". See /api/rip-complete for the actual completion
	// signal and the transition into 'complete'.
	const status = tree === 'staging' ? 'ripping' : 'complete';

	if (tree === 'staging') {
		// armedAt is cleared here regardless of which path led to this transition
		// (armed fast path or fuzzy-match fallback) - once a disc is actually
		// ripping, it's no longer "waiting to be armed". ripTitlesCompleted/Total
		// are also reset, so a re-rip after a failed attempt doesn't show stale
		// counts from the previous try. ownership is forced to 'owned' here too -
		// a staging folder only appears once MakeMKV starts ripping a real disc,
		// which is direct proof of possession, so this is what turns a 'wanted'
		// wishlist entry into 'owned' automatically. No-op if already owned.
		db.update(discs)
			.set({
				status,
				ownership: 'owned',
				stagedPath: path,
				stagedAt: now,
				updatedAt: now,
				armedAt: null,
				ripTitlesCompleted: null,
				ripTitlesTotal: null
			})
			.where(eq(discs.id, discId))
			.run();
	} else {
		db.update(discs)
			.set({ status, completePath: path, completedAt: now, updatedAt: now })
			.where(eq(discs.id, discId))
			.run();
	}

	emit({
		discId,
		status,
		stagedPath: tree === 'staging' ? path : undefined,
		completePath: tree === 'jellyfin' ? path : undefined,
		updatedAt: now
	});
}

/**
 * Guards both trees. Staging's flat folder name carries no season signal, so
 * if multiple not_started rows share the exact same title (e.g. seasons 1/2/3
 * of the same show, or a specials compilation with no obvious season), we
 * cannot safely tell which one a rip belongs to. The jellyfin tree has the
 * same ambiguity for multi-disc titles: two discs of the same title/season
 * (differing only by discNumber, which carries no on-disk signal for TV)
 * score identically, and a tie would otherwise be broken by unstable DB row
 * order rather than which disc actually has the content. Both cases fall
 * through to manual review instead of guessing.
 */
function isAutoLinkSafe(match: MatchResult, candidates: MatchCandidate[]): boolean {
	return candidates.filter((c) => c.title === match.disc.title).length === 1;
}

function recordUnmatched(
	absolutePath: string,
	tree: Tree,
	existing: typeof unmatchedFiles.$inferSelect | undefined,
	match: MatchResult | null
) {
	const bestGuessDiscId = match && match.score >= SUGGEST_THRESHOLD ? match.disc.id : null;
	const bestGuessScore = match?.score ?? null;

	if (existing) {
		db.update(unmatchedFiles)
			.set({ bestGuessDiscId, bestGuessScore })
			.where(eq(unmatchedFiles.id, existing.id))
			.run();
	} else {
		db.insert(unmatchedFiles)
			.values({ path: absolutePath, tree, bestGuessDiscId, bestGuessScore })
			.run();
	}
}

function resolveUnmatched(existing: typeof unmatchedFiles.$inferSelect | undefined) {
	if (existing) {
		db.delete(unmatchedFiles).where(eq(unmatchedFiles.id, existing.id)).run();
	}
}

/**
 * Called for every file/folder chokidar sees (both on startup baseline scan and
 * live changes). Idempotent: re-seeing a path already linked to a disc, or
 * already resolved (linked/ignored) in unmatchedFiles, is a no-op. A path
 * still sitting at 'unresolved' is retried every time, since the reason it
 * didn't match before (a matching bug, a disc not scanned in yet) can change
 * without the file itself changing - a permanently "already tried" guard
 * would leave it stuck forever even after a fix or a later scan.
 */
/**
 * How long before arming a staging folder may have last been written to and
 * still be taken by the armed fast path. A rip that was already running when
 * the disc got armed keeps writing into its folder, and a rip that starts
 * after arming creates it fresh, so both clear this easily. A leftover from
 * an old rip has not been touched in weeks.
 */
export const ARMED_STALE_FOLDER_MS = 30 * 60 * 1000;

/**
 * Newest mtime of the files directly in a staging folder (MakeMKV writes
 * flat, one level down), or null if it can't be read - e.g. it's already gone
 * - in which case nothing says it's stale. The folder's own mtime only counts
 * while it's empty: taking a file out of an old folder changes it too, and
 * that isn't a rip.
 */
function lastWrittenAt(absolutePath: string): number | null {
	try {
		const files = readdirSync(absolutePath).filter((name) => !name.startsWith('.'));
		if (files.length === 0) return statSync(absolutePath).mtimeMs;
		return Math.max(...files.map((name) => statSync(join(absolutePath, name)).mtimeMs));
	} catch {
		return null;
	}
}

/**
 * makemkvcon writes continuously while saving a title and pauses for a minute
 * or so between titles, so a folder quiet for this long isn't being ripped to.
 */
const RIP_QUIET_MS = 10 * 60 * 1000;

/**
 * Whether a rip may still be writing to this staging folder. Recent writes say
 * yes, unless something since then says that rip is over: a disc was filed
 * from it, or rip-complete reported it finished without finding its disc.
 */
export function ripMayBeRunning(absolutePath: string): boolean {
	const written = lastWrittenAt(absolutePath);
	if (written === null || Date.now() - written >= RIP_QUIET_MS) return false;
	const filed = db
		.select()
		.from(discs)
		.where(
			and(
				eq(discs.stagedPath, absolutePath),
				eq(discs.status, 'complete'),
				gte(discs.completedAt, written)
			)
		)
		.get();
	if (filed) return false;
	return !db
		.select()
		.from(pipelineEvents)
		.where(and(eq(pipelineEvents.kind, 'rip_needs_review'), gte(pipelineEvents.createdAt, written)))
		.all()
		.some((event) => event.message.includes(`(${absolutePath})`));
}

export function onFileSeen(absolutePath: string, relativePath: string, tree: Tree) {
	// MakeMKV names a staging folder after the disc's own volume label, and two
	// different physical discs can share the exact same label (e.g. two
	// Blu-rays both burned as "CAPTAIN_AMERICA") - so a completed disc's old
	// stagedPath can collide with a brand new rip's folder. Excluding
	// 'complete' here means a stale historical stagedPath on a finished disc
	// can never block a new disc from claiming that same path - only a disc
	// still actually mid-pipeline (ripping/staged) at that path counts as
	// "already linked" for idempotency purposes.
	const alreadyLinked = db
		.select()
		.from(discs)
		.where(
			tree === 'staging'
				? and(eq(discs.stagedPath, absolutePath), ne(discs.status, 'complete'))
				: // A film's completePath is its file, but the watcher sees the
					// folder - so a disc filed inside this folder counts too, or the
					// folder gets matched all over again.
					or(
						eq(discs.completePath, absolutePath),
						sql`substr(${discs.completePath}, 1, length(${absolutePath + sep})) = ${absolutePath + sep}`
					)
		)
		.get();

	const existingUnmatched = db
		.select()
		.from(unmatchedFiles)
		.where(eq(unmatchedFiles.path, absolutePath))
		.get();
	if (existingUnmatched && existingUnmatched.resolution !== 'unresolved') return;
	if (alreadyLinked) {
		resolveUnmatched(existingUnmatched);
		return;
	}

	if (tree === 'jellyfin') {
		const parsed = parseJellyfinPath(relativePath);
		if (!parsed) return;

		// Jellyfin is authoritative proof of completion regardless of whether
		// staging was ever observed for this disc (e.g. content ripped/placed
		// before this app existed, then scanned in afterward). 'complete' is
		// included too: the top-of-function alreadyLinked check only catches an
		// unchanged completePath, so a disc whose Jellyfin folder gets renamed
		// after completion (e.g. manual tidying to match Jellyfin's naming
		// conventions) needs to still be a match candidate here, or the rename
		// looks unmatched forever instead of just updating completePath.
		const conditions = [
			eq(discs.mediaType, parsed.mediaType),
			inArray(discs.status, ['not_started', 'ripping', 'staged', 'complete'])
		];
		if (parsed.mediaType === 'tv') {
			conditions.push(
				parsed.season === null ? isNull(discs.season) : eq(discs.season, parsed.season)
			);
		} else if (parsed.year !== null) {
			// Disambiguates multiple discs sharing a title but different release
			// years (e.g. several physical releases of the same film). A disc
			// with no stored year is still treated as a plausible candidate
			// rather than excluded - this only needs to rule out a *different*,
			// known-year match, not everything without one (this is what lets an
			// older, year-less disc still re-match a folder later renamed to
			// follow the "Title (Year)" convention).
			// non-null: two arguments are always passed, so `or` never returns undefined here
			conditions.push(or(eq(discs.year, parsed.year), isNull(discs.year))!);
		}
		const candidates = db
			.select()
			.from(discs)
			.where(and(...conditions))
			.all();

		const match = findBestDiscMatch(parsed.title, candidates);

		if (match && match.score >= AUTO_MATCH_THRESHOLD && isAutoLinkSafe(match, candidates)) {
			applyStatusTransition(match.disc.id, tree, absolutePath);
			resolveUnmatched(existingUnmatched);
			return;
		}

		recordUnmatched(absolutePath, tree, existingUnmatched, match);
		return;
	}

	const parsed = parseStagingPath(relativePath);
	if (!parsed) return;

	// If the user armed a disc in the UI before inserting it, trust that
	// completely - link to it unconditionally, no fuzzy matching, regardless of
	// what MakeMKV named the folder. This is the whole point of arming: it
	// removes the guesswork (and the ambiguous/wrong-guess cases) that fuzzy
	// matching on folder name alone can't avoid.
	//
	// Except a folder nothing has written to since well before the arming: an
	// old leftover, not this disc's rip. Confirmed live 2026-11-16: arming
	// Criminal Minds S9 D1 ran recheckUnresolvedStaging over months-old
	// leftover folders (bonus features held back from earlier seasons), and the
	// fast path linked the disc to the first of them, a Season 5 folder. Its
	// real rip then had nowhere to land. A stale folder falls through to fuzzy
	// matching like any other; rip-complete looks at it again once the real
	// rip has written to it.
	const armed = db
		.select()
		.from(discs)
		.where(and(eq(discs.status, 'not_started'), isNotNull(discs.armedAt)))
		.get();
	const written = armed ? lastWrittenAt(absolutePath) : null;
	const stale =
		!!armed?.armedAt && written !== null && written < armed.armedAt - ARMED_STALE_FOLDER_MS;

	if (armed && !stale) {
		applyStatusTransition(armed.id, tree, absolutePath);
		resolveUnmatched(existingUnmatched);
		return;
	}

	const candidates = db.select().from(discs).where(eq(discs.status, 'not_started')).all();
	const match = findBestDiscMatch(parsed.title, candidates);

	if (match && match.score >= AUTO_MATCH_THRESHOLD && isAutoLinkSafe(match, candidates)) {
		applyStatusTransition(match.disc.id, tree, absolutePath);
		resolveUnmatched(existingUnmatched);
		return;
	}

	recordUnmatched(absolutePath, tree, existingUnmatched, match);
}

/**
 * Re-checks every still-unresolved staging entry - meant to be called right
 * after a disc gets armed via /api/arm. A staging folder can be created (and
 * recorded unresolved) before the disc it belongs to even exists in the DB
 * yet - e.g. a first rip attempt for a disc nobody had added/armed. The
 * passive watcher only ever fires 'addDir' once per path (chokidar doesn't
 * repeat it for a directory that's already known to exist), so arming the
 * disc afterward does nothing on its own - the folder would otherwise sit
 * unmatched until a container restart's baseline rescan or the rip finishing
 * (rip-complete's own onFileSeen call) happens to notice it again, meaning
 * zero live progress in the UI for the entire rip in between. onFileSeen
 * itself already handles "retry a still-unresolved path" correctly - this
 * just gives arming a reason to actually call it.
 */
export function recheckUnresolvedStaging(): void {
	const pending = db
		.select()
		.from(unmatchedFiles)
		.where(and(eq(unmatchedFiles.tree, 'staging'), eq(unmatchedFiles.resolution, 'unresolved')))
		.all();
	for (const file of pending) {
		onFileSeen(file.path, relative(serverEnv.STAGING_PATH, file.path), 'staging');
	}
}
