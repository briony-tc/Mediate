import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	canScanWithCamera,
	problemFromError,
	startCameraScan,
	type BarcodeDetectorClass,
	type CameraEnvironment,
	type CameraScanOptions,
	type DetectedBarcode
} from './cameraScan';

// One fake camera per test: a stream whose track records stop(), a video
// element that's always "got a frame", a detector that answers each detect()
// call from a queue, and a document whose visibility can be flipped.
function fakeCamera({
	supportedFormats = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'qr_code'],
	reads = [] as (string[] | Error)[],
	getUserMedia
}: {
	supportedFormats?: string[];
	reads?: (string[] | Error)[];
	getUserMedia?: () => Promise<MediaStream>;
} = {}) {
	const track = { stop: vi.fn() };
	const stream = { getTracks: () => [track] } as unknown as MediaStream;
	const detectorFormats: string[][] = [];
	const detect = vi.fn(async (): Promise<DetectedBarcode[]> => {
		const next = reads.shift() ?? [];
		if (next instanceof Error) throw next;
		return next.map((rawValue) => ({ rawValue, format: 'ean_13' }));
	});

	class FakeBarcodeDetector {
		static getSupportedFormats = vi.fn(async () => supportedFormats);
		constructor({ formats }: { formats: string[] }) {
			detectorFormats.push(formats);
		}
		detect = detect;
	}

	const listeners = new Set<() => void>();
	const document = {
		visibilityState: 'visible' as DocumentVisibilityState,
		addEventListener: vi.fn((_type: string, fn: () => void) => listeners.add(fn)),
		removeEventListener: vi.fn((_type: string, fn: () => void) => listeners.delete(fn))
	};

	const env: CameraEnvironment = {
		BarcodeDetector: FakeBarcodeDetector as unknown as BarcodeDetectorClass,
		mediaDevices: { getUserMedia: vi.fn(getUserMedia ?? (async () => stream)) },
		document: document as unknown as CameraEnvironment['document']
	};

	const video = {
		srcObject: null as MediaProvider | null,
		readyState: 4,
		play: vi.fn(async () => {})
	};

	return {
		env,
		video,
		track,
		stream,
		detect,
		detectorFormats,
		hide() {
			document.visibilityState = 'hidden';
			for (const fn of [...listeners]) fn();
		},
		listenerCount: () => listeners.size
	};
}

function start(camera: ReturnType<typeof fakeCamera>, extra: Partial<CameraScanOptions> = {}) {
	const onDetected = vi.fn();
	const onProblem = vi.fn();
	const onScanning = vi.fn();
	const onSlow = vi.fn();
	const scan = startCameraScan({
		video: camera.video as unknown as CameraScanOptions['video'],
		env: camera.env,
		onDetected,
		onProblem,
		onScanning,
		onSlow,
		intervalMs: 100,
		slowAfterMs: 5_000,
		...extra
	});
	return { scan, onDetected, onProblem, onScanning, onSlow };
}

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	vi.useRealTimers();
});

describe('canScanWithCamera', () => {
	it('needs both BarcodeDetector and getUserMedia', () => {
		const { env } = fakeCamera();
		expect(canScanWithCamera(env)).toBe(true);
		expect(canScanWithCamera({ ...env, BarcodeDetector: undefined })).toBe(false);
		expect(canScanWithCamera({ ...env, mediaDevices: undefined })).toBe(false);
	});
});

describe('startCameraScan', () => {
	it('asks for the rear camera and only the disc barcode formats the device supports', async () => {
		const camera = fakeCamera({ supportedFormats: ['qr_code', 'ean_13', 'upc_a'] });
		const { onScanning } = start(camera);
		await vi.advanceTimersByTimeAsync(0);

		expect(camera.env.mediaDevices!.getUserMedia).toHaveBeenCalledWith({
			audio: false,
			video: { facingMode: { ideal: 'environment' } }
		});
		expect(camera.detectorFormats).toEqual([['ean_13', 'upc_a']]);
		expect(camera.video.srcObject).toBe(camera.stream);
		expect(onScanning).toHaveBeenCalledOnce();
	});

	it('reports a detected barcode and releases the camera first', async () => {
		const camera = fakeCamera({ reads: [[], [], ['5012345678900']] });
		const { onDetected, onProblem } = start(camera, {
			onDetected: (barcode) => {
				// camera already off by the time the page hears about it
				expect(camera.track.stop).toHaveBeenCalled();
				onDetected(barcode);
			}
		});
		await vi.advanceTimersByTimeAsync(1_000);

		expect(onDetected).toHaveBeenCalledExactlyOnceWith('5012345678900');
		expect(onProblem).not.toHaveBeenCalled();
		expect(camera.video.srcObject).toBeNull();
		expect(camera.detect).toHaveBeenCalledTimes(3);
		expect(camera.listenerCount()).toBe(0);
	});

	it('reports a barcode read several times over only once', async () => {
		const code = '5012345678900';
		const camera = fakeCamera({ reads: [[code, code], [code], [code]] });
		const { onDetected } = start(camera);
		await vi.advanceTimersByTimeAsync(2_000);

		expect(onDetected).toHaveBeenCalledOnce();
		expect(camera.detect).toHaveBeenCalledOnce();
	});

	it('skips non-numeric misreads', async () => {
		const camera = fakeCamera({ reads: [['not-a-barcode', ' 0883929127538 ']] });
		const { onDetected } = start(camera);
		await vi.advanceTimersByTimeAsync(0);

		expect(onDetected).toHaveBeenCalledExactlyOnceWith('0883929127538');
	});

	it('does not look at the video until it has a frame', async () => {
		const camera = fakeCamera({ reads: [['5012345678900']] });
		camera.video.readyState = 1;
		const { onDetected } = start(camera);
		await vi.advanceTimersByTimeAsync(500);
		expect(camera.detect).not.toHaveBeenCalled();

		camera.video.readyState = 4;
		await vi.advanceTimersByTimeAsync(100);
		expect(onDetected).toHaveBeenCalledOnce();
	});

	it('reports refused permission, with the camera never started', async () => {
		const camera = fakeCamera({
			getUserMedia: async () => {
				throw new DOMException('Permission denied', 'NotAllowedError');
			}
		});
		const { onProblem, onScanning } = start(camera);
		await vi.advanceTimersByTimeAsync(0);

		expect(onProblem).toHaveBeenCalledExactlyOnceWith('denied');
		expect(onScanning).not.toHaveBeenCalled();
		expect(camera.listenerCount()).toBe(0);
	});

	it('reports a missing camera', async () => {
		const camera = fakeCamera({
			getUserMedia: async () => {
				throw new DOMException('Requested device not found', 'NotFoundError');
			}
		});
		const { onProblem } = start(camera);
		await vi.advanceTimersByTimeAsync(0);

		expect(onProblem).toHaveBeenCalledExactlyOnceWith('no-camera');
	});

	it('reports an unsupported browser without touching the camera', async () => {
		const camera = fakeCamera();
		camera.env.BarcodeDetector = undefined;
		const { onProblem } = start(camera);
		await vi.advanceTimersByTimeAsync(0);

		expect(onProblem).toHaveBeenCalledExactlyOnceWith('unsupported');
		expect(camera.env.mediaDevices!.getUserMedia).not.toHaveBeenCalled();
	});

	it('treats a detector that reads none of the disc formats as unsupported', async () => {
		const camera = fakeCamera({ supportedFormats: ['qr_code'] });
		const { onProblem } = start(camera);
		await vi.advanceTimersByTimeAsync(0);

		expect(onProblem).toHaveBeenCalledExactlyOnceWith('unsupported');
		expect(camera.env.mediaDevices!.getUserMedia).not.toHaveBeenCalled();
	});

	it('releases the camera and reports a failure if detection throws', async () => {
		const camera = fakeCamera({ reads: [new Error('detector crashed')] });
		const { onProblem } = start(camera);
		await vi.advanceTimersByTimeAsync(0);

		expect(onProblem).toHaveBeenCalledExactlyOnceWith('failed');
		expect(camera.track.stop).toHaveBeenCalled();
	});

	it('releases the camera on stop() and ignores a read that lands afterwards', async () => {
		let answer!: (found: DetectedBarcode[]) => void;
		const camera = fakeCamera();
		camera.detect.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
		const { scan, onDetected, onProblem } = start(camera);
		await vi.advanceTimersByTimeAsync(0);

		scan.stop();
		answer([{ rawValue: '5012345678900' }]);
		await vi.advanceTimersByTimeAsync(1_000);

		expect(camera.track.stop).toHaveBeenCalled();
		expect(camera.video.srcObject).toBeNull();
		expect(onDetected).not.toHaveBeenCalled();
		expect(onProblem).not.toHaveBeenCalled();
		expect(camera.detect).toHaveBeenCalledOnce();
	});

	it('stops a camera that only starts after being closed (e.g. during the permission prompt)', async () => {
		let grant!: () => void;
		const camera = fakeCamera();
		camera.env.mediaDevices!.getUserMedia = vi.fn(
			() => new Promise<MediaStream>((resolve) => (grant = () => resolve(camera.stream)))
		);
		const { scan, onScanning } = start(camera);
		await vi.advanceTimersByTimeAsync(0);

		scan.stop();
		grant();
		await vi.advanceTimersByTimeAsync(0);

		expect(camera.track.stop).toHaveBeenCalled();
		expect(camera.video.srcObject).toBeNull();
		expect(onScanning).not.toHaveBeenCalled();
	});

	it('releases the camera when the page is hidden', async () => {
		const camera = fakeCamera();
		const { onProblem } = start(camera);
		await vi.advanceTimersByTimeAsync(300);

		camera.hide();

		expect(onProblem).toHaveBeenCalledExactlyOnceWith('interrupted');
		expect(camera.track.stop).toHaveBeenCalled();
		const calls = camera.detect.mock.calls.length;
		await vi.advanceTimersByTimeAsync(1_000);
		expect(camera.detect).toHaveBeenCalledTimes(calls);
	});

	it('hints when nothing has been found for a while, but keeps looking', async () => {
		const camera = fakeCamera();
		const { onSlow, onDetected } = start(camera);

		await vi.advanceTimersByTimeAsync(4_900);
		expect(onSlow).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(200);
		expect(onSlow).toHaveBeenCalledOnce();

		camera.detect.mockResolvedValueOnce([{ rawValue: '5012345678900' }]);
		await vi.advanceTimersByTimeAsync(200);
		expect(onDetected).toHaveBeenCalledOnce();
	});

	it('stop() is safe to call twice', async () => {
		const camera = fakeCamera();
		const { scan } = start(camera);
		await vi.advanceTimersByTimeAsync(0);

		scan.stop();
		scan.stop();
		expect(camera.track.stop).toHaveBeenCalledOnce();
	});
});

describe('problemFromError', () => {
	it.each([
		['NotAllowedError', 'denied'],
		['SecurityError', 'denied'],
		['NotFoundError', 'no-camera'],
		['OverconstrainedError', 'no-camera'],
		['NotReadableError', 'busy'],
		['SomethingElse', 'failed']
	])('maps %s to %s', (name, problem) => {
		expect(problemFromError(new DOMException('x', name))).toBe(problem);
	});

	it('copes with a non-error being thrown', () => {
		expect(problemFromError(undefined)).toBe('failed');
	});
});
