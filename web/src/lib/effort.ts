import { num, plural } from './format';
import type { Effort, PR } from './types';
import { headOf } from './pr';

// The server estimates how long reviewing a diff takes and its level; the
// page says what the level means.

export const EFFORT_MEANING: Record<string, string> = {
  XS: 'a quick look',
  S: 'one short sitting',
  M: 'one full sitting, the most one review covers well',
  L: 'several sittings, up to half a day',
  XL: 'more than half a day: review it in parts, or ask to split it',
};
export const EFFORT_LEVELS = Object.keys(EFFORT_MEANING); // XS to XL
// EFFORT_SHORT is what a level means in a few words, in the effort menu.
export const EFFORT_SHORT: Record<string, string> = { XS: 'a quick look', S: 'one short sitting', M: 'one full sitting', L: 'up to half a day', XL: 'more than half a day' };
export const NO_ESTIMATE = 'No review effort estimate yet: dejadiff synced this revision before it estimated effort, '
  + 'and estimates it on its next sync.';

// estimated tells whether the latest revision of a tracked pull request, the
// one the list sizes, has its review effort estimate.
export function estimated(pr: PR) {
  const r = (pr.revisions || []).findLast((r) => !r.missing);
  return !r || Boolean(r.effort);
}

const lines = (n: number) => `${num(n)} ${n === 1 ? 'line' : 'lines'}`;

// readingTime rounds a review's minutes as a person would say them: to five
// minutes from a quarter of an hour, to half hours from an hour.
export function readingTime(minutes: number) {
  if (minutes < 15) return plural(minutes, 'minute');
  const five = Math.round(minutes / 5) * 5;
  if (five < 60) return `${five} minutes`;
  const hours = Math.round(minutes / 30) / 2;
  return `${hours} ${hours === 1 ? 'hour' : 'hours'}`;
}

// effortTime is readingTime in short, for chips: "~45 min", "~1.5 h".
export function effortTime(minutes: number) {
  if (minutes < 15) return `~${Math.max(1, minutes)} min`;
  const five = Math.round(minutes / 5) * 5;
  if (five < 60) return `~${five} min`;
  return `~${Math.round(minutes / 30) / 2} h`;
}

// totalTime is the review time of several pull requests, summed: "~45 min",
// "~2h10", "~3h".
export function totalTime(minutes: number) {
  if (minutes < 60) return `~${minutes} min`;
  const m = minutes % 60;
  return `~${Math.floor(minutes / 60)}h${m ? String(m).padStart(2, '0') : ''}`;
}

// effortTitle says what a review effort of what, like "r5 against its
// base", means, and what it counted.
export function effortTitle(e: Effort, what: string) {
  const left = [
    (e.generated ?? 0) > 0 && `${plural(e.generated!, 'generated, vendored or lock file')} (${lines(e.generatedLines ?? 0)})`,
    (e.renames ?? 0) > 0 && plural(e.renames!, 'pure rename'),
    (e.deletedLines ?? 0) > 0 && `${lines(e.deletedLines!)} of deleted files`,
  ].filter(Boolean);
  return [
    `Review effort ${e.level}: ${EFFORT_MEANING[e.level]}`,
    e.minutes > 0 ? `About ${readingTime(e.minutes)} to review ${what}` : `Nothing to read line by line in ${what}`,
    `Counted ${lines(e.additions)} added and ${num(e.deletions)} removed in ${plural(e.files, 'file')}: `
      + 'a removed line counts half, a file a minute',
    (e.moved ?? 0) > 0 && `${lines(e.moved!)} moved within the diff count once, as removed lines`,
    left.length > 0 && `Left out ${left.join(', ')}`,
  ].filter(Boolean).join('\n');
}

// effortBrief is a review effort in a few letters: "M ~45 min".
export const effortBrief = (e?: Effort | null) => e?.level && (e.minutes > 0 ? `${e.level} ${effortTime(e.minutes)}` : e.level);

// sinceHolds tells whether a tracked pull request's estimate since the
// review holds: for the review and the head it was made with.
export const sinceHolds = (pr: PR) => Boolean(pr.reviewed) && pr.sinceReview?.from === pr.reviewed && pr.sinceReview?.to === headOf(pr);

// EFFORT_BG tints the badge of a level in its colour.
export const EFFORT_BG: Record<string, string> = {
  XS: 'bg-success/12 border-success/30',
  S: 'bg-success/12 border-success/30',
  M: 'bg-info/12 border-info/30',
  L: 'bg-warning/12 border-warning/30',
  XL: 'bg-danger/12 border-danger/30',
};

// EFFORT_TONE colours a level, from a quick look to a long read.
export const EFFORT_TONE: Record<string, string> = {
  XS: 'text-success',
  S: 'text-success',
  M: 'text-info',
  L: 'text-warning',
  XL: 'text-danger',
};
