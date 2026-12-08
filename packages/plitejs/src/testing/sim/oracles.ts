import {
  canonicalDocumentDigest,
  canonicalJsonString,
} from '../../core/canonical-digest';
import type { JsonEditorValue } from '../../core/change/tokens';
import type { AnyEditor, EditorDocumentValue } from '../../interfaces/editor';

/** One invariant violation reported by a `SimOracle`. */
export type SimViolation = Readonly<{
  /** Human-readable explanation of the invariant failure. */
  detail: string;
  /** Oracle name (part 1 of `SimFailureIdentity`). */
  oracle: string;
  /** Stable, step-index-free failure signature (part 2 of `SimFailureIdentity`). */
  signature: string;
  /** Optional 0-based step index where the failure was observed. */
  stepIndex?: number;
}>;

/** Context supplied to `SimOracle.check`. */
export type SimOracleContext = Readonly<{
  phase: 'final' | 'step';
  stepIndex: number;
}>;

/** Pluggable invariant checker run during and/or at the end of a simulation. */
export type SimOracle<TWorld> = Readonly<{
  check: (
    world: TWorld,
    ctx: SimOracleContext
  ) =>
    | Promise<SimViolation | readonly SimViolation[] | void>
    | SimViolation
    | readonly SimViolation[]
    | void;
  name: string;
}>;

/** Peer input accepted by `convergenceOracle` and `projectionNonInterferenceOracle`. */
export type SimDocumentPeer =
  | AnyEditor
  | Readonly<{
      digest?: () => string;
      document?: () => EditorDocumentValue | JsonEditorValue;
      id: string;
    }>;

const isEditorLike = (value: SimDocumentPeer): value is AnyEditor =>
  typeof value === 'object' &&
  value !== null &&
  'read' in value &&
  typeof value.read?.value === 'function';

const readPeerDigest = (
  peer: SimDocumentPeer,
  index: number
): Readonly<{ digest: string; id: string }> => {
  if (isEditorLike(peer)) {
    return {
      digest: canonicalDocumentDigest(peer.read.value()),
      id: `editor-${index}`,
    };
  }
  if (peer.digest) {
    return { digest: peer.digest(), id: peer.id };
  }
  if (peer.document) {
    return {
      digest: canonicalDocumentDigest(peer.document()),
      id: peer.id,
    };
  }
  throw new Error(
    `convergenceOracle: peer "${peer.id}" must provide document() or digest().`
  );
};

/**
 * Built-in convergence oracle asserting all canonical peers share an identical
 * `canonicalDocumentDigest` (or custom `digest()`) after quiescence.
 */
export const convergenceOracle = <TWorld>(
  options: Readonly<{
    name?: string;
    peers: (world: TWorld) => readonly SimDocumentPeer[];
    /** When `true`, also checks convergence after every step (default `false`: final only). */
    everyStep?: boolean;
  }>
): SimOracle<TWorld> => {
  const name = options.name ?? 'convergence';

  return Object.freeze({
    check: (world, ctx) => {
      if (ctx.phase === 'step' && !options.everyStep) return undefined;
      const peers = options.peers(world);

      if (peers.length < 2) return undefined;
      const digests = peers.map(readPeerDigest);
      const expected = digests[0];
      const diverged = digests.filter((p) => p.digest !== expected.digest);

      if (diverged.length === 0) return undefined;
      const ids = [expected.id, ...diverged.map((p) => p.id)].sort().join(',');

      return Object.freeze({
        detail: `Peers diverged after quiescence: ${digests.map((p) => `${p.id}=${p.digest.slice(0, 12)}`).join(', ')}`,
        oracle: name,
        signature: `divergence:${ids}`,
        ...(ctx.phase === 'step' ? { stepIndex: ctx.stepIndex } : {}),
      });
    },
    name,
  });
};

/**
 * Built-in projection / `#4`/`#13` lens non-interference oracle asserting every
 * projected peer matches an independent `expectedView(canonical, peerId)` oracle
 * and contains zero forbidden canary tokens.
 */
export const projectionNonInterferenceOracle = <TWorld>(
  options: Readonly<{
    canonical: (world: TWorld) => EditorDocumentValue | JsonEditorValue;
    expectedView?: (
      canonical: EditorDocumentValue | JsonEditorValue,
      peerId: string
    ) => EditorDocumentValue | JsonEditorValue;
    forbiddenTokens?: (world: TWorld, peerId: string) => readonly string[];
    name?: string;
    projectedPeers: (world: TWorld) => readonly SimDocumentPeer[];
  }>
): SimOracle<TWorld> => {
  const name = options.name ?? 'projection-non-interference';

  return Object.freeze({
    check: (world, ctx) => {
      const canonicalDoc = options.canonical(world);
      const projected = options.projectedPeers(world);
      const violations: SimViolation[] = [];

      for (let index = 0; index < projected.length; index += 1) {
        const peer = projected[index];
        const peerId = isEditorLike(peer) ? `projected-${index}` : peer.id;
        const peerDoc = isEditorLike(peer)
          ? peer.read.value()
          : peer.document?.();

        if (!peerDoc) continue;

        if (options.forbiddenTokens) {
          const serialized = canonicalJsonString(peerDoc);

          for (const token of options.forbiddenTokens(world, peerId)) {
            if (token.length > 0 && serialized.includes(token)) {
              violations.push(
                Object.freeze({
                  detail: `Projected peer "${peerId}" leaked forbidden token "${token}".`,
                  oracle: name,
                  signature: `projection-leak:${peerId}`,
                  ...(ctx.phase === 'step' ? { stepIndex: ctx.stepIndex } : {}),
                })
              );
              break;
            }
          }
        }

        if (ctx.phase === 'final' && options.expectedView) {
          const actualDigest = canonicalDocumentDigest(peerDoc);
          const expectedDigest = canonicalDocumentDigest(
            options.expectedView(canonicalDoc, peerId)
          );

          if (actualDigest !== expectedDigest) {
            violations.push(
              Object.freeze({
                detail: `Projected peer "${peerId}" diverged from independent expectedView oracle (${actualDigest.slice(0, 12)} !== ${expectedDigest.slice(0, 12)}).`,
                oracle: name,
                signature: `projection-divergence:${peerId}`,
              })
            );
          }
        }
      }

      return violations.length > 0 ? violations : undefined;
    },
    name,
  });
};

/**
 * Built-in durability oracle asserting every committed live-peer token survives
 * in the converged canonical document or an explicit accounted-for set
 * (admitted delete, kept conflict card, crash drop, or policy refusal).
 */
export const noSilentLossOracle = <TWorld>(
  options: Readonly<{
    accountedFor?: (world: TWorld, token: string) => boolean;
    canonicalText: (world: TWorld) => string;
    committedTokens: (world: TWorld) => Iterable<string>;
    name?: string;
  }>
): SimOracle<TWorld> => {
  const name = options.name ?? 'no-silent-loss';

  return Object.freeze({
    check: (world, ctx) => {
      if (ctx.phase !== 'final') return undefined;
      const text = options.canonicalText(world);
      const missing: string[] = [];

      for (const token of options.committedTokens(world)) {
        if (text.includes(token)) continue;
        if (options.accountedFor?.(world, token)) continue;
        missing.push(token);
      }

      if (missing.length === 0) return undefined;

      return Object.freeze({
        detail: `Silent loss of ${missing.length} committed token(s): ${missing.slice(0, 5).join(', ')}`,
        oracle: name,
        signature: 'silent-loss',
      });
    },
    name,
  });
};
