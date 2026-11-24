// Small helpers to write numbers, times and commits, as the old app.js did.

const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (s: unknown) => String(s).replace(/[&<>"']/g, (c) => ESC[c]);
export const short = (sha?: string | null) => (sha || '').slice(0, 7);
// num writes a count with a thousands separator, the same in every browser.
export const num = (n: number) => n.toLocaleString('en-US');
export const plural = (n: number, word: string, many = `${word}s`) => `${num(n)} ${n === 1 ? word : many}`;

export function ago(iso?: string | null) {
  const t = Date.parse(iso || '');
  if (!(t > 0)) return '';
  const s = (Date.now() - t) / 1000;
  const units: [number, string][] = [[31536000, 'year'], [2592000, 'month'], [86400, 'day'], [3600, 'hour'], [60, 'minute']];
  for (const [secs, unit] of units) {
    if (s >= secs * 0.95) return `${plural(Math.round(s / secs), unit)} ago`;
  }
  return 'just now';
}

export function when(iso?: string | null) {
  const t = Date.parse(iso || '');
  return t > 0 ? new Date(t).toLocaleString() : '';
}

// shortAge is ago in a few letters, for the narrow columns: 5m, 3h, 2d, 4mo.
export function shortAge(iso?: string | null) {
  const t = Date.parse(iso || '');
  if (!(t > 0)) return '';
  const s = (Date.now() - t) / 1000;
  const units: [number, string][] = [[31536000, 'y'], [2592000, 'mo'], [604800, 'w'], [86400, 'd'], [3600, 'h'], [60, 'm']];
  for (const [secs, unit] of units) {
    if (s >= secs * 0.95) return `${Math.round(s / secs)}${unit}`;
  }
  return 'now';
}

// escaped tells an Escape meant for the page from one that cancels an input
// method's composition, which Safari and Chrome on macOS also report as Escape.
export const escaped = (e: { key: string; keyCode: number; isComposing?: boolean; nativeEvent?: { isComposing?: boolean } }) =>
  e.key === 'Escape' && !e.isComposing && !e.nativeEvent?.isComposing && e.keyCode !== 229;
