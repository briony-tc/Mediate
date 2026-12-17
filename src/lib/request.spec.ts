import { describe, expect, it, vi } from 'vitest';
import { RequestError, failureMessage, latestOnly, postJson } from './request';

describe('postJson', () => {
	it('returns the response and parsed JSON, including API error replies', async () => {
		const fetchImpl = vi.fn(
			async () => new Response(JSON.stringify({ error: 'Barcode is required.' }), { status: 400 })
		);

		const { response, data } = await postJson('/api/scan', { barcode: '' }, fetchImpl);

		expect(response.status).toBe(400);
		expect(data).toEqual({ error: 'Barcode is required.' });
		expect(fetchImpl).toHaveBeenCalledWith('/api/scan', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ barcode: '' })
		});
	});

	it('turns a network failure into a RequestError with a plain message', async () => {
		const fetchImpl = vi.fn(async () => {
			throw new TypeError('Failed to fetch');
		});

		const error = await postJson('/api/scan', {}, fetchImpl).catch((e) => e);

		expect(error).toBeInstanceOf(RequestError);
		expect(error.message).toMatch(/couldn't reach mediate/i);
	});

	it('turns a non-JSON reply (e.g. a proxy error page) into a RequestError', async () => {
		const fetchImpl = vi.fn(
			async () => new Response('<html>502 Bad Gateway</html>', { status: 502 })
		);

		const error = await postJson('/api/search', {}, fetchImpl).catch((e) => e);

		expect(error).toBeInstanceOf(RequestError);
		expect(error.message).toContain('HTTP 502');
	});

	it('recovers on the next call after a failure', async () => {
		const fetchImpl = vi
			.fn<typeof fetch>()
			.mockRejectedValueOnce(new TypeError('Failed to fetch'))
			.mockResolvedValueOnce(new Response(JSON.stringify({ results: [] })));

		await expect(postJson('/api/search', {}, fetchImpl)).rejects.toBeInstanceOf(RequestError);
		const { response, data } = await postJson('/api/search', {}, fetchImpl);

		expect(response.ok).toBe(true);
		expect(data).toEqual({ results: [] });
	});
});

describe('failureMessage', () => {
	it('shows a RequestError message but hides anything else behind the fallback', () => {
		expect(failureMessage(new RequestError('Offline.'), 'Lookup failed.')).toBe('Offline.');
		expect(failureMessage(new TypeError("reading 'title'"), 'Lookup failed.')).toBe(
			'Lookup failed.'
		);
	});
});

describe('latestOnly', () => {
	it('marks an earlier request stale once a newer one starts', () => {
		const lookups = latestOnly();
		const first = lookups.start();
		expect(first()).toBe(true);

		const second = lookups.start();
		expect(first()).toBe(false);
		expect(second()).toBe(true);
	});

	it('ignores a slow earlier response that lands after a newer one', async () => {
		const lookups = latestOnly();
		let shown: string | null = null;
		let releaseSlow!: () => void;
		const slowReply = new Promise<void>((resolve) => (releaseSlow = resolve));

		async function lookup(barcode: string, reply: Promise<void>) {
			const isCurrent = lookups.start();
			await reply;
			if (!isCurrent()) return;
			shown = barcode;
		}

		const slow = lookup('111', slowReply);
		await lookup('222', Promise.resolve());
		releaseSlow();
		await slow;

		expect(shown).toBe('222');
	});

	it('current() follows the generation in progress without superseding it', () => {
		const lookups = latestOnly();
		const scan = lookups.start();
		const confirm = lookups.current();

		expect(scan()).toBe(true);
		expect(confirm()).toBe(true);

		lookups.start();
		expect(confirm()).toBe(false);
	});
});
