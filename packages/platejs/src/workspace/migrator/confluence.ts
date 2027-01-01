import { convertMarkup } from './convert';
import { escapeMarkdownTextFromHtml } from './markdown';
import { baseNameOf } from './paths';
import { getEntryText, toSourceAsset } from './sources';
import {
  type ExtractContext,
  type MigrationInputEntry,
  type NormalizedSourceAsset,
  type NormalizedSourceDocument,
  type NormalizedWorkspaceInput,
  WorkspaceMigrationError,
} from './types';

const CALLOUTS: ReadonlyMap<string, string> = new Map([
  ['info', 'info'],
  ['note', 'note'],
  ['panel', 'note'],
  ['tip', 'tip'],
  ['warning', 'warning'],
]);

function readPage(
  entry: MigrationInputEntry,
  { ledger, limits, quarantine }: ExtractContext
): NormalizedSourceDocument {
  const sourcePath = entry.path;
  let title = '';
  let part: 'callout' | 'code' | 'title' | null = null;
  const { blocked, body, externalUrls } = convertMarkup(getEntryText(entry), {
    hasRelativeImages: true,
    limits,
    mode: 'html',
    onCdata: (text, write) => {
      if (part === 'code') write(`\n\`\`\`\n${text}\n\`\`\`\n`);
      else write(escapeMarkdownTextFromHtml(text));
    },
    onClose: (tag, write) => {
      const isMacro = tag === 'ac:structured-macro';
      if (!isMacro && tag !== 'title') return false;
      part = null;
      if (isMacro) write('\n');
      return true;
    },
    onOpen: (tag, attrs, write) => {
      if (tag === 'title') {
        part = 'title';
        return true;
      }
      if (tag === 'ri:page' && attrs['ri:content-title']) {
        write(`[[${attrs['ri:content-title']}]]`);
        return true;
      }
      if (tag !== 'ac:structured-macro') return false;
      const macro = (attrs['ac:name'] ?? '').toLowerCase();
      const callout = CALLOUTS.get(macro);
      if (macro === 'code') part = 'code';
      else if (callout) {
        part = 'callout';
        write(`\n> [!${callout}]\n> `);
      } else if (macro) {
        ledger.push({
          category: 'macro',
          code: `confluence-unsupported-macro:${macro}`,
          detail: `Confluence macro "${macro}" has no direct Markdown equivalent.`,
          severity: 'loss',
          sourcePath,
          suggestion: 'Replace with a Plate block or smart chip after import.',
        });
      }
      return true;
    },
    onText: (safe, text) => {
      if (part === 'callout') return safe.replaceAll('\n', '\n> ');
      if (part !== 'title') return safe;
      title += text;
      return '';
    },
  });
  if (blocked > 0) {
    quarantine.push({
      action: 'stripped',
      category: 'xss',
      code: 'confluence-xss-stripped',
      count: blocked,
      sourcePath,
    });
  }
  const name = baseNameOf(sourcePath).replace(/\.x?html?$/i, '');
  return {
    body,
    externalAssetUrls: externalUrls,
    sourceId: /_(\d+)$/.exec(name)?.[1],
    sourcePath,
    title: title.trim() || name.replace(/_\d+$/, '').replaceAll(/[_-]+/g, ' '),
  };
}

export function extractConfluenceEntries(
  entries: readonly MigrationInputEntry[],
  context: ExtractContext
): NormalizedWorkspaceInput {
  const documents: NormalizedSourceDocument[] = [];
  const assets: NormalizedSourceAsset[] = [];
  for (const entry of entries) {
    if (/^entities\.xml$/i.test(baseNameOf(entry.path))) {
      throw new WorkspaceMigrationError(
        'migration-confluence-xml-backup-unsupported',
        'Confluence full XML backup (entities.xml) requires HTML or REST API v2 migration.',
        entry.path
      );
    }
    if (/\.x?html?$/i.test(entry.path)) {
      documents.push(readPage(entry, context));
    } else assets.push(toSourceAsset(entry));
  }
  return { assets, documents, source: 'confluence' };
}
