import { useEffect, useRef } from 'react';
import { useKeyActions } from '@/features/keys/registry';
import type { Route } from '@/lib/router';
import { keyActions, mountPR, show } from './engine.js';
import './pr.css';

// PRPage is a pull request: the engine (engine.js) draws it in the
// container, and the address picks what it shows.
export function PRPage({ route }: { route: Extract<Route, { name: 'pr' }> }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => mountPR(ref.current!), []);
  const query = route.query.toString();
  useEffect(() => {
    show(route.owner, route.repo, route.number);
  }, [route.owner, route.repo, route.number, query]);
  useKeyActions(keyActions);
  return <div ref={ref} className="pr-page" data-pane="main" />;
}
