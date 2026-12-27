import { throwIfDocxAborted } from '../../internal/abort';
import {
  docxLossyContent,
  docxResourceOmitted,
} from '../../internal/diagnostics';
import type { DocxDiagnostic } from '../../internal/types';
import type {
  CompiledBlockCommon,
  CompiledCommentMarker,
  CompiledInline,
  CompiledLinkRevision,
  PendingBlockBase,
  PendingInline,
} from './compileAstTypes';
import type { CapturedOutputOptions } from './exportTypes';
import { renderLatexToOmml } from './mathOmml';
import { resolveDocxImage, resolveDocxLinkUrl } from './outputSafety';

export type ResolveAsyncOptions = Pick<
  CapturedOutputOptions,
  'allowRemoteImages' | 'blobs' | 'renderMathML' | 'signal'
>;

const splitNewlinesInText = (
  inline: Extract<PendingInline, { kind: 'text' }>
): CompiledInline[] => {
  const { lookMarks, marks, placeholder, previousMarks, reviewRun, text } =
    inline;

  if (!/[\r\n]/.test(text)) {
    return [
      {
        kind: 'text',
        ...(lookMarks ? { lookMarks } : {}),
        ...(marks ? { marks } : {}),
        ...(placeholder !== undefined ? { placeholder } : {}),
        ...(previousMarks ? { previousMarks } : {}),
        ...(reviewRun ? { reviewRun } : {}),
        text,
      },
    ];
  }
  const parts = text.split(/\r\n?|\n/);
  const out: CompiledInline[] = [];

  parts.forEach((part, index) => {
    if (part.length > 0 || parts.length === 1) {
      out.push({
        kind: 'text',
        ...(lookMarks ? { lookMarks } : {}),
        ...(marks ? { marks } : {}),
        ...(placeholder !== undefined ? { placeholder } : {}),
        ...(previousMarks ? { previousMarks } : {}),
        ...(reviewRun ? { reviewRun } : {}),
        text: part,
      });
    }
    if (index < parts.length - 1) {
      out.push({
        kind: 'lineBreak',
        ...(reviewRun ? { reviewRun } : {}),
      });
    }
  });

  return out;
};

export const hasPlainText = (inlines: readonly CompiledInline[]): boolean =>
  inlines.some((inline) => {
    if (inline.kind === 'text') return inline.text.trim().length > 0;
    if (inline.kind === 'link') return hasPlainText(inline.children);

    return false;
  });

export const stripPendingMeta = <T extends PendingBlockBase>(
  block: T
): Omit<T, 'roots' | 'sourcePath' | 'sourceRoot' | 'voidAnchors'> &
  CompiledBlockCommon => {
  const {
    roots: _roots,
    sourcePath: _sourcePath,
    sourceRoot: _sourceRoot,
    voidAnchors,
    ...rest
  } = block;
  const commentMarkers = voidAnchors?.filter(
    (inline): inline is CompiledCommentMarker =>
      inline.kind === 'commentRangeStart' || inline.kind === 'commentRangeEnd'
  );

  return {
    ...rest,
    ...(commentMarkers?.length ? { commentMarkers } : {}),
  };
};

export const resolveInlinesAsync = async (
  inlines: readonly PendingInline[],
  options: ResolveAsyncOptions,
  diagnostics: DocxDiagnostic[]
): Promise<CompiledInline[]> => {
  const out: CompiledInline[] = [];

  for (const inline of inlines) {
    throwIfDocxAborted(options.signal);
    switch (inline.kind) {
      case 'voidAnchor': {
        break;
      }
      case 'text': {
        out.push(...splitNewlinesInText(inline));
        break;
      }
      case 'footnoteReference': {
        if (inline.id !== undefined) {
          out.push({ ...inline, id: inline.id });
        } else {
          diagnostics.push(
            docxLossyContent({
              feature: 'footnote',
              message: `Footnote reference "${inline.ref}" has no matching definition in the document body and was exported as plain text.`,
            })
          );
          out.push({
            kind: 'text',
            marks: { script: 'sup' },
            ...(inline.reviewRun ? { reviewRun: inline.reviewRun } : {}),
            text: `[${inline.ref}]`,
          });
        }
        break;
      }
      case 'lineBreak':
      case 'wordField':
      case 'mention':
      case 'commentRangeStart':
      case 'commentRangeEnd':
      case 'bookmarkStart':
      case 'bookmarkEnd': {
        out.push(inline);
        break;
      }
      case 'link': {
        const resolvedChildren = await resolveInlinesAsync(
          inline.children,
          options,
          diagnostics
        );
        const link = resolveDocxLinkUrl(inline.url);

        if (link.kind === 'unwrapped') {
          if (link.diagnostic) diagnostics.push(link.diagnostic);
          out.push(...resolvedChildren);
        } else {
          let compiledLinkRev: CompiledLinkRevision | undefined;

          if (inline.linkRevision) {
            if (inline.linkRevision.kind === 'urlChange') {
              const prevLink = resolveDocxLinkUrl(
                inline.linkRevision.previousUrl
              );

              if (prevLink.kind !== 'unwrapped') {
                compiledLinkRev = {
                  kind: 'urlChange',
                  previousTarget: prevLink.target,
                  previousTargetKind: prevLink.kind,
                  revision: inline.linkRevision.revision,
                };
              }
            } else {
              compiledLinkRev = inline.linkRevision;
            }
          }
          out.push({
            children: resolvedChildren,
            kind: 'link',
            ...(compiledLinkRev ? { linkRevision: compiledLinkRev } : {}),
            target: link.target,
            targetKind: link.kind,
          });
        }
        break;
      }
      case 'inlineEquation': {
        const { omml } = await renderLatexToOmml(
          inline.latex,
          'inline',
          options.renderMathML
        );
        const previousRendered = inline.previousLatex
          ? await renderLatexToOmml(
              inline.previousLatex,
              'inline',
              options.renderMathML
            )
          : undefined;
        const previousOmml = previousRendered?.omml;

        throwIfDocxAborted(options.signal);
        out.push({
          kind: 'inlineEquation',
          latex: inline.latex,
          omml,
          ...(previousOmml ? { previousOmml } : {}),
          ...(inline.reviewRun ? { reviewRun: inline.reviewRun } : {}),
        });
        break;
      }
      case 'inlineImage': {
        const resolution = await resolveDocxImage(inline.url, options);

        if (resolution.ok) {
          const { url: _url, ...rest } = inline;

          out.push({ ...rest, image: resolution.image });
        } else {
          const alt = inline.alt?.trim() ?? '';

          diagnostics.push(
            docxResourceOmitted({
              feature: 'image',
              impact:
                resolution.unsafeScript && alt.length > 0
                  ? 'lossless'
                  : 'lossy',
              message: `An image was omitted because ${resolution.reason}.`,
            })
          );
          if (alt.length > 0) {
            out.push({
              kind: 'text',
              ...(inline.reviewRun ? { reviewRun: inline.reviewRun } : {}),
              text: alt,
            });
          }
        }
        break;
      }
    }
  }

  return out;
};
