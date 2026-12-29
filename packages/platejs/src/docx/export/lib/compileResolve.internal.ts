import { throwIfDocxAborted } from '../../internal/abort';
import {
  docxLossyContent,
  docxResourceOmitted,
} from '../../internal/diagnostics';
import type {
  CompiledBlock,
  CompiledBlockCommon,
  CompiledCommentMarker,
  CompiledDocxDocument,
  CompiledInline,
  CompiledLinkRevision,
  CompiledParagraph,
  PendingBlock,
  PendingBlockBase,
  PendingCompiledDocx,
  PendingInline,
} from './compileAst';
import type { CapturedOutputOptions } from './exportTypes';
import { renderLatexToOmml } from './mathOmml';
import {
  type DocxImageResolution,
  resolveDocxImage,
  resolveDocxLinkUrl,
} from './outputSafety';

type ResolveOpts = Pick<
  CapturedOutputOptions,
  'allowRemoteImages' | 'blobs' | 'renderMathML' | 'signal'
>;
type Assets = {
  images: WeakMap<object, DocxImageResolution>;
  omml: WeakMap<object, { omml: string; previousOmml?: string }>;
  prevImages: WeakMap<object, DocxImageResolution>;
};

const hasPlainText = (inlines: readonly CompiledInline[]): boolean =>
  inlines.some((i) =>
    i.kind === 'text'
      ? i.text.trim().length > 0
      : i.kind === 'link'
        ? hasPlainText(i.children)
        : false
  );

const stripMeta = <T extends PendingBlockBase>(
  b: T
): Omit<T, 'roots' | 'sourcePath' | 'sourceRoot' | 'voidAnchors'> &
  CompiledBlockCommon => {
  const { roots: _r, sourcePath: _p, sourceRoot: _s, voidAnchors, ...rest } = b;
  const cm = voidAnchors?.filter(
    (i): i is CompiledCommentMarker =>
      i.kind === 'commentRangeStart' || i.kind === 'commentRangeEnd'
  );
  return cm?.length ? { ...rest, commentMarkers: cm } : rest;
};

const requireAsset = <T>(map: WeakMap<object, T>, key: object): T => {
  const v = map.get(key);
  if (v === undefined) throw new Error('Missing resolved DOCX asset.');
  return v;
};

export const resolveCompiledDocxDocument = async (
  pending: PendingCompiledDocx,
  opts: ResolveOpts
): Promise<CompiledDocxDocument> => {
  const {
    diagnostics,
    mainStory,
    pendingCommentStories,
    pendingStoryRoots,
    renderedRoots,
    reviewBindings,
    reviewRecords,
  } = pending;
  throwIfDocxAborted(opts.signal);
  const assets: Assets = {
    images: new WeakMap(),
    omml: new WeakMap(),
    prevImages: new WeakMap(),
  };

  const resolveOmml = async (
    latex: string,
    prev: string | undefined,
    mode: 'block' | 'inline'
  ) => {
    throwIfDocxAborted(opts.signal);
    const { omml } = await renderLatexToOmml(latex, mode, opts.renderMathML);
    const p = prev
      ? await renderLatexToOmml(prev, mode, opts.renderMathML)
      : undefined;
    throwIfDocxAborted(opts.signal);
    return p?.omml ? { omml, previousOmml: p.omml } : { omml };
  };
  const preInl = async (list: readonly PendingInline[]) => {
    for (const i of list) {
      if (i.kind === 'link') await preInl(i.children);
      else if (i.kind === 'inlineEquation') {
        assets.omml.set(
          i,
          await resolveOmml(i.latex, i.previousLatex, 'inline')
        );
      } else if (i.kind === 'inlineImage') {
        throwIfDocxAborted(opts.signal);
        assets.images.set(i, await resolveDocxImage(i.url, opts));
      }
    }
  };
  const preBlk = async (list: readonly PendingBlock[]) => {
    for (const b of list) {
      if (b.kind === 'paragraph') await preInl(b.children);
      else if (
        b.kind === 'blockquote' ||
        b.kind === 'toc' ||
        b.kind === 'footnoteDefinition'
      ) {
        await preBlk(b.children);
      } else if (b.kind === 'table') {
        for (const r of b.rows) {
          for (const c of r.cells) await preBlk(c.children);
        }
      } else if (b.kind === 'blockEquation') {
        assets.omml.set(
          b,
          await resolveOmml(b.latex, b.previousLatex, 'block')
        );
      } else if (b.kind === 'blockImage') {
        throwIfDocxAborted(opts.signal);
        if (b.caption) await preInl(b.caption);
        assets.images.set(b, await resolveDocxImage(b.url, opts));
        if (b.previousUrl) {
          assets.prevImages.set(b, await resolveDocxImage(b.previousUrl, opts));
        }
      }
    }
  };

  if (mainStory.hasAsyncAssets) {
    await preBlk(mainStory.blocks);
    for (const fn of mainStory.footnotes) await preBlk(fn.blocks);
  }
  for (const s of pendingStoryRoots.values()) {
    if (s.hasAsyncAssets) await preBlk(s.blocks);
  }
  for (const e of pendingCommentStories) {
    if (e.story.hasAsyncAssets) await preBlk(e.story.blocks);
  }
  throwIfDocxAborted(opts.signal);

  const resInl = (inlines: readonly PendingInline[]): CompiledInline[] => {
    const out: CompiledInline[] = [];
    for (const i of inlines) {
      if (i.kind === 'voidAnchor') continue;
      if (i.kind === 'text') {
        const { provenance: _p, sliceEnd: _e, sliceStart: _s, ...base } = i;
        if (!/[\r\n]/.test(i.text)) out.push(base);
        else {
          const parts = i.text.split(/\r\n?|\n/);
          parts.forEach((p, idx) => {
            if (p.length > 0 || parts.length === 1) {
              out.push({ ...base, text: p });
            }
            if (idx < parts.length - 1) {
              out.push(
                i.reviewRun
                  ? { kind: 'lineBreak', reviewRun: i.reviewRun }
                  : { kind: 'lineBreak' }
              );
            }
          });
        }
      } else if (i.kind === 'footnoteReference') {
        if (i.id !== undefined) out.push({ ...i, id: i.id });
        else {
          diagnostics.push(
            docxLossyContent({
              feature: 'footnote',
              message: `Footnote reference "${i.ref}" has no matching definition in the document body and was exported as plain text.`,
            })
          );
          out.push({
            kind: 'text',
            marks: { script: 'sup' },
            ...(i.reviewRun ? { reviewRun: i.reviewRun } : {}),
            text: `[${i.ref}]`,
          });
        }
      } else if (i.kind === 'link') {
        const ch = resInl(i.children);
        const lk = resolveDocxLinkUrl(i.url);
        if (lk.kind === 'unwrapped') {
          if (lk.diagnostic) diagnostics.push(lk.diagnostic);
          out.push(...ch);
        } else {
          let lr: CompiledLinkRevision | undefined;
          if (i.linkRevision) {
            if (i.linkRevision.kind === 'urlChange') {
              const prev = resolveDocxLinkUrl(i.linkRevision.previousUrl);
              if (prev.kind !== 'unwrapped') {
                lr = {
                  kind: 'urlChange',
                  previousTarget: prev.target,
                  previousTargetKind: prev.kind,
                  revision: i.linkRevision.revision,
                };
              }
            } else lr = i.linkRevision;
          }
          out.push({
            children: ch,
            kind: 'link',
            ...(lr ? { linkRevision: lr } : {}),
            target: lk.target,
            targetKind: lk.kind,
          });
        }
      } else if (i.kind === 'inlineEquation') {
        const r = requireAsset(assets.omml, i);
        out.push({
          kind: 'inlineEquation',
          latex: i.latex,
          omml: r.omml,
          ...(r.previousOmml ? { previousOmml: r.previousOmml } : {}),
          ...(i.reviewRun ? { reviewRun: i.reviewRun } : {}),
        });
      } else if (i.kind === 'inlineImage') {
        const res = requireAsset(assets.images, i);
        if (res.ok) {
          const { url: _u, ...rest } = i;
          out.push({ ...rest, image: res.image });
        } else {
          const alt = i.alt?.trim() ?? '';
          diagnostics.push(
            docxResourceOmitted({
              feature: 'image',
              impact: res.unsafeScript && alt.length > 0 ? 'lossless' : 'lossy',
              message: `An image was omitted because ${res.reason}.`,
            })
          );
          if (alt) {
            out.push({
              kind: 'text',
              ...(i.reviewRun ? { reviewRun: i.reviewRun } : {}),
              text: alt,
            });
          }
        }
      } else out.push(i);
    }
    return out;
  };

  const resBlk = (blocks: readonly PendingBlock[]): CompiledBlock[] => {
    const out: CompiledBlock[] = [];
    for (const b of blocks) {
      if (b.kind === 'paragraph') {
        const { children, ...rest } = stripMeta(b);
        out.push({ ...rest, children: resInl(children) });
      } else if (b.kind === 'horizontalRule' || b.kind === 'pageBreak') {
        out.push(stripMeta(b));
      } else if (b.kind === 'blockquote' || b.kind === 'toc') {
        const { children, ...rest } = stripMeta(b);
        out.push({ ...rest, children: resBlk(children) });
      } else if (b.kind === 'footnoteDefinition') {
        diagnostics.push(
          docxLossyContent({
            feature: 'footnote',
            message: `Unreferenced footnote definition "${b.ref}" was flattened into body paragraphs.`,
          })
        );
        const { children, ref, ...common } = stripMeta(b);
        out.push(
          {
            ...common,
            children: [{ kind: 'text', text: ref }],
            kind: 'paragraph',
          },
          ...resBlk(children)
        );
      } else if (b.kind === 'blockEquation') {
        const { previousLatex: _p, ...rest } = stripMeta(b);
        const r = requireAsset(assets.omml, b);
        out.push({
          ...rest,
          omml: r.omml,
          ...(r.previousOmml ? { previousOmml: r.previousOmml } : {}),
        });
      } else if (b.kind === 'table') {
        const { rows, ...rest } = stripMeta(b);
        out.push({
          ...rest,
          rows: rows.map(({ cells, ...r }) => ({
            ...r,
            cells: cells.map(({ children, ...c }) => ({
              ...c,
              children: resBlk(children),
            })),
          })),
        });
      } else if (b.kind === 'blockImage') {
        const {
          caption: rc,
          previousUrl: _pu,
          url: _u,
          ...rest
        } = stripMeta(b);
        const caption = rc ? resInl(rc) : undefined;
        const res = requireAsset(assets.images, b);
        const prev = assets.prevImages.get(b);
        if (res.ok) {
          out.push({
            ...rest,
            ...(caption?.length ? { caption } : {}),
            image: res.image,
            ...(prev?.ok ? { previousImage: prev.image } : {}),
          });
        } else {
          const alt = rest.alt?.trim() ?? '';
          const hasText =
            (caption !== undefined && hasPlainText(caption)) || alt.length > 0;
          diagnostics.push(
            docxResourceOmitted({
              feature: 'image',
              impact: res.unsafeScript && hasText ? 'lossless' : 'lossy',
              message: `An image was omitted because ${res.reason}.`,
            })
          );
          const fb: CompiledParagraph[] = [];
          if (alt) {
            fb.push({
              children: [{ kind: 'text', text: alt }],
              kind: 'paragraph',
            });
          }
          if (caption?.length) {
            fb.push({ children: caption, kind: 'paragraph' });
          }
          if (fb.length > 0) {
            const st = rest.commentMarkers?.filter(
              (m) => m.kind === 'commentRangeStart'
            );
            const en = rest.commentMarkers?.filter(
              (m) => m.kind === 'commentRangeEnd'
            );
            fb[0] = {
              ...fb[0],
              ...(st?.length ? { children: [...st, ...fb[0].children] } : {}),
              ...(rest.listItem ? { listItem: rest.listItem } : {}),
              ...(rest.reviewBlockStart
                ? { reviewBlockStart: rest.reviewBlockStart }
                : {}),
            };
            const li = fb.length - 1;
            fb[li] = {
              ...fb[li],
              ...(en?.length ? { children: [...fb[li].children, ...en] } : {}),
              ...(rest.reviewBlockEnd
                ? { reviewBlockEnd: rest.reviewBlockEnd }
                : {}),
            };
            out.push(...fb);
          } else if (
            rest.commentMarkers?.length ||
            rest.listItem ||
            rest.reviewBlockStart ||
            rest.reviewBlockEnd
          ) {
            out.push({
              ...(rest.isCheckedTaskContinuation
                ? { isCheckedTaskContinuation: true }
                : {}),
              ...(rest.listItem ? { listItem: rest.listItem } : {}),
              ...(rest.mainBlockIndex !== undefined
                ? { mainBlockIndex: rest.mainBlockIndex }
                : {}),
              ...(rest.reviewBlockStart
                ? { reviewBlockStart: rest.reviewBlockStart }
                : {}),
              ...(rest.reviewBlockEnd
                ? { reviewBlockEnd: rest.reviewBlockEnd }
                : {}),
              children: rest.commentMarkers ? [...rest.commentMarkers] : [],
              kind: 'paragraph',
            });
          }
        }
      }
    }
    return out;
  };

  const nonEmpty = (b: CompiledBlock[]): readonly CompiledBlock[] =>
    b.length > 0 ? b : [{ children: [], kind: 'paragraph' }];
  const storyBlocks = new Map<string, readonly CompiledBlock[]>();
  for (const [k, s] of pendingStoryRoots) {
    storyBlocks.set(k, nonEmpty(resBlk(s.blocks)));
  }

  return {
    blocks: resBlk(mainStory.blocks),
    comments: pendingCommentStories.map((e) => ({
      blocks: nonEmpty(resBlk(e.story.blocks)),
      comment: e.comment,
      id: e.id,
      paragraphId: e.paragraphId,
    })),
    diagnostics,
    footnotes: mainStory.footnotes.map((e) => ({
      blocks: nonEmpty(resBlk(e.blocks)),
      id: e.id,
      ref: e.ref,
    })),
    renderedRoots,
    reviewBindings,
    reviewRecords,
    ...(storyBlocks.size > 0 ? { storyBlocks } : {}),
  };
};
