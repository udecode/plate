import {
  applyStep,
  applyStepsToValue,
  AuthoredPolicyPort,
  type AuthoredPolicyPortApi,
  type CapabilitySlot,
  cloneValue,
  definePlugin,
  type Descendant,
  type DocumentValue,
  getNodeAtDoc,
  HOOK_BEFORE_COMMIT,
  HOOK_INTERCEPT_TX,
  HOOK_ON_COMMIT,
  HOOK_PROJECT_READ,
  type InternalSession,
  isSafeObjectKey,
  isTextNode,
  type Path,
  pathEquals,
  type ReadView,
  type Step,
  type Transaction,
} from '../core';
import { SyncPlugin } from '../sync';
import {
  type AuthoredDocumentProjection,
  type AuthoredFormatProjection,
  type AuthoredProjectionDiagnostic,
  projectAuthoredDocument,
  projectAuthoredNodes,
  projectDocumentAuthored,
  readSuggestionsFromRecords,
  readSuggestionsFromValue,
  resolveInlineAuthoredNodes,
  type SuggestionRecord,
} from './projection';
import {
  buildRemapRecordSteps,
  planProposedDeleteOps,
  resolveProposedInsertTarget,
  seedNextSuggestionId,
  stepAffectsPositions,
} from './remap';
import type {
  AuthoredChange,
  AuthoredChangeGroup,
  AuthoredChangeMember,
  AuthoredDecision,
  AuthoredGroupDetails,
  AuthoredGroupQuery,
  AuthoredOutcome,
  AuthoredPage,
  AuthoredQuery,
  AuthoredRefusal,
  AuthoredResult,
  AuthoredReview,
  AuthoredRewindTarget,
  AuthoredView,
  AuthoredViewBlock,
  AuthoredViewBlockTarget,
} from './types';

export type {
  AuthoredDocumentProjection,
  AuthoredFormatProjection,
  AuthoredProjectionDiagnostic,
  SuggestionRecord,
};
export { projectAuthoredDocument, projectAuthoredNodes };
export * from './types';

export const AUTHORED_COLOR_COUNT = 7;

export function suggestionColorOf(
  authorId: string,
  options?: Readonly<{
    count?: number;
    userId?: string;
  }>
): number {
  const count = options?.count ?? AUTHORED_COLOR_COUNT;
  if (count <= 1) return 0;
  if (options?.userId !== undefined && authorId === options.userId) return 0;
  let value = 0x81_1c_9d_c5;
  for (let i = 0; i < authorId.length; i += 1) {
    value = Math.imul(value ^ authorId.charCodeAt(i), 0x01_00_01_93) >>> 0;
  }
  return options?.userId !== undefined
    ? 1 + (value % (count - 1))
    : value % count;
}

export class AuthoredPlaceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AuthoredPlaceError';
  }
}

export function isAuthoredRefusal(
  value: unknown
): value is import('./types').AuthoredRefusal {
  if (!value || typeof value !== 'object') return false;
  const rec = value as Record<string, unknown>;
  return (
    (rec.code === 'generated-values' ||
      rec.code === 'unrepresentable' ||
      rec.code === 'veto') &&
    typeof rec.message === 'string' &&
    Array.isArray(rec.reasons)
  );
}

export interface AuthoredOptions {
  readonly mode?: 'editing' | 'suggesting';
  readonly viewMode?: 'accepted' | 'proposed' | 'raw';
}

export interface AuthoredState {
  mode: 'editing' | 'suggesting';
  nextSugId: number;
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

export function createAuthoredCapability(
  options: AuthoredOptions = {}
): CapabilitySlot<AuthoredState, AuthoredApi> {
  return {
    createSessionState: (host) => {
      const state: AuthoredState = {
        mode: options.mode ?? 'editing',
        nextSugId: seedNextSuggestionId(host.getValue()),
        viewMode: options.viewMode ?? 'raw',
      };
      let lastTimestamp = 0;
      let allowInternalSuggestRecord = false;
      const remappedStepObjects = new WeakSet<Step>();

      const nextMonotonicCreatedAt = (): number => {
        const now = Date.now();
        lastTimestamp = Math.max(now, lastTimestamp + 1);
        return lastTimestamp;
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
        const afterSplice = applyStep(host.getValue(), spliceStep);
        const skipIds = new Set<string>([sug.id]);
        // Preserve deterministic projection order when accepting same-offset inserts out of order:
        // earlier inserts at the exact same offset remain BEFORE the newly accepted text (left-sticky).
        if (sug.kind === 'insert') {
          for (const other of allSuggestions) {
            if (
              other.id !== sug.id &&
              other.kind === 'insert' &&
              other.root === sug.root &&
              other.offset === sug.offset &&
              pathEquals(other.path, sug.path) &&
              (other.createdAt < sug.createdAt ||
                (other.createdAt === sug.createdAt && other.id < sug.id))
            ) {
              skipIds.add(other.id);
            }
          }
        }
        return [
          spliceStep,
          {
            collection: 'suggestions',
            id: sug.id,
            kind: 'recordOp',
            next: undefined,
            prev: cloneValue(sug),
          },
          ...buildRemapRecordSteps(
            allSuggestions,
            [spliceStep],
            afterSplice,
            skipIds
          ),
        ];
      };

      const api: AuthoredApi = {
        acceptAll: () => {
          const initial = getLiveSuggestions();
          for (const item of initial) {
            const current = getLiveSuggestions();
            const live = current.find((s) => s.id === item.id);
            if (!live) continue;
            try {
              const steps = buildAcceptSteps(live, current);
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
          projectDocumentAuthored(
            value,
            readSuggestionsFromValue(value),
            mode,
            true
          ).document,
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
        beforeCommit: (draft) => {
          if (state.mode !== 'suggesting') return { allow: true };
          const { origin } = draft.meta;
          if (
            origin === 'authored:accept' ||
            origin === 'authored:reject' ||
            origin === 'authored:remap' ||
            origin === 'sync:remote' ||
            origin === 'history:undo' ||
            origin === 'history:redo' ||
            origin === 'read:invalidate'
          ) {
            return { allow: true };
          }
          if (draft.steps.every((s) => s.kind === 'setSelection')) {
            return { allow: true };
          }
          if (
            allowInternalSuggestRecord &&
            draft.steps.every(
              (s) =>
                s.kind === 'setSelection' ||
                (s.kind === 'recordOp' && s.collection === 'suggestions')
            )
          ) {
            return { allow: true };
          }
          return {
            allow: false,
            reason: 'authored-suggesting-direct-write-denied',
          };
        },
        interceptTx: (rawTx, next) => {
          if (state.mode !== 'suggesting') {
            const beforeValue = host.getValue();
            const beforeSuggestions = readSuggestionsFromValue(beforeValue);
            next();
            if (beforeSuggestions.length === 0) return;
            const recordedSteps = rawTx.steps;
            if (!recordedSteps.some(stepAffectsPositions)) return;

            const explicitlyTouched = new Set<string>();
            for (const step of recordedSteps) {
              if (
                step.kind === 'recordOp' &&
                step.collection === 'suggestions'
              ) {
                explicitlyTouched.add(step.id);
              }
            }
            const afterRaw = applyStepsToValue(beforeValue, recordedSteps);
            const remapSteps = buildRemapRecordSteps(
              beforeSuggestions,
              recordedSteps,
              afterRaw,
              explicitlyTouched
            );
            for (const rs of remapSteps) {
              if (rs.kind !== 'recordOp') continue;
              if (rs.next === undefined) {
                rawTx.deleteRecord('suggestions', rs.id);
              } else {
                rawTx.setRecord('suggestions', rs.id, rs.next);
              }
            }
            for (const step of rawTx.steps) {
              remappedStepObjects.add(step);
            }
            return;
          }

          type MutableTx = {
            -readonly [K in keyof Transaction]: Transaction[K];
          };
          const tx = rawTx as MutableTx;
          const origSetRecord = tx.setRecord;
          const origDeleteRecord = tx.deleteRecord;
          const origPushStep = tx.pushStep;

          const makeSugId = (): string => {
            const actor = host.userId ?? 'anon';
            const live = applyStepsToValue(host.getValue(), tx.steps);
            const existing = live.records?.suggestions;
            const seeded = seedNextSuggestionId(live);
            if (seeded > state.nextSugId) state.nextSugId = seeded;
            for (let attempt = 0; attempt < 16; attempt += 1) {
              const candidate = `sug_${actor}_${state.nextSugId}`;
              state.nextSugId += 1;
              if (!existing || !Object.hasOwn(existing, candidate)) {
                return candidate;
              }
            }
            return `sug_${actor}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
          };

          const getTxSuggestions = (
            path: Path,
            root?: string
          ): SuggestionRecord[] => {
            const curRaw = applyStepsToValue(host.getValue(), tx.steps);
            return readSuggestionsFromValue(curRaw).filter(
              (s) => s.root === root && pathEquals(s.path, path)
            );
          };

          const recordTextInsert = (
            path: Path,
            offset: number,
            text: string,
            root?: string
          ) => {
            if (text.length === 0) return;
            const baseLeaf = getNodeAtDoc(host.getValue(), path, root);
            const baseText =
              baseLeaf && isTextNode(baseLeaf) ? baseLeaf.text : '';
            let baseOffset = Math.max(0, Math.min(offset, baseText.length));
            if (state.viewMode === 'proposed') {
              const resolved = resolveProposedInsertTarget(
                baseText,
                offset,
                getTxSuggestions(path, root)
              );
              if (resolved.kind === 'inside-insert') {
                const updated: SuggestionRecord = {
                  ...resolved.target,
                  text:
                    resolved.target.text.slice(0, resolved.innerOffset) +
                    text +
                    resolved.target.text.slice(resolved.innerOffset),
                };
                allowInternalSuggestRecord = true;
                origSetRecord('suggestions', updated.id, updated);
                return;
              }
              ({ baseOffset } = resolved);
            }
            const id = makeSugId();
            const rec: SuggestionRecord = {
              authorId: host.userId ?? 'anon',
              createdAt: nextMonotonicCreatedAt(),
              id,
              kind: 'insert',
              offset: baseOffset,
              path: path.slice(),
              ...(root !== undefined ? { root } : {}),
              text,
            };
            allowInternalSuggestRecord = true;
            origSetRecord('suggestions', id, rec);
          };

          const recordTextDelete = (
            path: Path,
            offset: number,
            length: number,
            root?: string
          ) => {
            if (length <= 0) return;
            const leaf = getNodeAtDoc(host.getValue(), path, root);
            if (!leaf || !isTextNode(leaf)) return;

            if (state.viewMode === 'proposed') {
              const plan = planProposedDeleteOps(
                leaf.text,
                offset,
                length,
                getTxSuggestions(path, root)
              );
              for (const op of plan) {
                allowInternalSuggestRecord = true;
                if (op.kind === 'shrink-insert') {
                  if (op.nextText.length === 0) {
                    origDeleteRecord('suggestions', op.target.id);
                  } else {
                    origSetRecord('suggestions', op.target.id, {
                      ...op.target,
                      text: op.nextText,
                    });
                  }
                } else {
                  const removed = leaf.text.slice(op.baseStart, op.baseEnd);
                  if (removed.length === 0) continue;
                  const id = makeSugId();
                  origSetRecord('suggestions', id, {
                    authorId: host.userId ?? 'anon',
                    createdAt: nextMonotonicCreatedAt(),
                    id,
                    kind: 'delete',
                    offset: op.baseStart,
                    path: path.slice(),
                    ...(root !== undefined ? { root } : {}),
                    text: removed,
                  });
                }
              }
              return;
            }

            const removed = leaf.text.slice(offset, offset + length);
            if (removed.length === 0) return;
            const id = makeSugId();
            allowInternalSuggestRecord = true;
            origSetRecord('suggestions', id, {
              authorId: host.userId ?? 'anon',
              createdAt: nextMonotonicCreatedAt(),
              id,
              kind: 'delete',
              offset,
              path: path.slice(),
              ...(root !== undefined ? { root } : {}),
              text: removed,
            });
          };

          const savedEntries: Array<[keyof MutableTx, unknown]> = [];
          const overrideMethod = <K extends keyof MutableTx>(
            key: K,
            fn: MutableTx[K]
          ) => {
            savedEntries.push([key, tx[key]]);
            tx[key] = fn;
          };

          const noop = () => {};
          overrideMethod('insertText', recordTextInsert);
          overrideMethod('deleteText', recordTextDelete);
          for (const k of [
            'insertNodes',
            'removeNodes',
            'setLeafMarks',
            'setNodeProps',
            'splitNode',
            'splitLeaf',
            'joinNodes',
            'moveNode',
            'createRoot',
            'deleteRoot',
            'setMeta',
            'setRecord',
            'deleteRecord',
            'setStoredMarks',
          ] as const) {
            overrideMethod(k, noop as MutableTx[typeof k]);
          }
          overrideMethod('pushStep', (step) => {
            if (step.kind === 'setSelection') {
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
          });

          try {
            next();
          } finally {
            for (const [key, orig] of savedEntries) {
              (tx as unknown as Record<string, unknown>)[key] = orig;
            }
          }
        },
        onAbort: () => {
          allowInternalSuggestRecord = false;
        },
        onCommit: (commit) => {
          allowInternalSuggestRecord = false;
          if (commit.steps.some((step) => remappedStepObjects.has(step))) {
            return;
          }
          const { origin } = commit.meta;
          if (
            origin === 'authored:remap' ||
            origin === 'authored:accept' ||
            origin === 'authored:reject' ||
            origin === 'read:invalidate' ||
            origin === 'history:undo' ||
            origin === 'history:redo'
          ) {
            return;
          }
          if (!commit.steps.some(stepAffectsPositions)) return;
          const liveSuggestions = readSuggestionsFromValue(commit.after);
          if (liveSuggestions.length === 0) return;

          const explicitlyTouched = new Set<string>();
          for (const step of commit.steps) {
            if (step.kind === 'recordOp' && step.collection === 'suggestions') {
              explicitlyTouched.add(step.id);
            }
          }
          const remapSteps = buildRemapRecordSteps(
            liveSuggestions,
            commit.steps,
            commit.after,
            explicitlyTouched
          );
          if (remapSteps.length > 0) {
            host.applySteps(remapSteps, {
              origin: 'authored:remap',
              save: false,
            });
          }
        },
        projectRead: (view) => {
          if (state.viewMode === 'raw') return view;
          const viewSuggestions = readSuggestionsFromRecords(view.records);
          const pendingIds = new Set<string>();
          const counter = { value: 1 };
          const nextChildren = resolveInlineAuthoredNodes(
            projectAuthoredNodes(
              view.children,
              viewSuggestions,
              state.viewMode
            ),
            state.viewMode,
            pendingIds,
            counter
          );
          let nextRoots = view.roots;
          if (view.roots && Object.keys(view.roots).length > 0) {
            const projectedRoots: Record<string, readonly Descendant[]> =
              Object.create(null) as Record<string, readonly Descendant[]>;
            for (const rKey of Object.keys(view.roots)) {
              if (!isSafeObjectKey(rKey) || !Object.hasOwn(view.roots, rKey)) {
                continue;
              }
              projectedRoots[rKey] = resolveInlineAuthoredNodes(
                projectAuthoredNodes(
                  view.roots[rKey],
                  viewSuggestions,
                  state.viewMode,
                  rKey
                ),
                state.viewMode,
                pendingIds,
                counter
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
    hookMask:
      HOOK_BEFORE_COMMIT |
      HOOK_INTERCEPT_TX |
      HOOK_ON_COMMIT |
      HOOK_PROJECT_READ,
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
    const toAuthoredChange = (s: SuggestionRecord): AuthoredChange => ({
      authorId: s.authorId,
      createdAt: s.createdAt,
      groupId: s.id,
      id: s.id,
      incarnations: [s.id],
      kind: s.kind,
      path: s.path,
      ranges: [
        {
          anchor: {
            offset: s.offset,
            path: s.path,
            ...(s.root !== undefined ? { root: s.root } : {}),
          },
          focus: {
            offset: s.offset + s.text.length,
            path: s.path,
            ...(s.root !== undefined ? { root: s.root } : {}),
          },
        },
      ],
      revision: 1,
      text: s.text,
    });
    const toAuthoredGroup = (s: SuggestionRecord): AuthoredChangeGroup => ({
      authorId: s.authorId,
      changeCount: 1,
      createdAt: s.createdAt,
      id: s.id,
      revision: 1,
    });
    return {
      acceptAll: () => getPort()?.acceptAll(),
      acceptSuggestion: (id: string) =>
        getPort()?.acceptSuggestion(id) ?? false,
      canRewind: (_target: AuthoredRewindTarget): boolean => false,
      change: (id: string): AuthoredChange | null => {
        const found = readSuggestionsFromRecords(editor.read.records()).find(
          (s) => s.id === id
        );
        return found ? toAuthoredChange(found) : null;
      },
      changes: (query?: AuthoredQuery): AuthoredPage => {
        let items = readSuggestionsFromRecords(editor.read.records()).map(
          toAuthoredChange
        );
        if (query?.authorId) {
          items = items.filter((c) => c.authorId === query.authorId);
        }
        if (query?.group) {
          items = items.filter(
            (c) => c.groupId === query.group || c.id === query.group
          );
        }
        if (query?.kind) {
          items = items.filter((c) => c.kind === query.kind);
        }
        if (query?.limit !== undefined) {
          items = items.slice(0, Math.max(0, query.limit));
        }
        return { cursor: null, items };
      },
      getMode: () => getPort()?.getMode() ?? 'editing',
      // Read lensed records so LensPlugin denials/redactions are never bypassed.
      getSuggestions: () => readSuggestionsFromRecords(editor.read.records()),
      getViewMode: () => getPort()?.getViewMode() ?? 'raw',
      groupDetails: (
        groupId: string,
        _options?: Readonly<{ limit?: number }>
      ): AuthoredGroupDetails | null => {
        const found = readSuggestionsFromRecords(editor.read.records()).find(
          (s) => s.id === groupId
        );
        return found ? { changes: [toAuthoredChange(found)], parts: [] } : null;
      },
      groupMembers: (
        groupId: string
      ): readonly AuthoredChangeMember[] | null => {
        const found = readSuggestionsFromRecords(editor.read.records()).find(
          (s) => s.id === groupId
        );
        return found ? [{ id: found.id, incarnations: [found.id] }] : null;
      },
      groupOf: (changeId: string): AuthoredChangeGroup | null => {
        const found = readSuggestionsFromRecords(editor.read.records()).find(
          (s) => s.id === changeId
        );
        return found ? toAuthoredGroup(found) : null;
      },
      groups: (query?: AuthoredGroupQuery): readonly AuthoredChangeGroup[] => {
        let list = readSuggestionsFromRecords(editor.read.records());
        if (query?.authorId) {
          list = list.filter((s) => s.authorId === query.authorId);
        }
        if (query?.groupId) {
          list = list.filter((s) => s.id === query.groupId);
        }
        return list.map(toAuthoredGroup);
      },
      outcome: (id: string, _incarnation?: string): AuthoredOutcome | null => {
        const found = readSuggestionsFromRecords(editor.read.records()).some(
          (s) => s.id === id
        );
        return found ? 'pending' : null;
      },
      project: (mode: 'accepted' | 'proposed'): DocumentValue => {
        const session = editor.getSession() as InternalSession;
        const raw = session.value();
        let view: ReadView = {
          children: raw.children,
          meta: raw.meta ?? {},
          records: raw.records ?? {},
          roots: raw.roots ?? {},
          selection: session.selection,
          storedMarks: session.storedMarks,
        };
        // Pre-filter via registered lenses in kit priority order so denied suggestions cannot leak into proposed.
        for (const slot of editor.kit.capabilities) {
          if (slot.id === AUTHORED_CAPABILITY_ID) continue;
          const inst = session.capabilityInstances.get(slot.id);
          if (inst?.projectRead) {
            view = inst.projectRead(view);
          }
        }
        const port = getPort();
        const filteredDoc: DocumentValue = {
          children: view.children,
          ...(Object.keys(view.meta).length > 0 ? { meta: view.meta } : {}),
          ...(Object.keys(view.records).length > 0
            ? { records: view.records }
            : {}),
          ...(Object.keys(view.roots).length > 0 ? { roots: view.roots } : {}),
        };
        const projected = port ? port.project(filteredDoc, mode) : filteredDoc;
        // Re-run lenses over projected text so text.mask covers newly projected suggestion text too.
        let postView: ReadView = {
          children: projected.children,
          meta: projected.meta ?? {},
          records: projected.records ?? {},
          roots: projected.roots ?? {},
          selection: view.selection,
          storedMarks: view.storedMarks,
        };
        for (const slot of editor.kit.capabilities) {
          if (slot.id === AUTHORED_CAPABILITY_ID) continue;
          const inst = session.capabilityInstances.get(slot.id);
          if (inst?.projectRead) {
            postView = inst.projectRead(postView);
          }
        }
        return {
          children: postView.children,
          ...(Object.keys(postView.meta).length > 0
            ? { meta: postView.meta }
            : {}),
          ...(Object.keys(postView.records).length > 0
            ? { records: postView.records }
            : {}),
          ...(Object.keys(postView.roots).length > 0
            ? { roots: postView.roots }
            : {}),
        };
      },
      rejectAll: () => getPort()?.rejectAll(),
      rejectSuggestion: (id: string) =>
        getPort()?.rejectSuggestion(id) ?? false,
      reviewOf: (_node: unknown): AuthoredReview => ({
        accepted: {},
        hidden: false,
        marks: [],
      }),
      setMode: (mode: 'editing' | 'suggesting') => getPort()?.setMode(mode),
      setView: (next: AuthoredView): void => {
        if ('preview' in next && next.preview !== undefined) {
          getPort()?.setViewMode(next.preview);
        } else if ('intent' in next && next.intent !== undefined) {
          getPort()?.setViewMode('raw');
          getPort()?.setMode(
            next.intent === 'propose' ? 'suggesting' : 'editing'
          );
        }
      },
      setViewMode: (viewMode: 'accepted' | 'proposed' | 'raw') =>
        getPort()?.setViewMode(viewMode),
      subscribeRefusals:
        (_listener: (refusal: AuthoredRefusal) => void): (() => void) =>
        () => {},
      view: (): AuthoredView => {
        const vm = getPort()?.getViewMode() ?? 'raw';
        if (vm === 'accepted' || vm === 'proposed') {
          return { preview: vm };
        }
        const mode = getPort()?.getMode() ?? 'editing';
        return mode === 'suggesting'
          ? { intent: 'propose' }
          : { intent: 'edit' };
      },
      viewBlocks: (
        _target: AuthoredViewBlockTarget
      ): readonly AuthoredViewBlock[] => [],
    };
  },
  capabilities: (options) => [createAuthoredCapability(options)],
  commands: ({ editor }) => {
    const getPort = () =>
      editor.getPort(AuthoredPolicyPort) as AuthoredApi | undefined;
    return {
      decide: (
        input: AuthoredDecision | readonly AuthoredDecision[]
      ): AuthoredResult => {
        const decisions = Array.isArray(input) ? input : [input];
        const port = getPort();
        if (!port) return { ids: [], status: 'unchanged' };
        const applied: string[] = [];
        for (const decision of decisions) {
          if (decision.all) {
            const suggestions = readSuggestionsFromRecords(
              editor.read.records()
            ).filter(
              (s) => !decision.authorId || s.authorId === decision.authorId
            );
            for (const s of suggestions) {
              const ok =
                decision.action === 'accept'
                  ? port.acceptSuggestion(s.id)
                  : port.rejectSuggestion(s.id);
              if (ok) applied.push(s.id);
            }
          } else if (decision.changes) {
            for (const c of decision.changes) {
              const ok =
                decision.action === 'accept'
                  ? port.acceptSuggestion(c.id)
                  : port.rejectSuggestion(c.id);
              if (ok) applied.push(c.id);
            }
          } else if (decision.groups) {
            for (const g of decision.groups) {
              const ok =
                decision.action === 'accept'
                  ? port.acceptSuggestion(g.id)
                  : port.rejectSuggestion(g.id);
              if (ok) applied.push(g.id);
            }
          }
        }
        return applied.length > 0
          ? { ids: applied, status: 'applied' }
          : { ids: [], status: 'unchanged' };
      },
      withdraw: (changes: readonly AuthoredChange[]): AuthoredResult => {
        const port = getPort();
        if (!port) return { ids: [], status: 'unchanged' };
        const applied: string[] = [];
        for (const c of changes) {
          if (port.rejectSuggestion(c.id)) applied.push(c.id);
        }
        return applied.length > 0
          ? { ids: applied, status: 'applied' }
          : { ids: [], status: 'unchanged' };
      },
    };
  },
  dependencies: [SyncPlugin],
  key: 'authored',
  options: DEFAULT_AUTHORED_OPTIONS,
});

export function authored(options?: AuthoredOptions) {
  return options ? AuthoredPlugin.configure(options) : AuthoredPlugin;
}
