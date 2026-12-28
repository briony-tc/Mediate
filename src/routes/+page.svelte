<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { DiscStore, formatProgressLine } from '$lib/stores/discs.svelte';
	import DiscArt from '$lib/components/DiscArt.svelte';
	import Poster from '$lib/components/Poster.svelte';
	import StatusBadge from '$lib/components/StatusBadge.svelte';
	import { ripHeroes } from '$lib/ripRing';
	import {
		filterDiscs,
		formatStaleDuration,
		isStaleRip,
		ownershipLabel,
		pipelineEventLabel,
		sortDiscs,
		type MediaTypeFilter,
		type SortKey,
		type StatusFilter
	} from '$lib/library';
	import type { PageData } from './$types';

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
	let searchQuery = $state('');

	let visibleDiscs = $derived(
		sortDiscs(
			filterDiscs(discStore.discs, {
				status: statusFilter,
				mediaType: mediaTypeFilter,
				query: searchQuery
			}),
			sortKey
		)
	);
	// Shown big at the top: whatever is ripping now, and the armed disc
	// waiting for the drive. Their progress, warnings, Reset/Remove and
	// Cancel live up there rather than in the list below.
	let heroes = $derived(ripHeroes(discStore.discs));
	let unmatched = $state<typeof data.unmatchedFiles>([]);
	// svelte-ignore state_referenced_locally -- intentional: seeds SSR output once, the $effect below keeps it in sync afterward
	unmatched = data.unmatchedFiles;
	let pipelineEvents = $state<typeof data.pipelineEvents>([]);
	// svelte-ignore state_referenced_locally -- intentional: seeds SSR output once, the $effect below keeps it in sync afterward
	pipelineEvents = data.pipelineEvents;
	// Ticks once a minute so isStaleRip(disc, now) below stays current without
	// needing a page reload - staleness is purely a wall-clock comparison, not
	// something an SSE event would ever announce on its own.
	let now = $state(Date.now());

	let disconnect: (() => void) | undefined;
	// Per-unmatched-file disc picker selection - defaults to the auto-guess,
	// but a flat staging folder name can't always tell which season a rip
	// belongs to (e.g. multiple seasons share the same show title), so the
	// user can pick a different candidate than the guess.
	let selectedDiscId = $state<Record<number, number | undefined>>({});
	function seedSelection(files: typeof data.unmatchedFiles) {
		for (const file of files) {
			if (!(file.id in selectedDiscId)) {
				selectedDiscId[file.id] = file.bestGuessDiscId ?? undefined;
			}
		}
	}
	// svelte-ignore state_referenced_locally -- intentional: seeds SSR output once, the $effect below keeps it in sync afterward
	seedSelection(data.unmatchedFiles);

	// Keeps both in sync if `data` changes after the initial render (e.g.
	// client-side navigation revalidates load()).
	$effect(() => {
		discStore.discs = data.discs;
		unmatched = data.unmatchedFiles;
		pipelineEvents = data.pipelineEvents;
		seedSelection(data.unmatchedFiles);
	});

	let pushSupported = $state(false);
	let pushEnabled = $state(false);

	// VAPID keys arrive base64url-encoded; the Push API wants raw bytes.
	function urlBase64ToUint8Array(base64: string): Uint8Array {
		const padding = '='.repeat((4 - (base64.length % 4)) % 4);
		const raw = atob((base64 + padding).replace(/-/g, '+').replace(/_/g, '/'));
		return Uint8Array.from(raw, (char) => char.charCodeAt(0));
	}

	async function enablePush() {
		const permission = await Notification.requestPermission();
		if (permission !== 'granted') return;

		const registration = await navigator.serviceWorker.ready;
		const subscription = await registration.pushManager.subscribe({
			userVisibleOnly: true,
			applicationServerKey: urlBase64ToUint8Array(data.vapidPublicKey) as BufferSource
		});

		await fetch('/api/push/subscribe', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(subscription)
		});
		pushEnabled = true;
	}

	let staleTickInterval: ReturnType<typeof setInterval> | undefined;

	onMount(() => {
		disconnect = discStore.connect();
		staleTickInterval = setInterval(() => (now = Date.now()), 60_000);

		if ('serviceWorker' in navigator && 'PushManager' in window) {
			pushSupported = true;
			navigator.serviceWorker.ready
				.then((registration) => registration.pushManager.getSubscription())
				.then((subscription) => {
					pushEnabled = subscription !== null;
				});
		}
	});

	onDestroy(() => {
		disconnect?.();
		clearInterval(staleTickInterval);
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

	/**
	 * TV episode numbering (see promoteToJellyfin) continues from whatever's
	 * already filed for the season, so ripping out of disc order produces
	 * wrong episode numbers - this is what keeps "Start ripping" hidden for a
	 * later disc until every earlier disc of the same title/season reaches
	 * 'complete'. A UI-level guard only (not enforced by /api/arm itself), so
	 * it's not foolproof against multiple tabs/clients, but it's enough to
	 * stop the mistake happening by accident in normal use.
	 */
	function earlierDiscIncomplete(disc: (typeof discStore.discs)[number]): boolean {
		if (disc.discNumber === null || disc.discNumber <= 1) return false;
		return discStore.discs.some(
			(d) =>
				d.id !== disc.id &&
				d.watchmodeId === disc.watchmodeId &&
				d.season === disc.season &&
				d.discNumber !== null &&
				d.discNumber < disc.discNumber! &&
				d.status !== 'complete'
		);
	}

	function linkableDiscs() {
		return discStore.discs.filter((d) => d.status !== 'complete');
	}

	let linkErrors = $state<Record<number, string>>({});

	async function link(unmatchedFileId: number, discId: number) {
		const response = await fetch('/api/link', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ unmatchedFileId, discId })
		});
		const data = await response.json().catch(() => null);
		linkErrors = {
			...linkErrors,
			[unmatchedFileId]: response.ok ? '' : (data?.error ?? "That didn't work. Try again.")
		};
		if (!response.ok) return;
		unmatched = unmatched.filter((u) => u.id !== unmatchedFileId);
		discStore.discs = discStore.discs.map((d) => (d.id === discId ? data.disc : d));
	}

	// Arming is a same-tab user action, not an async filesystem event, so - like
	// link/ignore/removeDisc below - it patches local state directly from the
	// fetch response rather than waiting on an SSE round-trip.
	async function arm(discId: number) {
		const response = await fetch('/api/arm', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ discId })
		});
		if (!response.ok) return;
		const now = Date.now();
		discStore.discs = discStore.discs.map((d) => ({
			...d,
			armedAt: d.id === discId ? now : null
		}));
	}

	async function unarm(discId: number) {
		const response = await fetch('/api/unarm', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ discId })
		});
		if (!response.ok) return;
		discStore.discs = discStore.discs.map((d) => (d.id === discId ? { ...d, armedAt: null } : d));
	}

	async function ignore(unmatchedFileId: number) {
		const response = await fetch('/api/ignore', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ unmatchedFileId })
		});
		if (response.ok) {
			unmatched = unmatched.filter((u) => u.id !== unmatchedFileId);
		}
	}

	// Separate pending/error state from pendingRemoveId below - resetting and
	// removing are different destructive actions that can't both be pending
	// for the same disc at once, but keeping them as distinct state avoids
	// any temptation to overload one id for two different meanings.
	let pendingResetId = $state<number | null>(null);
	let resetErrors = $state<Record<number, string>>({});

	async function resetDisc(discId: number) {
		const response = await fetch('/api/unlink', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ discId })
		});
		const data = await response.json();
		if (!response.ok) {
			// Left open (not cleared) so the 409 safety-check message stays
			// visible instead of silently reverting to the normal action row.
			resetErrors = { ...resetErrors, [discId]: data.error };
			return;
		}
		discStore.discs = discStore.discs.map((d) => (d.id === discId ? data.disc : d));
		pendingResetId = null;
		delete resetErrors[discId];
	}

	async function dismissPipelineEvent(id: number) {
		const response = await fetch('/api/pipeline-event-dismiss', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ pipelineEventId: id })
		});
		if (response.ok) {
			pipelineEvents = pipelineEvents.filter((e) => e.id !== id);
		}
	}

	// Inline confirm step rather than a native confirm() dialog - only one
	// disc's confirmation shows at a time.
	let pendingRemoveId = $state<number | null>(null);

	async function removeDisc(discId: number) {
		const response = await fetch('/api/remove', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ discId })
		});
		if (response.ok) {
			discStore.discs = discStore.discs.filter((d) => d.id !== discId);
		}
		pendingRemoveId = null;
	}
</script>

{#snippet titleLine(disc: (typeof discStore.discs)[number])}
	{disc.title}
	{#if disc.season}<span class="font-normal text-muted">— Season {disc.season}</span>{/if}
	{#if disc.year}<span class="font-normal text-muted">({disc.year})</span>{/if}
	{#if disc.discNumber}<span class="font-normal text-muted">— Disc {disc.discNumber}</span>{/if}
{/snippet}

{#snippet trashIcon()}
	<svg viewBox="0 0 20 20" fill="currentColor" class="h-4 w-4" aria-hidden="true">
		<path
			fill-rule="evenodd"
			d="M8.75 1A2.75 2.75 0 0 0 6 3.75v.443c-.795.077-1.584.176-2.365.298a.75.75 0 1 0 .23 1.482l.149-.022.841 10.518A2.75 2.75 0 0 0 7.596 19h4.807a2.75 2.75 0 0 0 2.742-2.53l.841-10.52.149.023a.75.75 0 0 0 .23-1.482A41.03 41.03 0 0 0 14 4.193V3.75A2.75 2.75 0 0 0 11.25 1h-2.5ZM10 4c.84 0 1.673.025 2.5.075V3.75c0-.69-.56-1.25-1.25-1.25h-2.5c-.69 0-1.25.56-1.25 1.25v.325C8.327 4.025 9.16 4 10 4ZM8.58 7.72a.75.75 0 0 0-1.5.06l.3 7.5a.75.75 0 1 0 1.5-.06l-.3-7.5Zm4.34.06a.75.75 0 1 0-1.5-.06l-.3 7.5a.75.75 0 1 0 1.5.06l.3-7.5Z"
			clip-rule="evenodd"
		/>
	</svg>
{/snippet}

<!-- Inline confirm steps, shared by the ripping card at the top and the list. -->
{#snippet removeConfirm(disc: (typeof discStore.discs)[number])}
	<div class="flex flex-wrap items-center gap-2 text-sm">
		<span class="font-medium text-muted">Remove?</span>
		<button class="btn btn-danger-solid btn-sm" onclick={() => removeDisc(disc.id)}>
			Confirm
		</button>
		<button class="btn btn-quiet btn-sm" onclick={() => (pendingRemoveId = null)}>Cancel</button>
	</div>
{/snippet}

{#snippet resetConfirm(disc: (typeof discStore.discs)[number])}
	<div class="flex max-w-md flex-col gap-2 rounded-xl bg-raised p-3 text-sm">
		<span class="text-muted">
			{#if disc.status === 'ripping'}
				Only do this if the rip is actually stuck - if it's genuinely still ripping, this will be
				refused.
			{:else if disc.status === 'staged'}
				The ripped file itself is untouched - you'll just lose rip-progress tracking and can
				re-match it later.
			{:else if disc.mediaType === 'tv'}
				This won't touch the filed episode(s) - if you're redoing this disc, delete its old episode
				file(s) in Jellyfin first, or the re-rip will file as new duplicate episode numbers instead
				of replacing them.
			{:else}
				The filed movie file is untouched - re-ripping will safely overwrite it at the same
				filename.
			{/if}
		</span>
		{#if resetErrors[disc.id]}
			<span class="text-xs font-medium text-danger" role="alert">{resetErrors[disc.id]}</span>
		{/if}
		<div class="flex flex-wrap items-center gap-2">
			<button class="btn btn-danger-solid btn-sm" onclick={() => resetDisc(disc.id)}>
				Confirm reset
			</button>
			<button
				class="btn btn-quiet btn-sm"
				onclick={() => {
					pendingResetId = null;
					delete resetErrors[disc.id];
				}}
			>
				Cancel
			</button>
		</div>
	</div>
{/snippet}

<div class="mx-auto max-w-3xl space-y-8 px-4 py-6 sm:px-6">
	<div class="flex flex-wrap items-center justify-between gap-3">
		<h1 class="page-title">Rip Queue</h1>
		{#if pushSupported && !pushEnabled}
			<button class="btn btn-secondary" onclick={enablePush}>Enable notifications</button>
		{/if}
	</div>

	<!-- The hero: only here while something is ripping or armed, so an idle
	     queue starts straight with its lists. -->
	{#if heroes.ripping.length > 0 || heroes.armed}
		<section class="space-y-3" aria-label="Ripping now" data-testid="rip-hero">
			{#each heroes.ripping as disc, i (disc.id)}
				{@const stale = isStaleRip(disc, now)}
				{@const log = discStore.progressLog[disc.id] ?? []}
				<article
					class="card flex gap-4 sm:gap-6 {i === 0
						? 'flex-col items-center p-5 sm:flex-row sm:p-6'
						: 'items-start'}"
					data-testid="rip-hero-disc"
				>
					<DiscArt
						completed={disc.ripTitlesCompleted}
						total={disc.ripTitlesTotal}
						size={i === 0 ? 168 : 88}
						spinning={!stale}
					/>
					<div class="w-full min-w-0 flex-1 space-y-3">
						<div class="flex items-start gap-3">
							<Poster small url={disc.posterUrl} title={disc.title} />
							<div class="min-w-0 flex-1 break-words">
								<p class="font-bold {i === 0 ? 'text-xl leading-tight' : ''}">
									{@render titleLine(disc)}
								</p>
								<p class="text-xs text-muted uppercase">{disc.mediaType}</p>
								<div class="mt-1.5 flex flex-wrap gap-1.5">
									<StatusBadge status={disc.status} />
									{#if disc.ownership !== 'owned'}
										<span class="chip bg-own-bg text-own-fg">{ownershipLabel[disc.ownership]}</span>
									{/if}
									{#if stale}
										<span
											class="chip bg-st-warn-bg text-st-warn-fg"
											title="No progress update in a while - a single long title can legitimately take hours, but if the disc looks stuck, Reset lets you start over."
										>
											⚠ No update in {formatStaleDuration(now - disc.updatedAt)}
										</span>
									{/if}
								</div>
							</div>
						</div>

						{#if log.length > 0}
							<div class="space-y-0.5" aria-live="polite">
								{#each log as line, j (j)}
									<p
										class={j === log.length - 1
											? 'text-base font-bold text-st-rip-fg'
											: 'text-xs text-muted'}
									>
										{line}
									</p>
								{/each}
							</div>
						{:else if disc.ripTitlesTotal}
							<p class="text-base font-bold text-st-rip-fg">
								{formatProgressLine(disc.ripTitlesCompleted ?? 0, disc.ripTitlesTotal)}
							</p>
						{:else}
							<p class="text-sm text-muted">No title progress yet</p>
						{/if}

						{#if pendingRemoveId === disc.id}
							{@render removeConfirm(disc)}
						{:else if pendingResetId === disc.id}
							{@render resetConfirm(disc)}
						{:else}
							<div class="flex items-center gap-2">
								<button class="btn btn-secondary btn-sm" onclick={() => (pendingResetId = disc.id)}>
									Reset
								</button>
								<button
									class="btn btn-danger btn-icon btn-sm"
									onclick={() => (pendingRemoveId = disc.id)}
									aria-label="Remove disc"
									title="Remove"
								>
									{@render trashIcon()}
								</button>
							</div>
						{/if}
					</div>
				</article>
			{/each}

			{#if heroes.armed}
				{@const armed = heroes.armed}
				<article
					class="card flex items-center gap-4 sm:gap-6 {heroes.ripping.length === 0
						? 'flex-col p-5 sm:flex-row sm:p-6'
						: ''}"
					data-testid="armed-hero"
				>
					<DiscArt size={heroes.ripping.length === 0 ? 168 : 88} decorative />
					<div class="w-full min-w-0 flex-1 space-y-3">
						<p class="text-sm break-words">
							<span class="font-bold">Armed for next rip:</span>
							{discLabel(armed)} — waiting for the disc in the drive.
						</p>
						<button class="btn btn-quiet btn-sm" onclick={() => unarm(armed.id)}>Cancel</button>
					</div>
				</article>
			{/if}
		</section>
	{/if}

	{#if pipelineEvents.length > 0}
		<section class="space-y-3">
			<h2 class="section-title">Recent issues ({pipelineEvents.length})</h2>
			<ul class="space-y-2">
				{#each pipelineEvents as event (event.id)}
					{@const heldBack = unmatched.find((u) => u.video && event.message.includes(u.path))}
					<li class="flex gap-3 rounded-2xl bg-danger-soft p-4">
						<svg
							viewBox="0 0 20 20"
							class="mt-0.5 h-5 w-5 flex-none text-danger"
							fill="currentColor"
							aria-hidden="true"
						>
							<path
								fill-rule="evenodd"
								d="M8.485 2.495c.673-1.167 2.357-1.167 3.03 0l6.28 10.875c.673 1.167-.17 2.625-1.516 2.625H3.72c-1.347 0-2.189-1.458-1.515-2.625L8.485 2.495ZM10 5a.75.75 0 0 1 .75.75v3.5a.75.75 0 0 1-1.5 0v-3.5A.75.75 0 0 1 10 5Zm0 9a1 1 0 1 0 0-2 1 1 0 0 0 0 2Z"
								clip-rule="evenodd"
							/>
						</svg>
						<div class="min-w-0 flex-1 break-words">
							<p class="text-sm font-bold">{pipelineEventLabel[event.kind]}</p>
							<p class="mt-0.5 text-sm">{event.message}</p>
							<p class="mt-1 text-xs text-muted">
								{new Date(event.createdAt).toLocaleString()}
							</p>
							<div class="mt-2 flex flex-wrap gap-2">
								{#if heldBack}
									<a href={heldBack.href} class="btn btn-primary btn-sm">Watch and sort</a>
								{/if}
								<button
									class="btn btn-secondary btn-sm"
									onclick={() => dismissPipelineEvent(event.id)}
								>
									Dismiss
								</button>
							</div>
						</div>
					</li>
				{/each}
			</ul>
		</section>
	{/if}

	{#if unmatched.length > 0}
		<section class="space-y-3">
			<h2 class="section-title">Needs attention ({unmatched.length})</h2>
			<ul class="space-y-2">
				{#each unmatched as file (file.id)}
					<li class="card space-y-1">
						<p class="truncate text-sm font-medium" title={file.path}>{file.path}</p>
						<p class="text-xs text-muted uppercase">{file.tree}</p>
						{#if file.bestGuessDiscId !== null}
							<p class="text-sm">
								Best guess: {discTitle(file.bestGuessDiscId)} ({Math.round(
									(file.bestGuessScore ?? 0) * 100
								)}%)
							</p>
						{/if}
						<!-- Link and Ignore on one row; the picker takes what's left. -->
						<div class="flex flex-wrap items-center gap-2 pt-1">
							<a href={file.href} class="btn btn-secondary">
								{file.video ? 'Watch and sort' : 'Open'}
							</a>
							<!-- A disc is linked to a whole rip folder, never to one file in it. -->
							{#if !file.video && linkableDiscs().length > 0}
								<select
									bind:value={selectedDiscId[file.id]}
									aria-label="Disc for {file.path}"
									class="field min-w-0 flex-1 basis-full sm:basis-0"
								>
									<option value={undefined}>Pick a disc…</option>
									{#each linkableDiscs() as disc (disc.id)}
										<option value={disc.id}>{discLabel(disc)}</option>
									{/each}
								</select>
								<button
									class="btn btn-primary"
									disabled={selectedDiscId[file.id] === undefined}
									onclick={() => link(file.id, selectedDiscId[file.id]!)}
								>
									Link
								</button>
							{/if}
							<button class="btn btn-quiet" onclick={() => ignore(file.id)}>Ignore</button>
						</div>
						<p class="text-sm text-danger empty:hidden" role="alert">{linkErrors[file.id]}</p>
					</li>
				{/each}
			</ul>
		</section>
	{/if}

	<section class="space-y-3">
		<h2 class="section-title">Discs ({visibleDiscs.length} of {discStore.discs.length})</h2>
		{#if discStore.discs.length === 0}
			<div class="card flex flex-col items-center gap-3 py-8 text-center">
				<DiscArt size={72} decorative />
				<p class="text-sm text-muted">
					No discs scanned yet. <a href="/scan" class="font-semibold underline">Scan one</a>.
				</p>
			</div>
		{:else}
			<div class="flex flex-wrap items-center gap-2">
				<input
					type="text"
					bind:value={searchQuery}
					placeholder="Search titles…"
					aria-label="Search titles"
					class="field min-w-0 flex-1 basis-full sm:basis-0"
					onfocus={(e) => e.currentTarget.select()}
				/>
				<select
					bind:value={statusFilter}
					aria-label="Status"
					class="field min-w-0 flex-1 sm:flex-none"
				>
					<option value="all">All statuses</option>
					<option value="not_started">Not started</option>
					<option value="ripping">Ripping</option>
					<option value="staged">Needs attention</option>
					<option value="complete">Complete</option>
				</select>
				<select
					bind:value={mediaTypeFilter}
					aria-label="Movies or TV"
					class="field min-w-0 flex-1 sm:flex-none"
				>
					<option value="all">Movies & TV</option>
					<option value="movie">Movies</option>
					<option value="tv">TV</option>
				</select>
				<select bind:value={sortKey} aria-label="Sort" class="field min-w-0 flex-1 sm:flex-none">
					<option value="updated">Recently updated</option>
					<option value="title">Title (A–Z)</option>
					<option value="year">Year (newest)</option>
					<option value="status">Status</option>
				</select>
			</div>
			{#if visibleDiscs.length === 0}
				<p class="rounded-2xl bg-raised p-4 text-sm text-muted">No discs match these filters.</p>
			{/if}
			<ul class="space-y-2">
				{#each visibleDiscs as disc (disc.id)}
					<!-- Wraps the controls under the title once both don't fit
					     side by side (phones), instead of squeezing the title. -->
					<li
						class="list-row flex flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl bg-surface p-3 shadow-soft"
					>
						<div class="flex min-w-48 flex-1 items-start gap-3">
							<Poster small url={disc.posterUrl} title={disc.title} />
							<div class="min-w-0 flex-1 break-words">
								<p class="font-semibold">{@render titleLine(disc)}</p>
								<p class="text-xs text-muted uppercase">{disc.mediaType}</p>
								<div class="mt-1.5 flex flex-wrap gap-1.5">
									<StatusBadge status={disc.status} />
									{#if disc.ownership !== 'owned'}
										<span class="chip bg-own-bg text-own-fg">{ownershipLabel[disc.ownership]}</span>
									{/if}
								</div>
								<!-- A rip that finished while this page was open keeps its
								     progress messages here once it leaves the top card. -->
								{#if disc.status !== 'ripping' && discStore.progressLog[disc.id]?.length}
									<div class="mt-1.5 max-w-xs space-y-0.5 rounded-xl bg-st-rip-bg px-2.5 py-1.5">
										{#each discStore.progressLog[disc.id] as line, i (i)}
											<p
												class="text-xs {i === discStore.progressLog[disc.id].length - 1
													? 'font-semibold text-st-rip-fg'
													: 'text-muted'}"
											>
												{line}
											</p>
										{/each}
									</div>
								{/if}
							</div>
						</div>
						{#if disc.status === 'ripping'}
							<!-- Progress, the stale warning, Reset and Remove for a ripping
							     disc are in its card at the top of the page. -->
						{:else if pendingRemoveId === disc.id}
							<div class="ml-auto">{@render removeConfirm(disc)}</div>
						{:else if pendingResetId === disc.id}
							<div class="ml-auto">{@render resetConfirm(disc)}</div>
						{:else}
							<div class="ml-auto flex items-center gap-2">
								{#if disc.armedAt !== null}
									<span class="chip bg-st-rip-bg text-st-rip-fg">Armed</span>
								{:else if disc.status === 'not_started'}
									{#if earlierDiscIncomplete(disc)}
										<span
											class="text-xs font-medium text-st-warn-fg"
											title="Ripping out of order can leave TV episode numbering wrong - finish the earlier disc of this title first."
										>
											⚠ Disc {disc.discNumber! - 1}+ not complete yet
										</span>
									{:else}
										<button class="btn btn-primary btn-sm" onclick={() => arm(disc.id)}>
											Start ripping
										</button>
									{/if}
								{/if}
								{#if disc.status === 'staged' || disc.status === 'complete'}
									<button
										class="btn btn-secondary btn-sm"
										onclick={() => (pendingResetId = disc.id)}
									>
										Reset
									</button>
								{/if}
								<button
									class="btn btn-danger btn-icon btn-sm"
									onclick={() => (pendingRemoveId = disc.id)}
									aria-label="Remove disc"
									title="Remove"
								>
									{@render trashIcon()}
								</button>
							</div>
						{/if}
					</li>
				{/each}
			</ul>
		{/if}
	</section>
</div>

<style>
	/* Lets the browser skip laying out rows that are far off screen - the
	   queue can hold a few hundred discs. */
	.list-row {
		content-visibility: auto;
		contain-intrinsic-size: auto 96px;
	}
</style>
