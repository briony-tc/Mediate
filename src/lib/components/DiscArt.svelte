<script lang="ts">
	import { ringLabel, ringSegments } from '$lib/ripRing';

	// The app icon's disc, drawn with a progress ring round the edge: one
	// segment per title, filled as titles finish. total null (no update yet,
	// or armed and waiting) draws the ring empty. decorative: just the
	// picture (empty states, error page), hidden from screen readers rather
	// than announced as "No title progress yet".
	let {
		completed = null,
		total = null,
		size = 160,
		spinning = false,
		decorative = false
	}: {
		completed?: number | null;
		total?: number | null;
		size?: number;
		spinning?: boolean;
		decorative?: boolean;
	} = $props();

	let segments = $derived(ringSegments(completed, total));

	// One of the two light "shine" wedges from the icon, as an annular sector.
	function wedge(inner: number, outer: number, from: number, to: number): string {
		const point = (r: number, deg: number) => {
			const rad = ((deg - 90) * Math.PI) / 180;
			return `${(100 + r * Math.cos(rad)).toFixed(2)} ${(100 + r * Math.sin(rad)).toFixed(2)}`;
		};
		return `M ${point(outer, from)} A ${outer} ${outer} 0 0 1 ${point(outer, to)} L ${point(inner, to)} A ${inner} ${inner} 0 0 0 ${point(inner, from)} Z`;
	}
</script>

<svg
	viewBox="0 0 200 200"
	width={size}
	height={size}
	role={decorative ? undefined : 'img'}
	aria-label={decorative ? undefined : ringLabel(completed, total)}
	aria-hidden={decorative ? 'true' : undefined}
	class="disc-art flex-none"
	data-testid="disc-art"
>
	{#if segments.length === 0}
		<circle
			cx="100"
			cy="100"
			r="92"
			fill="none"
			stroke="var(--ring-empty)"
			stroke-width="12"
			data-testid="ring-empty"
		/>
	{:else}
		{#each segments as segment (segment.index)}
			<circle
				cx="100"
				cy="100"
				r="92"
				fill="none"
				stroke={segment.filled ? 'var(--ring-fill)' : 'var(--ring-empty)'}
				stroke-width="12"
				pathLength="360"
				stroke-dasharray="{segment.length} 360"
				transform="rotate({segment.start - 90} 100 100)"
				class="segment"
				data-filled={segment.filled}
			/>
		{/each}
	{/if}
	<g class="disc" class:spinning>
		<circle cx="100" cy="100" r="78" fill="var(--disc-body)" />
		<path d={wedge(36, 72, 300, 330)} fill="var(--disc-shine)" opacity="0.9" />
		<path d={wedge(36, 72, 120, 150)} fill="var(--disc-shine)" opacity="0.9" />
		<circle cx="100" cy="100" r="30" fill="var(--disc-hub)" />
		<circle cx="100" cy="100" r="19" fill="none" stroke="var(--coral)" stroke-width="6" />
		<circle cx="100" cy="100" r="13" fill="var(--disc-hole)" />
	</g>
</svg>

<style>
	.segment {
		transition: stroke 300ms ease;
	}
	.disc {
		transform-box: fill-box;
		transform-origin: center;
	}
	.spinning {
		animation: disc-spin 6s linear infinite;
	}
	@keyframes disc-spin {
		to {
			transform: rotate(360deg);
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.spinning {
			animation: none;
		}
		.segment {
			transition: none;
		}
	}
</style>
