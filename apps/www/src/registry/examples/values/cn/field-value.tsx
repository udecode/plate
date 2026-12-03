/** @jsxRuntime classic */
/** @jsx jsx */
import { jsx } from '@platejs/test';
import type { Value } from 'platejs';

import { field, type FieldLease } from '@/registry/examples/values/field-value';

jsx;

export const fieldValue: Value = (
  <fragment>
    <hheading level={2}>租赁合同</hheading>
    <hp>
      由{' '}
      <hmention label="Ada Lovelace" ref="ada">
        <htext />
      </hmention>{' '}
      于{' '}
      <hdate value="2026-11-20">
        <htext />
      </hdate>{' '}
      为{' '}
      {field('tenant', 'text', '租客姓名', '租客', {
        name: 'tenant_name',
        required: true,
      })}{' '}
      拟定。
    </hp>
    <hp>
      房东{' '}
      {field('landlord', 'text', '房东姓名', '房东', {
        name: 'landlord_name',
        required: true,
      })}{' '}
      自 {field('start', 'date', '起租日期', '房东', { name: 'start_date' })}{' '}
      起出租位于{' '}
      {field('address', 'text', '地址', '应用', {
        name: 'address',
        required: true,
      })}{' '}
      的房屋。
    </hp>
    <htable>
      <htr>
        <hth>
          <hp>费用</hp>
        </hth>
        <hth>
          <hp>金额</hp>
        </hth>
      </htr>
      <htr>
        <htd>
          <hp>月租</hp>
        </htd>
        <htd>
          <hp>
            {field('rent', 'number', '月租', '应用', {
              name: 'rent',
              required: true,
            })}
          </hp>
        </htd>
      </htr>
      <htr>
        <htd>
          <hp>押金</hp>
        </htd>
        <htd>
          <hp>
            {field('deposit', 'number', '押金', '房东', { name: 'deposit' })}
          </hp>
        </htd>
      </htr>
    </htable>
    <hp>
      是否允许养宠物？
      {field('pets', 'choice', '允许养宠物', '房东', {
        name: 'pets_allowed',
        options: [
          { label: '是', value: 'yes' },
          { label: '否', value: 'no' },
        ],
        required: true,
      })}{' '}
      {field('has-pet', 'checkbox', '我有宠物', '租客', { name: 'has_pet' })}{' '}
      宠物名字：
      {field('pet-name', 'text', '宠物名字', '租客', {
        condition: {
          all: [
            { ref: 'pets', test: 'equals', value: 'yes' },
            { ref: 'has-pet', test: 'equals', value: true },
          ],
        },
        name: 'pet_name',
        required: true,
      })}
    </hp>
    <hp>
      由租客支付的水电燃气：
      {field('utilities', 'multiple', '水电燃气', '租客', {
        max: 2,
        name: 'utilities',
        options: [
          { label: '水', value: 'water' },
          { label: '燃气', value: 'gas' },
          { label: '电', value: 'electric' },
        ],
        required: true,
      })}{' '}
      燃气表号：
      {field('gas-meter', 'text', '燃气表号', '租客', {
        condition: { ref: 'utilities', test: 'includes', value: 'gas' },
        name: 'gas_meter',
        required: true,
      })}
    </hp>
    <hp>
      {field('rules', 'checkbox', '房屋守则', '租客', {
        name: 'house_rules',
        required: true,
      })}{' '}
      我已阅读并接受房屋守则。
    </hp>
    <hp>
      房东签名{' '}
      {field('landlord-signature', 'signature', '签名', '房东', {
        name: 'landlord_signature',
      })}{' '}
      租客{' '}
      {field('tenant-again', 'text', '租客姓名', '租客', {
        name: 'tenant_name',
        required: true,
      })}{' '}
      签名{' '}
      {field('tenant-signature', 'signature', '签名', '租客', {
        name: 'tenant_signature',
      })}
    </hp>
  </fragment>
);

export const fieldLease: FieldLease = {
  app: '应用',
  copy: {
    complete: '租约已完成，所有必填字段均已提交。',
    continueAs: (role) => `继续以${role}身份填写`,
    fallback: '模板暂时无法提交，请在编辑模板中检查字段。',
    prefill: '填入示例',
    progress: (done, total) => `必填 ${done}/${total}`,
    ready: '可以提交',
    refusals: {
      'answer-conflict': (label) => `${label}在同名字段中的值不一致。`,
      'invalid-value': (label) => `${label}的值无效。`,
      'missing-required': (label) => `请填写${label}。`,
      skipped: (label) => `${label}不适用，请清空后再提交。`,
      waiting: (label, role) => `${label}需要${role}先填写。`,
      'wrong-role': (label) => `${label}由其他角色填写。`,
    },
    submit: '提交',
    submitted: (role, pending) => `已以${role}身份提交。等待${pending}。`,
  },
  labels: { author: '编辑模板', 房东: '房东', 租客: '租客' },
  roles: { 应用: '应用数据', 房东: '房东', 租客: '租客' },
  sample: {
    address: '北京市朝阳区建国路 1 号',
    rent: 8000,
    tenant_name: '林小雨',
  },
  separator: '、',
  tenant: '租客',
  value: fieldValue,
};
