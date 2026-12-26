import { AuthoredPolicyPort, type Editor } from '../core';
import { EDITOR_INTERNALS } from '../core/commit-pipeline';
import { setEditorViewAuthored } from '../core/view-authored-state';
import type { AuthoredApi } from './contracts';
import type { AuthoredOutcome, AuthoredView } from './types';

export const AUTHORED_OUTCOMES = new WeakMap<
  object,
  Map<string, AuthoredOutcome>
>();

export const PENDING_AUTHORED_VIEW = new WeakMap<Editor, AuthoredView>();
export const PENDING_COMP_UNSUB = new WeakMap<Editor, () => void>();

export function applyAuthoredViewImmediate(
  editor: Editor,
  next: AuthoredView
): void {
  const isIntentView =
    !('preview' in next && next.preview !== undefined) &&
    'intent' in next &&
    next.intent !== undefined;
  const normalizedNext: AuthoredView = isIntentView
    ? { intent: next.intent }
    : next;
  const handledByView = setEditorViewAuthored(editor, normalizedNext);
  const port = editor.getPort(AuthoredPolicyPort) as AuthoredApi | undefined;
  if ('preview' in normalizedNext && normalizedNext.preview !== undefined) {
    if (!handledByView) {
      port?.setViewMode(normalizedNext.preview);
    }
  } else if (isIntentView) {
    if (!handledByView) {
      port?.setViewMode('raw');
      port?.setMode(
        normalizedNext.intent === 'propose' ? 'suggesting' : 'editing'
      );
      port?.refreshRead?.();
    } else if (port && port.getViewMode() !== 'raw') {
      port.setViewMode('raw');
      port.refreshRead?.();
    }
  }
}

export function resolveAuthoredOutcomeEditor(editor: object): object {
  let current: object = editor;
  const seen = new Set<object>();
  while (!seen.has(current)) {
    seen.add(current);
    const parent = EDITOR_INTERNALS.get(current as Editor)?.parentEditor;
    if (!parent) break;
    current = parent;
  }
  return current;
}

const MAX_AUTHORED_OUTCOMES = 500;

export function recordAuthoredOutcome(
  editor: object,
  id: string | undefined,
  outcome: AuthoredOutcome
): void {
  if (!id) return;
  const rootEditor = resolveAuthoredOutcomeEditor(editor);
  let map = AUTHORED_OUTCOMES.get(rootEditor);
  if (!map) {
    map = new Map();
    AUTHORED_OUTCOMES.set(rootEditor, map);
  }
  if (map.has(id)) {
    map.delete(id);
  }
  map.set(id, outcome);
  if (map.size > MAX_AUTHORED_OUTCOMES) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
}
