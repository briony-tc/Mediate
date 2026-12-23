import { describe, expect, it } from 'vitest';
import type { Disc } from '$lib/types';
import { filledShare, ringLabel, ringSegments, ripHeroes } from './ripRing';

function makeDisc(overrides: Partial<Disc> = {}): Disc {
	return {
		id: 1,
		status: 'not_started',
		ownership: 'owned',
		title: 'Inception',
		mediaType: 'movie',
		season: null,
		discNumber: null,
		year: 2010,
		watchmodeId: 1,
		imdbId: null,
		posterUrl: null,
		genres: null,
		barcodeUpc: null,
		rawLookupTitle: null,
		armedAt: null,
		ripTitlesCompleted: null,
		ripTitlesTotal: null,
		stagedPath: null,
		completePath: null,
		stagedAt: null,
		completedAt: null,
		createdAt: 0,
		updatedAt: 0,
		...overrides
	};
}

describe('ringSegments', () => {
	it('splits the ring into one empty segment per title at 0 of N', () => {
		const segments = ringSegments(0, 5);

		expect(segments).toHaveLength(5);
		expect(segments.every((s) => !s.filled)).toBe(true);
		expect(filledShare(segments)).toBe(0);
	});

	it('fills exactly half the ring at 2 of 4', () => {
		const segments = ringSegments(2, 4);

		expect(segments.map((s) => s.filled)).toEqual([true, true, false, false]);
		expect(filledShare(segments)).toBe(0.5);
		// Clockwise from the top, evenly spaced, never overlapping.
		for (let i = 1; i < segments.length; i++) {
			expect(segments[i].start).toBeGreaterThanOrEqual(
				segments[i - 1].start + segments[i - 1].length
			);
		}
		expect(segments.at(-1)!.start + segments.at(-1)!.length).toBeLessThanOrEqual(360);
	});

	it('draws no segments before the first progress update', () => {
		expect(ringSegments(null, null)).toEqual([]);
		expect(filledShare(ringSegments(null, null))).toBe(0);
		expect(ringLabel(null, null)).toBe('No title progress yet');
	});

	it('fills the whole ring when every title is done, without a gap for one title', () => {
		expect(filledShare(ringSegments(3, 3))).toBe(1);
		expect(ringSegments(1, 1)).toEqual([{ index: 0, start: 0, length: 360, filled: true }]);
	});

	it('never overfills or goes negative on odd counts', () => {
		expect(ringSegments(9, 4).filter((s) => s.filled)).toHaveLength(4);
		expect(ringSegments(-1, 4).filter((s) => s.filled)).toHaveLength(0);
	});

	it('describes the ring for screen readers', () => {
		expect(ringLabel(2, 4)).toBe('2 of 4 titles ripped');
		expect(ringLabel(0, 1)).toBe('0 of 1 title ripped');
	});
});

describe('ripHeroes', () => {
	it('shows every disc marked ripping, most recently updated first', () => {
		const discs = [
			makeDisc({ id: 1, status: 'ripping', updatedAt: 100 }),
			makeDisc({ id: 2, status: 'not_started' }),
			makeDisc({ id: 3, status: 'ripping', updatedAt: 300 }),
			makeDisc({ id: 4, status: 'staged' })
		];

		const { ripping, armed } = ripHeroes(discs);

		expect(ripping.map((d) => d.id)).toEqual([3, 1]);
		expect(armed).toBeUndefined();
	});

	it('shows the armed disc waiting for the drive alongside a rip', () => {
		const discs = [
			makeDisc({ id: 1, status: 'ripping', updatedAt: 100 }),
			makeDisc({ id: 2, status: 'not_started', armedAt: 50 })
		];

		const { ripping, armed } = ripHeroes(discs);

		expect(ripping.map((d) => d.id)).toEqual([1]);
		expect(armed?.id).toBe(2);
	});

	it('shows an armed disc whose rip has started only once, as ripping', () => {
		const discs = [makeDisc({ id: 1, status: 'ripping', armedAt: 50 })];

		const { ripping, armed } = ripHeroes(discs);

		expect(ripping.map((d) => d.id)).toEqual([1]);
		expect(armed).toBeUndefined();
	});

	it('shows nothing when nothing is ripping or armed', () => {
		expect(ripHeroes([makeDisc(), makeDisc({ id: 2, status: 'complete' })])).toEqual({
			ripping: [],
			armed: undefined
		});
	});
});
