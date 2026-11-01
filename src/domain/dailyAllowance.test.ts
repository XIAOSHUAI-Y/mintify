import { describe, expect, it } from 'vitest';
import type { Budget, Category, Transaction } from '../types';
import { calculateDailyAllowance } from './dailyAllowance';

/** 2026-08 有 31 天；固定在 15 号 10:00，剩余天数 = 31 - 15 + 1 = 17。 */
const NOW = new Date(2026, 7, 15, 10, 0, 0).getTime();
const DAY = (dayOfMonth: number, hour = 10) => new Date(2026, 7, dayOfMonth, hour, 0, 0).getTime();

function category(overrides: Partial<Category>): Category {
  return {
    id: 'category',
    ledgerId: 'ledger',
    name: '分类',
    icon: 'utensils',
    color: '#F59E0B',
    type: 'expense',
    sortOrder: 0,
    isBuiltIn: false,
    ...overrides,
  };
}

function budget(overrides: Partial<Budget>): Budget {
  return {
    id: 'budget',
    ledgerId: 'ledger',
    amount: 510,
    period: 'monthly',
    yearMonth: '2026-08',
    includeOverall: false,
    dailyAllocation: true,
    createdAt: 1,
    ...overrides,
  };
}

function expense(overrides: Partial<Transaction>): Transaction {
  return {
    id: 'txn',
    ledgerId: 'ledger',
    categoryId: 'food',
    amount: 100,
    type: 'expense',
    note: '',
    tags: [],
    occurredAt: DAY(15),
    createdAt: 1,
    ...overrides,
  };
}

const CATEGORIES: Category[] = [
  category({ id: 'food' }),
  category({ id: 'takeout', parentId: 'food' }),
  category({ id: 'transport' }),
];

function run(overrides: {
  budgets?: Budget[];
  transactions?: Transaction[];
  categories?: Category[];
  yearMonth?: string;
  now?: number;
}) {
  return calculateDailyAllowance({
    budgets: overrides.budgets ?? [budget({ categoryId: 'food', amount: 510 })],
    transactions: overrides.transactions ?? [],
    categories: overrides.categories ?? CATEGORIES,
    ledgerId: 'ledger',
    yearMonth: overrides.yearMonth ?? '2026-08',
    now: overrides.now ?? NOW,
  });
}

describe('今日可花', () => {
  it('今日可花 = 按剩余天数均摊的日额度 − 今天已经花掉的', () => {
    const result = run({
      budgets: [budget({ categoryId: 'food', amount: 510 })],
      transactions: [expense({ id: 'today', amount: 20, occurredAt: DAY(15, 9) })],
    });

    // 510 / 17 = 30 的日额度，今天花了 20 → 今天还能花 10
    expect(result?.categories[0]).toMatchObject({
      categoryId: 'food',
      budgetAmount: 510,
      dailyQuota: 30,
      spentToday: 20,
      dailyAmount: 10,
      spentBeforeToday: 0,
      availableAmount: 490,
    });
    expect(result?.dailyAmount).toBeCloseTo(10, 5);
  });

  it('今天再花一笔，今日可花按 1:1 往下掉', () => {
    const result = run({
      transactions: [
        expense({ id: 'a', amount: 10, occurredAt: DAY(15, 8) }),
        expense({ id: 'b', amount: 12, occurredAt: DAY(15, 9) }),
      ],
    });

    expect(result?.categories[0].spentToday).toBe(22);
    expect(result?.categories[0].dailyAmount).toBeCloseTo(30 - 22, 5);
  });

  it('今天花超了就是负数，能看出超了多少', () => {
    const result = run({
      transactions: [expense({ id: 'big', amount: 50, occurredAt: DAY(15, 9) })],
    });

    expect(result?.categories[0].dailyAmount).toBeCloseTo(-20, 5);
    expect(result?.dailyAmount).toBeCloseTo(-20, 5);
  });

  it('前几天少花，今天的日额度就变高（结转生效）', () => {
    // 310 元 / 31 天 = 日均 10；前 14 天只花了 70，剩 240 摊到 17 天。
    const result = run({
      budgets: [budget({ categoryId: 'food', amount: 310 })],
      transactions: [expense({ amount: 70, occurredAt: DAY(10) })],
    });

    expect(result?.categories[0].spentBeforeToday).toBe(70);
    expect(result?.categories[0].dailyQuota).toBeCloseTo(240 / 17, 5);
    expect(result?.categories[0].dailyAmount).toBeCloseTo(240 / 17, 5);
    expect(result!.categories[0].dailyAmount).toBeGreaterThan(10);
  });

  it('总额是各分类今日可花之和', () => {
    const result = run({
      budgets: [
        budget({ id: 'food', categoryId: 'food', amount: 510 }),
        budget({ id: 'transport', categoryId: 'transport', amount: 170 }),
      ],
      transactions: [expense({ amount: 12, categoryId: 'food', occurredAt: DAY(15, 9) })],
    });

    expect(result?.categories).toHaveLength(2);
    expect(result?.dailyAmount).toBeCloseTo((30 - 12) + 10, 5);
    expect(result?.totalBudgetAmount).toBe(680);
  });

  it('一级分类的今天支出和之前支出都含它下面的二级', () => {
    const result = run({
      transactions: [
        expense({ id: 'before', amount: 50, categoryId: 'takeout', occurredAt: DAY(5) }),
        expense({ id: 'today', amount: 12, categoryId: 'takeout', occurredAt: DAY(15, 9) }),
      ],
    });

    expect(result?.categories[0]).toMatchObject({
      categoryId: 'food',
      spentBeforeToday: 50,
      spentToday: 12,
      availableAmount: 448,
    });
    expect(result?.categories[0].dailyQuota).toBeCloseTo((510 - 50) / 17, 5);
    expect(result?.categories[0].dailyAmount).toBeCloseTo((510 - 50) / 17 - 12, 5);
  });

  it('退款冲减今天的支出', () => {
    const original = expense({ id: 'lunch', amount: 100, occurredAt: DAY(14) });
    const refund = expense({
      id: 'refund',
      amount: 30,
      type: 'income',
      kind: 'refund',
      categoryId: 'refund-category',
      linkedExpenseTransactionId: 'lunch',
      occurredAt: DAY(15, 9),
    });

    const result = run({ transactions: [original, refund] });

    expect(result?.categories[0].spentToday).toBe(-30);
    expect(result?.categories[0].dailyAmount).toBeCloseTo((510 - 100) / 17 + 30, 5);
  });

  it('没开按天分配的分类预算和总预算都不参与', () => {
    const result = run({
      budgets: [
        budget({ id: 'overall', includeOverall: true, categoryId: undefined, amount: 9000 }),
        budget({ id: 'food', categoryId: 'food', amount: 510 }),
        budget({ id: 'transport', categoryId: 'transport', amount: 170, dailyAllocation: false }),
      ],
      transactions: [expense({ amount: 200, categoryId: 'transport', occurredAt: DAY(15, 9) })],
    });

    expect(result?.totalBudgetAmount).toBe(510);
    expect(result?.categories.map((item) => item.categoryId)).toEqual(['food']);
    expect(result?.dailyAmount).toBeCloseTo(30, 5);
  });

  it('最后一天日额度就是剩余全部', () => {
    const result = run({ now: new Date(2026, 7, 31, 9, 0, 0).getTime() });

    expect(result?.daysRemaining).toBe(1);
    expect(result?.categories[0].dailyQuota).toBeCloseTo(510, 5);
  });

  it('看别的月份、或本月没有开启按天分配的分类预算时不给结果', () => {
    expect(run({ yearMonth: '2026-07' })).toBeNull();
    expect(run({ budgets: [] })).toBeNull();
    expect(run({ budgets: [budget({ includeOverall: true, categoryId: undefined })] })).toBeNull();
    expect(run({ budgets: [budget({ categoryId: 'food', dailyAllocation: false })] })).toBeNull();
  });
});
