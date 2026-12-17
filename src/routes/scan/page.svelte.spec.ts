import { page, userEvent } from 'vitest/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import ScanPage from './+page.svelte';

// Every request the page makes goes to this instead of a server - no real
// UPCitemdb/Watchmode lookups, ever.
type Handler = (url: string, body: Record<string, unknown>) => Promise<Response> | Response;
let handle: Handler;

function json(body: unknown, status = 200) {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'content-type': 'application/json' }
	});
}

async function scan(barcode: string) {
	await page.getByTestId('barcode-scanner-input').fill(barcode);
	await userEvent.keyboard('{Enter}');
}

beforeEach(() => {
	localStorage.clear();
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string, init?: RequestInit) => {
			if (url === '/api/preview') return json({ details: {} });
			return handle(url, JSON.parse(String(init?.body ?? '{}')));
		})
	);
});

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('scan page', () => {
	it('recovers from a search that never reached the server', async () => {
		let attempts = 0;
		handle = async () => {
			if (attempts++ === 0) throw new TypeError('Failed to fetch');
			return json({ results: [{ id: 1, name: 'Heat', type: 'movie', year: 1995 }] });
		};
		render(ScanPage);

		await page.getByPlaceholder('Search by title…').fill('Heat');
		await page.getByRole('button', { name: 'Search' }).click();

		await expect.element(page.getByText(/couldn't reach mediate/i)).toBeVisible();
		await expect.element(page.getByRole('button', { name: 'Search' })).toBeEnabled();

		await page.getByRole('button', { name: 'Try again' }).click();

		await expect.element(page.getByText('Heat', { exact: true })).toBeVisible();
		await expect.element(page.getByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
	});

	it('recovers from a lookup that got a non-JSON error page back', async () => {
		let attempts = 0;
		handle = async () => {
			if (attempts++ === 0) return new Response('<html>502 Bad Gateway</html>', { status: 502 });
			return json({ upcTitle: 'Heat DVD', results: [{ id: 1, name: 'Heat', type: 'movie' }] });
		};
		render(ScanPage);

		await scan('5012345678900');
		await expect.element(page.getByText(/HTTP 502/)).toBeVisible();

		await scan('5012345678900');
		await expect.element(page.getByText('Heat', { exact: true })).toBeVisible();
	});

	it('lets Add be pressed again after a failed save', async () => {
		let saves = 0;
		handle = async (url) => {
			if (url === '/api/search') return json({ results: [{ id: 1, name: 'Heat', type: 'movie' }] });
			if (saves++ === 0) throw new TypeError('Failed to fetch');
			return json({
				disc: { title: 'Heat', season: null, discNumber: null, ownership: 'owned' }
			});
		};
		render(ScanPage);
		await page.getByPlaceholder('Search by title…').fill('Heat');
		await page.getByRole('button', { name: 'Search' }).click();

		const add = page.getByRole('button', { name: 'Add', exact: true });
		await add.click();
		await expect.element(page.getByText(/couldn't reach mediate/i)).toBeVisible();
		await expect.element(add).toBeEnabled();

		await add.click();
		await expect.element(page.getByText(/added "heat" as not started/i)).toBeVisible();
	});

	it('ignores a slow earlier lookup that answers after a newer scan', async () => {
		let releaseOld!: () => void;
		handle = async (_url, body) => {
			if (body.barcode === '1111111111111') {
				await new Promise<void>((resolve) => (releaseOld = resolve));
				return json({ upcTitle: 'Old', results: [{ id: 1, name: 'Old Movie', type: 'movie' }] });
			}
			return json({ upcTitle: 'New', results: [{ id: 2, name: 'New Movie', type: 'movie' }] });
		};
		render(ScanPage);

		await scan('1111111111111');
		await scan('2222222222222');
		await expect.element(page.getByText('New Movie')).toBeVisible();

		releaseOld();
		await new Promise((resolve) => setTimeout(resolve, 100));

		await expect.element(page.getByText('Old Movie')).not.toBeInTheDocument();
		await expect.element(page.getByText('New Movie')).toBeVisible();
		await expect.element(page.getByText(/found "new"/i)).toBeVisible();
	});
});
