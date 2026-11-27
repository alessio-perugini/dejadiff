import { type FormEvent, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { type Landing, landing, loadMergeState, merge, rerun, updateBranch } from '@/lib/landing';
import { firstMethod, MERGE_WORDS, type MergeMethod, mergeOffer, type MergeState, UPDATE_WORDS, type UpdateMethod } from '@/lib/merge';
import { useStore } from '@/lib/store';

// LandingDialog asks before each write that lands a pull request: Merge,
// Enable auto-merge, Update branch, Re-run and Re-run failed jobs, naming
// the action and the revision it acts on. A merge or an update reads first
// what GitHub lets the user do now; a refusal shows GitHub's message, and
// the dialog stays open on it.
export function LandingDialog() {
  const target = useStore(landing);
  const [state, setState] = useState<MergeState | { error: string } | null>(null);
  const [method, setMethod] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setState(null);
    setError('');
    if (!target || (target.kind !== 'merge' && target.kind !== 'update')) return;
    setMethod(target.kind === 'update' ? 'MERGE' : '');
    let live = true;
    loadMergeState(target.pr).then((s) => {
      if (!live) return;
      setState(s);
      if (target.kind === 'merge') setMethod(firstMethod(s) || '');
    }, (err) => live && setState({ error: (err as Error).message }));
    return () => {
      live = false;
    };
  }, [target]);
  if (!target) return null;
  const { pr } = target;
  const key = `${pr.owner}/${pr.repo}#${pr.number}`;
  const at = `${target.rev ? `${target.rev}, ` : ''}${target.head.slice(0, 7)}`;
  const view = describe(target, state, at);
  const close = () => landing.set(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    const t = target;
    try {
      if (t.kind === 'rerun' || t.kind === 'rerun-failed') {
        await rerun(pr, t.job, t.kind === 'rerun-failed');
        close();
        toast.success(`${view.done} ${key}: they show as pending once GitHub queues them`);
        t.done?.();
      } else {
        const after = t.kind === 'update'
          ? await updateBranch(pr, t.head, method as UpdateMethod)
          : await merge(pr, t.head, method as MergeMethod, view.auto);
        close();
        toast.success(`${view.done} ${key}`);
        t.done?.(after);
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const methods = target.kind === 'update' ? (['MERGE', 'REBASE'] as const).map((m) => [m, ...UPDATE_WORDS[m]])
    : state && 'methods' in state && view.ready ? state.methods.map((m) => [m, ...MERGE_WORDS[m]]) : [];
  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent className="sm:max-w-lg" data-key="landing">
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{view.title}</DialogTitle>
            <DialogDescription>{view.what}</DialogDescription>
          </DialogHeader>
          {methods.length > 0 && (
            <RadioGroup value={method} onValueChange={setMethod} aria-label={target.kind === 'update' ? 'How to update the branch' : 'How to merge'}>
              {methods.map(([m, words, hint]) => (
                <div key={m} className="flex items-start gap-2">
                  <RadioGroupItem value={m} id={`landing-${m}`} data-key={`landing-${m.toLowerCase()}`} className="mt-0.5" />
                  <Label htmlFor={`landing-${m}`} className="grid gap-0.5 font-normal">
                    <span className="font-medium">{words}</span>
                    <span className="text-xs text-muted-foreground">{hint}</span>
                  </Label>
                </div>
              ))}
            </RadioGroup>
          )}
          {view.note && <p className="text-sm text-muted-foreground">{view.note}</p>}
          {error && <p className="text-sm text-destructive" role="alert" data-key="landing-error">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={close}>
              Cancel
            </Button>
            <Button type="submit" data-key="landing-confirm" disabled={busy || !view.ready || (methods.length > 0 && !method)}>
              {view.button}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// describe says what the dialog asks for a landing, at the revision at, with
// what GitHub lets the user do now, null while it is read: the title, what
// the write does, a note on why it can or can't be made, the button's words,
// whether it can be made, whether a merge turns on auto-merge instead, and
// what the toast says once it is done.
function describe(target: Landing, state: MergeState | { error: string } | null, at: string) {
  const v = { title: '', what: '', note: '', button: '', ready: false, auto: false, done: '' };
  if (target.kind === 'rerun' || target.kind === 'rerun-failed') {
    const failed = target.kind === 'rerun-failed';
    return {
      ...v,
      title: failed ? 'Re-run the failed jobs?' : `Re-run “${target.name}”?`,
      what: failed
        ? `Runs again every failed job of the workflow run of “${target.name}”, with the jobs they need, on ${at}.`
        : `Runs the job “${target.name}” again on GitHub Actions, on ${at}.`,
      button: failed ? 'Re-run failed jobs' : 'Re-run job',
      ready: true,
      done: failed ? 'Re-running the failed jobs of' : `Re-running “${target.name}” of`,
    };
  }
  const update = target.kind === 'update';
  v.title = update ? `Update the branch of #${target.pr.number}?` : `Merge #${target.pr.number}?`;
  v.button = update ? 'Update branch' : 'Merge';
  v.what = update ? `Brings the branch at ${at} up to date with its base, on GitHub.` : `Merges ${at} into its base, with GitHub's default commit message.`;
  if (!state) return { ...v, note: 'Asking GitHub what it lets you do…' };
  if ('error' in state) return { ...v, note: `Could not ask GitHub: ${state.error}` };
  if (update) {
    v.what = `Brings the branch at ${at} up to date with ${state.base}, on GitHub.`;
    v.ready = Boolean(state.canUpdate);
    v.note = v.ready ? 'A merge adds a commit on top; a rebase rewrites the branch, and the next sync shows it as a new revision.'
      : `GitHub says the branch is up to date with ${state.base}, or that you may not update it.`;
    v.done = 'Updating the branch of';
  } else {
    const offer = mergeOffer(state);
    v.what = `Merges ${at} into ${state.base}, with GitHub's default commit message.`;
    v.ready = offer.action !== null;
    v.auto = offer.action === 'auto';
    v.note = offer.note;
    if (v.auto) {
      v.title = `Enable auto-merge on #${target.pr.number}?`;
      v.button = 'Enable auto-merge';
      v.what = `GitHub merges ${at} into ${state.base} once its required reviews and checks let it, with its default commit message.`;
    }
    v.done = v.auto ? 'Auto-merge is on for' : 'Merged';
  }
  if (v.ready && state.head !== target.head) {
    v.ready = false;
    v.note = `GitHub has a newer head, ${state.head.slice(0, 7)}, than the one you see: sync, look at it, and try again.`;
  }
  return v;
}
