import { MATERIALIZED_PRIVATE_APP_RE } from '../private-files.mjs';

export const PROOF_SCAN_ROOTS = [
  'packages/platejs/src',
  'packages/platejs/test',
  'apps/www/tests',
  'apps/www/src/registry',
  'apps/www/src/__tests__',
  'apps/www/scripts',
  'apps/plite/tests',
  'private-apps/space/apps/web/tests',
  'private-apps/space/apps/web/src',
  'private-apps/paper/tests',
  'private-apps/paper/src',
  'private-apps/agent/tests',
  'private-apps/agent/src',
];

export const PROOF_FILE_RE =
  /\.(?:spec|test|device|native)\.(?:ts|tsx|mts|js|mjs)$/u;

export function isProofScanFile(absFile, relFile) {
  if (PROOF_FILE_RE.test(absFile)) return true;
  return (
    relFile.startsWith('apps/www/tests/browser/suites/') &&
    (relFile.endsWith('.ts') || relFile.endsWith('.tsx'))
  );
}

const PROOF_SCAN_ROOT_PREFIXES = PROOF_SCAN_ROOTS.map((dir) => `${dir}/`);

export function isContractProofScanFile(file) {
  return (
    PROOF_SCAN_ROOT_PREFIXES.some((prefix) => file.startsWith(prefix)) &&
    !MATERIALIZED_PRIVATE_APP_RE.test(file) &&
    isProofScanFile(file, file)
  );
}
