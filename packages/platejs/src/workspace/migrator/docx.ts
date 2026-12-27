import { sha256HexSync } from '../../internal/edge-crypto';
import { readMigrationArchiveSafe } from './archive';
import { classifyUrlSafety, escapeMarkdownTextFromHtml } from './markdown';
import { scanMigrationXmlSafe } from './markup';
import { sanitizeMigratedSegment } from './paths';
import { type ResolvedMigrationLimits, UTF8_DECODER_LENIENT } from './policy';
import { getEntryBytes, inferMimeTypeFromPath } from './sources';
import { formatMarkdownTable } from './tables';
import type {
  LossFidelityEntry,
  MigrationInputEntry,
  NormalizedSourceAsset,
  NormalizedSourceDocument,
  NormalizedSourceTable,
  NormalizedWorkspaceInput,
  QuarantineFinding,
} from './types';

export async function extractDocxEntries(
  entries: readonly MigrationInputEntry[],
  limits: ResolvedMigrationLimits,
  ledger: LossFidelityEntry[],
  quarantine: QuarantineFinding[]
): Promise<NormalizedWorkspaceInput> {
  const documents: NormalizedSourceDocument[] = [];
  const tables: NormalizedSourceTable[] = [];
  const assets: NormalizedSourceAsset[] = [];

  for (const entry of entries) {
    if (!entry.path.toLowerCase().endsWith('.docx')) continue;
    const docxBytes = getEntryBytes(entry);
    // Unpack each .docx at nesting depth 0 (never recursively inflating nested zips)
    const pkg = await readMigrationArchiveSafe(
      docxBytes,
      { ...limits, maxZipNestingDepth: 0 },
      { unpackNestedZips: false }
    );
    const byPath = new Map<string, Uint8Array>();
    for (const part of pkg.entries) {
      byPath.set(part.path.toLowerCase(), part.bytes);
    }

    // 1. Detect VBA macros & ActiveX across parts and [Content_Types].xml
    let hasMacroOrActiveX = false;
    const contentTypesBytes = byPath.get('[content_types].xml');
    if (contentTypesBytes) {
      const ctXml = UTF8_DECODER_LENIENT.decode(contentTypesBytes);
      if (/vbaProject|macroEnabled|activeX/i.test(ctXml)) {
        hasMacroOrActiveX = true;
      }
    }
    for (const partPath of byPath.keys()) {
      if (
        partPath.includes('vbaproject') ||
        partPath.includes('vbadata') ||
        partPath.startsWith('activex/') ||
        partPath.includes('/activex/')
      ) {
        hasMacroOrActiveX = true;
      }
    }

    // 2. Scan ALL *.rels parts for external template/OLE injection & collect hyperlinks/images
    let mainDocPath = 'word/document.xml';
    const rootRelsBytes = byPath.get('_rels/.rels');
    if (rootRelsBytes) {
      const rootRelsXml = UTF8_DECODER_LENIENT.decode(rootRelsBytes);
      scanMigrationXmlSafe(
        rootRelsXml,
        {
          onOpenTag: (tag, attrs) => {
            if (
              tag.toLowerCase().endsWith('relationship') &&
              attrs.Type?.toLowerCase().includes('officedocument') &&
              attrs.Target
            ) {
              mainDocPath = attrs.Target.replace(/^\/+/, '').toLowerCase();
            }
          },
        },
        { limits, mode: 'docx' }
      );
    }

    const docRels = new Map<
      string,
      Readonly<{ target: string; type: string }>
    >();
    let blockedExternalRels = 0;

    for (const [partPath, partBytes] of byPath.entries()) {
      if (!partPath.endsWith('.rels')) continue;
      const relsXml = UTF8_DECODER_LENIENT.decode(partBytes);
      const isDocRels =
        partPath ===
        mainDocPath.replace(/([^/]+)$/, '_rels/$1.rels').toLowerCase();
      scanMigrationXmlSafe(
        relsXml,
        {
          onOpenTag: (tag, attrs) => {
            if (!tag.toLowerCase().endsWith('relationship')) return;
            const target = attrs.Target ?? '';
            const relType = (attrs.Type ?? '').toLowerCase();
            const isExternal =
              (attrs.TargetMode ?? '').toLowerCase() === 'external';

            if (
              relType.includes('vbaproject') ||
              relType.includes('wordvbadata') ||
              relType.includes('activex') ||
              relType.endsWith('/control')
            ) {
              hasMacroOrActiveX = true;
            }
            if (isExternal) {
              // Template injection (attachedTemplate) and external OLE objects are always blocked.
              if (
                relType.includes('attachedtemplate') ||
                relType.includes('oleobject') ||
                relType.includes('frame')
              ) {
                blockedExternalRels += 1;
                return;
              }
              const urlCheck = classifyUrlSafety(target);
              if (
                urlCheck.kind === 'blocked-scheme' ||
                urlCheck.kind === 'blocked-ssrf'
              ) {
                blockedExternalRels += 1;
                return;
              }
            }
            if (isDocRels && attrs.Id) {
              docRels.set(attrs.Id, { target, type: relType });
            }
          },
        },
        { limits, mode: 'docx' }
      );
    }

    if (hasMacroOrActiveX) {
      quarantine.push({
        action: 'quarantined',
        category: 'macro-vba',
        code: 'docx-vba-macro-quarantined',
        count: 1,
        sourcePath: entry.path,
      });
      ledger.push({
        category: 'security',
        code: 'docx-vba-macro-quarantined',
        detail:
          'Quarantined VBA macro or ActiveX payload inside .docx package.',
        severity: 'quarantined',
        sourcePath: entry.path,
      });
    }

    if (blockedExternalRels > 0) {
      quarantine.push({
        action: 'blocked',
        category: 'ssrf',
        code: 'docx-external-relationship-blocked',
        count: blockedExternalRels,
        sourcePath: entry.path,
      });
      ledger.push({
        category: 'security',
        code: 'docx-external-relationship-blocked',
        detail: `Blocked ${blockedExternalRels} external template, OLE, or unsafe .docx relationship(s).`,
        severity: 'quarantined',
        sourcePath: entry.path,
      });
    }

    // 3. Parse styles.xml for localized heading style IDs
    const headingStyles = new Map<string, number>();
    const stylesBytes = byPath.get('word/styles.xml');
    if (stylesBytes) {
      let currentStyleId = '';
      scanMigrationXmlSafe(
        UTF8_DECODER_LENIENT.decode(stylesBytes),
        {
          onCloseTag: (t) => {
            if (t.toLowerCase() === 'w:style') currentStyleId = '';
          },
          onOpenTag: (t, attrs) => {
            const lt = t.toLowerCase();
            if (lt === 'w:style') currentStyleId = attrs['w:styleId'] ?? '';
            else if (lt === 'w:name' && currentStyleId && attrs['w:val']) {
              const hm = /^heading\s*([1-6])$/i.exec(attrs['w:val'].trim());
              if (hm) {
                headingStyles.set(currentStyleId, Number.parseInt(hm[1], 10));
              }
            }
          },
        },
        { limits, mode: 'docx' }
      );
    }

    // 4. Extract media files under word/media/
    const mediaMap = new Map<string, string>();
    for (const [partPath, partBytes] of byPath.entries()) {
      if (!partPath.startsWith('word/media/')) continue;
      if (partBytes.byteLength > limits.maxAssetBytes) continue;
      const hash = sha256HexSync(partBytes).slice(0, 8);
      const fileName = sanitizeMigratedSegment(
        partPath.slice('word/media/'.length)
      );
      const assetPath = `assets/${hash}-${fileName}`;
      mediaMap.set(partPath.slice('word/'.length), assetPath);
      assets.push({
        bytes: partBytes,
        mimeType: inferMimeTypeFromPath(assetPath),
        sourcePath: assetPath,
      });
    }

    // 5. Parse word/document.xml merging split <w:t> runs cleanly per paragraph and table cell
    const docXmlBytes = byPath.get(mainDocPath);
    if (!docXmlBytes) {
      ledger.push({
        category: 'format',
        code: 'docx-missing-main-document',
        detail:
          'Skipped .docx archive with no readable main document XML part.',
        severity: 'loss',
        sourcePath: entry.path,
      });
      continue;
    }

    const blocks: string[] = [];
    let currentPara = '';
    let paraHeading = 0;
    let paraIsList = false;
    let inRun = false;
    let runBold = false;
    let runItalic = false;
    let runText = '';
    let inText = false;
    let activeHyperlinkTarget: string | null = null;
    let hyperlinkBuf = '';
    let inTable = false;
    let currentTableRows: string[][] = [];
    let currentRow: string[] = [];
    let currentCellText = '';

    scanMigrationXmlSafe(
      UTF8_DECODER_LENIENT.decode(docXmlBytes),
      {
        onCloseTag: (t) => {
          const lt = t.toLowerCase();
          if (lt === 'w:t') {
            inText = false;
          } else if (lt === 'w:r') {
            let formatted = escapeMarkdownTextFromHtml(runText);
            if (formatted.trim().length > 0) {
              if (runBold) formatted = `**${formatted}**`;
              if (runItalic) formatted = `*${formatted}*`;
            }
            if (activeHyperlinkTarget !== null) hyperlinkBuf += formatted;
            else if (inTable) currentCellText += formatted;
            else currentPara += formatted;
            inRun = false;
            runBold = false;
            runItalic = false;
            runText = '';
          } else if (lt === 'w:hyperlink' && activeHyperlinkTarget !== null) {
            const linkMd = `[${hyperlinkBuf.trim() || activeHyperlinkTarget}](${activeHyperlinkTarget})`;
            if (inTable) currentCellText += linkMd;
            else currentPara += linkMd;
            activeHyperlinkTarget = null;
            hyperlinkBuf = '';
          } else if (lt === 'w:tc' && inTable) {
            currentRow.push(currentCellText.trim());
            currentCellText = '';
          } else if (lt === 'w:tr' && inTable) {
            if (currentRow.length > 0) currentTableRows.push(currentRow);
            currentRow = [];
          } else if (lt === 'w:tbl' && inTable) {
            inTable = false;
            const colCount = currentTableRows.reduce(
              (max, row) => Math.max(max, row.length),
              0
            );
            if (currentTableRows.length >= 2 && colCount >= 2) {
              const headers = Array.from(
                { length: colCount },
                (_, idx) => currentTableRows[0][idx] || `Col ${idx + 1}`
              );
              const tableRows: Array<Record<string, string>> = [];
              for (let r = 1; r < currentTableRows.length; r += 1) {
                const rowObj: Record<string, string> = {};
                for (let c = 0; c < headers.length; c += 1) {
                  rowObj[headers[c]] = currentTableRows[r][c] ?? '';
                }
                tableRows.push(rowObj);
              }
              const baseStem = (
                entry.path.split('/').pop() ?? entry.path
              ).replace(/\.docx$/i, '');
              tables.push({
                name: `${baseStem} Table ${tables.length + 1}`,
                rows: tableRows,
                sourcePath: entry.path,
              });
              blocks.push(
                formatMarkdownTable(headers, currentTableRows.slice(1))
              );
            } else if (currentTableRows.length > 0 && colCount > 0) {
              const nonEmptyRows = currentTableRows
                .map((row) => row.map((cell) => cell.trim()))
                .filter((row) => row.some((cell) => cell.length > 0));
              if (nonEmptyRows.length > 0) {
                if (colCount === 1 && nonEmptyRows.length === 1) {
                  blocks.push(nonEmptyRows[0][0]);
                } else {
                  const headers = Array.from(
                    { length: colCount },
                    (_, idx) => nonEmptyRows[0][idx] || `Col ${idx + 1}`
                  );
                  blocks.push(
                    formatMarkdownTable(headers, nonEmptyRows.slice(1))
                  );
                }
              }
            }
            currentTableRows = [];
          } else if (lt === 'w:p' && !inTable) {
            const trimmed = currentPara.trim();
            if (trimmed.length > 0) {
              if (paraHeading > 0) {
                blocks.push(`${'#'.repeat(paraHeading)} ${trimmed}`);
              } else if (paraIsList) {
                blocks.push(`- ${trimmed}`);
              } else {
                blocks.push(trimmed);
              }
            }
            currentPara = '';
            paraHeading = 0;
            paraIsList = false;
          }
        },
        onOpenTag: (t, attrs) => {
          const lt = t.toLowerCase();
          if (lt === 'w:tbl') {
            inTable = true;
            currentTableRows = [];
          } else if (lt === 'w:tr' && inTable) {
            currentRow = [];
          } else if (lt === 'w:tc' && inTable) {
            currentCellText = '';
          } else if (lt === 'w:pStyle') {
            const val = attrs['w:val'] ?? '';
            const mapped = headingStyles.get(val);
            if (mapped) {
              paraHeading = mapped;
            } else {
              const hm = /^Heading([1-6])$/i.exec(val);
              if (hm) paraHeading = Number.parseInt(hm[1], 10);
            }
          } else if (lt === 'w:numPr') {
            paraIsList = true;
          } else if (lt === 'w:r') {
            inRun = true;
            runBold = false;
            runItalic = false;
            runText = '';
          } else if (lt === 'w:b' && inRun && attrs['w:val'] !== '0') {
            runBold = true;
          } else if (lt === 'w:i' && inRun && attrs['w:val'] !== '0') {
            runItalic = true;
          } else if (lt === 'w:t' && inRun) {
            inText = true;
          } else if (lt === 'w:hyperlink' && attrs['r:id']) {
            const rel = docRels.get(attrs['r:id']);
            if (rel) {
              activeHyperlinkTarget = rel.target;
              hyperlinkBuf = '';
            }
          } else if (lt === 'a:blip' && attrs['r:embed']) {
            const rel = docRels.get(attrs['r:embed']);
            if (rel) {
              const mappedAsset = mediaMap.get(rel.target.toLowerCase());
              if (mappedAsset) {
                currentPara += `![[${mappedAsset}]]`;
              }
            }
          }
        },
        onText: (text) => {
          if (inText) runText += text;
        },
      },
      { limits, mode: 'docx' }
    );

    const baseName = (entry.path.split('/').pop() ?? entry.path).replace(
      /\.docx$/i,
      ''
    );
    documents.push({
      body: blocks.join('\n\n').trim(),
      sourcePath: entry.path,
      title: baseName,
    });
  }

  return { assets, documents, source: 'docx', tables };
}
