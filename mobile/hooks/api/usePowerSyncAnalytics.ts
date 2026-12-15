import { useMemo } from 'react'
import type {
  AnalyticsSummary,
  AnalyticsTimeframe,
  CategoryAnalytics,
  CategorySummary,
  CustomerSegmentAnalytics,
  ProfitAnalytics,
  RevenueAnalytics,
  SalesSummary,
} from '../../lib/api-dtos'
import { toNumber } from '../../lib/api-dtos'
import {
  CUSTOMERS_SQL,
  EXPENSES_SQL,
  SALES_SQL,
  SALE_LINES_WITH_PRODUCT_SQL,
  usePowerSyncEnabledQuery,
} from './usePowerSyncReads'

export type AnalyticsTimeframeInput =
  | 'day'
  | 'week'
  | 'month'
  | 'year'
  | 'all'
  | 'custom'

export interface PowerSyncAnalyticsSources {
  active: boolean
  hasSynced: boolean
  isLoading: boolean
  error: string | null
  sales: any[]
  saleLines: any[]
  expenses: any[]
  customers: any[]
}

export interface LocalTaxSummary {
  timeframe: string
  totalTax: number
  taxableSales: number
  totalSales: number
  transactionCount: number
  byProduct: Array<{
    productId: string
    name: string
    category: string
    taxAmount: number
    revenue: number
    quantity: number
  }>
  byCategory: Array<{
    category: string
    taxAmount: number
    revenue: number
    count: number
  }>
  kraPayable: number
  vatRate: number
  generatedAt: string
}

export interface LocalCategoryPerformance {
  sales: Array<{ name: string; value: number; type: string }>
  expenses: Array<{ name: string; value: number; type: string }>
}

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
const VAT_RATE = 0.16

export function usePowerSyncAnalyticsSources(
  businessId: string,
): PowerSyncAnalyticsSources {
  const sales = usePowerSyncEnabledQuery<any>(SALES_SQL, [businessId])
  const saleLines = usePowerSyncEnabledQuery<any>(
    SALE_LINES_WITH_PRODUCT_SQL,
    [businessId],
  )
  const expenses = usePowerSyncEnabledQuery<any>(EXPENSES_SQL, [businessId])
  const customers = usePowerSyncEnabledQuery<any>(CUSTOMERS_SQL, [businessId])

  return {
    active: sales.active,
    hasSynced: sales.hasSynced,
    isLoading:
      sales.isLoading ||
      saleLines.isLoading ||
      expenses.isLoading ||
      customers.isLoading,
    error:
      sales.error || saleLines.error || expenses.error || customers.error || null,
    sales: sales.rows,
    saleLines: saleLines.rows,
    expenses: expenses.rows,
    customers: customers.rows,
  }
}

function parseDate(value: any): Date | null {
  if (value === null || value === undefined || value === '') return null
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value
  }
  if (typeof value === 'number') {
    const d = new Date(value)
    return Number.isNaN(d.getTime()) ? null : d
  }
  const raw = String(value).trim()
  if (/^\d+$/.test(raw)) {
    const d = new Date(Number(raw))
    return Number.isNaN(d.getTime()) ? null : d
  }
  const ms = Date.parse(raw)
  return Number.isFinite(ms) ? new Date(ms) : null
}

function midnightUTC(date: Date): Date {
  return new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
  )
}

function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * DAY_MS)
}

function addMonths(date: Date, months: number): Date {
  return new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, 1),
  )
}

type BucketKind = 'hour' | 'day' | 'month'

interface LocalWindow {
  start: Date
  previousStart: Date
  bucket: BucketKind
  count: number
  buckets: Array<{ date: Date; key: string; label: string }>
}

function bucketKey(date: Date, bucket: BucketKind): string {
  const iso = date.toISOString()
  if (bucket === 'hour') return iso.slice(0, 13)
  if (bucket === 'month') return iso.slice(0, 7)
  return iso.slice(0, 10)
}

function resolveWindow(
  timeframe: AnalyticsTimeframeInput,
  now: Date,
): LocalWindow {
  const bucket: BucketKind =
    timeframe === 'day' ? 'hour' : timeframe === 'year' ? 'month' : 'day'

  let start: Date
  let previousStart: Date
  let count: number

  if (timeframe === 'day') {
    start = new Date(Math.floor(now.getTime() / HOUR_MS) * HOUR_MS - 23 * HOUR_MS)
    previousStart = new Date(start.getTime() - 24 * HOUR_MS)
    count = 24
  } else if (timeframe === 'month') {
    start = addDays(midnightUTC(now), -29)
    previousStart = addDays(start, -30)
    count = 30
  } else if (timeframe === 'year') {
    const monthStart = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1),
    )
    start = addMonths(monthStart, -11)
    previousStart = addMonths(start, -12)
    count = 12
  } else {
    start = addDays(midnightUTC(now), -6)
    previousStart = addDays(start, -7)
    count = 7
  }

  const buckets: LocalWindow['buckets'] = []
  for (let i = 0; i < count; i++) {
    const date =
      bucket === 'hour'
        ? new Date(start.getTime() + i * HOUR_MS)
        : bucket === 'month'
          ? addMonths(start, i)
          : addDays(start, i)
    buckets.push({
      date,
      key: bucketKey(date, bucket),
      label: date.toISOString(),
    })
  }

  return { start, previousStart, bucket, count, buckets }
}

function normalizedTimeframe(
  timeframe: AnalyticsTimeframeInput,
): AnalyticsTimeframe {
  if (timeframe === 'day') return 'day'
  if (timeframe === 'week') return 'week'
  if (timeframe === 'month') return 'month'
  if (timeframe === 'year') return 'year'
  if (timeframe === 'custom') return 'custom'
  return 'year'
}

interface NormalizedSale {
  id: string
  total: number
  date: Date
  status: string
}

function normalizeSales(sales: any[]): NormalizedSale[] {
  const out: NormalizedSale[] = []
  for (const row of sales) {
    const status = String(row.status || 'completed').toLowerCase()
    if (status === 'void' || status === 'voided' || status === 'cancelled') {
      continue
    }
    const date = parseDate(row.sold_at ?? row.soldAt ?? row.created_at)
    if (!date) continue
    out.push({
      id: String(row.id),
      total: toNumber(row.total),
      date,
      status,
    })
  }
  return out
}

function inWindow(date: Date, start: Date, end: Date): boolean {
  return date.getTime() >= start.getTime() && date.getTime() <= end.getTime()
}

function growthRate(current: number, previous: number): number {
  if (previous <= 0) return current > 0 ? 100 : 0
  return ((current - previous) / previous) * 100
}

function buildRevenue(
  sales: NormalizedSale[],
  timeframe: AnalyticsTimeframeInput,
  now: Date,
): { analytics: RevenueAnalytics; window: LocalWindow; currentSales: NormalizedSale[] } {
  const w = resolveWindow(timeframe, now)
  const bucketMap = new Map<string, { revenue: number; transactions: number }>()
  for (const b of w.buckets) {
    bucketMap.set(b.key, { revenue: 0, transactions: 0 })
  }

  let current = 0
  let previous = 0
  const currentSales: NormalizedSale[] = []

  for (const sale of sales) {
    const key = bucketKey(sale.date, w.bucket)
    if (
      sale.date.getTime() >= w.start.getTime() &&
      sale.date.getTime() <= now.getTime()
    ) {
      current += sale.total
      currentSales.push(sale)
      const bucket = bucketMap.get(key)
      if (bucket) {
        bucket.revenue += sale.total
        bucket.transactions += 1
      }
    } else if (
      sale.date.getTime() >= w.previousStart.getTime() &&
      sale.date.getTime() < w.start.getTime()
    ) {
      previous += sale.total
    }
  }

  return {
    analytics: {
      timeframe: normalizedTimeframe(timeframe),
      data: w.buckets.map((b) => ({
        date: b.label,
        revenue: bucketMap.get(b.key)?.revenue || 0,
        transactions: bucketMap.get(b.key)?.transactions || 0,
      })),
      totalRevenue: current,
      growthRate: growthRate(current, previous),
    },
    window: w,
    currentSales,
  }
}

function buildProfitSeries(
  expenses: any[],
  window: LocalWindow,
  revenue: RevenueAnalytics,
): ProfitAnalytics {
  const expenseByBucket = new Map<string, number>()
  for (const row of expenses) {
    const date = parseDate(row.spent_at ?? row.spentAt ?? row.created_at)
    if (!date || !inWindow(date, window.start, new Date())) continue
    const key = bucketKey(date, window.bucket)
    expenseByBucket.set(key, (expenseByBucket.get(key) || 0) + toNumber(row.amount))
  }

  const data = revenue.data.map((point, index) => {
    const expense = expenseByBucket.get(window.buckets[index]?.key || '') || 0
    const profit = point.revenue - expense
    const margin = point.revenue > 0 ? (profit / point.revenue) * 100 : 0
    return {
      date: point.date,
      revenue: point.revenue,
      expenses: expense,
      profit,
      margin,
    }
  })

  const totalProfit = data.reduce((sum, p) => sum + p.profit, 0)
  const avgMargin =
    data.length > 0 ? data.reduce((sum, p) => sum + p.margin, 0) / data.length : 0

  return {
    timeframe: revenue.timeframe,
    data,
    totalProfit,
    avgMargin,
  }
}

function buildCategories(
  saleLines: any[],
  currentSales: NormalizedSale[],
  revenue: RevenueAnalytics,
): CategoryAnalytics {
  const saleById = new Map(currentSales.map((s) => [s.id, s]))
  const totals = new Map<string, number>()

  for (const line of saleLines) {
    const saleId = String(line.sale_id ?? line.saleId ?? '')
    if (!saleById.has(saleId)) continue
    const category = String(
      line.product_category ?? line.productCategory ?? 'Uncategorized',
    )
    const value = toNumber(line.line_total ?? line.lineTotal)
    totals.set(category, (totals.get(category) || 0) + value)
  }

  const grandTotal = Array.from(totals.values()).reduce((s, v) => s + v, 0)
  const categories = Array.from(totals.entries())
    .map(([name, value]) => ({
      name,
      revenue: value,
      percentage: grandTotal > 0 ? (value / grandTotal) * 100 : 0,
      trend: 'stable' as const,
    }))
    .sort((a, b) => b.revenue - a.revenue)

  return {
    timeframe: revenue.timeframe,
    categories,
  }
}

function buildCustomerSegments(customers: any[]): CustomerSegmentAnalytics {
  const groups = new Map<
    string,
    { count: number; totalSpend: number }
  >()

  for (const row of customers) {
    const spend = toNumber(row.total_spend ?? row.totalSpend)
    const segment =
      spend >= 100000
        ? 'Large-Scale Farmers'
        : spend >= 10000
          ? 'Regular Farmers'
          : 'New Farmers'
    const group = groups.get(segment) || { count: 0, totalSpend: 0 }
    group.count += 1
    group.totalSpend += spend
    groups.set(segment, group)
  }

  const order = ['Large-Scale Farmers', 'Regular Farmers', 'New Farmers']
  const segments = order
    .filter((segment) => groups.has(segment))
    .map((segment) => {
      const group = groups.get(segment)!
      return {
        segment,
        count: group.count,
        growth: 0,
        avgOrderValue:
          group.count > 0 ? group.totalSpend / group.count : 0,
      }
    })

  return { timeframe: 'year', segments }
}

export function buildLocalAnalyticsSummary(
  sources: PowerSyncAnalyticsSources,
  timeframe: AnalyticsTimeframeInput,
  now = new Date(),
): AnalyticsSummary {
  const sales = normalizeSales(sources.sales)
  const { analytics: revenue, window, currentSales } = buildRevenue(
    sales,
    timeframe,
    now,
  )
  const profit = buildProfitSeries(sources.expenses, window, revenue)
  const categories = buildCategories(
    sources.saleLines,
    currentSales,
    revenue,
  )
  const customers = buildCustomerSegments(sources.customers)
  customers.timeframe = revenue.timeframe

  return {
    revenue,
    profit,
    categories,
    customers,
    timeframe: revenue.timeframe,
    generatedAt: now.toISOString(),
  }
}

export function buildLocalSalesSummary(
  sources: PowerSyncAnalyticsSources,
  timeframe: AnalyticsTimeframeInput,
  now = new Date(),
): SalesSummary {
  const w = resolveWindow(timeframe, now)
  const sales = normalizeSales(sources.sales).filter((s) =>
    inWindow(s.date, w.start, now),
  )
  let subtotal = 0
  let taxAmount = 0
  let total = 0

  for (const sale of sales) {
    const row = sources.sales.find((r) => String(r.id) === sale.id)
    if (!row) continue
    subtotal += toNumber(row.subtotal)
    taxAmount += toNumber(row.tax_amount ?? row.taxAmount)
    total += sale.total
  }

  return {
    count: sales.length,
    subtotal: String(subtotal),
    taxAmount: String(taxAmount),
    total: String(total),
  }
}

export function buildLocalSalesSeries(
  sources: PowerSyncAnalyticsSources,
  timeframe: AnalyticsTimeframeInput,
  now = new Date(),
): Array<{ date: string; amount: number; revenue: number }> {
  const summary = buildLocalSalesSummary(sources, timeframe, now)
  return [
    {
      date: now.toISOString(),
      amount: toNumber(summary.total),
      revenue: toNumber(summary.total),
    },
  ]
}

export function buildLocalExpenseSeries(
  sources: PowerSyncAnalyticsSources,
  timeframe: AnalyticsTimeframeInput,
  now = new Date(),
): Array<{ date: string; amount: number; revenue: number }> {
  const w = resolveWindow(timeframe, now)
  const amount = sources.expenses.reduce((sum, row) => {
    const date = parseDate(row.spent_at ?? row.spentAt ?? row.created_at)
    if (!date || !inWindow(date, w.start, now)) return sum
    return sum + toNumber(row.amount)
  }, 0)

  return [{ date: now.toISOString(), amount, revenue: amount }]
}

export function buildLocalCategoryPerformance(
  sources: PowerSyncAnalyticsSources,
  now = new Date(),
): LocalCategoryPerformance {
  const sales = normalizeSales(sources.sales)
  const current = sales.filter(
    (s) => s.date.getTime() >= addDays(midnightUTC(now), -29).getTime(),
  )
  const saleById = new Set(current.map((s) => s.id))
  const salesByProduct = new Map<string, number>()

  for (const line of sources.saleLines) {
    const saleId = String(line.sale_id ?? line.saleId ?? '')
    if (!saleById.has(saleId)) continue
    const name = String(line.product_name ?? line.productName ?? 'Unknown')
    salesByProduct.set(
      name,
      (salesByProduct.get(name) || 0) + toNumber(line.line_total ?? line.lineTotal),
    )
  }

  const expenseStart = addDays(midnightUTC(now), -29)
  const expensesByCategory = new Map<string, number>()
  for (const row of sources.expenses) {
    const date = parseDate(row.spent_at ?? row.spentAt ?? row.created_at)
    if (!date || !inWindow(date, expenseStart, now)) continue
    const category = String(row.category || 'Uncategorized')
    expensesByCategory.set(
      category,
      (expensesByCategory.get(category) || 0) + toNumber(row.amount),
    )
  }

  return {
    sales: Array.from(salesByProduct.entries())
      .map(([name, value]) => ({ name, value, type: 'sales' }))
      .sort((a, b) => b.value - a.value),
    expenses: Array.from(expensesByCategory.entries())
      .map(([name, value]) => ({ name, value, type: 'expenses' }))
      .sort((a, b) => b.value - a.value),
  }
}

export function buildLocalTaxSummary(
  sources: PowerSyncAnalyticsSources,
  timeframe: AnalyticsTimeframeInput,
  now = new Date(),
): LocalTaxSummary {
  const w = resolveWindow(
    timeframe === 'week' || timeframe === 'month' || timeframe === 'year'
      ? timeframe
      : 'month',
    now,
  )
  const saleById = new Map<string, any>()
  let totalTax = 0
  let taxableSales = 0
  let totalSales = 0
  let transactionCount = 0

  for (const row of sources.sales) {
    const status = String(row.status || 'completed').toLowerCase()
    if (status === 'void' || status === 'voided' || status === 'cancelled') {
      continue
    }
    const date = parseDate(row.sold_at ?? row.soldAt ?? row.created_at)
    if (!date || !inWindow(date, w.start, now)) continue
    saleById.set(String(row.id), row)
    totalTax += toNumber(row.tax_amount ?? row.taxAmount)
    taxableSales += toNumber(row.subtotal)
    totalSales += toNumber(row.total)
    transactionCount += 1
  }

  const productMap = new Map<
    string,
    { name: string; category: string; revenue: number; quantity: number }
  >()
  const categoryMap = new Map<
    string,
    { revenue: number; count: number }
  >()

  for (const line of sources.saleLines) {
    const saleId = String(line.sale_id ?? line.saleId ?? '')
    if (!saleById.has(saleId)) continue
    const productId = String(line.product_id ?? line.productId ?? '')
    const name = String(line.product_name ?? line.productName ?? 'Unknown')
    const category = String(
      line.product_category ?? line.productCategory ?? 'Uncategorized',
    )
    const revenue = toNumber(line.line_total ?? line.lineTotal)
    const quantity = toNumber(line.quantity)

    const product = productMap.get(productId) || {
      name,
      category,
      revenue: 0,
      quantity: 0,
    }
    product.revenue += revenue
    product.quantity += quantity
    productMap.set(productId, product)

    const cat = categoryMap.get(category) || { revenue: 0, count: 0 }
    cat.revenue += revenue
    cat.count += 1
    categoryMap.set(category, cat)
  }

  const byProduct = Array.from(productMap.entries())
    .map(([productId, product]) => ({
      productId,
      name: product.name,
      category: product.category,
      revenue: product.revenue,
      quantity: product.quantity,
      taxAmount: product.revenue * VAT_RATE,
    }))
    .sort((a, b) => b.revenue - a.revenue)

  const byCategory = Array.from(categoryMap.entries())
    .map(([category, cat]) => ({
      category,
      revenue: cat.revenue,
      count: cat.count,
      taxAmount: cat.revenue * VAT_RATE,
    }))
    .sort((a, b) => b.revenue - a.revenue)

  return {
    timeframe: normalizedTimeframe(timeframe),
    totalTax,
    taxableSales,
    totalSales,
    transactionCount,
    byProduct,
    byCategory,
    kraPayable: totalTax,
    vatRate: VAT_RATE,
    generatedAt: now.toISOString(),
  }
}

export function useLocalAnalyticsSummary(
  sources: PowerSyncAnalyticsSources,
  timeframe: AnalyticsTimeframeInput,
): AnalyticsSummary {
  return useMemo(
    () => buildLocalAnalyticsSummary(sources, timeframe),
    [sources.sales, sources.saleLines, sources.expenses, sources.customers, timeframe],
  )
}

export function categorySummaryFromPerformance(
  performance: LocalCategoryPerformance,
): CategorySummary[] {
  return performance.expenses.map((item) => ({
    category: item.name,
    amount: String(item.value),
    taxAmount: '0',
    count: 0,
  }))
}
