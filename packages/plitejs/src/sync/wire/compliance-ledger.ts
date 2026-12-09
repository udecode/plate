import type { SensitivityLattice } from '../../core/sensitivity';
import {
  type ComplianceLedgerEntry,
  complianceEntryTimestamp,
  materializeHoldStates,
} from './ediscovery';
import { isPlainObject } from './json';
import type { LegalHoldTarget } from './legal-hold';
import { evaluateActiveLegalHolds } from './legal-hold-eval';
import type { StorageAdapter, StorageKey } from './storage-adapter';

const UTF8_DECODER = new TextDecoder();
const UTF8_ENCODER = new TextEncoder();

const complianceLedgerSequenceKey = (
  prefix: StorageKey,
  sequence: number
): StorageKey => [...prefix, String(sequence).padStart(10, '0')];

export const computeComplianceHighWater = (
  entries: readonly ComplianceLedgerEntry[],
  persistedHighWater = 0
): number =>
  entries.reduce(
    (max, entry) => Math.max(max, complianceEntryTimestamp(entry)),
    persistedHighWater
  );

export const loadChunkedComplianceLedger = async (
  storage: StorageAdapter,
  prefix: StorageKey
): Promise<
  Readonly<{
    entries: ComplianceLedgerEntry[];
    highWater: number;
    nextSequence: number;
  }>
> => {
  const chunks = await storage.loadRange(prefix);
  const loaded: Array<Readonly<{ entry: ComplianceLedgerEntry; seq: number }>> =
    [];
  let maxSeq = 0;

  for (const chunk of chunks) {
    const seqStr = chunk.key.at(-1) ?? '0';
    const seq = Number.parseInt(seqStr, 10);

    if (Number.isSafeInteger(seq) && seq > maxSeq) {
      maxSeq = seq;
    }
    let parsed: unknown;

    try {
      parsed = JSON.parse(UTF8_DECODER.decode(chunk.data));
    } catch {
      continue;
    }

    if (isPlainObject(parsed) && typeof parsed.kind === 'string') {
      loaded.push({
        entry: parsed as unknown as ComplianceLedgerEntry,
        seq: Number.isFinite(seq) ? seq : 0,
      });
    }
  }
  loaded.sort((a, b) => a.seq - b.seq);
  const entries = loaded.map((item) => item.entry);

  return {
    entries,
    highWater: computeComplianceHighWater(entries),
    nextSequence: Math.max(maxSeq, entries.length) + 1,
  };
};

/**
 * Persists a WORM compliance entry to chunked storage before mutating `entries`,
 * so a storage failure never poisons in-memory compliance state.
 */
export const appendChunkedComplianceEntry = async (
  storage: StorageAdapter | undefined,
  prefix: StorageKey,
  entries: ComplianceLedgerEntry[],
  entry: ComplianceLedgerEntry,
  nextSequence?: number
): Promise<number> => {
  const sequence = Math.max(
    nextSequence ?? entries.length + 1,
    entries.length + 1
  );

  if (storage) {
    await storage.save(
      complianceLedgerSequenceKey(prefix, sequence),
      UTF8_ENCODER.encode(JSON.stringify(entry))
    );
  }
  entries.push(entry);

  return sequence;
};

export type DualClockLegalHoldTarget = Omit<LegalHoldTarget, 'epochId'> &
  Readonly<{
    /** Per-docId blob URI index so each doc-scoped hold only inspects its own covered docs. */
    docHoldBlobUrisByDocId?: ReadonlyMap<string, ReadonlySet<string>>;
    epochIds?: readonly string[];
  }>;

export type DualClockLegalHoldOptions = Readonly<{
  allowLocalComplianceExpiry?: boolean;
  clientAdvisoryClock?: boolean;
  now: number;
  persistedHighWater?: number;
  sensitivityLattice?: SensitivityLattice;
}>;

/**
 * Evaluates active WORM legal holds at both the caller clock (`now`) and the
 * monotonic high-water clock (`max(highWater, now)`), across the base target
 * and every targeted epoch ID.
 */
export const evaluateDualClockLegalHolds = (
  entries: readonly ComplianceLedgerEntry[],
  target: DualClockLegalHoldTarget,
  options: DualClockLegalHoldOptions
): Readonly<{
  blockingHoldIds: readonly string[];
  effectiveNow: number;
  held: boolean;
}> => {
  const highWater = computeComplianceHighWater(
    entries,
    options.persistedHighWater ?? 0
  );
  const effectiveNow = Math.max(highWater, options.now);

  if (entries.length === 0) {
    return Object.freeze({
      blockingHoldIds: Object.freeze([] as string[]),
      effectiveNow,
      held: false,
    });
  }

  const holdStates = [...materializeHoldStates(entries).values()];
  const { docHoldBlobUrisByDocId, epochIds, ...baseTarget } = target;
  const evalBase = {
    ...(options.allowLocalComplianceExpiry !== undefined
      ? { allowLocalComplianceExpiry: options.allowLocalComplianceExpiry }
      : {}),
    ...(options.clientAdvisoryClock !== undefined
      ? { clientAdvisoryClock: options.clientAdvisoryClock }
      : {}),
    ...(options.sensitivityLattice !== undefined
      ? { sensitivityLattice: options.sensitivityLattice }
      : {}),
  };

  const clocks =
    effectiveNow === options.now ? [options.now] : [options.now, effectiveNow];
  const uniqueEpochIds =
    epochIds && epochIds.length > 0 ? [...new Set(epochIds)] : [];
  const targets: LegalHoldTarget[] = [
    baseTarget,
    ...uniqueEpochIds.map((epochId) => ({ ...baseTarget, epochId })),
  ];

  const blockingHoldIds = new Set<string>();

  if (docHoldBlobUrisByDocId !== undefined) {
    for (const state of holdStates) {
      let stateDocUris: ReadonlySet<string> | undefined;

      if (state.latest.scope.docIds) {
        const resolved = new Set<string>();

        for (const docId of state.latest.scope.docIds) {
          const uris = docHoldBlobUrisByDocId.get(docId);

          if (uris) {
            for (const uri of uris) resolved.add(uri);
          }
        }
        stateDocUris = resolved;
      }
      for (const evalTarget of targets) {
        const scopedTarget: LegalHoldTarget = {
          ...evalTarget,
          ...(stateDocUris !== undefined
            ? { docHoldBlobUris: stateDocUris }
            : {}),
        };

        for (const evalAt of clocks) {
          const check = evaluateActiveLegalHolds([state], scopedTarget, {
            ...evalBase,
            highWaterAt: evalAt,
            now: evalAt,
          });

          for (const id of check.blockingHoldIds) {
            blockingHoldIds.add(id);
          }
        }
      }
    }
  } else {
    for (const evalTarget of targets) {
      for (const evalAt of clocks) {
        const check = evaluateActiveLegalHolds(holdStates, evalTarget, {
          ...evalBase,
          highWaterAt: evalAt,
          now: evalAt,
        });

        for (const id of check.blockingHoldIds) {
          blockingHoldIds.add(id);
        }
      }
    }
  }

  const sorted = Object.freeze([...blockingHoldIds].sort());

  return Object.freeze({
    blockingHoldIds: sorted,
    effectiveNow,
    held: sorted.length > 0,
  });
};
