import {
  applyStep,
  applyStepsToValue,
  AuthoredPolicyPort,
  type AuthoredPolicyPortApi,
  type CapabilitySlot,
  cloneValue,
  definePlugin,
  type DocumentValue,
  getNodeAtDoc,
  HOOK_INTERCEPT_TX,
  HOOK_ON_COMMIT,
  HOOK_PROJECT_READ,
  type InternalSession,
  isTextNode,
  type Path,
  pathEquals,
  type ReadView,
  type Step,
  type Transaction,
} from '../core';
import { SyncPlugin } from '../sync';
import {
  AUTHORED_EVENTS_COLLECTION,
  type AuthoredDocumentProjection,
  type AuthoredFormatProjection,
  findSuggestionCollection,
  isBlockEmptyAfterProjection,
  isSuggestionCollection,
  projectAuthoredDocument,
  projectAuthoredNodes,
  projectDocumentAuthored,
  readSuggestionsFromRecords,
  readSuggestionsFromValue,
  type SuggestionRecord,
} from './projection';
import {
  buildProposedSegments,
  remapSuggestionAcrossSteps,
  resolveProposedOffsetToBase,
  seedNextSuggestionId,
  stepAffectsPositions,
} from './remap';

export type {
  AuthoredDocumentProjection,
  AuthoredFormatProjection,
  SuggestionRecord,
};
export {
  isBlockEmptyAfterProjection,
  projectAuthoredDocument,
  projectAuthoredNodes,
};

export const AUTHORED_COLOR_COUNT = 7;

export function suggestionColorOf(userId: string): number {
  let hash = 0;
  for (let i = 0; i < userId.length; i += 1) {
    hash = (hash * 31 + userId.charCodeAt(i)) % AUTHORED_COLOR_COUNT;
  }
  return Math.abs(hash);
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

let nextSessionCounter = 1;

function createSessionNonce(): string {
  const seq = nextSessionCounter;
  nextSessionCounter += 1;
  const rand = Math.floor(Math.random() * 0x1_00_00_00)
    .toString(36)
    .padStart(4, '0');
  return `${seq.toString(36)}${rand}`;
}

export function createAuthoredCapability(
  options: AuthoredOptions = {}
): CapabilitySlot<AuthoredState, AuthoredApi> {
  return {
    createSessionState: (host) => {
      const sessionNonce = createSessionNonce();
      const state: AuthoredState = {
        mode: options.mode ?? 'editing',
        nextSugId: seedNextSuggestionId(host.getValue()),
        suggestions: [],
        viewMode: options.viewMode ?? 'raw',
      };
      let lastTimestamp = 0;
      let remappedInTx = false;

      const nextMonotonicCreatedAt = (): number => {
        const now = Date.now();
        lastTimestamp = Math.max(now, lastTimestamp + 1);
        return lastTimestamp;
      };

      const getLiveSuggestions = (): SuggestionRecord[] =>
        readSuggestionsFromValue(host.getValue());

      const buildRemapRecordSteps = (
        original: SuggestionRecord,
        remappedList: readonly SuggestionRecord[],
        records?: Readonly<Record<string, Readonly<Record<string, unknown>>>>
      ): Step[] => {
        if (remappedList.length === 1 && remappedList[0] === original) {
          return [];
        }
        const collection = findSuggestionCollection(records, original.id);
        if (remappedList.length === 0) {
          return [
            {
              collection,
              id: original.id,
              kind: 'recordOp',
              next: undefined,
              prev: cloneValue(original),
            },
          ];
        }
        const out: Step[] = [];
        for (let i = 0; i < remappedList.length; i += 1) {
          const frag = remappedList[i];
          out.push({
            collection,
            id: frag.id,
            kind: 'recordOp',
            next: frag,
            prev: i === 0 ? cloneValue(original) : undefined,
          });
        }
        return out;
      };

      const buildAcceptSteps = (
        sug: SuggestionRecord,
        allSuggestions: readonly SuggestionRecord[]
      ): Step[] => {
        const beforeVal = host.getValue();
        const sugCol = findSuggestionCollection(beforeVal.records, sug.id);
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
        const afterSplice = applyStep(beforeVal, spliceStep);
        const steps: Step[] = [
          spliceStep,
          {
            collection: sugCol,
            id: sug.id,
            kind: 'recordOp',
            next: undefined,
            prev: cloneValue(sug),
          },
        ];
        const acceptedInsert = sug.kind === 'insert' ? sug : undefined;
        for (const other of allSuggestions) {
          if (other.id === sug.id) continue;
          const remapped = remapSuggestionAcrossSteps(
            other,
            [spliceStep],
            afterSplice,
            acceptedInsert
          );
          steps.push(
            ...buildRemapRecordSteps(other, remapped, beforeVal.records)
          );
        }
        return steps;
      };

      const api: AuthoredApi = {
        acceptAll: () => {
          const failedIds = new Set<string>();
          let guard = 0;
          while (guard < 10_000) {
            guard += 1;
            const current = getLiveSuggestions();
            const live = current.find((s) => !failedIds.has(s.id));
            if (!live) break;
            const steps = buildAcceptSteps(live, current);
            try {
              const res = host.applySteps(steps, {
                origin: 'authored:accept',
                save: true,
              });
              if (res === null) failedIds.add(live.id);
            } catch {
              failedIds.add(live.id);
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
          projectDocumentAuthored(value, readSuggestionsFromValue(value), mode)
            .document,
        rejectAll: () => {
          const val = host.getValue();
          const current = readSuggestionsFromValue(val);
          if (current.length === 0) return;
          const steps: Step[] = current.map((sug) => ({
            collection: findSuggestionCollection(val.records, sug.id),
            id: sug.id,
            kind: 'recordOp',
            next: undefined,
            prev: cloneValue(sug),
          }));
          host.applySteps(steps, { origin: 'authored:reject', save: true });
        },
        rejectSuggestion: (id) => {
          const val = host.getValue();
          const current = readSuggestionsFromValue(val);
          const sug = current.find((s) => s.id === id);
          if (!sug) return false;
          const committed = host.applySteps(
            [
              {
                collection: findSuggestionCollection(val.records, sug.id),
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
                isSuggestionCollection(step.collection)
              ) {
                explicitlyTouched.add(step.id);
              }
            }
            const afterRaw = applyStepsToValue(beforeValue, recordedSteps);
            for (const sug of beforeSuggestions) {
              if (explicitlyTouched.has(sug.id)) continue;
              const remapped = remapSuggestionAcrossSteps(
                sug,
                recordedSteps,
                afterRaw
              );
              if (remapped.length === 1 && remapped[0] === sug) continue;
              const col = findSuggestionCollection(beforeValue.records, sug.id);
              if (remapped.length === 0) {
                rawTx.deleteRecord(col, sug.id);
              } else {
                for (const frag of remapped) {
                  rawTx.setRecord(col, frag.id, frag);
                }
              }
            }
            remappedInTx = true;
            return;
          }

          type MutableTx = {
            -readonly [K in keyof Transaction]: Transaction[K];
          };
          const tx = rawTx as MutableTx;
          const origInsert = tx.insertText;
          const origDelete = tx.deleteText;
          const origInsertNodes = tx.insertNodes;
          const origRemoveNodes = tx.removeNodes;
          const origSetLeafMarks = tx.setLeafMarks;
          const origSetNodeProps = tx.setNodeProps;
          const origSplitNode = tx.splitNode;
          const origSplitLeaf = tx.splitLeaf;
          const origJoinNodes = tx.joinNodes;
          const origMoveNode = tx.moveNode;
          const origCreateRoot = tx.createRoot;
          const origDeleteRoot = tx.deleteRoot;
          const origSetMeta = tx.setMeta;
          const origSetRecord = tx.setRecord;
          const origDeleteRecord = tx.deleteRecord;
          const origSetStoredMarks = tx.setStoredMarks;
          const origPushStep = tx.pushStep;

          const makeSugId = (): string => {
            const actor = host.userId ?? 'anon';
            const live = applyStepsToValue(host.getValue(), tx.steps);
            const existingEvents = live.records?.[AUTHORED_EVENTS_COLLECTION];
            const existingLegacy = live.records?.suggestions;
            const seeded = seedNextSuggestionId(live);
            if (seeded > state.nextSugId) state.nextSugId = seeded;
            const isTaken = (id: string): boolean =>
              Boolean(
                (existingEvents && Object.hasOwn(existingEvents, id)) ||
                (existingLegacy && Object.hasOwn(existingLegacy, id))
              );
            let candidate = `sug_${actor}_${sessionNonce}_${state.nextSugId}`;
            state.nextSugId += 1;
            while (isTaken(candidate)) {
              candidate = `sug_${actor}_${sessionNonce}_${state.nextSugId}`;
              state.nextSugId += 1;
            }
            return candidate;
          };

          const getTxSuggestions = (
            path: Path,
            root?: string
          ): {
            readonly records: DocumentValue['records'];
            readonly sugs: SuggestionRecord[];
          } => {
            const curRaw = applyStepsToValue(host.getValue(), tx.steps);
            return {
              records: curRaw.records,
              sugs: readSuggestionsFromValue(curRaw).filter(
                (s) => s.root === root && pathEquals(s.path, path)
              ),
            };
          };

          const recordTextInsert = (
            path: Path,
            offset: number,
            text: string,
            root?: string
          ) => {
            if (text.length === 0) return;
            const baseLeaf = getNodeAtDoc(host.getValue(), path, root);
            const baseLen =
              baseLeaf && isTextNode(baseLeaf) ? baseLeaf.text.length : offset;

            let baseOffset = Math.max(0, Math.min(offset, baseLen));
            if (state.viewMode === 'proposed') {
              const { records, sugs: leafSugs } = getTxSuggestions(path, root);
              const resolved = resolveProposedOffsetToBase(
                offset,
                baseLen,
                leafSugs
              );
              if (resolved.kind === 'inside-insert') {
                const updated: SuggestionRecord = {
                  ...resolved.target,
                  text:
                    resolved.target.text.slice(0, resolved.innerOffset) +
                    text +
                    resolved.target.text.slice(resolved.innerOffset),
                };
                const targetCol = findSuggestionCollection(records, updated.id);
                origSetRecord(targetCol, updated.id, updated);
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
            origSetRecord(AUTHORED_EVENTS_COLLECTION, id, rec);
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
              const { records, sugs: leafSugs } = getTxSuggestions(path, root);
              const segments = buildProposedSegments(
                leaf.text.length,
                leafSugs
              );
              const delStart = Math.max(0, offset);
              const delEnd = delStart + length;
              for (const seg of segments) {
                const oStart = Math.max(delStart, seg.propStart);
                const oEnd = Math.min(delEnd, seg.propEnd);
                if (oEnd <= oStart) continue;
                if (seg.kind === 'insert') {
                  const innerStart = oStart - seg.propStart;
                  const innerEnd = oEnd - seg.propStart;
                  const nextText =
                    seg.sug.text.slice(0, innerStart) +
                    seg.sug.text.slice(innerEnd);
                  const targetCol = findSuggestionCollection(
                    records,
                    seg.sug.id
                  );
                  if (nextText.length === 0) {
                    origDeleteRecord(targetCol, seg.sug.id);
                  } else {
                    origSetRecord(targetCol, seg.sug.id, {
                      ...seg.sug,
                      text: nextText,
                    });
                  }
                } else {
                  const baseDelStart = seg.baseStart + (oStart - seg.propStart);
                  const baseDelEnd = seg.baseStart + (oEnd - seg.propStart);
                  const removed = leaf.text.slice(baseDelStart, baseDelEnd);
                  if (removed.length === 0) continue;
                  const id = makeSugId();
                  const rec: SuggestionRecord = {
                    authorId: host.userId ?? 'anon',
                    createdAt: nextMonotonicCreatedAt(),
                    id,
                    kind: 'delete',
                    offset: baseDelStart,
                    path: path.slice(),
                    ...(root !== undefined ? { root } : {}),
                    text: removed,
                  };
                  origSetRecord(AUTHORED_EVENTS_COLLECTION, id, rec);
                }
              }
              return;
            }

            const removed = leaf.text.slice(offset, offset + length);
            if (removed.length === 0) return;
            const id = makeSugId();
            const rec: SuggestionRecord = {
              authorId: host.userId ?? 'anon',
              createdAt: nextMonotonicCreatedAt(),
              id,
              kind: 'delete',
              offset,
              path: path.slice(),
              ...(root !== undefined ? { root } : {}),
              text: removed,
            };
            origSetRecord(AUTHORED_EVENTS_COLLECTION, id, rec);
          };

          tx.insertText = recordTextInsert;
          tx.deleteText = recordTextDelete;
          tx.insertNodes = () => {};
          tx.removeNodes = () => {};
          tx.setLeafMarks = () => {};
          tx.setNodeProps = () => {};
          tx.splitNode = () => {};
          tx.splitLeaf = () => {};
          tx.joinNodes = () => {};
          tx.moveNode = () => {};
          tx.createRoot = () => {};
          tx.deleteRoot = () => {};
          tx.setMeta = () => {};
          tx.setRecord = () => {};
          tx.deleteRecord = () => {};
          tx.setStoredMarks = () => {};
          tx.pushStep = (step) => {
            if (step.kind === 'setSelection') {
              origPushStep(step);
              return;
            }
            if (
              step.kind === 'recordOp' &&
              (step.collection === 'suggestions' ||
                step.collection.startsWith('authored-'))
            ) {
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
            tx.splitLeaf = origSplitLeaf;
            tx.joinNodes = origJoinNodes;
            tx.moveNode = origMoveNode;
            tx.createRoot = origCreateRoot;
            tx.deleteRoot = origDeleteRoot;
            tx.setMeta = origSetMeta;
            tx.setRecord = origSetRecord;
            tx.deleteRecord = origDeleteRecord;
            tx.setStoredMarks = origSetStoredMarks;
            tx.pushStep = origPushStep;
          }
        },
        onAbort: () => {
          remappedInTx = false;
        },
        onCommit: (commit) => {
          if (remappedInTx) {
            remappedInTx = false;
            return;
          }
          const { origin } = commit.meta;
          if (
            origin === 'authored:remap' ||
            origin === 'authored:remap-remote' ||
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
            if (
              step.kind === 'recordOp' &&
              isSuggestionCollection(step.collection)
            ) {
              explicitlyTouched.add(step.id);
            }
          }

          const remapSteps: Step[] = [];
          for (const sug of liveSuggestions) {
            if (explicitlyTouched.has(sug.id)) continue;
            const remapped = remapSuggestionAcrossSteps(
              sug,
              commit.steps,
              commit.after
            );
            remapSteps.push(
              ...buildRemapRecordSteps(sug, remapped, commit.after.records)
            );
          }
          if (remapSteps.length > 0) {
            host.applySteps(remapSteps, {
              origin:
                origin === 'sync:remote'
                  ? 'authored:remap-remote'
                  : 'authored:remap',
              save: false,
            });
          }
        },
        projectRead: (view) => {
          if (state.viewMode === 'raw') return view;
          const viewSuggestions = readSuggestionsFromRecords(view.records);
          const projected = projectDocumentAuthored(
            {
              children: view.children,
              meta: view.meta,
              records: view.records,
              roots: view.roots,
            },
            viewSuggestions,
            state.viewMode,
            false
          ).document;
          return {
            ...view,
            children: projected.children,
            ...(projected.roots ? { roots: projected.roots } : {}),
          };
        },
        state,
      };
    },
    hookMask: HOOK_INTERCEPT_TX | HOOK_ON_COMMIT | HOOK_PROJECT_READ,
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
      project: (mode: 'accepted' | 'proposed'): DocumentValue => {
        const session = editor.getSession() as InternalSession;
        const raw = session.value();
        const port = getPort();
        const projected = port ? port.project(raw, mode) : raw;
        let view: ReadView = {
          children: projected.children,
          meta: projected.meta ?? {},
          records: projected.records ?? {},
          roots: projected.roots ?? {},
          selection: session.selection,
          storedMarks: session.storedMarks,
        };
        for (const [id, inst] of session.capabilityInstances) {
          if (id === AUTHORED_CAPABILITY_ID) continue;
          if (inst.projectRead) {
            view = inst.projectRead(view);
          }
        }
        return {
          children: view.children,
          ...(Object.keys(view.meta).length > 0 ? { meta: view.meta } : {}),
          ...(Object.keys(view.records).length > 0
            ? { records: view.records }
            : {}),
          ...(Object.keys(view.roots).length > 0 ? { roots: view.roots } : {}),
        };
      },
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
