import { existsSync, promises as fs } from 'node:fs';
import path from 'node:path';

import { getAppPreviewMetadata } from './manifest';

function resolveWwwSrcRoot() {
  const direct = path.join(
    /* turbopackIgnore: true */
    process.cwd(),
    'src'
  );
  const directPreviews = path.join(
    /* turbopackIgnore: true */
    direct,
    'previews'
  );
  if (
    existsSync(
      /* turbopackIgnore: true */
      directPreviews
    )
  ) {
    return direct;
  }
  return path.join(
    /* turbopackIgnore: true */
    process.cwd(),
    'apps/www/src'
  );
}

export async function readAppPreviewFiles(name: string) {
  const preview = getAppPreviewMetadata(name);
  if (!preview) return null;

  const srcRoot = resolveWwwSrcRoot();
  const files = await Promise.all(
    preview.files.map(async (relPath) => {
      const targetPath = path.join(
        /* turbopackIgnore: true */
        srcRoot,
        relPath
      );
      const content = await fs.readFile(
        /* turbopackIgnore: true */
        targetPath,
        'utf-8'
      );
      return {
        content,
        path: relPath,
        target: relPath,
        type: relPath.endsWith('-demo.tsx')
          ? ('registry:example' as const)
          : ('registry:component' as const),
      };
    })
  );

  return files;
}
