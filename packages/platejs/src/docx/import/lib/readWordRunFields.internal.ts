import { isAllowedDynamicWordFieldInstruction } from '../../internal/wordFields';
import {
  wordAttr,
  wordChild,
  xmlTextContent,
  type XmlElement,
} from '../../internal/xmlTree';
import {
  currentRevisions,
  pushHyperlinkInlines,
  type ReadWordStoryContext,
} from './readWordContext.internal';
import {
  collectWordInlinePlainText,
  parseHyperlinkFieldInstruction,
  type ActiveFieldFrame,
  type FieldState,
} from './readWordHelpers';
import type { WordInlineNode } from './readWordTypes';

export const activeFieldTarget = (
  out: WordInlineNode[],
  fieldState: FieldState
): WordInlineNode[] => {
  for (let i = fieldState.stack.length - 1; i >= 0; i -= 1) {
    const frame = fieldState.stack[i];

    if (frame.inResult && frame.linkChildren) return frame.linkChildren;
    if (frame.inResult && frame.wordFieldChildren) {
      return frame.wordFieldChildren;
    }
  }

  return out;
};

export const inActiveFieldInstruction = (fieldState: FieldState): boolean =>
  fieldState.stack.some((frame) => !frame.inResult);

export const inActiveHyperlinkField = (fieldState: FieldState): boolean =>
  fieldState.stack.some((frame) => frame.inResult && frame.linkUrl);

export const handleFldCharInRun = (
  ctx: ReadWordStoryContext,
  child: XmlElement,
  out: WordInlineNode[],
  fieldState: FieldState
) => {
  const fldType = wordAttr(child, 'fldCharType');

  if (fldType === 'begin') {
    const frame: ActiveFieldFrame = {
      inResult: false,
      instrText: '',
      inventoryStarts:
        child.startCodeUnit !== undefined ? [child.startCodeUnit] : [],
    };
    const checkBox = wordChild(wordChild(child, 'ffData'), 'checkBox');

    if (checkBox) {
      const checkedEl =
        wordChild(checkBox, 'checked') ?? wordChild(checkBox, 'default');
      const val = wordAttr(checkedEl, 'val');

      frame.checkboxChecked =
        checkedEl !== undefined &&
        val !== '0' &&
        val?.toLowerCase() !== 'false';
    }
    fieldState.stack.push(frame);

    return;
  }

  if (fldType === 'separate') {
    const top = fieldState.stack.at(-1);

    if (top && !top.inResult) {
      if (child.startCodeUnit !== undefined) {
        top.inventoryStarts.push(child.startCodeUnit);
      }
      top.inResult = true;
      const linkUrl = parseHyperlinkFieldInstruction(top.instrText);

      if (linkUrl) {
        top.linkUrl = linkUrl;
        top.linkChildren = [];
      } else if (
        top.checkboxChecked === undefined &&
        fieldState.stack.length === 1 &&
        isAllowedDynamicWordFieldInstruction(top.instrText)
      ) {
        top.wordFieldInstruction = top.instrText.trim();
        top.wordFieldChildren = [];
      }
    }

    return;
  }

  if (fldType !== 'end') return;

  const popped = fieldState.stack.pop();

  if (!popped) return;
  if (child.startCodeUnit !== undefined) {
    popped.inventoryStarts.push(child.startCodeUnit);
  }

  const pushWordField = (instruction: string, text: string) => {
    if (ctx.preserveWordFields) {
      for (const s of popped.inventoryStarts) {
        ctx.consumedInventoryStarts.add(s);
      }
    }
    activeFieldTarget(out, fieldState).push({
      instruction,
      ...(popped.inventoryStarts.length > 0
        ? { inventoryStarts: [...popped.inventoryStarts] }
        : {}),
      kind: 'wordField',
      revisions: currentRevisions(ctx),
      text,
    });
  };

  if (popped.checkboxChecked !== undefined) {
    activeFieldTarget(out, fieldState).push({
      checked: popped.checkboxChecked,
      kind: 'checkbox',
      revisions: currentRevisions(ctx),
    });
  } else if (popped.linkUrl && popped.linkChildren) {
    pushHyperlinkInlines(
      ctx,
      activeFieldTarget(out, fieldState),
      popped.linkChildren,
      popped.linkUrl
    );
  } else if (popped.wordFieldInstruction && popped.wordFieldChildren) {
    pushWordField(
      popped.wordFieldInstruction,
      collectWordInlinePlainText(popped.wordFieldChildren)
    );
  } else if (
    !popped.inResult &&
    fieldState.stack.length === 0 &&
    isAllowedDynamicWordFieldInstruction(popped.instrText)
  ) {
    pushWordField(popped.instrText.trim(), '');
  }
};

export const handleInstrTextInRun = (
  child: XmlElement,
  fieldState: FieldState
) => {
  const top = fieldState.stack.at(-1);

  if (top && !top.inResult) {
    if (child.startCodeUnit !== undefined) {
      top.inventoryStarts.push(child.startCodeUnit);
    }
    top.instrText += xmlTextContent(child);
  }
};
