import { existsSync } from 'node:fs';
import path from 'node:path';

import { lineIdentity } from '../finding-baseline.mjs';
import {
  createExportResolvers,
  CREATION_NAMES,
  HOOK_NAME,
  isTargetHookName,
  NEEDS_TS,
} from './export-resolver.mjs';
import { createWorkspaceReader } from './workspace-reader.mjs';

export { CREATION_NAMES, HOOK_NAME, isTargetHookName };

// The caller's input cannot infer an occurrence inside a callback's own
// parameter list or in a conditional type's check or extends clause.
export const CALLBACK = 1;
export const CONDITIONAL = 2;
export const OPTIONAL = 4;
export const PLAIN_USE = new Set([0]);
const EMPTY_USE = new Set();

export const combine = (outer, inner) => {
  const masks = new Set();
  for (const a of outer) for (const b of inner) masks.add(a | b);
  return masks;
};

export const union = (...sets) => {
  const out = new Set();
  for (const set of sets) for (const value of set) out.add(value);
  return out;
};

export const isCallable = (ts, node) =>
  ts.isFunctionTypeNode(node) ||
  ts.isConstructorTypeNode(node) ||
  ts.isMethodSignature(node) ||
  ts.isCallSignatureDeclaration(node) ||
  ts.isConstructSignatureDeclaration(node);

const STDLIB_PLAIN_GENERICS = new Set([
  'Array',
  'AsyncIterable',
  'AsyncIterableIterator',
  'Iterable',
  'IterableIterator',
  'Map',
  'NonNullable',
  'Partial',
  'Pick',
  'Promise',
  'PromiseLike',
  'Readonly',
  'ReadonlyArray',
  'ReadonlyMap',
  'ReadonlySet',
  'Record',
  'Required',
  'Set',
  'WeakMap',
  'WeakSet',
]);

const STDLIB_ALIAS_CONTEXTS = new Map([
  ['Exclude', [new Set([0, CONDITIONAL]), new Set([CONDITIONAL])]],
  ['Extract', [new Set([0, CONDITIONAL]), new Set([CONDITIONAL])]],
  ['NoInfer', [EMPTY_USE]],
  ['Omit', [new Set([0, CONDITIONAL]), new Set([CONDITIONAL])]],
]);

export function analyzeHookGenericsFast({
  compilerOptions,
  entrypoints,
  exemptions,
  repoRoot,
  rule,
  ts,
}) {
  const reader = createWorkspaceReader({ compilerOptions, repoRoot, ts });
  const { getFileIndex, getSourceFile, resolveSpec } = reader;
  const { collectEntrypointHooks, resolveExportedType } =
    createExportResolvers(reader);

  const resolveTypeAlias = (file, typeNameNode, seen = new Set()) => {
    if (!ts.isIdentifier(typeNameNode)) return NEEDS_TS;
    const name = typeNameNode.text;
    const key = `${file}\0${name}`;
    if (seen.has(key)) return null;
    seen.add(key);
    const idx = getFileIndex(file);
    const decl = idx.decls.get(name);
    if (decl?.typeAliases.length) {
      return { alias: decl.typeAliases[0].node, file };
    }
    if (decl?.otherTypes.length || decl?.otherValues.length) return null;
    const imp = idx.imports.get(name);
    if (imp) {
      if (imp.isNamespace || imp.isDefault) return NEEDS_TS;
      const target = resolveSpec(file, imp.from, true);
      return target ? resolveExportedType(target, imp.orig, seen) : NEEDS_TS;
    }
    if (STDLIB_ALIAS_CONTEXTS.has(name)) {
      return { stdlibContexts: STDLIB_ALIAS_CONTEXTS.get(name) };
    }
    return STDLIB_PLAIN_GENERICS.has(name) ? null : NEEDS_TS;
  };

  const aliasParamContexts = new Map();
  const findOccurrencesAst = (file, targetName, node, context = 0) => {
    if (!node) return new Set();
    if (ts.isTypeReferenceNode(node)) {
      if (ts.isIdentifier(node.typeName) && node.typeName.text === targetName) {
        return new Set([context]);
      }
      const typeArguments = node.typeArguments ?? [];
      if (typeArguments.length === 0) return new Set();
      let resolvedAlias;
      const parts = [];
      for (let index = 0; index < typeArguments.length; index += 1) {
        const inner = findOccurrencesAst(
          file,
          targetName,
          typeArguments[index],
          0
        );
        if (inner === NEEDS_TS) return NEEDS_TS;
        if (inner.size === 0) continue;
        if (resolvedAlias === undefined) {
          resolvedAlias = resolveTypeAlias(file, node.typeName);
          if (resolvedAlias === NEEDS_TS || resolvedAlias === undefined) {
            return NEEDS_TS;
          }
        }
        let uses = PLAIN_USE;
        if (resolvedAlias?.stdlibContexts) {
          uses = resolvedAlias.stdlibContexts[index] ?? PLAIN_USE;
        } else if (resolvedAlias?.alias) {
          const parameter = resolvedAlias.alias.typeParameters?.[index];
          if (parameter) {
            if (!aliasParamContexts.has(parameter)) {
              aliasParamContexts.set(parameter, PLAIN_USE);
              const computed = findOccurrencesAst(
                resolvedAlias.file,
                parameter.name.text,
                resolvedAlias.alias.type,
                0
              );
              if (computed === NEEDS_TS) {
                aliasParamContexts.delete(parameter);
                return NEEDS_TS;
              }
              aliasParamContexts.set(parameter, computed);
            }
            uses = aliasParamContexts.get(parameter);
          }
        }
        parts.push(combine(combine(new Set([context]), uses), inner));
      }
      return union(...parts);
    }
    if (isCallable(ts, node)) {
      if (node.typeParameters?.some((tp) => tp.name.text === targetName)) {
        return new Set();
      }
      const parts = [];
      for (const p of node.parameters) {
        const found = findOccurrencesAst(
          file,
          targetName,
          p.type,
          context | CALLBACK
        );
        if (found === NEEDS_TS) return NEEDS_TS;
        parts.push(found);
      }
      const ret = findOccurrencesAst(file, targetName, node.type, context);
      if (ret === NEEDS_TS) return NEEDS_TS;
      parts.push(ret);
      return union(...parts);
    }
    if (ts.isConditionalTypeNode(node)) {
      let hasShadowInfer = false;
      const checkInfer = (child) => {
        if (
          ts.isInferTypeNode(child) &&
          child.typeParameter.name.text === targetName
        ) {
          hasShadowInfer = true;
        } else {
          ts.forEachChild(child, checkInfer);
        }
      };
      checkInfer(node.extendsType);
      if (hasShadowInfer) return NEEDS_TS;
      const r1 = findOccurrencesAst(
        file,
        targetName,
        node.checkType,
        context | CONDITIONAL
      );
      const r2 = findOccurrencesAst(
        file,
        targetName,
        node.extendsType,
        context | CONDITIONAL
      );
      const r3 = findOccurrencesAst(file, targetName, node.trueType, context);
      const r4 = findOccurrencesAst(file, targetName, node.falseType, context);
      return r1 === NEEDS_TS ||
        r2 === NEEDS_TS ||
        r3 === NEEDS_TS ||
        r4 === NEEDS_TS
        ? NEEDS_TS
        : union(r1, r2, r3, r4);
    }
    if (ts.isPropertySignature(node)) {
      return findOccurrencesAst(
        file,
        targetName,
        node.type,
        node.questionToken ? context | OPTIONAL : context
      );
    }
    let abort = false;
    const parts = [];
    ts.forEachChild(node, (child) => {
      if (abort) return;
      const found = findOccurrencesAst(file, targetName, child, context);
      if (found === NEEDS_TS) abort = true;
      else if (found.size > 0) parts.push(found);
    });
    return abort ? NEEDS_TS : union(...parts);
  };

  const getCallableSignatures = (file, localName, seen = new Set()) => {
    const key = `call:${file}\0${localName}`;
    if (seen.has(key)) return NEEDS_TS;
    seen.add(key);
    const idx = getFileIndex(file);
    const decl = idx.decls.get(localName);
    if (!decl || decl.otherValues.length > 0) return NEEDS_TS;
    if (decl.functions.length > 0 && decl.vars.length === 0) {
      const overloads = decl.functions
        .filter((f) => !f.node.body)
        .map((f) => f.node);
      return (
        overloads.length > 0 ? overloads : decl.functions.map((f) => f.node)
      ).map((node) => ({ file, node }));
    }
    if (decl.vars.length === 1 && decl.functions.length === 0) {
      const varDecl = decl.vars[0].node;
      if (varDecl.type) {
        return ts.isFunctionTypeNode(varDecl.type)
          ? [{ file, node: varDecl.type }]
          : NEEDS_TS;
      }
      const init = varDecl.initializer;
      if (!init) return NEEDS_TS;
      if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) {
        return [{ file, node: init }];
      }
      if (
        ts.isConditionalExpression(init) &&
        ts.isIdentifier(init.whenTrue) &&
        ts.isIdentifier(init.whenFalse)
      ) {
        const resolveBranch = (identName) => {
          const imp = idx.imports.get(identName);
          if (!imp || imp.isNamespace || imp.isDefault) return NEEDS_TS;
          const target = resolveSpec(file, imp.from, true);
          return target
            ? getCallableSignatures(target, imp.orig, seen)
            : NEEDS_TS;
        };
        const left = resolveBranch(init.whenTrue.text);
        const right = resolveBranch(init.whenFalse.text);
        if (
          left === NEEDS_TS ||
          right === NEEDS_TS ||
          left.length === 0 ||
          right.length === 0
        ) {
          return NEEDS_TS;
        }
        return [...left, ...right];
      }
    }
    return NEEDS_TS;
  };

  const problems = [];
  const findings = [];
  const fallbackEntrypoints = [];
  const judgedKeys = new Set();
  const stats = {
    entrypoints: 0,
    hooks: 0,
    signatures: 0,
    tsFallbacks: 0,
    typeParameters: 0,
  };

  for (const entrypoint of entrypoints) {
    const { source, specifier } = entrypoint;
    if (!source || !existsSync(source)) {
      problems.push(`${specifier}: no source file`);
      continue;
    }
    stats.entrypoints += 1;
    const { hasAnyExport, hooks, needsTs } = collectEntrypointHooks(source);
    if (needsTs || !hasAnyExport) {
      fallbackEntrypoints.push(entrypoint);
      stats.tsFallbacks += 1;
      continue;
    }

    const epFindings = [];
    const epJudged = [];
    let epNeedsTs = false;
    let epHooks = 0;
    let epSigs = 0;
    let epTypeParams = 0;

    for (const [symbolName, { file, localName }] of hooks) {
      epHooks += 1;
      const sigs = getCallableSignatures(file, localName);
      if (sigs === NEEDS_TS) {
        epNeedsTs = true;
        break;
      }
      for (const { file: sigFile, node: sig } of sigs) {
        epSigs += 1;
        const sf = getSourceFile(sigFile);
        const relFile = path.relative(repoRoot, sigFile);
        for (const parameter of sig.typeParameters ?? []) {
          const start = parameter.getStart(sf);
          const judgedKey = `${relFile}#${start}`;
          if (judgedKeys.has(judgedKey) || epJudged.includes(judgedKey)) {
            continue;
          }
          epJudged.push(judgedKey);
          epTypeParams += 1;
          const name = parameter.name.text;
          if (exemptions.has(`${relFile}#${symbolName}#${name}`)) continue;

          const masksList = [];
          for (const param of sig.parameters) {
            const found = findOccurrencesAst(
              sigFile,
              name,
              param.type,
              param.questionToken || param.initializer ? OPTIONAL : 0
            );
            if (found === NEEDS_TS) {
              epNeedsTs = true;
              break;
            }
            masksList.push(found);
          }
          if (epNeedsTs) break;

          const masks = union(...masksList);
          const inferable = [...masks].filter(
            (m) => !(m & (CALLBACK | CONDITIONAL))
          );
          let reason = null;
          if (inferable.length === 0) {
            reason = 'no parameter supplies it';
          } else if (inferable.every((m) => m & OPTIONAL)) {
            if ([...masks].some((m) => m & CALLBACK)) {
              reason =
                'only optional input supplies it, yet it reaches the result';
            } else if (sig.type) {
              const ret = findOccurrencesAst(sigFile, name, sig.type, 0);
              if (ret === NEEDS_TS) {
                epNeedsTs = true;
                break;
              }
              if (ret.size > 0) {
                reason =
                  'only optional input supplies it, yet it reaches the result';
              }
            } else {
              epNeedsTs = true;
              break;
            }
          }

          if (reason) {
            const line = sf.getLineAndCharacterOfPosition(start).line + 1;
            epFindings.push({
              file: relFile,
              identity: lineIdentity(sf.text, line),
              line,
              name,
              reason,
              rule,
              symbol: symbolName,
            });
          }
        }
        if (epNeedsTs) break;
      }
      if (epNeedsTs) break;
    }

    if (epNeedsTs) {
      fallbackEntrypoints.push(entrypoint);
      stats.tsFallbacks += 1;
      continue;
    }
    stats.hooks += epHooks;
    stats.signatures += epSigs;
    stats.typeParameters += epTypeParams;
    for (const key of epJudged) judgedKeys.add(key);
    findings.push(...epFindings);
  }

  return { fallbackEntrypoints, findings, judgedKeys, problems, stats };
}
