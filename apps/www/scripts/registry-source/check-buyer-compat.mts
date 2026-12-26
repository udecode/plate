import {
  findExplicitAny,
  findNonComponentRegistryReexports,
  findNumericInputValueProps,
  findUnusedReactImports,
} from '../registry-imports.mts';
import {
  ABSOLUTE_URL_REGEX,
  assert,
  getDependencyPackageName,
  getImportPackageName,
  PLATE_PUBLIC_REGISTRY_BASE_URL,
  type RegistrySourceContext,
} from './context.mts';

const JSX_PRAGMA_RE = /@(?:jsxRuntime|jsx\s+jsx)\b/;
const RADIX_ONLY_OVERLAY_PROP_RE =
  /\b(onCloseAutoFocus|onOpenAutoFocus|collisionPadding)\s*=/g;
const BIGINT_LITERAL_RE =
  /(?<![A-Za-z0-9_$.])(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|\d[\d_]*)n\b/;
const ES2023_ARRAY_METHOD_RE =
  /\.(toSorted|toReversed|toSpliced|findLast|findLastIndex)\s*\(/g;
const BUYER_COMPAT_PREFILTER_RE =
  /onCloseAutoFocus|onOpenAutoFocus|collisionPadding|(?:0[xXbBoO][0-9a-fA-F_]+|\d[\d_]*)n\b|\.(?:toSorted|toReversed|toSpliced|findLast|findLastIndex)\s*\(/;
const COMMENTS_AND_STRINGS_RE =
  /\/\*[\s\S]*?\*\/|\/\/[^\n]*|'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`/g;

const STARTER_NO_EXPLICIT_ANY_ITEMS = [
  'editor-markdown',
  'editor-basic',
  'editor-prompt',
  'editor-comment',
  'editor-paged',
  'editor-ai',
] as const;

export type BuyerCompatViolations = {
  bigintLiteralViolations: string[];
  es2023ArrayMethodViolations: string[];
  explicitAnyViolations: string[];
  nonComponentRegistryReexportViolations: string[];
  numericInputValuePropViolations: string[];
  publicHyperscriptViolations: string[];
  radixOnlyOverlayPropViolations: string[];
  unusedReactImportViolations: string[];
};

export function createBuyerCompatViolations(): BuyerCompatViolations {
  return {
    bigintLiteralViolations: [],
    es2023ArrayMethodViolations: [],
    explicitAnyViolations: [],
    nonComponentRegistryReexportViolations: [],
    numericInputValuePropViolations: [],
    publicHyperscriptViolations: [],
    radixOnlyOverlayPropViolations: [],
    unusedReactImportViolations: [],
  };
}

export function checkTypeScriptBuyerCompatFile(
  labelPrefix: string,
  filePath: string,
  source: string,
  violations: BuyerCompatViolations
) {
  if (!filePath.endsWith('.ts') && !filePath.endsWith('.tsx')) return;

  for (const unused of findUnusedReactImports(source, filePath)) {
    violations.unusedReactImportViolations.push(
      `${labelPrefix}:${filePath}:${unused.line} has unused \`${unused.localName}\` import from 'react' (fails Vite and TanStack Start default "jsx": "react-jsx" + "noUnusedLocals": true)`
    );
  }
  for (const reexport of findNonComponentRegistryReexports(source, filePath)) {
    violations.nonComponentRegistryReexportViolations.push(
      `${labelPrefix}:${filePath}:${reexport.line} re-exports directly from '${reexport.specifier}' (shadcn CLI rewrites export-from declarations to '@/components/...' instead of '@/lib/...' or '@/hooks/...'; import and re-export the local binding instead)`
    );
  }
  for (const prop of findNumericInputValueProps(source, filePath)) {
    violations.numericInputValuePropViolations.push(
      `${labelPrefix}:${filePath}:${prop.line} passes a numeric expression to <Input ${prop.propName}={...} /> (@ui-sdk/react Input requires string | undefined; wrap with String(...))`
    );
  }
}

export function checkNormalizedAndPublicRegistry(
  ctx: RegistrySourceContext,
  violations: BuyerCompatViolations
) {
  const {
    checkedBuyerCompatFiles,
    getRegistryDependencyTarget,
    getRegistryFileImportSources,
    itemsByName,
    normalizedRegistry,
    publicItemsByName,
    publicRegistry,
    readRegistrySource,
    shadcnItemsByName,
  } = ctx;

  const starterNoExplicitAnyFiles = new Set<string>();
  const starterQueue: string[] = [...STARTER_NO_EXPLICIT_ANY_ITEMS];
  const visitedStarters = new Set<string>();
  while (starterQueue.length > 0) {
    const itemName = starterQueue.shift();
    if (!itemName || visitedStarters.has(itemName)) continue;
    visitedStarters.add(itemName);
    const item = itemsByName.get(itemName);
    if (!item) continue;
    for (const file of item.files ?? []) {
      starterNoExplicitAnyFiles.add(file.path);
    }
    for (const dependency of item.registryDependencies ?? []) {
      const target = getRegistryDependencyTarget(dependency);
      if (target?.kind === 'plate') {
        starterQueue.push(target.name);
      }
    }
  }

  for (const item of normalizedRegistry.items) {
    if (item.meta?.registry !== false) {
      for (const dependency of item.dependencies ?? []) {
        if (getDependencyPackageName(dependency) === '@platejs/playwright') {
          violations.publicHyperscriptViolations.push(
            `${item.name} declares dev/test dependency ${dependency}`
          );
        }
      }

      for (const file of item.files ?? []) {
        const imports = getRegistryFileImportSources(file.path);
        if (
          imports.some(
            (specifier) =>
              specifier === 'platejs/test' ||
              getImportPackageName(specifier) === '@platejs/playwright'
          )
        ) {
          violations.publicHyperscriptViolations.push(
            `${item.name}:${file.path} imports test-only helpers`
          );
        }
        const source = readRegistrySource(file.path);
        if (JSX_PRAGMA_RE.test(source)) {
          violations.publicHyperscriptViolations.push(
            `${item.name}:${file.path} uses a JSX pragma (stripped by shadcn add on install)`
          );
        }
        if (!checkedBuyerCompatFiles.has(file.path)) {
          checkedBuyerCompatFiles.add(file.path);
          checkTypeScriptBuyerCompatFile(
            item.name,
            file.path,
            source,
            violations
          );
          if (
            starterNoExplicitAnyFiles.has(file.path) &&
            (file.path.endsWith('.ts') || file.path.endsWith('.tsx'))
          ) {
            for (const occurrence of findExplicitAny(source, file.path)) {
              violations.explicitAnyViolations.push(
                `${item.name}:${file.path}:${occurrence.line} uses explicit \`any\` (fails default create-next-app eslint-config-next \`@typescript-eslint/no-explicit-any\`)`
              );
            }
          }

          if (BUYER_COMPAT_PREFILTER_RE.test(source)) {
            const codeOnly = source.replace(COMMENTS_AND_STRINGS_RE, ' ');
            if (!file.path.startsWith('bases/radix/')) {
              const matchedProps = [
                ...new Set(
                  Array.from(
                    codeOnly.matchAll(RADIX_ONLY_OVERLAY_PROP_RE),
                    (m) => m[1]
                  )
                ),
              ];
              if (matchedProps.length > 0) {
                violations.radixOnlyOverlayPropViolations.push(
                  `${item.name}:${file.path} passes Radix-only overlay prop(s) ${matchedProps.join(', ')}`
                );
              }
            }
            if (
              (file.path.endsWith('.ts') || file.path.endsWith('.tsx')) &&
              BIGINT_LITERAL_RE.test(codeOnly)
            ) {
              violations.bigintLiteralViolations.push(
                `${item.name}:${file.path} uses BigInt literal syntax (fails create-next-app default ES2017 target; use BigInt(...) instead)`
              );
            }
            if (file.path.endsWith('.ts') || file.path.endsWith('.tsx')) {
              const es2023Methods = [
                ...new Set(
                  Array.from(
                    codeOnly.matchAll(ES2023_ARRAY_METHOD_RE),
                    (m) => m[1]
                  )
                ),
              ];
              if (es2023Methods.length > 0) {
                violations.es2023ArrayMethodViolations.push(
                  `${item.name}:${file.path} uses ES2023+ Array method(s) ${es2023Methods.join(', ')} (fails create-vite default ES2022 lib; use ES2022-compatible equivalents instead)`
                );
              }
            }
          }
        }
      }
    }

    for (const dependency of item.registryDependencies ?? []) {
      assert(
        !dependency.startsWith('@shadcn/'),
        `Expected ${item.name} to use bare shadcn dependency ${dependency.slice(
          '@shadcn/'.length
        )} instead of ${dependency}`
      );

      const target = getRegistryDependencyTarget(dependency);
      if (target?.kind === 'plate') {
        assert(
          itemsByName.has(target.name),
          `Expected ${item.name} Plate dependency ${dependency} to reference a registry item`
        );
        continue;
      }
      if (target?.kind === 'shadcn') continue;

      if (
        dependency.startsWith('@') ||
        dependency.startsWith('/') ||
        dependency.startsWith('./') ||
        dependency.startsWith('../') ||
        ABSOLUTE_URL_REGEX.test(dependency)
      ) {
        continue;
      }

      assert(
        shadcnItemsByName.has(dependency),
        `Expected bare dependency ${dependency} in ${item.name} to be a shadcn registry item`
      );
    }
  }

  for (const item of publicRegistry.items) {
    for (const dependency of item.registryDependencies ?? []) {
      assert(
        !dependency.startsWith('@shadcn/'),
        `Expected public ${
          item.name
        } to use bare shadcn dependency ${dependency.slice(
          '@shadcn/'.length
        )} instead of ${dependency}`
      );
      assert(
        !dependency.startsWith('@plate/'),
        `Expected public ${item.name} to use same-base URL dependency instead of ${dependency}`
      );

      if (dependency.startsWith(`${PLATE_PUBLIC_REGISTRY_BASE_URL}/`)) {
        const itemName = dependency
          .slice(`${PLATE_PUBLIC_REGISTRY_BASE_URL}/`.length)
          .replace(/\.json$/, '');
        assert(
          publicItemsByName.has(itemName),
          `Expected public ${item.name} Plate dependency ${dependency} to reference a registry item`
        );
        continue;
      }

      if (
        dependency.startsWith('@') ||
        dependency.startsWith('/') ||
        dependency.startsWith('./') ||
        dependency.startsWith('../') ||
        ABSOLUTE_URL_REGEX.test(dependency)
      ) {
        continue;
      }

      assert(
        shadcnItemsByName.has(dependency),
        `Expected public bare dependency ${dependency} in ${item.name} to be a shadcn registry item`
      );
    }
  }
}

export function assertBuyerCompatViolations(violations: BuyerCompatViolations) {
  assert(
    violations.publicHyperscriptViolations.length === 0,
    [
      'Expected public registry items to avoid @platejs/test and JSX pragmas (shadcn CLI strips leading JSX pragmas on install). Use plain Plate Value JSON arrays instead:',
      ...violations.publicHyperscriptViolations,
    ].join('\n')
  );

  assert(
    violations.radixOnlyOverlayPropViolations.length === 0,
    [
      'Expected shared public registry items (outside bases/radix/) to avoid Radix-only overlay props (`onCloseAutoFocus`, `onOpenAutoFocus`, `collisionPadding`) so Base UI (`base-nova`) installs typecheck cleanly. Use `@/registry/components/editor/dropdown-menu` (`onFinalFocus`) or omit Radix-only props:',
      ...violations.radixOnlyOverlayPropViolations,
    ].join('\n')
  );

  assert(
    violations.bigintLiteralViolations.length === 0,
    [
      'Expected public registry TypeScript files to use `BigInt(...)` instead of BigInt literals (`0n`) so clean-room Next.js apps with default `"target": "ES2017"` typecheck cleanly:',
      ...violations.bigintLiteralViolations,
    ].join('\n')
  );

  assert(
    violations.es2023ArrayMethodViolations.length === 0,
    [
      'Expected public registry TypeScript files to avoid ES2023+ Array methods (`toSorted`, `toReversed`, `toSpliced`, `findLast`, `findLastIndex`) so clean-room Vite and TanStack Start apps with default `"lib": ["ES2022", ...]` typecheck cleanly:',
      ...violations.es2023ArrayMethodViolations,
    ].join('\n')
  );

  assert(
    violations.unusedReactImportViolations.length === 0,
    [
      'Expected public registry TypeScript files to omit unused default/namespace React imports so clean-room Vite and TanStack Start apps with default `"jsx": "react-jsx"` and `"noUnusedLocals": true` typecheck cleanly:',
      ...violations.unusedReactImportViolations,
    ].join('\n')
  );

  assert(
    violations.nonComponentRegistryReexportViolations.length === 0,
    [
      'Expected public registry TypeScript files to avoid `export ... from "@/registry/lib/..."` and `export ... from "@/registry/hooks/..."` (shadcn CLI mangles export-from paths to `@/components/...`); import first and re-export the local binding instead:',
      ...violations.nonComponentRegistryReexportViolations,
    ].join('\n')
  );

  assert(
    violations.numericInputValuePropViolations.length === 0,
    [
      'Expected public registry TSX files to pass strings (`String(...)`) to `<Input value={...} />` and `<Input defaultValue={...} />` so default `ui-sdk` installs (`@ui-sdk/react/input`) typecheck cleanly:',
      ...violations.numericInputValuePropViolations,
    ].join('\n')
  );

  assert(
    violations.explicitAnyViolations.length === 0,
    [
      'Expected free Plate starter registry files (`editor-markdown`, `editor-basic`, `editor-prompt`, `editor-comment`, `editor-paged`, `editor-ai`) to avoid explicit `any` so fresh Next.js installs pass `npm run lint` (`@typescript-eslint/no-explicit-any`):',
      ...violations.explicitAnyViolations,
    ].join('\n')
  );
}
