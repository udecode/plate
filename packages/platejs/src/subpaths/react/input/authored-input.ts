import { AuthoredPolicyPort } from '../../../core';
import { EDITOR_INTERNALS } from '../../../core/commit-pipeline';
import type { InputHandlers } from '../../../dom/input/handler-types';

export const isSuggestingModeActive: InputHandlers['isSuggestingModeActive'] = (
  editor
) => {
  const authoredPort = editor.getPort(AuthoredPolicyPort) as
    | {
        readonly getMode?: () => 'editing' | 'suggesting';
        readonly getViewMode?: () => 'accepted' | 'proposed' | 'raw';
      }
    | undefined;
  if (authoredPort) {
    const authoredViewMode = authoredPort.getViewMode?.();
    if (authoredViewMode === 'accepted' || authoredViewMode === 'proposed') {
      return false;
    }
    return authoredPort.getMode?.() === 'suggesting';
  }
  const scopes = EDITOR_INTERNALS.get(editor)?.getViewScopeChain?.();
  if (!scopes || scopes.length === 0) return false;
  for (let i = scopes.length - 1; i >= 0; i -= 1) {
    const scope = scopes[i];
    const rawAuthored = scope.rawOptions?.authored as
      | {
          readonly intent?: unknown;
          readonly mode?: unknown;
          readonly preview?: unknown;
          readonly proposeOnly?: unknown;
        }
      | undefined;
    if (
      scope.projectionMode === 'accepted' ||
      scope.projectionMode === 'proposed' ||
      rawAuthored?.preview === 'accepted' ||
      rawAuthored?.preview === 'proposed'
    ) {
      return false;
    }
    if (
      rawAuthored?.intent === 'propose' ||
      rawAuthored?.intent === 'suggest' ||
      scope.rawOptions?.writePolicy === 'propose-only' ||
      scope.rawOptions?.proposeOnly ||
      rawAuthored?.proposeOnly ||
      rawAuthored?.mode === 'propose-only'
    ) {
      return true;
    }
    if (rawAuthored?.intent === 'edit') return false;
  }
  return false;
};
