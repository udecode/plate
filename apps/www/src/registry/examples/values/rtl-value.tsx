/** @jsxRuntime classic */
/** @jsx jsx */
import { jsx } from 'platejs/test';
import type { NodeJSON } from 'platejs';

jsx;

const createDoneTask = (text: string) => (
  <hp checked indent={1} listType="task">
    {text}
  </hp>
);

const createOpenTask = (text: string) => (
  <hp checked={false} indent={1} listType="task">
    {text}
  </hp>
);

const createSubItem = (text: string) => (
  <hp indent={2} listType="bulleted">
    {text}
  </hp>
);

const createHeaderCell = (text: string) => (
  <hth>
    <hp>
      <htext bold>{text}</htext>
    </hp>
  </hth>
);

const createCell = (text: string) => (
  <htd>
    <hp>{text}</hp>
  </htd>
);

const createRow = (cells: string[]) => <htr>{cells.map(createCell)}</htr>;

const createLaunchBrief = ({
  checklist,
  closing,
  intro,
  markets,
  payout,
  quote,
  rollout,
  title,
}: {
  checklist: { done: string[]; heading: string; open: string[] };
  closing: string;
  intro: string;
  markets: { columns: string[]; heading: string; rows: string[][] };
  payout: {
    after: string;
    before: string;
    code: string;
    heading: string;
    terms: string;
  };
  quote: string;
  rollout: {
    everywhere: string;
    heading: string;
    next: string;
    pilot: string;
    pilotChecks: string[];
  };
  title: string;
}): readonly NodeJSON[] => (
  <fragment>
    <hheading level={2}>{title}</hheading>
    <hp>{intro}</hp>
    <hblockquote>
      <hp>{quote}</hp>
    </hblockquote>
    <hp>
      <htext />
    </hp>
    <hheading level={3}>{checklist.heading}</hheading>
    {checklist.done.map(createDoneTask)}
    {checklist.open.map(createOpenTask)}
    <hheading level={3}>{rollout.heading}</hheading>
    <hp indent={1} listType="numbered">
      {rollout.pilot}
    </hp>
    {rollout.pilotChecks.map(createSubItem)}
    <hp indent={1} listType="numbered">
      {rollout.everywhere}
    </hp>
    <hp indent={1} listType="numbered">
      {rollout.next}
    </hp>
    <hheading level={3}>{markets.heading}</hheading>
    <htable>
      <htr>{markets.columns.map(createHeaderCell)}</htr>
      {markets.rows.map(createRow)}
    </htable>
    <hheading level={3}>{payout.heading}</hheading>
    <hp textAlign="justify">{payout.terms}</hp>
    <hp>
      <htext>{payout.before}</htext>
      <hinlineequation latex="N = A(1 - r) - f">
        <htext />
      </hinlineequation>
      <htext>{payout.after}</htext>
    </hp>
    <hequation latex="N = 250 \times (1 - 0.008) - 1.20 = 246.80">
      <htext />
    </hequation>
    <hcodeblock language="javascript">{payout.code}</hcodeblock>
    <hp textAlign="center">{closing}</hp>
  </fragment>
);

const ENGLISH_QUOTE =
  "We used to wait three days for payouts. Now last night's sales land before breakfast.\nPriya Raman, COO at Harbor Grocers";

export const rtlValues = {
  ar: createLaunchBrief({
    checklist: {
      done: [
        'اعتماد بطاقات Visa ومدى مع البنك',
        'ترجمة الإيصالات ورسائل الاسترداد إلى العربية',
      ],
      heading: 'قبل الإطلاق',
      open: [
        'تشغيل 2,000 عملية تجريبية على بيئة staging',
        'تدريب فريق الدعم على طلبات الاسترداد فوق 5,000\u00A0ر.س',
      ],
    },
    closing:
      'موعد الإطلاق: الأحد 17\u00A0يناير، الساعة 9:00 بتوقيت الرياض (UTC+3)',
    intro:
      'يصل الإصدار v2.4 إلى 40 متجرًا في الرياض يوم الأحد 17\u00A0يناير، ثم إلى دبي والكويت. تُحوَّل المبيعات في اليوم نفسه (same-day payout) ابتداءً من 1.20\u00A0ر.س للعملية، والشروط على atlaspay.example/gulf.',
    markets: {
      columns: ['السوق', 'المسؤول', 'الحالة'],
      heading: 'الأسواق',
      rows: [
        ['الرياض', 'ليان القحطاني', 'ينطلق في 17\u00A0يناير'],
        ['دبي', 'عمر حداد', 'قيد الاختبار (v2.4.1)'],
        ['الكويت', 'نور العنزي', 'بانتظار موافقة البنك'],
      ],
    },
    payout: {
      after: ' عن كل عملية. عند بيع بقيمة 250\u00A0ر.س يصله:',
      before: 'يستلم المتجر ',
      code: `const payout = new Intl.NumberFormat('ar-SA', {
  currency: 'SAR',
  style: 'currency',
});

payout.format(246.8); // \u200F٢٤٦٫٨٠ ر.س.\u200F`,
      heading: 'ما يصل إلى المتجر',
      terms:
        'الرسوم 0.8 في المئة من قيمة العملية (r) مع مبلغ ثابت قدره 1.20\u00A0ر.س (f). تُعاد الرسوم كاملة عند الاسترداد خلال 14 يومًا، وتُراجع الأسعار مع كل إصدار جديد (الإصدار القادم v2.5).',
    },
    quote: ENGLISH_QUOTE,
    rollout: {
      everywhere: 'فتح الخدمة لكل متاجر الرياض بعد 48 ساعة بلا أعطال',
      heading: 'خطوات الإطلاق',
      next: 'الانتقال إلى دبي ثم الكويت',
      pilot: 'فتح الخدمة لأول 40 متجرًا في الرياض',
      pilotChecks: [
        'متابعة العمليات المرفوضة كل ساعة',
        'إبقاء الإصدار v2.3 جاهزًا للتراجع (rollback)',
      ],
    },
    title: 'إطلاق Atlas Pay v2.4 في الخليج',
  }),
  en: createLaunchBrief({
    checklist: {
      done: [
        'Certify Visa and mada cards with the bank',
        'Translate receipts and refund emails into Arabic',
      ],
      heading: 'Before launch',
      open: [
        'Run 2,000 test payments on staging',
        'Brief support on refunds over SAR 5,000',
      ],
    },
    closing: 'Go-live: Sunday, 17 January, 9:00 Riyadh time (UTC+3)',
    intro:
      'Version 2.4 reaches 40 stores in Riyadh (الرياض) on Sunday, 17 January, then Dubai and Kuwait City. Same-day payouts start at SAR 1.20 (terms: atlaspay.example/gulf).',
    markets: {
      columns: ['Market', 'Owner', 'Status'],
      heading: 'Markets',
      rows: [
        ['Riyadh', 'Layan Al-Qahtani', 'Live on 17 January'],
        ['Dubai', 'Omar Haddad', 'In testing (v2.4.1)'],
        ['Kuwait City', 'Nour Al-Enezi', 'Waiting on the bank'],
      ],
    },
    payout: {
      after: ' on each payment. A SAR 250 sale pays out:',
      before: 'The store receives ',
      code: `const payout = new Intl.NumberFormat('en-SA', {
  currency: 'SAR',
  style: 'currency',
});

payout.format(246.8); // SAR 246.80`,
      heading: 'What the store receives',
      terms:
        'The fee is 0.8% of the sale (r) plus SAR 1.20 (f). Refunds within 14 days return the whole fee, and rates are reviewed with every release (next: v2.5).',
    },
    quote:
      'كنا ننتظر التحويل ثلاثة أيام. الآن تصل مبيعات المساء إلى حسابنا قبل الإفطار.\nهند الشمري، مديرة العمليات في متاجر سدرة',
    rollout: {
      everywhere: 'Open to every store in Riyadh after 48 hours without errors',
      heading: 'Rollout',
      next: 'Move on to Dubai, then Kuwait City',
      pilot: 'Open to the first 40 stores in Riyadh',
      pilotChecks: [
        'Check declined payments every hour',
        'Keep v2.3 ready for a rollback',
      ],
    },
    title: 'Atlas Pay v2.4 Gulf launch',
  }),
  he: createLaunchBrief({
    checklist: {
      done: [
        'אישור כרטיסי Visa ו-Mastercard מול הבנק',
        'תרגום קבלות והודעות זיכוי לעברית',
      ],
      heading: 'לפני ההשקה',
      open: [
        'הרצת 2,000 עסקאות ניסיון בסביבת staging',
        'תדרוך צוות התמיכה על זיכויים מעל 5,000\u00A0₪',
      ],
    },
    closing: 'מועד ההשקה: יום ראשון, 17\u00A0בינואר, 9:00 שעון ישראל (UTC+2)',
    intro:
      'גרסה v2.4 מגיעה ל-40 חנויות בתל אביב ביום ראשון, 17\u00A0בינואר, ואחר כך לחיפה ולבאר שבע. הכסף מועבר באותו היום (same-day payout) החל מ-1.20\u00A0₪ לעסקה. לתנאים: atlaspay.example/il.',
    markets: {
      columns: ['עיר', 'באחריות', 'סטטוס'],
      heading: 'ערים',
      rows: [
        ['תל אביב', 'נועה לוי', 'עולה לאוויר ב-17\u00A0בינואר'],
        ['חיפה', 'איתי כהן', 'בבדיקות (v2.4.1)'],
        ['באר שבע', 'מאיה ברק', 'ממתינה לאישור הבנק'],
      ],
    },
    payout: {
      after: ' על כל עסקה. ממכירה של 250\u00A0₪ יתקבלו:',
      before: 'החנות מקבלת ',
      code: `const payout = new Intl.NumberFormat('he-IL', {
  currency: 'ILS',
  style: 'currency',
});

payout.format(246.8); // 246.80 ₪`,
      heading: 'כמה החנות מקבלת',
      terms:
        'העמלה היא 0.8% מסכום העסקה (r) ועוד 1.20\u00A0₪ (f). בזיכוי תוך 14 יום העמלה מוחזרת במלואה, והתעריף נבדק מחדש בכל גרסה (הגרסה הבאה: v2.5).',
    },
    quote: ENGLISH_QUOTE,
    rollout: {
      everywhere: 'פתיחה לכל החנויות בתל אביב אחרי 48 שעות ללא תקלות',
      heading: 'שלבי ההשקה',
      next: 'מעבר לחיפה ולאחר מכן לבאר שבע',
      pilot: 'פתיחה ל-40 החנויות הראשונות בתל אביב',
      pilotChecks: [
        'מעקב שעתי אחר עסקאות שנדחו',
        'שמירת גרסה v2.3 מוכנה לשחזור (rollback)',
      ],
    },
    title: 'השקת Atlas Pay v2.4 בתל אביב',
  }),
} satisfies Record<string, readonly NodeJSON[]>;
