import { describe, expect, it } from 'vitest';
import { render } from 'svelte/server';
import DiscArt from './DiscArt.svelte';

// Rendered on the server (no browser needed) - enough to count what's drawn.
function draw(props: { completed?: number | null; total?: number | null }) {
	const { body } = render(DiscArt, { props });
	return {
		segments: body.match(/class="segment/g)?.length ?? 0,
		filled: body.match(/data-filled="true"/g)?.length ?? 0,
		emptyRing: body.includes('data-testid="ring-empty"'),
		body
	};
}

describe('DiscArt.svelte', () => {
	it('draws one empty segment per title at 0 of N', () => {
		const ring = draw({ completed: 0, total: 6 });

		expect(ring.segments).toBe(6);
		expect(ring.filled).toBe(0);
		expect(ring.body).toContain('aria-label="0 of 6 titles ripped"');
	});

	it('fills two of four segments at 2 of 4', () => {
		const ring = draw({ completed: 2, total: 4 });

		expect(ring.segments).toBe(4);
		expect(ring.filled).toBe(2);
		expect(ring.body).toContain('aria-label="2 of 4 titles ripped"');
	});

	it('draws a plain empty ring before the first progress update', () => {
		const ring = draw({ completed: null, total: null });

		expect(ring.segments).toBe(0);
		expect(ring.emptyRing).toBe(true);
		expect(ring.body).toContain('aria-label="No title progress yet"');
	});

	it('says nothing to screen readers when only decoration (empty states, error page)', () => {
		const { body } = render(DiscArt, { props: { decorative: true } });

		expect(body).toContain('aria-hidden="true"');
		expect(body).not.toContain('aria-label=');
		expect(body).not.toContain('role="img"');
	});
});
