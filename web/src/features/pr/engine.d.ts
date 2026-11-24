import type { PartialActions } from '@/features/keys/registry';

export function mountPR(container: HTMLElement): () => void;
export function show(owner: string, repo: string, number: number): Promise<void>;
export const keyActions: PartialActions;
export let backTo: string | null;
