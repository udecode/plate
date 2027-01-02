import {
  docsIndexHeading,
  PLATE_SKILL_DIR,
  PLATE_SKILL_PATH,
} from '../build-package-docs.mjs';
import { auditArchGuidancePacked } from '../doc-contracts/arch-guidance-coverage.mjs';
import { auditPackedReadme, MIN_PACKED_README_BYTES } from './readme-audit.mjs';
import { normalizePackedPath } from './release-utils.mjs';

const { findRawJsxTags } =
  await import('../../../apps/www/src/lib/docs-markdown.ts');

export { auditPackedReadme, MIN_PACKED_README_BYTES };
export const MAX_PACKED_LLMS_TXT_BYTES = 18 * 1024;
export const MAX_SKILL_ENTRY_BYTES = 5 * 1024;
export const MAX_SKILL_REFERENCE_BYTES = Math.round(4.5 * 1024);
export const MAX_SKILL_TOTAL_BYTES = 24 * 1024;

export function auditPackedSkillBudgets(files) {
  const errors = [];
  const referencesPrefix = `${PLATE_SKILL_DIR}/references/`;
  let totalBytes = 0;

  for (const file of files) {
    const packedPath = normalizePackedPath(file);
    const isEntry = packedPath === PLATE_SKILL_PATH;
    const isReference =
      packedPath.startsWith(referencesPrefix) && packedPath.endsWith('.md');

    if (!isEntry && !isReference) continue;

    const bytes = Buffer.byteLength(file.source ?? '', 'utf-8');
    totalBytes += bytes;

    if (isEntry && bytes > MAX_SKILL_ENTRY_BYTES) {
      errors.push(
        `${packedPath} is ${bytes} bytes (max ${MAX_SKILL_ENTRY_BYTES} bytes)`
      );
    }

    if (isReference && bytes > MAX_SKILL_REFERENCE_BYTES) {
      errors.push(
        `${packedPath} is ${bytes} bytes (max ${MAX_SKILL_REFERENCE_BYTES} bytes)`
      );
    }
  }

  if (totalBytes > MAX_SKILL_TOTAL_BYTES) {
    errors.push(
      `${PLATE_SKILL_DIR}/ total is ${totalBytes} bytes (max ${MAX_SKILL_TOTAL_BYTES} bytes)`
    );
  }

  return errors;
}

export function auditPackedDocs({ docs, files, packageJson }) {
  const indexPath = `${docs}/llms.txt`;
  const index = files.find((file) => normalizePackedPath(file) === indexPath);

  if (!index) {
    return [
      `${indexPath} is missing, so the release would ship without its docs`,
    ];
  }

  const errors = [];
  const indexBytes = Buffer.byteLength(index.source ?? '', 'utf-8');
  if (indexBytes > MAX_PACKED_LLMS_TXT_BYTES) {
    errors.push(
      `${indexPath} is ${indexBytes} bytes (max ${MAX_PACKED_LLMS_TXT_BYTES} bytes)`
    );
  }
  const heading = docsIndexHeading(packageJson);
  const packedFiles = new Set(files.map(normalizePackedPath));
  const pages = [...index.source.matchAll(/\]\(([^)]+\.md)\)/g)].map(
    ([, page]) => page
  );

  if (index.source.split('\n', 1)[0] !== heading) {
    errors.push(`${indexPath} must open with "${heading}"`);
  }
  if (pages.length === 0) errors.push(`${indexPath} lists no pages`);
  for (const page of pages) {
    if (!packedFiles.has(`${docs}/${page}`)) {
      errors.push(`${indexPath} lists ${page}, which the package lacks`);
    }
    if (
      packageJson.name === 'platejs' &&
      (page === 'plite.md' || page.startsWith('plite/'))
    ) {
      errors.push(
        `${indexPath} lists Plite page ${page}, violating the Plate/Plite boundary`
      );
    }
  }

  for (const file of files) {
    const packedPath = normalizePackedPath(file);
    if (!packedPath.startsWith(`${docs}/`) || !packedPath.endsWith('.md')) {
      continue;
    }

    if (
      packageJson.name === 'platejs' &&
      (packedPath === `${docs}/plite.md` ||
        packedPath.startsWith(`${docs}/plite/`))
    ) {
      errors.push(
        `${packedPath} must not be packed in platejs (Plite belongs in plitejs)`
      );
    }

    const leakedTags = findRawJsxTags(file.source ?? '');
    if (leakedTags.length > 0) {
      errors.push(
        `${packedPath} leaks raw JSX tag(s) in packed Markdown: ${leakedTags.map((tag) => `<${tag}>`).join(', ')}`
      );
    }
  }

  errors.push(...auditPackedSkillBudgets(files));

  const filesByPath = new Map(
    files.map((file) => [normalizePackedPath(file), file.source ?? ''])
  );
  errors.push(
    ...auditArchGuidancePacked({
      docs,
      filesByPath,
      packageJson,
      skillDir: PLATE_SKILL_DIR,
    })
  );

  return errors;
}
