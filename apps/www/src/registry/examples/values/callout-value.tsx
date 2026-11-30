/** @jsxRuntime classic */
/** @jsx jsx */
import { jsx } from '@platejs/test';

jsx;

export const calloutValue = (
  <fragment>
    <hheading level={2}>Callouts</hheading>
    <hp>
      Use callouts to highlight important information and organize content with
      visual emphasis.
    </hp>
    <hcallout icon="💡">
      <hp>
        <htext bold>Callout:</htext> Callouts are multi-block containers that
        hold paragraphs, lists, and code blocks without disrupting flow.
      </hp>
      <hp indent={1} listType="bulleted">
        Press Enter inside a callout to add another paragraph or list item.
      </hp>
      <hp indent={1} listType="bulleted">
        Press Enter on a trailing empty paragraph to exit the callout.
      </hp>
    </hcallout>
    <hcallout variant="note">
      <hp>
        <htext bold>Note:</htext> Semantic variants map directly to GitHub
        Flavored Markdown alerts like <htext code>{'> [!NOTE]'}</htext>.
      </hp>
    </hcallout>
    <hcallout variant="tip">
      <hp>
        <htext bold>Tip:</htext> Use the appearance menu in the top-right corner
        to switch variants or reset custom styling.
      </hp>
    </hcallout>
    <hcallout variant="warning">
      <hp>
        <htext bold>Warning:</htext> Important considerations or potential
        issues users should be aware of.
      </hp>
    </hcallout>
    <hcallout variant="caution">
      <hp>
        <htext bold>Caution:</htext> Critical actions or breaking risks that
        need extra attention.
      </hp>
    </hcallout>
    <hp>
      Click on any callout icon to customize it with the emoji picker. Callouts
      support rich formatting and can contain any content.
    </hp>
  </fragment>
);
