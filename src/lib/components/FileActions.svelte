<script lang="ts">
	import {
		crumbs,
		filesUrl,
		parentOf,
		treeLabel,
		type FileEntry,
		type FileSuggestions,
		type FileTree
	} from '$lib/files';
	import { failureMessage, postJson } from '$lib/request';

	let {
		tree,
		entry,
		suggestions = null,
		ondone
	}: {
		tree: FileTree;
		entry: FileEntry;
		suggestions?: FileSuggestions | null;
		/** Called once it's happened, with what to say and where it went. */
		ondone: (message: string, href?: string) => void;
	} = $props();

	type Mode = 'bonus' | 'episode' | 'rename' | 'move' | 'delete';
	let mode = $state<Mode | null>(null);
	let name = $state('');
	let busy = $state(false);
	let problem = $state('');

	// The folder picker for "Move to…".
	let toTree = $state<FileTree>('jellyfin');
	let toFolder = $state('');
	let newFolder = $state('');
	let folders = $state<FileEntry[]>([]);

	let suggested = $derived(mode === 'bonus' || mode === 'episode' ? suggestions?.[mode] : null);
	let canDelete = $derived(entry.folder || tree === 'staging');
	// movies and tv themselves; the server refuses them too.
	let fixed = $derived(tree === 'jellyfin' && ['movies', 'tv'].includes(entry.path));

	const withoutExtension = (n: string) => (entry.folder ? n : n.replace(/\.[^.]+$/, ''));

	function start(next: Mode) {
		mode = next;
		problem = '';
		name = withoutExtension(suggestions?.[next as 'bonus' | 'episode']?.name ?? entry.name);
		if (next === 'move') {
			newFolder = '';
			browse('jellyfin', tree === 'jellyfin' ? parentOf(entry.path) : '');
		}
	}

	async function browse(nextTree: FileTree, folder: string) {
		problem = '';
		try {
			const response = await fetch(
				`/api/files?${new URLSearchParams({ tree: nextTree, path: folder })}`
			);
			const data = await response.json();
			if (!response.ok) {
				problem = data.error;
				return;
			}
			toTree = nextTree;
			toFolder = folder;
			folders = data.entries.filter((e: FileEntry) => e.folder && e.path !== entry.path);
		} catch {
			problem = "Couldn't reach Mediate - check your connection, then try again.";
		}
	}

	async function send(event: SubmitEvent) {
		event.preventDefault();
		busy = true;
		problem = '';
		const source = { tree, path: entry.path };
		const to = suggested
			? { tree: 'jellyfin', folder: suggested.folder }
			: mode === 'move'
				? { tree: toTree, folder: [toFolder, newFolder.trim()].filter(Boolean).join('/') }
				: { tree, folder: parentOf(entry.path) };
		try {
			const { response, data } = await postJson(
				'/api/files',
				mode === 'delete'
					? { action: 'delete', ...source }
					: { action: 'move', ...source, to: { ...to, name } }
			);
			if (!response.ok) problem = data.error;
			else if (mode === 'delete') ondone(`Deleted ${entry.name}`);
			else {
				const folder = parentOf(data.path);
				const where = [treeLabel[data.tree as FileTree], ...folder.split('/')].filter(Boolean);
				ondone(
					mode === 'rename'
						? `Renamed to ${data.path.split('/').at(-1)}`
						: `Moved to ${where.join(' / ')}`,
					mode === 'rename' ? undefined : filesUrl(data.tree, folder)
				);
			}
		} catch (err) {
			problem = failureMessage(err, "That didn't work - try again.");
		}
		busy = false;
	}
</script>

{#snippet nameField()}
	<label class="block space-y-1">
		<span class="text-sm font-medium">Name</span>
		<input class="field w-full bg-surface" bind:value={name} required maxlength="240" />
	</label>
{/snippet}

{#if fixed}
	<p class="text-sm text-muted">Mediate and Jellyfin both rely on this folder, so it stays put.</p>
{:else if mode === null}
	{#if suggestions}
		<div class="space-y-2">
			<p class="text-sm text-muted">
				From {suggestions.title}{suggestions.season ? `, Season ${suggestions.season}` : ''}. What
				is it?
			</p>
			<div class="flex flex-wrap gap-2">
				<button class="btn btn-primary" onclick={() => start('bonus')}>Bonus content</button>
				{#if suggestions.episode}
					<button class="btn btn-secondary" onclick={() => start('episode')}>An episode</button>
				{/if}
			</div>
		</div>
	{/if}
	<div class="flex flex-wrap gap-2">
		<button class="btn btn-secondary" onclick={() => start('move')}>Move to…</button>
		<button class="btn btn-secondary" onclick={() => start('rename')}>Rename</button>
		{#if canDelete}
			<button class="btn btn-danger" onclick={() => start('delete')}>Delete</button>
		{/if}
	</div>
	{#if !canDelete}
		<p class="text-xs text-muted">To delete a library file, move it to Staging first.</p>
	{/if}
{:else}
	<form class="space-y-4 rounded-2xl bg-raised p-4" onsubmit={send}>
		{#if mode === 'delete'}
			<p class="text-sm break-words">
				Delete <strong>{entry.name}</strong> for good? This can't be undone.
			</p>
		{:else if suggested}
			<p class="text-sm break-words">
				Goes in <strong>{suggested.folder.split('/').join(' / ')}</strong>
			</p>
			{#if mode === 'episode'}
				<p class="text-xs text-muted">
					This is the next free number. If it belongs earlier in the season, change the number to
					match.
				</p>
			{/if}
			{@render nameField()}
		{:else if mode === 'rename'}
			{@render nameField()}
		{:else}
			<div class="space-y-2">
				{#if !entry.folder}
					<div class="flex gap-2" role="group" aria-label="Move to">
						{#each ['staging', 'jellyfin'] as const as option (option)}
							<button
								type="button"
								class="btn btn-sm {toTree === option ? 'bg-slate text-on-slate' : 'btn-quiet'}"
								aria-pressed={toTree === option}
								onclick={() => browse(option, '')}
							>
								{treeLabel[option]}
							</button>
						{/each}
					</div>
				{/if}
				<p class="flex flex-wrap items-center text-sm">
					<button type="button" class="step" onclick={() => browse(toTree, '')}>
						{treeLabel[toTree]}
					</button>
					{#each crumbs(toFolder) as step (step.path)}
						<span aria-hidden="true">/</span>
						<button type="button" class="step" onclick={() => browse(toTree, step.path)}>
							{step.name}
						</button>
					{/each}
				</p>
				<ul class="max-h-56 overflow-y-auto rounded-xl bg-surface" aria-label="Folders">
					{#each folders as folder (folder.path)}
						<li>
							<button
								type="button"
								class="flex min-h-11 w-full items-center px-3 py-2 text-left text-sm hover:bg-raised-hover"
								onclick={() => browse(toTree, folder.path)}
							>
								<span class="min-w-0 break-words">{folder.name}</span>
							</button>
						</li>
					{:else}
						<li class="p-3 text-sm text-muted">No folders in here.</li>
					{/each}
				</ul>
				{#if toTree === 'jellyfin' && toFolder}
					<label class="block space-y-1">
						<span class="text-sm font-medium">New folder in here (optional)</span>
						<input class="field w-full bg-surface" bind:value={newFolder} maxlength="240" />
					</label>
				{/if}
			</div>
			{@render nameField()}
		{/if}

		{#if problem}
			<p class="text-sm font-medium text-danger" role="alert">{problem}</p>
		{/if}
		<div class="flex flex-wrap gap-2">
			<button
				class="btn {mode === 'delete' ? 'btn-danger-solid' : 'btn-primary'}"
				disabled={busy || (mode === 'move' && toTree === 'jellyfin' && !toFolder)}
			>
				{#if busy}
					{mode === 'delete' ? 'Deleting…' : 'Moving…'}
				{:else}
					{mode === 'delete' ? 'Delete for good' : mode === 'rename' ? 'Rename' : 'Move here'}
				{/if}
			</button>
			<button type="button" class="btn btn-quiet" disabled={busy} onclick={() => (mode = null)}>
				Cancel
			</button>
		</div>
	</form>
{/if}

<style>
	.step {
		min-height: 2.75rem;
		padding: 0 0.375rem;
		font-weight: 600;
		text-align: left;
		overflow-wrap: anywhere;
	}
</style>
