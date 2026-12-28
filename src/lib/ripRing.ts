import type { Disc } from '$lib/types';

/**
 * One arc of the progress ring drawn around a ripping disc (DiscArt). The
 * ring is split into one segment per title the rip script reported, and a
 * segment fills once that title is done - it never shows a made-up
 * percentage, only the "N of M titles" the script actually sent.
 *
 * Angles are in degrees, clockwise from 12 o'clock.
 */
export type RingSegment = { index: number; start: number; length: number; filled: boolean };

/** Largest gap left between neighbouring segments, in degrees. */
const MAX_GAP = 4;

/**
 * `total` null (no progress update yet, or an armed disc still waiting)
 * gives no segments at all - DiscArt draws a plain empty ring instead.
 */
export function ringSegments(
	completed: number | null | undefined,
	total: number | null | undefined
): RingSegment[] {
	if (total == null || !Number.isFinite(total) || total < 1) return [];
	const count = Math.floor(total);
	const done = Math.max(0, Math.min(count, Math.floor(completed ?? 0)));
	const step = 360 / count;
	// Gaps shrink with many titles so a 40-title box set is still a ring,
	// not a dotted line; a single title gets no gap at all.
	const gap = count === 1 ? 0 : Math.min(MAX_GAP, step * 0.3);
	return Array.from({ length: count }, (_, index) => ({
		index,
		start: index * step + gap / 2,
		length: step - gap,
		filled: index < done
	}));
}

/** Share of the drawn ring that's filled, 0..1 (0 when there's no ring). */
export function filledShare(segments: RingSegment[]): number {
	const drawn = segments.reduce((sum, s) => sum + s.length, 0);
	if (drawn === 0) return 0;
	return segments.filter((s) => s.filled).reduce((sum, s) => sum + s.length, 0) / drawn;
}

/** Screen-reader text for the ring. */
export function ringLabel(completed: number | null, total: number | null): string {
	if (total == null || total < 1) return 'No title progress yet';
	const done = Math.max(0, Math.min(total, completed ?? 0));
	return `${done} of ${total} title${total === 1 ? '' : 's'} ripped`;
}

/**
 * What the top of the Rip Queue shows: every disc marked ripping (newest
 * update first - only one drive, so extra ones are usually stuck rips that
 * need a Reset, and they shouldn't hide), plus the armed disc that's still
 * waiting for the drive. An armed disc whose rip has already started (the
 * live event updates status before a reload clears armedAt) only shows once,
 * as ripping.
 */
export function ripHeroes(discs: Disc[]): { ripping: Disc[]; armed: Disc | undefined } {
	const ripping = discs
		.filter((d) => d.status === 'ripping')
		.sort((a, b) => b.updatedAt - a.updatedAt);
	const armed = discs.find((d) => d.armedAt !== null && d.status !== 'ripping');
	return { ripping, armed };
}
