import type { Descendant } from '../core/types';
import {
  createImportedElement,
  incrementNodeCount,
  isRecord,
  pickKey,
  readArrayField,
  readBooleanField,
  readOptionalStringField,
  readPositiveWidth,
  readStringField,
  recordDiagnostic,
  warnUnknownKeys,
  withDepth,
} from './import-core.internal';
import { parseInlineHtml } from './import-editorjs-html.internal';
import type { ImportState, UnknownRecord } from './import-types.internal';

const ALIGNMENT_TUNE_KEYS = 'alignment anyTuneName';

type EditorJsMediaSpec = Readonly<{
  fileAllowedKeys: string;
  flags?: readonly string[];
  plateType: 'file' | 'image' | 'mediaEmbed';
}>;

export const EDITORJS_MEDIA_SPEC: Readonly<Record<string, EditorJsMediaSpec>> =
  {
    attaches: { fileAllowedKeys: 'name url', plateType: 'file' },
    embed: { fileAllowedKeys: 'url', plateType: 'mediaEmbed' },
    image: {
      fileAllowedKeys: 'url',
      flags: ['stretched', 'withBackground', 'withBorder'],
      plateType: 'image',
    },
    simpleImage: {
      fileAllowedKeys: 'url',
      flags: ['stretched', 'withBackground', 'withBorder'],
      plateType: 'image',
    },
  };

export const scanEditorJsBlockTunes = (
  state: ImportState,
  rawBlock: UnknownRecord,
  blockPath: string,
  sourceType: string,
  supportsAlignment: boolean
): { path: string; value: unknown } | undefined => {
  if (rawBlock.tunes == null) return undefined;
  if (!isRecord(rawBlock.tunes)) {
    recordDiagnostic(
      state,
      'dropped-property',
      `${blockPath}.tunes`,
      sourceType
    );
    return undefined;
  }
  warnUnknownKeys(
    state,
    rawBlock.tunes,
    `${blockPath}.tunes`,
    sourceType,
    supportsAlignment ? ALIGNMENT_TUNE_KEYS : ''
  );
  if (!supportsAlignment) return undefined;

  const tuneKey =
    rawBlock.tunes.alignment !== undefined
      ? 'alignment'
      : rawBlock.tunes.anyTuneName !== undefined
        ? 'anyTuneName'
        : undefined;
  if (!tuneKey) return undefined;

  const tuneValue = rawBlock.tunes[tuneKey];
  if (!isRecord(tuneValue)) {
    recordDiagnostic(
      state,
      'dropped-property',
      `${blockPath}.tunes.${tuneKey}`,
      sourceType
    );
    return undefined;
  }
  warnUnknownKeys(
    state,
    tuneValue,
    `${blockPath}.tunes.${tuneKey}`,
    sourceType,
    'alignment'
  );
  return {
    path: `${blockPath}.tunes.${tuneKey}.alignment`,
    value: tuneValue.alignment,
  };
};

export const buildHtmlParagraphs = (
  state: ImportState,
  blockPath: string,
  sourceType: string,
  entries: ReadonlyArray<
    Readonly<{
      alwaysEmit?: boolean;
      emitWhenEmpty?: boolean;
      key: string;
      keyMap?: Readonly<Record<string, string>>;
      props?: Readonly<UnknownRecord>;
      value: unknown;
    }>
  >
): Descendant[] => {
  const paragraphs: Descendant[] = [];
  for (const entry of entries) {
    const fieldPath = `${blockPath}.data.${entry.key}`;
    const text = readStringField(state, entry.value, fieldPath, sourceType);
    if (
      entry.alwaysEmit ||
      text.trim() ||
      (entry.emitWhenEmpty && paragraphs.length === 0)
    ) {
      paragraphs.push(
        createImportedElement(
          'paragraph',
          blockPath,
          sourceType,
          entry.props,
          parseInlineHtml(state, text, fieldPath, sourceType),
          entry.keyMap
        )
      );
    }
  }
  return paragraphs;
};

export const convertEditorJsListItems = (
  state: ImportState,
  items: readonly unknown[],
  listType: 'bulleted' | 'numbered' | 'task',
  indent: number,
  path: string,
  initialStart?: number
): Descendant[] => {
  const converted: Descendant[] = [];
  let listStart = initialStart;

  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    const itemPath = `${path}[${index}]`;
    incrementNodeCount(state, itemPath, 'listItem');

    const paragraphProps: UnknownRecord = { indent, listStart, listType };

    if (typeof item === 'string') {
      if (listType === 'task') paragraphProps.checked = false;
      converted.push(
        createImportedElement(
          'paragraph',
          itemPath,
          'list',
          paragraphProps,
          parseInlineHtml(state, item, itemPath, 'list')
        )
      );
      listStart = undefined;
    } else if (isRecord(item)) {
      warnUnknownKeys(
        state,
        item,
        itemPath,
        'list',
        'checked content items meta text'
      );
      const textKey = pickKey(item, 'content', 'text');
      const rawText = readStringField(
        state,
        item[textKey],
        `${itemPath}.${textKey}`,
        'list'
      );
      const meta = isRecord(item.meta) ? item.meta : undefined;
      if (item.meta != null && !meta) {
        recordDiagnostic(state, 'dropped-property', `${itemPath}.meta`, 'list');
      }
      if (meta) {
        warnUnknownKeys(
          state,
          meta,
          `${itemPath}.meta`,
          'list',
          listType === 'task' ? 'checked' : ''
        );
      }
      if (listType === 'task') {
        const metaChecked =
          meta?.checked !== undefined
            ? readBooleanField(
                state,
                meta.checked,
                `${itemPath}.meta.checked`,
                'list'
              )
            : undefined;
        const itemChecked =
          metaChecked === undefined
            ? readBooleanField(
                state,
                item.checked,
                `${itemPath}.checked`,
                'list'
              )
            : undefined;
        paragraphProps.checked = metaChecked ?? itemChecked ?? false;
      }
      converted.push(
        createImportedElement(
          'paragraph',
          itemPath,
          'list',
          paragraphProps,
          parseInlineHtml(state, rawText, `${itemPath}.${textKey}`, 'list')
        )
      );
      listStart = undefined;
      const nestedItems = readArrayField(
        state,
        item.items,
        `${itemPath}.items`,
        'list'
      );
      if (nestedItems.length > 0) {
        converted.push(
          ...withDepth(state, itemPath, 'list', () =>
            convertEditorJsListItems(
              state,
              nestedItems,
              listType,
              indent + 1,
              `${itemPath}.items`
            )
          )
        );
      }
    } else {
      recordDiagnostic(state, 'unsupported-node', itemPath, 'list');
    }
  }

  return converted;
};

export const convertEditorJsTable = (
  state: ImportState,
  data: UnknownRecord,
  blockPath: string,
  sourceType: string,
  id: unknown
): Descendant => {
  if (data.stretched != null && data.stretched !== false) {
    recordDiagnostic(
      state,
      'dropped-property',
      `${blockPath}.data.stretched`,
      sourceType
    );
  }
  const withHeadings =
    readBooleanField(
      state,
      data.withHeadings,
      `${blockPath}.data.withHeadings`,
      sourceType
    ) === true;
  const rawContent = readArrayField(
    state,
    data.content,
    `${blockPath}.data.content`,
    sourceType
  );
  const rows: Descendant[] = [];
  for (let rowIndex = 0; rowIndex < rawContent.length; rowIndex += 1) {
    const rawRow = rawContent[rowIndex];
    const rowPath = `${blockPath}.data.content[${rowIndex}]`;
    if (!Array.isArray(rawRow)) {
      recordDiagnostic(state, 'unsupported-node', rowPath, 'table');
      continue;
    }
    incrementNodeCount(state, rowPath, 'tableRow');
    const cells: Descendant[] = [];
    for (let cellIndex = 0; cellIndex < rawRow.length; cellIndex += 1) {
      const rawCell = rawRow[cellIndex];
      const cellPath = `${rowPath}[${cellIndex}]`;
      incrementNodeCount(state, cellPath, 'tableCell');
      if (typeof rawCell !== 'string') {
        recordDiagnostic(state, 'unsupported-node', cellPath, 'table');
      }
      cells.push(
        createImportedElement(
          'tableCell',
          cellPath,
          sourceType,
          withHeadings && rowIndex === 0 ? { header: true } : undefined,
          parseInlineHtml(
            state,
            typeof rawCell === 'string' ? rawCell : '',
            cellPath,
            'table'
          )
        )
      );
    }
    rows.push(
      createImportedElement('tableRow', rowPath, sourceType, undefined, cells)
    );
  }
  return createImportedElement('table', blockPath, sourceType, { id }, rows);
};

export const convertEditorJsMedia = (
  state: ImportState,
  data: UnknownRecord,
  blockPath: string,
  sourceType: string,
  id: unknown,
  spec: EditorJsMediaSpec
): Descendant => {
  if (spec.flags) {
    for (const flagKey of spec.flags) {
      if (data[flagKey] != null && data[flagKey] !== false) {
        recordDiagnostic(
          state,
          'dropped-property',
          `${blockPath}.data.${flagKey}`,
          sourceType
        );
      }
    }
  }
  const fileRecord = isRecord(data.file) ? data.file : undefined;
  if (data.file != null && !fileRecord) {
    recordDiagnostic(
      state,
      'dropped-property',
      `${blockPath}.data.file`,
      sourceType
    );
  }
  if (fileRecord) {
    warnUnknownKeys(
      state,
      fileRecord,
      `${blockPath}.data.file`,
      sourceType,
      spec.fileAllowedKeys
    );
  }
  let attachName: string | undefined;
  if (spec.plateType === 'file') {
    const titleStr = readOptionalStringField(
      state,
      data.title,
      `${blockPath}.data.title`,
      sourceType
    );
    const fileNameStr = readOptionalStringField(
      state,
      fileRecord?.name,
      `${blockPath}.data.file.name`,
      sourceType
    );
    if (titleStr && fileNameStr && titleStr !== fileNameStr) {
      recordDiagnostic(
        state,
        'dropped-property',
        `${blockPath}.data.file.name`,
        sourceType
      );
    }
    attachName = titleStr ?? fileNameStr;
  }
  const embedKey = pickKey(data, 'embed', 'source');
  const rawUrl =
    spec.plateType === 'mediaEmbed'
      ? (data.embed ?? data.source)
      : fileRecord
        ? fileRecord.url
        : data.url;
  const urlKey =
    spec.plateType === 'mediaEmbed'
      ? `data.${embedKey}`
      : fileRecord
        ? 'data.file.url'
        : 'data.url';
  const caption = readStringField(
    state,
    data.caption,
    `${blockPath}.data.caption`,
    sourceType
  );
  return createImportedElement(
    spec.plateType,
    blockPath,
    sourceType,
    {
      id,
      name: attachName,
      provider:
        spec.plateType === 'mediaEmbed'
          ? readOptionalStringField(
              state,
              data.service,
              `${blockPath}.data.service`,
              sourceType
            )
          : undefined,
      url: rawUrl,
      width:
        spec.plateType === 'mediaEmbed'
          ? readPositiveWidth(
              state,
              data.width,
              `${blockPath}.data.width`,
              sourceType
            )
          : undefined,
    },
    caption
      ? parseInlineHtml(state, caption, `${blockPath}.data.caption`, sourceType)
      : undefined,
    { url: urlKey }
  );
};
