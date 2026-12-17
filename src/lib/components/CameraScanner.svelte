<script lang="ts">
	import { onMount } from 'svelte';
	import { canScanWithCamera, startCameraScan, type CameraProblem } from '$lib/cameraScan';

	let { onScan }: { onScan: (barcode: string) => void } = $props();

	const problemMessages: Record<CameraProblem, string> = {
		unsupported:
			"This browser can't read disc barcodes with the camera. Use a USB scanner or search by title instead.",
		denied:
			'Camera access was refused. Allow camera access for this site in your browser settings, then try again.',
		'no-camera': 'No camera was found on this device.',
		busy: "The camera couldn't be started - another app may be using it. Close that app, then try again.",
		interrupted: 'The camera was turned off while Mediate was in the background.',
		failed: 'Something went wrong while reading from the camera. Try again.'
	};
	const retryable: CameraProblem[] = ['denied', 'busy', 'interrupted', 'failed'];

	// Feature-detected after mount, never during render - the server has
	// neither API, and the first client render has to match its HTML.
	let available = $state(false);
	let phase = $state<'closed' | 'starting' | 'scanning' | 'problem'>('closed');
	let problem = $state<CameraProblem | null>(null);
	let slow = $state(false);

	let dialogEl = $state<HTMLDialogElement>();
	let videoEl = $state<HTMLVideoElement>();
	let openButton = $state<HTMLButtonElement>();
	let closeButton = $state<HTMLButtonElement>();
	let scan: { stop: () => void } | null = null;
	let detected = false;

	onMount(() => {
		available = canScanWithCamera();
		// Navigating away mid-scan unmounts this - camera off with it.
		return stopCamera;
	});

	function stopCamera() {
		scan?.stop();
		scan = null;
	}

	function startCamera() {
		if (!videoEl) return;
		stopCamera();
		problem = null;
		slow = false;
		phase = 'starting';
		scan = startCameraScan({
			video: videoEl,
			onScanning: () => (phase = 'scanning'),
			onSlow: () => (slow = true),
			onProblem: (p) => {
				scan = null;
				problem = p;
				phase = 'problem';
			},
			onDetected: (barcode) => {
				scan = null;
				detected = true;
				dialogEl?.close();
				onScan(barcode);
			}
		});
	}

	function open() {
		detected = false;
		dialogEl?.showModal();
		startCamera();
	}

	function retry() {
		// The Try again button disappears once the camera restarts - keep
		// focus somewhere useful inside the dialog rather than losing it.
		closeButton?.focus();
		startCamera();
	}

	function close() {
		stopCamera();
		dialogEl?.close();
	}

	// The one exit path - Close button, Escape (the dialog's own cancel) and a
	// successful read all end up here via the dialog's close event.
	function handleClose() {
		stopCamera();
		phase = 'closed';
		// After a read the page takes focus back for the next scan; after a
		// cancel, land back on the button that opened this.
		if (!detected) openButton?.focus();
	}
</script>

{#if available}
	<button
		bind:this={openButton}
		type="button"
		class="min-h-11 w-full rounded-md border px-4 py-2 font-medium hover:bg-gray-50 sm:w-auto dark:hover:bg-gray-800"
		onclick={open}
	>
		Scan with camera
	</button>

	<dialog
		bind:this={dialogEl}
		onclose={handleClose}
		aria-labelledby="camera-scanner-title"
		class="m-auto w-full max-w-md rounded-md border bg-white p-4 text-gray-900 dark:bg-gray-800 dark:text-gray-100"
	>
		<div class="flex items-center justify-between gap-2">
			<h2 id="camera-scanner-title" class="text-lg font-medium">Scan with camera</h2>
			<button
				bind:this={closeButton}
				type="button"
				class="min-h-11 rounded-md border px-4 py-2 text-sm hover:bg-gray-50 dark:hover:bg-gray-700"
				onclick={close}
			>
				Close
			</button>
		</div>

		<div
			class="relative mt-3 overflow-hidden rounded-md bg-black"
			class:hidden={phase === 'problem'}
		>
			<video
				bind:this={videoEl}
				class="aspect-[4/3] w-full object-cover"
				aria-label="Camera preview"
				data-testid="camera-scanner-video"
				muted
				playsinline
				autoplay
			></video>
			<!-- Framing guide - a barcode roughly filling this box reads fastest. -->
			<div
				class="pointer-events-none absolute inset-x-8 top-1/2 h-1/3 -translate-y-1/2 rounded-md border-2 border-white/80"
				aria-hidden="true"
			></div>
		</div>

		<p class="mt-3 text-sm" role="status">
			{#if phase === 'problem' && problem}
				{problemMessages[problem]}
			{:else if phase === 'scanning' && slow}
				No barcode found yet. Hold the barcode flat and steady, in good light, so it fills most of
				the box.
			{:else if phase === 'scanning'}
				Point the camera at the barcode on the back of the case.
			{:else}
				Starting the camera…
			{/if}
		</p>

		{#if phase === 'problem' && problem && retryable.includes(problem)}
			<button
				type="button"
				class="mt-3 min-h-11 rounded-md border px-4 py-2 font-medium hover:bg-gray-50 dark:hover:bg-gray-700"
				onclick={retry}
			>
				Try again
			</button>
		{/if}
	</dialog>
{/if}

<style>
	dialog::backdrop {
		background: rgb(0 0 0 / 0.5);
	}
</style>
