import { cn } from '@/lib/utils';

// Logo is dejadiff's mark: two revisions, the newer one lit.
export function Logo({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" className={cn('size-5', className)}>
      <rect x="2.5" y="4" width="11" height="16" rx="3" className="stroke-muted-foreground" strokeWidth="1.6" />
      <rect x="10.5" y="4" width="11" height="16" rx="3" className="fill-brand/15 stroke-brand" strokeWidth="1.6" />
      <path d="M13.5 9.5h5M13.5 12.5h3.5M13.5 15.5h5" className="stroke-brand" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}
