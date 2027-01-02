/** @jsxRuntime classic */
/** @jsx jsx */
import { jsx } from 'platejs/test';
import type { NodeJSON } from 'platejs';

jsx;

export const columnValue: readonly NodeJSON[] = (
  <fragment>
    <hheading level={2}>Marlow R2 发布简报</hheading>
    <element type="horizontalRule">
      <htext />
    </element>
    <hcolumngroup>
      <hcolumn>
        <hheading level={3}>为什么是现在</hheading>
        <hp>记者整理录音要花好几个小时。</hp>
        <hp indent={1} listType="bulleted">
          手机在风中录音会破音
        </hp>
        <hp indent={1} listType="bulleted">
          文字稿总要晚一天
        </hp>
      </hcolumn>
      <hcolumn>
        <hheading level={3}>发布之前</hheading>
        <hp>周五由 Mara 逐项验收。</hp>
        <hp checked indent={1} listType="task">
          电池续航测试
        </hp>
        <hp checked={false} indent={1} listType="task">
          印制快速上手卡
        </hp>
      </hcolumn>
    </hcolumngroup>
    <hcolumngroup>
      <hcolumn width={7}>
        <hheading level={3}>发布内容</hheading>
        <hp>
          R2 是一款口袋录音机，边录边转成文字。十二家试用的编辑部里，
          <htext bold>十家</htext>想把机器留下。
        </hp>
        <hcallout variant="warning">
          <hp>
            包装盒必须在 <htext bold>2 月 19 日</htext>
            前印好，否则发布推迟一周。
          </hp>
        </hcallout>
      </hcolumn>
      <hcolumn width={3}>
        <hheading level={3}>要点</hheading>
        <hp>
          <htext bold>售价</htext> $249
        </hp>
        <hp>
          <htext bold>日期</htext> 3/9
        </hp>
        <hp>
          <htext bold>主管</htext> Mara
        </hp>
        <hp>
          <htext bold>首批</htext> 4k
        </hp>
      </hcolumn>
    </hcolumngroup>
    <hcolumngroup>
      <hcolumn>
        <hheading level={3}>试点</hheading>
        <hp>
          <htext bold>2 月 1 日</htext>
        </hp>
        <hp>十二家编辑部用它录制真实采访。</hp>
      </hcolumn>
      <hcolumn>
        <hheading level={3}>预售</hheading>
        <hp>
          <htext bold>2 月 16 日</htext>
        </hp>
        <hp>官网开放订购，早鸟价 $199。</hp>
      </hcolumn>
      <hcolumn>
        <hheading level={3}>发布</hheading>
        <hp>
          <htext bold>3 月 9 日</htext>
        </hp>
        <hp>首日发往 14 个国家。</hp>
      </hcolumn>
    </hcolumngroup>
  </fragment>
);
