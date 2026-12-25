import type { ElementNode } from 'platejs';

import {
  claimOf,
  COHORTS,
  controlOf,
  type ModelLaneConfig,
} from './model-lane-config.ts';
import {
  type BoardDriver,
  type BoardFixture,
  type BoardWorkload,
  buildBoardFixture,
  buildFlatFixture,
  createBoardDriver,
  expectedReadback,
  readBoardWorkload,
  type StoredNode,
  type StoredValue,
  type TextTarget,
} from './stub-board.ts';

export type Workload =
  | { kind: 'board'; claim: BoardWorkload; fixture: BoardFixture }
  | {
      kind: 'flat';
      blocks: number;
      textPath: number[];
      value: { children: Array<Record<string, unknown>> };
    };

export const nodeAt = (stored: StoredValue, target: TextTarget) => {
  let node: StoredNode | undefined = {
    children: target.root ? stored.roots?.[target.root] : stored.children,
  };

  for (const index of target.path.slice(0, -1)) node = node?.children?.[index];

  return node;
};

export const textAt = (stored: StoredValue, target: TextTarget) =>
  (nodeAt(stored, target)?.children ?? [])
    .map((leaf) => leaf.text ?? '')
    .join('');

export const workloadOf = (
  name: string,
  config: Pick<ModelLaneConfig, 'arm' | 'fault' | 'line' | 'onBase'>
): { keysBefore: number; workload: Workload } => {
  const { arm, fault, line, onBase } = config;
  const claimed = claimOf(name, fault);
  const claim = claimed.workload;
  const boardFault = fault === 'H' || fault === 'K' ? undefined : fault;
  const board = (workload: BoardWorkload): Workload => ({
    claim: workload,
    fixture: buildBoardFixture(workload, boardFault),
    kind: 'board',
  });

  if (line === 'm0' && onBase) {
    const blocks = readBoardWorkload(
      buildBoardFixture(COHORTS.N50.workload).value,
      '',
      [],
      { x: 0, y: 0, zoom: 1 },
      false
    ).blockCount;

    return {
      keysBefore: 0,
      workload: { blocks, kind: 'flat', ...buildFlatFixture(blocks) },
    };
  }
  if (line === 'k1') {
    return {
      keysBefore: onBase ? 1000 : (claimed.keysBefore ?? 0),
      workload: board(claim),
    };
  }
  if (line === 'h1') {
    return {
      keysBefore: 0,
      workload: board(onBase ? { ...claim, shapes: 50 } : claim),
    };
  }

  return {
    keysBefore: 0,
    workload: board(onBase ? controlOf(claim, arm) : claim),
  };
};

export const plantTarget = (
  name: string,
  config: Pick<ModelLaneConfig, 'arm' | 'layer'>
) => {
  if (config.arm !== 'plant-string' && config.arm !== 'plant-freeze') {
    return undefined;
  }

  const built = buildBoardFixture(COHORTS[name].workload);
  const children = createBoardDriver(config.layer, built.value).rootChildren(
    built.typed.root
  );

  return { children, type: 'board' } as ElementNode;
};

export const checkReadback = ({
  cohort,
  driver,
  entry,
  fail,
  workload,
  writeLog,
}: Readonly<{
  cohort: string;
  driver: BoardDriver;
  entry: Record<string, unknown>;
  fail: (message: string) => never;
  workload: Workload;
  writeLog: () => void;
}>) => {
  const stored = driver.stored();

  if (workload.kind === 'flat') {
    const blocks = stored.children.length;
    const roots = Object.keys(stored.roots ?? {}).length;
    entry.readback = { blocks, collaboration: false, roots };
    writeLog();

    if (blocks !== workload.blocks || roots > 0) {
      fail(
        `cohort ${cohort}: read back ${blocks} flat blocks and ${roots} roots, but the flat control claims ${workload.blocks} and none`
      );
    }

    return;
  }

  const readback = readBoardWorkload(
    stored,
    workload.fixture.typed.shapeId,
    driver.pendingShapes(),
    workload.fixture.camera,
    false
  );
  const expected = expectedReadback(workload.claim);
  entry.readback = readback;
  writeLog();

  for (const [field, want] of Object.entries(expected)) {
    const got = readback[field as keyof typeof expected];

    if (JSON.stringify(got) !== JSON.stringify(want)) {
      fail(
        `cohort ${cohort}: read back ${field} ${JSON.stringify(got)}, but its name claims ${JSON.stringify(want)}`
      );
    }
  }
};
