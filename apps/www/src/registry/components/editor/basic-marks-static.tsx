import {
  BoldPlugin,
  CodePlugin,
  HighlightPlugin,
  ItalicPlugin,
  KbdPlugin,
  ScriptPlugin,
  StrikethroughPlugin,
  UnderlinePlugin,
} from 'platejs';
import { type EditorLeafProps, EditorLeaf } from 'platejs/static';

import { CodeLeafStatic } from '@/registry/components/editor/code-static';
import { HighlightLeafStatic } from '@/registry/components/editor/highlight-static';
import { KbdLeafStatic } from '@/registry/components/editor/kbd-static';

const ScriptLeafStatic = (props: EditorLeafProps<typeof ScriptPlugin>) => (
  <EditorLeaf {...props} as={props.leaf.script === 'sub' ? 'sub' : 'sup'}>
    {props.children}
  </EditorLeaf>
);

export const BaseBasicMarksKit = [
  BoldPlugin,
  ItalicPlugin,
  UnderlinePlugin,
  CodePlugin.configure({ component: CodeLeafStatic }),
  StrikethroughPlugin,
  ScriptPlugin.configure({ component: ScriptLeafStatic }),
  HighlightPlugin.configure({
    component: HighlightLeafStatic,
  }),
  KbdPlugin.configure({ component: KbdLeafStatic }),
];
