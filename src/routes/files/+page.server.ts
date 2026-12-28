import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { filesUrl, isVideo, parentOf, type FileTree } from '$lib/files';
import { FileError, listFolder, resolvePath, suggestionsFor } from '$lib/server/files';
import { videoLength } from '$lib/server/video';

export const load: PageServerLoad = async ({ url }) => {
	const tree: FileTree = url.searchParams.get('tree') === 'jellyfin' ? 'jellyfin' : 'staging';
	const path = url.searchParams.get('path') ?? '';
	const fileName = url.searchParams.get('file');

	let entries;
	try {
		entries = await listFolder(tree, path);
	} catch (err) {
		if (!(err instanceof FileError)) throw err;
		// Moved, deleted or tidied away: go to the nearest folder still there.
		if (path) redirect(307, filesUrl(tree, parentOf(path)));
		return { tree, path, entries: [], file: null, problem: err.message };
	}

	const entry = entries.find((e) => !e.folder && e.name === fileName);
	const file = entry
		? {
				...entry,
				suggestions: await suggestionsFor(tree, entry.path),
				// Not awaited: reading a big file's length shouldn't hold up the page.
				length: isVideo(entry.name)
					? resolvePath(tree, entry.path).then(videoLength)
					: Promise.resolve(null)
			}
		: null;
	return { tree, path, entries, file, problem: null };
};
