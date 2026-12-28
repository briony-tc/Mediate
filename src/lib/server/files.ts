import { cp, mkdir, readdir, realpath, rename, rm, rmdir, stat, unlink } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { basename, dirname, extname, join, relative, sep } from 'node:path';
import { eq } from 'drizzle-orm';
import { db } from './db';
import { discs, pipelineEvents, unmatchedFiles, type Disc } from './db/schema';
import { serverEnv } from './env';
import { emit } from './events';
import { episodeFileName, highestExistingEpisode, sanitizeForFilename } from './promote';
import { filesUrl, isVideo, parentOf } from '$lib/files';
import type { FileEntry, FileSuggestions, FileTree } from '$lib/files';

/** A refusal with a message that's safe and useful to show as-is. */
export class FileError extends Error {
	constructor(
		message: string,
		readonly status = 409
	) {
		super(message);
	}
}

/** Written to this recently = assume MakeMKV (or a copy) still has it open. */
const STILL_WRITING_MS = 2 * 60 * 1000;
const BONUS_FOLDER = 'behind the scenes';

const isJunk = (name: string) => name.startsWith('.') || name === 'Thumbs.db';
const isInside = (path: string, folder: string) => path === folder || path.startsWith(folder + sep);

export function treeRoot(tree: FileTree): string {
	return tree === 'staging' ? serverEnv.STAGING_PATH : serverEnv.JELLYFIN_PATH;
}

export function parseTree(value: unknown): FileTree {
	if (value !== 'staging' && value !== 'jellyfin') throw new FileError('Unknown folder.', 400);
	return value;
}

/**
 * Turns a path from the browser into a real one, refusing anything that isn't
 * inside the tree - by '..', or by a symlink pointing out of it. The path
 * itself doesn't have to exist yet (a new folder); its nearest existing parent
 * is what gets checked.
 */
export async function resolvePath(tree: FileTree, path: unknown): Promise<string> {
	if (typeof path !== 'string' || path.includes('\0')) throw new FileError('Bad path.', 400);
	const segments = path.split('/').filter(Boolean);
	if (segments.some((s) => s === '..' || s === '.')) throw new FileError('Bad path.', 400);

	const root = join(treeRoot(tree), '.');
	const absolute = join(root, ...segments);
	let existing = absolute;
	while (!existsSync(existing) && existing !== root) existing = dirname(existing);
	try {
		if (isInside(await realpath(existing), await realpath(root))) return absolute;
	} catch {
		throw new FileError("That folder isn't there.", 404);
	}
	throw new FileError('Bad path.', 400);
}

function cleanName(name: unknown): string {
	const trimmed = typeof name === 'string' ? name.trim() : '';
	if (!trimmed) throw new FileError('Give it a name.', 400);
	if (sanitizeForFilename(trimmed) !== trimmed || trimmed.includes('\0') || trimmed.startsWith('.'))
		throw new FileError('Names can\'t start with a dot or use / \\ : * ? " < > |', 400);
	if (Buffer.byteLength(trimmed) > 250) throw new FileError('That name is too long.', 400);
	return trimmed;
}

export async function listFolder(tree: FileTree, path: string): Promise<FileEntry[]> {
	const folder = await resolvePath(tree, path);
	let names;
	try {
		names = await readdir(folder);
	} catch {
		throw new FileError("That folder isn't there any more.", 404);
	}
	const entries = await Promise.all(
		names
			.filter((name) => !isJunk(name))
			.map(async (name): Promise<FileEntry | null> => {
				try {
					const info = await stat(join(folder, name));
					const isFolder = info.isDirectory();
					return {
						name,
						path: [...path.split('/').filter(Boolean), name].join('/'),
						folder: isFolder,
						size: isFolder ? null : info.size,
						modifiedAt: info.mtimeMs
					};
				} catch {
					return null; // vanished between the listing and the stat, or a dead symlink
				}
			})
	);
	return entries
		.filter((entry) => entry !== null)
		.sort(
			(a, b) =>
				Number(b.folder) - Number(a.folder) ||
				a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
		);
}

async function newestWrite(path: string): Promise<number> {
	const info = await stat(path);
	if (!info.isDirectory()) return info.mtimeMs;
	const inside = await Promise.all((await readdir(path)).map((n) => stat(join(path, n))));
	// Not the folder's own time unless it's empty: tidying a file away changes it.
	return inside.length ? Math.max(...inside.map((i) => i.mtimeMs)) : info.mtimeMs;
}

/** Everything that must be true before a file or folder may be moved or deleted. */
async function assertFree(tree: FileTree, path: string) {
	const root = join(treeRoot(tree), '.');
	const rel = relative(root, path);
	if (!rel || (tree === 'jellyfin' && (rel === 'movies' || rel === 'tv')))
		throw new FileError('That folder has to stay where it is.');
	if (!existsSync(path)) throw new FileError("That isn't there any more.", 404);

	const ripping = db.select().from(discs).where(eq(discs.status, 'ripping')).all();
	const busy = ripping.find(
		(d) => d.stagedPath && (isInside(path, d.stagedPath) || isInside(d.stagedPath, path))
	);
	if (busy) throw new FileError(`${busy.title} is still ripping into that folder.`);
	if (tree === 'staging' && Date.now() - (await newestWrite(path)) < STILL_WRITING_MS)
		throw new FileError(
			'That was written to in the last couple of minutes, so it may still be busy.'
		);
}

/** Drops notices about a path that has just been dealt with. */
function settleNotices(path: string) {
	for (const row of db.select().from(unmatchedFiles).all()) {
		if (isInside(row.path, path))
			db.delete(unmatchedFiles).where(eq(unmatchedFiles.id, row.id)).run();
	}
	for (const event of db.select().from(pipelineEvents).all()) {
		if (
			event.kind === 'tv_bonus_content_excluded' &&
			event.dismissedAt === null &&
			(event.message.includes(`${path}.`) || event.message.includes(path + sep))
		)
			db.update(pipelineEvents)
				.set({ dismissedAt: Date.now() })
				.where(eq(pipelineEvents.id, event.id))
				.run();
	}
}

/** A rip folder with nothing left in it but .DS_Store and the like is finished with. */
async function removeEmptiedRipFolder(tree: FileTree, folder: string) {
	if (tree !== 'staging' || folder === join(treeRoot(tree), '.')) return;
	if ((await readdir(folder)).every(isJunk)) {
		await rm(folder, { recursive: true });
		settleNotices(folder);
	}
}

/** Discs whose filed copy is this path, or somewhere inside it. */
const filedAt = (path: string): Disc[] =>
	db
		.select()
		.from(discs)
		.all()
		.filter((d) => d.completePath && isInside(d.completePath, path));

/**
 * Moves and/or renames one file or folder. Never overwrites. `name` defaults
 * to the current one; a file always keeps its extension.
 */
export async function moveEntry(
	from: { tree: FileTree; path: string },
	to: { tree: FileTree; folder: string; name?: string }
): Promise<{ tree: FileTree; path: string }> {
	const source = await resolvePath(from.tree, from.path);
	await assertFree(from.tree, source);
	const isFolder = (await stat(source)).isDirectory();

	let name = cleanName(to.name ?? basename(source));
	const extension = isFolder ? '' : extname(source);
	if (extension && extname(name).toLowerCase() !== extension.toLowerCase()) name += extension;

	const folder = await resolvePath(
		to.tree,
		to.folder
			.split('/')
			.filter(Boolean)
			.map((part) => (part === '..' ? part : part.trim()))
			.join('/')
	);
	const target = join(folder, name);
	if (target === source) throw new FileError("It's already there.");
	if (isFolder && isInside(folder, source)) throw new FileError("A folder can't go inside itself.");
	if (existsSync(target)) throw new FileError(`There's already a "${name}" there.`);
	// A new folder in staging is how the watcher learns a rip has started: it
	// would claim whichever disc is armed. So only loose files go to staging.
	if (to.tree === 'staging' && (isFolder || !existsSync(folder)))
		throw new FileError('Only files can be moved to staging, and only into folders already there.');
	if (to.tree === 'jellyfin' && relative(join(treeRoot('jellyfin'), '.'), folder) === '')
		throw new FileError('Pick a folder inside movies or tv.');

	const filed = from.tree === 'jellyfin' ? filedAt(source) : [];
	if (filed.length > 0 && to.tree === 'staging')
		throw new FileError(
			`That's the filed copy of ${filed[0].title}. Unlink it in Collection first.`
		);

	if (!existsSync(folder)) {
		// Only the last part may be new, so a typo can't grow a whole tree.
		if (!existsSync(dirname(folder)) && !existsSync(dirname(dirname(folder))))
			throw new FileError("That folder isn't there any more.", 404);
		cleanName(basename(folder));
		await mkdir(folder, { recursive: true });
	}

	// Before the move, so the watcher finds the new path already linked.
	const relink = (a: string, b: string) => {
		const now = Date.now();
		for (const disc of filed) {
			const completePath = b + disc.completePath!.slice(a.length);
			db.update(discs).set({ completePath, updatedAt: now }).where(eq(discs.id, disc.id)).run();
			emit({ discId: disc.id, status: disc.status, completePath, updatedAt: now });
		}
	};
	relink(source, target);
	try {
		await moveAcross(source, target);
	} catch (err) {
		for (const disc of filed)
			db.update(discs).set({ completePath: disc.completePath }).where(eq(discs.id, disc.id)).run();
		throw err;
	}
	settleNotices(source);
	await removeEmptiedRipFolder(from.tree, dirname(source));

	return {
		tree: to.tree,
		path: relative(join(treeRoot(to.tree), '.'), target)
			.split(sep)
			.join('/')
	};
}

/** Rename, or copy then delete when the two folders are on different disks. */
async function moveAcross(source: string, target: string) {
	try {
		await rename(source, target);
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err;
		// Hidden name until it's all there, so nothing picks up half a file.
		const partial = join(dirname(target), `.${basename(target)}.moving`);
		try {
			await cp(source, partial, { recursive: true, preserveTimestamps: true });
			await rename(partial, target);
		} catch (copyError) {
			await rm(partial, { recursive: true, force: true });
			throw copyError;
		}
		await rm(source, { recursive: true });
	}
}

/**
 * Deletes a file from staging, or an empty folder from either tree. Library
 * files are refused on purpose: anything on the network can call this, and the
 * library may be the only copy. Moving one to staging first is the extra step.
 */
export async function deleteEntry(tree: FileTree, path: string) {
	const target = await resolvePath(tree, path);
	await assertFree(tree, target);
	if ((await stat(target)).isDirectory()) {
		if (!(await readdir(target)).every(isJunk))
			throw new FileError('Only empty folders can be deleted.');
		if (filedAt(target).length > 0)
			throw new FileError(`${filedAt(target)[0].title} is linked to that folder.`);
		for (const junk of await readdir(target)) await rm(join(target, junk), { recursive: true });
		await rmdir(target);
	} else {
		if (tree !== 'staging')
			throw new FileError('Library files can only be deleted after moving them to staging.');
		await unlink(target);
	}
	settleNotices(target);
	await removeEmptiedRipFolder(tree, dirname(target));
}

/**
 * Where a video left in a rip folder most likely belongs, judged by the disc
 * that was ripped into that folder: its movie or season folder in the library.
 */
export async function suggestionsFor(
	tree: FileTree,
	path: string
): Promise<FileSuggestions | null> {
	if (tree !== 'staging' || !isVideo(path)) return null;
	const ripFolder = dirname(await resolvePath(tree, path));
	const disc = db
		.select()
		.from(discs)
		.where(eq(discs.stagedPath, ripFolder))
		.all()
		.filter((d) => d.status === 'complete' && d.completePath)
		.sort((a, b) => (b.completedAt ?? 0) - (a.completedAt ?? 0))[0];
	if (!disc) return null;

	const root = join(treeRoot('jellyfin'), '.');
	const home = isVideo(disc.completePath!) ? dirname(disc.completePath!) : disc.completePath!;
	if (!isInside(home, root) || !existsSync(home)) return null;
	const folder = relative(root, home).split(sep).join('/');
	const title = sanitizeForFilename(disc.title);
	const extension = extname(path);

	const bonusBase =
		disc.mediaType === 'tv' && disc.season !== null
			? `${title} - Season ${disc.season} - Behind the Scenes`
			: `${basename(home)} - Behind the Scenes`;
	let bonusName = bonusBase + extension;
	for (let n = 2; existsSync(join(home, BONUS_FOLDER, bonusName)); n++)
		bonusName = `${bonusBase} ${n}${extension}`;

	return {
		title: disc.title,
		season: disc.season,
		bonus: { folder: `${folder}/${BONUS_FOLDER}`, name: bonusName },
		episode:
			disc.mediaType === 'tv' && disc.season !== null
				? {
						folder,
						name:
							episodeFileName(
								title,
								disc.season,
								highestExistingEpisode(home, disc.season) + 1
							).slice(0, -'.mkv'.length) + extension
					}
				: null
	};
}

/** Where the Files page shows a watched path, for links from the Rip Queue. */
export function fileLink({ tree, path }: { tree: FileTree; path: string }) {
	const relativePath = relative(join(treeRoot(tree), '.'), path)
		.split(sep)
		.join('/');
	const video = isVideo(path);
	return {
		video,
		href: video
			? filesUrl(tree, parentOf(relativePath), basename(path))
			: filesUrl(tree, relativePath)
	};
}
