import { convertMarkup } from './convert';
import { scanMigrationXmlSafe } from './markup';
import { md5HexSync } from './md5';
import { sanitizeMigratedSegment } from './paths';
import {
  decodeResourceBase64,
  getEntryText,
  inferMimeTypeFromPath,
} from './sources';
import type {
  ExtractContext,
  MigrationInputEntry,
  NormalizedSourceAsset,
  NormalizedSourceDocument,
  NormalizedWorkspaceInput,
  StrictFrontmatterScalar,
} from './types';

/** The text of each tag inside. */
type Fields = Map<string, string>;
type Note = Readonly<{
  fields: Fields;
  resources: Fields[];
  tags: string[];
}>;

function convertEnmlToMarkdown(
  enml: string,
  resourceByMd5: ReadonlyMap<string, string>,
  sourcePath: string,
  { ledger, limits, quarantine }: ExtractContext
) {
  let encrypted = 0;
  const { blocked, ...converted } = convertMarkup(enml, {
    limits,
    mode: 'enex-inner',
    onOpen: (tag, attrs, write) => {
      if (tag === 'en-crypt') {
        encrypted += 1;
        write('[encrypted-evernote-span]');
      } else if (tag === 'en-todo') {
        write(attrs.checked === 'true' ? '- [x] ' : '- [ ] ');
      } else if (tag === 'en-media') {
        const hash = (attrs.hash ?? '').toLowerCase();
        const assetPath = resourceByMd5.get(hash);
        if (assetPath) {
          write(`\n![[${assetPath}]]\n`);
          return true;
        }
        ledger.push({
          category: 'asset',
          code: 'enex-unmatched-media-hash',
          detail: `Evernote <en-media> hash ${hash.slice(0, 12)} had no matching <resource>.`,
          severity: 'loss',
          sourcePath,
        });
      } else return false;
      return true;
    },
  });
  if (blocked > 0) {
    quarantine.push({
      action: 'stripped',
      category: 'xss',
      code: 'enex-xss-stripped',
      count: blocked,
      sourcePath,
    });
  }
  if (encrypted > 0) {
    ledger.push({
      category: 'format',
      code: 'enex-encrypted-span-loss',
      detail: `${encrypted} <en-crypt> encrypted span(s) could not be decrypted automatically.`,
      severity: 'loss',
      sourcePath,
    });
  }
  return converted;
}

function extensionOf(mimeType: string): string {
  if (mimeType.includes('png')) return '.png';
  if (/jpe?g/.test(mimeType)) return '.jpg';
  return mimeType.includes('pdf') ? '.pdf' : '.bin';
}
/** The file of a resource, which a note names by the MD5 of its bytes. */
function readResource(
  fields: Fields,
  sourcePath: string,
  { ledger, limits }: ExtractContext
): Readonly<{ asset: NormalizedSourceAsset; md5: string }> | null {
  const bytes = decodeResourceBase64(fields.get('data') ?? '');
  if (!bytes || bytes.byteLength > limits.maxAssetBytes) {
    ledger.push({
      category: 'asset',
      code: bytes ? 'enex-asset-too-large' : 'enex-invalid-resource-base64',
      detail: bytes
        ? `Skipped Evernote resource exceeding ${limits.maxAssetBytes} bytes.`
        : 'Skipped Evernote resource with invalid base64 payload.',
      severity: 'warning',
      sourcePath,
    });
    return null;
  }
  const md5 = md5HexSync(bytes);
  const id = md5.slice(0, 8);
  const mimeType = fields.get('mime') ?? '';
  const name = sanitizeMigratedSegment(
    fields.get('file-name') || `enex-${id}${extensionOf(mimeType)}`
  );
  const assetSourcePath = `assets/${id}-${name}`;
  return {
    asset: {
      bytes,
      mimeType: mimeType || inferMimeTypeFromPath(assetSourcePath),
      sourcePath: assetSourcePath,
    },
    md5,
  };
}

export function extractEnexEntries(
  entries: readonly MigrationInputEntry[],
  context: ExtractContext
): NormalizedWorkspaceInput {
  const documents: NormalizedSourceDocument[] = [];
  const assets: NormalizedSourceAsset[] = [];

  const addNote = (
    { fields, resources, tags }: Note,
    path: string,
    id: number
  ) => {
    const resMap = new Map<string, string>();
    for (const resource of resources) {
      const read = readResource(resource, path, context);
      if (!read) continue;
      const { asset, md5 } = read;
      resMap.set(md5, asset.sourcePath);
      assets.push(asset);
    }
    const content = fields.get('content') ?? '';
    const note = convertEnmlToMarkdown(content, resMap, path, context);
    const frontmatter: Record<string, StrictFrontmatterScalar> = {};
    for (const name of ['created', 'updated']) {
      const value = fields.get(name);
      if (value) frontmatter[name] = value;
    }
    if (tags.length > 0) frontmatter.tags = tags;
    documents.push({
      body: note.body,
      externalAssetUrls: note.externalUrls,
      frontmatter,
      sourceId: `enex-${id}`,
      sourcePath: `${path}#note-${id}`,
      tags,
      title: fields.get('title') || `Evernote Note ${id}`,
    });
  };

  for (const entry of entries) {
    if (!entry.path.toLowerCase().endsWith('.enex')) continue;
    let count = 0;
    let note: Note | null = null;
    let resource: Fields | null = null;
    let text = '';
    scanMigrationXmlSafe(
      getEntryText(entry),
      {
        onCloseTag: (raw) => {
          const tag = raw.toLowerCase();
          const value = text.trim();
          text = '';
          if (!note) return;
          if (tag === 'note') {
            count += 1;
            addNote(note, entry.path, count);
            note = null;
          } else if (tag === 'resource') {
            if (resource) note.resources.push(resource);
            resource = null;
          } else if (tag === 'tag') {
            if (value) note.tags.push(value);
          } else {
            // A note can have tasks, and each has a title and a date as well. Those of the note come first.
            const fields = resource ?? note.fields;
            if (!fields.has(tag)) fields.set(tag, value);
          }
        },
        onOpenTag: (raw) => {
          const tag = raw.toLowerCase();
          text = '';
          if (tag === 'note') {
            note = { fields: new Map(), resources: [], tags: [] };
          } else if (tag === 'resource' && note) resource = new Map();
        },
        onText: (part) => {
          text += part;
        },
      },
      { limits: context.limits, mode: 'enex-outer' }
    );
  }
  return { assets, documents, source: 'enex' };
}
