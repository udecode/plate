import { readAuthoredView } from '../../core/authored-runtime';
import {
  DocumentChange,
  type DocumentChangeJson,
  getV4Steps,
} from '../../core/change/document-change';
import { jsonEqual } from '../../core/change/json';
import type { JsonNode } from '../../core/change/tokens';
import { collectRepairIdsFromSteps } from '../../core/change/v4/grid';
import { withoutRepairOrphans } from '../../core/document-admission';
import {
  liftLensChange,
  projectDocumentChangeFromSnapshots,
  projectDocumentWithLens,
  verifyLensCanonicalTransition,
} from '../../core/lens-change-project';
import { getCompiledEditorSchema } from '../../core/plugin-registry';
import { EditorReadOnlyError } from '../../core/refusal';
import {
  getSchemaLensGraphValidator,
  translateDocumentChangeWithSchemaLens,
  translateDocumentChangeWithSchemaLensDetailed,
  translateDocumentWithSchemaLens,
  translateElementNodeWithSchemaLens,
} from '../../core/schema-lens';
import type { AnyEditor } from '../../interfaces/editor';
import { type EditorLens, EditorLensError } from '../../interfaces/lens';
import {
  digestOf,
  dispositionOf,
  documentOf,
  judgeV4DecisionSpan,
  rebaseOver,
  sameDocument,
  SYNC_CLOSE,
  type SyncReceipt,
  type SyncSubmit,
  type SyncSubmitRefusal,
} from '../wire/protocol';
import { delegatedAccessOf, type SyncGrant } from './grant';
import {
  createServerAdmitHelpers,
  type ServerSettleDeps,
  type SettleOutcome,
  type SettleTurnMeta,
} from './server-admit';
import {
  attempt,
  entrySchemaAt,
  refusal,
  SERVER_WRITER,
} from './server-helpers';
import { commitAdmittedSettle } from './server-settle-commit';
import type { LoadedRoom, Member, Peer } from './server-types';
import type { SyncStorage } from './storage';
import { canonicalElementHash, checkV4Admission } from './v4-admission';

export type { ServerSettleDeps, SettleOutcome, SettleTurnMeta };

export const createServerSettlePipeline = <TEditor extends AnyEditor>(
  deps: ServerSettleDeps<TEditor>
) => {
  const {
    emitSettled,
    historyOf,
    nowMs,
    renewEditor,
    resolveLensBetween,
    schemaLenses,
    serverClock,
    servesSchema,
    storage,
  } = deps;

  const {
    admit,
    coveredStepOf,
    ownTakenBackStepOf,
    runInsideRoomHook,
    settleRoomStorage,
    takenBackStepOf,
  } = createServerAdmitHelpers<TEditor>(deps);

  const settleIn = async (
    room: LoadedRoom,
    member: Member,
    submit: SyncSubmit,
    source: 'peer' | 'server' = 'peer',
    beforeSettle: () => boolean = () => true,
    hasGrantChanged: () => boolean = () => false,
    allowOwnGap = false,
    lensPeer?: Peer,
    verifyLens?: EditorLens | null,
    turnMeta?: SettleTurnMeta
  ): Promise<SettleOutcome> => {
    const settleStorage = (settlement: Parameters<SyncStorage['settle']>[1]) =>
      settleRoomStorage(room.name, settlement);

    const commitOriginValue =
      turnMeta?.origin ?? (source === 'peer' ? 'peer' : 'server');
    const commitHopDepth = turnMeta?.hopDepth ?? 0;
    const { base: rawBase, seq, txId, writer } = submit;
    const activeLens = source === 'peer' ? (lensPeer?.lens ?? null) : null;
    const isLensSubmit = activeLens !== null && lensPeer !== undefined;
    const receiptHeadVersion = () =>
      isLensSubmit ? lensPeer.lensVersion : room.head;
    const done = (receipt: SyncReceipt | null): SettleOutcome => ({
      kind: 'receipt',
      receipt,
    });
    const refuse = (
      reason: SyncSubmitRefusal,
      options?: Readonly<{ code?: string; countAbuse?: boolean }>
    ): SettleOutcome => ({
      ...(options?.countAbuse === undefined
        ? {}
        : { countAbuse: options.countAbuse }),
      kind: 'receipt',
      receipt: refusal(submit, reason, receiptHeadVersion(), options?.code),
    });

    if (!servesSchema(room, member.schema)) return refuse('schema');
    if (member.epoch !== room.epoch) {
      return done({
        epoch: room.epoch,
        reason: 'epoch',
        seq,
        status: 'refused',
        ...(txId === undefined ? {} : { txId }),
        type: 'receipt',
        version: receiptHeadVersion(),
        writer,
      });
    }
    if (member.grant.access === 'read') return refuse('grant');

    const digest = await digestOf(submit, serverClock);

    if (digest !== submit.digest) return refuse('digest');

    if (
      source === 'peer' &&
      (writer === SERVER_WRITER || writer.startsWith('server:'))
    ) {
      return refuse('writer');
    }

    const hasAuthored = readAuthoredView(room.editor) !== undefined;
    let effectiveGrant: SyncGrant = member.grant;

    if (submit.actor !== undefined && submit.actor !== member.grant.actor) {
      const delegatedAccess =
        source === 'peer'
          ? delegatedAccessOf(member.grant, submit.actor)
          : null;

      if (
        delegatedAccess === null ||
        (delegatedAccess === 'suggest' && !hasAuthored)
      ) {
        return refuse('grant');
      }
      effectiveGrant = Object.freeze({
        access: delegatedAccess,
        actor: submit.actor,
        decide: false,
        ...(member.grant.expiresAt === undefined
          ? {}
          : { expiresAt: member.grant.expiresAt }),
        ...(member.grant.meta === undefined ? {} : { meta: member.grant.meta }),
        ...(member.grant.scope === undefined
          ? {}
          : { scope: member.grant.scope }),
      });
    }

    const writerMark = await storage.mark(room.name, writer);

    if (
      source === 'peer' &&
      writerMark &&
      writerMark.actor !== effectiveGrant.actor
    ) {
      return refuse('writer');
    }

    const isSchemaPeer = member.schema !== room.schema;
    const toPeerLens = isSchemaPeer
      ? resolveLensBetween(room.schema, member.schema)
      : null;
    const toCanonicalLens = isSchemaPeer
      ? resolveLensBetween(member.schema, room.schema)
      : null;

    if (isSchemaPeer && (!toPeerLens || !toCanonicalLens)) {
      return refuse('schema');
    }

    const key = { epoch: room.epoch, seq, writer };
    const prior = await storage.receipt(room.name, key);

    if (prior) {
      if (prior.digest !== digest) return refuse('reused');
      if (isLensSubmit) {
        const mappedVersion =
          lensPeer.canonicalToProjected.get(prior.version) ??
          lensPeer.lensVersion;
        let duplicatePublished: Readonly<{ published?: DocumentChangeJson }> =
          {};

        if (
          prior.status === 'accepted' &&
          prior.version > room.floor &&
          prior.version <= room.head
        ) {
          const histBefore = await historyOf(room, prior.version - 1);
          const histAfter =
            prior.version === room.head
              ? { baseValue: room.value }
              : await historyOf(room, prior.version);

          if (histBefore && histAfter) {
            const pBefore = attempt(() =>
              projectDocumentWithLens(
                room.editor,
                histBefore.baseValue,
                activeLens
              )
            );
            const pAfter = attempt(() =>
              projectDocumentWithLens(
                room.editor,
                histAfter.baseValue,
                activeLens
              )
            );

            if (pBefore && pAfter) {
              const dupDeltaV2 = projectDocumentChangeFromSnapshots(
                room.editor,
                pBefore.document,
                pAfter.document
              );
              const dupDelta =
                toPeerLens !== null
                  ? attempt(() =>
                      translateDocumentChangeWithSchemaLens({
                        base: pBefore.document,
                        change: dupDeltaV2,
                        lens: toPeerLens,
                      })
                    )
                  : dupDeltaV2;

              if (dupDelta && !dupDelta.empty) {
                const dupJson = dupDelta.toJSON();

                if (!jsonEqual(dupJson, submit.change)) {
                  duplicatePublished = { published: dupJson };
                }
              }
            }
          }
        }

        return done({
          ...duplicatePublished,
          seq,
          status: 'duplicate',
          ...(txId === undefined ? {} : { txId }),
          type: 'receipt',
          version: mappedVersion,
          writer,
        });
      }

      const priorEntrySchema =
        prior.status === 'accepted' &&
        prior.version > room.floor &&
        prior.version <= room.head
          ? entrySchemaAt(room.schemaBoundaries, room.schema, prior.version)
          : member.schema;

      if (
        isSchemaPeer &&
        toPeerLens !== null &&
        prior.status === 'accepted' &&
        prior.version > room.floor &&
        prior.version <= room.head &&
        priorEntrySchema !== member.schema
      ) {
        let translatedPublished: Readonly<{ published?: DocumentChangeJson }> =
          {};
        const histBefore = await historyOf(room, prior.version - 1);
        const [storedEntry] = await storage.entries(
          room.name,
          prior.version - 1,
          prior.version
        );
        const entryToPeerLens = resolveLensBetween(
          priorEntrySchema,
          member.schema
        );

        if (histBefore && storedEntry && entryToPeerLens) {
          const entryChange = attempt(() =>
            DocumentChange.fromJSON(storedEntry.change)
          );
          const roomToEntryLens =
            priorEntrySchema === room.schema
              ? null
              : resolveLensBetween(room.schema, priorEntrySchema);
          const entryBaseDoc =
            histBefore.nativeBaseSchema === priorEntrySchema
              ? histBefore.nativeBaseValue
              : priorEntrySchema === room.schema
                ? histBefore.baseValue
                : roomToEntryLens
                  ? attempt(() =>
                      documentOf(
                        translateDocumentWithSchemaLens(
                          histBefore.baseValue,
                          roomToEntryLens
                        )
                      )
                    )
                  : null;
          const peerDelta =
            entryChange &&
            entryBaseDoc &&
            attempt(() =>
              translateDocumentChangeWithSchemaLens({
                base: entryBaseDoc,
                change: entryChange,
                lens: entryToPeerLens,
              })
            );

          if (!peerDelta) {
            if (lensPeer) {
              lensPeer.deliver({ reason: 'schema', type: 'refused' });
              lensPeer.teardown(
                SYNC_CLOSE.refused,
                'Duplicate receipt could not be translated to peer schema.'
              );
            }

            return done(null);
          }

          const peerJson = peerDelta.toJSON();

          if (!jsonEqual(peerJson, submit.change)) {
            translatedPublished = { published: peerJson };
          }
        } else if (storedEntry) {
          if (lensPeer) {
            lensPeer.deliver({ reason: 'schema', type: 'refused' });
            lensPeer.teardown(
              SYNC_CLOSE.refused,
              'Duplicate receipt could not be translated to peer schema.'
            );
          }

          return done(null);
        }

        return done({
          ...translatedPublished,
          seq,
          status: 'duplicate',
          ...(txId === undefined ? {} : { txId }),
          type: 'receipt',
          version: prior.version,
          writer,
        });
      }

      return done({
        ...(prior.published ? { published: prior.published } : {}),
        seq,
        status: 'duplicate',
        ...(txId === undefined ? {} : { txId }),
        type: 'receipt',
        version: prior.version,
        writer,
      });
    }

    if (isLensSubmit) {
      if (
        !lensPeer.projectionToken ||
        submit.projectionToken !== lensPeer.projectionToken
      ) {
        return refuse('expired', { countAbuse: false });
      }
    } else if (submit.projectionToken !== undefined) {
      return refuse('expired', { countAbuse: false });
    }

    let base = rawBase;

    if (isLensSubmit) {
      if (
        submit.exactHead === true &&
        ((submit.expectedEpoch !== undefined &&
          submit.expectedEpoch !== room.epoch) ||
          rawBase !== lensPeer.lensVersion)
      ) {
        return refuse('room-head', { countAbuse: false });
      }
      const mappedCanonicalBase = lensPeer.projectedToCanonical.get(rawBase);

      if (mappedCanonicalBase === undefined) {
        return refuse('expired', { countAbuse: false });
      }
      base = mappedCanonicalBase;
    } else if (
      submit.exactHead === true &&
      ((submit.expectedEpoch !== undefined &&
        submit.expectedEpoch !== room.epoch) ||
        base !== room.head)
    ) {
      return {
        countAbuse: false,
        kind: 'receipt',
        receipt: refusal(submit, 'room-head', room.head),
      };
    }

    if (base > room.head) return refuse('ahead');
    if (base < room.floor || base < room.upgradeVersion) {
      return refuse('expired');
    }

    const submittedChange = attempt(() =>
      DocumentChange.fromJSON(submit.change)
    );

    if (!submittedChange) return refuse('invalid');

    const history = await historyOf(room, base);

    if (!history) return refuse('expired');

    const { baseValue, gap } = history;
    let change: DocumentChange = submittedChange;
    let synthesizedWrapperIds: ReadonlySet<string> = new Set();

    if (isLensSubmit) {
      const projectedBase = attempt(() =>
        projectDocumentWithLens(room.editor, baseValue, activeLens)
      );

      if (!projectedBase) return refuse('grant', { countAbuse: false });
      let changeInCanonicalLens = submittedChange;

      if (isSchemaPeer && toPeerLens && toCanonicalLens) {
        const peerBase = attempt(() =>
          documentOf(
            translateDocumentWithSchemaLens(projectedBase.document, toPeerLens)
          )
        );

        if (!peerBase) return refuse('schema', { countAbuse: false });
        const peerApplied = attempt(() => submittedChange.apply(peerBase));

        if (!peerApplied) return refuse('invalid');
        const peerValidator = schemaLenses
          ? getSchemaLensGraphValidator(schemaLenses, member.schema)
          : null;

        if (peerValidator && !peerValidator.validateDocument(peerApplied)) {
          return refuse('schema', { countAbuse: false });
        }
        const translated = attempt(() =>
          translateDocumentChangeWithSchemaLensDetailed({
            base: peerBase,
            change: submittedChange,
            lens: toCanonicalLens,
            targetBase: projectedBase.document,
          })
        );

        if (!translated) return refuse('schema', { countAbuse: false });
        ({ change: changeInCanonicalLens, synthesizedWrapperIds } = translated);
      }

      const projectedApplied = attempt(() =>
        changeInCanonicalLens.apply(projectedBase.document)
      );

      if (!projectedApplied) return refuse('invalid');

      try {
        change = liftLensChange(
          {
            ...(effectiveGrant.access === 'suggest' && hasAuthored
              ? {
                  authored: {
                    authorId: effectiveGrant.actor,
                    intent: 'propose' as const,
                    ...(effectiveGrant.decide
                      ? {}
                      : { writePolicy: 'propose-only' as const }),
                    writerScope: writer,
                  },
                }
              : {}),
            base: baseValue,
            change: changeInCanonicalLens,
            editor: room.editor,
            lens: activeLens,
          },
          { skipHiddenIdRemint: true }
        );
      } catch (error) {
        if (
          error instanceof EditorLensError ||
          error instanceof EditorReadOnlyError
        ) {
          return refuse('grant', { countAbuse: false });
        }
        return refuse('invalid');
      }
    } else if (isSchemaPeer && toPeerLens && toCanonicalLens) {
      const peerBase = attempt(() =>
        documentOf(translateDocumentWithSchemaLens(baseValue, toPeerLens))
      );

      if (!peerBase) return refuse('schema', { countAbuse: false });
      const peerApplied = attempt(() => submittedChange.apply(peerBase));

      if (!peerApplied) return refuse('invalid');
      const peerValidator = schemaLenses
        ? getSchemaLensGraphValidator(schemaLenses, member.schema)
        : null;

      if (peerValidator && !peerValidator.validateDocument(peerApplied)) {
        return refuse('schema', { countAbuse: false });
      }
      const translated = attempt(() =>
        translateDocumentChangeWithSchemaLensDetailed({
          base: peerBase,
          change: submittedChange,
          lens: toCanonicalLens,
          targetBase: baseValue,
        })
      );

      if (!translated) return refuse('schema', { countAbuse: false });
      ({ change, synthesizedWrapperIds } = translated);
    }

    const own = attempt(() => ({
      after: change.apply(baseValue),
      before: baseValue,
      change,
    }));

    if (!own) return refuse('invalid');

    const skipsOwnEntry =
      !allowOwnGap && gap.some((entry) => entry.writer === writer);

    if (skipsOwnEntry) return refuse('invalid');

    const accepted = gap.map((entry) => entry.change);
    const schema = getCompiledEditorSchema(room.editor);
    let rebasedSatisfied = false;
    const rebased = () => {
      const rebase = attempt(() =>
        rebaseOver(accepted, change, baseValue, {
          gridSpec: room.gridSpec,
          isSetValued: room.isSetValued,
        })
      );

      if (!rebase) return 'invalid';
      if (rebase.kind === 'v4-escalation') return 'lost';
      if (rebase.kind !== 'rebased') return rebase.kind;

      rebasedSatisfied = rebase.satisfied;

      const moved = rebase.change;
      const applied = attempt(() => moved.apply(room.value));

      if (!applied) return 'invalid';
      if (own.after.children.length > 0 && applied.children.length === 0) {
        return 'lost';
      }

      const cleaned = attempt(() =>
        withoutRepairOrphans(schema, room.value, {
          change: moved,
          value: applied,
        })
      );

      if (!cleaned) return 'invalid';

      if (
        cleaned.value !== applied &&
        effectiveGrant.access === 'suggest' &&
        applied.roots
      ) {
        const droppedRoots: Record<string, readonly JsonNode[]> = {};

        for (const [rootName, nodes] of Object.entries(applied.roots)) {
          if (
            !cleaned.value.roots ||
            !Object.hasOwn(cleaned.value.roots, rootName)
          ) {
            droppedRoots[rootName] = nodes;
          }
        }
        if (
          Object.keys(droppedRoots).length > 0 &&
          room.authored
            .claimsIn({ children: [], roots: droppedRoots })
            .some((claim) => claim.author !== effectiveGrant.actor)
        ) {
          return 'grant';
        }
      }

      return {
        after: cleaned.value,
        before: room.value,
        change: cleaned.change,
      };
    };
    const head = gap.length > 0 ? room.value : undefined;
    const cover = attempt(() =>
      room.authored.covers(
        own,
        effectiveGrant,
        schema,
        head && { gap: accepted, value: head }
      )
    );
    const judged =
      cover?.kind === 'at-head' || (cover?.kind === 'takes-back' && head)
        ? rebased()
        : own;

    if (typeof judged === 'string') return refuse(judged);

    const judgedCover =
      cover?.kind === 'at-head'
        ? attempt(() => room.authored.covers(judged, effectiveGrant, schema))
        : cover;
    const isTakeBack =
      judgedCover?.kind === 'takes-back' ||
      (judgedCover?.kind === 'refused' && judgedCover.why.kind === 'uncovered');
    const covered =
      judgedCover?.kind === 'takes-back'
        ? await takenBackStepOf(
            room,
            judgedCover,
            judged,
            effectiveGrant,
            writer
          )
        : judgedCover?.kind === 'refused' &&
            judgedCover.why.kind === 'uncovered'
          ? await ownTakenBackStepOf(room, judged, effectiveGrant, writer)
          : await coveredStepOf(
              room,
              judged,
              effectiveGrant,
              judgedCover,
              head
            );

    if (typeof covered === 'string') return refuse(covered);
    if (covered.structure && gap.length > 0) {
      const step = rebased();
      const matches = covered.matchesRebased ?? sameDocument;

      if (typeof step === 'string' || !matches(step.after, covered.after)) {
        return refuse('lost');
      }
    }

    const logged = covered.change;
    const mark = { actor: effectiveGrant.actor, writer };
    const judgeDecision = () => {
      const ownChange = covered.judge?.own ?? change;
      const mergedChange = covered.judge?.merged ?? logged;

      return judgeV4DecisionSpan({
        accepted,
        base: baseValue,
        isSetValued: room.isSetValued,
        merged: mergedChange,
        own: ownChange,
      });
    };

    if (logged.empty) {
      const emptyHeld = covered.judge
        ? judgeDecision() === 'held'
        : gap.length === 0 || change.empty || rebasedSatisfied;

      if (!emptyHeld) return refuse('lost');
      if (!beforeSettle()) return done(null);

      const settled = await settleStorage({
        expected: {
          epoch: room.epoch,
          head: room.head,
          revision: room.revision,
        },
        ...(turnMeta?.expectedLease === undefined
          ? {}
          : {
              expectedLease: {
                ...turnMeta.expectedLease,
                now: nowMs(),
              },
            }),
        mark,
        receipt: { digest, key, status: 'satisfied', version: room.head },
        ...(turnMeta?.turnIdempotencyKey === undefined
          ? {}
          : { turnIdempotencyKey: turnMeta.turnIdempotencyKey }),
      });

      if (!settled.ok) {
        if (settled.reason === 'duplicate') {
          return {
            kind: 'duplicate-turn',
            outbox: settled.outbox,
            receipt: settled.receipt,
            revision: settled.revision,
          };
        }
        if (settled.reason === 'lease') {
          return {
            countAbuse: false,
            kind: 'receipt',
            receipt: refusal(submit, 'lease', receiptHeadVersion()),
          };
        }
        if (settled.reason === 'outbox-limit') {
          return {
            countAbuse: false,
            kind: 'receipt',
            receipt: refusal(
              submit,
              'policy',
              receiptHeadVersion(),
              'outbox-limit'
            ),
          };
        }
        if (settled.reason === 'reservation') {
          return {
            countAbuse: false,
            kind: 'receipt',
            receipt: refusal(
              submit,
              'lease',
              receiptHeadVersion(),
              'lease-conflict'
            ),
          };
        }

        return { actual: settled.actual, kind: 'conflict' };
      }
      if (settled.floor > room.floor && room.schemaBoundaries.length > 0) {
        room.schemaBoundaries = room.schemaBoundaries.filter(
          (boundary) => boundary.version >= settled.floor
        );
      }
      room.floor = settled.floor;
      room.revision = settled.revision;
      emitSettled({
        actor: effectiveGrant.actor,
        at: nowMs(),
        epoch: room.epoch,
        hopDepth: commitHopDepth,
        origin: commitOriginValue,
        principal: member.grant.actor,
        revision: room.revision,
        room: room.name,
        seq,
        source,
        status: 'satisfied',
        version: room.head,
        writer,
      });

      return done({
        seq,
        status: 'satisfied',
        ...(txId === undefined ? {} : { txId }),
        type: 'receipt',
        version: receiptHeadVersion(),
        writer,
      });
    }
    if (
      gap.length > 0 &&
      covered.judge &&
      dispositionOf(judgeDecision(), 'live') !== 'send'
    ) {
      return refuse('lost');
    }

    const admission = admit(room, covered, source);

    if (admission.kind === 'refused') {
      return {
        ...(admission.countAbuse === undefined
          ? {}
          : { countAbuse: admission.countAbuse }),
        kind: 'receipt',
        receipt: refusal(
          submit,
          admission.reason,
          receiptHeadVersion(),
          admission.code
        ),
      };
    }

    const { bytes, commit: admittedCommit, headValue, published } = admission;

    // Post-rebase confinement check at canonical head before onAdmit / settlement:
    // ensures concurrent gap edits (or server.run retry-hook mutations) that hid
    // blocks or masked text cannot be mutated.
    const confinementLens =
      activeLens ?? (gap.length > 0 ? (verifyLens ?? null) : null);

    if (confinementLens !== null) {
      try {
        verifyLensCanonicalTransition(
          room.editor,
          confinementLens,
          room.value,
          headValue,
          admittedCommit
        );
      } catch (error) {
        renewEditor(room);
        if (
          error instanceof EditorLensError ||
          error instanceof EditorReadOnlyError
        ) {
          return refuse('grant', { countAbuse: false });
        }

        return refuse('invalid');
      }
    }
    const version = room.head + 1;
    const finalSteps =
      published.steps ?? getV4Steps(admittedCommit) ?? getV4Steps(logged) ?? [];
    const submittedRepairIds = collectRepairIdsFromSteps(
      getV4Steps(change) ?? []
    );
    const allowedRepairIds = new Set(
      [...collectRepairIdsFromSteps(getV4Steps(logged) ?? [])].filter(
        (id) => !submittedRepairIds.has(id)
      )
    );
    const v4Check = await checkV4Admission({
      after: headValue,
      allowedRepairIds:
        allowedRepairIds.size > 0 ? allowedRepairIds : undefined,
      allowedWrapperIds:
        synthesizedWrapperIds.size > 0 ? synthesizedWrapperIds : undefined,
      before: room.value,
      change: admittedCommit,
      grant: effectiveGrant,
      isRoomDecisionReplay: covered.judge !== undefined,
      isTakeBack,
      ...(room.schemaBoundaries.length > 0 && schemaLenses
        ? {
            matchDeletedNodeHash: async (node, deleted) => {
              if (deleted.nodeHash === null) return false;
              const delSchema = entrySchemaAt(
                room.schemaBoundaries,
                room.schema,
                deleted.version
              );

              if (delSchema === room.schema) return false;
              const toDeletedSchema = resolveLensBetween(
                room.schema,
                delSchema
              );

              if (!toDeletedSchema) return false;
              const translatedNode = attempt(() =>
                translateElementNodeWithSchemaLens(node, toDeletedSchema)
              );

              if (!translatedNode) return false;

              return (
                (await canonicalElementHash(translatedNode)) ===
                deleted.nodeHash
              );
            },
          }
        : {}),
      ...(covered.replayedIds ? { replayedIds: covered.replayedIds } : {}),
      roomName: room.name,
      source,
      steps: finalSteps,
      storage,
      version,
      writer,
    });

    if (!v4Check.ok) {
      renewEditor(room);

      return refuse(v4Check.reason);
    }

    if (!beforeSettle()) {
      renewEditor(room);

      return done(null);
    }

    return commitAdmittedSettle({
      activeLens,
      admission,
      admittedCommit,
      beforeSettle,
      bytes,
      change,
      commitHopDepth,
      commitOriginValue,
      covered,
      deps,
      digest,
      done,
      effectiveGrant,
      finalSteps,
      hasGrantChanged,
      headValue,
      isSchemaPeer,
      key,
      lensPeer,
      mark,
      member,
      published,
      receiptHeadVersion,
      refuse,
      room,
      runInsideRoomHook,
      seq,
      settleStorage,
      source,
      submit,
      toPeerLens,
      turnMeta,
      txId,
      v4Check,
      version,
      writer,
    });
  };

  return {
    admit,
    settleIn,
  };
};
