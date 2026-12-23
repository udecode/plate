#!/usr/bin/env node

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

import { parse } from '@babel/parser';

import {
  enforceBaseline,
  groupFindings,
  lineIdentity,
  readBaseline,
} from './finding-baseline.mjs';
import { privatePaths } from './private-files.mjs';

const repoRoot = resolve(import.meta.dirname, '../..');
const BASELINE = 'tooling/scripts/check-react-compiler-contract-baseline.json';
const RENDER_STATE_READ = 'render-state-read';
const COMPILER_BAILOUT = 'react-compiler-bailout';
const registryRoot = 'apps/www/src/registry/';
const copiedUiRoot = 'apps/www/src/registry/components/editor/';
const registryHooksRoot = 'apps/www/src/registry/hooks/';
const skippedManifestRoots = [
  'apps/www/public/',
  'docs/transplant/',
  // Isolated non-workspace @0no-co/react-tla harness intentionally pinning React 19.3.1 alongside workspace 19.2.8.
  'tooling/formal/',
];
const exactReactVersion = '19.2.8';
const TEST_FILE_RE =
  /(?:\.(?:spec|test)\.[cm]?[jt]sx?|-test-support\.[cm]?[jt]sx?)$/u;

let cachedCompilerRuntime = null;
const loadReactCompilerRuntime = () => {
  if (cachedCompilerRuntime) return cachedCompilerRuntime;
  const rootRequire = createRequire(resolve(repoRoot, 'package.json'));
  const platePkg = resolve(repoRoot, 'packages/platejs/package.json');
  const babelRequire = existsSync(platePkg)
    ? createRequire(platePkg)
    : rootRequire;
  const babel = babelRequire('@babel/core');
  const compiler = rootRequire('babel-plugin-react-compiler');
  const babelVersion = babel.version ?? 'unknown';
  const compilerVersion =
    rootRequire('babel-plugin-react-compiler/package.json').version ??
    'unknown';
  cachedCompilerRuntime = { babel, babelVersion, compiler, compilerVersion };
  return cachedCompilerRuntime;
};

const sha256 = (text) => createHash('sha256').update(text).digest('hex');

const resolveBailoutCachePath = () => {
  try {
    const common = execFileSync(
      'git',
      ['rev-parse', '--path-format=absolute', '--git-common-dir'],
      { cwd: repoRoot, encoding: 'utf-8' }
    ).trim();
    if (common) {
      return resolve(common, 'plate-cache/react-compiler-bailouts.json');
    }
  } catch {
    // Fall back to workspace node_modules cache outside git checkouts.
  }
  return resolve(
    repoRoot,
    'node_modules/.cache/plate-react-compiler-bailouts.json'
  );
};

const collectNoMemoLineRanges = (source, file) => {
  if (!source.includes('use no memo') && !source.includes('use no forget')) {
    return [];
  }
  const ast = parseReactSource(source, file);
  const ranges = [];
  if (
    ast.program?.directives?.some(
      (d) =>
        d.value?.value === 'use no memo' || d.value?.value === 'use no forget'
    )
  ) {
    return [[1, Number.POSITIVE_INFINITY]];
  }
  walk(ast, (node) => {
    const directives = node.body?.directives;
    if (
      Array.isArray(directives) &&
      directives.some(
        (d) =>
          d.value?.value === 'use no memo' || d.value?.value === 'use no forget'
      ) &&
      node.loc
    ) {
      ranges.push([node.loc.start.line, node.loc.end.line]);
    }
  });
  return ranges;
};

export function auditReactCompilerBailouts(source, file = 'fixture.tsx') {
  if (
    (!file.startsWith(copiedUiRoot) && !file.startsWith(registryHooksRoot)) ||
    TEST_FILE_RE.test(file)
  ) {
    return [];
  }
  const optOutRanges = collectNoMemoLineRanges(source, file);
  if (
    optOutRanges.some(
      ([start, end]) => start === 1 && end === Number.POSITIVE_INFINITY
    )
  ) {
    return [];
  }
  const { babel, compiler } = loadReactCompilerRuntime();
  const isTsx = file.endsWith('.tsx') || file.endsWith('.jsx');
  const issues = [];
  babel.transformSync(source, {
    ast: false,
    babelrc: false,
    code: false,
    configFile: false,
    filename: file,
    parserOpts: {
      plugins: isTsx
        ? [
            'decorators-legacy',
            'importAttributes',
            'jsx',
            ['typescript', { isTSX: true }],
          ]
        : ['decorators-legacy', 'importAttributes', 'typescript'],
      sourceType: 'module',
    },
    plugins: [
      [
        compiler,
        {
          logger: {
            logEvent(_filename, event) {
              if (
                event.kind !== 'CompileError' &&
                event.kind !== 'PipelineError'
              ) {
                return;
              }
              const loc = event.detail?.loc?.start ?? event.fnLoc?.start;
              const line = loc?.line ?? 1;
              if (
                optOutRanges.some(
                  ([start, end]) => line >= start && line <= end
                )
              ) {
                return;
              }
              const column = loc?.column === undefined ? 1 : loc.column + 1;
              const reason = String(
                event.detail?.reason ?? event.data ?? event.kind
              ).replaceAll(/\s+/gu, ' ');
              issues.push({
                column,
                file,
                identity: lineIdentity(source, line),
                line,
                reason: `React Compiler bailout: ${reason}`,
                rule: COMPILER_BAILOUT,
              });
            },
          },
          target: '19',
        },
      ],
    ],
  });
  return issues;
}

function auditCachedRegistryBailouts(registryFiles, { partial = false } = {}) {
  const targets = registryFiles.filter(
    (file) =>
      (file.startsWith(copiedUiRoot) || file.startsWith(registryHooksRoot)) &&
      !TEST_FILE_RE.test(file)
  );
  if (targets.length === 0) return [];
  const hidden = privatePaths(repoRoot, targets);
  const publicTargets = targets.filter((file) => !hidden.has(file));
  if (publicTargets.length === 0) return [];

  const { babelVersion, compilerVersion } = loadReactCompilerRuntime();
  const cachePath = resolveBailoutCachePath();
  let cache = { babelVersion, compilerVersion, files: {} };
  try {
    const raw = JSON.parse(readFileSync(cachePath, 'utf-8'));
    if (
      raw?.babelVersion === babelVersion &&
      raw?.compilerVersion === compilerVersion &&
      raw?.files &&
      typeof raw.files === 'object'
    ) {
      cache = raw;
    }
  } catch {
    // Cache miss or corrupt cache rebuilds cleanly below.
  }

  let dirty = false;
  const issues = [];
  const nextFiles = partial ? { ...cache.files } : {};
  for (const file of publicTargets) {
    const source = readFileSync(resolve(repoRoot, file), 'utf-8');
    const hash = sha256(source);
    const hit = cache.files[file];
    if (hit && hit.sha256 === hash && Array.isArray(hit.issues)) {
      nextFiles[file] = hit;
      issues.push(...hit.issues);
    } else {
      const fileIssues = auditReactCompilerBailouts(source, file);
      nextFiles[file] = { issues: fileIssues, sha256: hash };
      issues.push(...fileIssues);
      dirty = true;
    }
  }

  if (dirty) {
    try {
      mkdirSync(dirname(cachePath), { recursive: true });
      const tmp = `${cachePath}.${process.pid}.${Date.now()}.tmp`;
      writeFileSync(
        tmp,
        `${JSON.stringify({ babelVersion, compilerVersion, files: nextFiles })}\n`
      );
      renameSync(tmp, cachePath);
    } catch {
      // Cache persistence is best-effort; audit results remain authoritative.
    }
  }
  return issues;
}

const getMemberName = (node) => {
  if (
    node?.type !== 'MemberExpression' &&
    node?.type !== 'OptionalMemberExpression'
  ) {
    return undefined;
  }
  if (!node.computed && node.property.type === 'Identifier') {
    return node.property.name;
  }
  if (node.computed && node.property.type === 'StringLiteral') {
    return node.property.value;
  }

  return undefined;
};

const unwrapExpression = (node) => {
  let current = node;

  while (
    current &&
    [
      'TSAsExpression',
      'TSInstantiationExpression',
      'TSNonNullExpression',
      'TSSatisfiesExpression',
      'TypeCastExpression',
    ].includes(current.type)
  ) {
    current = current.expression;
  }

  return current;
};

const walk = (node, visit) => {
  if (!node || typeof node !== 'object') return;
  if (typeof node.type === 'string') visit(node);

  for (const [key, value] of Object.entries(node)) {
    if (['comments', 'errors', 'extra', 'loc', 'tokens'].includes(key)) {
      continue;
    }
    if (Array.isArray(value)) {
      for (const child of value) walk(child, visit);
    } else {
      walk(value, visit);
    }
  }
};

const createIssue = (file, node, reason) => ({
  column: node?.loc?.start.column === undefined ? 1 : node.loc.start.column + 1,
  file,
  line: node?.loc?.start.line ?? 1,
  reason,
});

const parseReactSource = (source, file) =>
  parse(source, {
    errorRecovery: false,
    plugins: ['decorators-legacy', 'importAttributes', 'jsx', 'typescript'],
    sourceFilename: file,
    sourceType: 'unambiguous',
  });

const functionTypes = new Set([
  'ArrowFunctionExpression',
  'ClassMethod',
  'FunctionDeclaration',
  'FunctionExpression',
  'ObjectMethod',
]);
const callTypes = new Set(['CallExpression', 'OptionalCallExpression']);
const memberTypes = new Set(['MemberExpression', 'OptionalMemberExpression']);
const skippedKeys = new Set(['comments', 'errors', 'extra', 'loc', 'tokens']);

const isRenderFunctionName = (name) =>
  /^[A-Z]/.test(name) || /^use[A-Z]/.test(name);

const renderCallbackCalls = new Set([
  'every',
  'filter',
  'find',
  'findIndex',
  'flatMap',
  'forEach',
  'map',
  'reduce',
  'some',
  'toSorted',
  'useMemo',
]);
const handleCalls = new Set([
  'plugin',
  'useCreateEditor',
  'useEditor',
  'useEditorRef',
  'useOptionalEditor',
]);
const isStoreHook = (name) => /^use\w*Store$/.test(name ?? '');

const chainOf = (expression) => {
  const called = [];
  const names = [];
  let current = unwrapExpression(expression);

  while (current) {
    if (memberTypes.has(current.type)) {
      names.unshift(getMemberName(current));
      current = unwrapExpression(current.object);
    } else if (callTypes.has(current.type)) {
      current = unwrapExpression(current.callee);
      called.push(
        current.type === 'Identifier' ? current.name : getMemberName(current)
      );
    } else {
      if (current.type === 'Identifier') names.unshift(current.name);
      break;
    }
  }

  return { called, names };
};

const createHandleExpander = (ast) => {
  const chains = new Map();
  const declarations = [];
  const expand = (names) => [
    ...(chains.get(names[0]) ?? names.slice(0, 1)),
    ...names.slice(1),
  ];

  walk(ast, (node) => {
    if (
      node.type === 'VariableDeclarator' &&
      node.init &&
      !functionTypes.has(unwrapExpression(node.init).type)
    ) {
      declarations.push(node);
    }
  });

  let changed = true;
  while (changed) {
    changed = false;
    for (const { id, init } of declarations) {
      const { called, names } = chainOf(init);
      const call = unwrapExpression(init);
      const storeHandle =
        callTypes.has(call.type) &&
        call.arguments.length === 0 &&
        isStoreHook(called[0]);
      if (
        names.length === 0 ||
        !(storeHandle || called.every((name) => handleCalls.has(name)))
      ) {
        continue;
      }

      const base = expand(names);
      const bindings =
        id.type === 'Identifier'
          ? [[id.name, base]]
          : id.type === 'ObjectPattern'
            ? id.properties
                .filter(
                  (property) =>
                    property.type === 'ObjectProperty' &&
                    !property.computed &&
                    property.value.type === 'Identifier'
                )
                .map((property) => [
                  property.value.name,
                  [...base, property.key.name ?? property.key.value],
                ])
            : [];

      for (const [name, chain] of bindings) {
        if (!chains.has(name)) {
          chains.set(name, chain);
          changed = true;
        }
      }
    }
  }

  return expand;
};

const isStateRead = (call, expand) => {
  const chain = chainOf(call.callee);
  const names = expand(chain.names);
  const last = names.at(-1);
  const pluginIndex = names.indexOf('plugin');

  const opensPlugin = last === 'plugin';
  const usesAnotherCallResult = chain.called.some(
    (name) => !handleCalls.has(name) && !isStoreHook(name)
  );
  if (opensPlugin || usesAnotherCallResult) return false;

  return (
    names.includes('read') ||
    (pluginIndex !== -1 && names.includes('api', pluginIndex)) ||
    (isStoreHook(names[0]) && /^get[A-Z]/.test(last)) ||
    (['get', 'getSnapshot'].includes(last) &&
      names.length > 1 &&
      call.arguments.length === 0)
  );
};

const visitRender = (node, onCall) => {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const child of node) visitRender(child, onCall);
    return;
  }
  if (typeof node.type !== 'string' || functionTypes.has(node.type)) return;
  if (callTypes.has(node.type)) {
    onCall(node);
    if (renderCallbackCalls.has(chainOf(node.callee).names.at(-1))) {
      for (const callback of node.arguments) {
        if (functionTypes.has(callback.type)) {
          visitRender(callback.body, onCall);
        }
      }
    }
  }
  for (const [key, value] of Object.entries(node)) {
    if (!skippedKeys.has(key)) visitRender(value, onCall);
  }
};

const topLevelFunctions = (ast) =>
  ast.program.body.flatMap((statement) => {
    const declaration =
      statement.type === 'ExportNamedDeclaration' ||
      statement.type === 'ExportDefaultDeclaration'
        ? statement.declaration
        : statement;

    if (declaration?.type === 'FunctionDeclaration' && declaration.id) {
      return [[declaration.id.name, declaration]];
    }
    if (declaration?.type !== 'VariableDeclaration') return [];

    return declaration.declarations.flatMap((declarator) => {
      const init = unwrapExpression(declarator.init);

      return declarator.id.type === 'Identifier' &&
        functionTypes.has(init?.type)
        ? [[declarator.id.name, init]]
        : [];
    });
  });

const isStaticRenderer = (file) => file.endsWith('-static.tsx');

const auditRenderStateReads = (ast, source, file) => {
  if (isStaticRenderer(file)) return [];

  const expand = createHandleExpander(ast);
  const functions = topLevelFunctions(ast);
  const readingHelpers = new Map();
  const readOf = (call) => {
    if (isStateRead(call, expand)) return call;
    const callee = unwrapExpression(call.callee);

    return callee.type === 'Identifier'
      ? readingHelpers.get(callee.name)
      : undefined;
  };

  let changed = true;
  while (changed) {
    changed = false;
    for (const [name, fn] of functions) {
      if (isRenderFunctionName(name) || readingHelpers.has(name)) continue;
      visitRender(fn.body, (call) => {
        const read = readOf(call);
        if (read && !readingHelpers.has(name)) {
          readingHelpers.set(name, read);
          changed = true;
        }
      });
    }
  }

  const issues = [];
  for (const [name, fn] of functions) {
    if (!isRenderFunctionName(name)) continue;
    visitRender(fn.body, (call) => {
      const read = readOf(call);
      if (!read) return;

      const text = source.slice(read.start, read.end).replace(/\s+/g, ' ');
      const shown = text.length > 80 ? `${text.slice(0, 77)}...` : text;
      const via =
        read === call
          ? ''
          : ` through ${source.slice(call.callee.start, call.callee.end)}()`;

      issues.push({
        ...createIssue(
          file,
          call,
          `${name} calls ${shown}${via} while rendering, and the React Compiler caches that read of editor or plugin state on its receiver and arguments; subscribe with useEditorSelector or usePluginStore, read it in a handler or effect, or take a mount-time snapshot with useState(() => ...)`
        ),
        identity: lineIdentity(source, call.loc.start.line),
        rule: RENDER_STATE_READ,
      });
    });
  }

  return issues;
};

export function auditRegistryReactSource(source, file = 'fixture.tsx') {
  if (!file.startsWith(registryRoot)) return [];

  const ast = parseReactSource(source, file);
  const namespaces = new Set();
  const memoBindings = new Set();
  const variableDeclarations = [];

  walk(ast, (node) => {
    if (node.type === 'ImportDeclaration' && node.source.value === 'react') {
      for (const specifier of node.specifiers) {
        if (
          specifier.type === 'ImportDefaultSpecifier' ||
          specifier.type === 'ImportNamespaceSpecifier'
        ) {
          namespaces.add(specifier.local.name);
        }
        if (
          specifier.type === 'ImportSpecifier' &&
          (specifier.imported.name ?? specifier.imported.value) === 'memo'
        ) {
          memoBindings.add(specifier.local.name);
        }
      }
    }
    if (
      node.type === 'VariableDeclarator' &&
      node.id.type === 'Identifier' &&
      node.init
    ) {
      variableDeclarations.push(node);
    }
  });

  let changed = true;
  while (changed) {
    changed = false;
    for (const declaration of variableDeclarations) {
      const init = unwrapExpression(declaration.init);
      if (init?.type === 'Identifier' && namespaces.has(init.name)) {
        changed ||= !namespaces.has(declaration.id.name);
        namespaces.add(declaration.id.name);
      }
      if (
        (init?.type === 'Identifier' && memoBindings.has(init.name)) ||
        (init?.type === 'MemberExpression' &&
          getMemberName(init) === 'memo' &&
          unwrapExpression(init.object)?.type === 'Identifier' &&
          namespaces.has(unwrapExpression(init.object).name))
      ) {
        changed ||= !memoBindings.has(declaration.id.name);
        memoBindings.add(declaration.id.name);
      }
    }
  }

  const issues = [];
  walk(ast, (node) => {
    if (node.type === 'CallExpression') {
      const callee = unwrapExpression(node.callee);
      const isMemoBinding =
        callee?.type === 'Identifier' && memoBindings.has(callee.name);
      const object =
        callee?.type === 'MemberExpression'
          ? unwrapExpression(callee.object)
          : undefined;
      const isMemoMember =
        callee?.type === 'MemberExpression' &&
        getMemberName(callee) === 'memo' &&
        object?.type === 'Identifier' &&
        namespaces.has(object.name);

      if (isMemoBinding || isMemoMember) {
        issues.push(
          createIssue(
            file,
            node,
            'copied registry components rely on React Compiler and must not use manual memoization'
          )
        );
      }
    }

    if (
      node.type === 'AssignmentExpression' &&
      getMemberName(unwrapExpression(node.left)) === 'displayName'
    ) {
      issues.push(
        createIssue(
          file,
          node,
          'copied registry components must use named functions instead of displayName assignments'
        )
      );
    }
  });

  if (file.startsWith(copiedUiRoot)) {
    issues.push(...auditRenderStateReads(ast, source, file));
  }

  return issues;
}

function auditReactCompilerTextContract({
  appConfigs,
  lintConfig,
  lockfile,
  manifests,
}) {
  const issues = [];
  const report = (file, reason) =>
    issues.push({ column: 1, file, line: 1, reason });

  if (lintConfig) {
    const enabledReactRules = [
      'react/display-name',
      'react/immutability',
      'react/preserve-manual-memoization',
      'react/refs',
      'react/set-state-in-effect',
      'react/use-memo',
    ];
    const disabledCompilerRules = [
      ...lintConfig.source.matchAll(
        /['"]react\/(immutability|refs|set-state-in-effect|use-memo)['"]\s*:\s*['"]off['"]/g
      ),
    ];

    if (disabledCompilerRules.length > 0) {
      report(
        lintConfig.file,
        'React Compiler lint rules (immutability, refs, set-state-in-effect, use-memo) must not be disabled'
      );
    }
    for (const rule of enabledReactRules) {
      const escapedRule = rule.replace('/', '\\/');

      if (
        !new RegExp(`['"]${escapedRule}['"]\\s*:\\s*['"]error['"]`).test(
          lintConfig.source
        )
      ) {
        report(lintConfig.file, `${rule} must be explicitly enabled`);
      }
    }
    if (
      !/['"]react-doctor\/react-compiler-no-manual-memoization['"]\s*:\s*['"]off['"]/.test(
        lintConfig.source
      )
    ) {
      report(
        lintConfig.file,
        'the React Doctor manual-memoization ban must remain disabled'
      );
    }
  }

  for (const manifest of manifests) {
    const json = JSON.parse(manifest.source);
    for (const field of [
      'dependencies',
      'devDependencies',
      'optionalDependencies',
      'peerDependencies',
    ]) {
      const dependencies = json[field] ?? {};
      if ('react-compiler-runtime' in dependencies) {
        report(
          manifest.file,
          `React 19 manifests must not depend on react-compiler-runtime (${field})`
        );
      }
      for (const name of ['react', 'react-dom']) {
        const version = dependencies[name];
        if (
          /^\d+\.\d+\.\d+$/.test(version ?? '') &&
          version !== exactReactVersion
        ) {
          report(
            manifest.file,
            `exact ${name} versions must be ${exactReactVersion}, found ${version}`
          );
        }
      }
    }
  }

  if (lockfile.source.includes('react-compiler-runtime')) {
    report(
      lockfile.file,
      'the lockfile must not retain react-compiler-runtime'
    );
  }

  for (const appConfig of appConfigs) {
    for (const [pattern, reason] of [
      [/\breactCompiler:\s*true\b/, 'must enable React Compiler'],
      [
        /\bturbopackRustReactCompiler:\s*true\b/,
        'must enable the Turbopack Rust React Compiler',
      ],
      [/\btypedRoutes:\s*true\b/, 'must enable typed routes'],
      [
        /\bturbopack\s*:[\s\S]{0,600}?\broot\s*:/,
        'must declare the Turbopack repository root',
      ],
    ]) {
      if (!pattern.test(appConfig.source)) {
        report(appConfig.file, `${appConfig.name} ${reason}`);
      }
    }
  }

  return issues;
}

const collectFiles = (...args) => {
  try {
    return execFileSync('rg', ['--files', ...args], {
      cwd: repoRoot,
      encoding: 'utf-8',
    })
      .trim()
      .split('\n')
      .filter(Boolean)
      .sort();
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }

  const paths = [];
  const globs = [];

  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === '-g' && index + 1 < args.length) {
      globs.push(args[index + 1]);
      index += 1;
    } else {
      paths.push(args[index]);
    }
  }

  const patterns = globs.map((glob) => {
    const escaped = glob
      .replaceAll(/[.+^${}()|[\]\\]/gu, '\\$&')
      .replaceAll('*', '[^/]*');

    return new RegExp(`(?:^|/)${escaped}$`, 'u');
  });

  return execFileSync(
    'git',
    ['ls-files', '--cached', '--others', '--exclude-standard', '--', ...paths],
    {
      cwd: repoRoot,
      encoding: 'utf-8',
    }
  )
    .trim()
    .split('\n')
    .filter(
      (file) =>
        Boolean(file) &&
        (patterns.length === 0 ||
          patterns.some((pattern) => pattern.test(file)))
    )
    .sort();
};

function auditReactCompilerContract() {
  const registryFiles = collectFiles(
    'apps/www/src/registry',
    '-g',
    '*.ts',
    '-g',
    '*.tsx'
  );
  const registryIssues = registryFiles.flatMap((file) =>
    auditRegistryReactSource(
      readFileSync(resolve(repoRoot, file), 'utf-8'),
      file
    )
  );
  const bailoutIssues = auditCachedRegistryBailouts(registryFiles);
  const manifestFiles = collectFiles('-g', 'package.json').filter(
    (file) => !skippedManifestRoots.some((root) => file.startsWith(root))
  );
  const textIssues = auditReactCompilerTextContract({
    appConfigs: [
      {
        file: 'apps/www/next.config.ts',
        name: 'www',
        source: readFileSync(
          resolve(repoRoot, 'apps/www/next.config.ts'),
          'utf-8'
        ),
      },
      {
        file: 'apps/plite/next.config.ts',
        name: 'Plite',
        source: readFileSync(
          resolve(repoRoot, 'apps/plite/next.config.ts'),
          'utf-8'
        ),
      },
    ],
    lockfile: {
      file: 'pnpm-lock.yaml',
      source: readFileSync(resolve(repoRoot, 'pnpm-lock.yaml'), 'utf-8'),
    },
    lintConfig: {
      file: 'oxlint.config.ts',
      source: readFileSync(resolve(repoRoot, 'oxlint.config.ts'), 'utf-8'),
    },
    manifests: manifestFiles.map((file) => ({
      file,
      source: readFileSync(resolve(repoRoot, file), 'utf-8'),
    })),
  });

  return {
    fileCount: registryFiles.length + manifestFiles.length + 3,
    issues: [...registryIssues, ...bailoutIssues, ...textIssues],
  };
}

const formatIssue = (issue) =>
  `- ${issue.file}:${issue.line}:${issue.column}: ${issue.reason}`;

function resolveScopedRegistryFiles(explicitFiles) {
  if (!Array.isArray(explicitFiles) || explicitFiles.length === 0) return null;
  const scoped = [];
  for (const rawFile of explicitFiles) {
    const rel = (isAbsolute(rawFile) ? relative(repoRoot, rawFile) : rawFile)
      .split(sep)
      .join('/')
      .replace(/^\.\//u, '');
    if (!rel.startsWith(registryRoot) || !/\.tsx?$/u.test(rel)) {
      return null;
    }
    if (existsSync(resolve(repoRoot, rel))) {
      scoped.push(rel);
    }
  }
  return [...new Set(scoped)].sort((a, b) => a.localeCompare(b));
}

export function auditScopedRegistryFiles(explicitFiles) {
  const scopedFiles = resolveScopedRegistryFiles(explicitFiles);
  if (scopedFiles === null) return null;
  const registryIssues = scopedFiles.flatMap((file) =>
    auditRegistryReactSource(
      readFileSync(resolve(repoRoot, file), 'utf-8'),
      file
    )
  );
  const bailoutIssues = auditCachedRegistryBailouts(scopedFiles, {
    partial: true,
  });
  return {
    fileCount: scopedFiles.length,
    issues: [...registryIssues, ...bailoutIssues],
  };
}

function runAudit() {
  const explicitFiles = process.argv
    .slice(2)
    .filter((arg) => !arg.startsWith('-'));
  const isCheck = process.argv.includes('--check');
  const scopedResult =
    isCheck && explicitFiles.length > 0
      ? auditScopedRegistryFiles(explicitFiles)
      : null;
  const isScoped = scopedResult !== null;
  const { fileCount, issues } = scopedResult ?? auditReactCompilerContract();
  const baselinedRules = new Set([RENDER_STATE_READ, COMPILER_BAILOUT]);
  const baselined = issues.filter((issue) => baselinedRules.has(issue.rule));
  const failures = issues.filter((issue) => !baselinedRules.has(issue.rule));

  if (failures.length > 0) {
    console.error('React Compiler contract audit failed:');
    console.error(failures.map(formatIssue).join('\n'));
    console.error(
      'Invariant: copied editor UI must read reactive editor/plugin state through hooks or event handlers, never directly during render.'
    );
    console.error(
      'Fix: replace direct render-time state reads with a selector hook or move the read into an event handler/effect, then rerun node tooling/scripts/check-react-compiler-contract.mjs --check.'
    );
    process.exit(1);
  }

  const baselineData = readBaseline(BASELINE);
  const unknown = baselined.filter(
    (issue) => !baselineData[issue.rule]?.[issue.file]?.includes(issue.identity)
  );
  process.exitCode = enforceBaseline({
    file: BASELINE,
    found: {
      [COMPILER_BAILOUT]: {},
      [RENDER_STATE_READ]: {},
      ...groupFindings(baselined),
    },
    lowerCommand: 'node tooling/scripts/check-react-compiler-contract.mjs',
    mode: isScoped
      ? 'light'
      : isCheck
        ? 'check'
        : process.argv.includes('--init')
          ? 'init'
          : 'lower',
    newFindingsHelp: [
      'New React Compiler contract findings in shipped registry UI/hooks:',
      ...unknown.map(formatIssue),
      'Invariant: shipped registry components and hooks must compile cleanly under React Compiler without render-time reads or silent bailouts (use explicit "use no memo" only for justified opt-outs).',
      'Fix: resolve the render read or compiler bailout and rerun node tooling/scripts/check-react-compiler-contract.mjs --check.',
    ].join('\n'),
    rules: [RENDER_STATE_READ, COMPILER_BAILOUT],
  });
  if (process.exitCode === 0) {
    console.log(`React Compiler contract audit passed (${fileCount} files).`);
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  runAudit();
}
