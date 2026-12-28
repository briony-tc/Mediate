import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { FileError, deleteEntry, listFolder, moveEntry, parseTree } from '$lib/server/files';

async function answer(work: () => Promise<unknown>) {
	try {
		return json(await work());
	} catch (err) {
		if (err instanceof FileError) return json({ error: err.message }, { status: err.status });
		console.error('[files]', err);
		const code = (err as NodeJS.ErrnoException).code;
		const denied = code === 'EACCES' || code === 'EPERM' || code === 'EROFS';
		return json(
			{ error: denied ? "Mediate isn't allowed to change that folder." : 'That didn’t work.' },
			{ status: 500 }
		);
	}
}

export const GET: RequestHandler = ({ url }) =>
	answer(async () => ({
		entries: await listFolder(
			parseTree(url.searchParams.get('tree')),
			url.searchParams.get('path') ?? ''
		)
	}));

export const POST: RequestHandler = async ({ request }) => {
	// Another website can send this app a plain-text POST but not a JSON one,
	// so this is what stops a random page from moving files.
	if (!request.headers.get('content-type')?.startsWith('application/json'))
		return json({ error: 'JSON only' }, { status: 415 });
	const body = await request.json().catch(() => null);

	return answer(async () => {
		const from = { tree: parseTree(body?.tree), path: String(body?.path ?? '') };
		if (body.action === 'delete') {
			await deleteEntry(from.tree, from.path);
			return { deleted: true };
		}
		if (body.action === 'move' && typeof body.to?.folder === 'string') {
			return moveEntry(from, {
				tree: parseTree(body.to.tree),
				folder: body.to.folder,
				name: body.to.name
			});
		}
		throw new FileError('Unknown action.', 400);
	});
};
