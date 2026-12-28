import { describe, expect, it } from 'vitest';
import { crumbs, filesUrl, formatSize, formatTime, isVideo, parentOf } from './files';

describe('files helpers', () => {
	it('formats sizes and times', () => {
		expect(formatSize(427907181)).toBe('428 MB');
		expect(formatSize(1_500_000_000)).toBe('1.5 GB');
		expect(formatSize(999_900)).toBe('1.0 MB');
		expect(formatSize(12)).toBe('12 B');
		expect(formatTime(803.72)).toBe('13:23');
		expect(formatTime(3661)).toBe('1:01:01');
	});

	it('splits paths and escapes links', () => {
		expect(parentOf('tv/Lost/a.mkv')).toBe('tv/Lost');
		expect(parentOf('a.mkv')).toBe('');
		expect(crumbs('tv/Lost').map((c) => c.path)).toEqual(['tv', 'tv/Lost']);
		expect(filesUrl('jellyfin', 'movies/Cats & Dogs')).toContain('Cats+%26+Dogs');
		expect(isVideo('G1_t08.MKV')).toBe(true);
		expect(isVideo('notes.txt')).toBe(false);
	});
});
