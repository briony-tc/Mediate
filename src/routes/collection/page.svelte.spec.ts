import { page, userEvent } from 'vitest/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { Disc } from '$lib/types';
import CollectionPage from './+page.svelte';

// Made-up discs only; every request goes to the fetch stub below.
function makeDisc(overrides: Partial<Disc> = {}): Disc {
	return {
		id: 1,
		status: 'complete',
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

// The page opens a live-update connection on mount - no server here.
class FakeEventSource {
	onmessage: ((message: MessageEvent) => void) | null = null;
	close() {}
}

const panel = () =>
	document.querySelector<HTMLDialogElement>('dialog[aria-labelledby="disc-panel-title"]')!;

let requests: { url: string; body: unknown }[];

beforeEach(() => {
	requests = [];
	vi.stubGlobal('EventSource', FakeEventSource);
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string, init?: RequestInit) => {
			requests.push({ url, body: JSON.parse(String(init?.body ?? '{}')) });
			return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
		})
	);
});

afterEach(() => {
	vi.unstubAllGlobals();
});

function renderCollection() {
	render(CollectionPage, {
		data: {
			discs: [
				makeDisc({ id: 1, title: 'Heat', year: 1995, ownership: 'wanted' }),
				makeDisc({
					id: 2,
					title: 'Harbour Lights',
					mediaType: 'tv',
					season: 2,
					discNumber: 3,
					status: 'not_started'
				})
			],
			ignoredFiles: []
		}
	});
}

describe('collection page', () => {
	it("opens a title's panel with its details, ownership and Remove", async () => {
		renderCollection();

		await page.getByRole('button', { name: /Heat/ }).click();

		const dialog = page.getByRole('dialog', { name: 'Heat' });
		await expect.element(dialog).toBeVisible();
		await expect.element(dialog.getByText('1995')).toBeVisible();
		await expect
			.element(dialog.getByRole('combobox', { name: 'Ownership for Heat' }))
			.toHaveValue('wanted');

		await dialog.getByRole('button', { name: 'Remove disc' }).click();
		await expect.element(dialog.getByText('Remove?')).toBeVisible();
		await dialog.getByRole('button', { name: 'Confirm' }).click();

		await vi.waitFor(() => expect(panel().open).toBe(false));
		expect(requests).toContainEqual({ url: '/api/remove', body: { discId: 1 } });
		await expect.element(page.getByRole('button', { name: /Heat/ })).not.toBeInTheDocument();
	});

	it('closes the panel on Escape and puts focus back on the title', async () => {
		renderCollection();
		const tile = page.getByRole('button', { name: /Harbour Lights/ });

		await tile.click();
		await expect.element(page.getByRole('dialog', { name: 'Harbour Lights' })).toBeVisible();

		await userEvent.keyboard('{Escape}');

		await vi.waitFor(() => expect(panel().open).toBe(false));
		await expect.element(tile).toHaveFocus();
	});

	it('still shows season, disc number, type, status and ownership on each tile', async () => {
		renderCollection();

		const tile = page.getByRole('button', { name: /Harbour Lights/ });
		await expect.element(tile).toHaveTextContent(/Season 2 · Disc 3/);
		await expect.element(tile).toHaveTextContent(/tv/i);
		await expect.element(tile).toHaveTextContent(/Not started/);
		await expect.element(tile).toHaveTextContent(/Owned/);
		await expect.element(page.getByRole('button', { name: /Heat/ })).toHaveTextContent(/Wanted/);
	});
});
