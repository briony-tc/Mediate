<script lang="ts">
	// A title's cover. Lazy-loaded (the collection can be several hundred
	// titles); a missing or dead poster URL becomes a plain styled cover with
	// the title on it instead of a broken-image icon.
	let {
		url,
		title,
		small = false,
		class: extra = ''
	}: { url: string | null; title: string; small?: boolean; class?: string } = $props();

	let failedUrl = $state<string | null>(null);
	let showImage = $derived(!!url && failedUrl !== url);
</script>

<div
	class="poster relative overflow-hidden bg-raised {small
		? 'h-15 w-10 flex-none rounded-md'
		: 'aspect-[2/3] w-full rounded-xl'} {extra}"
>
	{#if showImage}
		<img
			src={url}
			alt=""
			loading="lazy"
			decoding="async"
			width={small ? 40 : 200}
			height={small ? 60 : 300}
			class="h-full w-full object-cover"
			onerror={() => (failedUrl = url)}
		/>
	{:else}
		<div
			class="flex h-full w-full flex-col items-center justify-center gap-2 bg-gradient-to-b from-tint to-raised p-2 text-center"
			aria-hidden="true"
			data-testid="poster-placeholder"
		>
			<svg viewBox="0 0 24 24" class={small ? 'h-5 w-5' : 'h-8 w-8'}>
				<circle cx="12" cy="12" r="10" fill="var(--disc-body)" />
				<circle cx="12" cy="12" r="3.6" fill="var(--disc-hub)" />
				<circle cx="12" cy="12" r="1.6" fill="var(--disc-hole)" />
			</svg>
			{#if !small}
				<span
					class="line-clamp-4 text-xs leading-snug font-bold break-words text-slate dark:text-ink"
					>{title}</span
				>
			{/if}
		</div>
	{/if}
</div>
