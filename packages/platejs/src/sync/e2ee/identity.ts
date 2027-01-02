import { generateKeyPairRaw } from './crypto';
import type { DeviceIdentity } from './types';

/** Creates the keys of a device. They cannot leave it, unless they are `extractable`. */
export async function generateDeviceIdentity({
  deviceId = `dev-${crypto.randomUUID()}`,
  extractable = false,
}: Readonly<{
  deviceId?: string;
  extractable?: boolean;
}> = {}): Promise<DeviceIdentity> {
  const [
    [signingKeyPair, signingPublicKey],
    [agreementKeyPair, agreementPublicKey],
  ] = await Promise.all([
    generateKeyPairRaw('Ed25519', extractable),
    generateKeyPairRaw('X25519', extractable),
  ]);
  return {
    agreementKeyPair,
    deviceId,
    publicIdentity: {
      agreementPublicKey,
      algorithm: 'ed25519-x25519',
      deviceId,
      signingPublicKey,
    },
    signingKeyPair,
  };
}
