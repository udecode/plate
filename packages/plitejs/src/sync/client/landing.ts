import { authoredDocumentCapabilityPoint } from '../../core/authored-document-capability';
import { withAuthoredUpdateView } from '../../core/authored-runtime';
import type { DocumentChange } from '../../core/change/document-change';
import { jsonEqual } from '../../core/change/json';
import type { JsonEditorValue } from '../../core/change/tokens';
import {
  getEditorRuntime,
  getEditorRuntimeOwner,
} from '../../core/editor-runtime';
import { getActiveEditorUpdateId } from '../../core/owner-store';
import {
  getCompiledEditorSchema,
  getPluginContributions,
} from '../../core/plugin-registry';
import { registerEditorTransactionGuard } from '../../core/record-commit-enforcement';
import { applyDocumentChange } from '../../core/transaction-step';
import { withoutUpdateTagContext } from '../../core/update-context';
import type { SpeculativeUpdate } from '../../core/update-policy';
import type {
  AnyEditor,
  EditorCommit,
  EditorDocumentValue,
} from '../../interfaces/editor';
import { documentOf, sameDocument } from '../protocol';
import type { SavedBatch } from './outbox';
import type { PreparedLand } from './writer';

export type Landing = Readonly<{
  change: DocumentChange;
  delegated?: Readonly<{ actor: string; writer: string }>;
  draft: JsonEditorValue;
  head: JsonEditorValue;
  kept: SavedBatch;
  mode?: 'apply' | 'suggest';
  seq: number;
  sourceWriter?: string;
}>;

type LandingVerdict = 'failed' | 'prepared' | 'rewritten' | 'stopped' | null;

export type LandingOutcome = Readonly<{
  landedRevision?: number;
  landedSeq?: number;
  refusal?: unknown;
  thrown: Readonly<{ value: unknown }> | null;
  verdict: LandingVerdict;
}>;

type Open = {
  held: Map<object, PreparedLand>;
  id: object | null;
  landedRevision?: number;
  landedSeq?: number;
  readonly landing: Landing;
  verdict: LandingVerdict;
};

const REWRITTEN = new Error('The editor rewrote the recovered draft.');

export const openLandingGate = ({
  capture,
  editor,
  install,
  keptAt,
  prepare,
  stop,
}: Readonly<{
  capture: (
    commit: EditorCommit,
    change: DocumentChange,
    before: JsonEditorValue,
    after: JsonEditorValue
  ) => (() => void) | undefined;
  editor: AnyEditor;
  install: (prepared: PreparedLand) => number | null;
  keptAt: (seq: number, sourceWriter?: string) => SavedBatch | undefined;
  prepare: (
    seq: number,
    change: DocumentChange,
    sourceWriter?: string,
    delegated?: Readonly<{ actor: string; writer: string }>
  ) => PreparedLand;
  stop: () => void;
}>) => {
  let open: Open | null = null;
  let suppressingCapture = 0;

  const withoutAuthoredRecords = (value: JsonEditorValue): JsonEditorValue => {
    const plain = documentOf(value);

    if (!plain.records) return plain;

    const nextRecords: Record<
      string,
      NonNullable<JsonEditorValue['records']>[string]
    > = {};
    let hasOther = false;

    for (const [setName, entries] of Object.entries(plain.records)) {
      if (setName.startsWith('authored-')) continue;
      nextRecords[setName] = entries;
      hasOther = true;
    }

    const { records: _oldRecords, ...rest } = plain;

    return hasOther ? { ...rest, records: nextRecords } : rest;
  };

  const verifySuggested = (
    after: JsonEditorValue,
    before: JsonEditorValue,
    landing: Landing
  ): boolean => {
    if (
      !sameDocument(before, landing.head) ||
      sameDocument(after, before) ||
      keptAt(landing.seq, landing.sourceWriter) !== landing.kept
    ) {
      return false;
    }

    const [capability] = getPluginContributions(
      getEditorRuntimeOwner(editor),
      authoredDocumentCapabilityPoint
    );

    if (!capability) return false;

    const compiled = getCompiledEditorSchema(editor);
    const afterProposed = capability.project(
      after as EditorDocumentValue,
      'proposed',
      compiled
    );
    const draftProposed = capability.project(
      landing.draft as EditorDocumentValue,
      'proposed',
      compiled
    );
    const afterAccepted = capability.project(
      after as EditorDocumentValue,
      'accepted',
      compiled
    );
    const headAccepted = capability.project(
      landing.head as EditorDocumentValue,
      'accepted',
      compiled
    );

    if (
      !afterProposed.ok ||
      !draftProposed.ok ||
      !afterAccepted.ok ||
      !headAccepted.ok
    ) {
      return false;
    }

    return (
      jsonEqual(
        withoutAuthoredRecords(afterProposed.document),
        withoutAuthoredRecords(draftProposed.document)
      ) &&
      jsonEqual(
        withoutAuthoredRecords(afterAccepted.document),
        withoutAuthoredRecords(headAccepted.document)
      )
    );
  };

  const release = registerEditorTransactionGuard(
    editor,
    ({ after, before, change, commit }) => {
      if (
        open &&
        open.id !== null &&
        getActiveEditorUpdateId(editor) === open.id
      ) {
        const { landing } = open;
        const ok =
          landing.mode === 'suggest'
            ? verifySuggested(after, before, landing)
            : sameDocument(after, landing.draft) &&
              sameDocument(before, landing.head) &&
              keptAt(landing.seq, landing.sourceWriter) === landing.kept;

        if (!ok) {
          open.verdict = 'rewritten';
          throw REWRITTEN;
        }
        try {
          open.held.set(
            open.id,
            prepare(
              landing.seq,
              change,
              landing.sourceWriter,
              landing.delegated
            )
          );
        } catch (error) {
          open.verdict = 'failed';
          throw error;
        }
        open.verdict = 'prepared';

        return undefined;
      }
      if (suppressingCapture > 0) return undefined;
      if (commit.tags.includes('collaboration')) return undefined;

      return capture(commit, change, before, after);
    }
  );

  const suppressCapture = <T>(fn: () => T): T => {
    suppressingCapture += 1;
    try {
      return fn();
    } finally {
      suppressingCapture -= 1;
    }
  };

  const land = (landing: Landing, view: AnyEditor): LandingOutcome => {
    const state: Open = {
      held: new Map(),
      id: null,
      landing,
      verdict: null,
    };
    const trial: SpeculativeUpdate = { committed: false };
    let thrown: LandingOutcome['thrown'] = null;
    const admit = () => {
      const prepared = state.id === null ? undefined : state.held.get(state.id);

      if (!prepared) return;
      try {
        const revision = install(prepared);

        if (revision !== null) {
          state.landedRevision = revision;
          state.landedSeq = prepared.put.seq;
        } else {
          state.verdict = 'stopped';
        }
      } catch {
        state.verdict = 'stopped';
        try {
          stop();
        } catch {
          // The commit is already admitted, so a throw here would leave the
          // editor and the outbox apart with no one told.
        }
      }
    };

    open = state;
    try {
      withoutUpdateTagContext(editor, () =>
        withAuthoredUpdateView(editor, view, () =>
          getEditorRuntime(editor).update(
            (tx) => {
              state.id = getActiveEditorUpdateId(editor);
              tx.tags.add('history-skip');
              applyDocumentChange(
                getEditorRuntimeOwner(editor),
                landing.change
              );
            },
            { onAdmission: admit, speculative: trial }
          )
        )
      );
    } catch (error) {
      if (error !== REWRITTEN) thrown = { value: error };
    } finally {
      open = null;
    }

    return {
      ...(state.landedRevision === undefined
        ? {}
        : { landedRevision: state.landedRevision }),
      ...(state.landedSeq === undefined ? {} : { landedSeq: state.landedSeq }),
      ...('refusal' in trial ? { refusal: trial.refusal } : {}),
      thrown,
      verdict: state.verdict,
    };
  };

  return { land, release, suppressCapture };
};
