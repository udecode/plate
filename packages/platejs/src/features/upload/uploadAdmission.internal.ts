import type {
  UploadAdmissionError,
  UploadKind,
  UploadPluginState,
} from './index';
import { classifyUploadFile } from './uploadRules.internal';

type UploadKindConstraint = Readonly<{
  indices: readonly number[];
  kind: UploadKind;
}>;

export const validateUploadFiles = (
  files: readonly File[],
  state: Pick<UploadPluginState, 'rules' | 'maxFiles'>,
  constraint?: UploadKindConstraint
):
  | Readonly<{ error: UploadAdmissionError; kinds: null }>
  | Readonly<{ error: null; kinds: readonly UploadKind[] }> => {
  const constrainedIndices = new Set<number>(constraint?.indices);

  if (constraint && constrainedIndices.size > 0) {
    const mismatched: File[] = [];

    for (const index of constraint.indices) {
      const file = files[index];
      if (!file) continue;
      if (!classifyUploadFile(file, state.rules, constraint.kind)) {
        mismatched.push(file);
      }
    }

    if (mismatched.length > 0) {
      return {
        error: {
          code: 'unsupported-file-type',
          files: mismatched,
          kind: constraint.kind,
        },
        kinds: null,
      };
    }
  }

  if (files.length > state.maxFiles) {
    return {
      error: {
        code: 'too-many-files',
        files,
        kind: null,
        maxFiles: state.maxFiles,
      },
      kinds: null,
    };
  }

  const kinds: UploadKind[] = [];
  const filesByKind = new Map<UploadKind, File[]>();

  for (let index = 0; index < files.length; index += 1) {
    const file = files[index];
    const kind = constrainedIndices.has(index)
      ? constraint?.kind
      : classifyUploadFile(file, state.rules);

    if (!kind) {
      return {
        error: {
          code: 'unsupported-file-type',
          files: [file],
        },
        kinds: null,
      };
    }

    kinds.push(kind);
    const group = filesByKind.get(kind) ?? [];
    group.push(file);
    filesByKind.set(kind, group);
  }

  for (const [kind, kindFiles] of filesByKind) {
    const rule = state.rules[kind];
    if (!rule) {
      return {
        error: {
          code: 'unsupported-file-type',
          files: kindFiles,
          kind,
        },
        kinds: null,
      };
    }

    if (rule.maxFiles !== undefined && kindFiles.length > rule.maxFiles) {
      return {
        error: {
          code: 'too-many-files',
          files: kindFiles,
          kind,
          maxFiles: rule.maxFiles,
        },
        kinds: null,
      };
    }

    const { maxBytes } = rule;
    if (maxBytes === undefined) continue;

    const largeFile = kindFiles.find((file) => file.size > maxBytes);

    if (largeFile) {
      return {
        error: {
          code: 'file-too-large',
          files: [largeFile],
          kind,
          maxBytes,
        },
        kinds: null,
      };
    }
  }

  return { error: null, kinds };
};
