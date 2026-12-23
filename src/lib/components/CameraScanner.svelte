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
		class="btn btn-primary w-full text-base sm:w-auto"
		onclick={open}
	>
		<svg
			viewBox="0 0 24 24"
			class="h-5 w-5"
			fill="none"
			stroke="currentColor"
			stroke-width="2"
			stroke-linecap="round"
			stroke-linejoin="round"
			aria-hidden="true"
		>
			<path
				d="M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16"
			/>
			<path d="M7 9v6M10 9v6M13 9v6M16.5 9v6" />
		</svg>
		Scan with camera
	</button>

	<!-- Always dark (it's a viewfinder), whatever the app's theme. -->
	<dialog
		bind:this={dialogEl}
		onclose={handleClose}
		aria-labelledby="camera-scanner-title"
		class="camera force-dark"
	>
		<div class="flex items-center justify-between gap-2">
			<h2 id="camera-scanner-title" class="text-xl font-bold tracking-tight">Scan with camera</h2>
			<button bind:this={closeButton} type="button" class="btn btn-secondary" onclick={close}>
				Close
			</button>
		</div>

		<div
			class="relative mt-4 overflow-hidden rounded-2xl bg-black"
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
				class="pointer-events-none absolute inset-x-8 top-1/2 h-1/3 -translate-y-1/2"
				aria-hidden="true"
			>
				<span class="corner top-0 left-0 rounded-tl-xl border-t-4 border-l-4"></span>
				<span class="corner top-0 right-0 rounded-tr-xl border-t-4 border-r-4"></span>
				<span class="corner bottom-0 left-0 rounded-bl-xl border-b-4 border-l-4"></span>
				<span class="corner right-0 bottom-0 rounded-br-xl border-r-4 border-b-4"></span>
				{#if phase === 'scanning'}
					<span class="scanline"></span>
				{/if}
			</div>
		</div>

		<p class="mt-4 text-sm leading-relaxed" role="status">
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
			<button type="button" class="btn btn-primary mt-3" onclick={retry}>Try again</button>
		{/if}
	</dialog>
{/if}

<style>
	/* Phone: slides up from the bottom; wider screens: centred. */
	.camera {
		margin: auto 0 0;
		width: 100%;
		max-width: 100%;
		max-height: 100dvh;
		overflow-y: auto;
		padding: 1.25rem 1.25rem calc(1.25rem + env(safe-area-inset-bottom));
		border: 0;
		border-radius: 1.5rem 1.5rem 0 0;
		background: var(--canvas);
		color: var(--ink);
		opacity: 1;
		transform: translateY(0);
		transition:
			opacity 160ms ease,
			transform 200ms cubic-bezier(0.2, 0.8, 0.2, 1),
			overlay 200ms allow-discrete,
			display 200ms allow-discrete;
	}
	.camera:not([open]) {
		opacity: 0;
		transform: translateY(24px);
	}
	@starting-style {
		.camera[open] {
			opacity: 0;
			transform: translateY(24px);
		}
	}
	@media (min-width: 640px) {
		.camera {
			margin: auto;
			width: calc(100% - 2rem);
			max-width: 28rem;
			border-radius: 1.5rem;
			padding: 1.5rem;
		}
	}
	.camera::backdrop {
		background: var(--backdrop);
	}
	.corner {
		position: absolute;
		width: 1.75rem;
		height: 1.75rem;
		border-color: var(--accent);
	}
	/* A slow sweep while the camera is looking - still under reduced motion. */
	.scanline {
		position: absolute;
		inset-inline: 0.5rem;
		top: 50%;
		height: 2px;
		border-radius: 999px;
		background: var(--coral);
		box-shadow: 0 0 8px var(--coral);
		animation: sweep 1.8s ease-in-out infinite alternate;
	}
	@keyframes sweep {
		from {
			transform: translateY(-1.5rem);
		}
		to {
			transform: translateY(1.5rem);
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.scanline {
			animation: none;
		}
		.camera,
		.camera:not([open]) {
			transform: none;
		}
		@starting-style {
			.camera[open] {
				transform: none;
			}
		}
	}
</style>
