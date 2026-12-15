import { usePowerSyncOrNull, useQuery, useStatusOrNull } from '@powersync/react'

export function usePowerSyncEnabledQuery<T>(
  sql: string,
  parameters: any[],
) {
  const db = usePowerSyncOrNull()
  const status = useStatusOrNull()
  const query = useQuery<T>(sql, parameters)

  return {
    active: !!db,
    hasSynced: status?.hasSynced === true,
    isLoading: query.isLoading,
    error: query.error?.message || null,
    rows: query.data || [],
  }
}

export const SALES_SQL = `SELECT * FROM sales
  WHERE business_id = ? AND deleted_at IS NULL
  ORDER BY sold_at DESC`

export const ORDERS_SQL = `SELECT * FROM orders
  WHERE business_id = ? AND deleted_at IS NULL
  ORDER BY created_at DESC`

export const INVOICES_SQL = `SELECT * FROM invoices
  WHERE business_id = ? AND deleted_at IS NULL
  ORDER BY created_at DESC`

export const CUSTOMERS_SQL = `SELECT * FROM customers
  WHERE business_id = ? AND deleted_at IS NULL
  ORDER BY name COLLATE NOCASE`

export const EXPENSES_SQL = `SELECT * FROM expenses
  WHERE business_id = ? AND deleted_at IS NULL
  ORDER BY spent_at DESC`

export const SALE_LINES_WITH_PRODUCT_SQL = `SELECT sl.*, p.name AS product_name, p.category AS product_category
  FROM sale_lines sl
  LEFT JOIN products p ON p.id = sl.product_id
  WHERE sl.business_id = ? AND sl.deleted_at IS NULL`

export const INVENTORY_SQL = `SELECT * FROM inventory_items
  WHERE business_id = ? AND deleted_at IS NULL`

export const STOCK_MOVEMENTS_SQL = `SELECT * FROM stock_movements
  WHERE business_id = ? AND deleted_at IS NULL
  ORDER BY occurred_at DESC`

export const PAYMENT_COMMANDS_SQL = `SELECT * FROM payment_commands
  WHERE business_id = ? AND deleted_at IS NULL
  ORDER BY created_at DESC`

export const PAYMENT_COMMAND_BY_ID_SQL = `SELECT * FROM payment_commands
  WHERE id = ? AND deleted_at IS NULL
  LIMIT 1`

export const CONFLICTS_BY_RECORD_SQL = `SELECT * FROM conflicts
  WHERE table_name = ? AND record_id = ? AND (resolution IS NULL OR resolution = '')
  ORDER BY created_at DESC`

export const CONFLICTS_ALL_SQL = `SELECT * FROM conflicts
  WHERE (resolution IS NULL OR resolution = '')
  ORDER BY created_at DESC`
