import { toISO } from '../../lib/syncDates'
import { usePowerSyncEnabledQuery } from './usePowerSyncReads'

export interface SaleReceiptLine {
  id: string
  productId: string | null
  productName: string | null
  variantName: string | null
  quantity: string
  unitPrice: string
  lineTotal: string
}

export interface SaleReceiptData {
  sale: {
    id: string
    receiptNumber: string
    soldAt: string
    paymentMethod: string
    status: string
    subtotal: string
    taxAmount: string
    total: string
    customerId: string | null
  }
  lines: SaleReceiptLine[]
  customerName: string | null
}

const SALE_SQL = `SELECT * FROM sales WHERE id = ? AND deleted_at IS NULL`

const LINES_SQL = `SELECT sl.id, sl.product_id, sl.product_variant_id, sl.quantity,
  sl.unit_price, sl.line_total, p.name AS product_name, pv.name AS variant_name
  FROM sale_lines sl
  LEFT JOIN products p ON p.id = sl.product_id
  LEFT JOIN product_variants pv ON pv.id = sl.product_variant_id
  WHERE sl.sale_id = ? AND sl.deleted_at IS NULL
  ORDER BY sl.created_at ASC`

const CUSTOMER_SQL = `SELECT name FROM customers
  WHERE id = (SELECT customer_id FROM sales WHERE id = ?)
  AND deleted_at IS NULL`

export function useSaleReceipt(saleId: string | null) {
  const saleQuery = usePowerSyncEnabledQuery<any>(SALE_SQL, [saleId])
  const linesQuery = usePowerSyncEnabledQuery<any>(LINES_SQL, [saleId])
  const customerQuery = usePowerSyncEnabledQuery<any>(CUSTOMER_SQL, [saleId])

  const row = saleQuery.rows[0]
  const receipt: SaleReceiptData | null = row
    ? {
        sale: {
          id: row.id,
          receiptNumber: row.receipt_number || '',
          soldAt: toISO(row.sold_at),
          paymentMethod: row.payment_method || 'cash',
          status: row.status || 'completed',
          subtotal: String(row.subtotal ?? '0'),
          taxAmount: String(row.tax_amount ?? '0'),
          total: String(row.total ?? '0'),
          customerId: row.customer_id ?? null,
        },
        lines: linesQuery.rows.map((line: any) => ({
          id: line.id,
          productId: line.product_id ?? null,
          productName: line.product_name ?? null,
          variantName: line.variant_name ?? null,
          quantity: String(line.quantity ?? '1'),
          unitPrice: String(line.unit_price ?? '0'),
          lineTotal: String(line.line_total ?? '0'),
        })),
        customerName: customerQuery.rows[0]?.name ?? null,
      }
    : null

  return {
    receipt,
    isLoading:
      saleQuery.isLoading || linesQuery.isLoading || customerQuery.isLoading,
    error: saleQuery.error || linesQuery.error || customerQuery.error || null,
  }
}