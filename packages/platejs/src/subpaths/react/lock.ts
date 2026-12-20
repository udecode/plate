import React from 'react';

import {
  getEditorReadOnlyState,
  setEditorReadOnly,
  setEditorViewing,
} from '../root/base';
import { type EditorControllerRootMeta, initialAreaOwner } from './controller';

// Publish the lock before React runs layout cleanups in removed sibling controls.
export class EditorLock extends React.Component<{
  meta: EditorControllerRootMeta;
  contentReadOnly?: boolean;
}> {
  getSnapshotBeforeUpdate() {
    const { meta, contentReadOnly } = this.props;
    if (contentReadOnly !== undefined) {
      meta.initialReadOnly = contentReadOnly;
    } else if (initialAreaOwner.get(meta.initialView) !== null) {
      const locked = meta.initialReadOnly ?? meta.readOnly;
      const wasLocked = getEditorReadOnlyState(meta.initialView);
      setEditorReadOnly(meta.initialView, locked);

      return Boolean(wasLocked);
    }
    return null;
  }

  componentDidMount() {
    const { meta, contentReadOnly } = this.props;
    if (contentReadOnly !== undefined) meta.initialReadOnly = contentReadOnly;
  }

  componentDidUpdate(
    _prevProps: Readonly<typeof this.props>,
    _prevState: unknown,
    wasLocked: boolean | null
  ) {
    const { meta } = this.props;
    const locked = meta.initialReadOnly ?? meta.readOnly;
    if (wasLocked !== null && (wasLocked || locked)) {
      setEditorViewing(meta.initialView, locked);
    }
  }

  render() {
    return null;
  }
}
