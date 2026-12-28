<script lang="ts">
	import { onMount } from 'svelte';
	import { page } from '$app/state';
	import './layout.css';
	import favicon from '$lib/assets/favicon.png';
	import { initTheme, isDark, toggleTheme } from '$lib/theme';

	let { children } = $props();

	const webTabs = [
		{ href: '/', label: 'Rip Queue' },
		{ href: '/collection', label: 'Collection' },
		{ href: '/scan', label: 'Scan' },
		{ href: '/files', label: 'Files' }
	];
	const tabs = [
		{ href: '/', label: 'Queue' },
		{ href: '/collection', label: 'Collection' },
		{ href: '/scan', label: 'Scan' },
		{ href: '/files', label: 'Files' }
	];
	let pathname = $derived(page.url.pathname);

	// The inline script in app.html already set the class before first
	// paint (avoiding a flash) - this just brings Svelte's own state in
	// sync with it so the button's icon matches on mount.
	let dark = $state(false);
	onMount(() => {
		const syncTheme = () => {
			initTheme();
			dark = isDark();
		};
		syncTheme();
		// The phone can switch while the app is open (e.g. at sunset).
		const system = matchMedia('(prefers-color-scheme: dark)');
		system.addEventListener('change', syncTheme);

		// Push notifications (see enablePush() on the rip queue page) depend on
		// this being registered first - SvelteKit builds src/service-worker.ts
		// but never registers it for you.
		if ('serviceWorker' in navigator) {
			navigator.serviceWorker.register('/service-worker.js');
		}

		return () => system.removeEventListener('change', syncTheme);
	});
</script>

<svelte:head>
	<title>Mediate</title>
	<link rel="icon" href={favicon} />
</svelte:head>

<nav class="px-4 pt-3 pb-1 sm:px-6">
	<div class="mx-auto flex max-w-6xl items-center gap-2">
		<!-- The app icon - skipped on a phone-sized browser tab, where the
		     links need the room. -->
		<img
			src="/icons/icon-192.png"
			alt=""
			width="32"
			height="32"
			class="hidden h-8 w-8 flex-none sm:block standalone:block"
		/>
		<!-- Web only - the installed app gets the same destinations as a
		     bottom icon tab bar instead (below), so this whole group is redundant
		     there. -->
		<div class="flex min-w-0 items-center gap-1 standalone:hidden">
			{#each webTabs as tab (tab.href)}
				{@const active = pathname === tab.href}
				<a
					href={tab.href}
					class="inline-flex min-h-10 items-center rounded-full px-3 text-sm font-semibold whitespace-nowrap transition-colors duration-100 max-sm:min-h-11 max-sm:px-2.5 {active
						? 'bg-slate text-on-slate'
						: 'text-ink hover:bg-raised active:bg-raised-hover'}"
					aria-current={active ? 'page' : undefined}
				>
					{tab.label}
				</a>
			{/each}
		</div>
		<span class="hidden text-lg font-extrabold tracking-tight standalone:inline">Mediate</span>
		<!-- Web only - the installed app follows the phone (see $lib/theme.ts). -->
		<button
			type="button"
			class="btn btn-quiet btn-icon ml-auto standalone:hidden"
			onclick={() => (dark = toggleTheme())}
			aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'}
			title={dark ? 'Switch to light mode' : 'Switch to dark mode'}
		>
			{#if dark}
				<svg viewBox="0 0 20 20" fill="currentColor" class="h-5 w-5">
					<path
						d="M10 2a.75.75 0 0 1 .75.75v1.5a.75.75 0 0 1-1.5 0v-1.5A.75.75 0 0 1 10 2ZM10 15a.75.75 0 0 1 .75.75v1.5a.75.75 0 0 1-1.5 0v-1.5A.75.75 0 0 1 10 15ZM10 7a3 3 0 1 0 0 6 3 3 0 0 0 0-6ZM15.657 5.404a.75.75 0 1 0-1.06-1.06l-1.061 1.06a.75.75 0 0 0 1.06 1.06l1.06-1.06ZM6.464 14.596a.75.75 0 1 0-1.06-1.06l-1.061 1.06a.75.75 0 0 0 1.06 1.061l1.06-1.06ZM18 10a.75.75 0 0 1-.75.75h-1.5a.75.75 0 0 1 0-1.5h1.5A.75.75 0 0 1 18 10ZM5 10a.75.75 0 0 1-.75.75h-1.5a.75.75 0 0 1 0-1.5h1.5A.75.75 0 0 1 5 10ZM14.596 15.657a.75.75 0 0 0 1.06-1.06l-1.06-1.061a.75.75 0 1 0-1.06 1.06l1.06 1.06ZM5.404 6.464a.75.75 0 0 0 1.06-1.06l-1.06-1.061a.75.75 0 1 0-1.061 1.06l1.06 1.06Z"
					/>
				</svg>
			{:else}
				<svg viewBox="0 0 20 20" fill="currentColor" class="h-5 w-5">
					<path
						fill-rule="evenodd"
						d="M17.293 13.293A8 8 0 0 1 6.707 2.707a8.001 8.001 0 1 0 10.586 10.586Z"
						clip-rule="evenodd"
					/>
				</svg>
			{/if}
		</button>
	</div>
</nav>

<div class="standalone:pb-24">
	{@render children()}
</div>

<!-- App only - see the standalone custom variant in layout.css. Fixed to the
     bottom so it reads as a real tab bar rather than part of the page; the
     div above keeps it from covering the last bit of scrolled content. -->
<nav
	class="fixed inset-x-0 bottom-0 z-30 hidden bg-surface/95 px-2 pt-1.5 shadow-[0_-1px_12px_rgb(0_0_0/0.08)] backdrop-blur standalone:flex"
	style="padding-bottom: calc(0.375rem + env(safe-area-inset-bottom))"
>
	{#each tabs as tab (tab.href)}
		{@const active = pathname === tab.href}
		<a
			href={tab.href}
			class="group flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 text-xs font-semibold {active
				? 'text-ink'
				: 'text-muted'}"
			aria-current={active ? 'page' : undefined}
		>
			<span
				class="flex h-8 w-16 items-center justify-center rounded-full transition-colors duration-150 {active
					? 'bg-slate text-on-slate'
					: 'group-active:bg-raised-hover'}"
			>
				{#if tab.href === '/'}
					<svg
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="1.75"
						stroke-linecap="round"
						stroke-linejoin="round"
						class="h-6 w-6"
					>
						<line x1="4" y1="6" x2="20" y2="6" />
						<line x1="4" y1="12" x2="20" y2="12" />
						<line x1="4" y1="18" x2="14" y2="18" />
					</svg>
				{:else if tab.href === '/collection'}
					<svg
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="1.75"
						stroke-linecap="round"
						stroke-linejoin="round"
						class="h-6 w-6"
					>
						<rect x="3.5" y="3.5" width="7" height="7" rx="1.5" />
						<rect x="13.5" y="3.5" width="7" height="7" rx="1.5" />
						<rect x="3.5" y="13.5" width="7" height="7" rx="1.5" />
						<rect x="13.5" y="13.5" width="7" height="7" rx="1.5" />
					</svg>
				{:else if tab.href === '/scan'}
					<svg
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="1.75"
						stroke-linecap="round"
						stroke-linejoin="round"
						class="h-6 w-6"
					>
						<path d="M4 8V4h4" />
						<path d="M16 4h4v4" />
						<path d="M20 16v4h-4" />
						<path d="M8 20H4v-4" />
					</svg>
				{:else}
					<svg
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="1.75"
						stroke-linejoin="round"
						class="h-6 w-6"
					>
						<path
							d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4l2 2.5h9A1.5 1.5 0 0 1 21 9v8.5a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z"
						/>
					</svg>
				{/if}
			</span>
			{tab.label}
		</a>
	{/each}
</nav>
