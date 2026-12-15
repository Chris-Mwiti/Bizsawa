import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState, useEffect } from 'react'
import { usePowerSyncOrNull } from '@powersync/react'
import { toNumber, toDecimalString } from '../../lib/api-dtos'
import { toISO } from '../../lib/syncDates'
import { randomUUID } from 'expo-crypto'
import {
  psInsert,
  psUpdate,
  psWriteTransaction,
} from '../../sync/powersync'
import {
  INVENTORY_SQL,
  STOCK_MOVEMENTS_SQL,
  usePowerSyncEnabledQuery,
} from './usePowerSyncReads'
import { useBusinessContext } from '../../contexts/BusinessContext'

export type UUID = string

export interface InventoryItem {
  id: UUID
  businessId: UUID
  productId: UUID
  quantity: number
  lowStockThreshold: number
  createdAt?: string
  updatedAt?: string
}
export interface StockMovement {
  id: UUID
  businessId: UUID
  productId: UUID
  quantityDelta: number
  movementType: string
  referenceType?: string | null
  referenceId?: UUID | null
  notes?: string
  occurredAt: string
}
export interface AdjustStockInput {
  productId: UUID
  quantityDelta: number | string
  lowStockThreshold?: number | string
  notes?: string
}

function mapRawItem(raw: any): InventoryItem {
  return {
    id: raw.id,
    businessId: raw.business_id,
    productId: raw.product_id,
    quantity: toNumber(raw.quantity),
    lowStockThreshold: toNumber(raw.low_stock_threshold),
    createdAt: toISO(raw.created_at),
    updatedAt: toISO(raw.updated_at),
  } as InventoryItem
}
function mapRawMovement(raw: any): StockMovement {
  return {
    id: raw.id,
    businessId: raw.business_id,
    productId: raw.product_id,
    quantityDelta: toNumber(raw.quantity_delta),
    movementType: raw.movement_type,
    notes: raw.notes,
    occurredAt: toISO(raw.occurred_at),
  } as StockMovement
}

export const useInventory = () => {
  const queryClient = useQueryClient()
  const { activeBusinessId } = (() => {
    try { return useBusinessContext() as any } catch { return { activeBusinessId: null } }
  })()
  const bid = activeBusinessId || ''

  const psInventory = usePowerSyncEnabledQuery<any>(INVENTORY_SQL, [bid])
  const psMovements = usePowerSyncEnabledQuery<any>(STOCK_MOVEMENTS_SQL, [bid])
  const powerSyncActive = psInventory.active

  const [isLoading, setIsLoading] = useState(true)
  useEffect(() => {
    setIsLoading(!powerSyncActive || psInventory.isLoading)
  }, [powerSyncActive, psInventory.isLoading])

  const inventoryMerged = powerSyncActive ? psInventory.rows.map(mapRawItem) : []
  const movementsMerged = powerSyncActive ? psMovements.rows.map(mapRawMovement) : []
  const lowStockItems = inventoryMerged.filter(
    (item) => item.quantity <= item.lowStockThreshold,
  )

  const db = usePowerSyncOrNull()

  const adjustStock = useMutation({
    mutationFn: async (input: AdjustStockInput) => {
      if (!db) throw new Error('PowerSync not ready')
      const delta = toDecimalString(input.quantityDelta)
      const now = new Date().toISOString()
      const movementType = toNumber(delta) >= 0 ? 'in' : 'out'

      await psWriteTransaction(db, async (tx) => {
        const existing: any[] = await tx.getAll(
          'SELECT id, quantity, low_stock_threshold FROM inventory_items WHERE product_id = ? AND business_id = ?',
          [input.productId, bid],
        )
        if (existing.length) {
          const rec = existing[0]
          const patch: any = {
            quantity: String(toNumber(rec.quantity) + toNumber(delta)),
          }
          if (input.lowStockThreshold !== undefined)
            patch.low_stock_threshold = toDecimalString(input.lowStockThreshold)
          await psUpdate(tx, 'inventory_items', rec.id, patch)
        } else {
          await psInsert(tx, 'inventory_items', {
            id: randomUUID(),
            business_id: bid,
            product_id: input.productId,
            quantity: delta,
            low_stock_threshold: toDecimalString(input.lowStockThreshold ?? 0),
            sync_version: 1,
            created_at: now,
            updated_at: now,
          })
        }
        await psInsert(tx, 'stock_movements', {
          id: randomUUID(),
          business_id: bid,
          product_id: input.productId,
          quantity_delta: delta,
          movement_type: movementType,
          notes: input.notes || '',
          occurred_at: now,
          sync_version: 1,
          created_at: now,
          updated_at: now,
        })
      })
      queryClient.invalidateQueries({ queryKey: ['inventory'] })
      return {
        productId: input.productId,
        quantityDelta: toNumber(delta),
      } as any
    },
  })

  return {
    inventory: inventoryMerged,
    isLoadingInventory: isLoading,
    inventoryError: psInventory.error ?? null,
    lowStockItems,
    isLoadingLowStock: false,
    movements: movementsMerged,
    isLoadingMovements: psMovements.isLoading,
    valuation: [] as any,
    isLoadingValuation: false,
    adjustStock: adjustStock.mutateAsync,
    isAdjustingStock: adjustStock.isPending,
    refetchInventory: async () => {},
  }
}