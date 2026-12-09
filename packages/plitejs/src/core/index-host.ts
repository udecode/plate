import type { AnyEditor as Editor } from '../interfaces/editor';
import {
  getIndexDefinition,
  type InternalAnyIndexHandle,
} from './index-definition';

export type IndexChangeToken = Readonly<{
  changedAt: number;
  errorToken: number;
  scopeKey: string;
}>;

export type IndexRuntimeHost = Readonly<{
  pinIndexTarget: (
    editor: Editor,
    handle: InternalAnyIndexHandle,
    key: string | number | undefined,
    onInvalidate?: () => void
  ) => () => void;
  readEditorIndex: (
    editor: Editor,
    handle: unknown,
    key?: string | number
  ) => unknown;
  verifyIndexChangeToken: (
    editor: Editor,
    handle: InternalAnyIndexHandle,
    key: string | number | undefined
  ) => IndexChangeToken;
}>;

let registeredIndexRuntimeHost: IndexRuntimeHost | null = null;

/** Register the index-engine runtime host lazily when an index handle is defined. */
export const registerIndexRuntimeHost = (host: IndexRuntimeHost): void => {
  registeredIndexRuntimeHost = host;
};

const getIndexRuntimeHost = (handle: unknown): IndexRuntimeHost => {
  if (!registeredIndexRuntimeHost) {
    // Preserve exact invalid-handle errors even when no index has been defined.
    getIndexDefinition(handle);
    throw new Error(
      'Index runtime host is not registered before reading an index.'
    );
  }

  return registeredIndexRuntimeHost;
};

export const readRegisteredEditorIndex = (
  editor: Editor,
  handle: unknown,
  key?: string | number
): unknown => getIndexRuntimeHost(handle).readEditorIndex(editor, handle, key);

export const verifyRegisteredIndexChangeToken = (
  editor: Editor,
  handle: InternalAnyIndexHandle,
  key: string | number | undefined
): IndexChangeToken =>
  getIndexRuntimeHost(handle).verifyIndexChangeToken(editor, handle, key);

export const pinRegisteredIndexTarget = (
  editor: Editor,
  handle: InternalAnyIndexHandle,
  key: string | number | undefined,
  onInvalidate?: () => void
): (() => void) =>
  getIndexRuntimeHost(handle).pinIndexTarget(editor, handle, key, onInvalidate);
