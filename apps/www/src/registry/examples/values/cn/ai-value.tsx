/** @jsxRuntime classic */
/** @jsx jsx */
import { jsx } from 'platejs/test';
import type { NodeJSON } from 'platejs';

jsx;

export const aiValue: readonly NodeJSON[] = (
  <fragment>
    <hheading level={2}>Q4 发布简报：Meridian Sync</hheading>
    <hp>
      Meridian Sync 将于 11 月 12 日向所有 Team 和 Business 工作区上线。它用
      Meridian 与 Salesforce 之间的实时双向同步，取代每晚的 CSV 导出。
    </hp>
    <hcallout variant="warning">
      <hp>
        <htext bold>未决风险：</htext>Salesforce 对每个组织的 API
        调用量设有上限，因此记录数超过 40,000 的账户将保留在 beta 开关下，直到
        10 月下旬批量写入上线。
      </hp>
    </hcallout>
    <hp>
      Beta 团队每周核对 CRM
      的时间从约六小时降到不到一小时，关于管道数据过期的支持工单减少了一半。发布公告以节省的时间开篇，而不是罗列集成功能。
    </hp>
    <hheading level={3}>里程碑</hheading>
    <htable>
      <htr>
        <hth>
          <hp>阶段</hp>
        </hth>
        <hth>
          <hp>负责人</hp>
        </hth>
        <hth>
          <hp>目标日期</hp>
        </hth>
      </htr>
      <htr>
        <htd>
          <hp>私测收尾</hp>
        </htd>
        <htd>
          <hp>Priya Shah</hp>
        </htd>
        <htd>
          <hp>10 月 15 日</hp>
        </htd>
      </htr>
      <htr>
        <htd>
          <hp>定价与文档冻结</hp>
        </htd>
        <htd>
          <hp>Marcus Lee</hp>
        </htd>
        <htd>
          <hp>10 月 29 日</hp>
        </htd>
      </htr>
      <htr>
        <htd>
          <hp>正式发布</hp>
        </htd>
        <htd>
          <hp>Dana Ortiz</hp>
        </htd>
        <htd>
          <hp>11 月 12 日</hp>
        </htd>
      </htr>
    </htable>
    <hheading level={3}>上线清单</hheading>
    <hp indent={1} listType="bulleted">
      发布当天为 10% 的工作区开启同步
    </hp>
    <hp indent={1} listType="bulleted">
      发布 Salesforce 配置指南和 API 限额常见问题
    </hp>
    <hp indent={1} listType="bulleted">
      正式发布前向支持团队讲解回滚流程
    </hp>
  </fragment>
);
