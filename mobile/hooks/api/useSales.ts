import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState, useEffect } from 'react'
import { usePowerSyncOrNull } from '@powersync/react'
import type { CreateSaleRequest, Sale } from '../../lib/api-dtos'
import { toDecimalString, toNumber } from '../../lib/api-dtos'
import { toISO, nowMillis } from '../../lib/syncDates'
import { shortId } from '../../lib/ids'
import { randomUUID } from 'expo-crypto'
import { useBusinessContext } from '../../contexts/BusinessContext'
import { useAuth } from '../../contexts/AuthContext'
import {
  psDelete,
  psInsert,
  psWriteTransaction,
} from '../../sync/powersync'
import { SALES_SQL, usePowerSyncEnabledQuery } from './usePowerSyncReads'

export type UUID = string

export interface CreateSaleInput {
  orderId?: UUID | null
  customerId?: UUID | null
  paymentMethod?: string
  productId?: UUID
  variantId?: UUID | null
  quantity?: number | string
  totalAmount?: number | string
  lines?: CreateSaleRequest['lines']
}

function toCreateSaleRequest(data: CreateSaleInput): CreateSaleRequest {
  return {
    orderId: data.orderId || null,
    customerId: data.customerId || null,
    paymentMethod: data.paymentMethod,
    lines:
      data.lines ||
      (data.productId
        ? [
            {
              productId: data.productId,
              variantId: data.variantId || null,
              quantity: toDecimalString(data.quantity ?? 1),
              unitPrice: toDecimalString(data.totalAmount ?? 0),
            },
          ]
        : []),
  } as any
}

function mapRaw(raw: any): Sale {
  const src: any = raw?._raw ? raw._raw : raw
  const get = (snake: string, camel: string) => src[snake] ?? raw[camel] ?? raw[snake]
  return {
    id: raw.id || src.id,
    businessId: get('business_id', 'businessId'),
    orderId: get('order_id', 'orderId'),
    customerId: get('customer_id', 'customerId'),
    receiptNumber:
      get('receipt_number', 'receiptNumber') ||
      (raw.id ? `RCPT-${shortId(raw.id || src.id, 6)}` : ''),
    staffId: get('staff_id', 'staffId') || null,
    paymentMethod: get('payment_method', 'paymentMethod') || 'cash',
    subtotal: get('subtotal', 'subtotal') || '0',
    taxAmount: get('tax_amount', 'taxAmount') || '0',
    total: get('total', 'total') || '0',
    status: get('status', 'status') || 'completed',
    soldAt: toISO(get('sold_at', 'soldAt')),
    createdAt: toISO(get('created_at', 'createdAt')),
    updatedAt: toISO(get('updated_at', 'updatedAt')),
    _status: src._status,
    _changed: src._changed,
  } as any
}

export const useSales = () => {
  const queryClient = useQueryClient()
  const { activeBusinessId } = (() => {
    try { return useBusinessContext() as any } catch { return { activeBusinessId: null } }
  })()
  const { userId } = (() => {
    try { return useAuth() as any } catch { return { userId: null } }
  })()
  const bid = activeBusinessId || ''

  const psSales = usePowerSyncEnabledQuery<any>(SALES_SQL, [bid])
  const powerSyncActive = psSales.active

  const [isLoading, setIsLoading] = useState(true)
  useEffect(() => {
    setIsLoading(!powerSyncActive || psSales.isLoading)
  }, [powerSyncActive, psSales.isLoading])

  const sales = powerSyncActive ? psSales.rows.map(mapRaw) : []
  const db = usePowerSyncOrNull()

  const createSale = useMutation({
    mutationFn: async (data: CreateSaleInput) => {
      if (!bid) throw new Error('Select a business first')
      if (!db) throw new Error('PowerSync not ready')
      const req = toCreateSaleRequest(data)
      if (!req.lines?.length) throw new Error('Add at least one product')
      if (!userId) throw new Error('Not authenticated')
      const id = randomUUID()
      const receipt = `RCPT-${shortId(id, 6)}`
      const total = req.lines.reduce(
        (s, l) => s + toNumber(l.unitPrice) * toNumber(l.quantity),
        0,
      )
      const now = nowMillis()
      const nowIso = new Date(now).toISOString()

      await psWriteTransaction(db, async (tx) => {
        await psInsert(tx, 'sales', {
          id,
          business_id: bid,
          tenant_id: bid,
          order_id: req.orderId || null,
          customer_id: req.customerId || null,
          receipt_number: receipt,
          staff_id: userId,
          payment_method: req.paymentMethod || 'cash',
          subtotal: toDecimalString(total),
          tax_amount: toDecimalString(0),
          total: toDecimalString(total),
          status: 'completed',
          idempotency_key: id,
          sold_at: nowIso,
          created_at: nowIso,
          updated_at: nowIso,
          sync_version: 1,
        })
        for (const line of req.lines) {
          await psInsert(tx, 'sale_lines', {
            id: randomUUID(),
            business_id: bid,
            sale_id: id,
            product_id: line.productId,
            product_variant_id: (line as any).variantId || null,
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
        // Standalone (walk-in) sales deduct stock immediately; order-linked
        // sales deduct at order confirm instead. Aggregate by product.
        if (!req.orderId) {
          const byProduct = new Map<string, number>()
          for (const line of req.lines) {
            const prev = byProduct.get(line.productId) ?? 0
            byProduct.set(line.productId, prev + toNumber(line.quantity))
          }
          for (const [productId, qty] of byProduct) {
            if (qty <= 0) continue
            await psInsert(tx, 'stock_movements', {
              id: randomUUID(),
              business_id: bid,
              product_id: productId,
              quantity_delta: toDecimalString(-qty),
              movement_type: 'out',
              reference_type: 'sale',
              reference_id: id,
              notes: 'sale created',
              occurred_at: nowIso,
              sync_version: 1,
              created_at: nowIso,
              updated_at: nowIso,
            })
          }
        }
      })
      queryClient.invalidateQueries({ queryKey: ['sales'] })
      queryClient.invalidateQueries({ queryKey: ['analytics'] })
      queryClient.invalidateQueries({ queryKey: ['inventory'] })
      return {
        id,
        receiptNumber: receipt,
        total: toDecimalString(total),
      } as any
    },
  })

  const voidSale = useMutation({
    mutationFn: async (id: string) => {
      if (!db) throw new Error('PowerSync not ready')
      await psWriteTransaction(db, async (tx) => {
        await psDelete(tx, 'sales', id)
      })
      queryClient.invalidateQueries({ queryKey: ['sales'] })
      queryClient.invalidateQueries({ queryKey: ['analytics'] })
      queryClient.invalidateQueries({ queryKey: ['inventory'] })
    },
  })

  return {
    sales,
    isLoading,
    error: psSales.error ?? null,
    refetch: async () => {},
    createSale: createSale.mutateAsync,
    isCreating: createSale.isPending,
    updateSale: async () => {
      throw new Error('Updating sales is not supported. Void the sale instead.')
    },
    isUpdating: false,
    deleteSale: voidSale.mutateAsync,
    isDeleting: voidSale.isPending,
  }
}