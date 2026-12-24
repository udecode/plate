import {
  BaseFootnoteDefinitionPlugin,
  BaseFootnotePlugin,
  footnoteAnchor,
  footnoteLabel,
} from 'platejs/footnote';
import { type EditorElementProps, EditorElement } from 'platejs/static';

export function FootnoteReferenceElementStatic(
  props: EditorElementProps<typeof BaseFootnotePlugin>
) {
  const { element } = props;
  const root = props.editor?.state.root;
  const anchor = footnoteAnchor(props.editor, {
    path: props.path,
    ...(root && root !== 'main' ? { root } : {}),
  });
  const ref = element.ref ?? '';
  const label = footnoteLabel(props.editor, { ref }) ?? ref;

  return (
    <EditorElement
      {...props}
      as="sup"
      className="relative -top-1 px-px align-baseline text-[11px] leading-none font-medium text-foreground/80 no-underline hover:text-foreground hover:underline hover:decoration-foreground/60 hover:underline-offset-2"
    >
      {props.children}
      <a
        data-editor-html-footnote-ref={element.ref}
        href={anchor?.target ? `#${anchor.target}` : undefined}
        id={anchor?.id}
      >
        {label}
      </a>
    </EditorElement>
  );
}

export function FootnoteDefinitionElementStatic(
  props: EditorElementProps<typeof BaseFootnoteDefinitionPlugin>
) {
  const { element } = props;
  const root = props.editor?.state.root;
  const anchor = footnoteAnchor(props.editor, {
    path: props.path,
    ...(root && root !== 'main' ? { root } : {}),
  });
  const ref = element.ref ?? '';
  const label = footnoteLabel(props.editor, { ref }) ?? ref;

  return (
    <EditorElement
      {...props}
      as="div"
      className="mt-2 flex items-start gap-2"
      attributes={{
        ...props.attributes,
        'data-editor-html-footnote-definition': element.ref,
        id: anchor?.id,
      }}
    >
      <div
        className="mt-0.5 min-w-4 text-sm text-muted-foreground tabular-nums"
        data-editor-html-footnote-chrome="label"
      >
        {label}
      </div>
      <div className="min-w-0 flex-1" data-editor-footnote-body="">
        {props.children}
      </div>
      {anchor?.target && (
        <a
          aria-label={`Back to reference ${label}`}
          data-editor-html-footnote-chrome=""
          href={`#${anchor.target}`}
        >
          ↩
        </a>
      )}
    </EditorElement>
  );
}

export const BaseFootnoteKit = [
  BaseFootnotePlugin.configure({
    component: FootnoteReferenceElementStatic,
    initialState: { numbering: 'document' },
  }),
  BaseFootnoteDefinitionPlugin.configure({
    component: FootnoteDefinitionElementStatic,
  }),
];
