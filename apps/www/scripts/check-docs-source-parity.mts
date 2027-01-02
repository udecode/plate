import { realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { checkDocsColorReads } from './check-docs-color-reads.mts';
import {
  checkDocsAnchors,
  extractHeadingAnchorsFast,
} from './docs-source-parity/anchors.mts';
import {
  checkPlateDocCodeImports,
  checkPlateRegistryRefs,
  checkSkillByteBudgets,
  extractFenceImportsFast,
  type FenceImportSpec,
} from './docs-source-parity/code-imports.mts';
import { checkPlateDocsHouseStyle } from './docs-source-parity/house-style.mts';
import {
  checkChineseFallbackDocRoutes,
  checkChinesePagerHrefLookup,
  checkChineseRoutes,
  checkCnAppOnlyDocsRoutes,
  checkDocsMetaOverlay,
  checkNavRoutes,
  checkPackageDocs,
  checkWorkflowDocsProbes,
  getGeneratedSourcePaths,
  getSourceRoutes,
  readDocsMeta,
} from './docs-source-parity/routes-and-meta.mts';
import {
  ensureDocsSource,
  fileSourceCache,
  REPO_ROOT,
} from './docs-source-parity/shared.mts';

export {
  extractFenceImportsFast,
  extractHeadingAnchorsFast,
  type FenceImportSpec,
};

const SCRIPT_PATH = fileURLToPath(import.meta.url);

const isMain = () => {
  if (!process.argv[1]) return false;
  try {
    return (
      realpathSync(path.resolve(process.argv[1])) === realpathSync(SCRIPT_PATH)
    );
  } catch {
    return path.resolve(process.argv[1]) === SCRIPT_PATH;
  }
};

if (isMain()) {
  try {
    if (process.argv.includes('--ensure-source')) {
      ensureDocsSource();
    }

    const sourcePaths = [...new Set(await getGeneratedSourcePaths())];
    const sourceRoutes = getSourceRoutes(sourcePaths);
    const docsMeta = await readDocsMeta();

    checkDocsMetaOverlay(docsMeta);
    checkNavRoutes(docsMeta, sourceRoutes.en);
    await checkWorkflowDocsProbes(sourceRoutes.en);
    await checkCnAppOnlyDocsRoutes();
    await checkChineseRoutes(sourceRoutes);
    checkChineseFallbackDocRoutes(sourceRoutes);
    checkChinesePagerHrefLookup();
    await checkPackageDocs();
    await checkDocsAnchors(sourcePaths);
    await checkPlateDocsHouseStyle(docsMeta, sourceRoutes.en);
    await checkPlateDocCodeImports();
    await checkPlateRegistryRefs();
    await checkSkillByteBudgets();

    if (process.argv.includes('--with-color-reads')) {
      const docsByRelPath = new Map<string, string>();
      for (const [absPath, content] of fileSourceCache) {
        const rel = path.relative(REPO_ROOT, absPath).replaceAll('\\', '/');
        docsByRelPath.set(rel, content);
      }
      await checkDocsColorReads({ docsByRelPath, repoRoot: REPO_ROOT });
    }

    console.info('Docs source parity check passed.');
  } catch (error) {
    console.error(
      `Docs source parity check failed: ${error instanceof Error ? error.message : String(error)}`
    );
    console.error(
      'Invariant: EN/CN docs routes, navigation meta, anchors, house style, and platejs/* code-fence imports must match live workspace source.'
    );
    console.error(
      'Fix: repair the flagged docs file or manifest (run `pnpm --filter www api-reference` if exports changed) and rerun `pnpm --filter www typecheck`.'
    );
    process.exit(1);
  }
}
