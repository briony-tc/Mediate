export type FileTree = 'staging' | 'jellyfin';

export type FileEntry = {
	name: string;
	/** Relative to the tree's root, always with forward slashes. */
	path: string;
	folder: boolean;
	size: number | null;
	modifiedAt: number;
};

export type Destination = { folder: string; name: string };

export type FileSuggestions = {
	title: string;
	season: number | null;
	bonus: Destination;
	episode: Destination | null;
};

export const treeLabel: Record<FileTree, string> = { staging: 'Staging', jellyfin: 'Library' };

export const isVideo = (path: string) =>
	/\.(mkv|mp4|m4v|avi|mov|mpe?g|ts|m2ts|vob|webm|wmv)$/i.test(path);

export const parentOf = (path: string) => path.split('/').slice(0, -1).join('/');

/** "Tv shows / Lost" as clickable steps, from the outside in. */
export function crumbs(path: string): { name: string; path: string }[] {
	const parts = path.split('/').filter(Boolean);
	return parts.map((name, i) => ({ name, path: parts.slice(0, i + 1).join('/') }));
}

export function filesUrl(tree: FileTree, path = '', file?: string): string {
	const query = new URLSearchParams({ tree });
	if (path) query.set('path', path);
	if (file) query.set('file', file);
	return `/files?${query}`;
}

export function formatSize(bytes: number): string {
	if (bytes < 1000) return `${bytes} B`;
	const units = ['kB', 'MB', 'GB', 'TB'];
	let value = bytes;
	let unit = -1;
	while (value >= 999.5 && unit < units.length - 1) {
		value /= 1000;
		unit++;
	}
	return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}

export function formatTime(seconds: number): string {
	const s = Math.max(0, Math.floor(seconds));
	const pad = (n: number) => String(n).padStart(2, '0');
	const h = Math.floor(s / 3600);
	return h > 0
		? `${h}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`
		: `${Math.floor(s / 60)}:${pad(s % 60)}`;
}
