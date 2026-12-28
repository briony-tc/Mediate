import { describe, expect, it } from 'vitest';
import { render } from 'svelte/server';
import type { Disc } from '$lib/types';
import QueuePage from './+page.svelte';

// Server-rendered (no browser needed): checks what the top of the Rip Queue
// shows for a given set of discs. Made-up discs only.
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
		updatedAt: Date.now(),
		...overrides
	};
}

function renderQueue(discs: Disc[]) {
	const { body } = render(QueuePage, {
		props: { data: { discs, unmatchedFiles: [], pipelineEvents: [], vapidPublicKey: '' } }
	});
	const text = body
		.replace(/<!--[^]*?-->/g, '')
		.replace(/<[^>]+>/g, ' ')
		.replace(/\s+/g, ' ');
	return { body, text, count: (needle: string) => body.split(needle).length - 1 };
}

describe('Rip Queue hero', () => {
	it('shows a card with its own ring for each of several discs marked ripping', () => {
		const { body, text, count } = renderQueue([
			makeDisc({
				id: 1,
				title: 'First Rip',
				status: 'ripping',
				ripTitlesCompleted: 2,
				ripTitlesTotal: 4,
				updatedAt: Date.now() - 60_000
			}),
			makeDisc({
				id: 2,
				title: 'Stuck Rip',
				status: 'ripping',
				updatedAt: Date.now() - 5 * 3_600_000
			}),
			makeDisc({ id: 3, title: 'Waiting', status: 'not_started' })
		]);

		expect(count('data-testid="rip-hero-disc"')).toBe(2);
		// Newest update first: the 2-of-4 ring, then the never-updated one.
		expect(body.indexOf('First Rip')).toBeLessThan(body.indexOf('Stuck Rip'));
		expect(count('data-filled="true"')).toBe(2);
		expect(count('data-filled="false"')).toBe(2);
		expect(count('data-testid="ring-empty"')).toBe(1);
		expect(text).toContain('Ripping title 3 of 4');
		expect(text).toContain('No title progress yet');
		expect(text).toContain('⚠ No update in 5h+');
		expect(count('>Reset<')).toBeGreaterThanOrEqual(2);
	});

	it('shows the armed disc as an empty disc with its message and Cancel', () => {
		const { text, count } = renderQueue([
			makeDisc({ id: 1, title: 'Next Up', armedAt: Date.now() })
		]);

		expect(count('data-testid="rip-hero-disc"')).toBe(0);
		expect(count('data-testid="armed-hero"')).toBe(1);
		expect(count('data-testid="ring-empty"')).toBe(1);
		expect(text).toContain(
			'Armed for next rip: Next Up (movie) — waiting for the disc in the drive.'
		);
		expect(text).toContain('Cancel');
	});

	it('leaves no hero at all when nothing is ripping or armed', () => {
		const { body, text } = renderQueue([makeDisc({ id: 1, title: 'Idle' })]);

		expect(body).not.toContain('data-testid="rip-hero"');
		expect(text).toContain('Discs (1 of 1)');
		expect(text).toContain('Start ripping');
	});
});
