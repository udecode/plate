import { type Batch, type Transaction, batches } from './types';

export type { Builder } from '../engine/model/session';
export type { StillStep } from './types';

/** What can edit many places in one pass. A transaction that wraps the one of an update, to see each step, has none. */
export const batchOf = (tx: Transaction): Batch | undefined => batches.get(tx);
