// @ts-nocheck
/* The AI review of a pull request, on its page.

   Open Code Review, the ocr command, reviews the diff shown when asked. Its
   place is a tab of the left column, beside Files and Revisions, so the diff
   stays in view: what it will read and where the code goes, then how far it
   is and what the model is doing, then its findings, to go through one by
   one. Each finding is under its line in the diff too, and becomes a draft
   of your review or is dismissed: none reaches GitHub otherwise. The header
   says how it goes, as it does for the checks, and so do the list and the
   top bar (features/shell/aireviews.ts), so it needs no waiting for. */

import { aiChosen, aiFix, aiMatch, aiModels, aiPrompt, aiSays, aiWith, attention, elapsed, problem, stepWords } from '@/lib/aireview';
import { ago, when } from '@/lib/format';
import { aiKey, aiOnScreen, aiWanted, pollAIReviews } from '@/features/shell/aireviews';
import { local } from '@/lib/store';
import { hasSuggestion } from '@/lib/suggestion';
import { linesWhere } from '@/lib/threadspot';
import {
  api, countSummary, current, draftsOf, drawReview, el, escaped, jumpToFile, keepFocus, num, openReview, plural, prHash, prPath, renderHeader, renderSideTabs,
  revByN, revName, roveStop, say, scrollToLine, setRoom, short, showReview, showSideAI, takeReview, upFirst, withCode,
} from './engine.js';

const aiPath = (page) => `${prPath(page.pr)}/ai-review`;
export const aiFindings = (page) => (page.ai?.findings || []).filter((f) => !f.state);
const running = (page) => page.ai?.status === 'running';

// SPARK is the mark of the AI review everywhere: a big spark and a small one.
const SPARK = '<svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor"><path d="M6.5 2 8 6.5 12.5 8 8 9.5 6.5 14 5 9.5.5 8 5 6.5ZM13 .5l.7 1.8 1.8.7-1.8.7L13 5.5l-.7-1.8-1.8-.7 1.8-.7Z"/></svg>';
const spark = () => el('span', { class: 'spark', 'aria-hidden': 'true', html: SPARK });
const spinner = () => el('span', { class: 'ai-spin', 'aria-hidden': 'true' });

// aiScope is the diff shown, as a review of it is asked for: its sides, and
// how the page names it and goes back to it.
export function aiScope(page, from, to) {
  const { pr, sel } = page;
  return sel.commit
    ? { from, to, label: `commit ${short(sel.commit)}`, view: prHash(pr, sel.range ? { from: sel.range.from, to: sel.range.to, commit: sel.commit } : { commit: sel.commit, rev: sel.rev }) }
    : { from, to, label: `${revName(sel.from)} → ${revName(sel.to)}`, view: prHash(pr, { from: sel.from, to: sel.to, tab: sel.tab === 'base' ? 'base' : null }) };
}

// takeAI shows the AI review the server answered with, and asks again in a
// moment as long as it runs.
function takeAI(page, ai) {
  const findings = JSON.stringify(aiFindings(page));
  const was = page.ai?.status;
  page.ai = ai;
  clearTimeout(page.aiTimer);
  if (current !== page) return;
  if (running(page)) page.aiTimer = setTimeout(() => current === page && loadAI(page), 1000);
  if (was !== ai.status) pollAIReviews();
  if (JSON.stringify(aiFindings(page)) !== findings) drawReview(page);
  drawAI(page);
}

// loadAI asks for the AI review of the pull request, and opens it when it
// was asked for from elsewhere. While one runs, a failed ask is tried again:
// dejadiff may be restarting, and then says the review was interrupted.
export async function loadAI(page) {
  try {
    const ai = await api(aiPath(page));
    page.aiLost = false;
    takeAI(page, ai);
  } catch {
    if (current !== page) return;
    page.aiLost = running(page);
    if (page.aiLost) page.aiTimer = setTimeout(() => current === page && loadAI(page), 3000);
    drawAI(page);
  }
  if (current === page) takeWanted(page);
}

// takeWanted opens the AI review when another page, or the top bar, asked
// for the one of this pull request.
function takeWanted(page) {
  if (!page.ai || aiWanted.get() !== aiKey(page.pr)) return;
  aiWanted.set('');
  openAI(page);
}
aiWanted.subscribe(() => current?.pr && takeWanted(current));

// openAI shows the AI review in the left column.
export function openAI(page) {
  if (page.roomOpen) setRoom(page, false);
  showSideAI(page);
  drawAI(page);
  page.aiPanel.querySelector('button.primary, .ai-item')?.focus({ preventScroll: true });
}

async function call(page, method, path = '', body) {
  if (page.aiBusy) return;
  page.aiBusy = true;
  page.aiError = '';
  try {
    takeAI(page, await api(aiPath(page) + path, { method, body }));
  } catch (err) {
    page.aiError = err.message;
    drawAI(page);
  } finally {
    page.aiBusy = false;
  }
}

const start = (page) => page.aiDiff && call(page, 'POST', '', { ...page.aiDiff, ...chosen(page) });

// ---------- the model ----------
//
// A review runs with the model ocr is set to, or another one chosen here,
// which this browser keeps for the next ones: ocr's own settings stay as
// they are. The models offered are those ocr names, those the provider says
// it has, and those typed before.

const CHOICE = 'dejadiff:ai-model';
const TYPED = 'dejadiff:ai-models'; // the models typed, by provider
const chosen = (page) => aiChosen(local.get(CHOICE, null), page.aiProviders || []);

// loadProviders asks which providers ocr has, each time the tab opens, as
// they are set in a terminal, then each of them for its models: the ones ocr
// names are there meanwhile, and stay when a provider has no list.
async function loadProviders(page) {
  try {
    page.aiProviders = await api('/ai-providers');
    page.aiProvidersError = '';
  } catch (err) {
    page.aiProviders ||= [];
    page.aiProvidersError = err.message;
  }
  drawAI(page);
  const asked = (page.aiAsked ||= new Map()); // { models } or { error }, by provider
  await Promise.all(page.aiProviders.filter((p) => p.asks).map(async (p) => {
    try {
      asked.set(p.name, { models: await api(`/ai-providers/${encodeURIComponent(p.name)}/models`) });
    } catch (err) {
      asked.set(p.name, { ...asked.get(p.name), error: err.message });
    }
    page.aiPicker?.update();
  }));
}

// modelField is the choice of the model, over the button that starts a
// review, with where the code goes with it. The picker is one node for the
// page, which a redraw of the tab puts back as it was, open or not.
function modelField(page) {
  const list = page.aiProviders;
  if (!list) return null;
  const { provider } = aiWith(chosen(page), list);
  page.aiPicker ||= modelPicker(page);
  page.aiPicker.update();
  return el('div', { class: 'ai-model' },
    el('span', { class: 'ai-label' }, 'Model'), page.aiPicker,
    el('p', { class: 'muted small' }, 'The code goes to ', provider ? [el('b', {}, provider.title || provider.name), provider.host && ` (${provider.host})`] : 'the provider set in ocr', '.'),
    !list.length && !page.aiProvidersError && [el('p', { class: 'small' }, 'No provider is set in ocr yet. Set one in a terminal, then open this tab again:'), command(ocrCommand(page, 'ocr config provider'))],
    page.aiProvidersError && el('p', { class: 'error small' }, `Could not read the models set in ocr: ${page.aiProvidersError}`));
}

// modelPicker is a button that names the model and opens, under it, a search
// over the models of every provider: a name that is none of them can be used
// as typed. The arrows go from the search to the models, Enter picks.
function modelPicker(page) {
  const query = el('input', { type: 'text', class: 'filter-text', placeholder: 'Search, or type a name', 'aria-label': 'Search the models', spellcheck: 'false', autocomplete: 'off', maxlength: '200', 'data-key': 'ai:model-q' });
  const rows = el('div', { class: 'ai-pick-list' });
  const summary = el('summary', { 'data-key': 'ai:model' });
  const box = el('details', { class: 'ai-pick' }, summary, el('div', { class: 'ai-pick-panel' }, query, rows));
  const pick = (choice, typed) => {
    if (typed) {
      const all = local.get(TYPED, {});
      const name = choice.provider || '';
      local.set(TYPED, { ...all, [name]: [...new Set([choice.model, ...(all[name] || [])])].slice(0, 8) });
    }
    local.set(CHOICE, choice);
    query.value = '';
    box.open = false;
    drawAI(page);
    summary.focus();
  };
  const draw = () => {
    const list = page.aiProviders || [];
    const choice = chosen(page);
    const own = aiWith({}, list);
    const typed = local.get(TYPED, {});
    const q = query.value.trim();
    const row = (choiceOf, text, { on, note, typing } = {}) => el('button', { type: 'button', class: `ai-pick-row${on ? ' on' : ''}`, 'aria-pressed': String(Boolean(on)), title: text, onclick: () => pick(choiceOf, typing) },
      el('span', { class: 'name' }, text), note && el('span', { class: 'muted' }, note));
    const same = (p, m) => (choice.model ? choice.provider === p && choice.model === m : p === own.provider?.name && m === own.model);
    const groups = (list.length ? list : [{ name: '', models: [] }]).map((p) => {
      const got = page.aiAsked?.get(p.name);
      const names = aiModels(p, got?.models, typed[p.name]);
      if (choice.model && (choice.provider || '') === p.name && !names.includes(choice.model)) names.unshift(choice.model);
      const shown = names.filter((m) => aiMatch(m, q));
      // ocr's own model, picked, follows what ocr is set to later.
      const line = (m) => (p.default && m === own.model ? row(null, m, { on: same(p.name, m), note: 'set in ocr' })
        : row(p.name ? { provider: p.name, model: m } : { model: m }, m, { on: same(p.name || undefined, m) }));
      const why = p.asks && (!got ? 'Asking it for its models…' : got.error && `Only the models ocr knows: ${got.error}`);
      return [
        list.length > 1 && (shown.length > 0 || (!q && why)) && el('div', { class: 'ai-label' }, p.title || p.name),
        !p.name && !q && row(null, 'The one set in ocr', { on: !choice.model }),
        shown.map(line),
        q && !p.only && !names.includes(q) && row(p.name ? { provider: p.name, model: q } : { model: q }, `Use “${q}”`, { note: p.name && `on ${p.title || p.name}`, typing: true }),
        !q && why && el('p', { class: 'muted small' }, why),
      ];
    });
    keepFocus(rows, () => rows.replaceChildren(...groups.flat(Infinity).filter(Boolean)), query);
  };
  box.update = () => {
    const { model } = aiWith(chosen(page), page.aiProviders || []);
    summary.replaceChildren(el('span', { class: 'name' }, model || 'The one set in ocr'), el('span', { class: 'chevron', 'aria-hidden': 'true' }));
    summary.title = 'Choose the model of the next review';
    summary.setAttribute('aria-label', `Model: ${model || 'the one set in ocr'}`);
    if (box.open) draw();
  };
  box.addEventListener('toggle', () => {
    if (!box.open) return;
    draw();
    query.focus({ preventScroll: true });
    // Whole on screen: it often opens at the foot of the window.
    box.scrollIntoView({ block: 'center' });
  });
  query.addEventListener('input', draw);
  box.addEventListener('keydown', (e) => {
    if (escaped(e)) {
      e.stopPropagation();
      box.open = false;
      summary.focus();
      return;
    }
    if (e.target === summary) return;
    const all = [...rows.querySelectorAll('button')];
    const i = all.indexOf(e.target);
    if (e.key === 'ArrowDown') all[i + 1]?.focus();
    else if (e.key === 'ArrowUp') (all[i - 1] || query).focus();
    else if (e.key === 'Enter' && e.target === query && !e.isComposing) {
      if (query.value.trim()) all[0]?.click();
    } else return;
    e.preventDefault();
  });
  return box;
}

// A click elsewhere closes the picker.
document.addEventListener('click', (e) => {
  const box = current?.aiPicker;
  if (box?.open && !e.composedPath().includes(box)) box.open = false;
});

// ---------- where the page says how it goes ----------

// aiButton is the bar's: it opens the review, and says how it goes.
export function aiButton(page) {
  page.aiButton = el('button', { class: 'btn ai', type: 'button', 'data-key': 'ai-review', onclick: () => openAI(page) });
  drawAIButton(page);
  return page.aiButton;
}

function drawAIButton(page) {
  if (!page.aiButton) return;
  const { ai } = page;
  const { total, files = [] } = ai?.progress || {};
  const n = aiFindings(page).length;
  page.aiButton.replaceChildren(...(running(page)
    ? [spinner(), total ? `Reviewing ${ended(files)}/${total}` : 'Reviewing']
    : [spark(), ...countSummary('AI review', n)]));
  page.aiButton.title = ai?.status ? `AI review of ${ai.label}: ${words(page)[0]}` : 'Have AI look for bugs and risks in this diff';
}

const ended = (files) => files.filter((f) => f.state === 'done' || f.state === 'failed').length;

// words is how the review goes, as the list and the top bar say it.
const words = (page) => {
  const { status, findings = [], progress: { total, files = [] } = {} } = page.ai;
  return aiSays({ status, total, done: ended(files), findings: findings.length, open: aiFindings(page).length });
};

// aiField is the header's fact, beside the checks, a button that opens it.
export function aiField(page) {
  const { ai } = page;
  if (!ai) return null;
  const [text, tone] = ai.status ? words(page) : ['Not run yet', 'muted'];
  return el('button', { type: 'button', class: `ci-toggle ai-state t-${tone}`, 'data-key': 'ai-state', title: ai.label ? `Of ${ai.label}. Open the AI review` : 'Open the AI review', onclick: () => openAI(page) },
    running(page) ? spinner() : spark(), el('span', { class: 'ci-words' }, text));
}

// drawAI draws all of it again, the header only when what it says changed:
// one that runs is asked for every second.
export function drawAI(page) {
  if (current !== page || !page.aiPanel) return;
  drawAIButton(page);
  const says = JSON.stringify([page.ai?.status, page.ai?.status && words(page)]);
  if (says !== page.aiSaid) {
    page.aiSaid = says;
    renderHeader(page);
    renderSideTabs(page);
  }
  aiOnScreen.key = page.aiTab && !page.roomOpen ? aiKey(page.pr) : '';
  if (!page.aiTab) {
    page.aiProvidersAsked = false;
    return;
  }
  if (!page.aiProvidersAsked) {
    page.aiProvidersAsked = true;
    loadProviders(page);
  }
  const open = [...page.aiPanel.querySelectorAll('details[data-fold][open]')].map((d) => d.dataset.fold);
  keepFocus(page.aiPanel, () => page.aiPanel.replaceChildren(...panel(page).flat(Infinity).filter(Boolean)));
  for (const d of page.aiPanel.querySelectorAll('details[data-fold]')) if (open.includes(d.dataset.fold)) d.open = true;
  roveStop(page.aiPanel);
  if (page.ai && attention(page.ai) && !page.aiSeeing) {
    page.aiSeeing = true;
    api(`${aiPath(page)}/seen`, { method: 'POST' }).then((ai) => {
      page.ai.seen = ai.seen;
      pollAIReviews();
    }, () => {}).finally(() => (page.aiSeeing = false));
  }
}

// ---------- the tab ----------

const button = (key, label, onclick, { primary, title, disabled } = {}) => el('button', {
  class: `btn ${primary ? 'primary' : ''}`, type: 'button', 'data-key': `ai:${key}`, title, disabled, onclick,
}, label);
const command = (text) => el('div', { class: 'ai-command' }, el('code', {}, text),
  el('button', { class: 'btn small ctl', type: 'button', 'data-key': `ai:copy:${text}`, title: 'Copy the command', onclick: () => navigator.clipboard.writeText(text).then(() => say('Copied'), () => say('Could not copy it', true)) }, 'Copy'));
// ocrCommand is a command of ocr as it runs where dejadiff does, in its
// container too.
const ocrCommand = (page, text) => (page.ai?.shell ? `${page.ai.shell} ${text}` : text);
const head = (icon, title, ...more) => el('div', { class: 'ai-head' }, icon, el('h3', {}, title), more);
const mark = (glyph, tone) => el('span', { class: `ai-mark t-${tone}`, 'aria-hidden': 'true' }, glyph);
const fold = (key, title, ...body) => el('details', { class: 'ai-fold', 'data-fold': key }, el('summary', {}, title), body);
const LINK = () => el('a', { href: 'https://open-codereview.ai/', target: '_blank', rel: 'noopener' }, 'Open Code Review');

// panel is what the tab shows for where the review is.
function panel(page) {
  const { ai } = page;
  if (!ai) return [el('p', { class: 'muted' }, 'Loading…')];
  const wrong = page.aiError && el('p', { class: 'error small', role: 'alert' }, page.aiError);
  if (ai.status === 'running') return [runningPanel(page), wrong];
  if (ai.status === 'done') return [donePanel(page), wrong];
  if (ai.status) return [stoppedPanel(page), wrong];
  return [ai.installed ? startPanel(page) : installPanel(page), wrong];
}

const nowhere = () => el('p', { class: 'muted small' }, 'Open the Changes tab, or a commit, to review its diff.');

function startPanel(page) {
  const { aiDiff } = page;
  const files = page.fileCount;
  return [
    head(spark(), 'Have AI review this diff first'),
    el('p', {}, 'An agent reads ', aiDiff ? el('b', {}, aiDiff.label) : 'the diff', files ? ` (${plural(files, 'file')})` : '',
      ', looks around the repository for context, and points out bugs and risks line by line.'),
    files === 0 ? el('p', { class: 'muted small' }, 'This diff changes no file: compare other revisions to review something.')
      : aiDiff ? [modelField(page), button('start', 'Start review', () => start(page), { primary: true })] : nowhere(),
    el('ul', { class: 'ai-notes' },
      el('li', {}, 'It takes a few minutes. You can leave: the top bar and the list follow it.'),
      el('li', {}, 'You decide what goes in your review. Nothing is posted to GitHub by itself.'),
      el('li', {}, 'What goes out is the diff, the title and the files it reads, through ', LINK(), '.')),
  ];
}

function installPanel(page) {
  return [
    head(spark(), 'Set up the AI review'),
    el('p', {}, 'It runs ', LINK(), ', a free command line tool, with a model of your choice. It takes two steps, once, where dejadiff runs:'),
    el('ol', { class: 'ai-steps' },
      el('li', {}, 'Install it', command('npm install -g @alibaba-group/open-code-review')),
      el('li', {}, 'Choose the model provider and its key', command('ocr config provider'))),
    button('retry', 'I installed it, check again', () => call(page, 'GET'), { primary: true }),
  ];
}

// FILE_STATES are the states of a file of the review: its glyph and words.
const FILE_STATES = { reviewing: [spinner, 'under review'], checking: [spinner, 'checking its findings'], done: [() => mark('✓', 'success'), ''], failed: [() => mark('✗', 'danger'), 'could not be reviewed'] };

const fileLink = (page, path) => el('a', { href: '#', class: 'ai-path', title: path, onclick: (e) => {
  e.preventDefault();
  if (!jumpToFile(page, path)) say(`${path} is not in the diff shown`, true);
} }, el('bdi', {}, path));

function fileList(page, files) {
  return el('ul', { class: 'ai-files' }, files.map((f) => {
    const [icon, text] = FILE_STATES[f.state] || FILE_STATES.reviewing;
    return el('li', { title: text ? `${f.path}: ${text}` : f.path }, icon(), fileLink(page, f.path),
      f.state === 'done' ? el('span', { class: 'muted' }, f.findings ? plural(f.findings, 'finding') : 'nothing') : f.state !== 'reviewing' && el('span', { class: 'muted' }, f.state === 'checking' ? 'checking' : 'failed'));
  }));
}

const skippedList = (skipped = []) => skipped.length > 0 && fold('skipped', `${plural(skipped.length, 'file')} left out`,
  el('ul', { class: 'ai-files' }, skipped.map((s) => el('li', {}, el('span', { class: 'ai-path', title: s.path }, el('bdi', {}, s.path)), el('span', { class: 'muted' }, s.why)))));

function runningPanel(page) {
  const { ai } = page;
  const { total = 0, files = [], steps = [], skipped } = ai.progress || {};
  const done = ended(files);
  const found = files.reduce((n, f) => n + (f.findings || 0), 0);
  const active = files.filter((f) => f.state !== 'done' && f.state !== 'failed');
  const waiting = Math.max(0, total - files.length);
  const last = steps.at(-1);
  // What the model is doing: its last step, or, before the first, where ocr
  // is by what it said.
  const now = last ? [stepWords(last, true), last.what && el('code', {}, last.what)]
    : active.length ? [`The model is reading the changes of ${plural(active.length, 'file')}`]
      : total ? ['Sorting the files into groups that go together'] : ['Getting the diff ready'];
  const quiet = last && Date.now() - Date.parse(last.at) > 45_000;
  return [
    head(spinner(), `Reviewing ${ai.label || 'the diff'}`, el('span', { class: 'muted ai-time' }, elapsed(ai.startedAt, Date.now()))),
    el('div', { class: 'ai-bar', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': String(total || 1), 'aria-valuenow': String(done), 'aria-label': 'Files reviewed' },
      el('span', { style: `width: ${total ? Math.round((100 * done) / total) : 0}%` })),
    by(ai) || ai.progress?.model ? el('p', { class: 'ai-count' }, 'With ', by(ai) || ai.progress.model) : null,
    el('p', { class: 'ai-count' }, total ? [el('b', {}, `${num(done)} of ${plural(total, 'file')}`), ' done', found > 0 && ` · ${plural(found, 'finding')} so far`] : 'Counting the files…'),
    el('div', { class: 'ai-now' }, el('span', { class: 'ai-label' }, quiet ? 'Thinking it over since' : 'Right now'), el('p', {}, now.filter(Boolean).flatMap((x, i) => (i ? [' ', x] : [x])),
      last && el('span', { class: 'muted' }, ` · ${elapsed(last.at, Date.now())} ago`))),
    page.aiLost && el('p', { class: 'warn' }, 'dejadiff does not answer: trying again.'),
    steps.length > 1 && fold('steps', 'What it did before', el('ol', { class: 'ai-log' }, steps.slice(0, -1).reverse().map((s) => el('li', {}, stepWords(s, false), s.what && [' ', el('code', {}, s.what)])))),
    files.length > 0 && [el('span', { class: 'ai-label' }, 'Files'), fileList(page, [...active, ...files.filter((f) => !active.includes(f))])],
    waiting > 0 && files.length > 0 && el('p', { class: 'muted small' }, `${plural(waiting, 'more file')} waiting`),
    skippedList(skipped),
    el('div', { class: 'ai-foot' }, el('p', { class: 'muted small' }, 'You can leave this page: the top bar and the list follow it, and the findings wait here.'),
      button('cancel', 'Cancel', () => call(page, 'DELETE'), { title: 'Stop the review' })),
  ];
}

// scopeNote says when what was reviewed is not what is in front of you: a
// newer push, or another diff on screen.
function scopeNote(page) {
  const { ai, aiDiff, pr } = page;
  const at = (pr.revisions || []).find((r) => r.sha === ai.to)?.n;
  if (ai.newer && at) {
    return el('div', { class: 'warn ai-stale' }, el('b', {}, `r${ai.newer} was pushed since. `), `This is about r${at}. `,
      revByN(pr, at) && el('a', { href: prHash(pr, { from: at, to: ai.newer }) }, `See r${at} → r${ai.newer}`), ', and review just that.');
  }
  if (ai.view && aiDiff && aiDiff.label !== ai.label) return el('p', { class: 'muted small' }, `You are looking at ${aiDiff.label}. `, el('a', { href: ai.view }, `Go to ${ai.label}`));
  return null;
}

// by is the model that did a review, or was asked to, and its provider.
const by = (ai) => ai.model && `${ai.model}${ai.provider ? ` on ${ai.provider}` : ''}`;

const facts = (page) => {
  const { ai } = page;
  return el('p', { class: 'muted small', title: [when(ai.endedAt), ai.tokens && `${num(ai.tokens)} tokens`].filter(Boolean).join(' · ') },
    [ai.label, ai.files > 0 && plural(ai.files, 'file'), elapsed(ai.startedAt, ai.endedAt), by(ai), ago(ai.endedAt)].filter(Boolean).join(' · '));
};

// again reviews the diff shown, once more or for the first time.
const again = (page, primary) => {
  const { ai, aiDiff } = page;
  return aiDiff ? button('start', aiDiff.label === ai.label ? (ai.status === 'done' ? 'Review again' : 'Try again') : `Review ${aiDiff.label}`, () => start(page), { primary }) : null;
};

function donePanel(page) {
  const { ai } = page;
  const all = ai.findings || [];
  const open = aiFindings(page);
  const added = all.filter((f) => f.state === 'added');
  const dismissed = all.filter((f) => f.state === 'dismissed');
  const { files = [], skipped } = ai.progress || {};
  const failed = files.filter((f) => f.state === 'failed');
  const title = open.length ? `${plural(open.length, 'finding')} to go through` : all.length ? 'You went through every finding' : ai.files ? 'It found nothing to point out' : 'There was nothing to review';
  const byFile = new Map();
  for (const f of open) byFile.set(f.path, [...(byFile.get(f.path) || []), f]);
  return [
    head(open.length ? spark() : mark('✓', 'success'), title), facts(page), scopeNote(page),
    ai.error && el('div', { class: 'warn' }, failed.length ? [el('b', {}, `${plural(failed.length, 'file')} could not be reviewed: `), failed.map((f) => f.path.split('/').pop()).join(', ')] : [el('b', {}, 'Part of it could not be reviewed. '), problem(ai.error)]),
    open.length > 0 && el('p', { class: 'small' }, 'AI gets things wrong: read each on its line, then add it to your review or dismiss it.'),
    exportRow(page),
    !all.length && el('p', {}, ai.files ? 'That is no approval: it can miss things a reviewer would see.' : skipped?.length ? 'None of the changed files is of a kind it reviews.' : 'This diff changes no file.'),
    [...byFile].sort(([a], [b]) => a.localeCompare(b)).map(([path, found]) => el('section', { class: 'ai-group' }, el('h4', {}, fileLink(page, path)),
      found.sort((a, b) => (a.line || 0) - (b.line || 0)).map((f) => item(page, f)))),
    (added.length || dismissed.length) > 0 && fold('handled', [added.length && `${num(added.length)} added to your review`, dismissed.length && `${num(dismissed.length)} dismissed`].filter(Boolean).join(', '),
      el('ul', { class: 'ai-files' }, [...added, ...dismissed].map((f) => el('li', {}, el('span', { class: 'ai-path', title: f.body }, firstWords(f.body).replaceAll('`', '')),
        f.state === 'dismissed' ? el('button', { class: 'btn small ctl', type: 'button', 'data-key': `ai-undo:${f.id}`, onclick: () => call(page, 'PUT', `/findings/${f.id}`, { state: '' }) }, 'Undo') : el('span', { class: 'muted' }, 'added'))))),
    files.length > 0 && fold('files', `${plural(files.length, 'file')} reviewed`, fileList(page, files)),
    skippedList(skipped),
    aiDiffModel(page),
    el('div', { class: 'ai-foot' }, !open.length && draftsOf(page.pr).length > 0 && button('submit', 'Submit your review', () => openReview(page), { primary: true }), again(page)),
  ];
}

// aiDiffModel is the choice of the model where a review can run again.
const aiDiffModel = (page) => page.aiDiff && modelField(page);

const STOPPED = {
  failed: ['✗', 'danger', 'The review failed'],
  cancelled: ['–', 'muted', 'You cancelled the review'],
  interrupted: ['!', 'warning', 'The review was interrupted'],
};

function stoppedPanel(page) {
  const { ai } = page;
  const [glyph, tone, title] = STOPPED[ai.status];
  const { total, files = [] } = ai.progress || {};
  const fix = ai.status === 'failed' ? aiFix(ai.error || '') : null;
  return [
    head(mark(glyph, tone), title), facts(page),
    ai.status === 'interrupted' && el('p', {}, 'dejadiff stopped while it ran.'),
    fix && [el('p', { class: 'ai-problem' }, problem(ai.error || '')), el('p', {}, fix.text), fix.command && command(ocrCommand(page, fix.command))],
    total > 0 && el('p', { class: 'muted small' }, `It had reviewed ${num(files.filter((f) => f.state === 'done').length)} of ${plural(total, 'file')}. A new review starts over.`),
    aiDiffModel(page),
    el('div', { class: 'ai-foot' }, fix?.model && button('other', 'Choose another model', (e) => {
        e.stopPropagation(); // a click elsewhere closes the picker
        page.aiPicker.open = true;
      }, { primary: true }),
      page.aiDiff ? again(page, !fix?.model) : nowhere(), button('clear', 'Clear', () => call(page, 'DELETE'), { title: 'Forget this review' })),
    fix && fold('error', 'Whole message', el('pre', { class: 'ai-error' }, ai.error)),
    !ai.installed && el('p', { class: 'warn' }, 'ocr is not on the PATH of dejadiff any more.'),
  ];
}

// ---------- the findings, for a coding agent ----------

// exported are the findings to hand on: all but the ones dismissed.
export const exported = (page) => (page.ai?.status === 'done' ? page.ai.findings || [] : []).filter((f) => f.state !== 'dismissed');

// maxQuote is how many lines a finding quotes: one on more names them only.
const maxQuote = 60;

// prompt is findings as Markdown for a coding agent, with the code each is
// on, read at the commit reviewed. Code that cannot be read is left out.
async function prompt(page, findings) {
  const { ai, pr } = page;
  const quotes = new Map();
  await Promise.all(findings.map(async (f) => {
    const start = f.startLine || f.line;
    if (!f.line || f.line - start >= maxQuote) return;
    const q = new URLSearchParams({ rev: ai.to, path: f.path, start: String(start), count: String(f.line - start + 1) });
    const got = await api(`${prPath(pr)}/lines?${q}`).catch(() => null);
    if (got) quotes.set(f.id, got.lines.map((l) => l.replace(/\r$/, '')));
  }));
  return aiPrompt(pr, ai, findings, quotes);
}

// copyPrompt copies findings as a prompt. The clipboard is given the text to
// come, as a browser may refuse one that comes after the click is over.
export async function copyPrompt(page, findings) {
  const text = prompt(page, findings);
  try {
    if (window.ClipboardItem) await navigator.clipboard.write([new ClipboardItem({ 'text/plain': text.then((t) => new Blob([t], { type: 'text/plain' })) })]);
    else await navigator.clipboard.writeText(await text);
    say(`Copied ${plural(findings.length, 'finding')}: paste ${findings.length === 1 ? 'it' : 'them'} in Claude Code or another coding agent`);
  } catch (err) {
    say(`Could not copy (${err.message}): save it as a file instead`, true);
  }
}

// savePrompt downloads the same as a Markdown file.
async function savePrompt(page, findings) {
  const { ai, pr } = page;
  const url = URL.createObjectURL(new Blob([await prompt(page, findings)], { type: 'text/markdown' }));
  el('a', { href: url, download: `ai-review-${pr.repo}-${pr.number}-${short(ai.to)}.md` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

const exportRow = (page) => {
  const findings = exported(page);
  if (!findings.length) return null;
  return el('div', { class: 'ai-export' },
    el('span', { class: 'ai-label' }, `Have a coding agent, as Claude Code, work on ${findings.length === 1 ? 'it' : `these ${num(findings.length)}`}`),
    el('div', {},
      button('copy', 'Copy as prompt', () => copyPrompt(page, findings), { title: 'Copy every finding you did not dismiss, with its file, lines and code' }),
      button('save', 'Save as .md', () => savePrompt(page, findings), { title: 'The same, as a Markdown file' })));
};

// ---------- the findings ----------

const firstWords = (body) => body.replace(/^(`{3,})[\s\S]*?^\1$/gm, '').replace(/\s+/g, ' ').trim();
const where = (f) => (f.line ? upFirst(linesWhere(f.startLine, f.line)) : 'The file');

// item is a finding in the tab: its first words, a link to it in the diff,
// where it is read whole.
function item(page, f) {
  const act = (name, label, title) => el('button', { class: 'btn small ctl', type: 'button', 'data-key': `ai-tab-${name}:${f.id}`, title, onclick: () => aiAct(page, f.id, name) }, label);
  return el('div', { class: `ai-finding-item${page.aiPicked === f.id ? ' on' : ''}` },
    el('a', { class: 'ai-item', href: '#', 'data-key': `ai-item:${f.id}`, title: 'Read it in the diff', onclick: (e) => {
      e.preventDefault();
      goFinding(page, f);
    } }, el('span', { class: 'ai-where' }, where(f), hasSuggestion(f.body) && ' · suggests a change'), el('span', { class: 'ai-text' }, withCode(firstWords(f.body)))),
    el('div', { class: 'ai-acts' }, act('add', 'Add to review', 'Make it a draft of your review, to edit and post with it'), act('dismiss', 'Dismiss', 'Take it off; you can undo it'),
      el('button', { class: 'btn small ctl', type: 'button', 'data-key': `ai-copy:${f.id}`, title: 'Copy it as a prompt for Claude Code or another coding agent', onclick: () => copyPrompt(page, [f]) }, 'Copy')));
}

// goFinding shows a finding in the diff, under its line or over its file.
function goFinding(page, f) {
  page.aiPicked = f.id;
  drawAI(page);
  const found = jumpToFile(page, f.path, f, (section) => {
    const card = section.querySelector(`[data-ai="${CSS.escape(f.id)}"]`);
    if (!card) return;
    if (!card.closest('.note-row')) scrollToLine(card);
    card.classList.add('flash');
    card.addEventListener('animationend', () => card.classList.remove('flash'), { once: true });
  });
  if (!found) say(page.ai.view ? `${f.path} is not in the diff shown: go to ${page.ai.label} from the AI review` : `${f.path} is not in the diff shown`, true);
}

// aiFindingBox is a finding whole, in the diff, which draws it as HTML
// without handlers: aiAct runs its buttons.
export function aiFindingBox(page, f) {
  const act = (name, label, title) => el('button', { class: 'btn small ctl', type: 'button', 'data-act': name, 'data-key': `ai-${name}:${f.id}`, title }, label);
  const original = f.line && f.blob && hasSuggestion(f.body) ? aiLines(page, f) : null;
  return el('div', { class: 'comment-draft ai-finding', 'data-ai': f.id },
    el('div', { class: 'draft-head' }, spark(), el('b', {}, 'AI review'), el('span', {}, `on ${f.line ? linesWhere(f.startLine, f.line) : 'the file'}`), el('span', { class: 'spacer' }),
      act('add', 'Add to review', 'Make it a draft of your review, to edit and post with it'), act('dismiss', 'Dismiss', 'Take it off; the AI review tab can undo it')),
    el('div', { class: 'draft-body' }, withCode(f.body, original)));
}

// aiLines are the lines a finding's suggestion replaces, null until read:
// the findings draw again once they are.
function aiLines(page, f) {
  const lines = (page.aiLines ||= new Map());
  const start = f.startLine || f.line;
  if (!lines.has(f.id)) {
    lines.set(f.id, null);
    const q = new URLSearchParams({ rev: page.ai.to, path: f.path, start: String(start), count: String(f.line - start + 1) });
    api(`${prPath(page.pr)}/lines?${q}`).then((got) => {
      lines.set(f.id, got.lines.map((l) => l.replace(/\r$/, '')));
      f.read = true; // the diff draws a note again only when it changed
      if (current === page) drawReview(page);
    }, () => {});
  }
  return lines.get(f.id);
}

// aiAct runs a button of a finding: Add to review makes it a draft on its
// lines, or on its file when GitHub takes no comment on them.
export async function aiAct(page, id, act) {
  const f = aiFindings(page).find((x) => x.id === id);
  if (!f || page.aiBusy) return;
  if (act === 'dismiss') {
    await call(page, 'PUT', `/findings/${id}`, { state: 'dismissed' });
    return;
  }
  page.aiBusy = true;
  const draft = (body) => api(`${prPath(page.pr)}/drafts`, { method: 'POST', body });
  try {
    let review;
    try {
      review = await draft(f.line ? { path: f.path, startLine: f.startLine, line: f.line, side: 'RIGHT', blob: f.blob, body: f.body } : { path: f.path, body: f.body });
    } catch (err) {
      if (!f.line || !/not in (one hunk of )?the pull request's diff/.test(err.message)) throw err;
      // A suggestion replaces the lines commented on: on a file, it is code to read.
      review = await draft({ path: f.path, body: `${where(f)}: ${f.body.replace(/^(`{3,})suggestion$/m, '$1')}` });
      say('GitHub takes no comment on those lines: added on the file');
    }
    takeReview(page, review);
    takeAI(page, await api(`${aiPath(page)}/findings/${id}`, { method: 'PUT', body: { state: 'added' } }));
    showReview(page);
  } catch (err) {
    alert(`Could not add the finding to your review: ${err.message}`);
  } finally {
    page.aiBusy = false;
  }
}
