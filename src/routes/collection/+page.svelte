<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { DiscStore } from '$lib/stores/discs.svelte';
	import LibraryStats from '$lib/components/LibraryStats.svelte';
	import Poster from '$lib/components/Poster.svelte';
	import Sheet from '$lib/components/Sheet.svelte';
	import StatusBadge from '$lib/components/StatusBadge.svelte';
	import {
		filterDiscs,
		ownershipLabel,
		sortDiscs,
		statusCounts,
		type MediaTypeFilter,
		type OwnershipFilter,
		type SortKey,
		type StatusFilter
	} from '$lib/library';
	import type { PageData } from './$types';
	import type { Ownership } from '$lib/types';

	let { data }: { data: PageData } = $props();

	// Assigned directly (not via $state initializer) so SSR renders the real
	// list immediately instead of flashing empty before hydration - $effect
	// never runs on the server, so it alone would leave this empty for SSR.
	const discStore = new DiscStore();
	// svelte-ignore state_referenced_locally -- intentional: seeds SSR output once, the $effect below keeps it in sync afterward
	discStore.discs = data.discs;

	let sortKey = $state<SortKey>('title');
	let statusFilter = $state<StatusFilter>('all');
	let mediaTypeFilter = $state<MediaTypeFilter>('all');
	let ownershipFilter = $state<OwnershipFilter>('all');
	let searchQuery = $state('');

	let visibleDiscs = $derived(
		sortDiscs(
			filterDiscs(discStore.discs, {
				status: statusFilter,
				mediaType: mediaTypeFilter,
				ownership: ownershipFilter,
				query: searchQuery
			}),
			sortKey
		)
	);

	// The folded stats bar shows this much without opening.
	let counts = $derived(statusCounts(discStore.discs));

	// On a phone the filter/sort pickers fold under a "Filters" button so the
	// sticky search bar stays small; from sm up they're always shown.
	let filtersOpen = $state(false);
	let activeFilterCount = $derived(
		[statusFilter, mediaTypeFilter, ownershipFilter].filter((f) => f !== 'all').length
	);

	let disconnect: (() => void) | undefined;
	let ignoredOpen = $state(false);
	let unlinkOpen = $state(false);
	let unlinkQuery = $state('');

	// Only staged/complete discs actually have anything to unlink - see
	// /api/unlink's own guard for why not_started/ripping are excluded.
	let unlinkableDiscs = $derived(
		discStore.discs.filter((d) => d.status === 'staged' || d.status === 'complete')
	);
	let unlinkResults = $derived(
		unlinkableDiscs.filter((d) => d.title.toLowerCase().includes(unlinkQuery.trim().toLowerCase()))
	);

	let ignored = $state<typeof data.ignoredFiles>([]);
	// svelte-ignore state_referenced_locally -- intentional: seeds SSR output once, the $effect below keeps it in sync afterward
	ignored = data.ignoredFiles;

	// Per-ignored-file disc picker selection - bestGuessDiscId may be stale
	// (recomputed only while a file sits 'unresolved'; an 'ignored' file never
	// gets re-matched, see reconcile.ts's onFileSeen), so this only pre-fills
	// as a starting point, not a guaranteed-correct default.
	let selectedDiscId = $state<Record<number, number | undefined>>({});
	function seedSelection(files: typeof data.ignoredFiles) {
		for (const file of files) {
			if (!(file.id in selectedDiscId)) {
				selectedDiscId[file.id] = file.bestGuessDiscId ?? undefined;
			}
		}
	}
	// svelte-ignore state_referenced_locally -- intentional: seeds SSR output once, the $effect below keeps it in sync afterward
	seedSelection(data.ignoredFiles);

	// Keeps discStore in sync if `data` changes after the initial render (e.g.
	// client-side navigation revalidates load()).
	$effect(() => {
		discStore.discs = data.discs;
		ignored = data.ignoredFiles;
		seedSelection(data.ignoredFiles);
	});

	onMount(() => {
		disconnect = discStore.connect();
	});

	onDestroy(() => {
		disconnect?.();
	});

	function discTitle(id: number | null) {
		if (id === null) return `#${id}`;
		const disc = discStore.discs.find((d) => d.id === id);
		if (!disc) return `#${id}`;
		const discNum = disc.discNumber ? ` — Disc ${disc.discNumber}` : '';
		return `${disc.title}${discNum}`;
	}

	function discLabel(disc: (typeof discStore.discs)[number]) {
		const season = disc.season ? ` — Season ${disc.season}` : '';
		const discNum = disc.discNumber ? ` — Disc ${disc.discNumber}` : '';
		return `${disc.title}${season}${discNum} (${disc.mediaType})`;
	}

	function linkableDiscs() {
		return discStore.discs.filter((d) => d.status !== 'complete');
	}

	async function linkIgnored(unmatchedFileId: number, discId: number) {
		const response = await fetch('/api/link', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ unmatchedFileId, discId })
		});
		if (!response.ok) return;
		const data = await response.json();
		ignored = ignored.filter((u) => u.id !== unmatchedFileId);
		discStore.discs = discStore.discs.map((d) => (d.id === discId ? data.disc : d));
	}

	async function restoreIgnored(unmatchedFileId: number) {
		const response = await fetch('/api/unignore', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ unmatchedFileId })
		});
		if (response.ok) {
			ignored = ignored.filter((u) => u.id !== unmatchedFileId);
		}
	}

	// Inline confirm step rather than a native confirm() dialog - same pattern
	// as pendingRemoveId below, just scoped to the ignored-files list.
	let pendingDeleteId = $state<number | null>(null);

	async function deleteIgnored(unmatchedFileId: number) {
		const response = await fetch('/api/unmatched-remove', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ unmatchedFileId })
		});
		if (response.ok) {
			ignored = ignored.filter((u) => u.id !== unmatchedFileId);
		}
		pendingDeleteId = null;
	}

	// Undoes a bad /api/link match (e.g. an extras subfolder linked instead of
	// the movie's own folder) - resets the disc to not_started so the correct
	// unmatched file can be linked instead.
	async function unlinkDisc(discId: number) {
		const response = await fetch('/api/unlink', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ discId })
		});
		if (!response.ok) return;
		const data = await response.json();
		discStore.discs = discStore.discs.map((d) => (d.id === discId ? data.disc : d));
	}

	async function setOwnership(discId: number, ownership: Ownership) {
		const response = await fetch('/api/ownership', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ discId, ownership })
		});
		if (!response.ok) return;
		discStore.discs = discStore.discs.map((d) => (d.id === discId ? { ...d, ownership } : d));
	}

	// Inline confirm step rather than a native confirm() dialog - only one
	// disc's confirmation shows at a time.
	let pendingRemoveId = $state<number | null>(null);

	// The title whose details panel is open. Looked up live from discStore, so
	// a status change arriving over SSE shows in the open panel too.
	let panelOpen = $state(false);
	let panelDiscId = $state<number | null>(null);
	let panelDisc = $derived(discStore.discs.find((d) => d.id === panelDiscId));

	function openPanel(discId: number) {
		panelDiscId = discId;
		pendingRemoveId = null;
		panelOpen = true;
	}

	async function removeDisc(discId: number) {
		const response = await fetch('/api/remove', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ discId })
		});
		if (response.ok) {
			discStore.discs = discStore.discs.filter((d) => d.id !== discId);
			if (panelDiscId === discId) panelOpen = false;
		}
		pendingRemoveId = null;
	}

	function genreList(genres: string | null): string[] {
		if (!genres) return [];
		try {
			const names: unknown = JSON.parse(genres);
			return Array.isArray(names) ? names.filter((n): n is string => typeof n === 'string') : [];
		} catch {
			return [];
		}
	}

	// Remove's confirm step replaces the button that was just pressed - move
	// focus onto Confirm so a keyboard user isn't left on nothing.
	function focusOnMount(node: HTMLElement) {
		node.focus();
	}

	// "1999 · Season 2 · Disc 1" - only the parts a title has.
	function metaLine(disc: (typeof discStore.discs)[number]): string {
		return [
			disc.year,
			disc.season ? `Season ${disc.season}` : null,
			disc.discNumber ? `Disc ${disc.discNumber}` : null
		]
			.filter(Boolean)
			.join(' · ');
	}
</script>

<div class="mx-auto max-w-6xl space-y-6 px-4 py-6 sm:px-6">
	<h1 class="page-title">Collection</h1>

	<!-- Folded by default: the bar says how far along the collection is; open
	     it for every number and chart. -->
	<details class="stats-fold group rounded-2xl bg-surface shadow-soft">
		<summary
			class="flex min-h-12 cursor-pointer list-none items-center gap-3 rounded-2xl px-4 py-2 select-none"
		>
			<span class="text-sm font-bold whitespace-nowrap">
				{counts.complete} of {counts.total} complete
			</span>
			<span class="h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-raised" aria-hidden="true">
				<span
					class="block h-full rounded-full bg-[var(--ring-fill)]"
					style="width: {counts.total === 0 ? 0 : (counts.complete / counts.total) * 100}%"
				></span>
			</span>
			<svg
				viewBox="0 0 20 20"
				class="h-5 w-5 flex-none text-muted transition-transform duration-150 group-open:rotate-180 motion-reduce:transition-none"
				fill="currentColor"
				aria-hidden="true"
			>
				<path
					fill-rule="evenodd"
					d="M5.22 8.22a.75.75 0 0 1 1.06 0L10 11.94l3.72-3.72a.75.75 0 1 1 1.06 1.06l-4.25 4.25a.75.75 0 0 1-1.06 0L5.22 9.28a.75.75 0 0 1 0-1.06Z"
					clip-rule="evenodd"
				/>
			</svg>
		</summary>
		<div class="px-4 pt-2 pb-4">
			<LibraryStats discs={discStore.discs} />
		</div>
	</details>

	{#if ignored.length > 0 || unlinkableDiscs.length > 0}
		<div class="flex flex-wrap gap-2">
			{#if ignored.length > 0}
				<button class="btn btn-secondary" onclick={() => (ignoredOpen = true)}>
					Ignored files ({ignored.length})
				</button>
			{/if}
			{#if unlinkableDiscs.length > 0}
				<button class="btn btn-secondary" onclick={() => (unlinkOpen = true)}>
					Unlink a title ({unlinkableDiscs.length})
				</button>
			{/if}
		</div>
	{/if}

	<Sheet
		bind:open={ignoredOpen}
		title="Ignored files ({ignored.length})"
		labelledBy="ignored-files-title"
		wide
	>
		<p class="text-sm text-muted">
			Files the watcher couldn't match that were dismissed - e.g. a digital-only copy ignored before
			its title was added here. Link one to a title below, restore it so it shows up again under Rip
			Queue's "Needs attention", or delete it permanently.
		</p>
		<ul class="mt-4 space-y-2">
			{#each ignored as file (file.id)}
				<li class="space-y-1 rounded-2xl bg-canvas p-3">
					<p class="truncate text-sm font-medium" title={file.path}>{file.path}</p>
					<p class="text-xs text-muted uppercase">{file.tree}</p>
					{#if file.bestGuessDiscId !== null}
						<p class="text-sm">
							Best guess: {discTitle(file.bestGuessDiscId)} ({Math.round(
								(file.bestGuessScore ?? 0) * 100
							)}%)
						</p>
					{/if}
					{#if linkableDiscs().length > 0}
						<div class="flex flex-wrap items-center gap-2 pt-1">
							<select
								bind:value={selectedDiscId[file.id]}
								aria-label="Disc for {file.path}"
								class="field min-w-0 flex-1"
							>
								<option value={undefined}>Pick a disc…</option>
								{#each linkableDiscs() as disc (disc.id)}
									<option value={disc.id}>{discLabel(disc)}</option>
								{/each}
							</select>
							<button
								class="btn btn-primary"
								disabled={selectedDiscId[file.id] === undefined}
								onclick={() => linkIgnored(file.id, selectedDiscId[file.id]!)}
							>
								Link
							</button>
						</div>
					{/if}
					{#if pendingDeleteId === file.id}
						<div class="flex flex-wrap items-center gap-2 pt-1 text-sm">
							<span class="font-medium text-muted">Delete permanently?</span>
							<button class="btn btn-danger-solid btn-sm" onclick={() => deleteIgnored(file.id)}>
								Confirm
							</button>
							<button class="btn btn-quiet btn-sm" onclick={() => (pendingDeleteId = null)}>
								Cancel
							</button>
						</div>
					{:else}
						<div class="flex flex-wrap items-center gap-2 pt-1">
							<button class="btn btn-secondary btn-sm" onclick={() => restoreIgnored(file.id)}>
								Restore
							</button>
							<button class="btn btn-danger btn-sm" onclick={() => (pendingDeleteId = file.id)}>
								Delete
							</button>
						</div>
					{/if}
				</li>
			{/each}
		</ul>
	</Sheet>

	<Sheet
		bind:open={unlinkOpen}
		title="Unlink a title"
		labelledBy="unlink-title"
		wide
		onclose={() => (unlinkQuery = '')}
	>
		<p class="text-sm text-muted">
			Undoes a bad match (e.g. an extras subfolder linked instead of the movie's own folder), or
			restarts a rip you want to redo - resets the title to Not started. For a bad match, the
			wrongly-linked file goes back under Rip Queue's "Needs attention" so you can link the right
			one instead. For a TV title you're redoing from scratch, delete its old episode file(s) in
			Jellyfin first - this doesn't touch them, and a re-rip will file new episode numbers on top
			instead of replacing them.
		</p>
		<input
			type="text"
			bind:value={unlinkQuery}
			placeholder="Search titles…"
			aria-label="Search titles to unlink"
			class="field mt-3 w-full"
			onfocus={(e) => e.currentTarget.select()}
		/>
		{#if unlinkResults.length === 0}
			<p class="mt-3 text-sm text-muted">No matching titles.</p>
		{/if}
		<ul class="mt-3 space-y-2">
			{#each unlinkResults as disc (disc.id)}
				<li class="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-canvas p-3">
					<div class="min-w-0 break-words">
						<p class="font-semibold">
							{disc.title}
							{#if disc.season}<span class="font-normal text-muted">— Season {disc.season}</span
								>{/if}
							{#if disc.discNumber}<span class="font-normal text-muted"
									>— Disc {disc.discNumber}</span
								>{/if}
							{#if disc.year}<span class="font-normal text-muted">({disc.year})</span>{/if}
						</p>
						<StatusBadge status={disc.status} class="mt-1" />
					</div>
					<button class="btn btn-secondary btn-sm ml-auto" onclick={() => unlinkDisc(disc.id)}>
						Unlink
					</button>
				</li>
			{/each}
		</ul>
	</Sheet>

	<section class="space-y-3" aria-labelledby="titles-heading">
		<h2 id="titles-heading" class="section-title">
			Titles ({visibleDiscs.length} of {discStore.discs.length})
		</h2>
		{#if discStore.discs.length === 0}
			<div class="card flex flex-col items-center gap-3 py-8 text-center">
				<Poster url={null} title="" small />
				<p class="text-sm text-muted">
					No discs scanned yet. <a href="/scan" class="font-semibold underline">Scan one</a>.
				</p>
			</div>
		{:else}
			<!-- Stays at the top while scrolling the grid. -->
			<div
				class="sticky top-0 z-20 -mx-4 flex flex-wrap items-center gap-2 bg-canvas/90 px-4 py-2 backdrop-blur sm:-mx-6 sm:px-6"
				data-testid="collection-toolbar"
			>
				<input
					type="text"
					bind:value={searchQuery}
					placeholder="Search titles…"
					aria-label="Search titles"
					class="field min-w-0 flex-1 sm:min-w-48"
					onfocus={(e) => e.currentTarget.select()}
				/>
				<button
					type="button"
					class="btn btn-secondary sm:hidden"
					aria-expanded={filtersOpen}
					aria-controls="collection-filters"
					onclick={() => (filtersOpen = !filtersOpen)}
				>
					Filters{activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}
				</button>
				<div
					id="collection-filters"
					class="{filtersOpen ? 'grid' : 'hidden'} basis-full grid-cols-2 gap-2 sm:contents"
				>
					<select bind:value={statusFilter} aria-label="Status" class="field min-w-0">
						<option value="all">All statuses</option>
						<option value="not_started">Not started</option>
						<option value="ripping">Ripping</option>
						<option value="staged">Needs attention</option>
						<option value="complete">Complete</option>
					</select>
					<select bind:value={mediaTypeFilter} aria-label="Movies or TV" class="field min-w-0">
						<option value="all">Movies & TV</option>
						<option value="movie">Movies</option>
						<option value="tv">TV</option>
					</select>
					<select bind:value={ownershipFilter} aria-label="Ownership" class="field min-w-0">
						<option value="all">All ownership</option>
						<option value="owned">Owned</option>
						<option value="wanted">Wanted</option>
						<option value="digital_only">Digital only</option>
					</select>
					<select bind:value={sortKey} aria-label="Sort" class="field min-w-0">
						<option value="updated">Recently updated</option>
						<option value="title">Title (A–Z)</option>
						<option value="year">Year (newest)</option>
						<option value="status">Status</option>
					</select>
				</div>
			</div>
			{#if visibleDiscs.length === 0}
				<p class="rounded-2xl bg-raised p-4 text-sm text-muted">No discs match these filters.</p>
			{/if}
			<ul
				class="grid grid-cols-3 gap-x-3 gap-y-5 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6"
				data-testid="collection-grid"
			>
				{#each visibleDiscs as disc (disc.id)}
					<li class="tile">
						<button
							type="button"
							class="tile-button flex w-full flex-col items-stretch gap-1 rounded-xl text-left"
							aria-haspopup="dialog"
							onclick={() => openPanel(disc.id)}
						>
							<span class="relative block">
								<Poster url={disc.posterUrl} title={disc.title} />
								<StatusBadge
									status={disc.status}
									class="absolute inset-x-1.5 bottom-1.5 justify-center rounded-lg px-1.5 py-1 text-center text-[11px] leading-tight shadow-sm"
								/>
							</span>
							<span
								class="mt-1 line-clamp-2 text-[13px] leading-snug font-bold break-words sm:text-sm"
							>
								{disc.title}
							</span>
							{#if metaLine(disc)}
								<span class="text-xs leading-snug text-muted">{metaLine(disc)}</span>
							{/if}
							<span
								class="flex flex-wrap items-center gap-1 text-[11px] leading-snug font-semibold text-muted"
							>
								<span class="uppercase">{disc.mediaType}</span>
								{#if disc.ownership === 'owned'}
									<span aria-hidden="true">·</span>
									<span>{ownershipLabel.owned}</span>
								{:else}
									<span class="chip bg-own-bg px-1.5 py-0 text-[11px] text-own-fg">
										{ownershipLabel[disc.ownership]}
									</span>
								{/if}
							</span>
						</button>
					</li>
				{/each}
			</ul>
		{/if}
	</section>
</div>

<!-- One details panel, filled with whichever title was tapped. -->
<Sheet
	bind:open={panelOpen}
	title={panelDisc?.title ?? ''}
	labelledBy="disc-panel-title"
	onclose={() => (pendingRemoveId = null)}
>
	{#if panelDisc}
		{@const disc = panelDisc}
		{@const genres = genreList(disc.genres)}
		<div class="flex gap-4">
			<div class="w-28 flex-none sm:w-32">
				<Poster url={disc.posterUrl} title={disc.title} />
			</div>
			<div class="min-w-0 flex-1 space-y-3">
				<div class="flex flex-wrap gap-1.5">
					<StatusBadge status={disc.status} />
					{#if disc.ownership !== 'owned'}
						<span class="chip bg-own-bg text-own-fg">{ownershipLabel[disc.ownership]}</span>
					{/if}
				</div>
				<dl class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
					<dt class="text-muted">Type</dt>
					<dd class="uppercase">{disc.mediaType}</dd>
					{#if disc.year}
						<dt class="text-muted">Year</dt>
						<dd>{disc.year}</dd>
					{/if}
					{#if disc.season}
						<dt class="text-muted">Season</dt>
						<dd>{disc.season}</dd>
					{/if}
					{#if disc.discNumber}
						<dt class="text-muted">Disc</dt>
						<dd>{disc.discNumber}</dd>
					{/if}
					{#if genres.length > 0}
						<dt class="text-muted">Genres</dt>
						<dd class="break-words">{genres.join(', ')}</dd>
					{/if}
					{#if disc.barcodeUpc}
						<dt class="text-muted">Barcode</dt>
						<dd class="break-all">{disc.barcodeUpc}</dd>
					{/if}
					<dt class="text-muted">Added</dt>
					<dd>{new Date(disc.createdAt).toLocaleDateString()}</dd>
				</dl>
			</div>
		</div>

		<label class="mt-5 block text-sm font-semibold" for="panel-ownership">Ownership</label>
		<select
			id="panel-ownership"
			value={disc.ownership}
			onchange={(e) => setOwnership(disc.id, e.currentTarget.value as Ownership)}
			aria-label="Ownership for {disc.title}"
			class="field mt-1 w-full"
		>
			<option value="owned">Owned</option>
			<option value="wanted">Wanted</option>
			<option value="digital_only">Digital only</option>
		</select>

		<div class="mt-5 flex flex-wrap items-center gap-2">
			{#if pendingRemoveId === disc.id}
				<span class="text-sm font-medium text-muted">Remove?</span>
				<button class="btn btn-danger-solid" use:focusOnMount onclick={() => removeDisc(disc.id)}>
					Confirm
				</button>
				<button class="btn btn-quiet" onclick={() => (pendingRemoveId = null)}>Cancel</button>
			{:else}
				<button
					class="btn btn-danger"
					onclick={() => (pendingRemoveId = disc.id)}
					aria-label="Remove disc"
					title="Remove"
				>
					<svg viewBox="0 0 20 20" fill="currentColor" class="h-4 w-4" aria-hidden="true">
						<path
							fill-rule="evenodd"
							d="M8.75 1A2.75 2.75 0 0 0 6 3.75v.443c-.795.077-1.584.176-2.365.298a.75.75 0 1 0 .23 1.482l.149-.022.841 10.518A2.75 2.75 0 0 0 7.596 19h4.807a2.75 2.75 0 0 0 2.742-2.53l.841-10.52.149.023a.75.75 0 0 0 .23-1.482A41.03 41.03 0 0 0 14 4.193V3.75A2.75 2.75 0 0 0 11.25 1h-2.5ZM10 4c.84 0 1.673.025 2.5.075V3.75c0-.69-.56-1.25-1.25-1.25h-2.5c-.69 0-1.25.56-1.25 1.25v.325C8.327 4.025 9.16 4 10 4ZM8.58 7.72a.75.75 0 0 0-1.5.06l.3 7.5a.75.75 0 1 0 1.5-.06l-.3-7.5Zm4.34.06a.75.75 0 1 0-1.5-.06l-.3 7.5a.75.75 0 1 0 1.5.06l.3-7.5Z"
							clip-rule="evenodd"
						/>
					</svg>
					Remove
				</button>
			{/if}
		</div>
	{/if}
</Sheet>

<style>
	/* The summary bar is the whole control - hide the default triangle. */
	.stats-fold > summary::-webkit-details-marker {
		display: none;
	}

	/* Off-screen tiles skip layout and paint until scrolled near, which keeps
	   a 500-title grid smooth on a phone. */
	.tile {
		content-visibility: auto;
		contain-intrinsic-size: auto 260px;
		/* That also clips painting at the tile's edge - leave room for the
		   keyboard focus ring drawn just outside the button. */
		padding: 4px;
		margin: -4px;
	}
	.tile-button {
		transition: transform 90ms ease;
		touch-action: manipulation;
	}
	.tile-button:active {
		transform: scale(0.97);
	}
	.tile-button:hover :global(.poster) {
		filter: brightness(1.04);
	}
	@media (prefers-reduced-motion: reduce) {
		.tile-button:active {
			transform: none;
			opacity: 0.85;
		}
	}
</style>
