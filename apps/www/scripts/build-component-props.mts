import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import type * as TS from '@typescript/typescript6';

import { ensureRegistry } from './registry-cache.mjs';

let ts!: typeof TS;

async function ensureTs() {
  if (!ts) {
    const mod = await import('@typescript/typescript6');
    ts = mod.default;
  }
  return ts;
}

export type ExtractedProp = {
  default?: string;
  deprecated?: boolean;
  description?: string;
  experimental?: boolean;
  name: string;
  required: boolean;
  type: string;
};

export type ExtractedDataAttribute = {
  name: string;
  values?: string[];
};

export type ExtractedComponentExport = {
  dataAttributes?: ExtractedDataAttribute[];
  description?: string;
  extends?: string[];
  name: string;
  props: ExtractedProp[];
  source: string;
};

export type ComponentPropsManifest = {
  components: Record<string, ExtractedComponentExport[]>;
  schemaVersion: 1;
};

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = resolve(appRoot, '../..');
const scriptPath = fileURLToPath(import.meta.url);
const metadataPath = join(appRoot, 'src/__registry__/registry-metadata.json');
const outputPath = join(appRoot, 'src/generated/component-props-manifest.json');
const defaultCachePath = join(
  appRoot,
  'node_modules/.cache/plate-www/component-props-manifest.json'
);

export const COMPONENT_PROPS_CACHE_SCHEMA_VERSION = 1;

const sha256Buffer = (value: Buffer | string) =>
  createHash('sha256').update(value).digest('hex');

const PASCAL_CASE_REGEX = /^[A-Z][A-Za-z0-9]*$/;
const WHITESPACE_REGEX = /\s+/g;

type RegistryItemMetadata = {
  files?: Array<{ path?: string; type?: string }>;
  meta?: { registry?: boolean };
  name: string;
  type?: string;
};

type RegistryMetadataFile = {
  registries: {
    base?: {
      items?: RegistryItemMetadata[];
    };
  };
};

type CvaVariantInfo = {
  defaultVariants: Map<string, string>;
  variants: Map<string, string[]>;
};

function hasComponentDocsPage(item: RegistryItemMetadata) {
  return item.type === 'registry:component' && item.meta?.registry !== false;
}

function getPropertyKeyName(
  name: TS.PropertyName,
  sourceFile: TS.SourceFile
): string | null {
  if (
    ts.isIdentifier(name) ||
    ts.isStringLiteral(name) ||
    ts.isNumericLiteral(name)
  ) {
    return name.text;
  }

  return name.getText(sourceFile).replaceAll(/^['"]|['"]$/g, '') || null;
}

function getJsDocMeta(node: TS.Node) {
  const tags = ts.getJSDocTags(node);
  let defaultValue: string | undefined;
  let deprecated = false;
  let experimental = false;

  for (const tag of tags) {
    const tagName = tag.tagName.text;

    if (tagName === 'deprecated') deprecated = true;
    if (tagName === 'experimental') experimental = true;

    if (tagName === 'default' || tagName === 'defaultValue') {
      const comment = ts.getTextOfJSDocComment(tag.comment)?.trim();

      if (comment) defaultValue = comment;
    }
  }

  const jsDocNodes = ts.getJSDocCommentsAndTags(node);
  const descriptions: string[] = [];

  for (const jsDoc of jsDocNodes) {
    if (ts.isJSDoc(jsDoc)) {
      const text = ts.getTextOfJSDocComment(jsDoc.comment)?.trim();

      if (text) descriptions.push(text);
    }
  }

  return {
    default: defaultValue,
    deprecated,
    description: descriptions.join(' ').replace(WHITESPACE_REGEX, ' ').trim(),
    experimental,
  };
}

function collectCvaVariants(
  sourceFile: TS.SourceFile
): Map<string, CvaVariantInfo> {
  const map = new Map<string, CvaVariantInfo>();

  const visit = (node: TS.Node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      ts.isCallExpression(node.initializer) &&
      ts.isIdentifier(node.initializer.expression) &&
      node.initializer.expression.text === 'cva'
    ) {
      const configArg = node.initializer.arguments[1];

      if (configArg && ts.isObjectLiteralExpression(configArg)) {
        const variants = new Map<string, string[]>();
        const defaultVariants = new Map<string, string>();

        for (const prop of configArg.properties) {
          if (!ts.isPropertyAssignment(prop)) continue;

          const propKey = getPropertyKeyName(prop.name, sourceFile);

          if (
            propKey === 'variants' &&
            ts.isObjectLiteralExpression(prop.initializer)
          ) {
            for (const variantProp of prop.initializer.properties) {
              if (
                !ts.isPropertyAssignment(variantProp) ||
                !ts.isObjectLiteralExpression(variantProp.initializer)
              ) {
                continue;
              }

              const variantName = getPropertyKeyName(
                variantProp.name,
                sourceFile
              );

              if (!variantName) continue;

              const values: string[] = [];

              for (const optionProp of variantProp.initializer.properties) {
                if (!ts.isPropertyAssignment(optionProp)) continue;

                const optionKey = getPropertyKeyName(
                  optionProp.name,
                  sourceFile
                );

                if (optionKey) values.push(optionKey);
              }

              if (values.length > 0) {
                variants.set(variantName, values);
              }
            }
          }

          if (
            propKey === 'defaultVariants' &&
            ts.isObjectLiteralExpression(prop.initializer)
          ) {
            for (const defaultProp of prop.initializer.properties) {
              if (!ts.isPropertyAssignment(defaultProp)) continue;

              const key = getPropertyKeyName(defaultProp.name, sourceFile);

              if (!key) continue;

              const rawValue = defaultProp.initializer
                .getText(sourceFile)
                .replace(WHITESPACE_REGEX, ' ')
                .trim();

              if (rawValue) defaultVariants.set(key, rawValue);
            }
          }
        }

        if (variants.size > 0) {
          map.set(node.name.text, { defaultVariants, variants });
        }
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(sourceFile);

  return map;
}

function collectLocalTypeDeclarations(sourceFile: TS.SourceFile) {
  const aliases = new Map<string, TS.TypeNode>();
  const interfaces = new Map<string, TS.InterfaceDeclaration>();

  for (const stmt of sourceFile.statements) {
    if (ts.isTypeAliasDeclaration(stmt)) {
      aliases.set(stmt.name.text, stmt.type);
    } else if (ts.isInterfaceDeclaration(stmt)) {
      interfaces.set(stmt.name.text, stmt);
    }
  }

  return { aliases, interfaces };
}

function formatVariantUnion(values: string[]) {
  const allBoolean = values.every((v) => v === 'true' || v === 'false');

  if (allBoolean) return 'boolean';

  return values.map((v) => `'${v}'`).join(' | ');
}

function extractParameterDefaults(
  fn: TS.FunctionLikeDeclaration,
  sourceFile: TS.SourceFile
) {
  const defaults = new Map<string, string>();
  const firstParam = fn.parameters[0];

  if (!firstParam || !ts.isObjectBindingPattern(firstParam.name)) {
    return defaults;
  }

  for (const element of firstParam.name.elements) {
    if (!element.initializer) continue;

    const propName = element.propertyName
      ? element.propertyName.getText(sourceFile)
      : element.name.getText(sourceFile);
    const value = element.initializer
      .getText(sourceFile)
      .replace(WHITESPACE_REGEX, ' ')
      .trim();

    if (value && value.length <= 60) {
      defaults.set(propName, value);
    }
  }

  return defaults;
}

function collectPropsFromTypeNode({
  aliases,
  cvaMap,
  defaults,
  extendsList,
  interfaces,
  propsMap,
  sourceFile,
  typeNode,
  visited = new Set<string>(),
}: {
  aliases: Map<string, TS.TypeNode>;
  cvaMap: Map<string, CvaVariantInfo>;
  defaults: Map<string, string>;
  extendsList: Set<string>;
  interfaces: Map<string, TS.InterfaceDeclaration>;
  propsMap: Map<string, ExtractedProp>;
  sourceFile: TS.SourceFile;
  typeNode: TS.TypeNode;
  visited?: Set<string>;
}) {
  if (ts.isParenthesizedTypeNode(typeNode)) {
    collectPropsFromTypeNode({
      aliases,
      cvaMap,
      defaults,
      extendsList,
      interfaces,
      propsMap,
      sourceFile,
      typeNode: typeNode.type,
      visited,
    });

    return;
  }

  if (ts.isIntersectionTypeNode(typeNode)) {
    for (const part of typeNode.types) {
      collectPropsFromTypeNode({
        aliases,
        cvaMap,
        defaults,
        extendsList,
        interfaces,
        propsMap,
        sourceFile,
        typeNode: part,
        visited,
      });
    }

    return;
  }

  if (ts.isTypeLiteralNode(typeNode)) {
    for (const member of typeNode.members) {
      if (!ts.isPropertySignature(member) && !ts.isMethodSignature(member)) {
        continue;
      }

      const propName = getPropertyKeyName(member.name, sourceFile);

      if (!propName || propName === 'children' || propName === 'ref') continue;

      const meta = getJsDocMeta(member);
      const required = !member.questionToken;
      const typeText = ts.isPropertySignature(member)
        ? (member.type?.getText(sourceFile) ?? 'unknown')
            .replace(WHITESPACE_REGEX, ' ')
            .trim()
        : member.getText(sourceFile).replace(WHITESPACE_REGEX, ' ').trim();

      const prop: ExtractedProp = {
        name: propName,
        required,
        type: typeText.length > 140 ? `${typeText.slice(0, 137)}...` : typeText,
      };

      const defaultVal = meta.default ?? defaults.get(propName);

      if (defaultVal) prop.default = defaultVal;
      if (meta.description) prop.description = meta.description;
      if (meta.deprecated) prop.deprecated = true;
      if (meta.experimental) prop.experimental = true;

      propsMap.set(propName, prop);
    }

    return;
  }

  if (ts.isTypeReferenceNode(typeNode)) {
    const refName = typeNode.typeName.getText(sourceFile);

    if (refName === 'VariantProps' && typeNode.typeArguments?.[0]) {
      const arg = typeNode.typeArguments[0];

      if (ts.isTypeQueryNode(arg)) {
        const varName = arg.exprName.getText(sourceFile);
        const cvaInfo = cvaMap.get(varName);

        if (cvaInfo) {
          for (const [variantName, values] of cvaInfo.variants.entries()) {
            const prop: ExtractedProp = {
              name: variantName,
              required: false,
              type: formatVariantUnion(values),
            };
            const defaultVal =
              cvaInfo.defaultVariants.get(variantName) ??
              defaults.get(variantName);

            if (defaultVal) prop.default = defaultVal;

            propsMap.set(variantName, prop);
          }

          return;
        }
      }
    }

    if (aliases.has(refName) && !visited.has(refName)) {
      visited.add(refName);
      const aliased = aliases.get(refName);

      if (aliased) {
        collectPropsFromTypeNode({
          aliases,
          cvaMap,
          defaults,
          extendsList,
          interfaces,
          propsMap,
          sourceFile,
          typeNode: aliased,
          visited,
        });
      }

      return;
    }

    if (interfaces.has(refName) && !visited.has(refName)) {
      visited.add(refName);
      const iface = interfaces.get(refName);

      if (iface) {
        for (const heritage of iface.heritageClauses ?? []) {
          for (const exprType of heritage.types) {
            extendsList.add(
              exprType.getText(sourceFile).replace(WHITESPACE_REGEX, ' ').trim()
            );
          }
        }

        for (const member of iface.members) {
          if (!ts.isPropertySignature(member)) continue;

          const propName = getPropertyKeyName(member.name, sourceFile);

          if (!propName || propName === 'children' || propName === 'ref') {
            continue;
          }

          const meta = getJsDocMeta(member);
          const typeText = (member.type?.getText(sourceFile) ?? 'unknown')
            .replace(WHITESPACE_REGEX, ' ')
            .trim();

          const prop: ExtractedProp = {
            name: propName,
            required: !member.questionToken,
            type:
              typeText.length > 140 ? `${typeText.slice(0, 137)}...` : typeText,
          };

          const defaultVal = meta.default ?? defaults.get(propName);

          if (defaultVal) prop.default = defaultVal;
          if (meta.description) prop.description = meta.description;
          if (meta.deprecated) prop.deprecated = true;
          if (meta.experimental) prop.experimental = true;

          propsMap.set(propName, prop);
        }
      }

      return;
    }

    extendsList.add(
      typeNode.getText(sourceFile).replace(WHITESPACE_REGEX, ' ').trim()
    );
  }
}

function collectDataAttributes(
  fn: TS.FunctionLikeDeclaration,
  sourceFile: TS.SourceFile
): ExtractedDataAttribute[] {
  const attrs = new Map<string, Set<string>>();

  const visit = (node: TS.Node) => {
    if (ts.isJsxAttribute(node)) {
      const attrName = node.name.getText(sourceFile);

      if (attrName.startsWith('data-')) {
        let values = attrs.get(attrName);

        if (!values) {
          values = new Set<string>();
          attrs.set(attrName, values);
        }

        if (node.initializer) {
          if (ts.isStringLiteral(node.initializer) && node.initializer.text) {
            values.add(node.initializer.text);
          } else if (
            ts.isJsxExpression(node.initializer) &&
            node.initializer.expression &&
            ts.isStringLiteral(node.initializer.expression) &&
            node.initializer.expression.text
          ) {
            values.add(node.initializer.expression.text);
          }
        }
      }
    }

    ts.forEachChild(node, visit);
  };

  if (fn.body) visit(fn.body);

  return [...attrs.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, values]) => {
      const sorted = [...values].sort();

      return sorted.length > 0 ? { name, values: sorted } : { name };
    });
}

function hasExportModifier(node: TS.Node) {
  return Boolean(
    ts.canHaveModifiers(node) &&
    ts
      .getModifiers(node)
      ?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)
  );
}

function extractFileExports(filePath: string): ExtractedComponentExport[] {
  if (!existsSync(filePath)) return [];

  const content = readFileSync(filePath, 'utf-8');
  const sourceFile = ts.createSourceFile(
    filePath,
    content,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX
  );

  const cvaMap = collectCvaVariants(sourceFile);
  const { aliases, interfaces } = collectLocalTypeDeclarations(sourceFile);
  const results: ExtractedComponentExport[] = [];

  const processComponent = (
    name: string,
    fn: TS.FunctionLikeDeclaration,
    docOwner: TS.Node
  ) => {
    if (!PASCAL_CASE_REGEX.test(name)) return;

    const firstParam = fn.parameters[0];

    if (!firstParam?.type) return;

    const defaults = extractParameterDefaults(fn, sourceFile);
    const propsMap = new Map<string, ExtractedProp>();
    const extendsList = new Set<string>();

    collectPropsFromTypeNode({
      aliases,
      cvaMap,
      defaults,
      extendsList,
      interfaces,
      propsMap,
      sourceFile,
      typeNode: firstParam.type,
    });

    const dataAttributes = collectDataAttributes(fn, sourceFile);

    if (propsMap.size === 0 && dataAttributes.length === 0) return;

    const props = [...propsMap.values()].sort((a, b) => {
      if (a.required !== b.required) return a.required ? -1 : 1;

      return a.name.localeCompare(b.name);
    });

    const meta = getJsDocMeta(docOwner);
    const entry: ExtractedComponentExport = {
      name,
      props,
      source: relative(repoRoot, filePath).replaceAll('\\', '/'),
    };

    if (dataAttributes.length > 0) entry.dataAttributes = dataAttributes;
    if (meta.description) entry.description = meta.description;
    if (extendsList.size > 0) entry.extends = [...extendsList];

    results.push(entry);
  };

  for (const stmt of sourceFile.statements) {
    if (!hasExportModifier(stmt)) continue;

    if (ts.isFunctionDeclaration(stmt) && stmt.name) {
      processComponent(stmt.name.text, stmt, stmt);
      continue;
    }

    if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (!ts.isIdentifier(decl.name) || !decl.initializer) continue;

        let expr: TS.Expression = decl.initializer;

        while (ts.isAsExpression(expr) || ts.isSatisfiesExpression(expr)) {
          expr = expr.expression;
        }

        if (ts.isArrowFunction(expr) || ts.isFunctionExpression(expr)) {
          processComponent(decl.name.text, expr, stmt);
        } else if (
          ts.isCallExpression(expr) &&
          expr.arguments[0] &&
          (ts.isArrowFunction(expr.arguments[0]) ||
            ts.isFunctionExpression(expr.arguments[0]))
        ) {
          processComponent(decl.name.text, expr.arguments[0], stmt);
        }
      }
    }
  }

  return results;
}

function buildManifest(): ComponentPropsManifest {
  if (!existsSync(metadataPath)) {
    ensureRegistry(appRoot, { onlyIfMissing: true, quiet: true });
  }
  const metadata = JSON.parse(
    readFileSync(metadataPath, 'utf-8')
  ) as RegistryMetadataFile;
  const items = (metadata.registries.base?.items ?? []).filter(
    hasComponentDocsPage
  );

  const components: Record<string, ExtractedComponentExport[]> = {};

  for (const item of items) {
    const tsxFiles = (item.files ?? [])
      .map((file) => file.path)
      .filter(
        (filePath): filePath is string =>
          typeof filePath === 'string' && filePath.endsWith('.tsx')
      )
      .map((filePath) => join(appRoot, 'src/registry', filePath));

    const exportsList: ExtractedComponentExport[] = [];

    for (const filePath of tsxFiles) {
      exportsList.push(...extractFileExports(filePath));
    }

    if (exportsList.length > 0) {
      exportsList.sort((a, b) => a.name.localeCompare(b.name));
      components[item.name] = exportsList;
    }
  }

  const sortedComponents: Record<string, ExtractedComponentExport[]> = {};

  for (const key of Object.keys(components).sort()) {
    sortedComponents[key] = components[key];
  }

  return {
    components: sortedComponents,
    schemaVersion: 1,
  };
}

export function computeComponentPropsInputHash({
  appDir = appRoot,
  metadataFile = metadataPath,
  scriptFile = scriptPath,
}: {
  appDir?: string;
  metadataFile?: string;
  scriptFile?: string;
} = {}) {
  const metadataRaw = readFileSync(metadataFile, 'utf-8');
  const metadata = JSON.parse(metadataRaw) as RegistryMetadataFile;
  const items = (metadata.registries.base?.items ?? []).filter(
    hasComponentDocsPage
  );
  const tsxRelPaths = new Set<string>();
  for (const item of items) {
    for (const file of item.files ?? []) {
      if (typeof file.path === 'string' && file.path.endsWith('.tsx')) {
        tsxRelPaths.add(file.path);
      }
    }
  }
  const hash = createHash('sha256').update(
    `component-props-manifest:v${COMPONENT_PROPS_CACHE_SCHEMA_VERSION}\0`
  );
  hash.update('script\0').update(readFileSync(scriptFile)).update('\0');
  hash.update('metadata\0').update(metadataRaw).update('\0');
  for (const relPath of [...tsxRelPaths].toSorted((a, b) =>
    a.localeCompare(b)
  )) {
    const absPath = join(appDir, 'src/registry', relPath);
    hash.update(relPath).update('\0');
    if (existsSync(absPath)) {
      hash.update('1\0').update(readFileSync(absPath)).update('\0');
    } else {
      hash.update('0\0');
    }
  }
  return hash.digest('hex');
}

export function readFreshComponentPropsCache({
  cachePath = defaultCachePath,
  inputSha256,
  manifestPath = outputPath,
}: {
  cachePath?: string;
  inputSha256: string;
  manifestPath?: string;
}): { componentCount: number } | null {
  if (!existsSync(manifestPath) || !existsSync(cachePath)) return null;
  try {
    const stamp = JSON.parse(readFileSync(cachePath, 'utf-8')) as {
      componentCount?: number;
      inputSha256?: string;
      outputSha256?: string;
      schemaVersion?: number;
    };
    if (
      stamp.schemaVersion !== COMPONENT_PROPS_CACHE_SCHEMA_VERSION ||
      stamp.inputSha256 !== inputSha256 ||
      typeof stamp.outputSha256 !== 'string' ||
      !Number.isInteger(stamp.componentCount)
    ) {
      return null;
    }
    if (sha256Buffer(readFileSync(manifestPath)) !== stamp.outputSha256) {
      return null;
    }
    return { componentCount: stamp.componentCount as number };
  } catch {
    return null;
  }
}

export function writeComponentPropsCache({
  cachePath = defaultCachePath,
  componentCount,
  inputSha256,
  manifestPath = outputPath,
}: {
  cachePath?: string;
  componentCount: number;
  inputSha256: string;
  manifestPath?: string;
}) {
  if (!existsSync(manifestPath)) return;
  mkdirSync(dirname(cachePath), { recursive: true });
  const tempPath = `${cachePath}.${process.pid}.tmp`;
  writeFileSync(
    tempPath,
    `${JSON.stringify({
      componentCount,
      inputSha256,
      outputSha256: sha256Buffer(readFileSync(manifestPath)),
      schemaVersion: COMPONENT_PROPS_CACHE_SCHEMA_VERSION,
    })}\n`
  );
  renameSync(tempPath, cachePath);
}

async function main(argv = process.argv.slice(2)) {
  const args = new Set(argv);
  const force = args.has('--force');

  if (!existsSync(metadataPath)) {
    ensureRegistry(appRoot, { onlyIfMissing: true, quiet: true });
  }

  const inputSha256 = computeComponentPropsInputHash();
  if (!force) {
    const cached = readFreshComponentPropsCache({ inputSha256 });
    if (cached) {
      console.info(
        `Component props manifest is up to date (${cached.componentCount} components).`
      );
      return;
    }
  }

  await ensureTs();
  const manifest = buildManifest();
  const serialized = `${JSON.stringify(manifest, null, 2)}\n`;
  const componentCount = Object.keys(manifest.components).length;

  let existing: string | null = null;
  try {
    existing = readFileSync(outputPath, 'utf-8');
  } catch {
    existing = null;
  }

  if (existing !== serialized) {
    mkdirSync(dirname(outputPath), { recursive: true });
    const tempOutputPath = `${outputPath}.${process.pid}.tmp`;
    writeFileSync(tempOutputPath, serialized, 'utf-8');
    renameSync(tempOutputPath, outputPath);
  }

  writeComponentPropsCache({ componentCount, inputSha256 });

  if (args.has('--check')) {
    console.info(
      `Component props manifest is up to date (${componentCount} components).`
    );
  } else {
    console.info(
      `Wrote ${relative(repoRoot, outputPath)} (${componentCount} components).`
    );
  }
}

const isMain = () => {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(resolve(process.argv[1])) === realpathSync(scriptPath);
  } catch {
    return resolve(process.argv[1]) === scriptPath;
  }
};

if (isMain()) {
  await main();
}
