import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, useEffect } from 'react'
import { usePowerSyncOrNull } from '@powersync/react'
import { toDecimalString, toNumber } from '../../lib/api-dtos'
import { toISO } from '../../lib/syncDates'
import { randomUUID } from 'expo-crypto'
import {
  psDelete,
  psInsert,
  psUpdate,
  psWriteTransaction,
} from '../../sync/powersync'
import { ORDERS_SQL, usePowerSyncEnabledQuery } from './usePowerSyncReads'
import { useBusinessContext } from '../../contexts/BusinessContext'

export type UUID = string

export enum OrderStatus {
  draft = 'draft',
  confirmed = 'confirmed',
  fulfilled = 'fulfilled',
  cancelled = 'cancelled',
  refunded = 'refunded',
}

export interface CreateOrderInput {
  customerId?: UUID | null
  paymentMethod?: string
  orderItems?: {
    productId: UUID
    variantId?: UUID | null
    quantity: number | string
    unitPrice?: number | string
  }[]
  lines?: any[]
}
export interface UpdateOrderInput {
  status?: OrderStatus
  customerPhone?: string
}
export interface UseOrdersOptions {
  limit?: number
  status?: OrderStatus[]
}

export interface Order {
  id: string
  businessId: string
  customerId: string
  status: string
  subtotal: string
  taxAmount: string
  total: string
  paymentMethod: string
  createdAt: string
  updatedAt: string
  _status?: any
  _changed?: any
}

// ---------------------------------------------------------------------------
// Row → Order mapping (preserves tax‑16% line_total logic)
// ---------------------------------------------------------------------------
function mapRaw(raw: any): Order {
  const src: any = raw?._raw ? raw._raw : raw
  const get = (snake: string, camel: string) => src[snake] ?? raw[camel] ?? raw[snake]
  return {
    id: raw.id || src.id,
    businessId: get('business_id', 'businessId'),
    customerId: get('customer_id', 'customerId'),
    status: get('status', 'status') || 'draft',
    subtotal: get('subtotal', 'subtotal') || '0',
    taxAmount: get('tax_amount', 'taxAmount') || '0',
    total: get('total', 'total') || '0',
    paymentMethod: get('payment_method', 'paymentMethod') || 'cash',
    createdAt: toISO(get('created_at', 'createdAt')),
    updatedAt: toISO(get('updated_at', 'updatedAt')),
    _status: src._status,
    _changed: src._changed,
  } as Order
}

// ---------------------------------------------------------------------------
// Hook – PowerSync‑only; no Watermelon imports (database, Q)
// ---------------------------------------------------------------------------
export const useOrders = (options: UseOrdersOptions = {}) => {
  const queryClient = useQueryClient()
  const { activeBusinessId } = (() => {
    try { return useBusinessContext() as any } catch { return { activeBusinessId: null } }
  })()
  const bid = activeBusinessId || ''
  const limit = options.limit ?? 25

  // PowerSync read – one query per business
  const psOrders = usePowerSyncEnabledQuery<any>(ORDERS_SQL, [bid])
  const powerSyncActive = psOrders.active

  // Loading state driven by PowerSync
  const [isLoading, setIsLoading] = useState(true)
  useEffect(() => {
    setIsLoading(!powerSyncActive || psOrders.isLoading)
  }, [powerSyncActive, psOrders.isLoading])

  const ordersData = powerSyncActive ? psOrders.rows.map(mapRaw) as any[] : []
  const total = powerSyncActive ? psOrders.rows.length : 0
  const hasNextPage = false // pagination disabled when PowerSync active
  const hasPreviousPage = false

  const db = usePowerSyncOrNull()

  // -----------------------------------------------------------------------
  // CREATE
  // -----------------------------------------------------------------------
  const createOrder = useMutation({
    mutationFn: async (data: CreateOrderInput) => {
      if (!db) throw new Error('PowerSync not ready')
      const req = {
        customerId: data.customerId || null,
        paymentMethod: data.paymentMethod,
        lines:
          data.lines ||
          (data.orderItems || []).map((item: any) => ({
            productId: item.productId,
            variantId: item.variantId || null,
            quantity: item.quantity,
            unitPrice: item.unitPrice,
          })),
      }
      const id = randomUUID() // simple UUID‑ish
      const subtotal = req.lines.reduce(
        (s, l) => s + toNumber(l.unitPrice) * toNumber(l.quantity),
        0,
      )
      // Backend tax is 16% – mirror exactly to avoid sync_version conflicts
      const tax = Math.round(subtotal * 0.16 * 100) / 100
      const total = Math.round((subtotal + tax) * 100) / 100
      const nowIso = new Date().toISOString()

      await psWriteTransaction(db, async (tx) => {
        await psInsert(tx, 'orders', {
          id,
          business_id: bid,
          tenant_id: bid,
          customer_id: req.customerId || null,
          status: 'draft',
          subtotal: toDecimalString(subtotal),
          tax_amount: toDecimalString(tax),
          total: toDecimalString(total),
          payment_method: req.paymentMethod || 'cash',
          payment_status: 'pending',
          sync_version: 1,
          created_at: nowIso,
          updated_at: nowIso,
        })
        for (const line of req.lines) {
          await psInsert(tx, 'order_lines', {
            id: randomUUID(),
            business_id: bid,
            order_id: id,
            product_id: line.productId,
            product_variant_id: line.variantId || null,
            quantity: toDecimalString(line.quantity),
            unit_price: toDecimalString(line.unitPrice),
            line_total: toDecimalString(
              toNumber(line.quantity) * toNumber(line.unitPrice),
            ),
            sync_version: 1,
            created_at: nowIso,
            updated_at: nowIso,
          })
        }
      })
      queryClient.invalidateQueries({ queryKey: ['orders'] })
      return { id, status: 'draft', total: toDecimalString(total) } as any
    },
  })

  // -----------------------------------------------------------------------
  // UPDATE
  // -----------------------------------------------------------------------
  const updateOrder = useMutation({
    mutationFn: async ({ id, data }: { id: string; data: UpdateOrderInput }) => {
      if (!id) throw new Error('Order id is required')
      if (!db) throw new Error('PowerSync not ready')
      const newStatus = data?.status ? String(data.status).trim().toLowerCase() : null
      if (newStatus && !['draft', 'confirmed', 'fulfilled', 'cancelled', 'refunded'].includes(newStatus)) {
        throw new Error(`Invalid status: ${String(data.status)}`)
      }
      const nowIso = new Date().toISOString()
      const patch: any = {
        status: newStatus,
        updated_at: nowIso,
      }
      if (newStatus === 'confirmed' && !(patch as any).confirmed_at) {
        patch.confirmed_at = nowIso
        patch.payment_status = 'confirmed'
      }
      if (newStatus === 'fulfilled') {
        patch.fulfilled_at = nowIso
        patch.payment_status = 'fulfilled'
      }
      if (newStatus === 'cancelled' || newStatus === 'refunded') {
        patch.payment_status = newStatus
      }
      await psWriteTransaction(db, async (tx) => {
        await psUpdate(tx, 'orders', id, patch)
      })
      queryClient.invalidateQueries({ queryKey: ['orders'] })
      if (newStatus === 'confirmed' || newStatus === 'cancelled' || newStatus === 'refunded') {
        queryClient.invalidateQueries({ queryKey: ['inventory'] })
      }
      if (newStatus === 'fulfilled') {
        queryClient.invalidateQueries({ queryKey: ['sales'] })
        queryClient.invalidateQueries({ queryKey: ['invoices'] })
      }
      return { id } as any
    },
  })

  // -----------------------------------------------------------------------
  // DELETE
  // -----------------------------------------------------------------------
  const deleteOrder = useMutation({
    mutationFn: async (id: string) => {
      if (!db) throw new Error('PowerSync not ready')
      await psWriteTransaction(db, async (tx) => {
        await psDelete(tx, 'orders', id)
      })
      queryClient.invalidateQueries({ queryKey: ['orders'] })
      queryClient.invalidateQueries({ queryKey: ['inventory'] })
    },
  })

  // -----------------------------------------------------------------------
  // getOrder – PowerSync raw SQL; falls back to REST only when PowerSync inactive
  // -----------------------------------------------------------------------
  const getOrder = (id: string) =>
    useQuery({
      queryKey: ['orders', id],
      queryFn: async () => {
        if (!db) throw new Error('PowerSync not ready')
        const psDb = db
        const raw: any = await psDb.get(
          'SELECT * FROM orders WHERE id = ? AND deleted_at IS NULL',
          [id],
        )
        if (!raw) throw new Error(`Order ${id} not found`)
        const lines: any[] = await psDb.getAll(
          'SELECT * FROM order_lines WHERE order_id = ? AND deleted_at IS NULL',
          [id],
        )
        return {
          id: raw.id,
          businessId: raw.business_id,
          customerId: raw.customer_id,
          status: raw.status,
          subtotal: raw.subtotal,
          taxAmount: raw.tax_amount,
          total: raw.total,
          paymentMethod: raw.payment_method,
          createdAt: toISO(raw.created_at),
          updatedAt: toISO(raw.updated_at),
          lines: lines.map((l: any) => ({
            id: l.id,
            orderId: l.order_id,
            productId: l.product_id,
            description: l.description || '',
            quantity: l.quantity,
            unitPrice: l.unit_price,
            lineTotal: l.line_total,
          })),
        } as any
      },
      enabled: !!id && !!bid,
    })

  return {
    orders: ordersData,
    total,
    limit,
    offset: 0,
    hasNextPage,
    hasPreviousPage,
    nextPage: () => {},
    previousPage: () => {},
    resetPagination: () => {},
    isLoading,
    isFetching: false,
    error: psOrders.error ?? null,
    refetch: async () => {},
    createOrder: createOrder.mutateAsync,
    isCreating: createOrder.isPending,
    updateOrder: updateOrder.mutateAsync,
    isUpdating: updateOrder.isPending,
    deleteOrder: deleteOrder.mutateAsync,
    isDeleting: deleteOrder.isPending,
    getOrder,
  }
}