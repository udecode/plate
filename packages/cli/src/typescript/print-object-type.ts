import {
  type Checker,
  SignatureKind,
  SymbolFlags,
  type Type,
  TypeFlags,
} from 'typescript/async';

import { propertyName } from '../shared/type-format';

const LIB_DTS_PATH_PATTERN = /(^|[\\/])lib(?:\.[^\\/]+)?\.d\.ts$/;
const MAY_HAVE_SIGNATURES = TypeFlags.Object | TypeFlags.Intersection;

type PrintNestedType = (
  checker: Checker,
  type: Type,
  seen: ReadonlySet<number>,
  excludeUndefined?: boolean,
  depth?: number
) => Promise<string>;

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

export const printObjectType = async (
  checker: Checker,
  type: Type,
  nextSeen: ReadonlySet<number>,
  nextDepth: number,
  printNested: PrintNestedType
): Promise<string> => {
  const symbol = await type.getSymbol();

  if (isLibHostSymbol(symbol)) {
    return 'Json';
  }
  if (await hasCallableOrConstructableSignature(checker, type)) {
    return 'Json';
  }
  const [symbols, indexInfos] = await Promise.all([
    checker.getPropertiesOfType(type),
    checker.getIndexInfosOfType(type),
  ]);

  if (symbols.some((property) => (property.flags & SymbolFlags.Method) !== 0)) {
    return 'Json';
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
    return 'Json';
  }
  const [fields, indexFields] = await Promise.all([
    Promise.all(
      symbols.map(async (property, index) => {
        const optional = (property.flags & SymbolFlags.Optional) !== 0;
        const value = types[index];

        return `readonly ${propertyName(property.name)}${optional ? '?' : ''}: ${
          value
            ? await printNested(checker, value, nextSeen, optional, nextDepth)
            : 'Json'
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
              : await printNested(
                  checker,
                  index.keyType,
                  nextSeen,
                  false,
                  nextDepth
                );

        if (innerKey === 'unknown' || innerKey === 'Json') return undefined;

        return `readonly [key: ${innerKey}]: ${await printNested(
          checker,
          index.valueType,
          nextSeen,
          false,
          nextDepth
        )};`;
      })
    ),
  ]);

  if (indexFields.some((field) => field === undefined)) return 'Json';

  return `{ ${[...fields, ...indexFields].join(' ')} }`;
};
