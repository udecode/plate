import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SUBPATH_SOURCE_MAP = JSON.parse(
  readFileSync(
    path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      '../../../packages/platejs/scripts/subpath-source-map.json'
    ),
    'utf-8'
  )
);

const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.js', '.jsx'];
const DECLARATION_EXTENSIONS = ['.d.ts', '.d.mts', '.d.cts'];
const BUILT_EXT_PATTERN = /\.(?:d\.[cm]?ts|[cm]?js|[cm]?ts|tsx|jsx)$/u;

const getExportTarget = (value) => {
  if (typeof value === 'string') return value;
  if (!value || typeof value !== 'object') return null;
  return (
    getExportTarget(value.import) ??
    getExportTarget(value.default) ??
    getExportTarget(value.types)
  );
};

const getTypesTarget = (value) => {
  if (typeof value === 'string') {
    return DECLARATION_EXTENSIONS.some((ext) => value.endsWith(ext))
      ? value
      : null;
  }
  if (!value || typeof value !== 'object') return null;
  return (
    getTypesTarget(value.types) ??
    getTypesTarget(value.import) ??
    getTypesTarget(value.default)
  );
};

const resolveEntrypointSource = (
  dir,
  target,
  read,
  typesTarget = null,
  exportKey = null
) => {
  const candidates = [];
  if (dir === 'platejs' && exportKey && SUBPATH_SOURCE_MAP[exportKey]) {
    candidates.push(
      `packages/${dir}/src/vnext/${SUBPATH_SOURCE_MAP[exportKey]}`
    );
    candidates.push(`packages/${dir}/src/${SUBPATH_SOURCE_MAP[exportKey]}`);
  }
  if (dir === 'platejs' && typesTarget?.startsWith('./dist/')) {
    candidates.push(path.posix.join(`packages/${dir}`, typesTarget));
  }
  if (target.startsWith('./dist/')) {
    const stem = `packages/${dir}/${target.replace('./dist/', 'src/').replace(BUILT_EXT_PATTERN, '')}`;
    for (const ext of SOURCE_EXTENSIONS) candidates.push(`${stem}${ext}`);
    const distStem = `packages/${dir}/${target.slice(2).replace(BUILT_EXT_PATTERN, '')}`;
    for (const ext of DECLARATION_EXTENSIONS) {
      candidates.push(`${distStem}${ext}`);
    }
  } else if (target.startsWith('./')) {
    const direct = path.posix.join(`packages/${dir}`, target);
    const stripped = direct.replace(BUILT_EXT_PATTERN, '');
    const srcStem = `packages/${dir}/src/${target.slice(2).replace(BUILT_EXT_PATTERN, '')}`;
    candidates.push(direct);
    for (const ext of SOURCE_EXTENSIONS) candidates.push(`${stripped}${ext}`);
    for (const ext of SOURCE_EXTENSIONS) candidates.push(`${srcStem}${ext}`);
  }
  return candidates.find((candidate) => read(candidate) !== null) ?? null;
};

export const indexPackageTargets = (packageDirectories, read, targetSet) => {
  const specTargets = new Map();
  const packages = new Set();

  for (const dir of packageDirectories) {
    const raw = read(`packages/${dir}/package.json`);
    if (raw === null) continue;
    const pkg = JSON.parse(raw);
    if (typeof pkg.name !== 'string' || !pkg.exports) continue;
    if (targetSet.has(pkg.name)) packages.add(pkg.name);

    const exportEntries =
      typeof pkg.exports === 'object' &&
      Object.keys(pkg.exports).some((key) => key.startsWith('.'))
        ? Object.entries(pkg.exports)
        : [['.', pkg.exports]];

    for (const [key, value] of exportEntries) {
      if (key === './package.json' || key.includes('*')) continue;
      const target = getExportTarget(value);
      const typesTarget = getTypesTarget(value);
      if (typeof target !== 'string') continue;
      const specifier = key === '.' ? pkg.name : `${pkg.name}${key.slice(1)}`;
      specTargets.set(specifier, { dir, exportKey: key, target, typesTarget });
    }
  }

  return { packages, specTargets };
};

export const createExportResolver = ({ read, specTargets }) => {
  const specToFile = new Map();
  const resolveSpecifier = (specifier) => {
    if (specToFile.has(specifier)) return specToFile.get(specifier);
    const entry = specTargets.get(specifier);
    if (!entry) return null;
    const sourceFile = resolveEntrypointSource(
      entry.dir,
      entry.target,
      read,
      entry.typesTarget,
      entry.exportKey
    );
    specToFile.set(specifier, sourceFile);
    return sourceFile;
  };

  const externalTypesCache = new Map();
  const resolveExternalTypes = (fromFile, specifier) => {
    const pkgPrefix = fromFile.startsWith('packages/')
      ? fromFile.split('/').slice(0, 2).join('/')
      : '';
    const cacheKey = `${pkgPrefix}\0${specifier}`;
    if (externalTypesCache.has(cacheKey)) {
      return externalTypesCache.get(cacheKey);
    }

    const pkgName = specifier.startsWith('@')
      ? specifier.split('/').slice(0, 2).join('/')
      : specifier.split('/')[0];
    const subpath =
      specifier === pkgName ? '.' : `./${specifier.slice(pkgName.length + 1)}`;
    const typesPkgName = pkgName.startsWith('@')
      ? `@types/${pkgName.slice(1).replace('/', '__')}`
      : `@types/${pkgName}`;
    const roots = [
      ...(pkgPrefix
        ? [
            `${pkgPrefix}/node_modules/${pkgName}`,
            `${pkgPrefix}/node_modules/${typesPkgName}`,
          ]
        : []),
      `node_modules/${pkgName}`,
      `node_modules/${typesPkgName}`,
    ];

    for (const modDir of roots) {
      const raw = read(`${modDir}/package.json`);
      if (raw === null) continue;
      let pkg;
      try {
        pkg = JSON.parse(raw);
      } catch {
        continue;
      }
      let typesRel = null;
      if (pkg.exports && typeof pkg.exports === 'object') {
        const entry = Object.keys(pkg.exports).some((key) =>
          key.startsWith('.')
        )
          ? pkg.exports[subpath]
          : subpath === '.'
            ? pkg.exports
            : null;
        typesRel = getTypesTarget(entry);
      }
      if (!typesRel && subpath === '.') {
        typesRel = pkg.types ?? pkg.typings ?? 'index.d.ts';
      }
      if (typeof typesRel === 'string') {
        const candidate = path.posix.normalize(
          path.posix.join(modDir, typesRel)
        );
        if (read(candidate) !== null) {
          externalTypesCache.set(cacheKey, candidate);
          return candidate;
        }
      }
    }

    externalTypesCache.set(cacheKey, null);
    return null;
  };

  const resolveImport = (fromFile, specifier) => {
    if (specTargets.has(specifier)) return resolveSpecifier(specifier);
    if (!specifier.startsWith('.')) {
      return resolveExternalTypes(fromFile, specifier);
    }

    const base = path.posix.normalize(
      path.posix.join(path.posix.dirname(fromFile), specifier)
    );
    const stripped = base.replace(BUILT_EXT_PATTERN, '');
    const candidates = [
      ...SOURCE_EXTENSIONS.map((ext) => `${base}${ext}`),
      ...(stripped !== base
        ? SOURCE_EXTENSIONS.map((ext) => `${stripped}${ext}`)
        : []),
      ...DECLARATION_EXTENSIONS.map((ext) => `${base}${ext}`),
      ...(stripped !== base
        ? DECLARATION_EXTENSIONS.map((ext) => `${stripped}${ext}`)
        : []),
      ...SOURCE_EXTENSIONS.map((ext) => `${base}/index${ext}`),
      ...DECLARATION_EXTENSIONS.map((ext) => `${base}/index${ext}`),
      base,
    ];
    for (const candidate of candidates) {
      if (read(candidate) !== null) return candidate;
    }
    return null;
  };

  return { resolveImport, resolveSpecifier };
};
