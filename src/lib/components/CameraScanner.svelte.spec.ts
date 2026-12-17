import { page, userEvent } from 'vitest/browser';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { render } from 'vitest-browser-svelte';
import CameraScanner from './CameraScanner.svelte';

const BARCODE = '5012345678900';

// Each detect() call answers with the next entry - [] means nothing in frame.
let reads: string[][];
let detectCalls: number;

class FakeBarcodeDetector {
	static async getSupportedFormats() {
		return ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'qr_code'];
	}
	async detect() {
		detectCalls += 1;
		return (reads.shift() ?? []).map((rawValue) => ({ rawValue, format: 'ean_13' }));
	}
}

// A <video> only accepts a real MediaStream, so the "camera" is a canvas
// stream - its track's stop() is what "camera released" means.
function fakeCameraStream() {
	const canvas = document.createElement('canvas');
	canvas.getContext('2d');
	const stream = canvas.captureStream();
	const [track] = stream.getVideoTracks();
	return { stream, stop: vi.spyOn(track, 'stop') };
}

let camera: ReturnType<typeof fakeCameraStream>;
let getUserMedia: MockInstance<MediaDevices['getUserMedia']>;

const openButton = () => page.getByRole('button', { name: 'Scan with camera' });
const dialog = () => document.querySelector('dialog')!;

async function openScanner() {
	const onScan = vi.fn();
	const { unmount } = render(CameraScanner, { onScan });
	await openButton().click();
	return { onScan, unmount };
}

beforeEach(() => {
	reads = [];
	detectCalls = 0;
	camera = fakeCameraStream();
	vi.stubGlobal('BarcodeDetector', FakeBarcodeDetector);
	getUserMedia = vi.spyOn(navigator.mediaDevices, 'getUserMedia').mockResolvedValue(camera.stream);
	// A canvas stream has no frame until something paints it - pretend the
	// video always has one so detection runs straight away.
	vi.spyOn(HTMLMediaElement.prototype, 'readyState', 'get').mockReturnValue(
		HTMLMediaElement.HAVE_ENOUGH_DATA
	);
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe('CameraScanner.svelte', () => {
	it('offers the camera when the browser can read barcodes', async () => {
		render(CameraScanner, { onScan: vi.fn() });

		await expect.element(openButton()).toBeVisible();
	});

	it('shows no button when the browser has no BarcodeDetector', async () => {
		vi.stubGlobal('BarcodeDetector', undefined);
		render(CameraScanner, { onScan: vi.fn() });

		await expect.element(openButton()).not.toBeInTheDocument();
	});

	it('shows no button without camera access (e.g. a plain-HTTP page)', async () => {
		vi.spyOn(navigator, 'mediaDevices', 'get').mockReturnValue(
			undefined as unknown as MediaDevices
		);
		render(CameraScanner, { onScan: vi.fn() });

		await expect.element(openButton()).not.toBeInTheDocument();
	});

	it('reads a barcode, hands over the digits and releases the camera', async () => {
		reads = [[], [BARCODE]];
		const { onScan } = await openScanner();

		await vi.waitFor(() => expect(onScan).toHaveBeenCalledWith(BARCODE));
		expect(getUserMedia).toHaveBeenCalledWith({
			audio: false,
			video: { facingMode: { ideal: 'environment' } }
		});
		expect(camera.stop).toHaveBeenCalled();
		await vi.waitFor(() => expect(dialog().open).toBe(false));
	});

	it('reports a barcode seen on several frames only once', async () => {
		reads = [[BARCODE, BARCODE], [BARCODE], [BARCODE]];
		const { onScan } = await openScanner();

		await vi.waitFor(() => expect(onScan).toHaveBeenCalled());
		await new Promise((resolve) => setTimeout(resolve, 500));

		expect(onScan).toHaveBeenCalledTimes(1);
		expect(detectCalls).toBe(1);
	});

	it('explains a refused camera permission and offers to try again', async () => {
		getUserMedia.mockRejectedValue(new DOMException('Permission denied', 'NotAllowedError'));
		const { onScan } = await openScanner();

		await expect.element(page.getByText(/camera access was refused/i)).toBeVisible();
		await expect.element(page.getByRole('button', { name: 'Try again' })).toBeVisible();
		expect(onScan).not.toHaveBeenCalled();
	});

	it('explains a missing camera', async () => {
		getUserMedia.mockRejectedValue(new DOMException('Not found', 'NotFoundError'));
		await openScanner();

		await expect.element(page.getByText(/no camera was found/i)).toBeVisible();
	});

	it('releases the camera when closed and returns focus to the button', async () => {
		await openScanner();
		await expect.element(page.getByText(/point the camera/i)).toBeVisible();

		await page.getByRole('button', { name: 'Close' }).click();

		expect(camera.stop).toHaveBeenCalled();
		await vi.waitFor(() => expect(dialog().open).toBe(false));
		await expect.element(openButton()).toHaveFocus();
	});

	it('releases the camera on Escape', async () => {
		await openScanner();
		await expect.element(page.getByText(/point the camera/i)).toBeVisible();

		await userEvent.keyboard('{Escape}');

		await vi.waitFor(() => expect(camera.stop).toHaveBeenCalled());
		await expect.element(openButton()).toHaveFocus();
	});

	it('releases the camera when the page is hidden', async () => {
		await openScanner();
		await expect.element(page.getByText(/point the camera/i)).toBeVisible();

		vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
		document.dispatchEvent(new Event('visibilitychange'));

		expect(camera.stop).toHaveBeenCalled();
		await expect
			.element(page.getByText(/turned off while mediate was in the background/i))
			.toBeVisible();
	});

	it('releases the camera when unmounted (e.g. navigating away)', async () => {
		const { unmount } = await openScanner();
		await expect.element(page.getByText(/point the camera/i)).toBeVisible();

		await unmount();

		expect(camera.stop).toHaveBeenCalled();
	});
});
