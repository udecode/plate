import {
  AuthoredPolicyPort,
  type AuthoredPolicyPortApi,
  type CapabilitySlot,
  cloneValue,
  definePlugin,
  type Descendant,
  type DocumentValue,
  getNodeAt,
  HOOK_INTERCEPT_TX,
  HOOK_PROJECT_READ,
  isElementNode,
  isTextNode,
  type Path,
  type Transaction,
} from '../core';
import { SyncPlugin } from '../sync';

export const AUTHORED_COLOR_COUNT = 8;

export function suggestionColorOf(userId: string): number {
  let hash = 0;
  for (let i = 0; i < userId.length; i += 1) {
    hash = (hash * 31 + userId.charCodeAt(i)) % AUTHORED_COLOR_COUNT;
  }
  return Math.abs(hash);
}

export interface SuggestionRecord {
  readonly authorId: string;
  readonly createdAt: number;
  readonly id: string;
  readonly kind: 'delete' | 'insert';
  readonly offset: number;
  readonly path: Path;
  readonly root?: string;
  readonly text: string;
}

export interface AuthoredOptions {
  readonly mode?: 'editing' | 'suggesting';
  readonly viewMode?: 'accepted' | 'proposed' | 'raw';
}

export interface AuthoredState {
  mode: 'editing' | 'suggesting';
  nextSugId: number;
  readonly suggestions: SuggestionRecord[];
  viewMode: 'accepted' | 'proposed' | 'raw';
}

export interface AuthoredApi extends AuthoredPolicyPortApi {
  readonly acceptAll: () => void;
  readonly acceptSuggestion: (id: string) => boolean;
  readonly getSuggestions: () => readonly SuggestionRecord[];
  readonly getViewMode: () => 'accepted' | 'proposed' | 'raw';
  readonly rejectAll: () => void;
  readonly rejectSuggestion: (id: string) => boolean;
  readonly setMode: (mode: 'editing' | 'suggesting') => void;
  readonly setViewMode: (viewMode: 'accepted' | 'proposed' | 'raw') => void;
}

export const AUTHORED_CAPABILITY_ID = Symbol.for('platejs.vnext.authored');

export function projectAuthoredNodes(
  nodes: readonly Descendant[],
  suggestions: readonly SuggestionRecord[],
  mode: 'accepted' | 'proposed'
): Descendant[] {
  const base = cloneValue(nodes) as Descendant[];
  if (mode === 'accepted') return base;

  // Apply proposed insertions/deletions onto cloned accepted base in order.
  for (const sug of suggestions) {
    if (sug.root !== undefined) continue;
    const leaf = getNodeAt(base, sug.path);
    if (!leaf || !isTextNode(leaf)) continue;
    const mut = leaf as { text: string };
    const off = Math.min(sug.offset, mut.text.length);
    if (sug.kind === 'insert') {
      mut.text = mut.text.slice(0, off) + sug.text + mut.text.slice(off);
    } else {
      mut.text = mut.text.slice(0, off) + mut.text.slice(off + sug.text.length);
    }
  }
  return base;
}

export function createAuthoredCapability(
  options: AuthoredOptions = {}
): CapabilitySlot<AuthoredState, AuthoredApi> {
  return {
    createSessionState: (host) => {
      const state: AuthoredState = {
        mode: options.mode ?? 'editing',
        nextSugId: 1,
        suggestions: [],
        viewMode: options.viewMode ?? 'raw',
      };

      const applySuggestionToDoc = (sug: SuggestionRecord): boolean => {
        if (sug.kind === 'insert') {
          const committed = host.applySteps(
            [
              {
                insert: sug.text,
                kind: 'spliceText',
                offset: sug.offset,
                path: sug.path,
                removed: '',
                ...(sug.root !== undefined ? { root: sug.root } : {}),
              },
            ],
            { origin: 'authored:accept', save: true }
          );
          return committed !== null;
        }
        const committed = host.applySteps(
          [
            {
              insert: '',
              kind: 'spliceText',
              offset: sug.offset,
              path: sug.path,
              removed: sug.text,
              ...(sug.root !== undefined ? { root: sug.root } : {}),
            },
          ],
          { origin: 'authored:accept', save: true }
        );
        return committed !== null;
      };

      const api: AuthoredApi = {
        acceptAll: () => {
          const copy = state.suggestions.splice(0);
          for (const sug of copy) {
            applySuggestionToDoc(sug);
          }
        },
        acceptSuggestion: (id) => {
          const idx = state.suggestions.findIndex((s) => s.id === id);
          if (idx === -1) return false;
          const [sug] = state.suggestions.splice(idx, 1);
          return applySuggestionToDoc(sug);
        },
        getMode: () => state.mode,
        getSuggestions: () => state.suggestions.slice(),
        getViewMode: () => state.viewMode,
        project: (value: DocumentValue, mode: 'accepted' | 'proposed') => ({
          ...value,
          children: projectAuthoredNodes(
            value.children,
            state.suggestions,
            mode
          ),
        }),
        rejectAll: () => {
          state.suggestions.length = 0;
          host.invalidateRead?.();
        },
        rejectSuggestion: (id) => {
          const idx = state.suggestions.findIndex((s) => s.id === id);
          if (idx === -1) return false;
          state.suggestions.splice(idx, 1);
          host.invalidateRead?.();
          return true;
        },
        setMode: (mode) => {
          state.mode = mode;
          host.invalidateRead?.();
        },
        setViewMode: (viewMode) => {
          state.viewMode = viewMode;
          host.invalidateRead?.();
        },
      };

      host.registerPort(AuthoredPolicyPort, api);

      return {
        api,
        interceptTx: (rawTx, next) => {
          if (state.mode !== 'suggesting') {
            next();
            return;
          }
          const tx = rawTx as {
            deleteText: Transaction['deleteText'];
            getValue: Transaction['getValue'];
            insertText: Transaction['insertText'];
            setRecord: Transaction['setRecord'];
          };
          const origInsert = tx.insertText;
          const origDelete = tx.deleteText;

          tx.insertText = (path, offset, text, root) => {
            if (text.length === 0) return;
            const id = `sug_${state.nextSugId}`;
            state.nextSugId += 1;
            const rec: SuggestionRecord = {
              authorId: host.userId ?? 'anon',
              createdAt: Date.now(),
              id,
              kind: 'insert',
              offset,
              path,
              ...(root !== undefined ? { root } : {}),
              text,
            };
            state.suggestions.push(rec);
            tx.setRecord('suggestions', id, rec);
          };

          tx.deleteText = (path, offset, length, root) => {
            if (length <= 0) return;
            const val = tx.getValue();
            const list =
              root === undefined
                ? val.children
                : val.roots && Object.hasOwn(val.roots, root)
                  ? val.roots[root]
                  : [];
            const leaf = getNodeAt(list, path);
            if (!leaf || !isTextNode(leaf)) return;
            const removed = leaf.text.slice(offset, offset + length);
            if (removed.length === 0) return;
            const id = `sug_${state.nextSugId}`;
            state.nextSugId += 1;
            const rec: SuggestionRecord = {
              authorId: host.userId ?? 'anon',
              createdAt: Date.now(),
              id,
              kind: 'delete',
              offset,
              path,
              ...(root !== undefined ? { root } : {}),
              text: removed,
            };
            state.suggestions.push(rec);
            tx.setRecord('suggestions', id, rec);
          };

          try {
            next();
          } finally {
            tx.insertText = origInsert;
            tx.deleteText = origDelete;
          }
        },
        projectRead: (view) => {
          if (state.viewMode === 'raw') return view;
          return {
            ...view,
            children: projectAuthoredNodes(
              view.children,
              state.suggestions,
              state.viewMode
            ),
          };
        },
        state,
      };
    },
    hookMask: HOOK_INTERCEPT_TX | HOOK_PROJECT_READ,
    id: AUTHORED_CAPABILITY_ID,
    priority: 20,
  };
}

const DEFAULT_AUTHORED_OPTIONS: AuthoredOptions = {
  mode: 'editing',
  viewMode: 'raw',
};

export const AuthoredPlugin = definePlugin({
  api: ({ editor }) => {
    const getPort = () =>
      editor.getPort(AuthoredPolicyPort) as AuthoredApi | undefined;
    return {
      acceptAll: () => getPort()?.acceptAll(),
      acceptSuggestion: (id: string) =>
        getPort()?.acceptSuggestion(id) ?? false,
      getMode: () => getPort()?.getMode() ?? 'editing',
      getSuggestions: () => getPort()?.getSuggestions() ?? [],
      getViewMode: () => getPort()?.getViewMode() ?? 'raw',
      project: (mode: 'accepted' | 'proposed') =>
        getPort()?.project(editor.read.value(), mode) ?? editor.read.value(),
      rejectAll: () => getPort()?.rejectAll(),
      rejectSuggestion: (id: string) =>
        getPort()?.rejectSuggestion(id) ?? false,
      setMode: (mode: 'editing' | 'suggesting') => getPort()?.setMode(mode),
      setViewMode: (viewMode: 'accepted' | 'proposed' | 'raw') =>
        getPort()?.setViewMode(viewMode),
    };
  },
  capabilities: (options) => [createAuthoredCapability(options)],
  dependencies: [SyncPlugin],
  key: 'authored',
  options: DEFAULT_AUTHORED_OPTIONS,
});

export function isBlockEmptyAfterProjection(node: Descendant): boolean {
  if (isTextNode(node)) return node.text.length === 0;
  if (isElementNode(node)) {
    return node.children.every(isBlockEmptyAfterProjection);
  }
  return false;
}
