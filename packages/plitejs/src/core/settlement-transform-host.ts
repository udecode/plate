import type { transformInternalDocumentChange } from './change/document-change';

export type SettlementTransformHost = typeof transformInternalDocumentChange;

let registeredSettlementTransformHost: SettlementTransformHost | null = null;

/** Register the internal change-transform host lazily from authored settlement paths. */
export const registerSettlementTransformHost = (
  host: SettlementTransformHost
): void => {
  registeredSettlementTransformHost = host;
};

export const transformRegisteredSettlementChange: SettlementTransformHost = (
  a,
  b,
  value,
  options
) => {
  if (!registeredSettlementTransformHost) {
    throw new Error(
      'Settlement transform host is not registered before advancing a settlement split.'
    );
  }

  return registeredSettlementTransformHost(a, b, value, options);
};
