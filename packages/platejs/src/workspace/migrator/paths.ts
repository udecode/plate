import { stripControlChars } from './policy';

const WINDOWS_RESERVED = /^(?:aux|com[1-9]|con|lpt[1-9]|nul|prn)$/i;
/** Folders where an app or an operating system keeps its own files. */
const CONTROL_FOLDER =
  /^(?:\.git|\.obsidian|\.trash|\.workspace|__macosx|logseq)$/i;

/** The last part of a path, which may come from Windows. */
export const baseNameOf = (path: string): string =>
  path.slice(path.search(/[^\\/]*$/));
/** A name and its extension. A dot in front belongs to the name. */
const splitExtension = (name: string): readonly [string, string] => {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
};
export const stemOf = (path: string): string =>
  splitExtension(baseNameOf(path))[0];

/** A file name that every operating system can hold, and that hides nothing. */
export function sanitizeMigratedSegment(
  raw: string,
  fallback = 'untitled'
): string {
  const cleaned =
    stripControlChars(raw.normalize('NFC'))
      .replaceAll(/[<>:"/\\|?*#]/g, '-')
      .replaceAll(/\s+/g, ' ')
      .trim()
      .replace(/^\.+/, '')
      .replace(/[. ]+$/, '') || fallback;
  const [stem, extension] = splitExtension(cleaned);
  const isReserved =
    WINDOWS_RESERVED.test(stem) || CONTROL_FOLDER.test(cleaned);
  const name = isReserved ? `doc-${cleaned}` : cleaned;
  return name.length > 120
    ? `${stem.slice(0, 100)}${extension.slice(0, 20)}`
    : name;
}

/** A path inside of the vault. Parts such as `..` and folders of an app drop out. */
export function sanitizeMigratedVaultPath(
  rawPath: string,
  { defaultExt, prefixDir }: { defaultExt?: string; prefixDir?: string } = {}
): string {
  const raw = rawPath
    .normalize('NFC')
    .split(/[\\/]/)
    .map((part) => part.trim())
    .filter((part) => part && part !== '.' && part !== '..');
  const parts = raw.flatMap((part, index) =>
    CONTROL_FOLDER.test(part)
      ? []
      : sanitizeMigratedSegment(
          part,
          index === raw.length - 1 ? 'untitled' : 'folder'
        )
  );
  const last = parts.pop() ?? 'untitled';
  const isComplete =
    !defaultExt || last.toLowerCase().endsWith(defaultExt.toLowerCase());
  parts.push(isComplete ? last : `${splitExtension(last)[0]}${defaultExt}`);
  if (prefixDir) {
    const prefix = sanitizeMigratedSegment(prefixDir, 'docs');
    if (parts[0].toLowerCase() !== prefix.toLowerCase()) parts.unshift(prefix);
  }
  return parts.join('/');
}

/** Takes a path, or the next free one with a number. Case does not tell two paths apart. */
export function allocateUniqueVaultPath(
  desired: string,
  usedLowerPaths: Set<string>
): Readonly<{ collided: boolean; path: string }> {
  const folder = desired.slice(0, desired.lastIndexOf('/') + 1);
  const [stem, extension] = splitExtension(desired.slice(folder.length));
  let path = desired;
  for (let count = 2; usedLowerPaths.has(path.toLowerCase()); count += 1) {
    path = `${folder}${stem}-${count}${extension}`;
  }
  usedLowerPaths.add(path.toLowerCase());
  return { collided: path !== desired, path };
}

export const normalizeLookupKey = (raw: string): string =>
  raw
    .normalize('NFC')
    .trim()
    .toLowerCase()
    .replace(/\.(?:md|markdown|html?|docx)$/, '')
    .replaceAll(/[_\s]+/g, ' ');

export const escapeWikilinkAlias = (raw: string): string =>
  raw.replaceAll('|', '\\|').replaceAll('#', '\\#').trim();
