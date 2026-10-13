import { describe, expect, it } from 'vitest';
import type { Transaction } from '../types';
import { buildRunningBalances } from './runningBalance';
import { summarizeTransactions } from './transactionAccounting';

const day = (dayOfMonth: number) => new Date(2026, 7, dayOfMonth, 10, 0, 0).getTime();

function transaction(overrides: Partial<Transaction>): Transaction {
  return {
    id: 'txn',
    ledgerId: 'daily-ledger',
    categoryId: 'food',
    amount: 100,
    type: 'expense',
    note: '',
    tags: [],
    occurredAt: day(10),
    createdAt: 1,
    ...overrides,
  };
}

describe('流水逐笔结余', () => {
  it('按发生时间正序累加，越晚的越接近本月结余', () => {
    const rows = [
      transaction({ id: 'late', amount: 20, occurredAt: day(20) }),
      transaction({ id: 'income', type: 'income', categoryId: 'salary', amount: 100, occurredAt: day(1) }),
      transaction({ id: 'middle', amount: 30, occurredAt: day(10) }),
    ];

    const balances = buildRunningBalances(rows);

    expect(balances.get('income')).toBe(100);
    expect(balances.get('middle')).toBe(70);
    expect(balances.get('late')).toBe(50);
  });

  it('最后一笔的结余等于整月汇总，两处口径必须一致', () => {
    const rows = [
      transaction({ id: 'income', type: 'income', categoryId: 'salary', amount: 500, occurredAt: day(1) }),
      transaction({ id: 'expense-a', amount: 120, occurredAt: day(5) }),
      transaction({ id: 'refund', type: 'income', kind: 'refund', categoryId: 'refund-category', amount: 20, occurredAt: day(6) }),
      transaction({ id: 'expense-b', amount: 80, occurredAt: day(7) }),
    ];

    const latest = [...rows].sort((a, b) => b.occurredAt - a.occurredAt)[0];
    const balances = buildRunningBalances(rows);

    expect(balances.get(latest.id)).toBe(summarizeTransactions(rows).balance);
    expect(balances.get(latest.id)).toBe(320);
  });

  it('退款算加、转账不计入结余', () => {
    const rows = [
      transaction({ id: 'expense', amount: 50, occurredAt: day(1) }),
      transaction({ id: 'transfer', type: 'transfer', amount: 999, occurredAt: day(2) }),
      transaction({ id: 'refund', type: 'income', kind: 'refund', categoryId: 'refund-category', amount: 20, occurredAt: day(3) }),
    ];

    const balances = buildRunningBalances(rows);

    expect(balances.get('expense')).toBe(-50);
    expect(balances.get('transfer')).toBe(-50);
    expect(balances.get('refund')).toBe(-30);
  });

  it('不修改传入数组的顺序', () => {
    const rows = [
      transaction({ id: 'late', amount: 20, occurredAt: day(20) }),
      transaction({ id: 'early', amount: 30, occurredAt: day(2) }),
    ];

    buildRunningBalances(rows);

    expect(rows.map((row) => row.id)).toEqual(['late', 'early']);
  });

  it('没有流水时返回空表', () => {
    expect(buildRunningBalances([]).size).toBe(0);
  });
});
