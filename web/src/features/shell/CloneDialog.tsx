import { type FormEvent, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { cloneDialog, loadClone, saveClone } from '@/lib/editor';
import { useStore } from '@/lib/store';

// CloneDialog sets the local clone of a repository, the ⋯ menus of the
// repository and of a pull request open it: the server checks the path is a
// git work tree of the repository and says why when it is not.
export function CloneDialog() {
  const target = useStore(cloneDialog);
  const [path, setPath] = useState('');
  const [saved, setSaved] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setError('');
    if (!target) return;
    let live = true;
    loadClone(target.owner, target.repo).then((c) => {
      if (!live) return;
      setPath(c.path);
      setSaved(c.path);
    }, (err) => live && setError((err as Error).message));
    return () => {
      live = false;
    };
  }, [target]);
  if (!target) return null;
  const key = `${target.owner}/${target.repo}`;
  const save = async (value: string) => {
    setBusy(true);
    setError('');
    try {
      const c = await saveClone(target.owner, target.repo, value);
      cloneDialog.set(null);
      toast.success(c.path ? `Lines of ${key} open in ${c.path}` : `Forgot the local clone of ${key}`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save(path);
  };
  return (
    <Dialog open onOpenChange={(open) => !open && cloneDialog.set(null)}>
      <DialogContent className="sm:max-w-lg">
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>Local clone of {key}</DialogTitle>
            <DialogDescription>
              The folder of your own clone, for Open in editor: a line opens there in the editor the View menu picks, as the clone is checked out. Every
              browser of this dejadiff uses it.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-1.5">
            <Input
              autoFocus
              data-key="clone-path"
              aria-label="Path of the local clone"
              placeholder="/home/you/src/repo"
              spellCheck={false}
              value={path}
              onChange={(e) => setPath(e.target.value)}
              aria-invalid={Boolean(error)}
            />
            <p className={error ? 'text-sm text-destructive' : 'text-xs text-muted-foreground'}>
              {error || `An absolute path on the machine dejadiff runs on, of a git work tree whose origin is ${key}.`}
            </p>
          </div>
          <DialogFooter>
            {saved && (
              <Button type="button" variant="ghost" disabled={busy} onClick={() => save('')} className="sm:mr-auto">
                Forget it
              </Button>
            )}
            <Button type="button" variant="outline" onClick={() => cloneDialog.set(null)}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy || !path.trim()}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
