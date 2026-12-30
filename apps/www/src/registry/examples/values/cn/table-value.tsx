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
              <htext bold>第四季度生产服务 SLA</htext>
            </hp>
          </hth>
        </htr>
      )}
      <htr>
        <hth>
          <hp>
            <htext bold>服务</htext>
          </hp>
        </hth>
        <hth>
          <hp>
            <htext bold>负责人</htext>
          </hp>
        </hth>
        <hth>
          <hp>
            <htext bold>p95 延迟</htext>
          </hp>
        </hth>
        <hth>
          <hp>
            <htext bold>可用性</htext>
          </hp>
        </hth>
      </htr>
      <htr>
        <htd>
          <hp>
            <htext bold>实时同步</htext>
          </hp>
        </htd>
        <htd>
          <hp>陈美雅</hp>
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
            <htext bold>文档 API</htext>
          </hp>
        </htd>
        <htd>
          <hp>李明</hp>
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
            <htext bold>搜索索引</htext>
          </hp>
        </htd>
        <htd>
          <hp>林思雨</hp>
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
            <htext bold>导出任务</htext>
          </hp>
        </htd>
        <htd>
          <hp>金诺</hp>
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
            <htext bold>认证网关</htext>
          </hp>
        </htd>
        <htd>
          <hp>王丽娜</hp>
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
    <hheading level={2}>表格</hheading>
    <hp>
      悬停边框即可插入行或列，双击列边缘自动适配宽度，在列菜单中排序，并在表格选项中设置边框、斑马纹或紧凑密度，再复制为
      CSV 或 Markdown。
    </hp>
    {createTable()}
  </fragment>
);

export const tableMergeValue = (
  <fragment>
    <hheading level={3}>表格合并</hheading>
    <hp>
      您可以使用 <htext code>allowCellSpanEditing: false</htext>{' '}
      选项禁用单元格跨行列编辑。试试看：
    </hp>
    {createTable(true)}
  </fragment>
);
