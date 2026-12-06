import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

import {
  isArrayTypeNode,
  isIndexSignatureDeclaration,
  isIntersectionTypeNode,
  isLiteralTypeNode,
  isNamedTupleMember,
  isOptionalTypeNode,
  isParenthesizedTypeNode,
  isPropertySignatureDeclaration,
  isRestTypeNode,
  isTemplateLiteralTypeNode,
  isTupleTypeNode,
  isTypeLiteralNode,
  isTypeOperatorNode,
  isTypeReferenceNode,
  isUnionTypeNode,
  SyntaxKind,
  type Node,
  type TypeNode,
} from 'typescript/unstable/ast';
import {
  API,
  ElementFlags,
  NodeBuilderFlags,
  SignatureKind,
  SymbolFlags,
  TypeFlags,
  type Checker,
  type Diagnostic,
  type Snapshot,
  type Type,
} from 'typescript/unstable/async';

export type NativeTypeProperties = Readonly<
  Record<
    string,
    Readonly<{
      optional: boolean;
      type: string;
    }>
  >
>;

export type NativeTypeHelper = Readonly<{
  aliases: ReadonlyArray<
    Readonly<{
      name: string;
      position: number;
      propertyNames?: readonly string[];
    }>
  >;
  path: string;
  source: string;
}>;

export type NativeTypeMaterialization = Readonly<{
  properties: Readonly<Record<string, NativeTypeProperties>>;
}>;

const LIB_DTS_PATH_PATTERN = /(^|[\\/])lib(?:\.[^\\/]+)?\.d\.ts$/;
const MAX_PRINT_DEPTH = 8;
const PROPERTY_NAME_PATTERN = /^[$A-Z_a-z][$\w]*$/;

const propertyName = (name: string) =>
  PROPERTY_NAME_PATTERN.test(name) ? name : JSON.stringify(name);

export const findEditorConfig = (entryPath: string) => {
  let directory = dirname(entryPath);

  while (true) {
    const candidate = join(directory, 'tsconfig.json');

    if (existsSync(candidate)) return candidate;
    const parent = dirname(directory);

    if (parent === directory) return undefined;
    directory = parent;
  }
};

const diagnosticText = (diagnostic: Diagnostic): string => {
  const chain = diagnostic.messageChain?.map(diagnosticText).filter(Boolean);

  return chain?.length
    ? `${diagnostic.text}\n${chain.join('\n')}`
    : diagnostic.text;
};

const formatDiagnostics = (
  diagnostics: readonly Diagnostic[],
  cwd: string,
  helpers: ReadonlyMap<string, string>
) =>
  diagnostics
    .map((diagnostic) => {
      const message = diagnosticText(diagnostic);

      if (!diagnostic.fileName || diagnostic.pos < 0) return message;
      const source =
        helpers.get(resolve(diagnostic.fileName)) ??
        (existsSync(diagnostic.fileName)
          ? readFileSync(diagnostic.fileName, 'utf-8')
          : '');
      const before = source.slice(0, diagnostic.pos);
      const line = before.split('\n').length;
      const character =
        diagnostic.pos - Math.max(before.lastIndexOf('\n') + 1, 0) + 1;

      return `${relative(cwd, diagnostic.fileName)}:${line}:${character} ${message}`;
    })
    .join('\n');

const escapeTemplateLiteralText = (value: string) =>
  value
    .replaceAll('\\', '\\\\')
    .replaceAll('`', '\\`')
    .replaceAll('${', '\\${');

const nodeName = (node: Node) => {
  if ('text' in node && typeof node.text === 'string') return node.text;

  return undefined;
};

const printedNamedTypes = new WeakMap<Checker, Map<string, string>>();

const isLibHostSymbol = (
  symbol: Awaited<ReturnType<Type['getSymbol']>>
): boolean =>
  Boolean(
    symbol &&
    (symbol.flags & (SymbolFlags.Interface | SymbolFlags.Class)) !== 0 &&
    symbol.declarations.some((declaration) =>
      LIB_DTS_PATH_PATTERN.test(declaration.path)
    )
  );

const PLATE_PACKAGE_PATH_PATTERN =
  /(?:^|[\\/])(?:plitejs|platejs)[\\/](?:src|dist)[\\/]/;

const isEditorJsonValueAlias = (
  aliasSymbol: Awaited<ReturnType<Type['getAliasSymbol']>>
): boolean =>
  Boolean(
    aliasSymbol?.name === 'EditorJsonValue' &&
    aliasSymbol.declarations.some((declaration) =>
      PLATE_PACKAGE_PATH_PATTERN.test(declaration.path)
    )
  );

const hasTopLevelBinaryOperator = (printed: string): boolean => {
  let depth = 0;
  let quote: string | null = null;

  for (let index = 0; index < printed.length; index += 1) {
    const ch = printed[index];

    if (quote) {
      if (ch === '\\') {
        index += 1;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{' || ch === '<') {
      depth += 1;
      continue;
    }
    if (ch === ')' || ch === ']' || ch === '}' || ch === '>') {
      depth -= 1;
      continue;
    }
    if (
      depth === 0 &&
      (printed.startsWith(' | ', index) || printed.startsWith(' & ', index))
    ) {
      return true;
    }
  }

  return false;
};

const STRING_MAPPING_INTRINSICS = new Set([
  'Capitalize',
  'Lowercase',
  'Uncapitalize',
  'Uppercase',
]);

const parenthesizeTypeAtom = (printed: string) =>
  printed.startsWith('readonly ') || hasTopLevelBinaryOperator(printed)
    ? `(${printed})`
    : printed;

const hasCallableOrConstructableSignature = async (
  checker: Checker,
  type: Type
): Promise<boolean> => {
  const [callSignatures, constructSignatures] = await Promise.all([
    checker.getSignaturesOfType(type, SignatureKind.Call),
    checker.getSignaturesOfType(type, SignatureKind.Construct),
  ]);

  return callSignatures.length > 0 || constructSignatures.length > 0;
};

const printNamedType = async (
  checker: Checker,
  type: Type,
  seen: ReadonlySet<number>,
  excludeUndefined = false,
  depth = 0
): Promise<string> => {
  if (depth > MAX_PRINT_DEPTH) return 'unknown';
  let cache = printedNamedTypes.get(checker);

  if (!cache) {
    cache = new Map();
    printedNamedTypes.set(checker, cache);
  }
  const key = `${type.id}:${excludeUndefined ? 1 : 0}`;
  const cacheable = seen.size === 0 && depth === 0;
  const cached = cacheable ? cache.get(key) : undefined;

  if (cached && !seen.has(type.id)) return cached;
  const aliasSymbol = await type.getAliasSymbol();

  if (isEditorJsonValueAlias(aliasSymbol)) {
    if (cacheable) cache.set(key, 'EditorJsonValue');

    return 'EditorJsonValue';
  }
  if (seen.has(type.id)) return 'unknown';
  const nextSeen = new Set(seen).add(type.id);
  const nextDepth = depth + 1;
  try {
    const printed = await (async () => {
      if (type.isStringLiteralType()) return JSON.stringify(type.value);
      if (type.isNumberLiteralType()) return String(type.value);
      if (type.isBooleanLiteralType()) return type.value ? 'true' : 'false';
      if (type.flags & TypeFlags.Any) return 'unknown';
      if (type.flags & TypeFlags.Never) {
        throw new Error(
          'Generated editor property types cannot contain `never`.'
        );
      }
      if (type.flags & TypeFlags.Unknown) return 'unknown';
      if (type.isTemplateLiteralType()) {
        const types = await type.getTypes();
        const nestedPrinted = await Promise.all(
          types.map((nested) =>
            printNamedType(checker, nested, nextSeen, false, nextDepth)
          )
        );

        if (nestedPrinted.includes('unknown')) return 'unknown';
        const segments = type.texts.map(
          (text, index) =>
            `${escapeTemplateLiteralText(text)}${
              nestedPrinted[index] ? `\${${nestedPrinted[index]}}` : ''
            }`
        );

        return `\`${segments.join('')}\``;
      }
      if (type.isStringMappingType()) {
        const [symbol, targetType] = await Promise.all([
          type.getSymbol(),
          type.getTarget(),
        ]);

        if (!symbol || !STRING_MAPPING_INTRINSICS.has(symbol.name)) {
          return 'unknown';
        }
        const printedTarget = await printNamedType(
          checker,
          targetType,
          nextSeen,
          false,
          nextDepth
        );

        return printedTarget === 'unknown'
          ? 'unknown'
          : `${symbol.name}<${printedTarget}>`;
      }
      if (type.flags & TypeFlags.StringLike) return 'string';
      if (type.flags & TypeFlags.NumberLike) return 'number';
      if (type.flags & TypeFlags.BigIntLike) return 'bigint';
      if (type.flags & TypeFlags.BooleanLike) return 'boolean';
      if (type.flags & TypeFlags.ESSymbolLike) return 'symbol';
      if (type.flags & TypeFlags.Null) return 'null';
      if (type.flags & (TypeFlags.Undefined | TypeFlags.Void)) {
        return 'undefined';
      }
      if (type.isUnionType()) {
        const unionTypes = await type.getTypes();
        const values = await Promise.all(
          unionTypes
            .filter(
              (item) =>
                !excludeUndefined ||
                !(item.flags & (TypeFlags.Undefined | TypeFlags.Void))
            )
            .map((item) =>
              printNamedType(checker, item, nextSeen, false, nextDepth)
            )
        );
        const unique = [...new Set(values)];

        if (unique.includes('unknown')) return 'unknown';
        if (unique.includes('false') && unique.includes('true')) {
          unique.splice(unique.indexOf('false'), 1);
          unique.splice(unique.indexOf('true'), 1);
          unique.push('boolean');
        }

        const printedUnion = unique.sort().join(' | ') || 'undefined';

        if (
          printedUnion ===
          'boolean | null | number | readonly (EditorJsonValue)[] | string | { readonly [key: string]: EditorJsonValue; }'
        ) {
          return 'EditorJsonValue';
        }

        return printedUnion;
      }
      if (type.isIntersectionType()) {
        const intersectionTypes = await type.getTypes();
        const printedTypes = await Promise.all(
          intersectionTypes.map(async (item) => ({
            item,
            printed: await printNamedType(
              checker,
              item,
              nextSeen,
              false,
              nextDepth
            ),
          }))
        );
        const values = printedTypes.flatMap(
          ({ item, printed: innerPrinted }) =>
            innerPrinted === 'unknown'
              ? []
              : [item.isUnionType() ? `(${innerPrinted})` : innerPrinted]
        );

        return [...new Set(values)].join(' & ') || 'unknown';
      }
      const tupleRef = type.isTypeReference() ? type : undefined;
      const tupleTarget = type.isTupleType()
        ? type
        : tupleRef && (await checker.isTupleType(tupleRef))
          ? await tupleRef.getTarget()
          : undefined;

      if (tupleRef && tupleTarget?.isTupleType()) {
        const tupleTypes = await checker.getTypeArguments(tupleRef);
        const values = await Promise.all(
          tupleTypes.map(async (item, index) => {
            const flag =
              tupleTarget.elementFlags[index] ?? ElementFlags.Required;
            const innerPrinted2 = await printNamedType(
              checker,
              item,
              nextSeen,
              Boolean(flag & ElementFlags.Optional),
              nextDepth
            );

            if (flag & ElementFlags.Rest) {
              return `...${parenthesizeTypeAtom(innerPrinted2)}[]`;
            }
            if (flag & ElementFlags.Variadic) {
              return `...${innerPrinted2}`;
            }

            return flag & ElementFlags.Optional
              ? `${parenthesizeTypeAtom(innerPrinted2)}?`
              : innerPrinted2;
          })
        );

        return `readonly [${values.join(', ')}]`;
      }
      if (await checker.isTupleType(type)) {
        const node = await checker.typeToTypeNode(
          type,
          undefined,
          NodeBuilderFlags.NoTruncation | NodeBuilderFlags.InTypeAlias
        );
        const tupleNode = node && isTypeOperatorNode(node) ? node.type : node;

        if (tupleNode && isTupleTypeNode(tupleNode)) {
          return printTypeNode(checker, tupleNode, nextSeen, false, nextDepth);
        }
      }
      if (await checker.isArrayType(type)) {
        const indexInfos = await checker.getIndexInfosOfType(type);
        const item = indexInfos.find(
          (index) => index.keyType.flags & TypeFlags.NumberLike
        )?.valueType;

        return `readonly (${item ? await printNamedType(checker, item, nextSeen, false, nextDepth) : 'unknown'})[]`;
      }
      if (type.isTypeParameter()) {
        const constraint = await checker.getBaseConstraintOfType(type);

        return constraint
          ? printNamedType(checker, constraint, nextSeen, false, nextDepth)
          : 'unknown';
      }
      if (!type.isObjectType()) {
        throw new Error(
          `Cannot materialize editor property type "${await checker.typeToString(type)}".`
        );
      }
      const symbol = await type.getSymbol();

      if (isLibHostSymbol(symbol)) {
        return 'unknown';
      }
      if (await hasCallableOrConstructableSignature(checker, type)) {
        return 'unknown';
      }
      const [symbols, indexInfos] = await Promise.all([
        checker.getPropertiesOfType(type),
        checker.getIndexInfosOfType(type),
      ]);

      if (
        symbols.some((property) => (property.flags & SymbolFlags.Method) !== 0)
      ) {
        return 'unknown';
      }
      const types = await checker.getTypeOfSymbol(symbols);
      const memberHasSignature = await Promise.all(
        types.map((value) =>
          value
            ? hasCallableOrConstructableSignature(checker, value)
            : Promise.resolve(false)
        )
      );

      if (memberHasSignature.some(Boolean)) {
        return 'unknown';
      }
      const [fields, indexFields] = await Promise.all([
        Promise.all(
          symbols.map(async (property, index) => {
            const optional = (property.flags & SymbolFlags.Optional) !== 0;
            const value = types[index];

            return `readonly ${propertyName(property.name)}${optional ? '?' : ''}: ${
              value
                ? await printNamedType(
                    checker,
                    value,
                    nextSeen,
                    optional,
                    nextDepth
                  )
                : 'unknown'
            };`;
          })
        ),
        Promise.all(
          indexInfos.map(async (index) => {
            const innerKey =
              index.keyType.flags & TypeFlags.NumberLike
                ? 'number'
                : index.keyType.flags & TypeFlags.String
                  ? 'string'
                  : await printNamedType(
                      checker,
                      index.keyType,
                      nextSeen,
                      false,
                      nextDepth
                    );

            if (innerKey === 'unknown') return undefined;

            return `readonly [key: ${innerKey}]: ${await printNamedType(
              checker,
              index.valueType,
              nextSeen,
              false,
              nextDepth
            )};`;
          })
        ),
      ]);

      if (indexFields.some((field) => field === undefined)) return 'unknown';

      return `{ ${[...fields, ...indexFields].join(' ')} }`;
    })();

    if (cacheable) cache.set(key, printed);

    return printed;
  } catch (error) {
    cache.delete(key);
    throw error;
  }
};

const printTypeNode = async (
  checker: Checker,
  node: TypeNode,
  seen: ReadonlySet<number>,
  excludeUndefined = false,
  depth = 0
): Promise<string> => {
  if (depth > MAX_PRINT_DEPTH) return 'unknown';
  const nextDepth = depth + 1;
  switch (node.kind) {
    case SyntaxKind.AnyKeyword:
    case SyntaxKind.ObjectKeyword:
    case SyntaxKind.UnknownKeyword: {
      return 'unknown';
    }
    case SyntaxKind.BigIntKeyword: {
      return 'bigint';
    }
    case SyntaxKind.BooleanKeyword: {
      return 'boolean';
    }
    case SyntaxKind.NeverKeyword: {
      throw new Error(
        'Generated editor property types cannot contain `never`.'
      );
    }
    case SyntaxKind.NumberKeyword: {
      return 'number';
    }
    case SyntaxKind.StringKeyword: {
      return 'string';
    }
    case SyntaxKind.SymbolKeyword: {
      return 'symbol';
    }
    case SyntaxKind.UndefinedKeyword:
    case SyntaxKind.VoidKeyword: {
      return 'undefined';
    }
    default: {
      break;
    }
  }
  if (isLiteralTypeNode(node)) {
    const value = node.literal;

    if (value.kind === SyntaxKind.NullKeyword) return 'null';
    if (value.kind === SyntaxKind.TrueKeyword) return 'true';
    if (value.kind === SyntaxKind.FalseKeyword) return 'false';
    if (value.kind === SyntaxKind.StringLiteral) {
      return JSON.stringify(nodeName(value) ?? '');
    }
    if (
      value.kind === SyntaxKind.NumericLiteral ||
      value.kind === SyntaxKind.BigIntLiteral
    ) {
      return nodeName(value) ?? 'unknown';
    }

    return 'unknown';
  }
  if (isUnionTypeNode(node)) {
    const values = [
      ...new Set(
        node.types
          .filter(
            (item) =>
              !excludeUndefined || item.kind !== SyntaxKind.UndefinedKeyword
          )
          .map((item) => item)
      ),
    ];
    const printed: string[] = [];

    for (const item of values) {
      printed.push(await printTypeNode(checker, item, seen, false, nextDepth));
    }
    const unique = [...new Set(printed)];

    if (unique.includes('unknown')) return 'unknown';
    if (unique.includes('false') && unique.includes('true')) {
      unique.splice(unique.indexOf('false'), 1);
      unique.splice(unique.indexOf('true'), 1);
      unique.push('boolean');
    }

    return unique.sort().join(' | ') || 'undefined';
  }
  if (isIntersectionTypeNode(node)) {
    const printed: string[] = [];

    for (const item of node.types) {
      const value = await printTypeNode(checker, item, seen, false, nextDepth);

      if (value !== 'unknown') {
        printed.push(isUnionTypeNode(item) ? `(${value})` : value);
      }
    }
    const values = [...new Set(printed)];

    return values.join(' & ') || 'unknown';
  }
  if (isParenthesizedTypeNode(node)) {
    return printTypeNode(checker, node.type, seen, excludeUndefined, depth);
  }
  if (isTypeOperatorNode(node)) {
    return printTypeNode(checker, node.type, seen, excludeUndefined, depth);
  }
  if (isArrayTypeNode(node)) {
    return `readonly (${await printTypeNode(checker, node.elementType, seen, false, nextDepth)})[]`;
  }
  if (isTupleTypeNode(node)) {
    const values: string[] = [];

    for (const element of node.elements) {
      if (isNamedTupleMember(element)) {
        const printed = await printTypeNode(
          checker,
          element.type,
          seen,
          Boolean(element.questionToken),
          nextDepth
        );

        if (element.dotDotDotToken) {
          values.push(
            isArrayTypeNode(element.type)
              ? `...${parenthesizeTypeAtom(
                  await printTypeNode(
                    checker,
                    element.type.elementType,
                    seen,
                    false,
                    nextDepth
                  )
                )}[]`
              : `...${printed}`
          );
        } else {
          values.push(
            element.questionToken
              ? `${parenthesizeTypeAtom(printed)}?`
              : printed
          );
        }
      } else if (isRestTypeNode(element)) {
        const printed = await printTypeNode(
          checker,
          element.type,
          seen,
          false,
          nextDepth
        );

        values.push(
          isArrayTypeNode(element.type)
            ? `...${parenthesizeTypeAtom(
                await printTypeNode(
                  checker,
                  element.type.elementType,
                  seen,
                  false,
                  nextDepth
                )
              )}[]`
            : `...${printed}`
        );
      } else if (isOptionalTypeNode(element)) {
        values.push(
          `${parenthesizeTypeAtom(
            await printTypeNode(checker, element.type, seen, true, nextDepth)
          )}?`
        );
      } else {
        values.push(
          await printTypeNode(checker, element, seen, false, nextDepth)
        );
      }
    }

    return `readonly [${values.join(', ')}]`;
  }
  if (isTemplateLiteralTypeNode(node)) {
    const spans: string[] = [];

    for (const span of node.templateSpans) {
      const printedSpan = await printTypeNode(
        checker,
        span.type,
        seen,
        false,
        nextDepth
      );

      if (printedSpan === 'unknown') return 'unknown';
      spans.push(
        `\${${printedSpan}}${escapeTemplateLiteralText(span.literal.text)}`
      );
    }

    return `\`${escapeTemplateLiteralText(node.head.text)}${spans.join('')}\``;
  }
  if (isTypeLiteralNode(node)) {
    const fields: string[] = [];

    for (const member of node.members) {
      if (isPropertySignatureDeclaration(member)) {
        const name = nodeName(member.name);

        if (!name) return 'unknown';
        const optional = member.postfixToken?.kind === SyntaxKind.QuestionToken;

        fields.push(
          `readonly ${propertyName(name)}${optional ? '?' : ''}: ${await printTypeNode(
            checker,
            member.type,
            seen,
            optional,
            nextDepth
          )};`
        );
      } else if (isIndexSignatureDeclaration(member)) {
        const keyType = member.parameters[0]?.type;
        const key =
          !keyType || keyType.kind === SyntaxKind.StringKeyword
            ? 'string'
            : keyType.kind === SyntaxKind.NumberKeyword
              ? 'number'
              : await printTypeNode(checker, keyType, seen, false, nextDepth);

        if (key === 'unknown') return 'unknown';
        fields.push(
          `readonly [key: ${key}]: ${await printTypeNode(
            checker,
            member.type,
            seen,
            false,
            nextDepth
          )};`
        );
      } else {
        return 'unknown';
      }
    }

    return `{ ${fields.join(' ')} }`;
  }

  if (isTypeReferenceNode(node)) {
    try {
      const type = await checker.getTypeFromTypeNode(node);

      return type
        ? await printNamedType(checker, type, seen, excludeUndefined, depth)
        : 'unknown';
    } catch {
      return 'unknown';
    }
  }

  // Remaining named, callable, conditional, indexed, mapped, imported, and
  // recursive references are not portable generated contract types.
  return 'unknown';
};

const printedPropertyTypes = new WeakMap<Checker, Map<string, string>>();

const printRootPropertyType = async (
  checker: Checker,
  type: Type,
  excludeUndefined: boolean
): Promise<string> => {
  let cache = printedPropertyTypes.get(checker);

  if (!cache) {
    cache = new Map();
    printedPropertyTypes.set(checker, cache);
  }
  const key = `${type.id}:${excludeUndefined ? 1 : 0}`;
  const cached = cache.get(key);

  if (cached) return cached;
  try {
    const printed = await printNamedType(
      checker,
      type,
      new Set<number>(),
      excludeUndefined
    );

    cache.set(key, printed);

    return printed;
  } catch (error) {
    cache.delete(key);
    throw error;
  }
};

const readTypePropertiesCache = new WeakMap<
  Checker,
  Map<string, Promise<NativeTypeProperties>>
>();

const readTypeProperties = async (
  checker: Checker,
  type: Type,
  propertyNames?: readonly string[]
): Promise<NativeTypeProperties> => {
  if (propertyNames?.length === 0) return Object.freeze({});
  let cache = readTypePropertiesCache.get(checker);

  if (!cache) {
    cache = new Map();
    readTypePropertiesCache.set(checker, cache);
  }
  const key = `${type.id}:${JSON.stringify(propertyNames ?? null)}`;
  const cached = cache.get(key);

  if (cached) return cached;
  const reading = (async () => {
    const propertyNameSet = propertyNames ? new Set(propertyNames) : undefined;
    const allSymbols = await checker.getPropertiesOfType(type);
    const symbols = allSymbols.filter(
      (symbol) => !propertyNameSet || propertyNameSet.has(symbol.name)
    );
    const types = await checker.getTypeOfSymbol(symbols);
    const entries = await Promise.all(
      symbols.map(async (symbol, index) => {
        const optional = (symbol.flags & SymbolFlags.Optional) !== 0;
        const value = types[index];
        let printed = 'unknown';

        try {
          if (value) {
            printed = await printRootPropertyType(checker, value, optional);
          }
        } catch (error) {
          throw new Error(
            `Cannot materialize schema property "${symbol.name}": ${
              error instanceof Error ? error.message : String(error)
            }`,
            { cause: error }
          );
        }

        return [
          symbol.name,
          Object.freeze({ optional, type: printed }),
        ] as const;
      })
    );

    return Object.freeze(Object.fromEntries(entries));
  })();

  cache.set(key, reading);
  try {
    return await reading;
  } catch (error) {
    cache.delete(key);
    throw error;
  }
};

const projectForHelper = async (
  snapshot: Snapshot,
  helperPath: string,
  configPath: string | undefined
) =>
  (configPath ? snapshot.getProject(configPath) : undefined) ??
  (await snapshot.getDefaultProjectForFile(helperPath));

export class NativeTypeScriptSession {
  readonly #api: API;
  readonly #cwd: string;
  readonly #helperPathByEntry = new Map<string, string>();
  readonly #virtualConfigPathByConfig = new Map<string, string>();
  #virtualFiles = new Map<string, string>();
  #snapshot: Snapshot | undefined;

  constructor(cwd: string) {
    this.#cwd = resolve(cwd);
    this.#api = new API({
      cwd: this.#cwd,
      fs: {
        fileExists: (path) =>
          this.#virtualFiles.has(resolve(path)) ? true : undefined,
        readFile: (path) => this.#virtualFiles.get(resolve(path)),
      },
    });
  }

  discardHelpers(paths: readonly string[]) {
    paths.forEach((path) => {
      const resolvedPath = resolve(path);

      this.#virtualFiles.delete(resolvedPath);
    });
  }

  #virtualConfigPath(configPath: string) {
    const existing = this.#virtualConfigPathByConfig.get(configPath);

    if (existing) return existing;
    const path = join(
      dirname(configPath),
      `__editor_schema_${process.pid}_${randomUUID()}.tsconfig.json`
    );

    this.#virtualConfigPathByConfig.set(configPath, path);

    return path;
  }

  helperPath(entryPath: string) {
    const resolvedEntryPath = resolve(entryPath);
    const existing = this.#helperPathByEntry.get(resolvedEntryPath);

    if (existing) return existing;
    const path = join(
      dirname(resolvedEntryPath),
      `__editor_schema_${process.pid}_${randomUUID()}.ts`
    );

    this.#helperPathByEntry.set(resolvedEntryPath, path);

    return path;
  }

  async materialize(
    helpers: readonly NativeTypeHelper[]
  ): Promise<readonly NativeTypeMaterialization[]> {
    const configs = helpers.map(({ path }) => findEditorConfig(path));
    const helperPathsByConfig = new Map<string, string[]>();

    helpers.forEach(({ path }, index) => {
      const configPath = configs[index];

      if (!configPath) return;
      helperPathsByConfig.set(configPath, [
        ...(helperPathsByConfig.get(configPath) ?? []),
        resolve(path),
      ]);
    });
    const virtualConfigs = await Promise.all(
      [...helperPathsByConfig].map(async ([configPath, helperPaths]) => {
        const { fileNames } = await this.#api.parseConfigFile(configPath);
        const declarationFiles = fileNames
          .filter((fileName) => /\.d\.[cm]?ts$/iu.test(fileName))
          .map((fileName) => resolve(fileName));

        return [
          this.#virtualConfigPath(configPath),
          JSON.stringify({
            extends: configPath,
            files: [...new Set([...declarationFiles, ...helperPaths])],
            include: [],
          }),
        ] as const;
      })
    );
    const virtualFiles = new Map([
      ...helpers.map(({ path, source }) => [resolve(path), source] as const),
      ...virtualConfigs,
    ]);
    const createdFiles = [...virtualFiles.keys()].filter(
      (path) => !this.#virtualFiles.has(path)
    );
    const deletedFiles = [...this.#virtualFiles.keys()].filter(
      (path) => !virtualFiles.has(path)
    );
    const changedFiles = [...virtualFiles].flatMap(([path, source]) =>
      this.#virtualFiles.get(path) !== source && this.#virtualFiles.has(path)
        ? [path]
        : []
    );
    const looseHelpers = helpers.flatMap(({ path }, index) =>
      configs[index] ? [] : [path]
    );
    const previousSnapshot = this.#snapshot;
    const previousVirtualFiles = this.#virtualFiles;
    let nextSnapshot: Snapshot;

    this.#virtualFiles = virtualFiles;
    try {
      nextSnapshot = await this.#api.updateSnapshot({
        ...(changedFiles.length > 0 ||
        createdFiles.length > 0 ||
        deletedFiles.length > 0
          ? {
              fileChanges: {
                ...(changedFiles.length > 0 ? { changed: changedFiles } : {}),
                ...(createdFiles.length > 0 ? { created: createdFiles } : {}),
                ...(deletedFiles.length > 0 ? { deleted: deletedFiles } : {}),
              },
            }
          : {}),
        // Opening a helper through openFiles runs tsgo's default-project
        // search, which climbs ancestor tsconfigs until one contains the file,
        // so a repo-root config with include **/* loads the whole workspace.
        // https://github.com/microsoft/typescript-go/blob/main/internal/project/projectcollectionbuilder.go (findOrCreateDefaultConfiguredProjectWorker)
        ...(looseHelpers.length > 0 ? { openFiles: looseHelpers } : {}),
        openProjects: virtualConfigs.map(([path]) => path),
      });
    } catch (error) {
      this.#virtualFiles = previousVirtualFiles;

      throw error;
    }

    this.#snapshot = nextSnapshot;
    if (previousSnapshot) await previousSnapshot.dispose();

    const projects = new Map<
      string,
      Awaited<ReturnType<typeof projectForHelper>>
    >();
    const projectEntries: Array<{
      helper: NativeTypeHelper;
      project: NonNullable<Awaited<ReturnType<typeof projectForHelper>>>;
      projectKey: string;
    }> = [];

    for (const [helperIndex, helper] of helpers.entries()) {
      const configPath = configs[helperIndex];
      const projectKey = configPath ?? helper.path;
      let project = projects.get(projectKey);

      if (!projects.has(projectKey)) {
        project = await projectForHelper(
          nextSnapshot,
          helper.path,
          configPath && this.#virtualConfigPath(configPath)
        );
        projects.set(projectKey, project);
      }

      if (!project) {
        throw new Error(
          `Plate could not open a TypeScript project for "${helper.path}".`
        );
      }
      projectEntries.push({ helper, project, projectKey });
    }
    const configDiagnosticsByProject = new Map<
      string,
      Promise<readonly Diagnostic[]>
    >();
    const results = await Promise.all(
      projectEntries.map(async ({ helper, project, projectKey }) => {
        let configDiagnostics = configDiagnosticsByProject.get(projectKey);

        if (!configDiagnostics) {
          configDiagnostics = project.program.getConfigFileParsingDiagnostics();
          configDiagnosticsByProject.set(projectKey, configDiagnostics);
        }
        const [config, syntactic, semantic, types] = await Promise.all([
          configDiagnostics,
          project.program.getSyntacticDiagnostics(helper.path),
          project.program.getSemanticDiagnostics(helper.path),
          project.checker.getTypeAtPosition(
            helper.path,
            helper.aliases.map(({ position }) => position)
          ),
        ]);
        const diagnostics = [...config, ...syntactic, ...semantic];

        if (diagnostics.length > 0) {
          throw new Error(
            formatDiagnostics(diagnostics, this.#cwd, virtualFiles)
          );
        }
        const propertyEntries = await Promise.all(
          helper.aliases.map(async (alias, index) => {
            const type = types[index];

            if (!type) {
              throw new Error(
                `Missing generated type helper for "${alias.name}".`
              );
            }
            if (type.isErrorType()) {
              throw new Error(
                `Cannot resolve generated type helper "${alias.name}" in ${projectKey}: ${await project.checker.typeToString(type)}`
              );
            }

            try {
              return [
                alias.name,
                await readTypeProperties(
                  project.checker,
                  type,
                  alias.propertyNames
                ),
              ] as const;
            } catch (error) {
              throw new Error(
                `Cannot materialize schema property "${alias.name}": ${
                  error instanceof Error ? error.message : String(error)
                }`,
                { cause: error }
              );
            }
          })
        );
        return Object.freeze({
          properties: Object.freeze(Object.fromEntries(propertyEntries)),
        });
      })
    );

    return Object.freeze(results);
  }

  async close() {
    try {
      if (this.#snapshot) await this.#snapshot.dispose();
    } finally {
      this.#snapshot = undefined;
      try {
        this.#helperPathByEntry.clear();
        this.#virtualConfigPathByConfig.clear();
        this.#virtualFiles.clear();
      } finally {
        await this.#api.close();
      }
    }
  }
}
