import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState, useEffect } from 'react'
import { usePowerSyncOrNull } from '@powersync/react'
import { toDecimalString, toNumber } from '../../lib/api-dtos'
import { toISO } from '../../lib/syncDates'
import { randomUUID } from 'expo-crypto'
import {
  psDelete,
  psInsert,
  psWriteTransaction,
} from '../../sync/powersync'
import { EXPENSES_SQL, usePowerSyncEnabledQuery } from './usePowerSyncReads'
import { useBusinessContext } from '../../contexts/BusinessContext'

export type UUID = string

export interface Expense {
  id: string
  businessId: string
  category: string
  description?: string
  vendor?: string
  amount: string
  taxAmount: string
  isRecurring: boolean
  recurringInterval?: string
  spentAt: string
  createdAt: string
  updatedAt: string
  type: string
  frequency?: string
  _status?: any
  _changed?: any
}
export interface CreateExpenseInput {
  type?: string
  category?: string
  description?: string
  vendor?: string
  amount: number | string
  taxAmount?: number | string
  isRecurring?: boolean
  frequency?: string
  recurringInterval?: string
  spentAt?: string | null
  nextDueDate?: string
}
export type UpdateExpenseInput = Partial<CreateExpenseInput>

function mapRaw(raw: any): Expense {
  return {
    id: raw.id,
    businessId: raw.business_id,
    category: raw.category,
    description: raw.description,
    vendor: raw.vendor,
    amount: raw.amount,
    taxAmount: raw.tax_amount,
    isRecurring: !!raw.is_recurring,
    recurringInterval: raw.recurring_interval,
    spentAt: toISO(raw.spent_at ?? raw.spentAt),
    createdAt: toISO(raw.created_at ?? raw.createdAt),
    updatedAt: toISO(raw.updated_at ?? raw.updatedAt),
    type: raw.category,
    frequency: raw.recurring_interval,
    _status: raw._raw?._status ?? raw._status,
    _changed: raw._raw?._changed ?? raw._changed,
  } as Expense
}

export const useExpenses = () => {
  const queryClient = useQueryClient()
  const { activeBusinessId } = (() => {
    try { return useBusinessContext() as any } catch { return { activeBusinessId: null } }
  })()
  const bid = activeBusinessId || ''

  const psExpenses = usePowerSyncEnabledQuery<any>(EXPENSES_SQL, [bid])
  const powerSyncActive = psExpenses.active

  const [isLoading, setIsLoading] = useState(true)
  useEffect(() => {
    setIsLoading(!powerSyncActive || psExpenses.isLoading)
  }, [powerSyncActive, psExpenses.isLoading])

  const expenses = powerSyncActive ? psExpenses.rows.map(mapRaw) : []
  const db = usePowerSyncOrNull()

  const createExpense = useMutation({
    mutationFn: async (data: CreateExpenseInput) => {
      if (!data || typeof data !== 'object') throw new Error('Expense data is required')
      if (!db) throw new Error('PowerSync not ready')
      const category = (data?.category || data?.type || '').trim()
      if (!category) throw new Error('Category required')
      const id = randomUUID()
      const spentAtIso = data.spentAt ? new Date(data.spentAt).toISOString() : new Date().toISOString()
      const now = new Date().toISOString()

      await psWriteTransaction(db, async (tx) => {
        await psInsert(tx, 'expenses', {
          id,
          business_id: bid,
          tenant_id: bid,
          category,
          description: data.description?.trim() || null,
          vendor: data.vendor?.trim() || null,
          amount: toDecimalString(data.amount),
          tax_amount: toDecimalString(data.taxAmount ?? 0),
          is_recurring: !!data.isRecurring,
          recurring_interval: data.recurringInterval || data.frequency || null,
          spent_at: spentAtIso,
          created_by: bid,
          sync_version: 1,
          created_at: now,
          updated_at: now,
        })
      })
      queryClient.invalidateQueries({ queryKey: ['expenses'] })
      queryClient.invalidateQueries({ queryKey: ['analytics'] })
      return { id, category, amount: toDecimalString(data.amount) } as any
    },
  })

  const deleteExpense = useMutation({
    mutationFn: async (id: string) => {
      if (!db) throw new Error('PowerSync not ready')
      await psWriteTransaction(db, async (tx) => {
        await psDelete(tx, 'expenses', id)
      })
      queryClient.invalidateQueries({ queryKey: ['expenses'] })
      queryClient.invalidateQueries({ queryKey: ['analytics'] })
    },
  })

  return {
    expenses,
    totalExpenseAmount: expenses.reduce((s: number, e: any) => s + toNumber(e.amount), 0),
    isLoading,
    isFetching: false,
    error: psExpenses.error ?? null,
    refetch: async () => {},
    createExpense: createExpense.mutateAsync,
    isCreating: createExpense.isPending,
    updateExpense: async () => {
      throw new Error('Updating expenses is not supported by the backend contract.')
    },
    isUpdating: false,
    deleteExpense: deleteExpense.mutateAsync,
    isDeleting: deleteExpense.isPending,
  }
}