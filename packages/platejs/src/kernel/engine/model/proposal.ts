import type { Core } from './core';
import { type Proposal, isOn } from './dependencies';
import type { Op } from './op';

export const isWithdrawn = (
  ledger: Pick<Core, 'ops'>,
  { parts }: Proposal
): boolean => ![...parts].some((part) => isOn(ledger, part));
export const opsOf = (
  ledger: Pick<Core, 'ops'>,
  { parts }: Proposal
): readonly Op[] =>
  [...parts].flatMap((part) => (isOn(ledger, part) ? part.ops : []));
