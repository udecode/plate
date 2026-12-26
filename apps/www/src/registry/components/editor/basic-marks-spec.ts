import {
  BoldPlugin,
  CodePlugin,
  FontBackgroundColorPlugin,
  FontColorPlugin,
  FontFamilyPlugin,
  FontSizePlugin,
  HighlightPlugin,
  ItalicPlugin,
  KbdPlugin,
  ScriptPlugin,
  StrikethroughPlugin,
  UnderlinePlugin,
  domLeafSpecFacet,
  provide,
} from 'platejs';

export const CODE_LEAF_CLASS_NAME =
  'rounded-md border border-border/60 bg-muted px-[0.25em] py-[0.15em] font-mono text-sm whitespace-pre-wrap [font-feature-settings:"liga"_0,"calt"_0] [font-variant-ligatures:none]';

export const CODE_LEAF_DOM_SPEC = Object.freeze({
  tags: Object.freeze([
    Object.freeze({
      className: CODE_LEAF_CLASS_NAME,
      tag: 'code',
    }),
  ]),
});

export const HIGHLIGHT_LEAF_CLASS_NAME = 'bg-highlight/30 text-inherit';

export const HIGHLIGHT_DOM_SPEC = Object.freeze({
  tags: Object.freeze([
    Object.freeze({ className: HIGHLIGHT_LEAF_CLASS_NAME, tag: 'mark' }),
  ]),
});

export const KBD_LEAF_CLASS_NAME =
  'rounded-sm border border-border bg-muted px-1.5 py-0.5 font-mono text-sm shadow-[rgba(255,_255,_255,_0.1)_0px_0.5px_0px_0px_inset,_rgb(248,_249,_250)_0px_1px_5px_0px_inset,_rgb(193,_200,_205)_0px_0px_0px_0.5px,_rgb(193,_200,_205)_0px_2px_1px_-1px,_rgb(193,_200,_205)_0px_1px_0px_0px] dark:shadow-[rgba(255,_255,_255,_0.1)_0px_0.5px_0px_0px_inset,_rgb(26,_29,_30)_0px_1px_5px_0px_inset,_rgb(76,_81,_85)_0px_0px_0px_0.5px,_rgb(76,_81,_85)_0px_2px_1px_-1px,_rgb(76,_81,_85)_0px_1px_0px_0px]';

export const KBD_LEAF_DOM_SPEC = Object.freeze({
  tags: Object.freeze([
    Object.freeze({
      className: KBD_LEAF_CLASS_NAME,
      tag: 'kbd',
    }),
  ]),
});

export const BaseBasicMarksKit = [
  BoldPlugin,
  ItalicPlugin,
  UnderlinePlugin,
  CodePlugin,
  provide(domLeafSpecFacet, (marks) => (marks.code ? CODE_LEAF_DOM_SPEC : {})),
  StrikethroughPlugin,
  ScriptPlugin,
  HighlightPlugin,
  provide(domLeafSpecFacet, (marks) =>
    marks.highlight ? HIGHLIGHT_DOM_SPEC : {}
  ),
  KbdPlugin,
  provide(domLeafSpecFacet, (marks) => (marks.kbd ? KBD_LEAF_DOM_SPEC : {})),
] as const;

export const BaseFontKit = [
  FontColorPlugin,
  FontBackgroundColorPlugin,
  FontSizePlugin,
  FontFamilyPlugin,
] as const;
