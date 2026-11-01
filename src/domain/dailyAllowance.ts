import type { Budget, Category, Transaction } from '../types';
import { getBudgetSpentAmount } from './budgetAnalytics';
import { rollUpSpending } from './categoryTree';
import { isRefund } from './transactionAccounting';

export interface CategoryDailyAllowance {
  categoryId: string;
  budgetAmount: number;
  /** 本月截至今天（含今天）该分类已花。 */
  spentAmount: number;
  /** 今天该分类已花，退款算负数。 */
  spentToday: number;
  /** 本月还剩多少：预算 − 本月已花。 */
  availableAmount: number;
  /** 每天的平均额度 = 预算 ÷ 当月天数。 */
  dailyQuota: number;
  /** 今天还能花 = 日额度 × 今天几号 − 本月已花，花超了是负数。 */
  dailyAmount: number;
}

export interface DailyAllowance {
  yearMonth: string;
  daysInMonth: number;
  /** 今天是几号（当月的第几天）。 */
  dayOfMonth: number;
  totalBudgetAmount: number;
  spentAmount: number;
  spentTodayAmount: number;
  availableAmount: number;
  /** 今天还能花的总金额 = 各分类今日可花之和。 */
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

/**
 * 把某个时间段内的净支出按分类汇总：支出记正，退款冲减被退回的那笔支出的分类。
 * 与 getNetSpendingByCategory 同口径，区别是按时间区间而不是整月汇总；
 * 这里不做「不低于 0」的钳制——否则退款没法算回到额度里。
 */
function sumNetSpending(
  transactions: Transaction[],
  from: number,
  to: number,
): Map<string, number> {
  const byId = new Map(transactions.map((transaction) => [transaction.id, transaction]));
  const spending = new Map<string, number>();
  const add = (categoryId: string, amount: number) => {
    spending.set(categoryId, (spending.get(categoryId) ?? 0) + amount);
  };

  for (const transaction of transactions) {
    if (transaction.occurredAt < from || transaction.occurredAt > to) continue;
    if (transaction.type === 'expense') {
      add(transaction.categoryId, transaction.amount);
      continue;
    }
    if (!isRefund(transaction) || !transaction.linkedExpenseTransactionId) continue;
    const linkedExpense = byId.get(transaction.linkedExpenseTransactionId);
    if (!linkedExpense || linkedExpense.type !== 'expense') continue;
    add(linkedExpense.categoryId, -transaction.amount);
  }

  return spending;
}

/**
 * 每个分类每天的平均额度 = 预算 ÷ 当月天数；
 * 到第 N 天为止，额度累计就是「日额度 × N」，减去这 N 天实际花掉的，
 * 剩下的就是今天还能花的——昨天没花完的自动留在里面，昨天超支的自动扣掉。
 * 首页「今日可花」总额 = 各分类今日可花之和；总预算不参与。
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
  const dayOfMonth = today.getDate();
  const monthStart = new Date(year, month - 1, 1).getTime();
  const todayStart = new Date(year, month - 1, dayOfMonth).getTime();
  const todayEnd = new Date(year, month - 1, dayOfMonth, 23, 59, 59, 999).getTime();

  const ledgerTransactions = transactions.filter((transaction) => transaction.ledgerId === ledgerId);
  // 本月截至今天（含今天）的净支出：未来日期的流水不算进来。
  const monthToDateSpending = sumNetSpending(ledgerTransactions, monthStart, todayEnd);
  const todaySpending = sumNetSpending(ledgerTransactions, todayStart, todayEnd);
  const rolledMonthToDate = rollUpSpending(monthToDateSpending, categories);
  const rolledToday = rollUpSpending(todaySpending, categories);

  const allowances: CategoryDailyAllowance[] = [...categoryBudgetById].map(([categoryId, budgetAmount]) => {
    const spentAmount = getBudgetSpentAmount(categoryId, monthToDateSpending, rolledMonthToDate);
    const dailyQuota = budgetAmount / daysInMonth;
    return {
      categoryId,
      budgetAmount,
      spentAmount,
      spentToday: getBudgetSpentAmount(categoryId, todaySpending, rolledToday),
      availableAmount: budgetAmount - spentAmount,
      dailyQuota,
      dailyAmount: dailyQuota * dayOfMonth - spentAmount,
    };
  });

  return {
    yearMonth,
    daysInMonth,
    dayOfMonth,
    totalBudgetAmount: allowances.reduce((sum, item) => sum + item.budgetAmount, 0),
    spentAmount: allowances.reduce((sum, item) => sum + item.spentAmount, 0),
    spentTodayAmount: allowances.reduce((sum, item) => sum + item.spentToday, 0),
    availableAmount: allowances.reduce((sum, item) => sum + item.availableAmount, 0),
    dailyAmount: allowances.reduce((sum, item) => sum + item.dailyAmount, 0),
    categories: allowances,
  };
}
