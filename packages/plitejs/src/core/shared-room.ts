import type { AnyEditor } from '../interfaces/editor';
import { getDefined } from '../internal/get-defined';
import { getEditorRuntimeOwner } from './editor-runtime';
import type { ElementIdMint } from './reserved-element-id';

const BOUND = new WeakMap<AnyEditor, number>();
const WRITER_SCOPES = new WeakMap<
  AnyEditor,
  Set<(actor: string) => string | null>
>();
const ACTOR_ELEMENT_MINTS = new WeakMap<
  AnyEditor,
  Set<(actor: string) => ElementIdMint | null>
>();

export const bindSharedRoom = (editor: AnyEditor) => {
  const owner = getEditorRuntimeOwner(editor);
  let bound = true;

  BOUND.set(owner, (BOUND.get(owner) ?? 0) + 1);

  return () => {
    if (!bound) return;
    bound = false;
    const left = getDefined(BOUND.get(owner)) - 1;

    if (left > 0) BOUND.set(owner, left);
    else BOUND.delete(owner);
  };
};

export const isBoundToSharedRoom = (editor: AnyEditor) =>
  BOUND.has(getEditorRuntimeOwner(editor));

export const registerSyncWriterScope = (
  editor: AnyEditor,
  resolve: (actor: string) => string | null
) => {
  const owner = getEditorRuntimeOwner(editor);
  let resolvers = WRITER_SCOPES.get(owner);

  if (!resolvers) {
    resolvers = new Set();
    WRITER_SCOPES.set(owner, resolvers);
  }
  resolvers.add(resolve);

  return () => {
    resolvers.delete(resolve);
    if (resolvers.size === 0) WRITER_SCOPES.delete(owner);
  };
};

export const readSyncWriterScope = (
  editor: AnyEditor,
  actor: string
): string | null => {
  const resolvers = WRITER_SCOPES.get(getEditorRuntimeOwner(editor));

  if (!resolvers) return null;
  for (const resolve of resolvers) {
    const scope = resolve(actor);

    if (scope !== null && scope.length > 0) return scope;
  }

  return null;
};

export const registerSyncActorElementMint = (
  editor: AnyEditor,
  resolve: (actor: string) => ElementIdMint | null
) => {
  const owner = getEditorRuntimeOwner(editor);
  let resolvers = ACTOR_ELEMENT_MINTS.get(owner);

  if (!resolvers) {
    resolvers = new Set();
    ACTOR_ELEMENT_MINTS.set(owner, resolvers);
  }
  resolvers.add(resolve);

  return () => {
    resolvers.delete(resolve);
    if (resolvers.size === 0) ACTOR_ELEMENT_MINTS.delete(owner);
  };
};

export const readSyncActorElementMint = (
  editor: AnyEditor,
  actor: string
): ElementIdMint | null => {
  const resolvers = ACTOR_ELEMENT_MINTS.get(getEditorRuntimeOwner(editor));

  if (!resolvers) return null;
  for (const resolve of resolvers) {
    const mint = resolve(actor);

    if (mint) return mint;
  }

  return null;
};
