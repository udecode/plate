// Generates the private templates' git-ignored src/registry copies before
// anything reads them. A public clone has no private-apps/, so nothing runs there.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));

export const ensureTemplateRegistry = async (repoRoot = ROOT) => {
  const script = join(
    repoRoot,
    'private-apps/shared/template-sync/materialize-registry.mjs'
  );
  if (!existsSync(script)) return;
  const { materializeTemplates } = await import(pathToFileURL(script).href);
  materializeTemplates({ repoRoot });
};

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    await ensureTemplateRegistry();
  } catch (error) {
    console.error(`[template-registry] ${error.message}`);
    process.exitCode = 1;
  }
}
