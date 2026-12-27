import { auditReadmePackageReferences } from './readme-docs-audit-references.mjs';
import { normalizePackedPath } from './release-utils.mjs';

export const MIN_PACKED_README_BYTES = 500;
const readmeHeadingPattern = /^#\s+\S/m;
const readmeUsageSectionPattern = /^##\s+(?!license\b)\S/im;
const readmeCodeFencePattern = /```[\w-]*\r?\n[\s\S]*?\S[\s\S]*?\r?\n```/;
const readmeInstallCommandPattern =
  /\b(?:npm\s+i(?:nstall)?|pnpm\s+(?:add|dlx)|npx|bun(?:x|\s+add)|yarn\s+(?:add|dlx))\b/i;

export function auditPackedReadme({
  files,
  minBytes = MIN_PACKED_README_BYTES,
  packageJson,
  requireInstall = false,
  verifyExports = false,
}) {
  const readme = files.find(
    (file) => normalizePackedPath(file).toLowerCase() === 'readme.md'
  );

  if (!readme) {
    return ['README.md is missing from the packed release'];
  }

  const source = readme.source ?? '';
  const bytes = Buffer.byteLength(source.trim(), 'utf-8');
  const errors = [];

  if (bytes < minBytes) {
    errors.push(
      `README.md is ${bytes} bytes (minimum ${minBytes} bytes); replace the stub with real package documentation`
    );
  }

  if (!readmeHeadingPattern.test(source)) {
    errors.push('README.md must include a top-level "# <Title>" heading');
  }

  if (!readmeCodeFencePattern.test(source)) {
    errors.push(
      'README.md must include at least one fenced code block with usage or install commands'
    );
  }

  if (requireInstall) {
    if (!readmeUsageSectionPattern.test(source)) {
      errors.push(
        'README.md must include at least one non-License "## <Section>" heading for install or usage'
      );
    }

    if (!readmeInstallCommandPattern.test(source)) {
      errors.push(
        'README.md must include an install or CLI command snippet (npm, pnpm, npx, bun, or yarn)'
      );
    }
  }

  errors.push(
    ...auditReadmePackageReferences({
      files,
      packageJson,
      source,
      verifyExports,
    })
  );

  return errors;
}
