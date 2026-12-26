export type CodemodEdit = Readonly<{
  end: number;
  replacement: string;
  start: number;
}>;

export type CodemodDiagnosticKind = 'manual' | 'scaffold' | 'warning';

export type CodemodDiagnostic = Readonly<{
  code: string;
  column: number;
  file: string;
  hint?: string;
  kind: CodemodDiagnosticKind;
  line: number;
  message: string;
}>;

export type CodemodJsonPackageJson = Readonly<{
  added: readonly string[];
  changed: boolean;
  kept: readonly string[];
  removed: readonly string[];
  updated?: readonly string[];
}>;

export type CodemodJsonOutput = Readonly<{
  changedFiles: readonly string[];
  codemod: string;
  cwd: string;
  diagnostics: readonly CodemodDiagnostic[];
  dryRun: boolean;
  filesChanged: number;
  filesScanned: number;
  filesSkipped: number;
  ok: boolean;
  packageJson?: CodemodJsonPackageJson;
  target: string;
}>;

export type CodemodTransformOptions = Readonly<{
  filePath: string;
  source: string;
}>;

export type CodemodTransformResult = Readonly<{
  changed: boolean;
  code: string;
  diagnostics: readonly CodemodDiagnostic[];
  editsApplied: number;
  skipped?: boolean;
}>;

export type CodemodPackageJsonPolicy = 'v53-to-v54';

export type CodemodDefinition = Readonly<{
  description: string;
  id: string;
  packageJsonPolicy?: CodemodPackageJsonPolicy;
  transform: (options: CodemodTransformOptions) => CodemodTransformResult;
  updatesPackageJson?: boolean;
}>;
