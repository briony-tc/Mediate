import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';

/**
 * Browsers can't play what MakeMKV writes (MPEG-2/VC-1 video, AC3/DTS audio),
 * so watching a rip means converting it as it plays. Nothing is written to
 * disk. Needs ffmpeg and ffprobe on the PATH - the Docker image has them.
 */

/** Length in seconds, or null if ffprobe is missing or can't read the file. */
export async function videoLength(path: string): Promise<number | null> {
	try {
		const { stdout } = await promisify(execFile)(
			'ffprobe',
			['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path],
			{ timeout: 15_000 }
		);
		const seconds = Number.parseFloat(stdout);
		return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
	} catch {
		return null;
	}
}

// ponytail: a fixed cap, so a few open tabs can't slow a rip down. Make it a
// setting if anyone needs more than two people watching at once.
const MAX_STREAMS = 2;
let streams = 0;

/** A small MP4 of the video from `start` seconds on, or null if too many are playing. */
export function convertFrom(path: string, start: number): ReadableStream<Uint8Array> | null {
	if (streams >= MAX_STREAMS) return null;
	streams++;

	const ffmpeg = spawn(
		'ffmpeg',
		// prettier-ignore
		[
			'-v', 'error', '-nostdin',
			'-ss', String(start), '-i', path,
			'-map', '0:v:0', '-map', '0:a:0?', '-sn', '-dn',
			'-vf', "yadif=deint=interlaced,scale=-2:'min(480,trunc(ih/2)*2)'",
			'-c:v', 'libx264', '-preset', 'veryfast', '-crf', '24', '-pix_fmt', 'yuv420p',
			'-g', '50', '-threads', '2',
			'-c:a', 'aac', '-ac', '2', '-b:a', '128k',
			'-movflags', 'frag_keyframe+empty_moov+default_base_moof',
			'-f', 'mp4', 'pipe:1'
		],
		{ stdio: ['ignore', 'pipe', 'pipe'] }
	);
	let over = false;
	const finish = () => {
		if (!over) streams--;
		over = true;
	};
	ffmpeg.stderr.on('data', (line) => console.error(`[video] ${String(line).trim()}`));
	ffmpeg.on('close', finish);

	const output = ffmpeg.stdout[Symbol.asyncIterator]();
	return new ReadableStream({
		start(controller) {
			ffmpeg.on('error', (err) => {
				finish();
				console.error('[video] could not run ffmpeg:', err.message);
				try {
					controller.error(err);
				} catch {
					// already closed by the reader
				}
			});
		},
		// Pulled, not pushed: when the browser has buffered enough, ffmpeg waits.
		async pull(controller) {
			const { value, done } = await output.next();
			if (done) controller.close();
			else controller.enqueue(value);
		},
		cancel() {
			ffmpeg.kill('SIGKILL');
		}
	});
}
