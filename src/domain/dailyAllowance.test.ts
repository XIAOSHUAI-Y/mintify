import { describe, expect, it } from 'vitest';
import type { Budget, Category, Transaction } from '../types';
import { calculateDailyAllowance } from './dailyAllowance';

/** 2026-11 有 30 天。默认「今天」＝ 11 月 2 日 01:45。 */
const NOW = new Date(2026, 10, 2, 1, 45, 0).getTime();
const NOV = (dayOfMonth: number, hour = 20) => new Date(2026, 10, dayOfMonth, hour, 0, 0).getTime();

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
    amount: 1350,
    period: 'monthly',
    yearMonth: '2026-11',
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
    occurredAt: NOV(1),
    createdAt: 1,
    ...overrides,
  };
}

const CATEGORIES: Category[] = [
  category({ id: 'food', name: '餐饮' }),
  category({ id: 'dinner', name: '晚餐', parentId: 'food' }),
  category({ id: 'shopping', name: '购物' }),
  category({ id: 'pet', name: '宠物' }),
  category({ id: 'transport', name: '交通' }),
];

function run(overrides: {
  budgets?: Budget[];
  transactions?: Transaction[];
  categories?: Category[];
  yearMonth?: string;
  now?: number;
}) {
  return calculateDailyAllowance({
    budgets: overrides.budgets ?? [budget({ categoryId: 'food', amount: 1350 })],
    transactions: overrides.transactions ?? [],
    categories: overrides.categories ?? CATEGORIES,
    ledgerId: 'ledger',
    yearMonth: overrides.yearMonth ?? '2026-11',
    now: overrides.now ?? NOW,
  });
}

describe('今日可花', () => {
  it('按用户实际数据：日额度 × 今天几号 − 本月已花', () => {
    const result = run({
      budgets: [
        budget({ id: 'food', categoryId: 'food', amount: 1350 }),
        budget({ id: 'shopping', categoryId: 'shopping', amount: 350 }),
        budget({ id: 'pet', categoryId: 'pet', amount: 150 }),
      ],
      transactions: [
        expense({ id: 'dinner', amount: 21.2, categoryId: 'food' }),
        expense({ id: 'mall', amount: 38.55, categoryId: 'shopping' }),
        expense({ id: 'pet-a', amount: 10.09, categoryId: 'pet' }),
        expense({ id: 'pet-b', amount: 9.51, categoryId: 'pet' }),
      ],
    });

    const food = result!.categories.find((item) => item.categoryId === 'food')!;
    const shopping = result!.categories.find((item) => item.categoryId === 'shopping')!;
    const pet = result!.categories.find((item) => item.categoryId === 'pet')!;

    expect(food.dailyQuota).toBeCloseTo(45, 5);
    expect(food.dailyAmount).toBeCloseTo(45 * 2 - 21.2, 5); // 68.80
    expect(shopping.dailyQuota).toBeCloseTo(350 / 30, 5);
    expect(shopping.dailyAmount).toBeCloseTo((350 / 30) * 2 - 38.55, 5); // ≈ -15.22
    expect(pet.dailyAmount).toBeCloseTo(5 * 2 - 19.6, 5); // -9.60
    // 总额 = 各项之和（用精确值算，手算按 11.66 四舍五入会差 1 分）
    expect(result!.dailyAmount).toBeCloseTo(45 * 2 + (350 / 30) * 2 + 5 * 2 - 79.35, 5); // ≈ 43.98
  });

  it('日额度是预算 ÷ 当月天数，不随剩余天数变化', () => {
    expect(run({ now: new Date(2026, 10, 15, 9, 0, 0).getTime() })?.categories[0].dailyQuota)
      .toBeCloseTo(45, 5);
    expect(run({
      now: new Date(2026, 11, 5, 9, 0, 0).getTime(),
      yearMonth: '2026-12',
      budgets: [budget({ categoryId: 'food', amount: 3100, yearMonth: '2026-12' })],
    })?.categories[0].dailyQuota).toBeCloseTo(100, 5); // 3100 / 31
  });

  it('1 号当天没有结转，就是日额度减去今天花的', () => {
    const result = run({
      now: new Date(2026, 10, 1, 20, 0, 0).getTime(),
      transactions: [expense({ amount: 20 })],
    });

    expect(result?.categories[0].dailyAmount).toBeCloseTo(45 - 20, 5);
  });

  it('今天每花一笔就 1:1 往下掉', () => {
    const today = new Date(2026, 10, 2, 15, 0, 0).getTime();
    const before = run({ transactions: [expense({ amount: 21.2 })], now: today });
    const after = run({
      transactions: [expense({ id: 'a', amount: 21.2 }), expense({ id: 'b', amount: 30, occurredAt: NOV(2, 14) })],
      now: today,
    });

    expect(before!.categories[0].dailyAmount).toBeCloseTo(45 * 2 - 21.2, 5);
    expect(after!.categories[0].dailyAmount).toBeCloseTo(before!.categories[0].dailyAmount - 30, 5);
  });

  it('到了月中，累计额度是日额度 × 今天几号', () => {
    const result = run({
      now: new Date(2026, 10, 15, 9, 0, 0).getTime(),
      transactions: [expense({ amount: 700 })],
    });

    expect(result?.categories[0].dailyAmount).toBeCloseTo(45 * 15 - 700, 5);
  });

  it('一级分类的已花含它下面的二级', () => {
    const result = run({
      transactions: [
        expense({ id: 'direct', amount: 21.2, categoryId: 'food' }),
        expense({ id: 'child', amount: 10, categoryId: 'dinner' }),
      ],
    });

    expect(result?.categories[0]).toMatchObject({ categoryId: 'food', spentAmount: 31.2 });
    expect(result?.categories[0].dailyAmount).toBeCloseTo(90 - 31.2, 5);
  });

  it('退款冲减本月已花', () => {
    const original = expense({ id: 'lunch', amount: 100, occurredAt: NOV(1) });
    const refund = expense({
      id: 'refund',
      amount: 30,
      type: 'income',
      kind: 'refund',
      categoryId: 'refund-category',
      linkedExpenseTransactionId: 'lunch',
      occurredAt: NOV(2, 10),
    });

    const result = run({ transactions: [original, refund] });

    expect(result?.categories[0].spentAmount).toBe(70);
    expect(result?.categories[0].dailyAmount).toBeCloseTo(90 - 70, 5);
  });

  it('总额是各分类今日可花之和，总预算与未开启的分类不参与', () => {
    const result = run({
      budgets: [
        budget({ id: 'overall', includeOverall: true, categoryId: undefined, amount: 9000 }),
        budget({ id: 'food', categoryId: 'food', amount: 1350 }),
        budget({ id: 'transport', categoryId: 'transport', amount: 90, dailyAllocation: false }),
      ],
      transactions: [expense({ amount: 300, categoryId: 'transport' })],
    });

    expect(result?.totalBudgetAmount).toBe(1350);
    expect(result?.categories.map((item) => item.categoryId)).toEqual(['food']);
    expect(result?.dailyAmount).toBeCloseTo(90, 5);
  });

  it('看别的月份、或本月没有开启按天分配的分类预算时不给结果', () => {
    expect(run({ yearMonth: '2026-10' })).toBeNull();
    expect(run({ budgets: [] })).toBeNull();
    expect(run({ budgets: [budget({ includeOverall: true, categoryId: undefined })] })).toBeNull();
    expect(run({ budgets: [budget({ categoryId: 'food', dailyAllocation: false })] })).toBeNull();
  });
});
