import { describe, expect, it } from 'vitest';
import type { Budget, Category, Transaction } from '../types';
import { calculateDailyAllowance } from './dailyAllowance';

/** 2026-08 有 31 天；固定在 15 号，剩余天数 = 31 - 15 + 1 = 17。 */
const NOW = new Date(2026, 7, 15, 10, 0, 0).getTime();
const DAY = (dayOfMonth: number) => new Date(2026, 7, dayOfMonth, 10, 0, 0).getTime();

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
    amount: 300,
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
    occurredAt: DAY(10),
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
    budgets: overrides.budgets ?? [budget({ categoryId: 'food', amount: 300 })],
    transactions: overrides.transactions ?? [],
    categories: overrides.categories ?? CATEGORIES,
    ledgerId: 'ledger',
    yearMonth: overrides.yearMonth ?? '2026-08',
    now: overrides.now ?? NOW,
  });
}

describe('分类预算按天分配', () => {
  it('开了按天分配的分类预算按剩余天数均摊', () => {
    const result = run({});

    expect(result).toMatchObject({
      yearMonth: '2026-08',
      daysInMonth: 31,
      daysRemaining: 17,
      totalBudgetAmount: 300,
      spentAmount: 0,
      availableAmount: 300,
    });
    expect(result?.dailyAmount).toBeCloseTo(300 / 17, 5);
    expect(result?.categories).toEqual([
      {
        categoryId: 'food',
        budgetAmount: 300,
        spentAmount: 0,
        availableAmount: 300,
        dailyAmount: 300 / 17,
      },
    ]);
  });

  it('没开按天分配的分类预算、以及总预算都不参与', () => {
    const result = run({
      budgets: [
        budget({ id: 'overall', includeOverall: true, amount: 900, categoryId: undefined }),
        budget({ id: 'food', categoryId: 'food', amount: 300, dailyAllocation: true }),
        budget({ id: 'transport', categoryId: 'transport', amount: 200, dailyAllocation: false }),
      ],
    });

    expect(result?.totalBudgetAmount).toBe(300);
    expect(result?.categories.map((item) => item.categoryId)).toEqual(['food']);
  });

  it('每个分类各算各的，总额是各分类今日额度之和', () => {
    const result = run({
      budgets: [
        budget({ id: 'food', categoryId: 'food', amount: 300 }),
        budget({ id: 'transport', categoryId: 'transport', amount: 170 }),
      ],
    });

    expect(result?.categories.map((item) => item.dailyAmount)).toEqual([300 / 17, 170 / 17]);
    expect(result?.dailyAmount).toBeCloseTo(470 / 17, 5);
    expect(result?.totalBudgetAmount).toBe(470);
  });

  it('一级分类的已花含它下面的二级', () => {
    const result = run({
      transactions: [
        expense({ id: 'direct', amount: 50, categoryId: 'food' }),
        expense({ id: 'child', amount: 100, categoryId: 'takeout' }),
      ],
    });

    expect(result?.categories[0]).toMatchObject({
      categoryId: 'food',
      spentAmount: 150,
      availableAmount: 150,
    });
    expect(result?.categories[0].dailyAmount).toBeCloseTo(150 / 17, 5);
  });

  it('某个分类超支只把它自己归零，不影响其他分类', () => {
    const result = run({
      budgets: [
        budget({ id: 'food', categoryId: 'food', amount: 300 }),
        budget({ id: 'transport', categoryId: 'transport', amount: 170 }),
      ],
      transactions: [expense({ amount: 400, categoryId: 'food' })],
    });

    expect(result?.categories[0]).toMatchObject({ availableAmount: -100, dailyAmount: 0 });
    expect(result?.categories[1].dailyAmount).toBeCloseTo(170 / 17, 5);
    expect(result?.dailyAmount).toBeCloseTo(170 / 17, 5);
  });

  it('前几天少花，这个分类今天的额度就变高（结转生效）', () => {
    // 310 元 / 31 天 = 日均 10；前 14 天只花了 70，剩 240 摊到 17 天。
    const result = run({
      budgets: [budget({ categoryId: 'food', amount: 310 })],
      transactions: [expense({ amount: 70, categoryId: 'food' })],
    });

    expect(result?.availableAmount).toBe(240);
    expect(result?.categories[0].dailyAmount).toBeCloseTo(240 / 17, 5);
    expect(result!.categories[0].dailyAmount).toBeGreaterThan(10);
  });

  it('二级分类自己开了按天分配时只算它自己的支出', () => {
    const result = run({
      budgets: [budget({ categoryId: 'takeout', amount: 170 })],
      transactions: [
        expense({ id: 'child', amount: 50, categoryId: 'takeout' }),
        expense({ id: 'parent', amount: 80, categoryId: 'food' }),
      ],
    });

    expect(result?.categories).toEqual([
      {
        categoryId: 'takeout',
        budgetAmount: 170,
        spentAmount: 50,
        availableAmount: 120,
        dailyAmount: 120 / 17,
      },
    ]);
  });

  it('最后一天额度就是剩余全部', () => {
    const result = run({ now: new Date(2026, 7, 31, 9, 0, 0).getTime() });

    expect(result?.daysRemaining).toBe(1);
    expect(result?.dailyAmount).toBeCloseTo(300, 5);
  });

  it('退款冲减已花金额', () => {
    const original = expense({ id: 'lunch', amount: 200, categoryId: 'food' });
    const refund = expense({
      id: 'refund',
      amount: 50,
      type: 'income',
      kind: 'refund',
      categoryId: 'refund-category',
      linkedExpenseTransactionId: 'lunch',
    });

    const result = run({ transactions: [original, refund] });

    expect(result?.spentAmount).toBe(150);
    expect(result?.availableAmount).toBe(150);
  });

  it('看别的月份、或本月没有开启按天分配的分类预算时不给结果', () => {
    expect(run({ yearMonth: '2026-07' })).toBeNull();
    expect(run({ budgets: [budget({ categoryId: 'food', dailyAllocation: false })] })).toBeNull();
    expect(run({ budgets: [budget({ includeOverall: true, categoryId: undefined })] })).toBeNull();
  });
});
