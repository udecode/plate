import {
  compareOpId,
  formatOpId,
  type Frontiers,
  generatePeerIdWire,
  isValidOpId,
  isValidPeerId,
  normalizeFrontiersWire,
  normalizeVersionVector,
  type OpId,
  type OpSpan,
  parseOpId,
  parsePeerId,
  type PeerId,
  type VersionVector,
  versionVectorContains,
  versionVectorDiff,
  versionVectorGet,
  versionVectorMerge,
} from '../wire/coordinates';
import { LocalSyncError } from './errors';

export {
  compareOpId,
  formatOpId,
  type Frontiers,
  isValidOpId,
  isValidPeerId,
  normalizeVersionVector,
  type OpId,
  type OpSpan,
  parseOpId,
  parsePeerId,
  type PeerId,
  type VersionVector,
  versionVectorContains,
  versionVectorDiff,
  versionVectorGet,
  versionVectorMerge,
};

/** Generates a globally unique per-incarnation `PeerId` using 128-bit cryptographic randomness. */
export const generatePeerId = (prefix = 'p'): PeerId => {
  try {
    return generatePeerIdWire(prefix);
  } catch (error) {
    throw new LocalSyncError(
      'invalid-peer-id',
      error instanceof Error ? error.message : 'Invalid PeerId.'
    );
  }
};

/** Deduplicates and canonically sorts a list of `OpId`s into frozen `Frontiers`. */
export const normalizeFrontiers = (frontiers: readonly OpId[]): Frontiers => {
  try {
    return normalizeFrontiersWire(frontiers);
  } catch (error) {
    throw new LocalSyncError(
      'invalid-payload',
      error instanceof Error ? error.message : 'Invalid OpId in frontiers.'
    );
  }
};

/** Exact structural equality over canonical `Frontiers`. */
export const frontiersEqual = (left: Frontiers, right: Frontiers): boolean => {
  const a = normalizeFrontiers(left);
  const b = normalizeFrontiers(right);

  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (compareOpId(a[i], b[i]) !== 0) return false;
  }

  return true;
};
