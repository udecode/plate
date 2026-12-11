'use client';

import { PagedEditor } from '@/registry/blocks/editor-paged/components/editor/paged-editor';

import { HOME_STAGE_BODY_HEIGHT } from './home-apps';
import { homePagedValue } from './home-content';

export function HomePagedView() {
  return (
    <PagedEditor
      className={HOME_STAGE_BODY_HEIGHT}
      exportFilename="master-services-agreement.docx"
      initialValue={homePagedValue}
      serif
    />
  );
}
