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
  isSafeObjectKey,
  isTextNode,
  type Path,
  pathEquals,
  type Step,
  type Transaction,
} from '../core';
import { SyncPlugin } from '../sync';

export const AUTHORED_COLOR_COUNT = 7;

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

function isSuggestionRecord(v: unknown): v is SuggestionRecord {
  if (!v || typeof v !== 'object') return false;
  const r = v as Record<string, unknown>;
  return (
    typeof r.id === 'string' &&
    (r.kind === 'insert' || r.kind === 'delete') &&
    typeof r.offset === 'number' &&
    Array.isArray(r.path) &&
    typeof r.text === 'string'
  );
}

function readSuggestionsFromValue(value: DocumentValue): SuggestionRecord[] {
  const col =
    value.records && Object.hasOwn(value.records, 'suggestions')
      ? value.records.suggestions
      : undefined;
  if (!col) return [];
  const out: SuggestionRecord[] = [];
  for (const k of Object.keys(col)) {
    if (!isSafeObjectKey(k)) continue;
    const item = col[k];
    if (isSuggestionRecord(item)) out.push(item);
  }
  out.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  return out;
}

export function projectAuthoredNodes(
  nodes: readonly Descendant[],
  suggestions: readonly SuggestionRecord[],
  mode: 'accepted' | 'proposed',
  targetRoot?: string
): Descendant[] {
  const base = cloneValue(nodes) as Descendant[];
  if (mode === 'accepted') return base;

  const relevant = suggestions.filter((s) => s.root === targetRoot);
  if (relevant.length === 0) return base;

  // Apply proposed insertions/deletions onto cloned accepted base in order.
  for (const sug of relevant) {
    const leaf = getNodeAt(base, sug.path);
    if (!leaf || !isTextNode(leaf)) continue;
    const mut = leaf as { text: string };
    const off = Math.max(0, Math.min(sug.offset, mut.text.length));
    if (sug.kind === 'insert') {
      mut.text = mut.text.slice(0, off) + sug.text + mut.text.slice(off);
    } else {
      mut.text = mut.text.slice(0, off) + mut.text.slice(off + sug.text.length);
    }
  }
  return base;
}

function projectDocumentAuthored(
  value: DocumentValue,
  suggestions: readonly SuggestionRecord[],
  mode: 'accepted' | 'proposed'
): DocumentValue {
  const children = projectAuthoredNodes(value.children, suggestions, mode);
  if (!value.roots) return { ...value, children };
  const nextRoots: Record<string, readonly Descendant[]> = Object.create(
    null
  ) as Record<string, readonly Descendant[]>;
  for (const rKey of Object.keys(value.roots)) {
    if (!isSafeObjectKey(rKey) || !Object.hasOwn(value.roots, rKey)) continue;
    nextRoots[rKey] = projectAuthoredNodes(
      value.roots[rKey],
      suggestions,
      mode,
      rKey
    );
  }
  return { ...value, children, roots: nextRoots };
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

      const getLiveSuggestions = (): SuggestionRecord[] =>
        readSuggestionsFromValue(host.getValue());

      const buildAcceptSteps = (
        sug: SuggestionRecord,
        allSuggestions: readonly SuggestionRecord[]
      ): Step[] => {
        const spliceStep: Step =
          sug.kind === 'insert'
            ? {
                insert: sug.text,
                kind: 'spliceText',
                offset: sug.offset,
                path: sug.path,
                removed: '',
                ...(sug.root !== undefined ? { root: sug.root } : {}),
              }
            : {
                insert: '',
                kind: 'spliceText',
                offset: sug.offset,
                path: sug.path,
                removed: sug.text,
                ...(sug.root !== undefined ? { root: sug.root } : {}),
              };
        const steps: Step[] = [
          spliceStep,
          {
            collection: 'suggestions',
            id: sug.id,
            kind: 'recordOp',
            next: undefined,
            prev: cloneValue(sug),
          },
        ];
        // Shift remaining suggestions on the same leaf so subsequent accept calls keep accurate offsets.
        const delta =
          sug.kind === 'insert' ? sug.text.length : -sug.text.length;
        for (const other of allSuggestions) {
          if (other.id === sug.id) continue;
          if (other.root !== sug.root || !pathEquals(other.path, sug.path)) {
            continue;
          }
          if (other.offset >= sug.offset) {
            const shifted: SuggestionRecord = {
              ...other,
              offset: Math.max(0, other.offset + delta),
            };
            steps.push({
              collection: 'suggestions',
              id: other.id,
              kind: 'recordOp',
              next: shifted,
              prev: cloneValue(other),
            });
          }
        }
        return steps;
      };

      const api: AuthoredApi = {
        acceptAll: () => {
          const initial = getLiveSuggestions();
          for (const item of initial) {
            const current = getLiveSuggestions();
            const live = current.find((s) => s.id === item.id);
            if (!live) continue;
            const steps = buildAcceptSteps(live, current);
            try {
              host.applySteps(steps, { origin: 'authored:accept', save: true });
            } catch {
              // Skip stale suggestion without dropping the remaining ones
            }
          }
        },
        acceptSuggestion: (id) => {
          const current = getLiveSuggestions();
          const sug = current.find((s) => s.id === id);
          if (!sug) return false;
          const steps = buildAcceptSteps(sug, current);
          const committed = host.applySteps(steps, {
            origin: 'authored:accept',
            save: true,
          });
          return committed !== null;
        },
        getMode: () => state.mode,
        getSuggestions: () => getLiveSuggestions(),
        getViewMode: () => state.viewMode,
        project: (value: DocumentValue, mode: 'accepted' | 'proposed') =>
          projectDocumentAuthored(value, readSuggestionsFromValue(value), mode),
        rejectAll: () => {
          const current = getLiveSuggestions();
          if (current.length === 0) return;
          const steps: Step[] = current.map((sug) => ({
            collection: 'suggestions',
            id: sug.id,
            kind: 'recordOp',
            next: undefined,
            prev: cloneValue(sug),
          }));
          host.applySteps(steps, { origin: 'authored:reject', save: true });
        },
        rejectSuggestion: (id) => {
          const current = getLiveSuggestions();
          const sug = current.find((s) => s.id === id);
          if (!sug) return false;
          const committed = host.applySteps(
            [
              {
                collection: 'suggestions',
                id: sug.id,
                kind: 'recordOp',
                next: undefined,
                prev: cloneValue(sug),
              },
            ],
            { origin: 'authored:reject', save: true }
          );
          return committed !== null;
        },
        setMode: (mode) => {
          if (state.mode === mode) return;
          state.mode = mode;
          host.invalidateRead?.();
        },
        setViewMode: (viewMode) => {
          if (state.viewMode === viewMode) return;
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
            insertNodes: Transaction['insertNodes'];
            insertText: Transaction['insertText'];
            joinNodes: Transaction['joinNodes'];
            moveNode: Transaction['moveNode'];
            pushStep: Transaction['pushStep'];
            removeNodes: Transaction['removeNodes'];
            setLeafMarks: Transaction['setLeafMarks'];
            setNodeProps: Transaction['setNodeProps'];
            setRecord: Transaction['setRecord'];
            splitNode: Transaction['splitNode'];
          };
          const origInsert = tx.insertText;
          const origDelete = tx.deleteText;
          const origInsertNodes = tx.insertNodes;
          const origRemoveNodes = tx.removeNodes;
          const origSetLeafMarks = tx.setLeafMarks;
          const origSetNodeProps = tx.setNodeProps;
          const origSplitNode = tx.splitNode;
          const origJoinNodes = tx.joinNodes;
          const origMoveNode = tx.moveNode;
          const origPushStep = tx.pushStep;

          const makeSugId = (): string => {
            const actor = host.userId ?? 'anon';
            const seq = state.nextSugId;
            state.nextSugId += 1;
            return `sug_${actor}_${seq}`;
          };

          const recordTextInsert = (
            path: Path,
            offset: number,
            text: string,
            root?: string
          ) => {
            if (text.length === 0) return;
            const id = makeSugId();
            const rec: SuggestionRecord = {
              authorId: host.userId ?? 'anon',
              createdAt: Date.now(),
              id,
              kind: 'insert',
              offset,
              path: path.slice(),
              ...(root !== undefined ? { root } : {}),
              text,
            };
            tx.setRecord('suggestions', id, rec);
          };

          const recordTextDelete = (
            path: Path,
            offset: number,
            length: number,
            root?: string
          ) => {
            if (length <= 0) return;
            const val = host.getValue();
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
            const id = makeSugId();
            const rec: SuggestionRecord = {
              authorId: host.userId ?? 'anon',
              createdAt: Date.now(),
              id,
              kind: 'delete',
              offset,
              path: path.slice(),
              ...(root !== undefined ? { root } : {}),
              text: removed,
            };
            tx.setRecord('suggestions', id, rec);
          };

          tx.insertText = recordTextInsert;
          tx.deleteText = recordTextDelete;
          // In suggesting mode, non-text direct mutations are confined rather than bypassing the accepted base.
          tx.insertNodes = () => {};
          tx.removeNodes = () => {};
          tx.setLeafMarks = () => {};
          tx.setNodeProps = () => {};
          tx.splitNode = () => {};
          tx.joinNodes = () => {};
          tx.moveNode = () => {};
          tx.pushStep = (step) => {
            if (step.kind === 'setSelection' || step.kind === 'recordOp') {
              origPushStep(step);
              return;
            }
            if (step.kind === 'spliceText') {
              if (step.removed.length > 0) {
                recordTextDelete(
                  step.path,
                  step.offset,
                  step.removed.length,
                  step.root
                );
              }
              if (step.insert.length > 0) {
                recordTextInsert(
                  step.path,
                  step.offset,
                  step.insert,
                  step.root
                );
              }
            }
          };

          try {
            next();
          } finally {
            tx.insertText = origInsert;
            tx.deleteText = origDelete;
            tx.insertNodes = origInsertNodes;
            tx.removeNodes = origRemoveNodes;
            tx.setLeafMarks = origSetLeafMarks;
            tx.setNodeProps = origSetNodeProps;
            tx.splitNode = origSplitNode;
            tx.joinNodes = origJoinNodes;
            tx.moveNode = origMoveNode;
            tx.pushStep = origPushStep;
          }
        },
        projectRead: (view) => {
          if (state.viewMode === 'raw') return view;
          const liveSuggestions = getLiveSuggestions();
          if (liveSuggestions.length === 0) return view;
          const nextChildren = projectAuthoredNodes(
            view.children,
            liveSuggestions,
            state.viewMode
          );
          let nextRoots = view.roots;
          if (view.roots && Object.keys(view.roots).length > 0) {
            const projectedRoots: Record<string, readonly Descendant[]> =
              Object.create(null) as Record<string, readonly Descendant[]>;
            for (const rKey of Object.keys(view.roots)) {
              if (!isSafeObjectKey(rKey) || !Object.hasOwn(view.roots, rKey)) {
                continue;
              }
              projectedRoots[rKey] = projectAuthoredNodes(
                view.roots[rKey],
                liveSuggestions,
                state.viewMode,
                rKey
              );
            }
            nextRoots = projectedRoots;
          }
          return {
            ...view,
            children: nextChildren,
            roots: nextRoots,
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
      // Project from raw session value (never double-projecting an already-projected ReadView)
      project: (mode: 'accepted' | 'proposed') =>
        getPort()?.project(editor.getSession().value(), mode) ??
        editor.getSession().value(),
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
