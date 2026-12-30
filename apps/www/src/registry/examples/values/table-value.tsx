/** @jsxRuntime classic */
/** @jsx jsx */
import { jsx } from 'platejs/test';
import type { NodeJSON } from 'platejs';

jsx;

export const createTable = (spanning?: boolean) => (
  <fragment>
    <htable>
      {spanning && (
        <htr>
          <hth colSpan={4}>
            <hp>
              <htext bold>Q4 Production Service SLAs</htext>
            </hp>
          </hth>
        </htr>
      )}
      <htr>
        <hth>
          <hp>
            <htext bold>Service</htext>
          </hp>
        </hth>
        <hth>
          <hp>
            <htext bold>Owner</htext>
          </hp>
        </hth>
        <hth>
          <hp>
            <htext bold>p95 Latency</htext>
          </hp>
        </hth>
        <hth>
          <hp>
            <htext bold>Uptime</htext>
          </hp>
        </hth>
      </htr>
      <htr>
        <htd>
          <hp>
            <htext bold>Realtime Sync</htext>
          </hp>
        </htd>
        <htd>
          <hp>Maya Chen</hp>
        </htd>
        <htd>
          <hp>18 ms</hp>
        </htd>
        <htd>
          <hp>99.98%</hp>
        </htd>
      </htr>
      <htr>
        <htd>
          <hp>
            <htext bold>Document API</htext>
          </hp>
        </htd>
        <htd>
          <hp>Liam Patel</hp>
        </htd>
        <htd>
          <hp>42 ms</hp>
        </htd>
        <htd>
          <hp>99.95%</hp>
        </htd>
      </htr>
      <htr>
        <htd>
          <hp>
            <htext bold>Search Index</htext>
          </hp>
        </htd>
        <htd>
          <hp>Sofia Lind</hp>
        </htd>
        <htd>
          <hp>95 ms</hp>
        </htd>
        <htd>
          <hp>99.91%</hp>
        </htd>
      </htr>
      <htr>
        <htd>
          <hp>
            <htext bold>Export Worker</htext>
          </hp>
        </htd>
        <htd>
          <hp>Noah Kim</hp>
        </htd>
        <htd>
          <hp>210 ms</hp>
        </htd>
        <htd>
          <hp>99.84%</hp>
        </htd>
      </htr>
      <htr>
        <htd>
          <hp>
            <htext bold>Auth Gateway</htext>
          </hp>
        </htd>
        <htd>
          <hp>Elena Rossi</hp>
        </htd>
        <htd>
          <hp>12 ms</hp>
        </htd>
        <htd>
          <hp>99.99%</hp>
        </htd>
      </htr>
    </htable>
  </fragment>
);

export const tableValue: readonly NodeJSON[] = (
  <fragment>
    <hheading level={2}>Table</hheading>
    <hp>
      Hover a border to insert rows or columns, double-click a column edge to
      auto-fit, sort from the column menu, and pick borders, stripes, or density
      from table options before copying it as CSV or Markdown.
    </hp>
    {createTable()}
  </fragment>
);

export const tableMergeValue = (
  <fragment>
    <hheading level={3}>Table Merge</hheading>
    <hp>
      You can disable cell span editing using{' '}
      <htext code>allowCellSpanEditing: false</htext> option. Try it out:
    </hp>
    {createTable(true)}
  </fragment>
);
