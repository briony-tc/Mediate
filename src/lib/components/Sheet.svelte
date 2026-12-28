<script lang="ts">
	import type { Snippet } from 'svelte';

	// A pop-up panel: slides up from the bottom on a phone, centred on wider
	// screens. Built on a native modal <dialog>, so the page behind is inert
	// (keyboard and screen-reader focus stay inside), Escape closes it, and
	// focus goes back to whatever opened it. Tapping the dimmed backdrop also
	// closes it.
	let {
		open = $bindable(false),
		title,
		labelledBy,
		wide = false,
		onclose,
		children
	}: {
		open?: boolean;
		title: string;
		/** Id for the heading, so the dialog is announced by its title. */
		labelledBy: string;
		wide?: boolean;
		onclose?: () => void;
		children: Snippet;
	} = $props();

	let dialogEl = $state<HTMLDialogElement>();

	$effect(() => {
		if (!dialogEl) return;
		if (open && !dialogEl.open) dialogEl.showModal();
		if (!open && dialogEl.open) dialogEl.close();
	});

	// Every way out (Close, Escape, backdrop) ends here.
	function handleClose() {
		open = false;
		onclose?.();
	}

	function handleBackdropClick(event: MouseEvent) {
		// The panel's content fills the dialog box, so a click whose target is
		// the <dialog> itself landed on the backdrop.
		if (event.target === dialogEl) dialogEl?.close();
	}
</script>

<dialog
	bind:this={dialogEl}
	class="sheet"
	class:wide
	aria-labelledby={labelledBy}
	onclose={handleClose}
	onclick={handleBackdropClick}
>
	<div class="sheet-body">
		<div
			class="sticky top-0 z-10 -mx-5 -mt-5 flex items-start gap-3 bg-surface px-5 pt-5 pb-3 sm:-mx-6 sm:-mt-6 sm:px-6 sm:pt-6"
		>
			<span class="grabber" aria-hidden="true"></span>
			<h2
				id={labelledBy}
				class="min-w-0 flex-1 pt-1.5 text-xl font-bold tracking-tight break-words"
			>
				{title}
			</h2>
			<button
				type="button"
				class="btn btn-quiet btn-icon -mr-2"
				onclick={() => dialogEl?.close()}
				aria-label="Close"
			>
				<svg
					viewBox="0 0 20 20"
					class="h-5 w-5"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					stroke-linecap="round"
					aria-hidden="true"
				>
					<path d="M5 5l10 10M15 5 5 15" />
				</svg>
			</button>
		</div>
		{@render children()}
	</div>
</dialog>

<style>
	.sheet {
		/* Phone: a bottom sheet the full width of the screen. */
		margin: auto 0 0;
		width: 100%;
		max-width: 100%;
		max-height: 88dvh;
		padding: 0;
		border: 0;
		border-radius: 1.5rem 1.5rem 0 0;
		background: var(--surface);
		color: var(--ink);
		box-shadow: 0 -8px 40px rgb(0 0 0 / 0.18);
		overflow: hidden;
		opacity: 1;
		transform: translateY(0);
		transition:
			opacity 160ms ease,
			transform 200ms cubic-bezier(0.2, 0.8, 0.2, 1),
			overlay 200ms allow-discrete,
			display 200ms allow-discrete;
	}
	.sheet:not([open]) {
		opacity: 0;
		transform: translateY(24px);
	}
	@starting-style {
		.sheet[open] {
			opacity: 0;
			transform: translateY(24px);
		}
	}
	.sheet::backdrop {
		background: var(--backdrop);
		opacity: 1;
		transition:
			opacity 200ms ease,
			overlay 200ms allow-discrete,
			display 200ms allow-discrete;
	}
	.sheet:not([open])::backdrop {
		opacity: 0;
	}
	@starting-style {
		.sheet[open]::backdrop {
			opacity: 0;
		}
	}
	.sheet-body {
		max-height: 88dvh;
		overflow-y: auto;
		overscroll-behavior: contain;
		padding: 1.25rem 1.25rem calc(1.25rem + env(safe-area-inset-bottom));
	}
	.grabber {
		position: absolute;
		top: 0.5rem;
		left: 50%;
		width: 2.5rem;
		height: 0.25rem;
		margin-left: -1.25rem;
		border-radius: 999px;
		background: var(--edge);
	}

	/* Wider screens: a centred panel. */
	@media (min-width: 640px) {
		.sheet {
			margin: auto;
			width: calc(100% - 2rem);
			max-width: 32rem;
			max-height: 85vh;
			border-radius: 1.5rem;
			box-shadow: 0 20px 60px rgb(0 0 0 / 0.25);
		}
		.sheet.wide {
			max-width: 42rem;
		}
		.sheet-body {
			max-height: 85vh;
			padding: 1.5rem;
		}
		.grabber {
			display: none;
		}
	}

	/* Reduced motion: fade only, no slide. */
	@media (prefers-reduced-motion: reduce) {
		.sheet,
		.sheet:not([open]) {
			transform: none;
		}
		@starting-style {
			.sheet[open] {
				transform: none;
			}
		}
	}
</style>
