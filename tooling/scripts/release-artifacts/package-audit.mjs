import { PLATE_SKILL_DIR, PLATE_SKILL_PATH } from '../build-package-docs.mjs';
import { auditEdgeSafeExports } from './edge-safe-audit.mjs';
import {
  auditPackedPackageCore,
  readInstalledPackageFiles,
} from './package-audit-core.mjs';
import { auditPackedDocs } from './readme-docs-audit.mjs';
import { normalizePackedPath } from './release-utils.mjs';

export { auditEdgeSafeExports };

export function auditPackedPackage({
  allowedPlateRuntime,
  docs,
  edgeSafeSubpaths,
  files,
  packageJson,
  readme,
  skills = [],
}) {
  const errors = auditPackedPackageCore({
    allowedPlateRuntime,
    edgeSafeSubpaths,
    files,
    packageJson,
    readme,
  });
  const packedFiles = new Set(files.map(normalizePackedPath));

  if (docs) errors.push(...auditPackedDocs({ docs, files, packageJson }));

  for (const skillPath of skills) {
    if (!packedFiles.has(skillPath)) {
      errors.push(
        `${skillPath} is missing, so the release would ship without its bundled skill`
      );
    }
  }

  if (skills.includes(PLATE_SKILL_PATH) && packedFiles.has(PLATE_SKILL_PATH)) {
    const skillEntry = files.find((file) => file.path === PLATE_SKILL_PATH);
    const refMatches = (skillEntry?.source ?? '').matchAll(
      /\]\((references\/[^)#\s]+)\)/g
    );

    for (const match of refMatches) {
      const refPath = `${PLATE_SKILL_DIR}/${match[1]}`;
      if (!packedFiles.has(refPath)) {
        errors.push(
          `${refPath} is linked by ${PLATE_SKILL_PATH} but missing from the packed release`
        );
      }
    }
  }

  return errors;
}

export function auditInstalledPackage({
  files: prewalkedFiles,
  packageContract,
  packageDirectory,
  packageJson,
  specifierCache,
}) {
  const files = readInstalledPackageFiles({
    files: prewalkedFiles,
    packageDirectory,
    specifierCache,
  });

  return auditPackedPackage({
    allowedPlateRuntime: packageContract.allowedPlateRuntime,
    docs: packageContract.docs,
    files,
    packageJson,
    readme: packageContract.readme,
    skills: packageContract.skills,
  });
}
