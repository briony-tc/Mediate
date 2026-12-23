<script lang="ts">
	import { onMount } from 'svelte';
	import BarcodeScanner from '$lib/components/BarcodeScanner.svelte';
	import CameraScanner from '$lib/components/CameraScanner.svelte';
	import { sessionEntriesToCsv, type ScanSessionEntry } from '$lib/csv';
	import { failureMessage, latestOnly, postJson } from '$lib/request';
	import type { Ownership } from '$lib/types';

	const SESSION_STORAGE_KEY = 'mediate:scan-session';

	type Candidate = { id: number; name: string; type: string; year?: number; imdbId?: string };

	let status = $state<'idle' | 'loading' | 'error'>('idle');
	let message = $state('Scan a barcode to get started.');
	let candidates = $state<Candidate[]>([]);
	// Poster previews cost one Watchmode API call per candidate - fetched
	// eagerly for the whole result list so covers just appear, at the cost
	// of burning through the API quota faster than fetching on demand would.
	let previewUrls = $state<Record<number, string | null>>({});
	let previewLoading = $state<Record<number, boolean>>({});
	let currentBarcode = $state<string | null>(null);
	let rawLookupTitle = $state<string | null>(null);
	let manualQuery = $state('');
	let focusSignal = $state(0);

	// Whatever just failed, ready to run again from a "Try again" button -
	// set alongside status 'error', cleared as soon as anything new starts.
	let retryAction = $state<(() => void) | null>(null);

	// A new scan can start while an older lookup is still in flight (the
	// scanner isn't blocked by 'loading'), and the older one can answer last -
	// only the newest scan/search may touch the result list or the message.
	const lookups = latestOnly();

	// TV shows are barcoded/tracked per season, but Watchmode search only
	// returns the series - ask for a season number before confirming one.
	let pendingCandidate = $state<Candidate | null>(null);
	// bind:value on a type="number" input yields a number (or undefined when
	// empty), not a string - don't treat this like a text input's value.
	let seasonInput = $state<number | undefined>(undefined);

	// Set when /api/confirm 409s on a title/season that's already tracked -
	// offers the option to add this as another disc of that same title
	// (e.g. a 2-disc DVD, or a season split across discs) instead of just
	// treating it as a duplicate.
	let discConflict = $state<{ candidate: Candidate; season: number | null } | null>(null);
	let discNumberInput = $state<number | undefined>(2);

	// How many discs to create in one go for a given candidate, e.g. "this is
	// a 3-disc set" - keyed by candidate id so the value survives from the
	// result row into the TV season prompt for the same candidate. Left
	// blank/1 for the (overwhelmingly common) single-disc case.
	let discCountInputs = $state<Record<number, number | undefined>>({});

	// Lets a specific disc number be given on the very first add attempt, not
	// just via the reactive discConflict retry below. Needed because that
	// retry only ever appears when the *first* attempt 409s - and it only
	// 409s when there's exactly one existing, not-yet-numbered disc for this
	// title/season to conflict with. Once every existing disc already has an
	// explicit number (e.g. discs 1/2/3/5 already added one at a time, no gap
	// left null), a plain add for "one more disc" never conflicts - it just
	// silently creates another discNumber-less row instead of ever offering a
	// way to say "this is disc 4". Keyed by candidate id, same as discCountInputs.
	let discNumberInputs = $state<Record<number, number | undefined>>({});

	// Ownership to record for a given candidate - 'owned' by default, since a
	// barcode scan or manual add is usually a physical disc in hand. Switch to
	// 'wanted' for a wishlist entry with no disc yet, or 'digital_only' for
	// content already acquired (e.g. from the internet) but never physically
	// owned. Keyed by candidate id, same pattern as discCountInputs.
	let ownershipInputs = $state<Record<number, Ownership>>({});

	// Tracks every successful add from the *current* result list, so a single
	// search (e.g. "Toy Story") can add several matching discs one at a time
	// without the list disappearing after the first - it only clears when a
	// new scan or search starts (see handleScan/handleManualSearch).
	let addedEntries = $state<{ id: number; season: number | null }[]>([]);

	// Opt-in session logging - when on, every confirmed candidate (new disc or
	// already-tracked dupe) is logged to sessionEntries regardless of outcome,
	// so a whole scanning session can be exported as a CSV report showing which
	// titles are new to your collection vs. already owned. Persisted to
	// localStorage (not a DB table - this is a client-side scratch log, not
	// data the server needs to know about) specifically so a page refresh -
	// needed occasionally to recover from an unrelated stuck-focus state -
	// doesn't wipe out a real scanning session's worth of logged discs.
	let sessionLoggingEnabled = $state(false);
	let sessionEntries = $state<ScanSessionEntry[]>([]);

	onMount(() => {
		const stored = localStorage.getItem(SESSION_STORAGE_KEY);
		if (!stored) return;
		try {
			const parsed = JSON.parse(stored) as { enabled?: boolean; entries?: ScanSessionEntry[] };
			sessionLoggingEnabled = parsed.enabled ?? false;
			sessionEntries = parsed.entries ?? [];
		} catch {
			// Malformed/foreign localStorage value - ignore and start fresh
			// rather than crash the page over a scratch log.
		}
	});

	$effect(() => {
		localStorage.setItem(
			SESSION_STORAGE_KEY,
			JSON.stringify({ enabled: sessionLoggingEnabled, entries: sessionEntries })
		);
	});

	function logSessionEntries(
		discs: {
			title: string;
			year: number | null;
			mediaType: string;
			season: number | null;
			discNumber: number | null;
			genres: string | null;
			barcodeUpc: string | null;
		}[],
		alreadyOwned: boolean
	) {
		if (!sessionLoggingEnabled) return;
		sessionEntries = [
			...sessionEntries,
			...discs.map((d) => ({
				title: d.title,
				year: d.year,
				mediaType: d.mediaType === 'tv' ? ('tv' as const) : ('movie' as const),
				season: d.season,
				discNumber: d.discNumber,
				genres: d.genres,
				barcodeUpc: d.barcodeUpc,
				alreadyOwned
			}))
		];
	}

	function downloadSessionCsv() {
		const csv = sessionEntriesToCsv(sessionEntries);
		const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
		const url = URL.createObjectURL(blob);
		const link = document.createElement('a');
		link.href = url;
		link.download = `scan-session-${new Date().toISOString().slice(0, 10)}.csv`;
		link.click();
		URL.revokeObjectURL(url);
	}

	function clearSession() {
		sessionEntries = [];
	}

	function isTv(candidate: Candidate) {
		return candidate.type !== 'movie' && candidate.type !== 'short_film';
	}

	function isAdded(id: number, season: number | null) {
		return addedEntries.some((e) => e.id === id && e.season === season);
	}

	function addedSeasonsFor(id: number): number[] {
		return addedEntries
			.filter((e) => e.id === id && e.season !== null)
			.map((e) => e.season as number)
			.sort((a, b) => a - b);
	}

	function guessSeasonNumber(title: string | null): number | null {
		if (!title) return null;
		const match = title.match(/(?:season|series)\s*0*(\d+)/i);
		return match ? Number(match[1]) : null;
	}

	function resetFlow() {
		candidates = [];
		currentBarcode = null;
		rawLookupTitle = null;
		manualQuery = '';
		pendingCandidate = null;
		seasonInput = undefined;
		discConflict = null;
		discNumberInput = 2;
		discCountInputs = {};
		discNumberInputs = {};
		ownershipInputs = {};
		previewUrls = {};
		previewLoading = {};
		addedEntries = [];
		// Drops anything still in flight, so Reset also gets you out of a
		// lookup that's taking forever.
		lookups.start();
		status = 'idle';
		retryAction = null;
		message = 'Scan a barcode to get started.';
		focusSignal += 1;
	}

	function fail(text: string, retry: () => void) {
		status = 'error';
		message = text;
		retryAction = retry;
	}

	function retry() {
		const action = retryAction;
		retryAction = null;
		action?.();
	}

	function imdbUrl(imdbId: string) {
		return `https://www.imdb.com/title/${imdbId}/`;
	}

	async function loadPreview(candidate: Candidate) {
		if (candidate.id in previewUrls || previewLoading[candidate.id]) return;
		previewLoading = { ...previewLoading, [candidate.id]: true };

		// A cover is a nice-to-have: any failure just means "No cover
		// available", never an error that gets in the way of adding.
		let posterUrl: string | null = null;
		try {
			const { response, data } = await postJson('/api/preview', { watchmodeId: candidate.id });
			posterUrl = response.ok ? (data.details?.posterUrl ?? null) : null;
		} catch {
			posterUrl = null;
		}
		previewUrls = { ...previewUrls, [candidate.id]: posterUrl };
		previewLoading = { ...previewLoading, [candidate.id]: false };
	}

	// The URL itself can be dead even when the lookup succeeded.
	function previewFailed(candidateId: number) {
		previewUrls = { ...previewUrls, [candidateId]: null };
	}

	function loadPreviews(list: Candidate[]) {
		for (const candidate of list) {
			loadPreview(candidate);
		}
	}

	async function handleScan(barcode: string) {
		const isCurrent = lookups.start();
		status = 'loading';
		retryAction = null;
		message = `Looking up ${barcode}…`;
		currentBarcode = barcode;
		rawLookupTitle = null;
		candidates = [];
		pendingCandidate = null;
		// Without this, a leftover "is this another disc of the same title?"
		// panel from a previous scan's 409 stays on screen and hides the new
		// results, even though this scan's own candidates did come back
		// correctly - looks exactly like "scanning did nothing".
		discConflict = null;
		addedEntries = [];

		let reply;
		try {
			reply = await postJson('/api/scan', { barcode });
		} catch (error) {
			if (isCurrent()) fail(failureMessage(error, 'Lookup failed.'), () => handleScan(barcode));
			return;
		}
		if (!isCurrent()) return;
		const { response, data } = reply;

		if (!response.ok) {
			fail(data.error ?? 'Lookup failed.', () => handleScan(barcode));
			return;
		}

		rawLookupTitle = data.upcTitle;
		candidates = data.results;
		loadPreviews(candidates);
		status = 'idle';

		if (data.upcUnavailable) {
			message = `Barcode lookup is temporarily unavailable (rate limit reached). Search for the title manually above.`;
		} else if (data.upcTitle === null) {
			message = `No product found for barcode ${barcode}. Search for the title manually above.`;
		} else if (data.results.length === 0) {
			message = `Found "${data.upcTitle}" but no matching title. Search manually above.`;
			manualQuery = data.upcTitle;
		} else {
			message = `Found "${data.upcTitle}" — pick the correct match:`;
		}
	}

	function handleCameraScan(barcode: string) {
		// Reopening the camera on the same disc while its lookup is still
		// running shouldn't start the same lookup over again.
		if (status === 'loading' && barcode === currentBarcode) return;
		// Back to the hidden scanner input, as after any other scan, so a USB
		// scanner keeps working alongside the camera.
		focusSignal += 1;
		handleScan(barcode);
	}

	function handleManualSearch(event: SubmitEvent) {
		event.preventDefault();
		if (!manualQuery.trim()) return;
		runSearch(manualQuery);
	}

	async function runSearch(query: string) {
		const isCurrent = lookups.start();
		status = 'loading';
		retryAction = null;
		message = `Searching for "${query}"…`;
		currentBarcode = null;
		rawLookupTitle = query;
		pendingCandidate = null;
		discConflict = null;
		addedEntries = [];

		let reply;
		try {
			reply = await postJson('/api/search', { query });
		} catch (error) {
			if (!isCurrent()) return;
			fail(failureMessage(error, 'Search failed.'), () => runSearch(query));
			focusSignal += 1;
			return;
		}
		if (!isCurrent()) return;
		const { response, data } = reply;

		if (!response.ok) {
			fail(data.error ?? 'Search failed.', () => runSearch(query));
			// A completed search (even a failed one) hands focus back to the
			// hidden scanner input - otherwise the next physical barcode scan's
			// keystrokes keep landing in this text box instead, indefinitely,
			// since nothing else naturally returns focus here until a page
			// refresh.
			focusSignal += 1;
			return;
		}

		candidates = data.results;
		loadPreviews(candidates);
		status = 'idle';
		message = candidates.length === 0 ? 'No matches found.' : 'Pick the correct match:';
		focusSignal += 1;
	}

	function selectCandidate(candidate: Candidate) {
		if (isTv(candidate)) {
			pendingCandidate = candidate;
			seasonInput = guessSeasonNumber(rawLookupTitle) ?? undefined;
			return;
		}
		confirmCandidate(
			candidate,
			null,
			null,
			discCountInputs[candidate.id],
			ownershipInputs[candidate.id]
		);
	}

	function confirmPendingSeason() {
		if (!pendingCandidate) return;
		confirmCandidate(
			pendingCandidate,
			seasonInput ?? null,
			discNumberInputs[pendingCandidate.id] ?? null,
			discCountInputs[pendingCandidate.id],
			ownershipInputs[pendingCandidate.id]
		);
	}

	// Clears just the in-progress season prompt after an add, leaving the
	// result list (and any other candidates in it) visible - resetFlow()
	// (which wipes the list) only runs for a brand new scan or search.
	function clearPendingAdd() {
		pendingCandidate = null;
		seasonInput = undefined;
		focusSignal += 1;
	}

	async function confirmCandidate(
		candidate: Candidate,
		season: number | null,
		discNumber: number | null = null,
		discCount: number | undefined = undefined,
		ownership: Ownership | undefined = undefined
	) {
		// Belongs to the result list on screen now - if a new scan replaces
		// that list while this is in flight, the add still happened (and is
		// still logged) but mustn't overwrite the new scan's results/message.
		const isCurrent = lookups.current();
		status = 'loading';
		retryAction = null;
		const again = () => confirmCandidate(candidate, season, discNumber, discCount, ownership);

		let reply;
		try {
			reply = await postJson('/api/confirm', {
				watchmodeId: candidate.id,
				barcode: currentBarcode,
				rawLookupTitle,
				season,
				discNumber,
				discCount: discCount && discCount > 1 ? discCount : undefined,
				ownership
			});
		} catch (error) {
			if (isCurrent()) fail(failureMessage(error, 'Could not save this title.'), again);
			return;
		}
		const { response, data } = reply;

		if (response.status === 409 && data.disc) {
			logSessionEntries([data.disc], true);
			if (!isCurrent()) return;
			status = 'idle';
			// Whether this was a plain add (discNumber null, conflicting with an
			// existing not-yet-numbered disc) or a specific number that turned out
			// to already exist, land in the same retry state either way - a wrong
			// guess shouldn't be a dead end, just a reason to try a different
			// number without losing your place.
			message =
				discNumber !== null
					? `Disc ${discNumber} of "${candidate.name}"${season ? ` season ${season}` : ''} is already tracked - try a different disc number.`
					: `"${candidate.name}"${season ? ` season ${season}` : ''} is already tracked.`;
			discConflict = { candidate, season };
			discNumberInput = discNumber !== null ? discNumber + 1 : 2;
			clearPendingAdd();
			return;
		}

		if (!response.ok) {
			if (isCurrent()) fail(data.error ?? 'Could not save this title.', again);
			return;
		}

		const createdDiscs: {
			title: string;
			year: number | null;
			mediaType: string;
			season: number | null;
			discNumber: number | null;
			genres: string | null;
			barcodeUpc: string | null;
		}[] = data.discs ?? [data.disc];
		logSessionEntries(createdDiscs, false);
		if (!isCurrent()) return;

		const ownershipSuffix =
			data.disc.ownership && data.disc.ownership !== 'owned'
				? ` (${data.disc.ownership === 'wanted' ? 'wanted' : 'digital only'})`
				: '';
		if (createdDiscs.length > 1) {
			const seasonLabel = season ? ` season ${season}` : '';
			message = `Added "${createdDiscs[0].title}"${seasonLabel} as ${createdDiscs.length} discs (Not started)${ownershipSuffix}.`;
		} else {
			const discLabel = data.disc.discNumber ? ` (disc ${data.disc.discNumber})` : '';
			message = `Added "${data.disc.title}"${data.disc.season ? ` season ${data.disc.season}` : ''}${discLabel} as Not started${ownershipSuffix}.`;
		}
		status = 'idle';
		addedEntries = [...addedEntries, { id: candidate.id, season }];
		discConflict = null;
		discCountInputs = { ...discCountInputs, [candidate.id]: undefined };
		ownershipInputs = { ...ownershipInputs, [candidate.id]: 'owned' };
		clearPendingAdd();
	}

	function confirmAdditionalDisc() {
		if (!discConflict) return;
		confirmCandidate(discConflict.candidate, discConflict.season, discNumberInput ?? 2);
	}

	function dismissDiscConflict() {
		discConflict = null;
	}
</script>

<BarcodeScanner onScan={handleScan} {focusSignal} />

<div class="mx-auto max-w-xl space-y-5 px-4 py-6 sm:px-6">
	<div class="space-y-1">
		<h1 class="page-title">Scan a disc</h1>
		<p class="text-sm text-muted">Point the scanner at the barcode — this page is listening.</p>
	</div>

	<CameraScanner onScan={handleCameraScan} />

	<label
		class="flex min-h-11 cursor-pointer items-center gap-3 rounded-2xl bg-surface px-4 py-2 text-sm text-muted shadow-soft"
	>
		<input type="checkbox" class="h-5 w-5 flex-none" bind:checked={sessionLoggingEnabled} />
		Log this session for CSV export (e.g. cataloging a batch of discs)
	</label>

	{#if sessionLoggingEnabled && sessionEntries.length > 0}
		<div class="card flex flex-wrap items-center gap-2 text-sm">
			<span class="font-semibold">
				{sessionEntries.length} disc{sessionEntries.length === 1 ? '' : 's'} logged
			</span>
			<button type="button" class="btn btn-secondary ml-auto" onclick={downloadSessionCsv}>
				Download CSV
			</button>
			<button type="button" class="btn btn-quiet" onclick={clearSession}>Clear</button>
		</div>
	{/if}

	<form class="flex gap-2" onsubmit={handleManualSearch}>
		<input
			type="text"
			bind:value={manualQuery}
			placeholder="Search by title…"
			aria-label="Search by title"
			class="field min-w-0 flex-1 text-base"
			onfocus={(e) => e.currentTarget.select()}
		/>
		<button
			type="submit"
			class="btn btn-secondary"
			disabled={status === 'loading' || !manualQuery.trim()}
		>
			Search
		</button>
	</form>

	<!-- On a phone the message gets the full width, buttons underneath. -->
	<div class="flex flex-wrap items-center gap-2">
		<p
			class="flex min-w-0 flex-1 basis-full items-start gap-2 rounded-2xl p-3 text-sm sm:basis-0 {status ===
			'error'
				? 'bg-danger-soft'
				: status === 'loading'
					? 'bg-st-rip-bg text-st-rip-fg'
					: 'bg-raised'}"
			role="status"
		>
			{#if status === 'loading'}
				<svg
					viewBox="0 0 20 20"
					class="spinner mt-px h-4 w-4 flex-none"
					fill="none"
					stroke="currentColor"
					stroke-width="2.5"
					aria-hidden="true"
				>
					<circle cx="10" cy="10" r="7" opacity="0.25" />
					<path d="M17 10a7 7 0 0 0-7-7" stroke-linecap="round" />
				</svg>
			{:else if status === 'error'}
				<svg
					viewBox="0 0 20 20"
					class="mt-px h-4 w-4 flex-none text-danger"
					fill="currentColor"
					aria-hidden="true"
				>
					<path
						fill-rule="evenodd"
						d="M8.485 2.495c.673-1.167 2.357-1.167 3.03 0l6.28 10.875c.673 1.167-.17 2.625-1.516 2.625H3.72c-1.347 0-2.189-1.458-1.515-2.625L8.485 2.495ZM10 5a.75.75 0 0 1 .75.75v3.5a.75.75 0 0 1-1.5 0v-3.5A.75.75 0 0 1 10 5Zm0 9a1 1 0 1 0 0-2 1 1 0 0 0 0 2Z"
						clip-rule="evenodd"
					/>
				</svg>
			{/if}
			<span class="min-w-0 break-words">{message}</span>
		</p>
		<div class="ml-auto flex gap-2">
			{#if status === 'error' && retryAction}
				<button type="button" class="btn btn-secondary" onclick={retry}>Try again</button>
			{/if}
			<button type="button" class="btn btn-quiet" onclick={resetFlow}>Reset</button>
		</div>
	</div>

	{#if pendingCandidate}
		<div class="card space-y-3">
			<p class="text-sm">
				Which season is this? <span class="font-bold">{pendingCandidate.name}</span>
			</p>
			<!-- Two columns on a phone (season/discs, disc #/ownership,
			     Add/Cancel), one wrapping row from sm up. -->
			<div class="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
				<input
					type="number"
					min="1"
					bind:value={seasonInput}
					placeholder="Season number"
					aria-label="Season number"
					class="field w-full sm:w-32"
				/>
				<input
					type="number"
					min="1"
					bind:value={discCountInputs[pendingCandidate.id]}
					placeholder="Discs (1)"
					aria-label="Number of discs"
					class="field w-full sm:w-28"
				/>
				<input
					type="number"
					min="1"
					bind:value={discNumberInputs[pendingCandidate.id]}
					placeholder="Disc # (optional)"
					aria-label="Disc number"
					title="Only needed if this season already has other discs tracked - e.g. adding disc 4 of a set where 1-3 are already here."
					class="field w-full sm:w-36"
				/>
				<select
					value={ownershipInputs[pendingCandidate.id] ?? 'owned'}
					onchange={(e) =>
						(ownershipInputs = {
							...ownershipInputs,
							[pendingCandidate!.id]: e.currentTarget.value as Ownership
						})}
					aria-label="Ownership"
					class="field w-full sm:w-auto"
				>
					<option value="owned">Owned</option>
					<option value="wanted">Wanted</option>
					<option value="digital_only">Digital only</option>
				</select>
				<button
					class="btn btn-primary"
					onclick={confirmPendingSeason}
					disabled={status === 'loading'}
				>
					Add
				</button>
				<button class="btn btn-quiet" onclick={() => (pendingCandidate = null)}>Cancel</button>
			</div>
		</div>
	{:else if discConflict}
		<div class="card space-y-3">
			<p class="text-sm">
				Is this another disc of the same title? <span class="font-bold"
					>{discConflict.candidate.name}</span
				>
			</p>
			<div class="flex flex-wrap gap-2">
				<input
					type="number"
					min="2"
					bind:value={discNumberInput}
					placeholder="Disc number"
					aria-label="Disc number"
					class="field w-32"
				/>
				<button
					class="btn btn-primary"
					onclick={confirmAdditionalDisc}
					disabled={status === 'loading' || !discNumberInput}
				>
					Add
				</button>
				<button class="btn btn-quiet" onclick={dismissDiscConflict}>Dismiss</button>
			</div>
		</div>
	{:else if candidates.length > 0}
		<ul class="space-y-3">
			{#each candidates as candidate (candidate.id)}
				<li class="card">
					<div class="flex items-start gap-3">
						{#if previewUrls[candidate.id]}
							<img
								src={previewUrls[candidate.id]}
								alt="Cover art for {candidate.name}"
								class="h-24 w-16 flex-none rounded-lg object-cover"
								onerror={() => previewFailed(candidate.id)}
							/>
						{:else if previewLoading[candidate.id]}
							<div class="h-24 w-16 flex-none rounded-lg bg-raised motion-safe:animate-pulse"></div>
						{/if}
						<div class="min-w-0 flex-1 break-words">
							<span class="font-bold">{candidate.name}</span>
							{#if candidate.year}<span class="text-muted"> ({candidate.year})</span>{/if}
							<span class="block text-xs text-muted uppercase">{candidate.type}</span>
						</div>
					</div>
					<div class="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 text-xs">
						{#if candidate.imdbId}
							<a
								href={imdbUrl(candidate.imdbId)}
								target="_blank"
								rel="noopener noreferrer"
								class="font-semibold underline max-sm:inline-flex max-sm:min-h-11 max-sm:items-center"
							>
								View on IMDb
							</a>
						{/if}
						{#if candidate.id in previewUrls && previewUrls[candidate.id] === null}
							<span class="text-muted">No cover available</span>
						{/if}
						{#if isTv(candidate) && addedSeasonsFor(candidate.id).length > 0}
							<span class="text-muted">
								Added: season{addedSeasonsFor(candidate.id).length > 1 ? 's' : ''}
								{addedSeasonsFor(candidate.id).join(', ')}
							</span>
						{/if}
						{#if !isTv(candidate) && isAdded(candidate.id, null)}
							<span class="chip ml-auto bg-st-done-bg py-1.5 text-sm text-st-done-fg">
								Added ✓
							</span>
						{:else}
							<!-- Kept together so they wrap as one group under the links. -->
							<div class="ml-auto flex items-center gap-2">
								<select
									value={ownershipInputs[candidate.id] ?? 'owned'}
									onchange={(e) =>
										(ownershipInputs = {
											...ownershipInputs,
											[candidate.id]: e.currentTarget.value as Ownership
										})}
									aria-label="Ownership for {candidate.name}"
									class="field"
								>
									<option value="owned">Owned</option>
									<option value="wanted">Wanted</option>
									<option value="digital_only">Digital only</option>
								</select>
								<input
									type="number"
									min="1"
									bind:value={discCountInputs[candidate.id]}
									placeholder="1"
									aria-label="Number of discs for {candidate.name}"
									title="Number of discs (leave blank for 1)"
									class="field w-16"
								/>
								<button
									class="btn btn-primary"
									onclick={() => selectCandidate(candidate)}
									disabled={status === 'loading'}
								>
									Add
								</button>
							</div>
						{/if}
					</div>
				</li>
			{/each}
		</ul>
	{/if}
</div>

<style>
	.spinner {
		animation: spin 0.9s linear infinite;
	}
	@keyframes spin {
		to {
			transform: rotate(360deg);
		}
	}
	@media (prefers-reduced-motion: reduce) {
		/* The tinted box and the "Looking up…" text still say it's busy. */
		.spinner {
			animation: none;
		}
	}
</style>
