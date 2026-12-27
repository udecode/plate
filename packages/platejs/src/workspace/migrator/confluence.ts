import { classifyUrlSafety, escapeMarkdownTextFromHtml } from './markdown';
import { scanMigrationHtmlSafe } from './markup';
import type { ResolvedMigrationLimits } from './policy';
import { getEntryBytes, getEntryText, inferMimeTypeFromPath } from './sources';
import {
  type LossFidelityEntry,
  type MigrationInputEntry,
  type NormalizedSourceAsset,
  type NormalizedSourceDocument,
  type NormalizedWorkspaceInput,
  type QuarantineFinding,
  WorkspaceMigrationError,
} from './types';

export function extractConfluenceEntries(
  entries: readonly MigrationInputEntry[],
  limits: ResolvedMigrationLimits,
  ledger: LossFidelityEntry[],
  quarantine: QuarantineFinding[]
): NormalizedWorkspaceInput {
  const documents: NormalizedSourceDocument[] = [];
  const assets: NormalizedSourceAsset[] = [];

  for (const entry of entries) {
    const lower = entry.path.toLowerCase();
    if (lower === 'entities.xml' || lower.endsWith('/entities.xml')) {
      throw new WorkspaceMigrationError(
        'migration-confluence-xml-backup-unsupported',
        'Confluence full XML backup (entities.xml) requires HTML or REST API v2 migration.',
        entry.path
      );
    }
    if (
      !lower.endsWith('.html') &&
      !lower.endsWith('.htm') &&
      !lower.endsWith('.xhtml')
    ) {
      assets.push({
        bytes: getEntryBytes(entry),
        mimeType: inferMimeTypeFromPath(entry.path),
        sourcePath: entry.path,
      });
      continue;
    }

    const html = getEntryText(entry);
    const out: string[] = [];
    const externalUrls = new Set<string>();
    let title = '';
    let inTitle = false;
    let inLinkHref: string | null = null;
    let linkBuf = '';
    let inCodeMacro = false;
    let inCalloutMacro: string | null = null;
    let skipDepth = 0;
    let xssBlocked = 0;

    scanMigrationHtmlSafe(
      html,
      {
        onCdata: (cdata) => {
          if (skipDepth > 0) return;
          if (inCodeMacro) {
            out.push(`\n\`\`\`\n${cdata}\n\`\`\`\n`);
          } else {
            out.push(escapeMarkdownTextFromHtml(cdata));
          }
        },
        onCloseTag: (tag) => {
          if (skipDepth > 0) {
            if (
              tag === 'script' ||
              tag === 'style' ||
              tag === 'iframe' ||
              tag === 'object' ||
              tag === 'embed'
            ) {
              skipDepth -= 1;
            }
            return;
          }
          if (tag === 'title') {
            inTitle = false;
            return;
          }
          if (tag === 'ac:structured-macro') {
            inCodeMacro = false;
            inCalloutMacro = null;
            out.push('\n');
            return;
          }
          if (tag === 'a' && inLinkHref !== null) {
            const label = escapeMarkdownTextFromHtml(
              linkBuf.trim() || inLinkHref
            );
            const check = classifyUrlSafety(inLinkHref);
            if (
              check.kind === 'blocked-scheme' ||
              check.kind === 'blocked-ssrf'
            ) {
              xssBlocked += 1;
              out.push(label);
            } else {
              out.push(`[${label}](${check.normalized})`);
            }
            inLinkHref = null;
            linkBuf = '';
            return;
          }
          if (tag === 'strong' || tag === 'b') out.push('**');
          else if (tag === 'em' || tag === 'i') out.push('*');
          else if (tag === 'code') out.push('`');
          else if (
            tag === 'p' ||
            tag === 'div' ||
            tag === 'li' ||
            /^h[1-6]$/.test(tag)
          ) {
            out.push('\n');
          }
        },
        onOpenTag: (tag, attrs) => {
          if (
            tag === 'script' ||
            tag === 'style' ||
            tag === 'iframe' ||
            tag === 'object' ||
            tag === 'embed'
          ) {
            xssBlocked += 1;
            skipDepth += 1;
            return;
          }
          if (skipDepth > 0) return;

          for (const k of Object.keys(attrs)) {
            if (/^on[a-z]/i.test(k)) xssBlocked += 1;
          }

          if (tag === 'title') {
            inTitle = true;
            return;
          }
          if (tag === 'ac:structured-macro') {
            const macroName = (attrs['ac:name'] ?? '').toLowerCase();
            if (macroName === 'code') {
              inCodeMacro = true;
            } else if (
              macroName === 'info' ||
              macroName === 'note' ||
              macroName === 'warning' ||
              macroName === 'tip' ||
              macroName === 'panel'
            ) {
              inCalloutMacro = macroName === 'panel' ? 'note' : macroName;
              out.push(`\n> [!${inCalloutMacro}]\n> `);
            } else if (macroName) {
              ledger.push({
                category: 'macro',
                code: `confluence-unsupported-macro:${macroName}`,
                detail: `Confluence macro "${macroName}" has no direct Markdown equivalent.`,
                severity: 'loss',
                sourcePath: entry.path,
                suggestion:
                  'Replace with a Plate block or smart chip after import.',
              });
            }
            return;
          }
          if (tag === 'ri:page' && attrs['ri:content-title']) {
            out.push(`[[${attrs['ri:content-title']}]]`);
            return;
          }
          if (tag === 'a') {
            inLinkHref = attrs.href ?? '';
            linkBuf = '';
            return;
          }
          if (tag === 'img' && attrs.src) {
            const check = classifyUrlSafety(attrs.src);
            if (check.kind === 'relative') {
              out.push(
                `![${escapeMarkdownTextFromHtml(attrs.alt ?? '')}](${check.normalized})`
              );
            } else if (check.kind === 'allowed') {
              externalUrls.add(check.normalized);
              out.push(
                `![${escapeMarkdownTextFromHtml(attrs.alt ?? '')}](${check.normalized})`
              );
            } else {
              xssBlocked += 1;
            }
            return;
          }
          if (/^h([1-6])$/.test(tag)) {
            out.push(`\n${'#'.repeat(Number.parseInt(tag[1], 10))} `);
          } else if (tag === 'strong' || tag === 'b') out.push('**');
          else if (tag === 'em' || tag === 'i') out.push('*');
          else if (tag === 'code') out.push('`');
          else if (tag === 'br') out.push('\n');
          else if (tag === 'li') out.push('- ');
        },
        onText: (text) => {
          if (skipDepth > 0) return;
          if (inTitle) {
            title += text;
            return;
          }
          const safe = escapeMarkdownTextFromHtml(text);
          if (inLinkHref !== null) {
            linkBuf += safe;
          } else if (inCalloutMacro) {
            out.push(safe.replaceAll('\n', '\n> '));
          } else {
            out.push(safe);
          }
        },
      },
      limits
    );

    if (xssBlocked > 0) {
      quarantine.push({
        action: 'stripped',
        category: 'xss',
        code: 'confluence-xss-stripped',
        count: xssBlocked,
        sourcePath: entry.path,
      });
    }

    const base = (entry.path.split('/').pop() ?? entry.path).replace(
      /\.(html|htm|xhtml)$/i,
      ''
    );
    const idMatch = /_(\d+)$/.exec(base);
    documents.push({
      body: out
        .join('')
        .replaceAll(/\n{3,}/g, '\n\n')
        .trim(),
      externalAssetUrls: [...externalUrls],
      sourceId: idMatch?.[1],
      sourcePath: entry.path,
      title:
        title.trim() || base.replace(/_\d+$/, '').replaceAll(/[_-]+/g, ' '),
    });
  }

  return { assets, documents, source: 'confluence' };
}
