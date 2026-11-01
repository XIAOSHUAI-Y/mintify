import type { Budget, Category, Transaction } from '../types';
import { getBudgetSpentAmount } from './budgetAnalytics';
import { rollUpSpending } from './categoryTree';
import { isRefund } from './transactionAccounting';

export interface CategoryDailyAllowance {
  categoryId: string;
  budgetAmount: number;
  /** 今天之前（不含今天）该分类已花。 */
  spentBeforeToday: number;
  /** 今天该分类已花，退款算负数。 */
  spentToday: number;
  /** 本月还剩多少：预算 − 今天之前 − 今天。 */
  availableAmount: number;
  /** 今天这一天的额度 = (预算 − 今天之前已花) ÷ 剩余天数。 */
  dailyQuota: number;
  /** 今天还能花 = 日额度 − 今天已花，花超了是负数。 */
  dailyAmount: number;
}

export interface DailyAllowance {
  yearMonth: string;
  daysInMonth: number;
  /** 含今天。 */
  daysRemaining: number;
  /** 参与按天分配的分类预算合计。 */
  totalBudgetAmount: number;
  /** 今天已花合计。 */
  spentTodayAmount: number;
  /** 本月还剩合计。 */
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

const perDay = (amount: number, daysRemaining: number) => (amount > 0 ? amount / daysRemaining : 0);

/**
 * 把某个时间段内的净支出按分类汇总：支出记正，退款冲减被退回的那笔支出的分类。
 * 与 getNetSpendingByCategory 同口径，区别是按时间区间而不是整月汇总；
 * 这里不做「不低于 0」的钳制——否则今天退回的退款没法算回到今天的额度里。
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
 * 把「打开了按天分配」的分类预算摊到剩下的每一天上：
 * 日额度 =（该分类预算 − 今天之前已花）÷ 剩余天数（含今天），
 * 今日可花 = 日额度 − 今天已花——今天每花一笔就 1:1 往下掉，
 * 前几天没花完的额度会抬高后面的日额度（结转）。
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
  const daysRemaining = daysInMonth - today.getDate() + 1;
  const monthStart = new Date(year, month - 1, 1).getTime();
  const monthEnd = new Date(year, month, 0, 23, 59, 59, 999).getTime();
  const todayStart = new Date(year, month - 1, today.getDate()).getTime();
  const todayEnd = new Date(year, month - 1, today.getDate(), 23, 59, 59, 999).getTime();

  const ledgerTransactions = transactions.filter((transaction) => transaction.ledgerId === ledgerId);
  const monthSpending = sumNetSpending(ledgerTransactions, monthStart, monthEnd);
  const todaySpending = sumNetSpending(ledgerTransactions, todayStart, todayEnd);
  const beforeTodaySpending = new Map<string, number>();
  for (const [categoryId, amount] of monthSpending) {
    const before = amount - (todaySpending.get(categoryId) ?? 0);
    if (before > 0) beforeTodaySpending.set(categoryId, before);
  }

  const rolledMonth = rollUpSpending(monthSpending, categories);
  const rolledBefore = rollUpSpending(beforeTodaySpending, categories);
  const rolledToday = rollUpSpending(new Map(todaySpending), categories);

  const allowances: CategoryDailyAllowance[] = [...categoryBudgetById].map(([categoryId, budgetAmount]) => {
    const spentBeforeToday = getBudgetSpentAmount(categoryId, beforeTodaySpending, rolledBefore);
    const spentToday = getBudgetSpentAmount(categoryId, todaySpending, rolledToday);
    const dailyQuota = perDay(budgetAmount - spentBeforeToday, daysRemaining);
    return {
      categoryId,
      budgetAmount,
      spentBeforeToday,
      spentToday,
      availableAmount: budgetAmount - getBudgetSpentAmount(categoryId, monthSpending, rolledMonth),
      dailyQuota,
      dailyAmount: dailyQuota - spentToday,
    };
  });

  return {
    yearMonth,
    daysInMonth,
    daysRemaining,
    totalBudgetAmount: allowances.reduce((sum, item) => sum + item.budgetAmount, 0),
    spentTodayAmount: allowances.reduce((sum, item) => sum + item.spentToday, 0),
    availableAmount: allowances.reduce((sum, item) => sum + item.availableAmount, 0),
    dailyAmount: allowances.reduce((sum, item) => sum + item.dailyAmount, 0),
    categories: allowances,
  };
}
