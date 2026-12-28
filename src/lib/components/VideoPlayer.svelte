<script lang="ts">
	import { onDestroy } from 'svelte';
	import { formatTime, type FileTree } from '$lib/files';

	// The video is converted as it plays (see $lib/server/video.ts), so the
	// browser never knows its length and can't jump around in it by itself.
	// Seeking here means asking for a new stream that starts at that point.
	let { tree, path, length }: { tree: FileTree; path: string; length: Promise<number | null> } =
		$props();

	let video = $state<HTMLVideoElement>();
	let frame = $state<HTMLDivElement>();
	let startedAt = $state(0);
	let elapsed = $state(0);
	let dragging = $state<number | null>(null);
	let started = $state(false);
	let paused = $state(true);
	let waiting = $state(false);
	let failed = $state(false);

	let position = $derived(dragging ?? startedAt + elapsed);

	function playFrom(seconds: number) {
		if (!video) return;
		started = true;
		failed = false;
		waiting = true;
		startedAt = seconds;
		elapsed = 0;
		video.src = `/api/files/watch?${new URLSearchParams({ tree, path, t: String(seconds) })}`;
		video.play().catch(() => {}); // an interrupted play(), or an error onerror already shows
	}

	function toggle() {
		if (!started || failed || video?.ended) playFrom(video?.ended ? 0 : position);
		else if (paused) video?.play().catch(() => {});
		else video?.pause();
	}

	function fullscreen() {
		if (document.fullscreenElement) document.exitFullscreen();
		else frame?.requestFullscreen?.();
	}

	// Drops the connection, which is what stops the conversion on the server.
	onDestroy(() => {
		video?.removeAttribute('src');
		video?.load();
	});
</script>

<div bind:this={frame} class="frame flex flex-col overflow-hidden rounded-2xl bg-black text-white">
	<div class="relative min-h-0 flex-1">
		<!-- svelte-ignore a11y_media_has_caption -- raw rips: there are no caption files to offer -->
		<video
			bind:this={video}
			bind:paused
			class="aspect-video h-full w-full"
			playsinline
			onclick={toggle}
			ontimeupdate={() => (elapsed = video?.currentTime ?? 0)}
			onplaying={() => (waiting = false)}
			onwaiting={() => (waiting = true)}
			onerror={() => {
				if (!video?.hasAttribute('src')) return;
				failed = true;
				waiting = false;
			}}
		></video>
		{#if failed}
			<p
				class="absolute inset-0 grid place-items-center bg-black/80 p-4 text-center text-sm"
				role="alert"
			>
				This video won't play. If two others are already playing, close one and try again. Otherwise
				check that ffmpeg is installed on the server.
			</p>
		{:else if !started}
			<button
				type="button"
				class="absolute inset-0 grid w-full place-items-center"
				onclick={toggle}
				aria-label="Watch"
			>
				<span class="grid h-16 w-16 place-items-center rounded-full bg-white/20">
					<svg viewBox="0 0 20 20" class="ml-1 h-8 w-8" fill="currentColor" aria-hidden="true">
						<path d="M5 3.5v13l11-6.5z" />
					</svg>
				</span>
			</button>
		{:else if waiting}
			<p class="pointer-events-none absolute inset-x-0 bottom-3 text-center text-sm" role="status">
				Loading…
			</p>
		{/if}
	</div>
	<div class="flex items-center gap-2 px-2 py-1">
		<button
			type="button"
			class="control"
			onclick={toggle}
			aria-label={paused || failed ? 'Play' : 'Pause'}
		>
			<svg viewBox="0 0 20 20" class="h-5 w-5" fill="currentColor" aria-hidden="true">
				{#if paused || failed}<path d="M5 3.5v13l11-6.5z" />{:else}<path
						d="M5 3.5h3.5v13H5zM11.5 3.5H15v13h-3.5z"
					/>{/if}
			</svg>
		</button>
		{#await length then seconds}
			{#if seconds}
				<input
					type="range"
					class="min-w-0 flex-1"
					min="0"
					max={Math.floor(seconds)}
					step="1"
					value={Math.min(position, seconds)}
					aria-label="Position"
					aria-valuetext="{formatTime(position)} of {formatTime(seconds)}"
					oninput={(e) => (dragging = e.currentTarget.valueAsNumber)}
					onchange={(e) => {
						playFrom(e.currentTarget.valueAsNumber);
						dragging = null;
					}}
				/>
				<span class="text-xs whitespace-nowrap tabular-nums">
					{formatTime(Math.min(position, seconds))} / {formatTime(seconds)}
				</span>
			{:else}
				<span class="flex-1 text-xs tabular-nums">{formatTime(position)}</span>
			{/if}
		{/await}
		<button type="button" class="control ml-auto" onclick={fullscreen} aria-label="Full screen">
			<svg
				viewBox="0 0 20 20"
				class="h-5 w-5"
				fill="none"
				stroke="currentColor"
				stroke-width="2"
				stroke-linecap="round"
				aria-hidden="true"
			>
				<path d="M3 7V3h4M13 3h4v4M17 13v4h-4M7 17H3v-4" />
			</svg>
		</button>
	</div>
</div>

<style>
	.frame:fullscreen {
		border-radius: 0;
	}
	.control {
		display: grid;
		place-items: center;
		width: 2.75rem;
		height: 2.75rem;
		flex: none;
		border-radius: 999px;
	}
	.control:hover {
		background: rgb(255 255 255 / 0.15);
	}
	input {
		height: 2.75rem;
		accent-color: white;
	}
	/* The page's focus colour is made for the page's background, not black. */
	.frame :focus-visible {
		outline-color: white;
		outline-offset: -3px;
	}
</style>
