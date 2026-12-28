<script lang="ts">
	import { statusClass, statusLabel } from '$lib/library';
	import type { DiscStatus } from '$lib/types';

	// Every status gets its own shape as well as its own colour and label,
	// so they stay distinct for anyone who can't tell the colours apart.
	let { status, class: extra = '' }: { status: DiscStatus; class?: string } = $props();
</script>

<span class="chip {statusClass[status]} {extra}" data-status={status}>
	<svg
		viewBox="0 0 16 16"
		class="h-3.5 w-3.5 flex-none"
		fill="none"
		stroke="currentColor"
		stroke-width="2"
		stroke-linecap="round"
		stroke-linejoin="round"
		aria-hidden="true"
	>
		{#if status === 'not_started'}
			<circle cx="8" cy="8" r="5.5" />
		{:else if status === 'ripping'}
			<circle cx="8" cy="8" r="5.5" />
			<circle cx="8" cy="8" r="1.5" fill="currentColor" stroke="none" />
		{:else if status === 'staged'}
			<path d="M8 2.2 14.2 13H1.8Z" />
			<path d="M8 6.5v2.8" />
			<circle cx="8" cy="11.2" r="0.4" fill="currentColor" />
		{:else}
			<path d="m3 8.5 3.2 3L13 4.5" />
		{/if}
	</svg>
	{statusLabel[status]}
</span>
