import { existsSync } from 'node:fs';
import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { isVideo } from '$lib/files';
import { FileError, parseTree, resolvePath } from '$lib/server/files';
import { convertFrom } from '$lib/server/video';

export const GET: RequestHandler = async ({ url }) => {
	let path: string;
	try {
		path = await resolvePath(
			parseTree(url.searchParams.get('tree')),
			url.searchParams.get('path') ?? ''
		);
	} catch (err) {
		if (err instanceof FileError) error(err.status, err.message);
		throw err;
	}
	if (!isVideo(path) || !existsSync(path)) error(404, 'No such video');

	const start = Number(url.searchParams.get('t') ?? 0);
	const video = convertFrom(path, Number.isFinite(start) && start > 0 ? start : 0);
	if (!video) error(503, 'Too many videos playing');
	return new Response(video, {
		headers: { 'content-type': 'video/mp4', 'cache-control': 'no-store' }
	});
};
