import { useState } from 'react';
import { hueOf } from '@/lib/hue';
import { cn } from '@/lib/utils';

// GitHubAvatar is the picture of a GitHub user, from github.com, lazily; one
// GitHub has no picture of, or that fails to load, becomes the first letter
// of the login in a circle of the same size. It is decoration: the login is
// written beside it.
export function GitHubAvatar({ login, size = 20, className }: { login?: string | null; size?: number; className?: string }) {
  const [failed, setFailed] = useState(false);
  const name = (login || '?').replace(/^app\//, '');
  const style = { width: size, height: size, fontSize: Math.max(9, Math.round(size * 0.45)) };
  if (!login || login === 'ghost' || failed) {
    return (
      <span aria-hidden="true" style={{ ...style, '--hue': hueOf(name) } as React.CSSProperties} className={cn('hue-avatar inline-flex shrink-0 items-center justify-center rounded-full font-medium uppercase', className)}>
        {name.charAt(0)}
      </span>
    );
  }
  return (
    <img
      src={`https://github.com/${encodeURIComponent(name)}.png?size=${size * 2}`}
      alt=""
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      style={style}
      className={cn('inline-block shrink-0 rounded-full bg-muted ring-1 ring-border', className)}
    />
  );
}

// avatarHTML is the same picture as HTML, for the parts of the page drawn as
// strings (the diff's threads). A picture that does not load gives way to
// its letter through the listener main.tsx sets.
export function avatarHTML(login: string, size = 20) {
  const name = (login || '?').replace(/^app\//, '');
  const letter = name.charAt(0).replace(/[<>&"']/g, '');
  if (!login || login === 'ghost') return `<span class="gh-avatar letter hue-avatar" style="width:${size}px;height:${size}px;--hue:${hueOf(name)}">${letter}</span>`;
  return `<img class="gh-avatar" data-login="${encodeURIComponent(login)}" src="https://github.com/${encodeURIComponent(name)}.png?size=${size * 2}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" style="width:${size}px;height:${size}px">`;
}
