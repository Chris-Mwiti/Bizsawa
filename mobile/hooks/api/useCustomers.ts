import { useMutation, useQueryClient } from '@tanstack/react-query'
import { usePowerSyncOrNull } from '@powersync/react'
import { CUSTOMERS_SQL, usePowerSyncEnabledQuery } from './usePowerSyncReads'
import { useEffect, useState } from 'react'
import { useBusinessContext } from '../../contexts/BusinessContext'
import { toISO } from '../../lib/syncDates'
import { randomUUID } from 'expo-crypto'
import {
  psInsert,
  psUpdate,
  psWriteTransaction,
} from '../../sync/powersync'

export type UUID = string

export interface Customer {
  id: string
  tenantId?: string
  businessId: string
  name: string
  phone?: string
  email?: string
  address?: string
  tags: string[]
  notes?: string
  loyaltyPoints: number
  totalSpend: string
  lastPurchaseAt: string | null
  createdAt: string
  updatedAt: string
  _status?: any
  _changed?: any
}

export interface CreateCustomerRequest {
  name: string
  phone?: string
  email?: string
  address?: string
  tags?: string[]
  notes?: string
  businessId?: UUID
}

function mapCustomer(raw: any): Customer {
  const src: any = raw?._raw ? raw._raw : raw
  const get = (snake: string, camel: string) => src[snake] ?? raw[camel] ?? raw[snake]

  const tagsRaw = get('tags', 'tags')
  const tags = tagsRaw
    ? typeof tagsRaw === 'string'
      ? (() => {
          try {
            return JSON.parse(tagsRaw)
          } catch {
            return []
          }
        })()
      : tagsRaw
    : []
  const loyaltyPoints = Number(src.loyalty_points) || 0
  const lastPurchaseAt = src.last_purchase_at ? toISO(src.last_purchase_at) : null

  return {
    id: src.id,
    tenantId: get('business_id', 'businessId'),
    businessId: get('business_id', 'businessId'),
    name: get('name', 'name'),
    phone: get('phone', 'phone'),
    email: get('email', 'email'),
    address: get('address', 'address'),
    tags,
    notes: get('notes', 'notes'),
    loyaltyPoints,
    totalSpend: get('total_spend', 'totalSpend') ?? '0',
    lastPurchaseAt,
    createdAt: toISO(get('created_at', 'createdAt')),
    updatedAt: toISO(get('updated_at', 'updatedAt')),
  }
}

export const useCustomers = () => {
  const { activeBusinessId } = (() => {
    try { return useBusinessContext() as any } catch { return { activeBusinessId: null } }
  })()
  const bid = activeBusinessId || ''

  const psCustomers = usePowerSyncEnabledQuery<any>(CUSTOMERS_SQL, [bid])
  const powerSyncActive = psCustomers.active

  const [isLoading, setIsLoading] = useState(true)
  useEffect(() => {
    setIsLoading(!powerSyncActive || psCustomers.isLoading)
  }, [powerSyncActive, psCustomers.isLoading])

  const customers = powerSyncActive ? psCustomers.rows.map(mapCustomer) : []

  return {
    data: customers,
    isLoading,
    isFetching: false,
    error: psCustomers.error ?? null,
    refetch: async () => {},
  }
}

export const useCustomersQuery = () => {
  const res: any = useCustomers()
  return {
    data: res.data,
    isLoading: res.isLoading,
    isFetching: res.isFetching,
    error: res.error,
    refetch: res.refetch,
  } as any
}

export const useCreateCustomer = () => {
  const queryClient = useQueryClient()
  const { activeBusinessId } = (() => {
    try { return useBusinessContext() as any } catch { return { activeBusinessId: null } }
  })()
  const bid = activeBusinessId || ''
  const db = usePowerSyncOrNull()

  return useMutation({
    mutationFn: async (data: CreateCustomerRequest) => {
      if (!bid) throw new Error('Select a business first')
      if (!db) throw new Error('PowerSync not ready')
      const id = randomUUID()
      const now = new Date().toISOString()

      await psWriteTransaction(db, async (tx) => {
        await psInsert(tx, 'customers', {
          id,
          business_id: bid,
          tenant_id: bid,
          name: data.name.trim(),
          phone: (data as any).phone?.trim() || null,
          email: (data as any).email?.trim() || null,
          address: (data as any).address?.trim() || null,
          tags: JSON.stringify((data as any).tags || []),
          notes: (data as any).notes || null,
          loyalty_points: 0,
          total_spend: '0',
          sync_version: 1,
          created_at: now,
          updated_at: now,
        })
      })
      queryClient.invalidateQueries({ queryKey: ['customers'] })
      return { id, name: data.name } as any
    },
  })
}

export const useUpdateCustomer = () => {
  const queryClient = useQueryClient()
  const db = usePowerSyncOrNull()
  return useMutation({
    mutationFn: async (data: Partial<CreateCustomerRequest> & { id: UUID }) => {
      if (!db) throw new Error('PowerSync not ready')
      const { id, ...payload } = data
      const patch: any = {}
      if ((payload as any).name) patch.name = (payload as any).name.trim()
      if ((payload as any).phone !== undefined)
        patch.phone = (payload as any).phone?.trim() || null
      if ((payload as any).email !== undefined)
        patch.email = (payload as any).email?.trim() || null
      if ((payload as any).address !== undefined)
        patch.address = (payload as any).address?.trim() || null
      if ((payload as any).tags !== undefined)
        patch.tags = JSON.stringify((payload as any).tags || [])
      if ((payload as any).notes !== undefined)
        patch.notes = (payload as any).notes || null

      await psWriteTransaction(db, async (tx) => {
        await psUpdate(tx, 'customers', id, patch)
      })
      queryClient.invalidateQueries({ queryKey: ['customers'] })
      return { id } as any
    },
  })
}