import type { Budget, Category, Transaction } from '../types';
import { getBudgetSpentAmount } from './budgetAnalytics';
import { rollUpSpending } from './categoryTree';
import { getNetSpendingByCategory } from './transactionAccounting';

export interface CategoryDailyAllowance {
  categoryId: string;
  budgetAmount: number;
  /** 已花金额：一级分类含它下面全部二级。 */
  spentAmount: number;
  availableAmount: number;
  /** 这一分类今天还能花多少。 */
  dailyAmount: number;
}

export interface DailyAllowance {
  yearMonth: string;
  daysInMonth: number;
  /** 含今天。 */
  daysRemaining: number;
  /** 参与按天分配的分类预算合计。 */
  totalBudgetAmount: number;
  spentAmount: number;
  availableAmount: number;
  /** 今天能花的总金额 = 各分类今日额度之和。 */
  dailyAmount: number;
  categories: CategoryDailyAllowance[];
}

interface CalculateDailyAllowanceOptions {
  budgets: Budget[];
  transactions: Transaction[];
  categories: Category[];
  ledgerId: string;
  /** 要算额度的月份；只有当月才有「今天能花多少」这一说。 */
  yearMonth: string;
  now: number;
}

const perDay = (amount: number, daysRemaining: number) => (amount > 0 ? amount / daysRemaining : 0);

/**
 * 把「打开了按天分配」的分类预算摊到剩下的每一天上，并算出每个分类今天能花多少。
 * 用「该分类剩余额度 ÷ 剩余天数」滚动计算：今天少花，明天的额度自然变高；
 * 今天超支，明天自动收紧——等价于「没花完的额度结转到下一天」，但不用为每天存数据。
 * 没开按天分配的分类预算、以及总预算都不参与，返回 null 表示首页不显示这块。
 */
export function calculateDailyAllowance({
  budgets,
  transactions,
  categories,
  ledgerId,
  yearMonth,
  now,
}: CalculateDailyAllowanceOptions): DailyAllowance | null {
  const [year, month] = yearMonth.split('-').map(Number);
  const today = new Date(now);
  // 只有看当月时才有意义，别的月份不显示这块。
  if (today.getFullYear() !== year || today.getMonth() + 1 !== month) return null;

  // 同一个分类在这个月有多条预算时合并成一条，避免重复计算已花。
  const categoryBudgetById = new Map<string, number>();
  for (const budget of budgets) {
    if (budget.ledgerId !== ledgerId) continue;
    if (budget.period !== 'monthly' || budget.yearMonth !== yearMonth) continue;
    if (budget.includeOverall || !budget.categoryId || !budget.dailyAllocation) continue;
    categoryBudgetById.set(
      budget.categoryId,
      (categoryBudgetById.get(budget.categoryId) ?? 0) + budget.amount,
    );
  }
  if (categoryBudgetById.size === 0) return null;

  const daysInMonth = new Date(year, month, 0).getDate();
  const daysRemaining = daysInMonth - today.getDate() + 1;

  const spendingByCategory = getNetSpendingByCategory(
    transactions.filter((transaction) => transaction.ledgerId === ledgerId),
    yearMonth,
  );
  const rolledSpending = rollUpSpending(spendingByCategory, categories);

  const allowances: CategoryDailyAllowance[] = [...categoryBudgetById].map(([categoryId, budgetAmount]) => {
    const spentAmount = getBudgetSpentAmount(categoryId, spendingByCategory, rolledSpending);
    const availableAmount = budgetAmount - spentAmount;
    return {
      categoryId,
      budgetAmount,
      spentAmount,
      availableAmount,
      dailyAmount: perDay(availableAmount, daysRemaining),
    };
  });

  return {
    yearMonth,
    daysInMonth,
    daysRemaining,
    totalBudgetAmount: allowances.reduce((sum, item) => sum + item.budgetAmount, 0),
    spentAmount: allowances.reduce((sum, item) => sum + item.spentAmount, 0),
    availableAmount: allowances.reduce((sum, item) => sum + item.availableAmount, 0),
    dailyAmount: allowances.reduce((sum, item) => sum + item.dailyAmount, 0),
    categories: allowances,
  };
}
