import { useEffect, useMemo, useState } from 'react';
import { Popover } from 'antd-mobile';
import { CalendarDays, Check, ChevronDown, ChevronLeft, ChevronRight, Landmark, PiggyBank, WalletCards } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { Icon } from '../components/Icon';
import { useConfirmDeletion } from '../context/ConfirmDialogContext';
import { getAppSettings } from '../db';
import { saveBudgetViewPreference } from '../db/operations';
import { formatMoney, formatPercentage, generateId, getYearMonth } from '../utils/helpers';
import {
  buildMonthlyBudgetOverview,
  calculateBudgetAllocationSummary,
  getBudgetSpentAmount,
  type BudgetAllocationSummary,
  type MonthlyBudgetOverview,
} from '../domain/budgetAnalytics';
import { calculateMonthlyReserveDestinations, getSavingsAllocationProgress } from '../domain/reserveLedger';
import { buildBudgetReserveTransfer, type BudgetReserveDestination } from '../domain/budgetReserveTransfer';
import { getNetSpendingByCategory } from '../domain/transactionAccounting';
import { buildCategoryTree, buildParentMap, rollUpSpending } from '../domain/categoryTree';
import type { Budget, Category, SavingsPlan, Transaction } from '../types';

export default function BudgetPage() {
  const {
    currentLedger,
    categories,
    transactions,
    budgets,
    savingsPlans,
    reserveEntries,
    addBudget,
    addReserveEntry,
    updateBudget,
    removeBudget,
  } = useApp();
  const [creatingBudgetType, setCreatingBudgetType] = useState<'overall' | 'category' | null>(null);
  const [editingBudget, setEditingBudget] = useState<Budget | null>(null);
  const [transferOpen, setTransferOpen] = useState(false);
  const [viewMode, setViewMode] = useState<'month' | 'year'>('month');
  const [selectedYearMonth, setSelectedYearMonth] = useState(() => getYearMonth(Date.now()));
  const [preferenceLoaded, setPreferenceLoaded] = useState(false);
  const confirmDeletion = useConfirmDeletion();

  const currentMonth = getYearMonth(Date.now());
  const selectedYear = Number(selectedYearMonth.slice(0, 4));

  useEffect(() => {
    let cancelled = false;
    setPreferenceLoaded(false);
    if (!currentLedger) return;

    void getAppSettings().then((settings) => {
      if (cancelled) return;
      const preference = settings.budgetViewByLedger[currentLedger.id];
      if (
        preference
        && (preference.mode === 'month' || preference.mode === 'year')
        && /^\d{4}-(0[1-9]|1[0-2])$/.test(preference.yearMonth)
      ) {
        setViewMode(preference.mode);
        setSelectedYearMonth(preference.yearMonth);
      } else {
        setViewMode('month');
        setSelectedYearMonth(currentMonth);
      }
      setPreferenceLoaded(true);
    });

    return () => {
      cancelled = true;
    };
  }, [currentLedger, currentMonth]);

  useEffect(() => {
    if (!currentLedger || !preferenceLoaded) return;
    // 浏览位置与预算数据一起留在 IndexedDB；短暂延迟避免连续切月产生多次写入。
    const timer = window.setTimeout(() => {
      void saveBudgetViewPreference(currentLedger.id, { mode: viewMode, yearMonth: selectedYearMonth });
    }, 150);
    return () => window.clearTimeout(timer);
  }, [currentLedger, preferenceLoaded, selectedYearMonth, viewMode]);

  const parentIdByCategoryId = useMemo(() => buildParentMap(categories), [categories]);

  const overallBudget = useMemo(
    () => budgets.find((b) => b.ledgerId === currentLedger?.id && b.includeOverall && b.yearMonth === selectedYearMonth),
    [budgets, currentLedger?.id, selectedYearMonth]
  );

  const categoryBudgets = useMemo(
    () => budgets.filter((b) => b.ledgerId === currentLedger?.id && !b.includeOverall && b.yearMonth === selectedYearMonth),
    [budgets, currentLedger?.id, selectedYearMonth]
  );

  const allocationSummary = useMemo(
    () => currentLedger
      ? calculateBudgetAllocationSummary({
          budgets,
          transactions,
          ledgerId: currentLedger.id,
          yearMonth: selectedYearMonth,
          reserveEntries,
          parentIdByCategoryId,
        })
      : EMPTY_ALLOCATION_SUMMARY,
    [budgets, currentLedger, parentIdByCategoryId, reserveEntries, selectedYearMonth, transactions]
  );

  const spendingByCategory = useMemo(
    () => currentLedger
      ? getNetSpendingByCategory(
          transactions.filter((transaction) => transaction.ledgerId === currentLedger.id),
          selectedYearMonth,
        )
      : new Map<string, number>(),
    [currentLedger, selectedYearMonth, transactions],
  );

  // 一级分类的预算要统计它下面所有二级的支出，所以展示用的金额取归并结果。
  const rolledSpendingByCategory = useMemo(
    () => rollUpSpending(spendingByCategory, categories),
    [spendingByCategory, categories],
  );

  const yearlyOverview = useMemo(
    () => currentLedger
      ? buildMonthlyBudgetOverview({
          budgets,
          transactions,
          reserveEntries,
          ledgerId: currentLedger.id,
          year: selectedYear,
          parentIdByCategoryId,
        })
      : [],
    [budgets, currentLedger, parentIdByCategoryId, reserveEntries, selectedYear, transactions],
  );

  const selectedMonthReserved = useMemo(
    () => reserveEntries
      .filter((entry) =>
        entry.ledgerId === currentLedger?.id
        && entry.sourceType === 'budget'
        && entry.sourceYearMonth === selectedYearMonth)
      .reduce((sum, entry) => sum + entry.amount, 0),
    [currentLedger?.id, reserveEntries, selectedYearMonth],
  );

  const monthlyReserveDestinations = useMemo(
    () => currentLedger
      ? calculateMonthlyReserveDestinations(reserveEntries, currentLedger.id, selectedYearMonth)
      : [],
    [currentLedger, reserveEntries, selectedYearMonth],
  );

  const calculateSpent = (budget: Budget) => {
    if (budget.includeOverall) return [...spendingByCategory.values()].reduce((sum, amount) => sum + amount, 0);
    // 一级预算含全部子级，二级预算只看自己。
    return budget.categoryId
      ? getBudgetSpentAmount(budget.categoryId, spendingByCategory, rolledSpendingByCategory)
      : 0;
  };

  return (
    <div className="min-h-screen bg-slate-50 px-4 pb-28 dark:bg-slate-800/60">
      <header className="safe-top mb-4 flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">预算管理</h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">按月规划，按年回看</p>
        </div>
        <div className="flex rounded-xl bg-slate-200/70 p-1 text-xs font-semibold text-slate-500 dark:bg-slate-700/60 dark:text-slate-400">
          {(['month', 'year'] as const).map((mode) => (
            <button
              key={mode}
              onClick={() => setViewMode(mode)}
              aria-pressed={viewMode === mode}
              className={`rounded-lg px-3 py-2 transition-all ${
                viewMode === mode ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-800 dark:text-slate-50' : ''
              }`}
            >
              {mode === 'month' ? '月' : '年'}
            </button>
          ))}
        </div>
      </header>

      <PeriodNavigator
        mode={viewMode}
        yearMonth={selectedYearMonth}
        isCurrentMonth={selectedYearMonth === currentMonth}
        onPrevious={() => setSelectedYearMonth((value) => shiftYearMonth(value, viewMode === 'month' ? -1 : -12))}
        onNext={() => setSelectedYearMonth((value) => shiftYearMonth(value, viewMode === 'month' ? 1 : 12))}
        onToday={() => setSelectedYearMonth(currentMonth)}
      />

      {viewMode === 'year' ? (
        <YearBudgetView
          overview={yearlyOverview}
          year={selectedYear}
          currentYearMonth={currentMonth}
          onSelectMonth={(yearMonth) => {
            setSelectedYearMonth(yearMonth);
            setViewMode('month');
          }}
        />
      ) : (
        <>
          <div className="mb-6">
            <div className="mb-2 text-sm font-medium">总预算</div>
            {overallBudget ? (
              <>
                <BudgetCard
                  budget={overallBudget}
                  spent={calculateSpent(overallBudget)}
                  reserved={selectedMonthReserved}
                  budgetSupplement={allocationSummary.supplementAmount}
                  categoryAllocated={allocationSummary.allocatedAmount}
                  allocationBalance={allocationSummary.balanceAmount}
                  onClick={() => setEditingBudget(overallBudget)}
                />
                <button
                  onClick={() => setTransferOpen(true)}
                  disabled={selectedYearMonth > currentMonth || allocationSummary.balanceAmount <= 0}
                  className="group mt-3 flex min-h-14 w-full items-center gap-3 rounded-2xl border border-sky-100 bg-gradient-to-r from-sky-50 to-white px-4 text-left shadow-[0_8px_24px_rgba(14,165,233,0.08)] active:scale-[0.995] disabled:border-slate-100 disabled:bg-none disabled:bg-slate-100 disabled:text-slate-400 disabled:shadow-none dark:border-sky-400/20 dark:from-sky-400/15 dark:to-slate-800 dark:disabled:border-slate-700/50 dark:disabled:bg-slate-700/60"
                >
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-sky-500 text-white shadow-sm group-disabled:bg-slate-300 dark:group-disabled:bg-slate-600">
                    <PiggyBank size={20} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-semibold text-slate-800 group-disabled:text-slate-500 dark:text-slate-100 dark:group-disabled:text-slate-400">转入攒钱计划</span>
                    <span className="mt-0.5 block text-xs text-slate-400">
                      {selectedYearMonth > currentMonth
                        ? '未来月份暂不能转入'
                        : allocationSummary.balanceAmount > 0
                          ? `本月最多可转 ${formatMoney(allocationSummary.balanceAmount)}`
                          : '本月暂无可分配预算'}
                    </span>
                  </span>
                  <ChevronRight size={18} className="shrink-0 text-sky-500 group-disabled:text-slate-300 dark:text-sky-400 dark:group-disabled:text-slate-600" />
                </button>
              </>
            ) : (
              <button
                onClick={() => setCreatingBudgetType('overall')}
                className="surface-card w-full border-dashed py-6 text-sm font-medium text-slate-500 active:bg-slate-50 dark:text-slate-400 dark:active:bg-slate-800"
              >
                + 设置 {Number(selectedYearMonth.slice(5))} 月总预算
              </button>
            )}
          </div>

          <div>
            <div className="mb-2 text-sm font-medium">分类预算</div>
            <div className="space-y-3">
              {categoryBudgets.map((budget) => (
                <BudgetCard
                  key={budget.id}
                  budget={budget}
                  spent={calculateSpent(budget)}
                  category={categories.find((c) => c.id === budget.categoryId)}
                  onClick={() => setEditingBudget(budget)}
                />
              ))}
            </div>

            {monthlyReserveDestinations.length > 0 && (
              <div className="mt-6">
                <div className="mb-2 text-sm font-medium">攒钱计划</div>
                <div className="space-y-3">
                  {monthlyReserveDestinations.map((destination) => {
                    const plan = destination.targetPlanId
                      ? savingsPlans.find((item) => item.id === destination.targetPlanId)
                      : undefined;
                    return (
                      <SavingsAllocationCard
                        key={`${destination.targetType}:${destination.targetPlanId ?? 'general'}`}
                        name={destination.targetType === 'general' ? '通用结余池' : plan?.name ?? '已归档计划'}
                        icon={destination.targetType === 'general' ? 'piggy-bank' : plan?.icon ?? 'piggy-bank'}
                        color={destination.targetType === 'general' ? '#3B82F6' : plan?.color ?? '#64748B'}
                        amount={destination.amount}
                        targetType={destination.targetType}
                        totalBudget={overallBudget?.amount
                          ?? categoryBudgets.reduce((sum, budget) => sum + budget.amount, 0)}
                      />
                    );
                  })}
                </div>
              </div>
            )}

            <BudgetBalanceCard summary={allocationSummary} hasOverallBudget={!!overallBudget} />

            <button
              onClick={() => setCreatingBudgetType('category')}
              className="surface-card mt-4 w-full border-dashed py-4 text-sm font-medium text-slate-500 active:bg-slate-50 dark:text-slate-400 dark:active:bg-slate-800"
            >
              + 添加分类预算
            </button>
          </div>
        </>
      )}

      {(creatingBudgetType || editingBudget) && (
        <BudgetForm
          budget={editingBudget}
          budgetType={editingBudget?.includeOverall ? 'overall' : creatingBudgetType || 'category'}
          categories={categories.filter((category) =>
            category.type === 'expense'
            // 一级分类也能直接设预算（覆盖没有单独预算的二级），因此不再排除分组分类。
            && (!category.deletedAt || category.id === editingBudget?.categoryId))}
          budgets={budgets}
          transactions={transactions}
          reserveEntries={reserveEntries}
          yearMonth={selectedYearMonth}
          onSave={(budget) => {
            if (editingBudget) {
              updateBudget(budget);
            } else {
              addBudget(budget);
            }
            setCreatingBudgetType(null);
            setEditingBudget(null);
          }}
          onCancel={() => {
            setCreatingBudgetType(null);
            setEditingBudget(null);
          }}
          onDelete={
            editingBudget
              ? async () => {
                  const confirmed = await confirmDeletion({
                    title: editingBudget.includeOverall ? '删除总预算' : '删除分类预算',
                    message: `确定删除 ${Number(selectedYearMonth.slice(5))} 月的这项预算吗？该月已有账单不会被删除。`,
                  });
                  if (!confirmed) return;
                  await removeBudget(editingBudget.id);
                  setEditingBudget(null);
                }
              : undefined
          }
        />
      )}

      {transferOpen && currentLedger && (
        <BudgetSavingsTransferDialog
          yearMonth={selectedYearMonth}
          maxAmount={Math.max(allocationSummary.balanceAmount, 0)}
          plans={savingsPlans.filter((plan) => !plan.archivedAt)}
          onCancel={() => setTransferOpen(false)}
          onSave={async ({ amount, destination }) => {
            const now = Date.now();
            await addReserveEntry(buildBudgetReserveTransfer({
              id: generateId(),
              ledgerId: currentLedger.id,
              yearMonth: selectedYearMonth,
              amount,
              destination,
              now,
            }));
            setTransferOpen(false);
          }}
        />
      )}
    </div>
  );
}

function BudgetSavingsTransferDialog({
  yearMonth,
  maxAmount,
  plans,
  onCancel,
  onSave,
}: {
  yearMonth: string;
  maxAmount: number;
  plans: SavingsPlan[];
  onCancel: () => void;
  onSave: (value: { amount: number; destination: BudgetReserveDestination }) => Promise<void>;
}) {
  const [amount, setAmount] = useState('');
  const [destinationKey, setDestinationKey] = useState(plans[0]?.id ?? 'general');
  const [destinationOpen, setDestinationOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const destinations = useMemo(() => [
    { key: 'general', type: 'general' as const, name: '通用结余池', icon: 'piggy-bank', color: '#3B82F6' },
    ...plans.map((plan) => ({
      key: plan.id,
      type: 'plan' as const,
      name: plan.name,
      icon: plan.icon,
      color: plan.color,
    })),
  ], [plans]);
  const selectedDestination = destinations.find((destination) => destination.key === destinationKey)
    ?? destinations[0];
  const numericAmount = Number(amount);
  const amountValid = Number.isFinite(numericAmount) && numericAmount > 0 && numericAmount <= maxAmount;
  const projectedBalance = Number.isFinite(numericAmount) && numericAmount > 0
    ? maxAmount - numericAmount
    : maxAmount;

  const handleSave = async () => {
    if (!amountValid || saving) {
      if (!Number.isFinite(numericAmount) || numericAmount <= 0) setError('请输入大于 0 的金额');
      else if (numericAmount > maxAmount) setError(`最多可转 ${formatMoney(maxAmount)}`);
      return;
    }
    setSaving(true);
    setError('');
    try {
      await onSave({
        amount: numericAmount,
        destination: selectedDestination.type === 'general'
          ? { type: 'general', name: selectedDestination.name }
          : { type: 'plan', planId: selectedDestination.key, name: selectedDestination.name },
      });
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : '转入失败，请重试');
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/45 p-4">
      <div className="w-full max-w-sm rounded-[1.5rem] bg-white p-4 shadow-2xl dark:bg-slate-800">
        <div className="text-center font-semibold text-slate-900 dark:text-slate-50">从预算转入攒钱</div>
        <div className="mt-1 text-center text-xs text-slate-400">
          {Number(yearMonth.slice(5))} 月可分配预算 {formatMoney(maxAmount)}
        </div>

        <label className="mt-5 block">
          <span className="mb-2 block text-xs font-medium text-slate-500 dark:text-slate-400">转入金额</span>
          <div className="flex min-h-14 items-center rounded-xl border border-slate-200 px-3 focus-within:border-sky-400 focus-within:ring-4 focus-within:ring-sky-100 dark:border-slate-700 dark:focus-within:ring-sky-400/20">
            <span className="mr-1 text-lg font-semibold text-slate-500 dark:text-slate-400">¥</span>
            <input
              type="number"
              inputMode="decimal"
              min="0"
              step="0.01"
              value={amount}
              onChange={(event) => {
                setAmount(event.target.value);
                setError('');
              }}
              placeholder="0.00"
              className="min-w-0 flex-1 bg-transparent text-xl font-semibold text-slate-900 outline-none placeholder:text-slate-300 dark:text-slate-50 dark:placeholder:text-slate-500"
            />
            <button
              type="button"
              onClick={() => {
                setAmount(String(maxAmount));
                setError('');
              }}
              className="rounded-lg bg-sky-50 px-2.5 py-1.5 text-xs font-semibold text-sky-600 dark:bg-sky-400/10 dark:text-sky-300"
            >
              全部
            </button>
          </div>
        </label>

        <div className="mt-4">
          {destinationOpen && (
            <button
              type="button"
              aria-label="收起转入位置选择器"
              className="fixed inset-0 z-[70] bg-slate-950/20 backdrop-blur-[1px]"
              onClick={() => setDestinationOpen(false)}
            />
          )}
          <Popover
            className="mintify-budget-category-select"
            visible={destinationOpen}
            onVisibleChange={setDestinationOpen}
            trigger="click"
            placement="bottom-start"
            content={(
              <div className="mintify-budget-category-options">
                {destinations.map((destination) => {
                  const selected = destination.key === destinationKey;
                  return (
                    <button
                      type="button"
                      key={destination.key}
                      aria-selected={selected}
                      className={`mintify-budget-category-option ${selected ? 'is-selected' : ''}`}
                      onClick={() => {
                        setDestinationKey(destination.key);
                        setDestinationOpen(false);
                      }}
                    >
                      <span
                        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-white shadow-sm"
                        style={{ backgroundColor: destination.color }}
                      >
                        {destination.type === 'general'
                          ? <Landmark size={17} />
                          : <Icon name={destination.icon} size={17} />}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-left font-medium text-slate-700 dark:text-slate-200">
                        {destination.name}
                      </span>
                      <span className={`flex h-6 w-6 items-center justify-center rounded-full ${
                        selected ? 'bg-sky-500 text-white' : 'text-transparent'
                      }`}>
                        <Check size={15} strokeWidth={3} />
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          >
            <button
              type="button"
              aria-label="选择转入位置"
              aria-expanded={destinationOpen}
              className={`flex min-h-14 w-full items-center gap-3 rounded-xl border bg-white px-3 text-left transition-all dark:bg-slate-800 ${
                destinationOpen
                  ? 'border-sky-400 ring-4 ring-sky-100 dark:ring-sky-400/20'
                  : 'border-slate-200 active:bg-slate-50 dark:border-slate-700 dark:active:bg-slate-700'
              }`}
            >
              <span
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-white shadow-sm"
                style={{ backgroundColor: selectedDestination.color }}
              >
                {selectedDestination.type === 'general'
                  ? <Landmark size={17} />
                  : <Icon name={selectedDestination.icon} size={17} />}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-[11px] font-medium text-slate-400">转入位置</span>
                <span className="mt-0.5 block truncate text-sm font-semibold text-slate-800 dark:text-slate-100">
                  {selectedDestination.name}
                </span>
              </span>
              <ChevronDown
                size={19}
                className={`shrink-0 text-slate-400 transition-transform ${destinationOpen ? 'rotate-180' : ''}`}
              />
            </button>
          </Popover>
        </div>

        <div className="mt-4 rounded-xl border border-sky-100 bg-sky-50/70 px-3 py-3 text-sm dark:border-sky-400/20 dark:bg-sky-400/10">
          <div className="flex items-center justify-between gap-3">
            <span className="text-sky-900/65 dark:text-sky-200/70">转入后可分配</span>
            <span className={`font-semibold ${projectedBalance >= 0 ? 'text-sky-700 dark:text-sky-300' : 'text-rose-600 dark:text-rose-400'}`}>
              {formatMoney(projectedBalance)}
            </span>
          </div>
        </div>

        {error && <div className="mt-3 rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-600 dark:bg-rose-400/10 dark:text-rose-300">{error}</div>}

        <div className="mt-5 grid grid-cols-2 gap-3">
          <button onClick={onCancel} className="min-h-12 rounded-xl bg-slate-100 font-medium text-slate-600 dark:bg-slate-700/60 dark:text-slate-300">取消</button>
          <button
            onClick={() => void handleSave()}
            disabled={!amountValid || saving}
            className="min-h-12 rounded-xl bg-sky-500 font-semibold text-white disabled:bg-slate-200 disabled:text-slate-400 dark:disabled:bg-slate-700"
          >
            {saving ? '转入中…' : '确认转入'}
          </button>
        </div>
      </div>
    </div>
  );
}

function PeriodNavigator({
  mode,
  yearMonth,
  isCurrentMonth,
  onPrevious,
  onNext,
  onToday,
}: {
  mode: 'month' | 'year';
  yearMonth: string;
  isCurrentMonth: boolean;
  onPrevious: () => void;
  onNext: () => void;
  onToday: () => void;
}) {
  const [year, month] = yearMonth.split('-').map(Number);
  const isCurrentYear = year === new Date().getFullYear();
  const isCurrentPeriod = mode === 'month' ? isCurrentMonth : isCurrentYear;

  return (
    <section className="surface-card mb-5 flex items-center gap-2 p-2">
      <button aria-label={mode === 'month' ? '上个月' : '上一年'} onClick={onPrevious} className="icon-button shrink-0">
        <ChevronLeft size={19} />
      </button>
      <div className="min-w-0 flex-1 text-center">
        <div className="text-sm font-semibold text-slate-800 dark:text-slate-100">
          {mode === 'month' ? `${year} 年 ${month} 月` : `${year} 年`}
        </div>
        <button
          onClick={onToday}
          disabled={isCurrentPeriod}
          className={`mt-0.5 text-[11px] ${isCurrentPeriod ? 'text-slate-400' : 'font-medium text-amber-600 dark:text-amber-400'}`}
        >
          {isCurrentPeriod ? (mode === 'month' ? '本月' : '本年') : (mode === 'month' ? '回到本月' : '回到本年')}
        </button>
      </div>
      <button aria-label={mode === 'month' ? '下个月' : '下一年'} onClick={onNext} className="icon-button shrink-0">
        <ChevronRight size={19} />
      </button>
    </section>
  );
}

function YearBudgetView({
  overview,
  year,
  currentYearMonth,
  onSelectMonth,
}: {
  overview: MonthlyBudgetOverview[];
  year: number;
  currentYearMonth: string;
  onSelectMonth: (yearMonth: string) => void;
}) {
  const totalBudget = overview.reduce((sum, month) => sum + month.budgetAmount, 0);
  const totalSpent = overview.reduce((sum, month) => sum + month.spentAmount, 0);
  const totalSaved = overview.reduce((sum, month) => sum + month.savedAmount, 0);
  const configuredMonths = overview.filter((month) => month.budgetAmount > 0).length;
  const overspentMonths = overview.filter((month) => month.status === 'overspent').length;

  return (
    <div>
      <section className="mb-4 overflow-hidden rounded-[1.5rem] border border-amber-100 bg-gradient-to-br from-amber-100 via-amber-50 to-white p-5 shadow-[0_14px_34px_rgba(245,158,11,0.10)] dark:border-amber-400/20 dark:from-amber-400/15 dark:via-amber-400/5 dark:to-slate-800">
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="text-xs font-medium text-amber-800/70 dark:text-amber-300/80">{year} 年预算总览</div>
            <div className="mt-1 text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-50">{formatMoney(totalBudget)}</div>
          </div>
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/80 text-amber-600 shadow-sm dark:bg-slate-700/60 dark:text-amber-300">
            <CalendarDays size={20} />
          </div>
        </div>
        <div className="mt-4 grid grid-cols-3 gap-2 text-center">
          <YearMetric label="已占用" value={formatMoney(totalSpent + totalSaved)} />
          <YearMetric label="已设预算" value={`${configuredMonths} 个月`} />
          <YearMetric label="超支" value={`${overspentMonths} 个月`} danger={overspentMonths > 0} />
        </div>
      </section>

      <div className="mb-2 flex items-center justify-between">
        <div className="text-sm font-medium">每月预算</div>
        <div className="text-xs text-slate-400">点击月份查看详情</div>
      </div>
      <div className="grid grid-cols-2 gap-3">
        {overview.map((month) => (
          <YearMonthCard
            key={month.yearMonth}
            month={month}
            isCurrent={month.yearMonth === currentYearMonth}
            isFuture={month.yearMonth > currentYearMonth}
            onClick={() => onSelectMonth(month.yearMonth)}
          />
        ))}
      </div>
    </div>
  );
}

function YearMetric({ label, value, danger = false }: { label: string; value: string; danger?: boolean }) {
  return (
    <div className="rounded-xl border border-white/80 bg-white/70 px-2 py-2.5 dark:border-slate-700/50 dark:bg-slate-800/60">
      <div className="text-[10px] text-slate-400">{label}</div>
      <div className={`mt-1 truncate text-xs font-semibold ${danger ? 'text-rose-500 dark:text-rose-400' : 'text-slate-700 dark:text-slate-200'}`}>{value}</div>
    </div>
  );
}

function YearMonthCard({
  month,
  isCurrent,
  isFuture,
  onClick,
}: {
  month: MonthlyBudgetOverview;
  isCurrent: boolean;
  isFuture: boolean;
  onClick: () => void;
}) {
  const usage = month.utilization === null ? 0 : Math.min(month.utilization, 100);
  const statusColor = month.status === 'overspent'
    ? 'text-rose-500 dark:text-rose-400'
    : month.status === 'on-track'
      ? 'text-emerald-600 dark:text-emerald-400'
      : 'text-slate-400';

  return (
    <button
      onClick={onClick}
      className={`surface-card p-3.5 text-left transition-transform active:scale-[0.98] ${
        isCurrent ? 'ring-2 ring-amber-300 ring-offset-1 ring-offset-slate-50 dark:ring-offset-slate-800' : ''
      }`}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="font-semibold text-slate-800 dark:text-slate-100">{month.month} 月</div>
        <div className={`text-[10px] font-medium ${statusColor}`}>
          {month.status === 'no-budget'
            ? '未设置'
            : month.status === 'overspent'
              ? `超支 ${formatPercentage(month.utilization ?? 0)}`
              : `已用 ${formatPercentage(month.utilization ?? 0)}`}
        </div>
      </div>
      <div className="mt-2 text-sm font-semibold text-slate-700 dark:text-slate-200">{formatMoney(month.budgetAmount)}</div>
      <div className="mt-1 text-[11px] text-slate-400">
        支出 {formatMoney(month.spentAmount)}{month.savedAmount > 0 ? ` · 已存 ${formatMoney(month.savedAmount)}` : ''}
        {month.supplementAmount > 0 ? ` · 划入 ${formatMoney(month.supplementAmount)}` : ''}
      </div>
      <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-700/60">
        <div
          className={`h-full rounded-full ${month.status === 'overspent' ? 'bg-rose-500' : 'bg-emerald-500'}`}
          style={{ width: `${usage}%` }}
        />
      </div>
      {!isFuture && month.budgetChanges.length > 0 && (
        <div className="mt-2 text-[10px] font-medium text-amber-600 dark:text-amber-400">较上月调整 {month.budgetChanges.length} 项</div>
      )}
    </button>
  );
}

function shiftYearMonth(yearMonth: string, offset: number): string {
  const [year, month] = yearMonth.split('-').map(Number);
  return getYearMonth(new Date(year, month - 1 + offset, 1).getTime());
}

const EMPTY_ALLOCATION_SUMMARY: BudgetAllocationSummary = {
  overallBudgetAmount: 0,
  supplementAmount: 0,
  effectiveBudgetAmount: 0,
  allocatedAmount: 0,
  categoryOverspendAmount: 0,
  unbudgetedSpendingAmount: 0,
  reservedAmount: 0,
  balanceAmount: 0,
};

function BudgetBalanceCard({
  summary,
  hasOverallBudget,
}: {
  summary: BudgetAllocationSummary;
  hasOverallBudget: boolean;
}) {
  const occupiedByOverspend = summary.categoryOverspendAmount + summary.unbudgetedSpendingAmount;

  return (
    <div className="surface-card mt-4 p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-amber-50 text-amber-600 dark:bg-amber-400/10 dark:text-amber-300">
            <WalletCards size={20} />
          </div>
          <div>
            <div className="font-medium">预算结余</div>
            <div className="mt-0.5 text-xs text-slate-400">总预算扣除已分配、已存与超额支出</div>
          </div>
        </div>
        {hasOverallBudget ? (
          <div className={`text-right font-semibold ${summary.balanceAmount >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-500 dark:text-rose-400'}`}>
            {formatMoney(summary.balanceAmount)}
          </div>
        ) : (
          <div className="text-xs text-slate-400">未设置总预算</div>
        )}
      </div>

      {hasOverallBudget && occupiedByOverspend > 0 && (
        <div className="mt-3 flex flex-wrap gap-2 text-xs text-slate-500 dark:text-slate-400">
          <span className="rounded-lg bg-rose-50 px-2.5 py-1.5 text-rose-600 dark:bg-rose-400/10 dark:text-rose-300">
            超额占用 {formatMoney(occupiedByOverspend)}
          </span>
        </div>
      )}
      {hasOverallBudget && summary.reservedAmount > 0 && (
        <div className="mt-3 text-xs text-amber-700 dark:text-amber-300">本月已转入结余 {formatMoney(summary.reservedAmount)}</div>
      )}
      {hasOverallBudget && summary.supplementAmount > 0 && (
        <div className="mt-2 text-xs text-emerald-700 dark:text-emerald-300">本月从攒钱划入 +{formatMoney(summary.supplementAmount)}</div>
      )}
    </div>
  );
}

/** 攒钱占用总预算，但按真实去向展示，避免把通用池或具体计划伪装成消费分类。 */
function SavingsAllocationCard({
  name,
  icon,
  color,
  amount,
  targetType,
  totalBudget,
}: {
  name: string;
  icon: string;
  color: string;
  amount: number;
  targetType: 'general' | 'plan';
  totalBudget: number;
}) {
  const share = getSavingsAllocationProgress(targetType, amount, totalBudget);
  const progress = share === null ? null : Math.min(share, 100);

  return (
    <div className="surface-card p-4">
      <div className="mb-3 flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full"
            style={{ backgroundColor: `${color}1A`, color }}
          >
            <Icon name={icon} size={16} />
          </span>
          <span className="truncate font-medium text-slate-800 dark:text-slate-100">{name}</span>
          <span className="truncate text-sm font-semibold text-slate-500 dark:text-slate-400">{formatMoney(amount)}</span>
        </div>
        {share !== null && (
          <span className="shrink-0 text-sm font-semibold" style={{ color }}>{formatPercentage(share)}</span>
        )}
      </div>
      {progress !== null && (
        <div className="mb-3 h-2 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-700/60">
          <div
            className="h-full rounded-full"
            style={{ width: `${progress}%`, backgroundColor: color }}
          />
        </div>
      )}
      <div className="flex items-center justify-between gap-3 text-sm">
        <span className="text-slate-500 dark:text-slate-400">本月从预算转入 {formatMoney(amount)}</span>
        <span style={{ color }}>不计入消费</span>
      </div>
    </div>
  );
}

function BudgetCard({
  budget,
  spent,
  reserved = 0,
  budgetSupplement = 0,
  categoryAllocated = 0,
  allocationBalance,
  category,
  onClick,
}: {
  budget: Budget;
  spent: number;
  reserved?: number;
  budgetSupplement?: number;
  categoryAllocated?: number;
  allocationBalance?: number;
  category?: { name: string; icon: string; color: string };
  onClick: () => void;
}) {
  const effectiveBudgetAmount = budget.amount + budgetSupplement;
  const occupied = spent + reserved;
  const progress = effectiveBudgetAmount > 0 ? Math.min((occupied / effectiveBudgetAmount) * 100, 100) : 0;
  const remaining = effectiveBudgetAmount - occupied;

  if (!category) {
    const availableToAllocate = allocationBalance ?? remaining;
    const plannedAmount = effectiveBudgetAmount - availableToAllocate;
    const plannedProgress = effectiveBudgetAmount > 0
      ? Math.min(Math.max(plannedAmount / effectiveBudgetAmount * 100, 0), 100)
      : 0;
    return (
      <button
        onClick={onClick}
        className="relative w-full overflow-hidden rounded-[1.5rem] border border-amber-100 bg-gradient-to-br from-amber-100 via-amber-50 to-white p-5 text-left shadow-[0_16px_38px_rgba(245,158,11,0.13)] active:scale-[0.995] dark:border-amber-400/20 dark:from-amber-400/15 dark:via-amber-400/5 dark:to-slate-800"
      >
        <span className="pointer-events-none absolute -right-8 -top-10 h-28 w-28 rounded-full bg-amber-200/35 blur-2xl dark:bg-amber-400/10" />
        <div className="relative flex items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-800/70 dark:text-amber-300/80">
              <WalletCards size={15} /> {Number(budget.yearMonth.slice(5))} 月总预算
            </div>
            <div className="mt-1 text-3xl font-bold tracking-tight text-slate-900 dark:text-slate-50">{formatMoney(effectiveBudgetAmount)}</div>
          </div>
          <span className={`rounded-full bg-white/75 px-2.5 py-1 text-xs font-semibold shadow-sm dark:bg-slate-800/80 ${
            plannedProgress >= 100 ? 'text-rose-600 dark:text-rose-400' : 'text-amber-800 dark:text-amber-300'
          }`}>
            {formatPercentage(plannedProgress)} 已规划
          </span>
        </div>

        <div className="relative mt-4 h-2 overflow-hidden rounded-full bg-white/80 dark:bg-slate-700/60">
          <div
            className={`h-full rounded-full ${plannedProgress >= 100 ? 'bg-rose-500' : 'bg-amber-400'}`}
            style={{ width: `${plannedProgress}%` }}
          />
        </div>

        <div className="relative mt-4 divide-y divide-white/80 overflow-hidden rounded-xl border border-white/80 bg-white/65 px-3 dark:divide-slate-700/50 dark:border-slate-700/50 dark:bg-slate-800/70">
          <div className="flex items-center justify-between py-2.5 text-xs">
            <span className="text-slate-500 dark:text-slate-400">分类预算</span>
            <span className="font-semibold text-rose-500 dark:text-rose-400">{formatMoney(categoryAllocated)}</span>
          </div>
          {budgetSupplement > 0 && (
            <div className="flex items-center justify-between py-2.5 text-xs">
              <span className="text-slate-500 dark:text-slate-400">攒钱划入</span>
              <span className="font-semibold text-emerald-600 dark:text-emerald-400">+{formatMoney(budgetSupplement)}</span>
            </div>
          )}
          <div className="flex items-center justify-between py-2.5 text-xs">
            <span className="text-slate-500 dark:text-slate-400">攒钱计划</span>
            <span className="font-semibold text-sky-600 dark:text-sky-400">{formatMoney(reserved)}</span>
          </div>
          <div className="flex items-center justify-between py-2.5 text-xs">
            <span className="text-slate-500 dark:text-slate-400">可分配</span>
            <span className={`font-semibold ${availableToAllocate >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>
              {formatMoney(availableToAllocate)}
            </span>
          </div>
        </div>
      </button>
    );
  }

  return (
    <button
      onClick={onClick}
      className="surface-card w-full p-4 text-left active:bg-slate-50 dark:active:bg-slate-800"
    >
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          {category ? (
            <>
              <div
                className="w-8 h-8 rounded-full flex items-center justify-center text-white"
                style={{ backgroundColor: category.color }}
              >
                <Icon name={category.icon} size={16} />
              </div>
              <span className="font-medium">{category.name}</span>
            </>
          ) : (
            <span className="font-medium">{Number(budget.yearMonth.slice(5))} 月总预算</span>
          )}
          <span className="text-sm font-semibold text-slate-500 dark:text-slate-400">{formatMoney(budget.amount)}</span>
        </div>
        <span className={`text-sm font-semibold ${progress >= 100 ? 'text-red-500 dark:text-red-400' : 'text-gray-600 dark:text-slate-300'}`}>
          {formatPercentage(progress)}
        </span>
      </div>

      <div className="h-2 bg-gray-100 rounded-full overflow-hidden mb-3 dark:bg-slate-700/60">
        <div
          className={`h-full rounded-full ${
            progress >= 100 ? 'bg-red-500' : progress >= 80 ? 'bg-yellow-500' : 'bg-green-500'
          }`}
          style={{ width: `${progress}%` }}
        />
      </div>

      <div className="flex justify-between text-sm">
        <span className="text-gray-500 dark:text-slate-400">
          已用 {formatMoney(spent)}{reserved > 0 ? ` · 已存 ${formatMoney(reserved)}` : ''}
        </span>
        <span className={remaining >= 0 ? 'text-green-600 dark:text-green-400' : 'text-red-500 dark:text-red-400'}>
          剩余 {formatMoney(remaining)}
        </span>
      </div>
    </button>
  );
}

function BudgetForm({
  budget,
  budgetType,
  categories,
  budgets,
  transactions,
  reserveEntries,
  yearMonth,
  onSave,
  onCancel,
  onDelete,
}: {
  budget: Budget | null;
  budgetType: 'overall' | 'category';
  categories: Category[];
  budgets: Budget[];
  transactions: Transaction[];
  reserveEntries: import('../types').ReserveEntry[];
  yearMonth: string;
  onSave: (budget: Budget) => void;
  onCancel: () => void;
  onDelete?: () => void | Promise<void>;
}) {
  const { currentLedger } = useApp();
  const [amount, setAmount] = useState(budget ? String(budget.amount) : '');
  const [categoryId, setCategoryId] = useState(budget?.categoryId || categories[0]?.id || '');
  const [categorySelectOpen, setCategorySelectOpen] = useState(false);
  const [dailyAllocation, setDailyAllocation] = useState(Boolean(budget?.dailyAllocation));
  const isOverall = budgetType === 'overall';
  const selectedCategory = useMemo(
    () => categories.find((category) => category.id === categoryId) || categories[0],
    [categories, categoryId]
  );

  // 一级分类默认收起，点右侧角标才展开它的二级，避免一次列出几十行。
  const categoryTree = useMemo(() => buildCategoryTree(categories), [categories]);
  const parentIdByCategoryId = useMemo(() => buildParentMap(categories), [categories]);
  const categoryGroups = useMemo(
    () => categoryTree.roots.map((root) => ({
      root,
      children: categoryTree.childrenByParent.get(root.id) ?? [],
    })),
    [categoryTree],
  );
  const [expandedCategoryIds, setExpandedCategoryIds] = useState<string[]>([]);
  const toggleCategoryExpanded = (id: string) => {
    setExpandedCategoryIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]);
  };
  // 当前选中的是二级时，打开面板要把它所在的一级展开，否则看不到选中项。
  const handleCategorySelectOpenChange = (visible: boolean) => {
    setCategorySelectOpen(visible);
    if (!visible) return;
    const parentId = categories.find((category) => category.id === categoryId)?.parentId;
    if (parentId) {
      setExpandedCategoryIds((prev) => (prev.includes(parentId) ? prev : [...prev, parentId]));
    }
  };

  const currentAllocationSummary = useMemo(
    () => currentLedger
      ? calculateBudgetAllocationSummary({
          budgets,
          transactions,
          ledgerId: currentLedger.id,
          yearMonth,
          reserveEntries,
          parentIdByCategoryId,
        })
      : EMPTY_ALLOCATION_SUMMARY,
    [budgets, currentLedger, parentIdByCategoryId, reserveEntries, transactions, yearMonth]
  );
  const projectedBalance = useMemo(() => {
    if (!currentLedger || isOverall || !categoryId || !amount || isNaN(Number(amount))) return null;
    const proposedBudget: Budget = {
      id: budget?.id || 'budget-preview',
      ledgerId: currentLedger.id,
      categoryId,
      amount: Number(amount),
      period: 'monthly',
      yearMonth,
      includeOverall: false,
      createdAt: budget?.createdAt || Date.now(),
    };
    const projectedBudgets = budget
      ? budgets.map((item) => item.id === budget.id ? proposedBudget : item)
      : [...budgets, proposedBudget];
    return calculateBudgetAllocationSummary({
      budgets: projectedBudgets,
      transactions,
      ledgerId: currentLedger.id,
      yearMonth,
      reserveEntries,
      parentIdByCategoryId,
    }).balanceAmount;
  }, [amount, budget, budgets, categoryId, currentLedger, isOverall, parentIdByCategoryId, reserveEntries, transactions, yearMonth]);

  const handleSave = () => {
    if (!currentLedger || !amount || isNaN(Number(amount))) return;

    onSave({
      id: budget?.id || generateId(),
      ledgerId: currentLedger.id,
      categoryId: isOverall ? undefined : categoryId,
      amount: Number(amount),
      period: 'monthly',
      yearMonth,
      includeOverall: isOverall,
      dailyAllocation: isOverall ? undefined : dailyAllocation,
      createdAt: budget?.createdAt || Date.now(),
    });
  };

  return (
    <div className="fixed inset-0 bg-black/50 z-[60] flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl w-full max-w-sm p-4 dark:bg-slate-800">
        <div className="font-medium text-center mb-4">
          {budget ? '编辑' : '新增'}{isOverall ? '总预算' : '分类预算'}
        </div>

        <input
          type="number"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          placeholder="预算金额"
          className="w-full p-3 border border-gray-200 rounded-lg mb-4 dark:border-slate-700 dark:text-slate-50 dark:placeholder:text-slate-500"
        />

        {!isOverall && (
          <>
            {categorySelectOpen && (
              <button
                type="button"
                aria-label="收起分类选择器"
                className="fixed inset-0 z-[70] bg-slate-950/20 backdrop-blur-[1px]"
                onClick={() => setCategorySelectOpen(false)}
              />
            )}

            {/* 使用组件库 Popover 实现 Select：默认只展示当前值，选择后自动收起。 */}
            <Popover
              className="mintify-budget-category-select"
              visible={categorySelectOpen}
              onVisibleChange={handleCategorySelectOpenChange}
              trigger="click"
              placement="bottom-start"
              content={(
                <div className="mintify-budget-category-options">
                  {categoryGroups.map(({ root, children }) => {
                    const rootSelected = root.id === categoryId;
                    const expanded = expandedCategoryIds.includes(root.id);
                    return (
                      <div key={root.id}>
                        <div className="relative">
                          <button
                            type="button"
                            aria-selected={rootSelected}
                            className={`mintify-budget-category-option ${rootSelected ? 'is-selected' : ''}`}
                            onClick={() => {
                              setCategoryId(root.id);
                              setCategorySelectOpen(false);
                            }}
                          >
                            <span
                              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-white shadow-sm"
                              style={{ backgroundColor: root.color }}
                            >
                              <Icon name={root.icon} size={17} />
                            </span>
                            <span className="min-w-0 flex-1 truncate text-left font-medium text-slate-700 dark:text-slate-200">
                              {root.name}
                            </span>
                            <span className={`flex h-6 w-6 items-center justify-center rounded-full ${
                              children.length > 0 ? 'mr-[5rem]' : ''
                            } ${rootSelected ? 'bg-amber-500 text-white' : 'text-transparent'}`}>
                              <Check size={15} strokeWidth={3} />
                            </span>
                          </button>
                          {children.length > 0 && (
                            <button
                              type="button"
                              aria-label={`${expanded ? '收起' : '展开'}${root.name}的${children.length}个二级分类`}
                              aria-expanded={expanded}
                              className="absolute right-11 top-1/2 flex min-h-9 min-w-9 -translate-y-1/2 items-center justify-center gap-0.5 rounded-lg px-1 text-xs font-medium text-slate-400 active:bg-slate-100 dark:text-slate-500 dark:active:bg-slate-700"
                              onClick={() => toggleCategoryExpanded(root.id)}
                            >
                              {children.length}
                              <ChevronDown size={14} className={`transition-transform ${expanded ? 'rotate-180' : ''}`} />
                            </button>
                          )}
                        </div>
                        {expanded && (
                          <div className="pl-4">
                            {children.map((child) => {
                              const childSelected = child.id === categoryId;
                              return (
                                <button
                                  type="button"
                                  key={child.id}
                                  aria-selected={childSelected}
                                  className={`mintify-budget-category-option ${childSelected ? 'is-selected' : ''}`}
                                  onClick={() => {
                                    setCategoryId(child.id);
                                    setCategorySelectOpen(false);
                                  }}
                                >
                                  <span
                                    className="flex h-7 w-7 shrink-0 items-center justify-center rounded-xl text-white shadow-sm"
                                    style={{ backgroundColor: child.color }}
                                  >
                                    <Icon name={child.icon} size={14} />
                                  </span>
                                  <span className="min-w-0 flex-1 truncate text-left text-[13px] text-slate-700 dark:text-slate-200">
                                    <span className="mr-1 text-slate-400 dark:text-slate-500">·</span>
                                    {child.name}
                                  </span>
                                  <span className={`flex h-6 w-6 items-center justify-center rounded-full ${
                                    childSelected ? 'bg-amber-500 text-white' : 'text-transparent'
                                  }`}>
                                    <Check size={15} strokeWidth={3} />
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            >
              <button
                type="button"
                aria-label="选择预算分类"
                aria-expanded={categorySelectOpen}
                className={`mb-3 flex min-h-14 w-full items-center gap-3 rounded-xl border bg-white px-3 text-left transition-all dark:bg-slate-800 ${
                  categorySelectOpen
                    ? 'border-amber-400 ring-4 ring-amber-100 dark:ring-amber-400/20'
                    : 'border-slate-200 active:bg-slate-50 dark:border-slate-700 dark:active:bg-slate-700'
                }`}
              >
                {selectedCategory && (
                  <span
                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-white shadow-sm"
                    style={{ backgroundColor: selectedCategory.color }}
                  >
                    <Icon name={selectedCategory.icon} size={17} />
                  </span>
                )}
                <span className="min-w-0 flex-1">
                  <span className="block text-[11px] font-medium text-slate-400">预算分类</span>
                  <span className="mt-0.5 block truncate text-sm font-semibold text-slate-800 dark:text-slate-100">
                    {selectedCategory?.name || '请选择分类'}
                  </span>
                </span>
                <ChevronDown
                  size={19}
                  className={`shrink-0 text-slate-400 transition-transform ${categorySelectOpen ? 'rotate-180' : ''}`}
                />
              </button>
            </Popover>

            <div className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-slate-200 px-3 py-2.5 dark:border-slate-700">
              <div className="min-w-0">
                <div className="text-sm font-medium text-slate-800 dark:text-slate-100">按天分配</div>
                <div className="mt-0.5 text-[11px] text-slate-400">
                  剩余额度按剩余天数均摊，没花完的自动滚到第二天
                </div>
              </div>
              <label className="relative inline-flex shrink-0 cursor-pointer items-center">
                <input
                  type="checkbox"
                  aria-label="按天分配"
                  checked={dailyAllocation}
                  onChange={(e) => setDailyAllocation(e.target.checked)}
                  className="peer sr-only"
                />
                <div className="h-6 w-11 rounded-full bg-gray-200 after:absolute after:left-[2px] after:top-[2px] after:h-5 after:w-5 after:rounded-full after:border after:border-gray-300 after:bg-white after:transition-all after:content-[''] peer-checked:bg-primary peer-checked:after:translate-x-full peer-checked:after:border-white dark:bg-slate-600" />
              </label>
            </div>

            <div className="mb-4 rounded-xl border border-amber-100 bg-amber-50/70 p-3 dark:border-amber-400/20 dark:bg-amber-400/10">
              <div className="flex items-center justify-between gap-3 text-sm">
                <span className="text-amber-900/70 dark:text-amber-200/80">当前预算结余</span>
                <span className={`font-semibold ${currentAllocationSummary.balanceAmount >= 0 ? 'text-amber-900 dark:text-amber-200' : 'text-rose-600 dark:text-rose-400'}`}>
                  {formatMoney(currentAllocationSummary.balanceAmount)}
                </span>
              </div>
              <div className="mt-2 flex items-center justify-between gap-3 border-t border-amber-200/60 pt-2 text-sm dark:border-amber-400/20">
                <span className="text-amber-900/70 dark:text-amber-200/80">保存后结余</span>
                <span className={`font-semibold ${projectedBalance === null || projectedBalance >= 0 ? 'text-amber-900 dark:text-amber-200' : 'text-rose-600 dark:text-rose-400'}`}>
                  {projectedBalance === null ? '输入金额后计算' : formatMoney(projectedBalance)}
                </span>
              </div>
            </div>
          </>
        )}

        <div className="flex gap-3">
          <button onClick={onCancel} className="flex-1 py-3 bg-gray-100 rounded-xl dark:bg-slate-700/60 dark:text-slate-200">取消</button>
          {onDelete && (
            <button onClick={() => void onDelete()} className="flex-1 py-3 bg-red-100 text-red-600 rounded-xl dark:bg-rose-400/10 dark:text-rose-300">删除</button>
          )}
          <button onClick={handleSave} className="flex-1 py-3 bg-primary rounded-xl font-medium text-slate-900">保存</button>
        </div>
      </div>
    </div>
  );
}
