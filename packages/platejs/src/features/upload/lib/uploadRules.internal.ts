import type {
  UploadAdmissionError,
  UploadKind,
  UploadPluginState,
  UploadRule,
  UploadRules,
} from './BaseUploadPlugin';

/** Media destination kinds an upload draft can resolve into. */
export const UPLOAD_KINDS = ['audio', 'file', 'image', 'video'] as const;

const MEDIA_KINDS_ORDER = ['image', 'video', 'audio'] as const;

const DEFAULT_ACCEPT_BY_KIND: Readonly<Record<UploadKind, readonly string[]>> =
  {
    audio: ['audio/*'],
    file: ['*/*'],
    image: ['image/*'],
    video: ['video/*'],
  };

export const DEFAULT_UPLOAD_RULES: UploadRules = {
  audio: {},
  file: {},
  image: {},
  video: {},
};

// Compact fallback extension-to-MIME map for files with empty `file.type` and
// extension alias matching (such as `.jpg` against synthesized `image.jpeg`).
// Intentionally excludes `.ts` so TypeScript source files never classify as video.
const FALLBACK_MIME_BY_EXT = new Map<string, string>([
  ['aac', 'audio/aac'],
  ['aif', 'audio/aiff'],
  ['aiff', 'audio/aiff'],
  ['avi', 'video/x-msvideo'],
  ['avif', 'image/avif'],
  ['bmp', 'image/bmp'],
  ['csv', 'text/csv'],
  ['doc', 'application/msword'],
  [
    'docx',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  ],
  ['epub', 'application/epub+zip'],
  ['flac', 'audio/flac'],
  ['gif', 'image/gif'],
  ['gz', 'application/gzip'],
  ['heic', 'image/heic'],
  ['heif', 'image/heif'],
  ['htm', 'text/html'],
  ['html', 'text/html'],
  ['ico', 'image/x-icon'],
  ['jpe', 'image/jpeg'],
  ['jpeg', 'image/jpeg'],
  ['jpg', 'image/jpeg'],
  ['json', 'application/json'],
  ['m4a', 'audio/mp4'],
  ['m4v', 'video/x-m4v'],
  ['markdown', 'text/markdown'],
  ['md', 'text/markdown'],
  ['mid', 'audio/midi'],
  ['midi', 'audio/midi'],
  ['mkv', 'video/x-matroska'],
  ['mov', 'video/quicktime'],
  ['mp3', 'audio/mpeg'],
  ['mp4', 'video/mp4'],
  ['mpeg', 'video/mpeg'],
  ['mpg', 'video/mpeg'],
  ['ods', 'application/vnd.oasis.opendocument.spreadsheet'],
  ['odt', 'application/vnd.oasis.opendocument.wordprocessingml.document'],
  ['oga', 'audio/ogg'],
  ['ogg', 'audio/ogg'],
  ['ogv', 'video/ogg'],
  ['opus', 'audio/opus'],
  ['pdf', 'application/pdf'],
  ['png', 'image/png'],
  ['ppt', 'application/vnd.ms-powerpoint'],
  [
    'pptx',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  ],
  ['rtf', 'application/rtf'],
  ['svg', 'image/svg+xml'],
  ['tar', 'application/x-tar'],
  ['tif', 'image/tiff'],
  ['tiff', 'image/tiff'],
  ['txt', 'text/plain'],
  ['wav', 'audio/wav'],
  ['weba', 'audio/webm'],
  ['webm', 'video/webm'],
  ['webp', 'image/webp'],
  ['xls', 'application/vnd.ms-excel'],
  ['xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  ['xml', 'application/xml'],
  ['zip', 'application/zip'],
]);

const EXT_TOKEN_PATTERN = /^\.[a-z0-9][a-z0-9.+-]*$/u;
const MIME_TOKEN_PATTERN =
  /^[a-z0-9][a-z0-9!#$&^_.+-]*\/(\*|[a-z0-9][a-z0-9!#$&^_.+-]*)$/u;

export const isUploadKind = (value: unknown): value is UploadKind =>
  typeof value === 'string' &&
  (UPLOAD_KINDS as readonly string[]).includes(value);

const assertPositiveInteger = (value: unknown, name: string) => {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive integer.`);
  }
};

const isValidAcceptToken = (token: unknown): token is string => {
  if (typeof token !== 'string') return false;
  const normalized = token.trim().toLowerCase();

  return (
    normalized === '*' ||
    normalized === '*/*' ||
    EXT_TOKEN_PATTERN.test(normalized) ||
    MIME_TOKEN_PATTERN.test(normalized)
  );
};

export const resolveRuleAccept = (
  rules: UploadRules,
  kind: UploadKind
): readonly string[] | null => {
  const rule = rules[kind];

  if (!rule) return null;

  return rule.accept
    ? rule.accept.map((token) => token.trim())
    : DEFAULT_ACCEPT_BY_KIND[kind];
};

export const validateUploadConfiguration = (
  state: Readonly<UploadPluginState>
) => {
  if (state.maxFiles !== Number.POSITIVE_INFINITY) {
    assertPositiveInteger(state.maxFiles, 'Upload maxFiles');
  }
  if (state.orphanCleanup !== null) {
    if (
      !state.orphanCleanup ||
      typeof state.orphanCleanup !== 'object' ||
      typeof state.orphanCleanup.documentKey !== 'string' ||
      state.orphanCleanup.documentKey.trim().length === 0
    ) {
      throw new Error(
        'Upload orphanCleanup.documentKey must be a non-empty string.'
      );
    }
    if (
      state.orphanCleanup.whenReady !== undefined &&
      typeof state.orphanCleanup.whenReady !== 'function'
    ) {
      throw new Error('Upload orphanCleanup.whenReady must be a function.');
    }
  }

  for (const [kind, rule] of Object.entries(state.rules)) {
    if (rule === undefined) continue;
    if (!isUploadKind(kind) || !rule || typeof rule !== 'object') {
      throw new Error(`Invalid upload rule "${kind}".`);
    }
    if (rule.accept !== undefined) {
      if (!Array.isArray(rule.accept) || rule.accept.length === 0) {
        throw new Error(
          `Upload rule "${kind}" accept must be a non-empty array of accept tokens.`
        );
      }
      for (const token of rule.accept) {
        if (!isValidAcceptToken(token)) {
          throw new Error(
            `Upload rule "${kind}" has an invalid accept token "${String(token)}".`
          );
        }
      }
    }
    if (rule.maxFiles !== undefined) {
      assertPositiveInteger(rule.maxFiles, `Upload rule "${kind}" maxFiles`);
    }
    if (
      rule.maxBytes !== undefined &&
      (!Number.isFinite(rule.maxBytes) || rule.maxBytes <= 0)
    ) {
      throw new Error(
        `Upload rule "${kind}" maxBytes must be a positive finite number.`
      );
    }
  }
};

const extensionOf = (name: string): string | undefined => {
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || dot === name.length - 1) return undefined;

  return name.slice(dot).toLowerCase();
};

const mimeOf = (file: File, ext: string | undefined): string => {
  const raw = file.type.split(';')[0]?.trim().toLowerCase() ?? '';
  if (raw) return raw;

  return ext ? (FALLBACK_MIME_BY_EXT.get(ext.slice(1)) ?? '') : '';
};

type MatchStrength = 1 | 2 | 3;

const matchAcceptToken = (
  mime: string,
  lowerName: string,
  ext: string | undefined,
  token: string
): MatchStrength | 0 => {
  const normalized = token.trim().toLowerCase();

  if (normalized === '*' || normalized === '*/*') return 1;
  if (normalized.startsWith('.')) {
    if (
      ext === normalized ||
      (lowerName.length > normalized.length && lowerName.endsWith(normalized))
    ) {
      return 3;
    }
    const mapped = FALLBACK_MIME_BY_EXT.get(normalized.slice(1));
    if (mapped && mime === mapped) return 3;

    return 0;
  }
  if (normalized.endsWith('/*')) {
    return mime.startsWith(normalized.slice(0, -1)) ? 2 : 0;
  }

  return mime === normalized ? 3 : 0;
};

const bestRuleMatch = (
  mime: string,
  lowerName: string,
  ext: string | undefined,
  accept: readonly string[]
): MatchStrength | 0 => {
  let best: MatchStrength | 0 = 0;

  for (const token of accept) {
    const strength = matchAcceptToken(mime, lowerName, ext, token);
    if (strength > best) best = strength;
    if (best === 3) break;
  }

  return best;
};

export const classifyUploadFile = (
  file: File,
  rules: UploadRules,
  only?: UploadKind
): UploadKind | undefined => {
  const lowerName = file.name.toLowerCase();
  const ext = extensionOf(lowerName);
  const mime = mimeOf(file, ext);

  if (only !== undefined) {
    const accept = resolveRuleAccept(rules, only);
    if (!accept) return undefined;

    return bestRuleMatch(mime, lowerName, ext, accept) > 0 ? only : undefined;
  }

  let bestMediaKind: UploadKind | undefined;
  let bestMediaStrength: MatchStrength | 0 = 0;

  for (const kind of MEDIA_KINDS_ORDER) {
    const accept = resolveRuleAccept(rules, kind);
    if (!accept) continue;
    const strength = bestRuleMatch(mime, lowerName, ext, accept);

    if (strength > bestMediaStrength) {
      bestMediaStrength = strength;
      bestMediaKind = kind;
    }
  }

  const fileAccept = resolveRuleAccept(rules, 'file');
  const fileStrength = fileAccept
    ? bestRuleMatch(mime, lowerName, ext, fileAccept)
    : 0;

  if (bestMediaKind && bestMediaStrength >= fileStrength) {
    return bestMediaKind;
  }

  if (fileStrength === 0) return undefined;

  // Owned-family guard: when a media kind (`image`, `video`, `audio`) is
  // configured, a file in that MIME family that failed its rule does not
  // silently fall through to `file`'s catch-all `*/*` unless `file.accept`
  // explicitly matched it via an exact MIME, extension, or family token.
  if (fileStrength === 1) {
    const family = mime.split('/')[0];
    if (
      (family === 'image' || family === 'video' || family === 'audio') &&
      rules[family] !== undefined
    ) {
      return undefined;
    }
  }

  return 'file';
};

export type UploadKindConstraint = Readonly<{
  indices: readonly number[];
  kind: UploadKind;
}>;

export const validateUploadFiles = (
  files: readonly File[],
  state: Readonly<UploadPluginState>,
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

export const refusedWhateverFollows = (
  count: number,
  rule: UploadRule,
  maxFiles: number
) =>
  count > maxFiles ||
  (maxFiles === Number.POSITIVE_INFINITY &&
    count > (rule.maxFiles ?? Number.POSITIVE_INFINITY));
