import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { listDocPages } from '../../../../tooling/scripts/docs-sources.mjs';
import { PLATE_REGISTRY_BASES } from '../../src/lib/plate-registry-styles';
import {
  assertSourceColorReads,
  assertThemeEntries,
  REGISTRY_COLOR_ITEMS,
} from '../css-reads.mts';
import {
  type BuyerCompatViolations,
  checkTypeScriptBuyerCompatFile,
} from './check-buyer-compat.mts';
import { assert, type RegistrySourceContext } from './context.mts';

const PLATE_UI_COLOR_CONTROLS = new Set([
  'align',
  'line-height',
  'upload',
  'upload-browser',
]);

export async function checkRegistryColorsAndDocs(
  ctx: RegistrySourceContext,
  violations: BuyerCompatViolations,
  { skipDocs }: { skipDocs: boolean }
) {
  const { checkedBuyerCompatFiles, getSourceRegistry, readRegistrySource } =
    ctx;

  const globalsCss = readFileSync(
    new URL('../../src/app/globals.css', import.meta.url),
    'utf-8'
  );

  await assertSourceColorReads('www globals.css', globalsCss);
  await assertSourceColorReads(
    'the Plite example stylesheet plite-example-styles.css',
    readFileSync(
      new URL(
        '../../../plite/src/app/examples/plite/plite-example-styles.css',
        import.meta.url
      ),
      'utf-8'
    )
  );

  const checkedSources = new Map<
    string,
    ReturnType<typeof assertSourceColorReads>
  >();
  const usedThemeTokens = new Set<string>();
  const missingPlateUiEdges: string[] = [];

  for (const base of PLATE_REGISTRY_BASES) {
    const servedItems = new Map(
      getSourceRegistry(base).items.map((item) => [item.name, item])
    );

    for (const colorItem of REGISTRY_COLOR_ITEMS) {
      const served = servedItems.get(colorItem.name);
      assert(
        served?.type === 'registry:lib' &&
          JSON.stringify(served.cssVars) === JSON.stringify(colorItem.cssVars),
        `Expected ${base} ${colorItem.name} to be a registry:lib item shipping ${JSON.stringify(colorItem.cssVars)}`
      );
    }

    for (const item of servedItems.values()) {
      const usedItems = new Map<string, string>();
      for (const file of item.files ?? []) {
        const source = readRegistrySource(file.path);
        if (
          item.meta?.registry !== false &&
          !checkedBuyerCompatFiles.has(file.path)
        ) {
          checkedBuyerCompatFiles.add(file.path);
          checkTypeScriptBuyerCompatFile(
            `${base} ${item.name}`,
            file.path,
            source,
            violations
          );
        }
        const pending =
          checkedSources.get(file.path) ??
          assertSourceColorReads(file.path, source);
        checkedSources.set(file.path, pending);
        const reads = await pending;
        for (const token of reads.themeTokens) usedThemeTokens.add(token);
        for (const name of reads.items) {
          if (!usedItems.has(name)) usedItems.set(name, file.path);
        }
      }
      if (item.meta?.registry === false) continue;
      if (PLATE_UI_COLOR_CONTROLS.has(item.name)) {
        const listed = REGISTRY_COLOR_ITEMS.some((colorItem) =>
          item.registryDependencies?.includes(`@plate/${colorItem.name}`)
        );
        assert(
          usedItems.size === 0 && !listed,
          `Expected ${base} ${item.name} to read no registry color item and install none`
        );
      }
      for (const [name, readerPath] of usedItems) {
        if (
          name !== item.name &&
          !item.registryDependencies?.includes(`@plate/${name}`)
        ) {
          missingPlateUiEdges.push(
            `${base} ${item.name}:${readerPath} -> @plate/${name}`
          );
        }
      }
    }

    for (const control of PLATE_UI_COLOR_CONTROLS) {
      assert(
        servedItems.has(control),
        `Expected ${base} registry item ${control}`
      );
    }
  }

  await assertThemeEntries('www globals.css', globalsCss, usedThemeTokens);

  assert(
    missingPlateUiEdges.length === 0,
    [
      'Expected every item whose copied files read a registry color item to list that @plate/<item> dependency. Run pnpm --filter www build:registry.',
      ...missingPlateUiEdges,
    ].join('\n')
  );

  if (!skipDocs) {
    for (const { file } of listDocPages(
      fileURLToPath(new URL('../../../../', import.meta.url))
    )) {
      await assertSourceColorReads(
        file,
        readFileSync(new URL(`../../../../${file}`, import.meta.url), 'utf-8')
      );
    }
  }
}
