import { isAllowedDynamicWordFieldInstruction } from '../../internal/wordFields';
import { el, raw, type XmlChild, type XmlRaw } from '../../internal/xmlWriter';
import type { CompiledInline } from './compileAst';
import {
  mergeRunStyles,
  type OoxmlBuildContext,
  type ScopeContext,
} from './ooxmlContext.internal';
import {
  buildDrawingXml,
  buildRunXml,
  resolvePlaceholderLook,
  wrapReviewRun,
} from './ooxmlDrawing.internal';
import { NS } from './ooxmlPageContext.internal';

const buildPlainTextRun = (text: string, deleted: boolean): XmlRaw =>
  el('w:r', undefined, [
    el(
      deleted ? 'w:delText' : 'w:t',
      text.startsWith(' ') || text.endsWith(' ')
        ? { 'xml:space': 'preserve' }
        : undefined,
      [text]
    ),
  ]);

export const buildInlinesXml = (
  ctx: OoxmlBuildContext,
  inlines: readonly CompiledInline[],
  scope: ScopeContext,
  paragraphStyle: string | undefined,
  hyperlink: boolean,
  inDeletion = false
): XmlRaw[] => {
  const out: XmlRaw[] = [];

  for (const inline of inlines) {
    switch (inline.kind) {
      case 'text': {
        const isInsideDeletion =
          Boolean(inline.reviewRun?.deletion) ||
          (inDeletion &&
            (inline.reviewRun?.insertionsOuterFirst.length ?? 0) === 0);
        const look = mergeRunStyles(
          mergeRunStyles(
            scope.runLook,
            resolvePlaceholderLook(ctx.styles, inline.placeholder)
          ),
          inline.lookMarks
        );

        out.push(
          buildRunXml(
            ctx,
            el(
              isInsideDeletion ? 'w:delText' : 'w:t',
              { 'xml:space': 'preserve' },
              inline.text
            ),
            inline.marks,
            look,
            hyperlink,
            paragraphStyle,
            inline.reviewRun,
            inline.previousMarks
          )
        );
        break;
      }
      case 'lineBreak': {
        out.push(
          buildRunXml(
            ctx,
            el('w:br'),
            undefined,
            scope.runLook,
            hyperlink,
            paragraphStyle,
            inline.reviewRun
          )
        );
        break;
      }
      case 'inlineEquation': {
        if (
          inline.previousOmml &&
          inline.reviewRun?.format &&
          !inline.reviewRun.deletion &&
          inline.reviewRun.insertionsOuterFirst.length === 0
        ) {
          const revAttrs = ctx.revisionAttrs(inline.reviewRun.format);

          out.push(
            el('w:del', revAttrs, [raw(inline.previousOmml)]),
            el('w:ins', revAttrs, [raw(inline.omml)])
          );
          break;
        }
        out.push(wrapReviewRun(ctx, raw(inline.omml), inline.reviewRun));
        break;
      }
      case 'inlineImage': {
        out.push(
          buildRunXml(
            ctx,
            buildDrawingXml(
              ctx,
              inline.image,
              scope.relTarget,
              scope.maximumWidth,
              inline.widthPx,
              inline.heightPx,
              inline.alt
            ),
            undefined,
            undefined,
            hyperlink,
            paragraphStyle,
            inline.reviewRun
          )
        );
        break;
      }
      case 'link': {
        const makeHyperlink = (
          targetKind: 'bookmark' | 'external',
          target: string,
          linkChildren: readonly XmlChild[]
        ): XmlRaw =>
          targetKind === 'bookmark'
            ? el(
                'w:hyperlink',
                {
                  'w:anchor': ctx.resolveBookmarkTarget(target)?.name ?? target,
                },
                linkChildren
              )
            : el(
                'w:hyperlink',
                {
                  'r:id': ctx.addRel(
                    scope.relTarget,
                    NS.hyperlinks,
                    target,
                    'External'
                  ),
                },
                linkChildren
              );

        if (inline.linkRevision) {
          const linkRev = inline.linkRevision;
          const nonCommentChildren = inline.children.filter(
            (c) =>
              c.kind !== 'commentRangeStart' && c.kind !== 'commentRangeEnd'
          );
          const revAttrs = ctx.revisionAttrs(linkRev.revision);
          const delIsLink = linkRev.kind !== 'wrap';
          const insIsLink = linkRev.kind !== 'unwrap';
          const delItems = buildInlinesXml(
            ctx,
            nonCommentChildren,
            scope,
            paragraphStyle,
            delIsLink,
            true
          );
          const insItems = buildInlinesXml(
            ctx,
            inline.children,
            scope,
            paragraphStyle,
            insIsLink,
            inDeletion
          );
          const delKind =
            linkRev.kind === 'urlChange'
              ? linkRev.previousTargetKind
              : inline.targetKind;
          const delTarget =
            linkRev.kind === 'urlChange'
              ? linkRev.previousTarget
              : inline.target;

          out.push(
            el(
              'w:del',
              revAttrs,
              delIsLink
                ? [makeHyperlink(delKind, delTarget, delItems)]
                : delItems
            ),
            el(
              'w:ins',
              revAttrs,
              insIsLink
                ? [makeHyperlink(inline.targetKind, inline.target, insItems)]
                : insItems
            )
          );
          break;
        }

        out.push(
          makeHyperlink(
            inline.targetKind,
            inline.target,
            buildInlinesXml(
              ctx,
              inline.children,
              scope,
              paragraphStyle,
              true,
              inDeletion
            )
          )
        );
        break;
      }
      case 'footnoteReference': {
        out.push(
          wrapReviewRun(
            ctx,
            el('w:r', undefined, [
              el('w:rPr', undefined, [
                el('w:rStyle', { 'w:val': 'FootnoteReference' }),
              ]),
              el('w:footnoteReference', {
                'w:id': inline.id + ctx.footnoteIdOffset,
              }),
            ]),
            inline.reviewRun
          )
        );
        break;
      }
      case 'wordField': {
        const isDeletedField = Boolean(
          inDeletion || inline.reviewRun?.deletion
        );
        const textNode =
          inline.text.length > 0
            ? buildPlainTextRun(inline.text, isDeletedField)
            : null;
        const resolvedInstruction = ctx.resolveWordFieldInstruction(
          inline.instruction
        );

        if (isAllowedDynamicWordFieldInstruction(resolvedInstruction)) {
          const fieldXml = isDeletedField
            ? raw(
                [
                  el('w:r', undefined, [
                    el('w:fldChar', { 'w:fldCharType': 'begin' }),
                  ]),
                  el('w:r', undefined, [
                    el('w:delInstrText', { 'xml:space': 'preserve' }, [
                      ` ${resolvedInstruction} `,
                    ]),
                  ]),
                  el('w:r', undefined, [
                    el('w:fldChar', { 'w:fldCharType': 'separate' }),
                  ]),
                  ...(textNode ? [textNode] : []),
                  el('w:r', undefined, [
                    el('w:fldChar', { 'w:fldCharType': 'end' }),
                  ]),
                ]
                  .map((part) => part.xml)
                  .join('')
              )
            : el('w:fldSimple', { 'w:instr': ` ${resolvedInstruction} ` }, [
                textNode,
              ]);

          out.push(wrapReviewRun(ctx, fieldXml, inline.reviewRun));
        } else {
          out.push(wrapReviewRun(ctx, textNode ?? el('w:r'), inline.reviewRun));
        }
        break;
      }
      case 'mention': {
        const mentionRun = buildPlainTextRun(
          `@${inline.label ?? inline.ref}`,
          Boolean(inDeletion || inline.reviewRun?.deletion)
        );
        const wrappedMention = wrapReviewRun(ctx, mentionRun, inline.reviewRun);

        if (scope.relTarget === 'comments') {
          const atIdx = inline.ref.indexOf('@');
          const encodedRef =
            atIdx > 0 &&
            atIdx < inline.ref.length - 1 &&
            !inline.ref.includes('@', atIdx + 1)
              ? `${encodeURIComponent(inline.ref.slice(0, atIdx))}@${encodeURIComponent(inline.ref.slice(atIdx + 1))}`
              : encodeURIComponent(inline.ref);
          const relId = ctx.addRel(
            'comments',
            NS.hyperlinks,
            `mailto:${encodedRef}`,
            'External'
          );

          out.push(el('w:hyperlink', { 'r:id': relId }, [wrappedMention]));
          break;
        }

        out.push(
          el('w:sdt', undefined, [
            el('w:sdtPr', undefined, [
              el('w:tag', {
                'w:val': `editor:mention:${encodeURIComponent(inline.ref)}`,
              }),
            ]),
            el('w:sdtContent', undefined, [wrappedMention]),
          ])
        );
        break;
      }
      case 'commentRangeStart': {
        out.push(el('w:commentRangeStart', { 'w:id': inline.id }));
        break;
      }
      case 'commentRangeEnd': {
        out.push(
          el('w:commentRangeEnd', { 'w:id': inline.id }),
          el('w:r', undefined, [
            el('w:rPr', undefined, [
              el('w:rStyle', { 'w:val': 'CommentReference' }),
            ]),
            el('w:commentReference', { 'w:id': inline.id }),
          ])
        );
        break;
      }
      case 'bookmarkStart': {
        out.push(
          el('w:bookmarkStart', {
            'w:id': ctx.getReviewBookmarkId(inline.name),
            'w:name': inline.name,
          })
        );
        break;
      }
      case 'bookmarkEnd': {
        out.push(
          el('w:bookmarkEnd', { 'w:id': ctx.getReviewBookmarkId(inline.name) })
        );
        break;
      }
    }
  }

  return out;
};
