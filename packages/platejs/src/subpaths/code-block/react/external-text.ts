import type { ReactNode } from 'react';

/** Text replacement span describing an edit inside an external text surface. */
export type ExternalTextChange = Readonly<{
  from: number;
  insert: string;
  to: number;
}>;

/** Character offset anchor and focus pair inside an external text surface. */
export type ExternalTextSelection = Readonly<{
  anchor: number;
  focus: number;
}>;

/** External text selection paired with whether model or native selection owns focus. */
export type ExternalTextSelectionState = ExternalTextSelection &
  Readonly<{ mode: 'model' | 'native' }>;

/** Character range decoration with attributes for an external text surface. */
export type ExternalTextDecoration = Readonly<{
  attributes?: Readonly<Record<string, unknown>>;
  end: number;
  key?: string;
  start: number;
  [key: string]: unknown;
}>;

/** Synchronized text, selection, decorations, config, and version for an external text view. */
export type ExternalTextState<TConfig = undefined> = Readonly<{
  config: TConfig;
  decorations: readonly ExternalTextDecoration[];
  readOnly: boolean;
  selection: ExternalTextSelectionState | null;
  text: string;
  version: number;
}>;

/** Callbacks an external text editor invokes to dispatch edits and composition events. */
export type ExternalTextActions = Readonly<{
  composition: (phase: 'end' | 'start') => void;
  deleteOut: (input: {
    baseVersion: number;
    direction: 'backward' | 'forward';
  }) => void;
  dispatch: (input: {
    baseVersion: number;
    changes: readonly ExternalTextChange[];
    intent: 'composition' | 'cut' | 'drop' | 'input' | 'paste';
    selection: ExternalTextSelection;
  }) => void;
  history: (direction: 'redo' | 'undo') => boolean;
  navigateOut: (input: {
    baseVersion: number;
    direction: 'backward' | 'forward';
    extend?: boolean;
    x?: number;
  }) => void;
  select: (input: {
    baseVersion: number;
    selection: ExternalTextSelection;
  }) => void;
  yieldKey: (event: KeyboardEvent) => void;
}>;

/** Imperative handle returned by a mounted external text adapter. */
export type ExternalTextView<TConfig = undefined> = Readonly<{
  destroy: () => void;
  focus: () => void;
  offsetAt?: (input: { edge: 'end' | 'start'; x: number }) => number | null;
  scrollIntoView?: (selection: ExternalTextSelection) => DOMRect | null | void;
  update: (input: {
    changes: readonly ExternalTextChange[] | null;
    state: ExternalTextState<TConfig>;
  }) => void;
}>;

/** Adapter mounting a third-party text editor such as CodeMirror inside a Plate node. */
export type ExternalTextAdapter<TConfig = undefined> = Readonly<{
  mount: (context: {
    actions: ExternalTextActions;
    host: HTMLElement;
    state: ExternalTextState<TConfig>;
  }) => ExternalTextView<TConfig>;
}>;

/** Options wiring an ExternalTextAdapter, ARIA label, config, and fallback renderer. */
export type ExternalTextOptions<TConfig = undefined> = Readonly<{
  adapter: ExternalTextAdapter<TConfig>;
  ariaLabel: string;
  fallback?: (children: ReactNode) => ReactNode;
}> &
  (undefined extends TConfig
    ? Readonly<{ config?: TConfig }>
    : Readonly<{ config: TConfig }>);
