import { createElement, useEffect, useRef } from 'react';

// domCrumb shows nodes the engine drew in the top bar's breadcrumb: the
// number, the title once the header has scrolled away, and what decides
// the review.
function DomCrumb({ nodes }: { nodes: Node[] }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    ref.current?.replaceChildren(...nodes);
  }, [nodes]);
  return createElement('span', { ref, className: 'pr-crumb' });
}

export const domCrumb = (nodes: Node[]) => createElement(DomCrumb, { nodes });
