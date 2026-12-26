import { el, xmlDocument, type XmlRaw } from '../../internal/xmlWriter';
import type {
  CompiledComment,
  CompiledDocxDocument,
  CompiledFootnote,
} from './compileAst';
import { buildBlocksXml } from './ooxmlBlocks.internal';
import type { OoxmlBuildContext, ScopeContext } from './ooxmlContext.internal';
import { buildParagraphXml } from './ooxmlParagraphs.internal';
import {
  collectReviewAuthorsFromBlocks,
  NS,
  stampCommentLastParagraphId,
} from './ooxmlStaticParts';

export type BuiltCommentsAndPeopleParts = Readonly<{
  commentsExtendedXml?: string;
  commentsExtensibleXml?: string;
  commentsIdsXml?: string;
  commentsXml?: string;
  peopleXml?: string;
}>;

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
  if (compiled.storyBlocks) {
    for (const blocks of compiled.storyBlocks.values()) {
      collectReviewAuthorsFromBlocks(blocks, peopleAuthors);
    }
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
      const blocks = stampCommentLastParagraphId(rawBlocks, item.paragraphId);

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
        blocks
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
    ctx.documentRels.push({
      id: 'rIdComments',
      target: 'comments.xml',
      type: `${NS.r}/comments`,
    });
    ctx.extraOverrides.push({
      contentType:
        'application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml',
      partName: '/word/comments.xml',
    });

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
    ctx.documentRels.push({
      id: 'rIdCommentsExtended',
      target: 'commentsExtended.xml',
      type: 'http://schemas.microsoft.com/office/2011/relationships/commentsExtended',
    });
    ctx.extraOverrides.push({
      contentType:
        'application/vnd.openxmlformats-officedocument.wordprocessingml.commentsExtended+xml',
      partName: '/word/commentsExtended.xml',
    });

    const usedDurableIds = new Set<string>();

    for (const { comment } of compiled.comments) {
      if (comment.durableId) {
        usedDurableIds.add(comment.durableId.toUpperCase());
      }
    }
    let nextDurableSeq = 0x10_00_00_01;
    const resolvedCommentsWithDurable = compiled.comments.map((item) => {
      if (item.comment.durableId) {
        return { ...item, resolvedDurableId: item.comment.durableId };
      }
      let candidate = nextDurableSeq
        .toString(16)
        .toUpperCase()
        .padStart(8, '0');

      while (usedDurableIds.has(candidate)) {
        nextDurableSeq += 1;
        candidate = nextDurableSeq.toString(16).toUpperCase().padStart(8, '0');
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
    ctx.documentRels.push({
      id: 'rIdCommentsIds',
      target: 'commentsIds.xml',
      type: 'http://schemas.microsoft.com/office/2016/09/relationships/commentsIds',
    });
    ctx.extraOverrides.push({
      contentType:
        'application/vnd.openxmlformats-officedocument.wordprocessingml.commentsIds+xml',
      partName: '/word/commentsIds.xml',
    });

    const extensibleNodes = resolvedCommentsWithDurable.map(
      ({ comment, resolvedDurableId }) => {
        const parsedDate = comment.createdAt
          ? Date.parse(comment.createdAt)
          : Number.NaN;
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
                          const parsedReactionDate = reaction.createdAt
                            ? Date.parse(reaction.createdAt)
                            : Number.NaN;

                          return el('w16cex:reaction', {
                            ...(reaction.author?.name
                              ? { 'w16cex:author': reaction.author.name }
                              : {}),
                            ...(Number.isFinite(parsedReactionDate)
                              ? {
                                  'w16cex:dateUtc': new Date(
                                    parsedReactionDate
                                  ).toISOString(),
                                }
                              : {}),
                            'w16cex:emoji': reaction.emoji,
                            ...(reaction.author?.initials
                              ? { 'w16cex:initials': reaction.author.initials }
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
            ...(Number.isFinite(parsedDate)
              ? { 'w16cex:dateUtc': new Date(parsedDate).toISOString() }
              : {}),
            'w16cex:durableId': resolvedDurableId,
          },
          reactionNodes
        );
      }
    );

    commentsExtensibleXml = xmlDocument(
      el(
        'w16cex:commentsExtensible',
        { 'xmlns:w16cex': NS.w16cex },
        extensibleNodes
      )
    );
    ctx.documentRels.push({
      id: 'rIdCommentsExtensible',
      target: 'commentsExtensible.xml',
      type: 'http://schemas.microsoft.com/office/2018/08/relationships/commentsExtensible',
    });
    ctx.extraOverrides.push({
      contentType:
        'application/vnd.openxmlformats-officedocument.wordprocessingml.commentsExtensible+xml',
      partName: '/word/commentsExtensible.xml',
    });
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
    ctx.documentRels.push({
      id: 'rIdPeople',
      target: 'people.xml',
      type: 'http://schemas.microsoft.com/office/2011/relationships/people',
    });
    ctx.extraOverrides.push({
      contentType:
        'application/vnd.openxmlformats-officedocument.wordprocessingml.people+xml',
      partName: '/word/people.xml',
    });
  }

  return {
    commentsExtendedXml,
    commentsExtensibleXml,
    commentsIdsXml,
    commentsXml,
    peopleXml,
  };
};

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
    el('w:footnote', { 'w:id': '-1', 'w:type': 'separator' }, [
      el('w:p', undefined, [
        el('w:pPr', undefined, [
          el('w:spacing', {
            'w:after': '0',
            'w:line': '240',
            'w:lineRule': 'auto',
          }),
        ]),
        el('w:r', undefined, [el('w:separator')]),
      ]),
    ]),
    el('w:footnote', { 'w:id': '0', 'w:type': 'continuationSeparator' }, [
      el('w:p', undefined, [
        el('w:pPr', undefined, [
          el('w:spacing', {
            'w:after': '0',
            'w:line': '240',
            'w:lineRule': 'auto',
          }),
        ]),
        el('w:r', undefined, [el('w:continuationSeparator')]),
      ]),
    ]),
    ...compiled.footnotes.map((item: CompiledFootnote) => {
      const [first, ...rest] = item.blocks;
      let blocks: XmlRaw[];

      if (first?.kind === 'paragraph' && !first.listItem) {
        const leading =
          first.children.length > 0
            ? [
                footnoteRefRun,
                el('w:r', undefined, [
                  el('w:t', { 'xml:space': 'preserve' }, ' '),
                ]),
              ]
            : [footnoteRefRun];

        blocks = [
          buildParagraphXml(
            ctx,
            first,
            footnoteScope,
            undefined,
            undefined,
            undefined,
            leading
          ),
          ...buildBlocksXml(ctx, rest, footnoteScope),
        ];
      } else {
        blocks = [
          el('w:p', undefined, [
            el('w:pPr', undefined, [
              el('w:pStyle', { 'w:val': 'FootnoteText' }),
            ]),
            footnoteRefRun,
          ]),
          ...buildBlocksXml(ctx, item.blocks, footnoteScope),
        ];
      }

      return el(
        'w:footnote',
        { 'w:id': item.id + ctx.footnoteIdOffset },
        blocks
      );
    }),
  ];

  const footnotesXml = xmlDocument(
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

  ctx.documentRels.push({
    id: 'rIdFootnotes',
    target: 'footnotes.xml',
    type: NS.footnotes,
  });
  ctx.extraOverrides.push({
    contentType:
      'application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml',
    partName: '/word/footnotes.xml',
  });

  return footnotesXml;
};
