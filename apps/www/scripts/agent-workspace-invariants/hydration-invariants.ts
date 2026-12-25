import {
  type ArtifactHydrationEvent,
  type ArtifactHydrationMap,
  createInitialHydrationMap,
  createSerializedPersistQueue,
  getConfirmedArtifactVersion,
  isArtifactVersionConfirmed,
  reduceArtifactHydration,
  resolveHydratedWorkspaceDocument,
} from '../../src/registry/components/editor/artifact-hydration';
import { type InvariantCheckFn, makeDoc, makeRng } from './harness';

const checkHydrationTransition = (
  check: InvariantCheckFn,
  prev: ReturnType<typeof createInitialHydrationMap>[string] | undefined,
  next: ReturnType<typeof createInitialHydrationMap>[string] | undefined,
  event: ArtifactHydrationEvent,
  highWaterVersion: number | undefined,
  dirtySeen: boolean,
  caseId: string
) => {
  const nextConfirmed = getConfirmedArtifactVersion(next);
  if (
    !(event.type === 'persist-saved' && event.allowDowngrade) &&
    highWaterVersion !== undefined &&
    nextConfirmed !== undefined
  ) {
    check(
      'monotonic-confirmed-version',
      caseId,
      nextConfirmed >= highWaterVersion,
      `Confirmed version downgraded from ${highWaterVersion} to ${nextConfirmed} on ${event.type}`,
      'Reject lower versions into stale-write in reduceArtifactHydration.'
    );
  }

  if (dirtySeen) {
    check(
      'dirty-flag-monotonic',
      caseId,
      Boolean(next?.dirty),
      `dirty flag cleared unexpectedly after mark-dirty on ${event.type}`,
      'Preserve dirty=true across hydration transitions until scope-reset.'
    );

    const resolved = resolveHydratedWorkspaceDocument(
      { document: makeDoc('Server doc'), version: 99 },
      makeDoc('Initial'),
      makeDoc('Initial'),
      next
    );
    check(
      'dirty-document-never-overwritten',
      caseId,
      resolved === null,
      'resolveHydratedWorkspaceDocument overwrote a dirty local document.',
      'Return null when isArtifactHydrationDirty(hydration) is true.'
    );
  }

  const prevConfirmed = getConfirmedArtifactVersion(prev);
  if (
    prevConfirmed !== undefined &&
    ((event.type === 'load-settled' &&
      event.saved !== null &&
      event.saved.version < prevConfirmed) ||
      (event.type === 'persist-saved' &&
        !event.allowDowngrade &&
        event.saved.version < prevConfirmed))
  ) {
    check(
      'lower-version-triggers-stale-write',
      caseId,
      next?.kind === 'stale-write' && next.version === prevConfirmed,
      `Expected stale-write keeping version ${prevConfirmed}, got ${JSON.stringify(next)}`,
      'Transition lower incoming versions to stale-write in reduceArtifactHydration.'
    );
  }
};

export const runHydrationInvariants = async (
  check: InvariantCheckFn,
  { light }: Readonly<{ light: boolean }>
) => {
  // Calibration: prove a synthetic downgrade violates the hydration oracle.
  const buggyNext = {
    dirty: false,
    kind: 'confirmed' as const,
    revision: 1,
    version: 2,
  };
  const confirmed = getConfirmedArtifactVersion(buggyNext);
  check(
    'calibration-hydration-oracle',
    'calibration:hydration-downgrade',
    confirmed !== undefined && confirmed < 5,
    'Hydration downgrade calibration did not detect version 2 < 5.',
    'Check hydration oracle comparator in agent-workspace-invariants.ts.'
  );

  const seedCount = light ? 24 : 96;
  const stepsPerSeed = light ? 20 : 40;

  for (let seed = 1; seed <= seedCount; seed += 1) {
    const rng = makeRng(seed * 4999 + 13);
    const artifactId = `doc-${seed}`;
    let map: ArtifactHydrationMap = createInitialHydrationMap(
      [{ id: artifactId }],
      { hasLoader: true }
    );

    if (seed % 2 === 0) {
      map = {
        [artifactId]: {
          cachedVersion: 1 + Math.floor(rng() * 5),
          dirty: false,
          kind: 'cached-preview',
          revision: 0,
        },
      };
      check(
        'cached-preview-never-confirmed',
        `hydration-seed-${seed}:init`,
        !isArtifactVersionConfirmed(map[artifactId]) &&
          getConfirmedArtifactVersion(map[artifactId]) === undefined,
        'cached-preview state falsely reported server confirmation.',
        'Keep cached-preview unconfirmed in artifact-hydration.ts.'
      );
    }

    let highWaterVersion: number | undefined;
    let dirtySeen = false;

    for (let step = 0; step < stepsPerSeed; step += 1) {
      const roll = Math.floor(rng() * 6);
      let event: ArtifactHydrationEvent;

      if (roll === 0) {
        event = { artifactId, type: 'start-sync' };
      } else if (roll === 1) {
        event = { artifactId, type: 'mark-dirty' };
        dirtySeen = true;
      } else if (roll === 2) {
        event = { artifactId, type: 'load-failed' };
      } else if (roll === 3) {
        const version = 1 + Math.floor(rng() * 10);
        event = {
          artifactId,
          hydratedDocument: rng() < 0.5,
          saved: rng() < 0.15 ? null : { version },
          type: 'load-settled',
        };
      } else if (roll === 4) {
        const version = 1 + Math.floor(rng() * 10);
        event = {
          artifactId,
          saved: { version },
          type: 'persist-saved',
        };
      } else {
        const version = 1 + Math.floor(rng() * 5);
        event = {
          allowDowngrade: true,
          artifactId,
          saved: { version },
          type: 'persist-saved',
        };
      }

      const prev = map[artifactId];
      const nextMap = reduceArtifactHydration(map, event);
      const next = nextMap[artifactId];
      const caseId = `hydration-seed-${seed}:step-${step}:${event.type}`;

      checkHydrationTransition(
        check,
        prev,
        next,
        event,
        highWaterVersion,
        dirtySeen,
        caseId
      );

      if (event.type === 'persist-saved' && event.allowDowngrade) {
        highWaterVersion = event.saved.version;
      } else {
        const nextConfirmed = getConfirmedArtifactVersion(next);
        if (
          nextConfirmed !== undefined &&
          (highWaterVersion === undefined || nextConfirmed > highWaterVersion)
        ) {
          highWaterVersion = nextConfirmed;
        }
      }

      map = nextMap;
    }
  }

  const queue = createSerializedPersistQueue();
  const order: string[] = [];

  const p1 = queue.enqueue('a', async () => {
    await new Promise<void>((resolveTimer) => {
      setTimeout(resolveTimer, 15);
    });
    order.push('a1');
    return 1;
  });
  const p2 = queue
    .enqueue('a', () => {
      order.push('a2-fail');
      throw new Error('transient');
    })
    .catch(() => 'caught');
  const p3 = queue.enqueue('a', () => {
    order.push('a3');
    return Promise.resolve(3);
  });

  const results = await Promise.all([p1, p2, p3]);
  check(
    'persist-queue-fifo-after-error',
    'persist-queue:fifo',
    order.join(',') === 'a1,a2-fail,a3' &&
      results[0] === 1 &&
      results[1] === 'caught' &&
      results[2] === 3,
    `Persist queue executed out of order or stalled after error: order=${order.join(',')}, results=${JSON.stringify(results)}`,
    'Ensure createSerializedPersistQueue catches predecessor rejections and preserves FIFO ordering.'
  );
};
