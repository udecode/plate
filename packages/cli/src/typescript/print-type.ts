import { isTupleTypeNode, isTypeOperatorNode } from 'typescript/unstable/ast';
import {
  type Checker,
  ElementFlags,
  NodeBuilderFlags,
  SignatureKind,
  SymbolFlags,
  type Type,
  TypeFlags,
} from 'typescript/unstable/async';

import {
  escapeTemplateLiteralText,
  mergeTypeStrings,
  propertyName,
} from '../shared/type-format';
import {
  MAX_PRINT_DEPTH,
  parenthesizeTypeAtom,
  printTypeNode,
} from './print-type-node';

export type NativeTypeProperties = Readonly<
  Record<
    string,
    Readonly<{
      optional: boolean;
      type: string;
    }>
  >
>;

const EMPTY_SEEN: ReadonlySet<number> = new Set();
const LIB_DTS_PATH_PATTERN = /(^|[\\/])lib(?:\.[^\\/]+)?\.d\.ts$/;
const MAY_HAVE_SIGNATURES = TypeFlags.Object | TypeFlags.Intersection;
const PLATE_PACKAGE_PATH_PATTERN =
  /(?:^|[\\/])(?:plitejs|platejs)[\\/](?:src|dist)[\\/]/;
const STRING_MAPPING_INTRINSICS = new Set([
  'Capitalize',
  'Lowercase',
  'Uncapitalize',
  'Uppercase',
]);

const printedNamedTypes = new WeakMap<Checker, Map<string, string>>();
const readTypePropertiesCache = new WeakMap<
  Checker,
  Map<string, Promise<NativeTypeProperties>>
>();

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

const isEditorJsonValueAlias = (
  aliasSymbol: Awaited<ReturnType<Type['getAliasSymbol']>>
): boolean =>
  Boolean(
    aliasSymbol?.name === 'EditorJsonValue' &&
    aliasSymbol.declarations.some((declaration) =>
      PLATE_PACKAGE_PATH_PATTERN.test(declaration.path)
    )
  );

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

export const printNamedType = async (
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

  if (cached !== undefined) return cached;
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

        if (values.length === 0) return 'undefined';
        const printedUnion = mergeTypeStrings(values);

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
            const innerPrinted = await printNamedType(
              checker,
              item,
              nextSeen,
              Boolean(flag & ElementFlags.Optional),
              nextDepth
            );

            if (flag & ElementFlags.Rest) {
              return `...${parenthesizeTypeAtom(innerPrinted)}[]`;
            }
            if (flag & ElementFlags.Variadic) {
              return `...${innerPrinted}`;
            }

            return flag & ElementFlags.Optional
              ? `${parenthesizeTypeAtom(innerPrinted)}?`
              : innerPrinted;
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
          return printTypeNode(
            checker,
            tupleNode,
            nextSeen,
            printNamedType,
            false,
            nextDepth
          );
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
          value && (value.flags & MAY_HAVE_SIGNATURES) !== 0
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

export const readTypeProperties = async (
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
            printed = await printNamedType(
              checker,
              value,
              EMPTY_SEEN,
              optional
            );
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
