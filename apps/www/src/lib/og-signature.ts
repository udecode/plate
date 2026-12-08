import { createHmac, timingSafeEqual } from 'node:crypto';

const DEFAULT_OG_SIGNING_SECRET = 'plate-og-default-v1';

function isProductionEnv() {
  return (
    process.env.VERCEL_ENV === 'production' ||
    process.env.NODE_ENV === 'production'
  );
}

function getOgSigningSecret(): string | null {
  const configured = process.env.OG_SIGNING_SECRET?.trim();

  if (configured) return configured;
  if (isProductionEnv()) return null;

  return DEFAULT_OG_SIGNING_SECRET;
}

export function signOgParams(title: string, description: string) {
  const secret = getOgSigningSecret();

  if (!secret) return '';

  return createHmac('sha256', secret)
    .update(`${title}\0${description}`)
    .digest('hex')
    .slice(0, 32);
}

const OG_SIGNATURE_HEX_REGEX = /^[0-9a-f]{32}$/;

export function verifyOgSignature(
  title: string,
  description: string,
  signature: string | null
) {
  if (!signature || !OG_SIGNATURE_HEX_REGEX.test(signature)) return false;

  const expected = signOgParams(title, description);

  if (!expected) return false;

  const sigBuf = Buffer.from(signature, 'utf-8');
  const expectedBuf = Buffer.from(expected, 'utf-8');

  if (sigBuf.length !== expectedBuf.length) return false;

  return timingSafeEqual(sigBuf, expectedBuf);
}

export function createOgImageUrl(title: string, description = '') {
  const sig = signOgParams(title, description);

  if (!sig) return '/og';

  const params = new URLSearchParams({ description, title });
  params.set('sig', sig);

  return `/og?${params.toString()}`;
}
