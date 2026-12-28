<script lang="ts">
	import { page } from '$app/state';
	import DiscArt from '$lib/components/DiscArt.svelte';

	// Same status and message SvelteKit's built-in error page shows, in the
	// app's own look.
</script>

<div class="mx-auto flex max-w-xl flex-col items-center gap-4 px-4 py-12 text-center sm:px-6">
	<DiscArt size={96} decorative />
	<h1 class="page-title">{page.status}</h1>
	<p class="text-muted">{page.error?.message}</p>
</div>
