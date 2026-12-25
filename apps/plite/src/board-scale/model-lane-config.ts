import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import type { BoardWorkload } from './stub-board.ts';

export const LINES = ['m0', 'm1', 'm2', 'j1', 'h1', 'k1'] as const;
export const ARMS = [
  'base',
  'candidate',
  'copy',
  'control-unframed',
  'plant-string',
  'plant-freeze',
  'plant-slow',
  'plant-bimodal',
  'plant-tail',
  'plant-pastcap',
] as const;
export const FAULTS = [
  'N',
  'A',
  'S',
  'F',
  'B',
  'position',
  'placement',
  'intent',
  'H',
  'K',
] as const;
export const LAYERS = ['plite', 'plate', 'composed'] as const;
export const MODES = ['production', 'unset'] as const;

export type ModelLaneLine = (typeof LINES)[number];
export type ModelLaneArm = (typeof ARMS)[number];
export type ModelLaneFault = (typeof FAULTS)[number];
export type ModelLaneLayer = (typeof LAYERS)[number];
export type ModelLaneMode = (typeof MODES)[number];

export type Hear =
  | 'none'
  | 'elsewhere'
  | 'three'
  | 'drop'
  | 'add-remove'
  | 'other-line'
  | 'same-line'
  | 'touch'
  | 'rounds-one'
  | 'rounds-five';

export type Cohort = Readonly<{
  workload: BoardWorkload;
  hear?: Hear;
  keysBefore?: number;
}>;

export type LaneResult = Readonly<{
  label: string;
  loaded: string[];
  log: string;
  results: Array<Record<string, unknown>>;
}>;

export type BimodalState = Readonly<{
  packet: number;
  slow: boolean;
}>;

export type ModelLaneConfig = Readonly<{
  args: Map<string, string>;
  arm: ModelLaneArm;
  bimodal?: BimodalState;
  capMs: number;
  child: boolean;
  cohorts: string[];
  deadlineMs: number;
  factor: number;
  fault?: ModelLaneFault;
  keys: number;
  label: string;
  layer: ModelLaneLayer;
  line: ModelLaneLine;
  logDir: string;
  mode: ModelLaneMode;
  onBase: boolean;
  runStem: string;
  runtime: string;
  stateFile?: string;
  tailRatio: number;
  warmup: number;
}>;

const plain: BoardWorkload = {
  arrowsToTyped: 0,
  boards: 1,
  dense: false,
  frameMembers: 0,
  intent: 'plain',
  pending: 0,
  placement: 'spread',
  position: 'middle',
  shapes: 4000,
};
const suggesting: BoardWorkload = { ...plain, intent: 'suggesting' };

export const COHORTS: Record<string, Cohort> = {
  A64: { workload: { ...plain, arrowsToTyped: 64 } },
  B10: { workload: { ...plain, boards: 10, shapes: 400 } },
  F1000: { workload: { ...plain, frameMembers: 1000 } },
  J4000: {
    workload: {
      ...plain,
      arrowsToTyped: 64,
      frameMembers: 1000,
      pending: 1000,
    },
  },
  N1000: { workload: { ...plain, shapes: 1000 } },
  N4000: { workload: plain },
  N50: { workload: { ...plain, shapes: 50 } },
  N8000: { workload: { ...plain, shapes: 8000 } },
  S1000: { workload: { ...plain, pending: 1000 } },
  'S1000-head': {
    workload: { ...plain, pending: 1000, placement: 'head' },
  },
  'S1000-head-suggest': {
    workload: { ...suggesting, pending: 1000, placement: 'head' },
  },
  'S1000-suggest': { workload: { ...suggesting, pending: 1000 } },
  first: { workload: { ...plain, position: 'first' } },
  last: { workload: { ...plain, position: 'last' } },
  'H-none': { hear: 'none', workload: plain },
  'H-elsewhere': { hear: 'elsewhere', workload: plain },
  'H-three': { hear: 'three', workload: plain },
  'H-drop': { hear: 'drop', workload: plain },
  'H-add-remove': { hear: 'add-remove', workload: plain },
  'H-other-line': { hear: 'other-line', workload: plain },
  'H-same-line': { hear: 'same-line', workload: plain },
  'H-touch': { hear: 'touch', workload: plain },
  'H-elsewhere-suggest': { hear: 'elsewhere', workload: suggesting },
  'H-touch-suggest': { hear: 'touch', workload: suggesting },
  'H-drop-suggest': { hear: 'drop', workload: suggesting },
  'H-rounds-one': { hear: 'rounds-one', workload: suggesting },
  'H-rounds-five': { hear: 'rounds-five', workload: suggesting },
  K6000: { keysBefore: 6000, workload: plain },
  'K6000-B10': {
    keysBefore: 6000,
    workload: { ...plain, boards: 10, shapes: 400 },
  },
};

export const attemptPath = (logDir: string, stem: string) => {
  for (let attempt = 1; ; attempt++) {
    const candidate = path.join(logDir, `${stem}-a${attempt}.json`);

    if (!existsSync(candidate)) return candidate;
  }
};

export const bimodalSlow = (stateFile: string): BimodalState => {
  const state = path.resolve(stateFile);
  const count = existsSync(state) ? Number(readFileSync(state, 'utf-8')) : 0;
  writeFileSync(state, String((count + 1) % 6));

  return { packet: count, slow: count < 3 };
};

export const controlOf = (
  claim: BoardWorkload,
  arm: ModelLaneArm
): BoardWorkload => ({
  ...COHORTS.N50.workload,
  intent: claim.intent,
  ...(claim.pending > 0 && arm !== 'control-unframed'
    ? { pending: 12, placement: claim.placement }
    : {}),
});

export const claimOf = (name: string, fault?: ModelLaneFault): Cohort => {
  const claimed = COHORTS[name];

  if (fault === 'H') return { ...claimed, hear: 'none' };
  if (fault === 'K') return { ...claimed, keysBefore: 1000 };

  return claimed;
};

export const parseModelLaneConfig = (
  argv: readonly string[]
): ModelLaneConfig => {
  const args = new Map<string, string>();

  for (let index = 2; index < argv.length; index += 2) {
    const flag = argv[index];
    const value = argv[index + 1];

    if (!flag?.startsWith('--') || value === undefined) {
      throw new Error(`model lane: expected --flag value pairs, got ${flag}`);
    }
    args.set(flag.slice(2), value);
  }

  const required = (name: string) => {
    const value = args.get(name);

    if (value === undefined) {
      throw new Error(`model lane: --${name} is required`);
    }

    return value;
  };
  const oneOf = <T extends string>(name: string, allowed: readonly T[]) => {
    const value =
      args.get(name) ?? (name === 'mode' ? 'production' : undefined);

    if (value === undefined) {
      throw new Error(`model lane: --${name} is required`);
    }
    if (!(allowed as readonly string[]).includes(value)) {
      throw new Error(
        `model lane: --${name} ${value} is not one of ${allowed.join(', ')}`
      );
    }

    return value as T;
  };

  const line = oneOf('line', LINES);
  const arm = oneOf('arm', ARMS);
  const layer = oneOf('layer', LAYERS);
  const mode = oneOf('mode', MODES);
  const fault = args.has('known-bad') ? oneOf('known-bad', FAULTS) : undefined;
  const keys = Number(args.get('keys') ?? 120);
  const warmup = Number(args.get('warmup') ?? 20);
  const factor = Number(
    args.get('factor') ?? (arm === 'plant-bimodal' ? 2 : 1.3)
  );
  const capMs = Number(args.get('cap-ms') ?? 2.5);
  const tailRatio = Number(args.get('tail-ratio') ?? 1.5);
  const deadlineMs = Number(args.get('deadline-s') ?? 500) * 1000;
  const onBase =
    arm === 'base' || arm === 'control-unframed' || arm.startsWith('plant-');
  const logDir = path.resolve(required('log-dir'));
  const child = args.get('child') === '1';
  const runtime = process.versions.bun
    ? `bun ${process.versions.bun}`
    : `node ${process.versions.node}`;

  if (
    !(
      Number.isInteger(keys) &&
      keys >= 10 &&
      Number.isInteger(warmup) &&
      warmup >= 0
    )
  ) {
    throw new Error(
      'model lane: --keys must be an integer of at least 10 and --warmup a whole number'
    );
  }
  if (arm === 'plant-bimodal' && !child && !args.has('state')) {
    throw new Error(
      'model lane: plant-bimodal needs --state, the file that counts its packets'
    );
  }
  if (fault && onBase) {
    throw new Error(
      'model lane: a known-bad cohort breaks the measured arm, never base or a plant'
    );
  }

  const cohorts = required('cohorts').split(',');

  for (const cohort of cohorts) {
    if (!COHORTS[cohort]) {
      throw new Error(
        `model lane: cohort ${cohort} is not one of ${Object.keys(COHORTS).join(', ')}`
      );
    }
    if ((line === 'h1') !== Boolean(COHORTS[cohort].hear)) {
      throw new Error(`model lane: cohort ${cohort} is not a ${line} cohort`);
    }
    if ((line === 'k1') !== Boolean(COHORTS[cohort].keysBefore)) {
      throw new Error(`model lane: cohort ${cohort} is not a ${line} cohort`);
    }
  }

  const runStem = `${line}-${arm}-${layer}-${process.versions.bun ? 'bun' : 'node'}${mode === 'unset' ? '-unset' : ''}${fault ? `-bad-${fault}` : ''}`;
  const label = `${line} ${arm} ${layer} ${runtime}${mode === 'unset' ? ' NODE_ENV unset' : ''}${fault ? ` known-bad ${fault}` : ''}`;
  const bimodal = args.has('bimodal-packet')
    ? {
        packet: Number(args.get('bimodal-packet')),
        slow: args.get('bimodal-slow') === '1',
      }
    : undefined;

  return {
    args,
    arm,
    bimodal,
    capMs,
    child,
    cohorts,
    deadlineMs,
    factor,
    fault,
    keys,
    label,
    layer,
    line,
    logDir,
    mode,
    onBase,
    runStem,
    runtime,
    stateFile: args.get('state'),
    tailRatio,
    warmup,
  };
};
