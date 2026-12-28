// Reads disc barcodes through a phone's camera using the browser's built-in
// BarcodeDetector - no barcode library. Kept free of Svelte/DOM specifics
// beyond the handful of browser objects it's handed, so the whole
// start → detect → release lifecycle can be unit tested with fakes.

/** The barcodes printed on DVD/Blu-ray cases. */
export const DISC_BARCODE_FORMATS = ['ean_13', 'ean_8', 'upc_a', 'upc_e'];

// BarcodeDetector isn't in TypeScript's DOM types yet - just the parts used.
export type DetectedBarcode = { rawValue: string; format?: string };
export type BarcodeDetectorLike = { detect(source: unknown): Promise<DetectedBarcode[]> };
export type BarcodeDetectorClass = {
	new (options: { formats: string[] }): BarcodeDetectorLike;
	getSupportedFormats(): Promise<string[]>;
};

export type CameraEnvironment = {
	BarcodeDetector?: BarcodeDetectorClass;
	mediaDevices?: Pick<MediaDevices, 'getUserMedia'>;
	document?: Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'>;
};

export function browserCameraEnvironment(): CameraEnvironment {
	return {
		BarcodeDetector: (globalThis as { BarcodeDetector?: BarcodeDetectorClass }).BarcodeDetector,
		// Undefined on plain-HTTP pages (camera access needs HTTPS or localhost)
		mediaDevices: globalThis.navigator?.mediaDevices,
		document: globalThis.document
	};
}

/** Both APIs exist - only then is a camera scan worth offering at all. */
export function canScanWithCamera(env: CameraEnvironment = browserCameraEnvironment()) {
	return (
		typeof env.BarcodeDetector === 'function' &&
		typeof env.mediaDevices?.getUserMedia === 'function'
	);
}

export type CameraProblem =
	| 'unsupported' // no BarcodeDetector, or it can't read any disc barcode format
	| 'denied' // camera permission refused
	| 'no-camera'
	| 'busy' // camera exists but couldn't start, usually another app has it
	| 'interrupted' // tab/app went to the background, camera released
	| 'failed';

export function problemFromError(error: unknown): CameraProblem {
	switch ((error as { name?: string } | null)?.name) {
		case 'NotAllowedError':
		case 'PermissionDeniedError':
		case 'SecurityError':
			return 'denied';
		case 'NotFoundError':
		case 'DevicesNotFoundError':
		case 'OverconstrainedError':
			return 'no-camera';
		case 'NotReadableError':
		case 'TrackStartError':
		case 'AbortError':
			return 'busy';
		default:
			return 'failed';
	}
}

// Disc barcodes are all digits - anything else is a misread.
const DIGITS = /^\d{6,14}$/;

// HTMLMediaElement.HAVE_CURRENT_DATA - detect() rejects a video with no frame yet.
const HAVE_CURRENT_DATA = 2;

export type CameraScanOptions = {
	video: Pick<HTMLVideoElement, 'srcObject' | 'readyState' | 'play'>;
	onDetected: (barcode: string) => void;
	onProblem: (problem: CameraProblem) => void;
	/** The camera is live and frames are being checked. */
	onScanning?: () => void;
	/** Still nothing after `slowAfterMs` - scanning carries on. */
	onSlow?: () => void;
	env?: CameraEnvironment;
	intervalMs?: number;
	slowAfterMs?: number;
};

/**
 * Starts the rear camera and checks frames until a disc barcode turns up.
 *
 * Exactly one of onDetected/onProblem is called, at most once, and the camera
 * is always released before either - as it is by stop(), which is safe to
 * call at any point (even while permission is still being asked for) and
 * more than once. Reads that arrive after the first hit or after stop() are
 * dropped, so a barcode seen on several frames is only reported once.
 */
export function startCameraScan(options: CameraScanOptions): { stop: () => void } {
	const {
		video,
		onDetected,
		onProblem,
		onScanning,
		onSlow,
		env = browserCameraEnvironment(),
		intervalMs = 150,
		slowAfterMs = 12_000
	} = options;

	let active = true;
	let stream: MediaStream | null = null;
	let frameTimer: ReturnType<typeof setTimeout> | undefined;
	let slowTimer: ReturnType<typeof setTimeout> | undefined;

	function stopTracks(media: MediaStream) {
		for (const track of media.getTracks()) track.stop();
	}

	function release() {
		active = false;
		clearTimeout(frameTimer);
		clearTimeout(slowTimer);
		env.document?.removeEventListener('visibilitychange', onVisibilityChange);
		if (stream) {
			stopTracks(stream);
			stream = null;
		}
		video.srcObject = null;
	}

	function giveUp(problem: CameraProblem) {
		if (!active) return;
		release();
		onProblem(problem);
	}

	function onVisibilityChange() {
		if (env.document?.visibilityState === 'hidden') giveUp('interrupted');
	}

	async function begin() {
		if (!canScanWithCamera(env)) return giveUp('unsupported');
		const Detector = env.BarcodeDetector!;
		env.document?.addEventListener('visibilitychange', onVisibilityChange);

		let formats: string[] = [];
		try {
			const supported = await Detector.getSupportedFormats();
			formats = DISC_BARCODE_FORMATS.filter((format) => supported.includes(format));
		} catch {
			// treated the same as supporting none of them
		}
		if (!active) return;
		if (formats.length === 0) return giveUp('unsupported');
		const detector = new Detector({ formats });

		let media: MediaStream;
		try {
			media = await env.mediaDevices!.getUserMedia({
				audio: false,
				// `ideal`, not `exact`: a laptop's only camera faces the user, and
				// should still be used rather than failing outright.
				video: { facingMode: { ideal: 'environment' } }
			});
		} catch (error) {
			return giveUp(problemFromError(error));
		}
		if (!active) {
			// Closed while the permission prompt was up - don't leave the
			// camera light on for a scanner nobody is looking at any more.
			stopTracks(media);
			return;
		}

		stream = media;
		video.srcObject = media;
		// Muted inline video may autoplay; a rejection here only means stop()
		// pulled the stream away mid-start, which release() already handles.
		video.play().catch(() => {});
		onScanning?.();
		slowTimer = setTimeout(() => {
			if (active) onSlow?.();
		}, slowAfterMs);
		scanFrame(detector);
	}

	async function scanFrame(detector: BarcodeDetectorLike) {
		if (!active) return;
		if (video.readyState >= HAVE_CURRENT_DATA) {
			let found: DetectedBarcode[];
			try {
				found = await detector.detect(video);
			} catch {
				return giveUp('failed');
			}
			if (!active) return;
			const barcode = found.map((b) => b.rawValue.trim()).find((value) => DIGITS.test(value));
			if (barcode) {
				release();
				onDetected(barcode);
				return;
			}
		}
		frameTimer = setTimeout(() => scanFrame(detector), intervalMs);
	}

	begin().catch(() => giveUp('failed'));
	return { stop: release };
}
