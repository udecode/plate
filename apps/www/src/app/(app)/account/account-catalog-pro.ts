import { PRO_SLICES_CORE } from './account-catalog-pro-core.ts';
import { PRO_SLICES_PLATFORM } from './account-catalog-pro-platform.ts';

export type {
  ProSliceCategory,
  ProSliceItem,
  ProSliceOutcome,
} from './account-catalog-pro-types.ts';

export const PRO_SLICES = [...PRO_SLICES_CORE, ...PRO_SLICES_PLATFORM] as const;

export type ProSliceName = (typeof PRO_SLICES)[number]['name'];

export const PRO_SLICE_COUNT = PRO_SLICES.length;
