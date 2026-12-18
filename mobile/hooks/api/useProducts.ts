import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toDecimalString } from '../../lib/api-dtos'
import { randomUUID } from 'expo-crypto'
import { usePowerSyncOrNull } from '@powersync/react'
import { useBusinessContext } from '../../contexts/BusinessContext'
import { usePowerSyncProducts } from './usePowerSyncProducts'
import {
  psDelete,
  psInsert,
  psUpdate,
  psWriteTransaction,
} from '../../sync/powersync'

export type UUID = string

export interface Product {
  id: string
  tenantId: string
  businessId: string
  name: string
  description?: string
  sku?: string
  category?: string
  supplier?: string | null
  barcode?: string
  imageUrl?: string
  taxRuleId?: string | null
  price: number
  cost: number
  isActive: boolean
  variants: any[]
  stockQuantity: number
  buyingPrice: number
  minStockLevel?: number | null
  maxStockLevel?: number | null
  lastRestockedAt?: string | null
  createdAt: string
  updatedAt: string
}

export interface ProductVariantInput {
  id?: string
  name: string
  sku?: string
  barcode?: string
  price: number | string
  cost?: number | string
  isActive?: boolean
}

export interface CreateProductInput {
  name: string
  category?: string
  imageUrl?: string
  stockQuantity?: number
  price: number | string
  buyingPrice?: number | string
  cost?: number | string
  supplier?: string | null
  minStockLevel?: number | null
  maxStockLevel?: number | null
  lastRestockedAt?: string | null
  description?: string
  sku?: string
  barcode?: string
  variants?: ProductVariantInput[]
}
export type UpdateProductInput = Partial<CreateProductInput>

export const useProducts = () => {
  const queryClient = useQueryClient()
  const { activeBusinessId } = (() => {
    try { return useBusinessContext() as any } catch { return { activeBusinessId: null } }
  })()
  const bid = activeBusinessId || ''

  const powerSync = usePowerSyncProducts(bid)
  const db = usePowerSyncOrNull()

  const createProduct = useMutation({
    mutationFn: async (data: CreateProductInput) => {
      if (!bid) throw new Error('Select a business first')
      if (!db) throw new Error('PowerSync not ready')
      const id = randomUUID()
      const now = new Date().toISOString()
      const price = toDecimalString(data.price)
      const cost = toDecimalString(data.cost ?? data.buyingPrice ?? 0)

      const productOut: any = {
        id,
        businessId: bid,
        tenantId: bid,
        name: data.name.trim(),
        category: data.category?.trim() || 'Other',
        price,
        cost,
        isActive: true,
        description: (data as any).description?.trim() ?? null,
        sku: (data as any).sku?.trim() ?? null,
        barcode: (data as any).barcode?.trim() ?? null,
        imageUrl: (data as any).imageUrl?.trim() ?? null,
        taxRuleId: (data as any).taxRuleId ?? null,
        variants: data.variants,
        createdAt: now,
        updatedAt: now,
      }

      await psWriteTransaction(db, async (tx) => {
        await psInsert(tx, 'products', {
          id,
          business_id: bid,
          tenant_id: bid,
          name: productOut.name,
          category: productOut.category,
          price,
          cost,
          is_active: 1,
          description: productOut.description,
          sku: productOut.sku,
          barcode: productOut.barcode,
          image_url: productOut.imageUrl,
          tax_rule_id: productOut.taxRuleId,
          sync_version: 1,
          created_at: now,
          updated_at: now,
        })
        if (data.variants?.length) {
          for (const v of data.variants) {
            if (!v.name?.trim()) continue
            await psInsert(tx, 'product_variants', {
              id: v.id || randomUUID(),
              business_id: bid,
              product_id: id,
              name: v.name.trim(),
              sku: v.sku?.trim() || '',
              barcode: v.barcode?.trim() || '',
              price: toDecimalString(v.price),
              cost: toDecimalString(v.cost ?? v.price),
              is_active: v.isActive ?? true,
              sync_version: 1,
              created_at: now,
              updated_at: now,
            })
          }
        }
        if (data.stockQuantity !== undefined || data.minStockLevel != null) {
          await psInsert(tx, 'inventory_items', {
            id: randomUUID(),
            business_id: bid,
            product_id: id,
            quantity: toDecimalString(data.stockQuantity ?? 0),
            low_stock_threshold: toDecimalString(data.minStockLevel ?? 0),
            sync_version: 1,
            created_at: now,
            updated_at: now,
          })
        }
      })
      queryClient.invalidateQueries({ queryKey: ['products'] })
      return productOut
    },
  })

  const updateProduct = useMutation({
    mutationFn: async ({ id, data }: { id: string; data: UpdateProductInput }) => {
      if (!db) throw new Error('PowerSync not ready')
      const patch: any = {}
      if (data.name) patch.name = data.name.trim()
      if (data.category) patch.category = data.category.trim()
      if (data.price !== undefined) patch.price = toDecimalString(data.price)
      if (data.cost !== undefined || data.buyingPrice !== undefined)
        patch.cost = toDecimalString((data.cost ?? data.buyingPrice) as any)
      if ((data as any).description !== undefined)
        patch.description = (data as any).description?.trim() || null
      if ((data as any).sku !== undefined) patch.sku = (data as any).sku?.trim() || null
      if ((data as any).barcode !== undefined)
        patch.barcode = (data as any).barcode?.trim() || null
      if ((data as any).imageUrl !== undefined)
        patch.image_url = (data as any).imageUrl?.trim() || null
      if ((data as any).taxRuleId !== undefined)
        patch.tax_rule_id = (data as any).taxRuleId || null

      await psWriteTransaction(db, async (tx) => {
        await psUpdate(tx, 'products', id, patch)
        if (data.variants !== undefined) {
          const existing: any[] = await tx.getAll(
            'SELECT id FROM product_variants WHERE product_id = ?',
            [id],
          )
          for (const ex of existing) {
            await psDelete(tx, 'product_variants', ex.id)
          }
          for (const v of data.variants || []) {
            if (!v.name?.trim()) continue
            const now = new Date().toISOString()
            await psInsert(tx, 'product_variants', {
              id: (v as any).id || randomUUID(),
              business_id: bid,
              product_id: id,
              name: v.name.trim(),
              sku: v.sku?.trim() || '',
              barcode: v.barcode?.trim() || '',
              price: toDecimalString(v.price),
              cost: toDecimalString(v.cost ?? v.price),
              is_active: v.isActive ?? true,
              sync_version: 1,
              created_at: now,
              updated_at: now,
            })
          }
        }
      })
      queryClient.invalidateQueries({ queryKey: ['products'] })
      return { id } as any
    },
  })

  const deleteProduct = useMutation({
    mutationFn: async (id: string) => {
      if (!id) throw new Error('Product id is required')
      if (!db) throw new Error('PowerSync not ready')
      await psWriteTransaction(db, async (tx) => {
        const variants: any[] = await tx.getAll(
          'SELECT id FROM product_variants WHERE product_id = ?',
          [id],
        )
        for (const v of variants) {
          await psDelete(tx, 'product_variants', v.id)
        }
        const invs: any[] = await tx.getAll(
          'SELECT id FROM inventory_items WHERE product_id = ?',
          [id],
        )
        for (const inv of invs) {
          await psDelete(tx, 'inventory_items', inv.id)
        }
        await psDelete(tx, 'products', id)
      })
      queryClient.invalidateQueries({ queryKey: ['products'] })
    },
  })

  return {
    products: powerSync.products || [],
    isLoading: powerSync.isLoading,
    error: powerSync.error ?? null,
    refetch: async () => {},
    createProduct: createProduct.mutateAsync,
    isCreating: createProduct.isPending,
    updateProduct: updateProduct.mutateAsync,
    isUpdating: updateProduct.isPending,
    deleteProduct: deleteProduct.mutateAsync,
    isDeleting: deleteProduct.isPending,
  }
}