'use no memo';

import {
  type Editor,
  FootnoteDefinitionPlugin,
  FootnotePlugin,
  footnoteAnchor,
  footnoteLabel,
  isElementNode,
  type NodeJSON,
  type NodeKey,
  span,
  valueOf,
  widthOf,
} from 'platejs';
import {
  type EditorElementProps,
  EditorElement,
  staticRootOf,
} from 'platejs/static';

function nodeKeyAtStaticPath(
  editor: Editor,
  path: readonly number[],
  root?: string
): NodeKey | undefined {
  const effectiveRoot = root && root !== 'main' ? root : undefined;
  const docValue = valueOf(editor);
  let children: readonly NodeJSON[] = effectiveRoot
    ? (docValue.roots?.[effectiveRoot] ?? [])
    : docValue.children;
  let pos = 0;
  for (let d = 0; d < path.length; d += 1) {
    const idx = path[d];
    if (idx < 0 || idx >= children.length) return undefined;
    for (let i = 0; i < idx; i += 1) {
      pos += widthOf(editor.state, children[i]);
    }
    const target = children[idx];
    if (d === path.length - 1) {
      for (const [key, at] of editor.doc.nodes(
        span(pos, pos + 1, effectiveRoot)
      )) {
        if (at.pos === pos) return key;
      }
      return undefined;
    }
    if (!isElementNode(target)) return undefined;
    pos += 1;
    ({ children } = target);
  }
  return undefined;
}

function resolveStaticRoot(props: EditorElementProps): string | undefined {
  const fromAttr =
    typeof props.attributes['data-editor-root'] === 'string'
      ? props.attributes['data-editor-root']
      : undefined;
  const resolved = fromAttr ?? staticRootOf(props.editor);
  return resolved && resolved !== 'main' ? resolved : undefined;
}

export function FootnoteReferenceElementStatic(props: EditorElementProps) {
  const { element } = props;
  const root = resolveStaticRoot(props);
  const key = nodeKeyAtStaticPath(props.editor, props.path, root);
  const anchor = key
    ? footnoteAnchor(props.editor, {
        key,
        ...(root ? { root } : {}),
      })
    : undefined;
  const ref = typeof element.ref === 'string' ? element.ref : '';
  const label =
    footnoteLabel(props.editor, { ref, ...(root ? { root } : {}) }) ?? ref;

  return (
    <EditorElement
      {...props}
      as="sup"
      className="relative -top-1 px-px align-baseline text-[11px] leading-none font-medium text-foreground/80 no-underline hover:text-foreground hover:underline hover:decoration-foreground/60 hover:underline-offset-2"
    >
      {props.children}
      <a
        data-editor-html-footnote-ref={ref}
        href={anchor?.target ? `#${anchor.target}` : undefined}
        id={anchor?.id}
      >
        {label}
      </a>
    </EditorElement>
  );
}

export function FootnoteDefinitionElementStatic(props: EditorElementProps) {
  const { element } = props;
  const root = resolveStaticRoot(props);
  const key = nodeKeyAtStaticPath(props.editor, props.path, root);
  const anchor = key
    ? footnoteAnchor(props.editor, {
        key,
        ...(root ? { root } : {}),
      })
    : undefined;
  const ref = typeof element.ref === 'string' ? element.ref : '';
  const label =
    footnoteLabel(props.editor, { ref, ...(root ? { root } : {}) }) ?? ref;

  return (
    <EditorElement
      {...props}
      as="div"
      className="mt-2 flex items-start gap-2"
      data-editor-html-footnote-definition={ref}
      id={anchor?.id}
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
  FootnotePlugin.configure({
    component: FootnoteReferenceElementStatic,
    initialState: { numbering: 'document' },
  }),
  FootnoteDefinitionPlugin.configure({
    component: FootnoteDefinitionElementStatic,
  }),
];
