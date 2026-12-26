import { docxUnsupportedContent } from '../../internal/diagnostics';
import { dequal } from '../../internal/plateAdapter.internal';
import { isAllowedDynamicWordFieldInstruction } from '../../internal/wordFields';
import { ommlElementToTex } from '../../internal/wordMath';
import {
  isWordElement,
  wordAttr,
  wordChild,
  xmlChildElements,
  xmlElements,
  type XmlElement,
} from '../../internal/xmlTree';
import {
  currentRevisions,
  dropProperty,
  handleBookmarkElement,
  handleMoveRangeElement,
  pushHyperlinkInlines,
  recordConsumedElement,
  registerRevision,
  type ReadWordStoryContext,
} from './readWordContext.internal';
import {
  collectWordInlinePlainText,
  findCheckboxInSdtPr,
  isMathEl,
  MC_NS,
  relIdAttr,
  type FieldState,
} from './readWordHelpers';
import {
  activeFieldTarget,
  extractRunContent,
  handleAlternateContentInRun,
  inActiveHyperlinkField,
} from './readWordRun.internal';
import type { WordInlineNode } from './readWordTypes';
import type { ResolvedParagraphStyle } from './wordStyles';

const readMathElement = (
  ctx: ReadWordStoryContext,
  mathEl: XmlElement,
  out: WordInlineNode[]
) => {
  const trailingComments: WordInlineNode[] = [];

  for (const node of xmlElements(mathEl)) {
    if (!isWordElement(node)) continue;
    if (node.local === 'commentRangeStart') {
      const id = wordAttr(node, 'id');

      if (id) {
        out.push({
          id,
          kind: 'commentStart',
          revisions: currentRevisions(ctx),
        });
      }
    } else if (node.local === 'commentRangeEnd') {
      const id = wordAttr(node, 'id');

      if (id) {
        trailingComments.push({
          id,
          kind: 'commentEnd',
          revisions: currentRevisions(ctx),
        });
      }
    } else if (node.local === 'commentReference') {
      const id = wordAttr(node, 'id');

      if (id) ctx.referencedComments.add(id);
    }
  }

  const { flattenedRevisions, tex } = ommlElementToTex(mathEl, () => {
    ctx.sawEquationSimplified = true;
  });

  if (flattenedRevisions > 0) {
    ctx.diagnostics.push(
      docxUnsupportedContent({
        action: 'replaced',
        feature: 'tracked-revision',
        impact: 'lossy',
        message: 'A tracked revision inside an equation was flattened.',
        part: ctx.part,
      })
    );
  }

  if (tex.trim()) {
    out.push({
      kind: 'inlineEquation',
      latex: tex,
      revisions: currentRevisions(ctx),
    });
  }
  out.push(...trailingComments);
};

export const readInlineContainer = (
  ctx: ReadWordStoryContext,
  parent: XmlElement,
  out: WordInlineNode[],
  paragraphStyle: ResolvedParagraphStyle,
  inHyperlink: boolean,
  incomingFieldState?: FieldState
) => {
  const fieldState: FieldState = incomingFieldState ?? { stack: [] };

  for (const child of xmlChildElements(parent)) {
    if (isWordElement(child, 'pPr')) continue;

    if (
      isWordElement(child, 'bookmarkStart') ||
      isWordElement(child, 'bookmarkEnd')
    ) {
      handleBookmarkElement(ctx, child);
      continue;
    }

    if (handleMoveRangeElement(ctx, child)) {
      continue;
    }

    if (isWordElement(child, 'commentRangeStart')) {
      const id = wordAttr(child, 'id');

      if (id) {
        activeFieldTarget(out, fieldState).push({
          id,
          kind: 'commentStart',
          revisions: currentRevisions(ctx),
        });
      }
      continue;
    }

    if (isWordElement(child, 'commentRangeEnd')) {
      const id = wordAttr(child, 'id');

      if (id) {
        activeFieldTarget(out, fieldState).push({
          id,
          kind: 'commentEnd',
          revisions: currentRevisions(ctx),
        });
      }
      continue;
    }

    if (isWordElement(child, 'r')) {
      const rPr = wordChild(child, 'rPr');
      const rPrChange = wordChild(rPr, 'rPrChange');
      const oldRPr = wordChild(rPrChange, 'rPr');

      if (rPrChange) {
        const isInHyperlink = inHyperlink || inActiveHyperlinkField(fieldState);
        const oldRunResolved = ctx.styles.resolveRun(
          oldRPr,
          paragraphStyle,
          isInHyperlink,
          ctx.currentCellBackgroundHex
        );
        const newRunResolved = ctx.styles.resolveRun(
          rPr,
          paragraphStyle,
          isInHyperlink,
          ctx.currentCellBackgroundHex
        );
        const isSemanticNoop =
          oldRunResolved.hidden === newRunResolved.hidden &&
          dequal(oldRunResolved.marks, newRunResolved.marks);

        if (!isSemanticNoop) {
          const revId = registerRevision(ctx, rPrChange, 'rPrChange');

          if (revId) {
            const hasNonTextRunChild = xmlChildElements(child).some(
              (rc) =>
                isWordElement(rc, 'drawing') ||
                isWordElement(rc, 'pict') ||
                isWordElement(rc, 'object') ||
                isWordElement(rc, 'fldChar') ||
                isWordElement(rc, 'instrText') ||
                isWordElement(rc, 'footnoteReference') ||
                isWordElement(rc, 'endnoteReference')
            );

            if (
              oldRunResolved.hidden === newRunResolved.hidden &&
              !hasNonTextRunChild
            ) {
              extractRunContent(
                ctx,
                child,
                rPr,
                paragraphStyle,
                inHyperlink,
                out,
                fieldState,
                readInlineContainer,
                { id: revId, previousMarks: oldRunResolved.marks }
              );
              continue;
            }

            ctx.activeRevisions.push({ id: revId, mode: 'delete' });
            ctx.inFormatChangeDeletePass += 1;
            extractRunContent(
              ctx,
              child,
              oldRPr,
              paragraphStyle,
              inHyperlink,
              out,
              {
                stack: fieldState.stack.map((frame) => ({ ...frame })),
              },
              readInlineContainer
            );
            ctx.inFormatChangeDeletePass -= 1;
            ctx.activeRevisions.pop();

            ctx.activeRevisions.push({ id: revId, mode: 'insert' });
            extractRunContent(
              ctx,
              child,
              rPr,
              paragraphStyle,
              inHyperlink,
              out,
              fieldState,
              readInlineContainer
            );
            ctx.activeRevisions.pop();
            continue;
          }
        }
      }
      extractRunContent(
        ctx,
        child,
        rPr,
        paragraphStyle,
        inHyperlink,
        out,
        fieldState,
        readInlineContainer
      );
      continue;
    }

    if (isWordElement(child, 'hyperlink')) {
      const rId = relIdAttr(child);
      const anchor = wordAttr(child, 'anchor');
      const baseUrl = rId ? ctx.hyperlinks.get(rId) : undefined;
      const url =
        baseUrl && anchor
          ? baseUrl.includes('#')
            ? baseUrl
            : `${baseUrl}#${anchor}`
          : (baseUrl ?? (anchor ? `#${anchor}` : ''));
      const linkChildren: WordInlineNode[] = [];

      readInlineContainer(
        ctx,
        child,
        linkChildren,
        paragraphStyle,
        true,
        fieldState
      );
      if (url) {
        pushHyperlinkInlines(ctx, out, linkChildren, url);
      } else {
        ctx.diagnostics.push(
          docxUnsupportedContent({
            action: 'dropped',
            feature: 'link',
            impact: 'lossy',
            message:
              'DOCX hyperlink had no resolvable destination, so only its label text was imported.',
            part: ctx.part,
          })
        );
        out.push(...linkChildren);
      }
      continue;
    }

    if (isWordElement(child, 'ins') || isWordElement(child, 'moveTo')) {
      const kind = child.local === 'ins' ? 'ins' : 'moveTo';
      const revId = registerRevision(ctx, child, kind);

      if (revId) ctx.activeRevisions.push({ id: revId, mode: 'insert' });
      readInlineContainer(
        ctx,
        child,
        out,
        paragraphStyle,
        inHyperlink,
        fieldState
      );
      if (revId) ctx.activeRevisions.pop();
      continue;
    }

    if (isWordElement(child, 'del') || isWordElement(child, 'moveFrom')) {
      const kind = child.local === 'del' ? 'del' : 'moveFrom';
      const revId = registerRevision(ctx, child, kind);

      if (revId) ctx.activeRevisions.push({ id: revId, mode: 'delete' });
      readInlineContainer(
        ctx,
        child,
        out,
        paragraphStyle,
        inHyperlink,
        fieldState
      );
      if (revId) ctx.activeRevisions.pop();
      continue;
    }

    if (isMathEl(child, 'oMathPara') || isMathEl(child, 'oMath')) {
      readMathElement(ctx, child, out);
      continue;
    }

    if (isWordElement(child, 'sdt')) {
      const sdtPr = wordChild(child, 'sdtPr');
      const checked = findCheckboxInSdtPr(sdtPr);

      if (checked !== undefined) {
        out.push({
          checked,
          kind: 'checkbox',
          revisions: currentRevisions(ctx),
        });
        continue;
      }
      const sdtTag = wordAttr(wordChild(sdtPr, 'tag'), 'val');
      const sdtContent = wordChild(child, 'sdtContent');

      if (sdtTag?.startsWith('editor:mention:') && sdtContent) {
        const encodedRef = sdtTag.slice('editor:mention:'.length);
        let ref = encodedRef;

        try {
          ref = decodeURIComponent(encodedRef);
        } catch {
          // Keep raw value when percent-encoding is malformed.
        }
        if (ref.trim().length > 0) {
          if (ctx.preserveMentions) {
            recordConsumedElement(ctx, child);
          }
          const mentionInlines: WordInlineNode[] = [];

          readInlineContainer(
            ctx,
            sdtContent,
            mentionInlines,
            paragraphStyle,
            inHyperlink,
            { stack: [] }
          );
          const rawText = collectWordInlinePlainText(mentionInlines).trim();
          const label = rawText.startsWith('@')
            ? rawText.slice(1).trim()
            : rawText;
          const innerRevisions =
            mentionInlines.length > 0 &&
            mentionInlines[0] &&
            'revisions' in mentionInlines[0]
              ? mentionInlines[0].revisions
              : currentRevisions(ctx);

          activeFieldTarget(out, fieldState).push({
            kind: 'mention',
            ...(label.length > 0 && label !== ref ? { label } : {}),
            ref,
            revisions:
              innerRevisions.length > 0
                ? innerRevisions
                : currentRevisions(ctx),
          });
          continue;
        }
      }

      if (sdtContent) {
        readInlineContainer(
          ctx,
          sdtContent,
          out,
          paragraphStyle,
          inHyperlink,
          fieldState
        );
      }
      continue;
    }

    if (isWordElement(child, 'fldSimple')) {
      const simpleInstr = wordAttr(child, 'instr')?.trim();

      if (
        simpleInstr &&
        fieldState.stack.length === 0 &&
        isAllowedDynamicWordFieldInstruction(simpleInstr)
      ) {
        if (ctx.preserveWordFields) {
          recordConsumedElement(ctx, child);
        }
        const fieldInlines: WordInlineNode[] = [];

        readInlineContainer(
          ctx,
          child,
          fieldInlines,
          paragraphStyle,
          inHyperlink,
          { stack: [] }
        );
        activeFieldTarget(out, fieldState).push({
          instruction: simpleInstr,
          ...(child.startCodeUnit !== undefined
            ? { inventoryStarts: [child.startCodeUnit] }
            : {}),
          kind: 'wordField',
          revisions: currentRevisions(ctx),
          text: collectWordInlinePlainText(fieldInlines),
        });
        continue;
      }
      readInlineContainer(
        ctx,
        child,
        out,
        paragraphStyle,
        inHyperlink,
        fieldState
      );
      continue;
    }

    const directional =
      isWordElement(child, 'dir') || isWordElement(child, 'bdo');

    if (directional) dropProperty(ctx, 'text-direction');
    if (
      directional ||
      isWordElement(child, 'customXml') ||
      isWordElement(child, 'smartTag')
    ) {
      readInlineContainer(
        ctx,
        child,
        out,
        paragraphStyle,
        inHyperlink,
        fieldState
      );
      continue;
    }

    if (child.uri === MC_NS && child.local === 'AlternateContent') {
      handleAlternateContentInRun(
        ctx,
        child,
        out,
        paragraphStyle,
        inHyperlink,
        readInlineContainer
      );
    }
  }

  if (incomingFieldState === undefined && fieldState.stack.length > 0) {
    for (const unclosed of fieldState.stack) {
      if (unclosed.wordFieldChildren?.length) {
        out.push(...unclosed.wordFieldChildren);
      } else if (unclosed.linkChildren?.length) {
        out.push(...unclosed.linkChildren);
      }
    }
  }
};
