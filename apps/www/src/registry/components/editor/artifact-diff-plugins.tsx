'use client';

import type { PluginReference } from 'platejs';
import { AuthoredPlugin } from 'platejs/authored';
import { CodeBlockPlugin, nodeView } from 'platejs/react';

import { ArtifactDesignPlugin } from './artifact-ux';
import { BasicNodesKit } from './basic-nodes';
import { CodeBlockElement, CodeBlockKit } from './code-block';
import type { CodeBlockElementProps } from './code-block-container';

/** Code block renderer for diffs that wraps long lines by default so panes stay free of horizontal overflow. */
export function DiffCodeBlockElement(props: CodeBlockElementProps) {
  return <CodeBlockElement {...props} defaultLineWrap />;
}

/** Shared Plate plugin stack for Docs turn/version diffs and Sandbox HTML diffs. */
export const DIFF_PLUGINS: readonly PluginReference[] = [
  ...BasicNodesKit,
  ...CodeBlockKit,
  CodeBlockPlugin,
  nodeView({
    component: DiffCodeBlockElement,
    hydrate: 'eager',
    type: CodeBlockPlugin.key,
  }),
  AuthoredPlugin,
  ArtifactDesignPlugin,
];
