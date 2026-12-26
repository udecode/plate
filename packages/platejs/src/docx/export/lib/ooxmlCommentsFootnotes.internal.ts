import { el, xmlDocument, type XmlRaw } from '../../internal/xmlWriter';
import type {
  CompiledComment,
  CompiledDocxDocument,
  CompiledFootnote,
} from './compileAst';
import { buildBlocksXml } from './ooxmlBlocks.internal';
import type { OoxmlBuildContext, ScopeContext } from './ooxmlContext.internal';
import { NS } from './ooxmlPageContext.internal';
import { buildParagraphXml } from './ooxmlParagraphs.internal';
import {
  collectReviewAuthorsFromBlocks,
  stampCommentLastParagraphId,
} from './ooxmlReviewWalkers.internal';

export type BuiltCommentsAndPeopleParts = Readonly<{
  commentsExtendedXml?: string;
  commentsExtensibleXml?: string;
  commentsIdsXml?: string;
  commentsXml?: string;
  peopleXml?: string;
}>;

const registerDocPart = (
  ctx: OoxmlBuildContext,
  id: string,
  fileName: string,
  relType: string,
  contentType: string
): void => {
  ctx.documentRels.push({ id, target: fileName, type: relType });
  ctx.extraOverrides.push({ contentType, partName: `/word/${fileName}` });
};

const toIsoUtc = (rawDate: string | null | undefined): string | undefined => {
  const ms = rawDate ? Date.parse(rawDate) : Number.NaN;

  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
};

export const buildCommentsAndPeopleParts = (
  ctx: OoxmlBuildContext,
  compiled: CompiledDocxDocument
): BuiltCommentsAndPeopleParts => {
  let commentsXml: string | undefined;
  let commentsExtendedXml: string | undefined;
  let commentsIdsXml: string | undefined;
  let commentsExtensibleXml: string | undefined;
  let peopleXml: string | undefined;

  const peopleAuthors = new Set<string>();

  collectReviewAuthorsFromBlocks(compiled.blocks, peopleAuthors);
  for (const blocks of compiled.storyBlocks?.values() ?? []) {
    collectReviewAuthorsFromBlocks(blocks, peopleAuthors);
  }
  for (const footnote of compiled.footnotes) {
    collectReviewAuthorsFromBlocks(footnote.blocks, peopleAuthors);
  }
  for (const { comment } of compiled.comments) {
    if (comment.author?.name) peopleAuthors.add(comment.author.name);
  }

  if (compiled.comments.length > 0) {
    const commentScope: ScopeContext = {
      inQuote: false,
      maximumWidth: ctx.availableDocumentSpace,
      paragraphStyle: 'CommentText',
      relTarget: 'comments',
    };
    const annotationRefRun = el('w:r', undefined, [
      el('w:rPr', undefined, [el('w:rStyle', { 'w:val': 'CommentReference' })]),
      el('w:annotationRef'),
    ]);
    const commentNodes = compiled.comments.map((item: CompiledComment) => {
      const [first, ...rest] = item.blocks;
      const rawBlocks =
        first?.kind === 'paragraph' && !first.listItem
          ? [
              buildParagraphXml(
                ctx,
                first,
                commentScope,
                undefined,
                undefined,
                undefined,
                [annotationRefRun]
              ),
              ...buildBlocksXml(ctx, rest, commentScope),
            ]
          : buildBlocksXml(ctx, item.blocks, commentScope);

      return el(
        'w:comment',
        {
          ...(item.comment.author
            ? {
                'w:author': item.comment.author.name,
                ...(item.comment.author.initials
                  ? { 'w:initials': item.comment.author.initials }
                  : {}),
              }
            : {}),
          ...(item.comment.createdAt
            ? { 'w:date': item.comment.createdAt }
            : {}),
          'w:id': item.id,
        },
        stampCommentLastParagraphId(rawBlocks, item.paragraphId)
      );
    });

    commentsXml = xmlDocument(
      el(
        'w:comments',
        {
          'xmlns:a': NS.a,
          'xmlns:m': NS.m,
          'xmlns:pic': NS.pic,
          'xmlns:r': NS.r,
          'xmlns:w': NS.w,
          'xmlns:w14': NS.w14,
          'xmlns:wp': NS.wp,
        },
        commentNodes
      )
    );
    registerDocPart(
      ctx,
      'rIdComments',
      'comments.xml',
      `${NS.r}/comments`,
      'application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml'
    );

    const paraByCommentId = new Map(
      compiled.comments.map((item) => [item.comment.id, item.paragraphId])
    );

    commentsExtendedXml = xmlDocument(
      el(
        'w15:commentsEx',
        { 'xmlns:w15': NS.w15 },
        compiled.comments.map(({ comment, paragraphId }) => {
          const parent = comment.parentId
            ? paraByCommentId.get(comment.parentId)
            : undefined;

          return el('w15:commentEx', {
            ...(comment.resolved !== null
              ? { 'w15:done': comment.resolved ? '1' : '0' }
              : {}),
            'w15:paraId': paragraphId,
            ...(parent ? { 'w15:paraIdParent': parent } : {}),
          });
        })
      )
    );
    registerDocPart(
      ctx,
      'rIdCommentsExtended',
      'commentsExtended.xml',
      'http://schemas.microsoft.com/office/2011/relationships/commentsExtended',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.commentsExtended+xml'
    );

    const usedDurableIds = new Set(
      compiled.comments
        .map(({ comment }) => comment.durableId?.toUpperCase())
        .filter((id): id is string => Boolean(id))
    );
    let nextDurableSeq = 0x10_00_00_01;
    const formatHexId = (n: number) =>
      n.toString(16).toUpperCase().padStart(8, '0');
    const resolvedCommentsWithDurable = compiled.comments.map((item) => {
      if (item.comment.durableId) {
        return { ...item, resolvedDurableId: item.comment.durableId };
      }
      let candidate = formatHexId(nextDurableSeq);

      while (usedDurableIds.has(candidate)) {
        nextDurableSeq += 1;
        candidate = formatHexId(nextDurableSeq);
      }
      usedDurableIds.add(candidate);
      nextDurableSeq += 1;

      return { ...item, resolvedDurableId: candidate };
    });

    commentsIdsXml = xmlDocument(
      el(
        'w16cid:commentsIds',
        { 'xmlns:w16cid': NS.w16cid },
        resolvedCommentsWithDurable.map(({ paragraphId, resolvedDurableId }) =>
          el('w16cid:commentId', {
            'w16cid:durableId': resolvedDurableId,
            'w16cid:paraId': paragraphId,
          })
        )
      )
    );
    registerDocPart(
      ctx,
      'rIdCommentsIds',
      'commentsIds.xml',
      'http://schemas.microsoft.com/office/2016/09/relationships/commentsIds',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.commentsIds+xml'
    );

    commentsExtensibleXml = xmlDocument(
      el(
        'w16cex:commentsExtensible',
        { 'xmlns:w16cex': NS.w16cex },
        resolvedCommentsWithDurable.map(({ comment, resolvedDurableId }) => {
          const dateUtc = toIsoUtc(comment.createdAt);
          const reactionNodes =
            comment.reactions && comment.reactions.length > 0
              ? [
                  el('w16cex:extLst', undefined, [
                    el(
                      'w16cex:ext',
                      {
                        uri: 'http://schemas.microsoft.com/office/word/2020/wordml/cex/reactions',
                      },
                      [
                        el(
                          'w16cex:reactions',
                          undefined,
                          comment.reactions.map((reaction) => {
                            const reactionDate = toIsoUtc(reaction.createdAt);

                            return el('w16cex:reaction', {
                              ...(reaction.author?.name
                                ? { 'w16cex:author': reaction.author.name }
                                : {}),
                              ...(reactionDate
                                ? { 'w16cex:dateUtc': reactionDate }
                                : {}),
                              'w16cex:emoji': reaction.emoji,
                              ...(reaction.author?.initials
                                ? {
                                    'w16cex:initials': reaction.author.initials,
                                  }
                                : {}),
                              ...(reaction.userId
                                ? { 'w16cex:userId': reaction.userId }
                                : {}),
                            });
                          })
                        ),
                      ]
                    ),
                  ]),
                ]
              : undefined;

          return el(
            'w16cex:commentExtensible',
            {
              ...(dateUtc ? { 'w16cex:dateUtc': dateUtc } : {}),
              'w16cex:durableId': resolvedDurableId,
            },
            reactionNodes
          );
        })
      )
    );
    registerDocPart(
      ctx,
      'rIdCommentsExtensible',
      'commentsExtensible.xml',
      'http://schemas.microsoft.com/office/2018/08/relationships/commentsExtensible',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.commentsExtensible+xml'
    );
  }

  if (peopleAuthors.size > 0) {
    peopleXml = xmlDocument(
      el(
        'w15:people',
        { 'xmlns:w15': NS.w15 },
        [...peopleAuthors].map((author) =>
          el('w15:person', { 'w15:author': author }, [
            el('w15:presenceInfo', {
              'w15:providerId': 'None',
              'w15:userId': author,
            }),
          ])
        )
      )
    );
    registerDocPart(
      ctx,
      'rIdPeople',
      'people.xml',
      'http://schemas.microsoft.com/office/2011/relationships/people',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.people+xml'
    );
  }

  return {
    commentsExtendedXml,
    commentsExtensibleXml,
    commentsIdsXml,
    commentsXml,
    peopleXml,
  };
};

const buildSeparatorFootnote = (
  id: string,
  type: 'continuationSeparator' | 'separator'
): XmlRaw =>
  el('w:footnote', { 'w:id': id, 'w:type': type }, [
    el('w:p', undefined, [
      el('w:pPr', undefined, [
        el('w:spacing', {
          'w:after': '0',
          'w:line': '240',
          'w:lineRule': 'auto',
        }),
      ]),
      el('w:r', undefined, [el(`w:${type}`)]),
    ]),
  ]);

export const buildFootnotesPart = (
  ctx: OoxmlBuildContext,
  compiled: CompiledDocxDocument
): string | undefined => {
  if (compiled.footnotes.length === 0) return undefined;

  const footnoteScope: ScopeContext = {
    inQuote: false,
    maximumWidth: ctx.availableDocumentSpace,
    paragraphStyle: 'FootnoteText',
    relTarget: 'footnotes',
  };
  const footnoteRefRun = el('w:r', undefined, [
    el('w:rPr', undefined, [el('w:rStyle', { 'w:val': 'FootnoteReference' })]),
    el('w:footnoteRef'),
  ]);
  const footnoteNodes: XmlRaw[] = [
    buildSeparatorFootnote('-1', 'separator'),
    buildSeparatorFootnote('0', 'continuationSeparator'),
    ...compiled.footnotes.map((item: CompiledFootnote) => {
      const [first, ...rest] = item.blocks;
      const blocks: XmlRaw[] =
        first?.kind === 'paragraph' && !first.listItem
          ? [
              buildParagraphXml(
                ctx,
                first,
                footnoteScope,
                undefined,
                undefined,
                undefined,
                first.children.length > 0
                  ? [
                      footnoteRefRun,
                      el('w:r', undefined, [
                        el('w:t', { 'xml:space': 'preserve' }, ' '),
                      ]),
                    ]
                  : [footnoteRefRun]
              ),
              ...buildBlocksXml(ctx, rest, footnoteScope),
            ]
          : [
              el('w:p', undefined, [
                el('w:pPr', undefined, [
                  el('w:pStyle', { 'w:val': 'FootnoteText' }),
                ]),
                footnoteRefRun,
              ]),
              ...buildBlocksXml(ctx, item.blocks, footnoteScope),
            ];

      return el(
        'w:footnote',
        { 'w:id': item.id + ctx.footnoteIdOffset },
        blocks
      );
    }),
  ];

  registerDocPart(
    ctx,
    'rIdFootnotes',
    'footnotes.xml',
    NS.footnotes,
    'application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml'
  );

  return xmlDocument(
    el(
      'w:footnotes',
      {
        'xmlns:a': NS.a,
        'xmlns:m': NS.m,
        'xmlns:pic': NS.pic,
        'xmlns:r': NS.r,
        'xmlns:w': NS.w,
        'xmlns:wp': NS.wp,
      },
      footnoteNodes
    )
  );
};
