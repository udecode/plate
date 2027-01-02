/** @jsxRuntime classic */
/** @jsx jsx */
import { jsx } from 'platejs/test';
import type { NodeJSON } from 'platejs';

jsx;

export const indentValue: readonly NodeJSON[] = (
  <fragment>
    <hheading level={2}>主服务协议</hheading>
    <hp>2027 年 3 月 2 日生效 · 青梧设计工作室与禾屿咖啡有限公司</hp>
    <hp firstLineIndent={32}>
      本协议约定青梧设计工作室（以下简称“工作室”）为禾屿咖啡有限公司（以下简称“客户”）设计并维护包装、门店标识与网页的条款。双方此前就同一工作往来的提案、报价与邮件，均由本协议取代。
    </hp>
    <hheading level={3}>1. 费用与付款</hheading>
    <hp>客户按以下条款，以人民币向工作室支付已完成工作的费用。</hp>
    <hp indent={1}>
      1.1 工作室于每月第一个工作日开具账单，客户应在收到账单后 30
      日内付清。如款项逾期或存在争议，按以下方式处理：
    </hp>
    <hp indent={2}>(a) 逾期未付的余额按每月 1% 计息，直至付清；</hp>
    <hp indent={2}>(b) 无争议的部分应按时支付，其余部分由客户书面说明理由。</hp>
    <hp indent={1}>1.2 差旅与印刷费用须事先取得客户的书面同意。</hp>
    <hheading level={3}>2. 术语定义</hheading>
    <hp firstLineIndent={-48} indentStart={48}>
      <htext bold>“工作日”</htext>
      <htext>
        指除周六、周日及国家法定节假日以外的任何一天，截至北京时间下午 5
        时；此后送达的文件视为下一个工作日收到。
      </htext>
    </hp>
    <hp firstLineIndent={-48} indentStart={48}>
      <htext bold>“交付成果”</htext>
      <htext>
        指双方签署的工作说明书中列明的最终设计稿、源文件与书面规范，包括客户以书面形式确认接受的任何修订版本。
      </htext>
    </hp>
    <hheading level={3}>3. 签署前声明</hheading>
    <hp indentEnd={96} indentStart={48}>
      “签署本协议即表示各方确认：已完整阅读本协议；签署人有权代表该方订立本协议；发送至对方项目负责人的电子邮件，自下一个工作日起视为书面通知。”
    </hp>
  </fragment>
);
