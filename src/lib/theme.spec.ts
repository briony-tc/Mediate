import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { initTheme } from './theme';

// app.html repeats initTheme()'s rule inline to avoid a flash - run both.
const inline = readFileSync('src/app.html', 'utf8').match(/<script>([\s\S]*?)<\/script>/)![1];

function run(init: () => void, installed: boolean, phoneDark: boolean, stored: string | null) {
	let dark: boolean | undefined;
	let bar: string | undefined;
	vi.stubGlobal('matchMedia', (q: string) => ({
		matches: q.includes('standalone') ? installed : phoneDark
	}));
	vi.stubGlobal('localStorage', { getItem: () => stored });
	vi.stubGlobal('document', {
		documentElement: { classList: { toggle: (_: string, on: boolean) => (dark = on) } },
		querySelector: () => ({ setAttribute: (_: string, value: string) => (bar = value) })
	});
	init();
	return { dark, bar };
}

const DARK = { dark: true, bar: '#0f1a23' };
const LIGHT = { dark: false, bar: '#f4fafd' };

afterEach(() => vi.unstubAllGlobals());

describe.each([
	['initTheme', initTheme],
	['app.html inline script', new Function(inline) as () => void]
])('%s', (_, init) => {
	it('follows the phone in the installed app, whatever was saved', () => {
		expect(run(init, true, false, 'dark')).toEqual(LIGHT);
		expect(run(init, true, true, 'light')).toEqual(DARK);
	});

	it('keeps the saved choice on the website', () => {
		expect(run(init, false, false, 'dark')).toEqual(DARK);
		expect(run(init, false, true, 'light')).toEqual(LIGHT);
		expect(run(init, false, true, null)).toEqual(DARK);
	});
});
