import type { Transaction } from '../types';
import { isRefund } from './transactionAccounting';

/**
 * 单笔流水对「本月结余」的影响，与 summarizeTransactions 的
 * `income + refunds - grossExpense` 逐项对应：退款是支出冲销所以算加，
 * 转账只在账本之间搬钱，不影响结余。
 */
export function getBalanceDelta(transaction: Transaction): number {
  let delta = 0;
  if (transaction.type === 'income' && !isRefund(transaction)) delta += transaction.amount;
  if (isRefund(transaction)) delta += transaction.amount;
  if (transaction.type === 'expense') delta -= transaction.amount;
  return delta;
}

/**
 * 逐笔累计的本月结余：按发生时间正序累加，返回「这笔之后」的结余。
 * 列表按时间倒序展示，所以最上面那笔的金额就等于整月结余。
 */
export function buildRunningBalances(transactions: Transaction[]): Map<string, number> {
  const balances = new Map<string, number>();
  // sort 会改原数组，先复制一份；同时间的顺序保持传入顺序（sort 稳定）。
  const ordered = [...transactions].sort((a, b) => a.occurredAt - b.occurredAt);

  let balance = 0;
  for (const transaction of ordered) {
    balance += getBalanceDelta(transaction);
    balances.set(transaction.id, balance);
  }

  return balances;
}
