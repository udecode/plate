import { createHmac, timingSafeEqual } from 'node:crypto';

const DEFAULT_OG_SIGNING_SECRET = 'plate-og-default-v1';

function getOgSigningSecret() {
  return process.env.OG_SIGNING_SECRET?.trim() || DEFAULT_OG_SIGNING_SECRET;
}

export function signOgParams(title: string, description: string) {
  return createHmac('sha256', getOgSigningSecret())
    .update(`${title}\0${description}`)
    .digest('hex')
    .slice(0, 32);
}

export function verifyOgSignature(
  title: string,
  description: string,
  signature: string | null
) {
  if (!signature) return false;

  const expected = signOgParams(title, description);

  if (signature.length !== expected.length) return false;

  return timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
}

export function createOgImageUrl(title: string, description = '') {
  const params = new URLSearchParams({ description, title });
  params.set('sig', signOgParams(title, description));

  return `/og?${params.toString()}`;
}
