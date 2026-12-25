import { existsSync, readFileSync } from 'node:fs';
import { relative } from 'node:path';

import type * as TS from '@typescript/typescript6';

import type {
  ExtractedComponentExport,
  ExtractedDataAttribute,
  ExtractedProp,
} from './types.mts';

const PASCAL_CASE_REGEX = /^[A-Z][A-Za-z0-9]*$/;
const WHITESPACE_REGEX = /\s+/g;

type CvaVariantInfo = {
  defaultVariants: Map<string, string>;
  variants: Map<string, string[]>;
};

function getPropertyKeyName(
  ts: typeof TS,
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

function getJsDocMeta(ts: typeof TS, node: TS.Node) {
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

  const descriptions: string[] = [];
  for (const jsDoc of ts.getJSDocCommentsAndTags(node)) {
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
  ts: typeof TS,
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
          const propKey = getPropertyKeyName(ts, prop.name, sourceFile);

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
                ts,
                variantProp.name,
                sourceFile
              );
              if (!variantName) continue;

              const values: string[] = [];
              for (const optionProp of variantProp.initializer.properties) {
                if (!ts.isPropertyAssignment(optionProp)) continue;
                const optionKey = getPropertyKeyName(
                  ts,
                  optionProp.name,
                  sourceFile
                );
                if (optionKey) values.push(optionKey);
              }
              if (values.length > 0) variants.set(variantName, values);
            }
          }

          if (
            propKey === 'defaultVariants' &&
            ts.isObjectLiteralExpression(prop.initializer)
          ) {
            for (const defaultProp of prop.initializer.properties) {
              if (!ts.isPropertyAssignment(defaultProp)) continue;
              const key = getPropertyKeyName(ts, defaultProp.name, sourceFile);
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

function collectLocalTypeDeclarations(
  ts: typeof TS,
  sourceFile: TS.SourceFile
) {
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
  if (values.every((v) => v === 'true' || v === 'false')) return 'boolean';
  return values.map((v) => `'${v}'`).join(' | ');
}

function extractParameterDefaults(
  ts: typeof TS,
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
    if (value && value.length <= 60) defaults.set(propName, value);
  }

  return defaults;
}

function collectMemberProp({
  defaults,
  member,
  propsMap,
  sourceFile,
  ts,
}: {
  defaults: Map<string, string>;
  member: TS.MethodSignature | TS.PropertySignature;
  propsMap: Map<string, ExtractedProp>;
  sourceFile: TS.SourceFile;
  ts: typeof TS;
}) {
  const propName = getPropertyKeyName(ts, member.name, sourceFile);
  if (!propName || propName === 'children' || propName === 'ref') return;

  const meta = getJsDocMeta(ts, member);
  const typeText = ts.isPropertySignature(member)
    ? (member.type?.getText(sourceFile) ?? 'unknown')
        .replace(WHITESPACE_REGEX, ' ')
        .trim()
    : member.getText(sourceFile).replace(WHITESPACE_REGEX, ' ').trim();

  const prop: ExtractedProp = {
    name: propName,
    required: !member.questionToken,
    type: typeText.length > 140 ? `${typeText.slice(0, 137)}...` : typeText,
  };
  const defaultVal = meta.default ?? defaults.get(propName);
  if (defaultVal) prop.default = defaultVal;
  if (meta.description) prop.description = meta.description;
  if (meta.deprecated) prop.deprecated = true;
  if (meta.experimental) prop.experimental = true;
  propsMap.set(propName, prop);
}

function collectPropsFromTypeNode(ctx: {
  aliases: Map<string, TS.TypeNode>;
  cvaMap: Map<string, CvaVariantInfo>;
  defaults: Map<string, string>;
  extendsList: Set<string>;
  interfaces: Map<string, TS.InterfaceDeclaration>;
  propsMap: Map<string, ExtractedProp>;
  sourceFile: TS.SourceFile;
  ts: typeof TS;
  typeNode: TS.TypeNode;
  visited?: Set<string>;
}) {
  const {
    aliases,
    cvaMap,
    defaults,
    extendsList,
    interfaces,
    propsMap,
    sourceFile,
    ts,
    typeNode,
    visited = new Set<string>(),
  } = ctx;

  if (ts.isParenthesizedTypeNode(typeNode)) {
    collectPropsFromTypeNode({ ...ctx, typeNode: typeNode.type, visited });
    return;
  }

  if (ts.isIntersectionTypeNode(typeNode)) {
    for (const part of typeNode.types) {
      collectPropsFromTypeNode({ ...ctx, typeNode: part, visited });
    }
    return;
  }

  if (ts.isTypeLiteralNode(typeNode)) {
    for (const member of typeNode.members) {
      if (ts.isPropertySignature(member) || ts.isMethodSignature(member)) {
        collectMemberProp({ defaults, member, propsMap, sourceFile, ts });
      }
    }
    return;
  }

  if (!ts.isTypeReferenceNode(typeNode)) return;
  const refName = typeNode.typeName.getText(sourceFile);

  if (refName === 'VariantProps' && typeNode.typeArguments?.[0]) {
    const arg = typeNode.typeArguments[0];
    if (ts.isTypeQueryNode(arg)) {
      const cvaInfo = cvaMap.get(arg.exprName.getText(sourceFile));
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
      collectPropsFromTypeNode({ ...ctx, typeNode: aliased, visited });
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
        if (ts.isPropertySignature(member)) {
          collectMemberProp({ defaults, member, propsMap, sourceFile, ts });
        }
      }
    }
    return;
  }

  extendsList.add(
    typeNode.getText(sourceFile).replace(WHITESPACE_REGEX, ' ').trim()
  );
}

function collectDataAttributes(
  ts: typeof TS,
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

function hasExportModifier(ts: typeof TS, node: TS.Node) {
  return Boolean(
    ts.canHaveModifiers(node) &&
    ts
      .getModifiers(node)
      ?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)
  );
}

export function extractFileExports(
  ts: typeof TS,
  repoRoot: string,
  filePath: string
): ExtractedComponentExport[] {
  if (!existsSync(filePath)) return [];

  const content = readFileSync(filePath, 'utf-8');
  const sourceFile = ts.createSourceFile(
    filePath,
    content,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX
  );
  const cvaMap = collectCvaVariants(ts, sourceFile);
  const { aliases, interfaces } = collectLocalTypeDeclarations(ts, sourceFile);
  const results: ExtractedComponentExport[] = [];

  const processComponent = (
    name: string,
    fn: TS.FunctionLikeDeclaration,
    docOwner: TS.Node
  ) => {
    if (!PASCAL_CASE_REGEX.test(name)) return;
    const firstParam = fn.parameters[0];
    if (!firstParam?.type) return;

    const defaults = extractParameterDefaults(ts, fn, sourceFile);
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
      ts,
      typeNode: firstParam.type,
    });

    const dataAttributes = collectDataAttributes(ts, fn, sourceFile);
    if (propsMap.size === 0 && dataAttributes.length === 0) return;

    const props = [...propsMap.values()].sort((a, b) =>
      a.required !== b.required
        ? a.required
          ? -1
          : 1
        : a.name.localeCompare(b.name)
    );
    const meta = getJsDocMeta(ts, docOwner);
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
    if (!hasExportModifier(ts, stmt)) continue;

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
