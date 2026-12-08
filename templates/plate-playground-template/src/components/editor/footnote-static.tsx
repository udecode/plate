import {
  BaseFootnoteDefinitionPlugin,
  BaseFootnotePlugin,
} from 'platejs/footnote';
import { EditorElement, type EditorElementProps } from 'platejs/static';

export function FootnoteReferenceElementStatic(
  props: EditorElementProps<typeof BaseFootnotePlugin>
) {
  const { element } = props;
  const anchor = props.editor
    .plugin(BaseFootnotePlugin)
    .read.anchor({ path: props.path });

  return (
    <EditorElement
      {...props}
      as="sup"
      className="mx-0.5 align-super font-medium text-foreground text-xs underline decoration-foreground/40 underline-offset-2"
    >
      {props.children}
      <a
        data-editor-html-footnote-ref={element.ref}
        href={anchor?.target ? `#${anchor.target}` : undefined}
        id={anchor?.id}
      >
        [{element.ref ?? ''}]
      </a>
    </EditorElement>
  );
}

export function FootnoteDefinitionElementStatic(
  props: EditorElementProps<typeof BaseFootnoteDefinitionPlugin>
) {
  const { element } = props;
  const anchor = props.editor
    .plugin(BaseFootnotePlugin)
    .read.anchor({ path: props.path });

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
        className="mt-0.5 min-w-4 text-muted-foreground text-sm tabular-nums"
        data-editor-html-footnote-chrome="label"
      >
        {element.ref ?? ''}
      </div>
      <div className="min-w-0 flex-1" data-editor-footnote-body="">
        {props.children}
      </div>
      {anchor?.target && (
        <a
          aria-label={`Back to reference ${element.ref}`}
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
  }),
  BaseFootnoteDefinitionPlugin.configure({
    component: FootnoteDefinitionElementStatic,
  }),
];
