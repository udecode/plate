import type { Draft } from './author';
import type { Pos, RootId } from './doc';
import type { Verdict } from './op';
import type { NodeJSON } from './tree';

export type Step =
  | readonly Draft[]
  | { readonly from: Pos; readonly to: Pos; readonly dest: Pos }
  | { readonly record: string; readonly value: unknown }
  | { readonly root: RootId; readonly children: readonly NodeJSON[] | null }
  | { readonly turn: readonly string[]; readonly on: boolean }
  | { readonly decide: readonly string[]; readonly verdict: Verdict }
  | { readonly guard: string; readonly plan: unknown };
