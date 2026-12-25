import path from 'node:path';

import { lineIdentity } from '../finding-baseline.mjs';
import {
  CALLBACK,
  combine,
  CONDITIONAL,
  CREATION_NAMES,
  HOOK_NAME,
  isCallable,
  OPTIONAL,
  PLAIN_USE,
  union,
} from './ast-analyzer.mjs';

const resolveAlias = (ts, checker, symbol) =>
  symbol && symbol.flags & ts.SymbolFlags.Alias
    ? checker.getAliasedSymbol(symbol)
    : symbol;

const aliasDeclarationOf = (ts, checker, typeName) =>
  resolveAlias(
    ts,
    checker,
    checker.getSymbolAtLocation(typeName)
  )?.declarations?.find(ts.isTypeAliasDeclaration);

const createOccurrenceFinder = (ts, checker) => {
  const aliasParameterContexts = new Map();

  const occurrences = (target, node, context) => {
    if (!node) return new Set();

    if (ts.isTypeReferenceNode(node)) {
      if (checker.getSymbolAtLocation(node.typeName) === target) {
        return new Set([context]);
      }

      const typeArguments = node.typeArguments ?? [];
      const alias =
        typeArguments.length > 0 &&
        aliasDeclarationOf(ts, checker, node.typeName);

      return union(
        ...typeArguments.map((argument, index) => {
          const inner = occurrences(target, argument, 0);
          if (inner.size === 0) return inner;

          const parameter = alias && alias.typeParameters?.[index];
          const uses = parameter
            ? contextsOfAliasParameter(alias, parameter)
            : PLAIN_USE;

          return combine(combine(new Set([context]), uses), inner);
        })
      );
    }
    if (isCallable(ts, node)) {
      return union(
        ...node.parameters.map((parameter) =>
          occurrences(target, parameter.type, context | CALLBACK)
        ),
        occurrences(target, node.type, context)
      );
    }
    if (ts.isConditionalTypeNode(node)) {
      return union(
        occurrences(target, node.checkType, context | CONDITIONAL),
        occurrences(target, node.extendsType, context | CONDITIONAL),
        occurrences(target, node.trueType, context),
        occurrences(target, node.falseType, context)
      );
    }
    if (ts.isPropertySignature(node)) {
      return occurrences(
        target,
        node.type,
        node.questionToken ? context | OPTIONAL : context
      );
    }

    const found = [];
    ts.forEachChild(node, (child) => {
      found.push(occurrences(target, child, context));
    });
    return union(...found);
  };

  const contextsOfAliasParameter = (alias, parameter) => {
    if (!aliasParameterContexts.has(parameter)) {
      aliasParameterContexts.set(parameter, PLAIN_USE);
      aliasParameterContexts.set(
        parameter,
        occurrences(checker.getSymbolAtLocation(parameter.name), alias.type, 0)
      );
    }
    return aliasParameterContexts.get(parameter);
  };

  return (target, node, context = 0) => occurrences(target, node, context);
};

const reachesReturn = (ts, checker, find, signature, typeParameter) => {
  if (signature.type) {
    return (
      find(checker.getSymbolAtLocation(typeParameter.name), signature.type)
        .size > 0
    );
  }

  const resolved = checker.getSignatureFromDeclaration(signature);
  if (!resolved) return true;

  // Without NoTruncation, a long printed type drops its middle members.
  const printed = checker.typeToString(
    checker.getReturnTypeOfSignature(resolved),
    undefined,
    ts.TypeFormatFlags.NoTruncation
  );
  const name = typeParameter.name.text.replaceAll('$', '\\$');

  return new RegExp(`(?<![\\w$])${name}(?![\\w$])`, 'u').test(printed);
};

const judgeTypeParameter = (ts, checker, find, signature, typeParameter) => {
  const target = checker.getSymbolAtLocation(typeParameter.name);
  const masks = union(
    ...signature.parameters.map((parameter) =>
      find(
        target,
        parameter.type,
        parameter.questionToken || parameter.initializer ? OPTIONAL : 0
      )
    )
  );
  const inferable = [...masks].filter(
    (mask) => !(mask & (CALLBACK | CONDITIONAL))
  );

  if (inferable.length === 0) return 'no parameter supplies it';

  const reachesCallback = [...masks].some((mask) => mask & CALLBACK);

  if (
    inferable.every((mask) => mask & OPTIONAL) &&
    (reachesCallback ||
      reachesReturn(ts, checker, find, signature, typeParameter))
  ) {
    return 'only optional input supplies it, yet it reaches the result';
  }

  return null;
};

export function runTypeCheckerFallback({
  compilerOptions,
  exemptions,
  findings,
  judgedKeys,
  problems,
  repoRoot,
  rule,
  sources,
  stats,
  ts,
}) {
  const program = ts.createProgram(
    sources.map(({ source }) => source),
    { ...compilerOptions, noEmit: true }
  );
  const checker = program.getTypeChecker();
  const find = createOccurrenceFinder(ts, checker);

  for (const { source, specifier } of sources) {
    const sourceFile = program.getSourceFile(source);
    const moduleSymbol = sourceFile && checker.getSymbolAtLocation(sourceFile);
    const exported = moduleSymbol
      ? checker.getExportsOfModule(moduleSymbol)
      : [];

    if (exported.length === 0) {
      problems.push(`${specifier}: exports nothing`);
      continue;
    }

    for (const symbol of exported) {
      if (!HOOK_NAME.test(symbol.name) && !CREATION_NAMES.has(symbol.name)) {
        continue;
      }

      const resolved = resolveAlias(ts, checker, symbol);
      if (!(resolved.flags & ts.SymbolFlags.Value)) continue;
      stats.hooks += 1;

      // Overloads list only their call signatures, never the implementation.
      const signatures = checker.getTypeOfSymbol(resolved).getCallSignatures();
      if (signatures.length === 0) {
        problems.push(`${specifier}: ${symbol.name} has no call signature`);
        continue;
      }

      for (const declaration of signatures.map((signature) =>
        signature.getDeclaration()
      )) {
        stats.signatures += 1;
        const declarationFile = declaration.getSourceFile();
        const file = path.relative(repoRoot, declarationFile.fileName);

        for (const parameter of declaration.typeParameters ?? []) {
          const judgedKey = `${file}#${parameter.getStart()}`;
          if (judgedKeys.has(judgedKey)) continue;
          judgedKeys.add(judgedKey);
          stats.typeParameters += 1;

          const name = parameter.name.text;
          if (exemptions.has(`${file}#${symbol.name}#${name}`)) continue;

          const reason = judgeTypeParameter(
            ts,
            checker,
            find,
            declaration,
            parameter
          );
          if (!reason) continue;

          const line =
            declarationFile.getLineAndCharacterOfPosition(parameter.getStart())
              .line + 1;

          findings.push({
            file,
            identity: lineIdentity(declarationFile.text, line),
            line,
            name,
            reason,
            rule,
            symbol: symbol.name,
          });
        }
      }
    }
  }
}
