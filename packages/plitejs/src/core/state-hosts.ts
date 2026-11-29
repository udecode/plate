import type { DocumentRevisionsHost } from './document-revisions';
import type { SliceFitHost } from './slice-fit';
import type { StateFieldRuntimeHost } from './state-field-runtime';
import type { TransactionSpecHost } from './transaction-spec';
import type { UniqueDirectoryHost } from './unique-directory';
import type { ViewStateHost } from './view-state';

const createHostSlot = <T>(name: string) => {
  let host: T | undefined;

  return {
    get: (): T => {
      if (!host) {
        throw new Error(`${name} host has not been registered.`);
      }

      return host;
    },
    register: (next: T) => {
      host = next;
    },
  };
};

// Keep host slots in a type-only leaf module so public-state can register
// every host during circular module evaluation without hitting TDZ in any
// Layer 1/2 module.
export const { get: getViewStateHost, register: registerViewStateHost } =
  createHostSlot<ViewStateHost>('view-state');
export const {
  get: getStateFieldRuntimeHost,
  register: registerStateFieldRuntimeHost,
} = createHostSlot<StateFieldRuntimeHost>('state-field-runtime');
export const {
  get: getUniqueDirectoryHost,
  register: registerUniqueDirectoryHost,
} = createHostSlot<UniqueDirectoryHost>('unique-directory');
export const {
  get: getDocumentRevisionsHost,
  register: registerDocumentRevisionsHost,
} = createHostSlot<DocumentRevisionsHost>('document-revisions');
export const {
  get: getTransactionSpecHost,
  register: registerTransactionSpecHost,
} = createHostSlot<TransactionSpecHost>('transaction-spec');
export const { get: getSliceFitHost, register: registerSliceFitHost } =
  createHostSlot<SliceFitHost>('slice-fit');
