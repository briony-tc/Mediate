<script lang="ts">
	import { goto, invalidateAll } from '$app/navigation';
	import FileActions from '$lib/components/FileActions.svelte';
	import Sheet from '$lib/components/Sheet.svelte';
	import VideoPlayer from '$lib/components/VideoPlayer.svelte';
	import {
		crumbs,
		filesUrl,
		formatSize,
		isVideo,
		treeLabel,
		type FileEntry,
		type FileTree
	} from '$lib/files';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();

	const trees: FileTree[] = ['staging', 'jellyfin'];

	// An open file is part of the address, so Back closes it and the Rip Queue
	// can link straight to one. A folder's own actions are just a pop-up.
	let fileOpen = $derived(data.file !== null);
	let folder = $state<FileEntry | null>(null);
	let folderOpen = $state(false);
	let notice = $state<{ message: string; href?: string } | null>(null);

	function closeFile() {
		if (data.file) goto(filesUrl(data.tree, data.path), { noScroll: true, keepFocus: true });
	}

	async function done(message: string, href?: string) {
		folderOpen = false;
		notice = { message, href };
		if (data.file)
			await goto(filesUrl(data.tree, data.path), { replaceState: true, invalidateAll: true });
		else await invalidateAll();
	}
</script>

{#snippet icon(entry: FileEntry)}
	<svg
		viewBox="0 0 24 24"
		class="h-6 w-6 flex-none text-muted"
		fill="none"
		stroke="currentColor"
		stroke-width="1.75"
		stroke-linejoin="round"
		aria-hidden="true"
	>
		{#if entry.folder}
			<path
				d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4l2 2.5h9A1.5 1.5 0 0 1 21 9v8.5a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z"
			/>
		{:else if isVideo(entry.name)}
			<rect x="3" y="5" width="18" height="14" rx="2" /><path d="M10 9v6l5-3z" />
		{:else}
			<path d="M6 3.5h8L19 8.5v12H6zM14 3.5v5h5" />
		{/if}
	</svg>
{/snippet}

<div class="mx-auto max-w-3xl space-y-5 px-4 py-6 sm:px-6">
	<h1 class="page-title">Files</h1>

	<div class="flex gap-2" role="group" aria-label="Which files">
		{#each trees as tree (tree)}
			<a
				href={filesUrl(tree)}
				class="btn {data.tree === tree ? 'bg-slate text-on-slate' : 'btn-secondary'}"
				aria-current={data.tree === tree ? 'true' : undefined}
				onclick={() => (notice = null)}
			>
				{treeLabel[tree]}
			</a>
		{/each}
	</div>

	<div aria-live="polite">
		{#if notice}
			<p class="rounded-2xl bg-st-done-bg p-4 text-sm font-medium break-words text-st-done-fg">
				{notice.message}
				{#if notice.href}
					<a href={notice.href} class="ml-1 underline" onclick={() => (notice = null)}>Show me</a>
				{/if}
			</p>
		{/if}
	</div>

	{#if data.path}
		<nav class="flex flex-wrap items-center text-sm" aria-label="Folder">
			<a class="crumb" href={filesUrl(data.tree)}>{treeLabel[data.tree]}</a>
			{#each crumbs(data.path) as step (step.path)}
				<span class="text-muted" aria-hidden="true">/</span>
				<a
					class="crumb"
					href={filesUrl(data.tree, step.path)}
					aria-current={step.path === data.path ? 'page' : undefined}>{step.name}</a
				>
			{/each}
		</nav>
	{/if}

	{#if data.problem}
		<p class="rounded-2xl bg-danger-soft p-4 text-sm" role="alert">{data.problem}</p>
	{:else if data.entries.length === 0}
		<p class="rounded-2xl bg-raised p-4 text-sm text-muted">
			{data.tree === 'staging' && !data.path
				? 'Nothing in staging. Everything has been filed.'
				: 'This folder is empty.'}
		</p>
	{:else}
		<ul class="space-y-2">
			{#each data.entries as entry (entry.path)}
				<li class="row flex items-center rounded-2xl bg-surface shadow-soft">
					<a
						href={entry.folder
							? filesUrl(data.tree, entry.path)
							: filesUrl(data.tree, data.path, entry.name)}
						data-sveltekit-noscroll={entry.folder ? undefined : ''}
						data-sveltekit-preload-data="tap"
						class="flex min-h-14 min-w-0 flex-1 items-center gap-3 rounded-2xl px-4 py-2 text-ink"
					>
						{@render icon(entry)}
						<span class="min-w-0 flex-1">
							<span class="block text-sm font-semibold break-words">{entry.name}</span>
							{#if entry.size !== null}
								<span class="block text-xs text-muted">
									{formatSize(entry.size)} · {new Date(entry.modifiedAt).toLocaleDateString()}
								</span>
							{/if}
						</span>
					</a>
					{#if entry.folder}
						<button
							type="button"
							class="btn btn-quiet btn-icon mr-1"
							aria-label="Move, rename or delete {entry.name}"
							onclick={() => {
								folder = entry;
								folderOpen = true;
							}}
						>
							<svg viewBox="0 0 20 20" class="h-5 w-5" fill="currentColor" aria-hidden="true">
								<circle cx="4" cy="10" r="1.6" /><circle cx="10" cy="10" r="1.6" /><circle
									cx="16"
									cy="10"
									r="1.6"
								/>
							</svg>
						</button>
					{/if}
				</li>
			{/each}
		</ul>
	{/if}
</div>

<Sheet
	open={fileOpen}
	wide
	title={data.file?.name ?? ''}
	labelledBy="file-title"
	onclose={closeFile}
>
	{#if data.file}
		{#key data.file.path}
			<div class="space-y-4">
				{#if isVideo(data.file.name)}
					<VideoPlayer tree={data.tree} path={data.file.path} length={data.file.length} />
				{/if}
				<p class="text-sm text-muted">
					{formatSize(data.file.size ?? 0)} · {new Date(data.file.modifiedAt).toLocaleString()}
				</p>
				<FileActions
					tree={data.tree}
					entry={data.file}
					suggestions={data.file.suggestions}
					ondone={done}
				/>
			</div>
		{/key}
	{/if}
</Sheet>

<Sheet bind:open={folderOpen} title={folder?.name ?? ''} labelledBy="folder-title">
	{#if folderOpen && folder}
		<div class="space-y-4">
			<FileActions tree={data.tree} entry={folder} ondone={done} />
		</div>
	{/if}
</Sheet>

<style>
	.crumb {
		display: inline-flex;
		align-items: center;
		min-height: 2.75rem;
		padding: 0 0.375rem;
		font-weight: 600;
		overflow-wrap: anywhere;
	}
	.crumb:first-child {
		margin-left: -0.375rem;
	}
	/* A big library is hundreds of folders - skip laying out the far-off ones. */
	.row {
		content-visibility: auto;
		contain-intrinsic-size: auto 56px;
	}
</style>
