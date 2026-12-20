import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

import { API, type Diagnostic, type Snapshot } from 'typescript/async';
import { serverFS } from 'typescript/fs';

import { type NativeTypeProperties, readTypeProperties } from './print-type';

export type { NativeTypeProperties } from './print-type';

export type NativeTypeHelper = Readonly<{
  aliases: ReadonlyArray<
    Readonly<{
      name: string;
      position: number;
      propertyNames?: readonly string[];
    }>
  >;
  configPath?: string | null;
  path: string;
  source: string;
}>;

export type NativeTypeMaterialization = Readonly<{
  properties: Readonly<Record<string, NativeTypeProperties>>;
}>;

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
) => {
  const sourceCache = new Map<string, string>();
  const readSource = (fileName: string) => {
    const resolved = resolve(fileName);
    const helperSource = helpers.get(resolved);

    if (helperSource !== undefined) return helperSource;
    const cached = sourceCache.get(resolved);

    if (cached !== undefined) return cached;
    let content = '';

    try {
      content = readFileSync(fileName, 'utf-8');
    } catch {
      content = '';
    }
    sourceCache.set(resolved, content);

    return content;
  };

  return diagnostics
    .map((diagnostic) => {
      const message = diagnosticText(diagnostic);

      if (!diagnostic.fileName || diagnostic.pos < 0) return message;
      const source = readSource(diagnostic.fileName);
      const before = source.slice(0, diagnostic.pos);
      const line = before.split('\n').length;
      const character =
        diagnostic.pos - Math.max(before.lastIndexOf('\n') + 1, 0) + 1;

      return `${relative(cwd, diagnostic.fileName)}:${line}:${character} ${message}`;
    })
    .join('\n');
};

const projectForHelper = async (
  snapshot: Snapshot,
  helperPath: string,
  configPath: string | undefined
) =>
  (configPath ? snapshot.getConfiguredProject(configPath) : undefined) ??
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
        directoryExists: serverFS.useOS,
        fileExists: (path) =>
          this.#virtualFiles.has(resolve(path)) ? true : serverFS.useOS,
        getAccessibleEntries: serverFS.useOS,
        readFile: (path) =>
          this.#virtualFiles.get(resolve(path)) ?? serverFS.useOS,
        realpath: (path) =>
          this.#virtualFiles.has(resolve(path))
            ? serverFS.identity
            : serverFS.useOS,
        removeFile: serverFS.useOS,
        stat: (path) =>
          this.#virtualFiles.has(resolve(path))
            ? serverFS.fakeStat
            : serverFS.useOS,
        writeFile: serverFS.useOS,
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
    const configs = helpers.map(({ configPath, path }) =>
      configPath === undefined
        ? findEditorConfig(path)
        : (configPath ?? undefined)
    );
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
      const snapshotParams = {
        ...(changedFiles.length > 0 ||
        createdFiles.length > 0 ||
        deletedFiles.length > 0
          ? {
              fileNotifications: {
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
      };
      nextSnapshot = previousSnapshot
        ? await previousSnapshot.update(snapshotParams)
        : await this.#api.createSnapshot(snapshotParams);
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
