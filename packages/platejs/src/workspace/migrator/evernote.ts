import { classifyUrlSafety, escapeMarkdownTextFromHtml } from './markdown';
import { scanMigrationXmlSafe } from './markup';
import { md5HexSync } from './md5';
import { sanitizeMigratedSegment } from './paths';
import type { ResolvedMigrationLimits } from './policy';
import {
  decodeResourceBase64,
  getEntryText,
  inferMimeTypeFromPath,
} from './sources';
import type {
  LossFidelityEntry,
  MigrationInputEntry,
  NormalizedSourceAsset,
  NormalizedSourceDocument,
  NormalizedWorkspaceInput,
  QuarantineFinding,
  StrictFrontmatterScalar,
} from './types';

function convertEnmlToMarkdown(
  enml: string,
  resourceByMd5: ReadonlyMap<string, string>,
  sourcePath: string,
  limits: ResolvedMigrationLimits,
  ledger: LossFidelityEntry[],
  quarantine: QuarantineFinding[],
  externalUrls: Set<string>
): string {
  const out: string[] = [];
  let inLinkHref: string | null = null;
  let linkText = '';
  let listDepth = 0;
  let skipDepth = 0;
  let xssBlocked = 0;
  let cryptCount = 0;

  scanMigrationXmlSafe(
    enml,
    {
      onCloseTag: (rawTag) => {
        const tag = rawTag.toLowerCase();
        if (skipDepth > 0) {
          if (
            tag === 'script' ||
            tag === 'iframe' ||
            tag === 'object' ||
            tag === 'embed' ||
            tag === 'style'
          ) {
            skipDepth -= 1;
          }
          return;
        }
        if (tag === 'a' && inLinkHref !== null) {
          const check = classifyUrlSafety(inLinkHref);
          const safeLabel = escapeMarkdownTextFromHtml(
            linkText.trim() || inLinkHref
          );
          if (check.kind === 'blocked-scheme') {
            xssBlocked += 1;
            out.push(safeLabel);
          } else if (check.kind === 'blocked-ssrf') {
            out.push(safeLabel);
          } else {
            out.push(`[${safeLabel}](${check.normalized})`);
          }
          inLinkHref = null;
          linkText = '';
          return;
        }
        if (tag === 'strong' || tag === 'b') out.push('**');
        else if (tag === 'em' || tag === 'i') out.push('*');
        else if (tag === 'code') out.push('`');
        else if (tag === 'ul' || tag === 'ol') {
          listDepth = Math.max(0, listDepth - 1);
          out.push('\n');
        } else if (
          tag === 'div' ||
          tag === 'p' ||
          tag === 'li' ||
          /^h[1-6]$/.test(tag) ||
          tag === 'tr'
        ) {
          out.push('\n');
        }
      },
      onOpenTag: (rawTag, attrs) => {
        const tag = rawTag.toLowerCase();
        if (
          tag === 'script' ||
          tag === 'iframe' ||
          tag === 'object' ||
          tag === 'embed' ||
          tag === 'style'
        ) {
          xssBlocked += 1;
          skipDepth += 1;
          return;
        }
        if (skipDepth > 0) return;

        // Detect event handlers on any element
        for (const attrKey of Object.keys(attrs)) {
          if (/^on[a-z]/i.test(attrKey)) {
            xssBlocked += 1;
          }
        }

        if (tag === 'en-crypt') {
          cryptCount += 1;
          out.push('[encrypted-evernote-span]');
          return;
        }
        if (tag === 'en-todo') {
          out.push(attrs.checked === 'true' ? '- [x] ' : '- [ ] ');
          return;
        }
        if (tag === 'en-media') {
          const hash = (attrs.hash ?? '').toLowerCase();
          const assetPath = resourceByMd5.get(hash);
          if (assetPath) {
            out.push(`\n![[${assetPath}]]\n`);
          } else {
            ledger.push({
              category: 'asset',
              code: 'enex-unmatched-media-hash',
              detail: `Evernote <en-media> hash ${hash.slice(0, 12)} had no matching <resource>.`,
              severity: 'loss',
              sourcePath,
            });
          }
          return;
        }
        if (tag === 'img' && attrs.src) {
          const check = classifyUrlSafety(attrs.src);
          if (check.kind === 'allowed') {
            externalUrls.add(check.normalized);
            out.push(
              `![${escapeMarkdownTextFromHtml(attrs.alt ?? '')}](${check.normalized})`
            );
          } else {
            xssBlocked += 1;
          }
          return;
        }
        if (tag === 'a') {
          inLinkHref = attrs.href ?? '';
          linkText = '';
          return;
        }
        if (/^h([1-6])$/.test(tag)) {
          const level = Number.parseInt(tag[1], 10);
          out.push(`\n${'#'.repeat(level)} `);
        } else if (tag === 'strong' || tag === 'b') out.push('**');
        else if (tag === 'em' || tag === 'i') out.push('*');
        else if (tag === 'code') out.push('`');
        else if (tag === 'br') out.push('\n');
        else if (tag === 'hr') out.push('\n---\n');
        else if (tag === 'ul' || tag === 'ol') listDepth += 1;
        else if (tag === 'li') {
          out.push(`${'  '.repeat(Math.max(0, listDepth - 1))}- `);
        }
      },
      onText: (text) => {
        if (skipDepth > 0) return;
        const safe = escapeMarkdownTextFromHtml(text);
        if (inLinkHref !== null) {
          linkText += safe;
        } else {
          out.push(safe);
        }
      },
    },
    { limits, mode: 'enex-inner' }
  );

  if (xssBlocked > 0) {
    quarantine.push({
      action: 'stripped',
      category: 'xss',
      code: 'enex-xss-stripped',
      count: xssBlocked,
      sourcePath,
    });
  }
  if (cryptCount > 0) {
    ledger.push({
      category: 'format',
      code: 'enex-encrypted-span-loss',
      detail: `${cryptCount} <en-crypt> encrypted span(s) could not be decrypted automatically.`,
      severity: 'loss',
      sourcePath,
    });
  }

  return out
    .join('')
    .replaceAll(/\n{3,}/g, '\n\n')
    .trim();
}

export function extractEnexEntries(
  entries: readonly MigrationInputEntry[],
  limits: ResolvedMigrationLimits,
  ledger: LossFidelityEntry[],
  quarantine: QuarantineFinding[]
): NormalizedWorkspaceInput {
  const documents: NormalizedSourceDocument[] = [];
  const assets: NormalizedSourceAsset[] = [];

  for (const entry of entries) {
    if (!entry.path.toLowerCase().endsWith('.enex')) continue;
    const xml = getEntryText(entry);
    let noteIndex = 0;

    type WorkingResource = {
      base64: string;
      fileName: string;
      mime: string;
    };
    type WorkingNote = {
      content: string;
      created: string;
      resources: WorkingResource[];
      tags: string[];
      title: string;
      updated: string;
    };

    let currentNote: WorkingNote | null = null;
    let currentResource: WorkingResource | null = null;
    let currentTag = '';
    let textBuf = '';

    scanMigrationXmlSafe(
      xml,
      {
        onCdata: (cdata) => {
          textBuf += cdata;
        },
        onCloseTag: (rawTag) => {
          const tag = rawTag.toLowerCase();
          if (tag === 'note' && currentNote) {
            noteIndex += 1;
            const resMap = new Map<string, string>();
            for (const res of currentNote.resources) {
              const decoded = decodeResourceBase64(res.base64);
              if (!decoded) {
                ledger.push({
                  category: 'asset',
                  code: 'enex-invalid-resource-base64',
                  detail:
                    'Skipped Evernote resource with invalid base64 payload.',
                  severity: 'warning',
                  sourcePath: entry.path,
                });
                continue;
              }
              if (decoded.byteLength > limits.maxAssetBytes) {
                ledger.push({
                  category: 'asset',
                  code: 'enex-asset-too-large',
                  detail: `Skipped Evernote resource exceeding ${limits.maxAssetBytes} bytes.`,
                  severity: 'warning',
                  sourcePath: entry.path,
                });
                continue;
              }
              const md5 = md5HexSync(decoded);
              const ext = res.mime.includes('png')
                ? '.png'
                : res.mime.includes('jpeg') || res.mime.includes('jpg')
                  ? '.jpg'
                  : res.mime.includes('pdf')
                    ? '.pdf'
                    : '.bin';
              const assetName = sanitizeMigratedSegment(
                res.fileName || `enex-${md5.slice(0, 8)}${ext}`
              );
              const assetSourcePath = `assets/${md5.slice(0, 8)}-${assetName}`;
              resMap.set(md5, assetSourcePath);
              assets.push({
                bytes: decoded,
                mimeType: res.mime || inferMimeTypeFromPath(assetSourcePath),
                sourcePath: assetSourcePath,
              });
            }

            const externalUrls = new Set<string>();
            const mdBody = convertEnmlToMarkdown(
              currentNote.content,
              resMap,
              entry.path,
              limits,
              ledger,
              quarantine,
              externalUrls
            );
            const fm: Record<string, StrictFrontmatterScalar> = {};
            if (currentNote.created) fm.created = currentNote.created;
            if (currentNote.updated) fm.updated = currentNote.updated;
            if (currentNote.tags.length > 0) fm.tags = currentNote.tags;

            documents.push({
              body: mdBody,
              externalAssetUrls: [...externalUrls],
              frontmatter: fm,
              sourceId: `enex-${noteIndex}`,
              sourcePath: `${entry.path}#note-${noteIndex}`,
              tags: currentNote.tags,
              title: currentNote.title.trim() || `Evernote Note ${noteIndex}`,
            });
            currentNote = null;
          } else if (tag === 'resource' && currentNote && currentResource) {
            currentNote.resources.push(currentResource);
            currentResource = null;
          } else if (currentResource) {
            if (tag === 'data') currentResource.base64 += textBuf;
            else if (tag === 'mime') currentResource.mime = textBuf.trim();
            else if (tag === 'file-name') {
              currentResource.fileName = textBuf.trim();
            }
          } else if (currentNote) {
            if (tag === 'title') currentNote.title = textBuf.trim();
            else if (tag === 'content') currentNote.content = textBuf;
            else if (tag === 'created') currentNote.created = textBuf.trim();
            else if (tag === 'updated') currentNote.updated = textBuf.trim();
            else if (tag === 'tag' && textBuf.trim()) {
              currentNote.tags.push(textBuf.trim());
            }
          }
          textBuf = '';
          currentTag = '';
        },
        onOpenTag: (rawTag) => {
          const tag = rawTag.toLowerCase();
          currentTag = tag;
          textBuf = '';
          if (tag === 'note') {
            currentNote = {
              content: '',
              created: '',
              resources: [],
              tags: [],
              title: '',
              updated: '',
            };
          } else if (tag === 'resource' && currentNote) {
            currentResource = { base64: '', fileName: '', mime: '' };
          }
        },
        onText: (t) => {
          if (currentTag) textBuf += t;
        },
      },
      { limits, mode: 'enex-outer' }
    );
  }

  return { assets, documents, source: 'enex' };
}
