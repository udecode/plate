import { tryBarrel } from './workspace-reader.mjs';

export const HOOK_NAME = /^use[A-Z]/u;
export const CREATION_NAMES = new Set(['createEditor']);
export const isTargetHookName = (name) =>
  HOOK_NAME.test(name) || CREATION_NAMES.has(name);

export const NEEDS_TS = Symbol('NEEDS_TS');

const REEXPORT_HINT_RE =
  /\bexport\s+(?:type\s+)?(?:\*(?:\s+as\s+[\w$]+)?|\{[^}]*\})\s*from\s*['"]/u;
const HOOK_HINT_RE = /\b(?:use[A-Z]|createEditor\b)/u;
const ANY_EXPORT_HINT_RE =
  /\bexport\s+(?:default\b|declare\b|async\b|function\b|const\b|let\b|var\b|class\b|interface\b|type\b|enum\b|abstract\b|namespace\b|\*|\{\s*[A-Za-z_$])/u;

export function createExportResolvers({ getFileIndex, readText, resolveSpec }) {
  const resolveNamedTarget = (file, origName, seen = new Set()) => {
    const key = `${file}\0${origName}`;
    if (seen.has(key)) return null;
    seen.add(key);
    const barrel = tryBarrel(readText(file));
    if (barrel) {
      for (const d of barrel.direct) {
        if (d.name === origName) {
          return { file, isTypeOnly: d.isType, localName: origName };
        }
      }
      for (const re of barrel.reexports) {
        if (re.kind === 'named' && re.exported === origName) {
          if (re.isType) return { file, isTypeOnly: true, localName: origName };
          const target = resolveSpec(file, re.from, false);
          return target ? resolveNamedTarget(target, re.orig, seen) : NEEDS_TS;
        }
      }
      for (const re of barrel.reexports) {
        if (re.kind === 'star' && !re.isType) {
          const target = resolveSpec(file, re.from, false);
          if (!target) return NEEDS_TS;
          const found = resolveNamedTarget(target, origName, seen);
          if (found) return found;
        }
      }
      return null;
    }

    const idx = getFileIndex(file);
    const decl = idx.decls.get(origName);
    if (decl) {
      if (
        decl.functions.length ||
        decl.vars.length ||
        decl.otherValues.length
      ) {
        return { file, isTypeOnly: false, localName: origName };
      }
      if (decl.typeAliases.length || decl.otherTypes.length) {
        return { file, isTypeOnly: true, localName: origName };
      }
    }
    for (const lne of idx.localNamedExports) {
      if (lne.exported !== origName) continue;
      if (lne.isType) return { file, isTypeOnly: true, localName: lne.local };
      if (idx.decls.has(lne.local)) {
        return { file, isTypeOnly: false, localName: lne.local };
      }
      const imp = idx.imports.get(lne.local);
      if (imp && !imp.isNamespace && !imp.isDefault) {
        const target = resolveSpec(file, imp.from, true);
        return target ? resolveNamedTarget(target, imp.orig, seen) : NEEDS_TS;
      }
      return NEEDS_TS;
    }
    for (const re of idx.reexports) {
      if (re.kind === 'named' && re.exported === origName) {
        if (re.isType) return { file, isTypeOnly: true, localName: re.orig };
        const target = resolveSpec(file, re.from, true);
        return target ? resolveNamedTarget(target, re.orig, seen) : NEEDS_TS;
      }
    }
    for (const re of idx.reexports) {
      if (re.kind === 'star' && !re.isType) {
        const target = resolveSpec(file, re.from, false);
        if (!target) return NEEDS_TS;
        const found = resolveNamedTarget(target, origName, seen);
        if (found) return found;
      }
    }
    return null;
  };

  const collectEntrypointHooks = (entryFile) => {
    const hooks = new Map();
    let hasAnyExport = false;
    let needsTs = false;
    const visitedStar = new Set();

    const followReexports = (file, reexports, allowExternalNamed) => {
      for (const re of reexports) {
        if (re.kind === 'named') {
          hasAnyExport = true;
          if (!re.isType && isTargetHookName(re.exported)) {
            const target = resolveSpec(file, re.from, allowExternalNamed);
            if (!target) {
              needsTs = true;
              continue;
            }
            const resolved = resolveNamedTarget(target, re.orig);
            if (resolved === NEEDS_TS) needsTs = true;
            else if (resolved && !resolved.isTypeOnly) {
              hooks.set(re.exported, resolved);
            }
          }
        } else if (re.kind === 'star') {
          const target = resolveSpec(file, re.from, false);
          if (!target) {
            needsTs = true;
            continue;
          }
          if (!re.isType) walkStar(target);
          else hasAnyExport = true;
        }
      }
    };

    const walkStar = (file) => {
      if (visitedStar.has(file)) return;
      visitedStar.add(file);
      const text = readText(file);
      const barrel = tryBarrel(text);
      if (barrel) {
        if (barrel.direct.length > 0) hasAnyExport = true;
        for (const d of barrel.direct) {
          if (!d.isType && isTargetHookName(d.name)) needsTs = true;
        }
        followReexports(file, barrel.reexports, false);
        return;
      }
      if (!REEXPORT_HINT_RE.test(text) && !HOOK_HINT_RE.test(text)) {
        if (ANY_EXPORT_HINT_RE.test(text)) hasAnyExport = true;
        return;
      }
      const idx = getFileIndex(file);
      if (idx.hasAnyExport) hasAnyExport = true;
      for (const [name, decl] of idx.decls) {
        const exportedVal =
          decl.functions.some((x) => x.exported) ||
          decl.vars.some((x) => x.exported) ||
          decl.otherValues.some((x) => x.exported);
        if (exportedVal && isTargetHookName(name)) {
          hooks.set(name, { file, isTypeOnly: false, localName: name });
        }
      }
      for (const lne of idx.localNamedExports) {
        if (!lne.isType && isTargetHookName(lne.exported)) {
          const resolved = resolveNamedTarget(file, lne.exported);
          if (resolved === NEEDS_TS) needsTs = true;
          else if (resolved && !resolved.isTypeOnly) {
            hooks.set(lne.exported, resolved);
          }
        }
      }
      followReexports(file, idx.reexports, true);
    };

    walkStar(entryFile);
    return { hasAnyExport, hooks, needsTs };
  };

  const resolveExportedType = (file, origName, seen) => {
    const key = `exp:${file}\0${origName}`;
    if (seen.has(key)) return null;
    seen.add(key);
    const barrel = tryBarrel(readText(file));
    const reexports = barrel ? barrel.reexports : getFileIndex(file).reexports;
    if (!barrel) {
      const idx = getFileIndex(file);
      const decl = idx.decls.get(origName);
      if (decl?.typeAliases.length) {
        return { alias: decl.typeAliases[0].node, file };
      }
      if (decl?.otherTypes.length || decl?.otherValues.length) return null;
      for (const lne of idx.localNamedExports) {
        if (lne.exported !== origName) continue;
        const localDecl = idx.decls.get(lne.local);
        if (localDecl?.typeAliases.length) {
          return { alias: localDecl.typeAliases[0].node, file };
        }
        if (localDecl?.otherTypes.length || localDecl?.otherValues.length) {
          return null;
        }
        const imp = idx.imports.get(lne.local);
        if (imp && !imp.isNamespace && !imp.isDefault) {
          const target = resolveSpec(file, imp.from, true);
          return target
            ? resolveExportedType(target, imp.orig, seen)
            : NEEDS_TS;
        }
        return NEEDS_TS;
      }
    }
    for (const re of reexports) {
      if (re.kind === 'named' && re.exported === origName) {
        const target = resolveSpec(file, re.from, true);
        return target ? resolveExportedType(target, re.orig, seen) : NEEDS_TS;
      }
    }
    for (const re of reexports) {
      if (re.kind === 'star') {
        const target = resolveSpec(file, re.from, true);
        if (!target) return NEEDS_TS;
        const found = resolveExportedType(target, origName, seen);
        if (found !== undefined) return found;
      }
    }
    return undefined;
  };

  return { collectEntrypointHooks, resolveExportedType };
}
