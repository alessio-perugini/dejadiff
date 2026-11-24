import { Fragment, useEffect, useRef, useState } from 'react';
import { Kbd } from '@/components/ui/kbd';
import { escaped } from '@/lib/format';
import { useHash } from '@/lib/router';
import { useStore } from '@/lib/store';
import { cn } from '@/lib/utils';
import { HINTS, hintMode, resetKeys, showcmd } from './keys';
import { type Ask, setAsk, setMarkError, setSay } from './registry';

const keyLabel = (k: string) => k.replace(/^C-/, 'Ctrl-');

// CommandLine sits at the foot of the window, as vim's: ':' takes a
// command, '/' a search, which runs as it is typed, and messages show there
// until the next key. Idle, it shows the keys of the page, which a screen
// reader leaves out: its status is the messages.
export function CommandLine() {
  const [asking, setAsking] = useState<{ mark: string; how: Ask } | null>(null);
  const [message, setMessage] = useState<{ text: string; error: boolean }>({ text: '', error: false });
  const [error, setError] = useState(false);
  const [value, setValue] = useState('');
  const [, setTick] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const from = useRef<HTMLElement | null>(null);
  const askingRef = useRef(asking);
  askingRef.current = asking;
  const keys = useStore(showcmd);
  useHash(); // the hints follow the page

  useEffect(() => {
    setSay((text, err = false) => {
      if (askingRef.current) return;
      setMessage({ text, error: err });
    });
    setAsk((mark, how) => {
      from.current = document.activeElement as HTMLElement;
      setValue('');
      setError(false);
      setMessage({ text: '', error: false });
      setAsking({ mark, how });
    });
    setMarkError(setError);
    // The hints follow the focus too: the composer has its own.
    const redraw = () => setTick((t) => t + 1);
    document.addEventListener('focusin', redraw);
    // A page tells its mode as it loads and changes tabs, which no event
    // says: the hints look again every second, drawing only on a change.
    let mode = hintMode();
    const poll = setInterval(() => {
      if (hintMode() !== mode) {
        mode = hintMode();
        redraw();
      }
    }, 1000);
    window.addEventListener('blur', resetKeys);
    document.addEventListener('mousedown', resetKeys);
    return () => {
      document.removeEventListener('focusin', redraw);
      clearInterval(poll);
      window.removeEventListener('blur', resetKeys);
      document.removeEventListener('mousedown', resetKeys);
    };
  }, []);

  useEffect(() => {
    if (asking) input.current?.focus();
  }, [asking]);

  const close = () => {
    setAsking(null);
    setError(false);
    if (document.activeElement === input.current) {
      if (from.current?.isConnected && from.current !== document.body) from.current.focus({ preventScroll: true });
      else input.current?.blur();
    }
  };
  const cancel = () => {
    const was = asking;
    close();
    was?.how.cancel?.();
  };

  const hints = HINTS[hintMode()] || HINTS.home;
  return (
    <form
      data-cmdline
      className={cn(
        'sticky bottom-0 z-20 flex h-8 shrink-0 items-center gap-3 border-t bg-background/90 px-3 font-mono text-xs backdrop-blur',
        asking && 'bg-card',
        (message.error || error) && 'text-danger',
      )}
      onSubmit={(e) => {
        e.preventDefault();
        const was = asking;
        close();
        was?.how.done(value);
      }}
    >
      {asking ? (
        <>
          <span className="text-muted-foreground">{asking.mark}</span>
          <input
            ref={input}
            value={value}
            placeholder={asking.how.placeholder}
            aria-label="Command line"
            autoComplete="off"
            spellCheck={false}
            className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-foreground/60"
            onChange={(e) => {
              setValue(e.target.value);
              asking.how.input?.(e.target.value);
            }}
            onKeyDown={(e) => {
              if (!escaped(e) && !(e.key === 'Backspace' && !value && !e.nativeEvent.isComposing)) return;
              e.preventDefault();
              cancel();
            }}
            onBlur={() => askingRef.current && document.hasFocus() && cancel()}
          />
        </>
      ) : message.text ? (
        <span role="status" className="min-w-0 flex-1 truncate">
          {message.text}
        </span>
      ) : (
        <span aria-hidden="true" className="hidden min-w-0 flex-1 items-center gap-4 overflow-hidden font-sans text-muted-foreground sm:flex">
          {hints.map(([k, what]) => (
            <span key={k} className="flex shrink-0 items-center gap-1.5">
              {k.split(' ').map((x) => (
                <Fragment key={x}>
                  <Kbd className="h-[18px] font-mono text-[10.5px]">{keyLabel(x)}</Kbd>
                </Fragment>
              ))}
              <span>{what}</span>
            </span>
          ))}
        </span>
      )}
      {!asking && !message.text && <span className="flex-1 sm:hidden" />}
      {keys && <kbd className="ml-auto text-muted-foreground">{keys}</kbd>}
    </form>
  );
}
