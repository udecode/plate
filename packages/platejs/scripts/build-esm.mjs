import { globSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';

import ts from 'typescript5';

import { checkInitializers } from './build-initializers.mjs';

// These implementations ship with Plate. None is a consumer dependency.
const vendor = new Set(['diff-match-patch-ts', 'remark-gfm', 'remark-math']);

function specifier(from, to) {
  const path = relative(dirname(from), to).replaceAll('\\', '/');
  return path.startsWith('.') ? path : `./${path}`;
}

function moduleReferences(file) {
  const references = [];
  function visit(node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier) references.push(node.moduleSpecifier);
      return;
    }
    if (ts.isCallExpression(node)) {
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        if (!ts.isStringLiteralLike(node.arguments[0])) {
          throw new Error(`Nonliteral dynamic import in ${file.fileName}`);
        }
        references.push(node.arguments[0]);
      } else if (
        ts.isIdentifier(node.expression) &&
        node.expression.text === 'require'
      ) {
        throw new Error(`Unexpected require in ${file.fileName}`);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  return references;
}

export async function buildEsm(esbuild, src, dist, entries, pkg, headless) {
  const outdir = resolve(dist, 'esm');
  const options = {
    absWorkingDir: dirname(src),
    format: 'esm',
    jsx: 'automatic',
    logLevel: 'error',
    minifyIdentifiers: false,
    minifySyntax: true,
    minifyWhitespace: false,
    platform: 'neutral',
    target: 'es2022',
  };
  const external = new Set([
    ...Object.keys(pkg.dependencies),
    ...Object.keys(pkg.peerDependencies),
    ...Object.keys(pkg.optionalDependencies ?? {}),
  ]);
  const { outputFiles } = await esbuild.build({
    ...options,
    bundle: false,
    entryPoints: globSync('**/*.{ts,tsx}', { cwd: src })
      .filter(
        (name) =>
          !/(?:\.d|\.spec|\.test|-contract)\.tsx?$|__tests__\//u.test(name)
      )
      .map((name) => resolve(src, name)),
    outbase: src,
    outdir,
    write: false,
  });
  const files = new Map(outputFiles.map((file) => [file.path, file]));
  const roots = new Map();
  for (const [name, source] of Object.entries(entries)) {
    const target = resolve(
      outdir,
      relative(src, source).replace(/\.tsx?$/u, '.js')
    );
    const wrapper = resolve(dist, `${name}.js`);
    if (!files.has(target)) {
      throw new Error(`Missing implementation for ${name}`);
    }
    const directive = files.get(target).text.startsWith('"use client";')
      ? '"use client";\n'
      : '';
    mkdirSync(dirname(wrapper), { recursive: true });
    writeFileSync(
      wrapper,
      `${directive}export * from '${specifier(wrapper, target)}';\n`
    );
    roots.set(wrapper, target);
  }

  const graph = new Map();
  const pending = new Set(roots.values());
  const vendors = new Set();
  for (const path of pending) {
    const code = files.get(path).text;
    const file = ts.createSourceFile(
      relative(outdir, path),
      code,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.JS
    );
    const edits = checkInitializers(file);
    const edges = [];
    graph.set(path, edges);
    for (const ref of moduleReferences(file)) {
      const name = ref.text;
      const fail = () => {
        throw new Error(
          `Unresolved or forbidden import "${name}" in ${file.fileName}`
        );
      };
      let replacement;
      if (/\.(?:css|eot|otf|svg|ttf|woff2?)$/u.test(name)) fail();
      if (name.startsWith('.')) {
        const base = resolve(dirname(path), name.replace(/\.tsx?$/u, '.js'));
        const target = [base, `${base}.js`, resolve(base, 'index.js')].find(
          (candidate) => files.has(candidate)
        );
        if (!target) fail();
        pending.add(target);
        edges.push(target);
        replacement = specifier(path, target);
      } else if (name.startsWith('#')) {
        replacement = name.replace(/-source$/u, '');
        const conditions = pkg.imports[replacement];
        if (!conditions) fail();
        for (const [condition, dest] of Object.entries(conditions)) {
          if (condition === 'types') continue;
          const target = roots.get(
            resolve(dist, dest.replace(/^\.\/dist\//u, ''))
          );
          if (!target) fail();
          edges.push(target);
        }
      } else if (vendor.has(name)) {
        const target = resolve(dist, 'vendor', `${name}.js`);
        vendors.add(name);
        edges.push(target);
        replacement = specifier(path, target);
      } else {
        const dep = name
          .split('/')
          .slice(0, name.startsWith('@') ? 2 : 1)
          .join('/');
        if (
          dep === 'plitejs' ||
          (!name.startsWith('node:') && !external.has(dep))
        ) {
          fail();
        }
        edges.push(name);
      }
      if (replacement && replacement !== name) {
        edits.push({
          start: ref.getStart(),
          end: ref.end,
          text: JSON.stringify(replacement),
        });
      }
    }
    let offset = 0;
    let output = '';
    for (const { start, end, text } of edits.sort(
      (a, b) => a.start - b.start
    )) {
      output += code.slice(offset, start) + text;
      offset = end;
    }
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, output + code.slice(offset));
  }

  if (vendors.size) {
    const { metafile } = await esbuild.build({
      ...options,
      bundle: true,
      entryPoints: [...vendors],
      external: ['node:*', ...external],
      mainFields: ['module', 'main'],
      metafile: true,
      outdir: resolve(dist, 'vendor'),
      splitting: true,
    });
    for (const [path, { imports }] of Object.entries(metafile.outputs)) {
      graph.set(
        resolve(dirname(src), path),
        imports.map((entry) =>
          entry.external ? entry.path : resolve(dirname(src), entry.path)
        )
      );
    }
  }

  for (const name of headless) {
    const root = roots.get(resolve(dist, `${name}.js`));
    if (!root) throw new Error(`Missing headless entry ${name}`);
    const visited = new Set([root]);
    for (const path of visited) {
      if (!graph.has(path)) throw new Error(`Missing emitted module ${path}`);
      for (const dep of graph.get(path)) {
        if (/^react(?:$|\/|-)/u.test(dep)) {
          throw new Error(
            `Built ${name} transitively imports React in ${relative(dist, path)}`
          );
        }
        if (dep.startsWith(dist)) visited.add(dep);
      }
    }
  }
  return pending.size;
}
