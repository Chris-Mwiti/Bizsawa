import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../../lib/api'
import type {
  InitiatePaymentRequest,
  PaymentCommand,
  UUID,
} from '../../lib/api-dtos'
import { toDecimalString, toNumber } from '../../lib/api-dtos'
import { isPaymentTerminal } from '../../lib/payment-status'
import { useBusinessContext } from '../../contexts/BusinessContext'
import { toISO } from '../../lib/syncDates'
import {
  PAYMENT_COMMANDS_SQL,
  PAYMENT_COMMAND_BY_ID_SQL,
  usePowerSyncEnabledQuery,
} from './usePowerSyncReads'

export interface PaymentInitiationRequest {
  orderId?: UUID
  invoiceId?: UUID | null
  phone: string
  amount: number | string
  currency?: string
  accountReference?: string
}

export type PaymentInitiationResponse = PaymentCommand

function toInitiateRequest(
  data: PaymentInitiationRequest,
): InitiatePaymentRequest {
  return {
    type: 'stk_push',
    invoiceId: data.invoiceId || null,
    amount: toDecimalString(data.amount),
    currency: data.currency || 'KES',
    phone: data.phone,
    accountReference: data.accountReference || data.orderId,
    orderID: data.orderId,
    payload: data.orderId ? { orderId: data.orderId } : undefined,
  }
}

function mapRaw(raw: any): PaymentCommand {
  const src: any = raw?._raw ? raw._raw : raw
  const get = (snake: string, camel: string) => src[snake] ?? raw[camel] ?? raw[snake]
  return {
    id: raw.id || src.id,
    businessId: get('business_id', 'businessId'),
    invoiceId: get('invoice_id', 'invoiceId') || null,
    type: get('type', 'type') || 'stk_push',
    status: get('status', 'status') || 'pending',
    amount: get('amount', 'amount') || '0',
    currency: get('currency', 'currency') || 'KES',
    phone: get('phone', 'phone'),
    accountReference: get('account_reference', 'accountReference'),
    provider: get('provider', 'provider') || 'mpesa',
    createdAt: toISO(get('created_at', 'createdAt')),
    updatedAt: toISO(get('updated_at', 'updatedAt')),
    processedAt: get('processed_at', 'processedAt') ? toISO(get('processed_at', 'processedAt')) : null,
  } as any
}

// payment_commands are server-owned and read-only on the client. PowerSync
// streams provider status down; the REST endpoint remains the non-PowerSync
// fallback for native builds and older persisted sessions.
export const usePaymentCommands = () => {
  const { activeBusinessId } = (() => {
    try { return useBusinessContext() as any } catch { return { activeBusinessId: null } }
  })()
  const bid = activeBusinessId || ''
  const psCommands = usePowerSyncEnabledQuery<any>(PAYMENT_COMMANDS_SQL, [bid])
  const remote = useQuery({
    queryKey: ['paymentCommands', bid],
    queryFn: async () => {
      const res = await api.get<{ payments: PaymentCommand[] } | PaymentCommand[]>('/payments')
      const data: any = res.data
      const list = Array.isArray(data) ? data : data.payments || data.data || []
      return list as PaymentCommand[]
    },
    enabled: !!bid && !psCommands.active,
  })

  const paymentCommands = psCommands.active
    ? psCommands.rows.map(mapRaw)
    : ((remote.data as PaymentCommand[] | undefined) || [])

  return {
    paymentCommands,
    isLoading: psCommands.active
      ? psCommands.isLoading
      : remote.isLoading && paymentCommands.length === 0,
    error: psCommands.active ? psCommands.error : remote.error,
    refetch: psCommands.active ? async () => {} : remote.refetch,
  }
}

export const useInitiatePayment = () => {
  const queryClient = useQueryClient()
  const { activeBusinessId } = (() => {
    try { return useBusinessContext() as any } catch { return { activeBusinessId: null } }
  })()
  const bid = activeBusinessId || ''
  return useMutation({
    mutationFn: async (data: PaymentInitiationRequest) => {
      if (!bid) throw new Error('Select a business first')
      if (!data.orderId) throw new Error('orderId required for payment')
      if (!data.phone) throw new Error('Phone required for M-Pesa')
      const amountStr = toDecimalString(data.amount)
      if (toNumber(amountStr) <= 0) throw new Error('Amount must be positive')

      const { generateIdempotencyKey, clearIdempotencyKey, OperationId } =
        await import('../../lib/idempotency')
      const operationId = OperationId.initiatePayment(data.orderId, amountStr)
      const idempotencyKey = await generateIdempotencyKey(operationId)

      const response = await api.post<PaymentCommand>(
        '/payments',
        toInitiateRequest(data),
        { headers: { 'X-Idempotency-Key': idempotencyKey } },
      )
      await clearIdempotencyKey(operationId)
      queryClient.invalidateQueries({ queryKey: ['paymentCommands'] })
      queryClient.invalidateQueries({ queryKey: ['paymentStatus'] })
      return response.data
    },
  })
}

export const usePaymentStatus = (
  paymentId: UUID | number | undefined,
  enabled = false,
) => {
  const normalizedId =
    typeof paymentId === 'number' ? String(paymentId) : paymentId
  const shouldRun = enabled && !!normalizedId
  const psPayment = usePowerSyncEnabledQuery<any>(
    PAYMENT_COMMAND_BY_ID_SQL,
    [normalizedId || ''],
  )
  const remote = useQuery({
    queryKey: ['paymentStatus', normalizedId],
    queryFn: async () => {
      const response = await api.get<PaymentCommand>(
        `/payments/${normalizedId}`,
      )
      return response.data
    },
    enabled: shouldRun,
    refetchInterval: (query) => {
      // Keep polling while the STK prompt may still resolve (pending /
      // processing / unknown). Stop on every terminal outcome — succeeded,
      // failed, cancelled, expired — so a mid-processing cancel flips the UI
      // to "failed" via the Daraja callback instead of spinning forever.
      const status = query.state.data?.status
      if (status && isPaymentTerminal(status)) return false
      return 3000
    },
  })

  const localPayment =
    psPayment.active && psPayment.rows[0] ? mapRaw(psPayment.rows[0]) : null
  const data = pickNewerPayment(remote.data, localPayment)

  if (!psPayment.active) return { ...remote, data } as any

  return {
    ...remote,
    data,
    isLoading: remote.isLoading && !data,
    error: remote.error,
  } as any
}

function pickNewerPayment(
  remote: PaymentCommand | undefined,
  local: PaymentCommand | null,
): PaymentCommand | undefined {
  if (!remote) return local || undefined
  if (!local) return remote
  const remoteAt = Date.parse(remote.updatedAt || remote.createdAt || '')
  const localAt = Date.parse(local.updatedAt || local.createdAt || '')
  if (!Number.isFinite(remoteAt)) return local
  if (!Number.isFinite(localAt)) return remote
  return localAt > remoteAt ? local : remote
}

/** Mark a stuck pending/processing payment as failed (user gave up waiting). */
export const useCancelPayment = () => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (paymentId: string) => {
      const res = await api.post<PaymentCommand>(`/payments/${paymentId}/cancel`)
      return res.data
    },
    onSuccess: (_data, paymentId) => {
      queryClient.invalidateQueries({ queryKey: ['paymentStatus', String(paymentId)] })
      queryClient.invalidateQueries({ queryKey: ['paymentCommands'] })
    },
  })
}

/** Ask Daraja for a processing payment's outcome (STK query, async via callback). */
export const useCheckPayment = () => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (paymentId: string) => {
      const res = await api.post(`/payments/${paymentId}/check`)
      return res.data
    },
    onSuccess: (_data, paymentId) => {
      queryClient.invalidateQueries({ queryKey: ['paymentStatus', String(paymentId)] })
    },
  })
}
