import {
  field,
  type SubmitLease,
} from '@/registry/examples/values/field-submit-value';

export const submitLease: SubmitLease = {
  app: '应用',
  copy: {
    accepted: '已接受',
    complete: '已完成',
    continueAs: (role) => `继续以${role}身份填写`,
    fixBeforeSubmit: '提交前请先处理以下字段',
    notAccepted: '未接受',
    notAnswered: '待填写',
    notApplicable: '不适用',
    prefill: '填入示例',
    printPreview: '打印预览',
    progress: (done, total) => `必填 ${done}/${total}`,
    ready: '可以提交',
    refusals: {
      'answer-conflict': '同名字段的值不一致。',
      fallback: '模板暂时无法提交，请在编辑模板中检查字段。',
      'invalid-value': '填写的值无效。',
      'missing-required': '必填，请先填写。',
      skipped: '不适用，请清空后再提交。',
      waiting: (role) => `需要${role}先填写。`,
      'wrong-role': '由其他角色填写。',
    },
    submit: '提交',
    submittedAs: (role) => `已以${role}身份提交`,
    summary: '摘要',
    waitingOn: (roles) => `等待${roles}`,
  },
  labels: { author: '编辑模板', 房东: '房东', 租客: '租客' },
  locale: 'zh-CN',
  roles: { 应用: '房屋信息', 房东: '房东', 租客: '租客' },
  sample: {
    address: '北京市朝阳区建国路 1 号',
    rent: 8000,
    tenant_name: '林小雨',
  },
  separator: '、',
  tenant: '租客',
  value: [
    {
      children: [{ text: '租赁合同' }],
      level: 2,
      type: 'heading',
    },
    {
      children: [
        { text: '房东将位于 ' },
        field('address', 'text', '地址', '应用', {
          name: 'address',
          required: true,
        }),
        { text: ' 的房屋出租给 ' },
        field('tenant', 'text', '租客姓名', '租客', {
          name: 'tenant_name',
          required: true,
        }),
        { text: '，租期十二个月，月租 ¥' },
        field('rent', 'number', '月租', '应用', {
          name: 'rent',
          required: true,
        }),
        { text: '，每月 1 日前支付。' },
      ],
      type: 'paragraph',
    },
    {
      children: [
        { text: '是否允许养宠物？' },
        field('pets', 'choice', '允许养宠物', '房东', {
          name: 'pets_allowed',
          options: [
            { label: '是', value: 'yes' },
            { label: '否', value: 'no' },
          ],
          required: true,
        }),
        { text: '。如允许，租客的宠物名字为 ' },
        field('pet-name', 'text', '宠物名字', '租客', {
          condition: { ref: 'pets', test: 'equals', value: 'yes' },
          name: 'pet_name',
          required: true,
        }),
        { text: '。' },
      ],
      type: 'paragraph',
    },
    {
      children: [
        field('rules', 'checkbox', '房屋守则', '租客', {
          name: 'house_rules',
          required: true,
        }),
        {
          text: ' 我已阅读并接受房屋守则：晚上 10 点后保持安静，室内禁止吸烟。租客签字 ',
        },
        field('tenant-again', 'text', '租客姓名', '租客', {
          name: 'tenant_name',
          required: true,
        }),
      ],
      type: 'paragraph',
    },
  ],
};
