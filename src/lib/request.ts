// Client-side request helpers for the scan page.

/**
 * A request that never produced a usable reply - the network dropped, or the
 * server (or a proxy in front of it) answered with something that isn't JSON,
 * e.g. an HTML 502 page. `message` is plain enough to show as-is.
 */
export class RequestError extends Error {}

/**
 * POSTs a JSON body and reads the JSON reply. Error replies the API itself
 * sends (`{ error }` with a 4xx/5xx status) come back normally for the caller
 * to inspect, same as before - only failures with no readable reply throw,
 * and always as a RequestError, so callers have one thing to catch.
 */
export async function postJson(url: string, body: unknown, fetchImpl: typeof fetch = fetch) {
	let response: Response;
	try {
		response = await fetchImpl(url, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(body)
		});
	} catch {
		throw new RequestError("Couldn't reach Mediate - check your connection, then try again.");
	}

	let data;
	try {
		data = await response.json();
	} catch {
		throw new RequestError(
			`Mediate sent back an unexpected reply (HTTP ${response.status}) - try again in a moment.`
		);
	}
	return { response, data };
}

/** The message to show for a caught error, without leaking internals. */
export function failureMessage(error: unknown, fallback: string) {
	return error instanceof RequestError ? error.message : fallback;
}

/**
 * Lets only the most recent of several overlapping requests update the page.
 *
 * `start()` begins a new generation (a new scan or search) and returns a
 * check that stays true only until the next `start()`. `current()` returns
 * the same kind of check for the generation already in progress, without
 * superseding it - for follow-up work (e.g. confirming a result) that belongs
 * to the current list but must not clobber a newer scan's results.
 */
export function latestOnly() {
	let latest = 0;
	const checkFor = (generation: number) => () => generation === latest;
	return {
		start: () => checkFor(++latest),
		current: () => checkFor(latest)
	};
}
