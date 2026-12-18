import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  ReactNode,
} from 'react'
import AsyncStorage from '@react-native-async-storage/async-storage'
import NetInfo from '@react-native-community/netinfo'
import { useQueryClient } from '@tanstack/react-query'
import { api, AUTH_STORAGE_KEYS, primeAuthCache } from '../lib/api'
import { perf } from '../lib/perf'
import type {
  Business,
  BusinessMember,
  CreateBusinessRequest,
  Role,
  UUID,
} from '../lib/api-dtos'
import { useAuth } from './AuthContext'
import { randomUUID } from 'expo-crypto'
import { canRole } from '../lib/permissions'

interface BusinessContextType {
  businesses: Business[]
  activeBusiness: Business | null
  activeBusinessId: UUID | null
  activeRole: Role | null
  isLoading: boolean
  refreshBusinesses: (options?: { silent?: boolean }) => Promise<void>
  createBusiness: (data: CreateBusinessRequest) => Promise<Business>
  updateBusiness: (
    businessId: UUID,
    data: Partial<CreateBusinessRequest>,
  ) => Promise<Business>
  selectBusiness: (business: Business) => Promise<void>
  can: (
    resource: string,
    action: 'read' | 'write' | 'delete' | 'configure' | 'generate',
  ) => boolean
}

const BusinessContext = createContext<BusinessContextType | undefined>(
  undefined,
)

export function useBusinessContext() {
  const context = useContext(BusinessContext)
  if (!context)
    throw new Error('useBusinessContext must be used within a BusinessProvider')
  return context
}

export function BusinessProvider({ children }: { children: ReactNode }) {
  const { isAuthenticated, userId, setSelectedBusinessAuth } = useAuth()
  const queryClient = useQueryClient()
  const [businesses, setBusinesses] = useState<Business[]>([])
  const [activeBusiness, setActiveBusiness] = useState<Business | null>(null)
  const [activeRole, setActiveRole] = useState<Role | null>(null)
  const [isLoading, setIsLoading] = useState(false)

  const resolveRole = async (businessId: UUID): Promise<Role | null> => {
    if (!userId) return null
    try {
      const response = await api.get<{ members: BusinessMember[] }>(
        `/businesses/${businessId}/members`,
      )
      const current = response.data.members.find(
        (member) => member.userId === userId && member.isActive,
      )
      return current?.role ?? null
    } catch {
      return null
    }
  }

  const selectBusiness = async (business: Business) => {
    // Persisting the selection and resolving the role are independent — the
    // role is re-persisted once known. Previously resolveRole (a WAN round
    // trip) blocked the persist + state update serially on every cold start.
    const [, role] = await Promise.all([
      setSelectedBusinessAuth(business),
      resolveRole(business.id),
    ])
    if (role) {
      try {
        await AsyncStorage.setItem(AUTH_STORAGE_KEYS.role, role)
      } catch {}
    }
    setActiveBusiness(business)
    setActiveRole(role)
  }

  // Offline-first hydration: load last selected business from AsyncStorage so
  // activeBusinessId is available immediately when offline (before API succeeds).
  // Without this, useProducts/useCustomers etc. filter by business_id='' and
  // offline-created rows (with real business_id) are invisible → user thinks entry not captured.
  const hydrateFromStorage = async (): Promise<Business | null> => {
    try {
      const [savedId, savedStr, savedRole] = await Promise.all([
        AsyncStorage.getItem(AUTH_STORAGE_KEYS.businessId),
        AsyncStorage.getItem(AUTH_STORAGE_KEYS.business),
        AsyncStorage.getItem(AUTH_STORAGE_KEYS.role),
      ])
      if (savedStr) {
        const parsed = JSON.parse(savedStr) as Business
        // Ensure id matches savedId if present
        // @todo-fix: This might present as a bottleneck in the future while doing hotswapping of businesses
        const biz = parsed.id === savedId ? parsed : { ...parsed, id: savedId || parsed.id } as Business
        setActiveBusiness(biz)
        setBusinesses((prev) => (prev.length ? prev : [biz]))
        if (savedRole) setActiveRole(savedRole as Role)
        else if (biz.id) resolveRole(biz.id).then(setActiveRole).catch(() => {})
        // Re-persist the hydrated selection. Without this the auth context and the
        // persisted businessId can drift apart after a cold start, and any code that
        // relies on the stored selection (e.g. the X-Business-ID interceptor) sees no
        // tenant even though the user has one.
        if (biz.id) {
          await setSelectedBusinessAuth(biz, savedRole as Role | null)
        }
        return biz
      }
      if (savedId) {
        // business object missing but id exists — create minimal stub so queries have bid
        const stub = { id: savedId, name: 'Business' } as unknown as Business
        setActiveBusiness(stub)
        await setSelectedBusinessAuth(stub, savedRole as Role | null)
        // try to enrich from businesses list later
        return stub
      }
    } catch {}
    return null
  }

  const refreshBusinesses = async (options?: { silent?: boolean }) => {
    if (!isAuthenticated) return
    const span = perf.start('startup.business.refresh', { phase: 'startup' })
    let outcome = 'ok'
    if (!options?.silent) setIsLoading(true)
    try {
      // The list fetch and the stored-selection read are independent.
      const [response, savedBusinessId] = await Promise.all([
        api.get<{ businesses: Business[] }>('/businesses'),
        AsyncStorage.getItem(AUTH_STORAGE_KEYS.businessId),
      ])
      const items = response.data.businesses || []
      setBusinesses(items)

      const selected =
        items.find((business) => business.id === savedBusinessId) ||
        items[0] ||
        null
      if (selected) await selectBusiness(selected)
      else {
        // No server business but we have a local pending one — keep hydrated
        await hydrateFromStorage()
      }
    } catch (e) {
      // Offline or API failure — fallback to local storage so offline writes are visible
      const hydrated = await hydrateFromStorage()
      if (!hydrated) {
        console.warn('[BusinessContext] refreshBusinesses failed offline and no local business found', (e as any)?.message)
      }
      outcome = 'offline-fallback'
    } finally {
      span.end({ outcome })
      if (!options?.silent) setIsLoading(false)
    }
  }

  const createBusiness = async (data: CreateBusinessRequest) => {
    // Offline queue: if offline, store pending and return optimistic
    const net = await NetInfo.fetch()
    if (!net.isConnected) {
      // Use a real UUID for the optimistic business. A `pending_<timestamp>` id would be
      // persisted as businessId and then sent as X-Business-ID, which the tenant
      // middleware rejects because it only accepts parseable UUIDs — poisoning every
      // tenant-scoped request until the business is created for real.
      const pendingId = randomUUID()
      const pending = {
        ...data,
        _pendingId: pendingId,
        _offlinePending: true,
      }
      await AsyncStorage.setItem(
        'bizsawa_pending_business',
        JSON.stringify(pending),
      )
      // Create optimistic local business for UX
      const optimistic: Business = {
        id: pending._pendingId,
        tenantId: pending._pendingId,
        ownerId: userId || pending._pendingId,
        role: 'OWNER',
        name: data.name,
        slug:
          (data.slug as string) || data.name.toLowerCase().replace(/\s+/g, '-'),
        currency: (data.currency as string) || 'KES',
        timezone: (data.timezone as string) || 'Africa/Nairobi',
        taxPin: (data as any).taxPin,
        phone: (data as any).phone,
        email: (data as any).email,
        address: (data as any).address,
        mpesaPaymentType: (data as any).mpesaPaymentType as any,
        mpesaShortcodeConfigured: false,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      } as any
      setBusinesses((prev) => [optimistic, ...prev])
      await selectBusiness(optimistic)
      queryClient.clear()
      return optimistic
    }

    // Clear any stale cached businessId before creating, so the request
    // interceptor doesn't send a phantom X-Business-ID to the create endpoint
    // (which expects no business context for a brand-new business).
    await AsyncStorage.removeItem(AUTH_STORAGE_KEYS.businessId)
    primeAuthCache({ businessId: null })
    const response = await api.post<Business>('/businesses', data)
    const business: Business = {
      ...response.data,
      role: response.data.role ?? 'OWNER',
    }
    setBusinesses((prev) => [
      business,
      ...prev.filter((item) => item.id !== business.id),
    ])
    await selectBusiness(business)
    queryClient.clear()
    await AsyncStorage.removeItem('bizsawa_pending_business')
    return business
  }

  const updateBusiness = async (
    businessId: UUID,
    data: Partial<CreateBusinessRequest>,
  ) => {
    const net = await NetInfo.fetch()
    if (!net.isConnected) {
      // Queue update offline
      const pendingUpdates = JSON.parse(
        (await AsyncStorage.getItem('bizsawa_pending_business_updates')) ||
          '[]',
      )
      pendingUpdates.push({ businessId, data, at: Date.now() })
      await AsyncStorage.setItem(
        'bizsawa_pending_business_updates',
        JSON.stringify(pendingUpdates),
      )
      // Optimistic update
      setBusinesses((prev) =>
        prev.map((b) =>
          b.id === businessId ? ({ ...b, ...data } as Business) : b,
        ),
      )
      if (activeBusiness?.id === businessId) {
        const updated = { ...activeBusiness, ...data } as Business
        setActiveBusiness(updated)
        await AsyncStorage.setItem(
          AUTH_STORAGE_KEYS.business,
          JSON.stringify(updated),
        )
      }
      return activeBusiness as Business
    }

    const response = await api.put<Business>(`/businesses/${businessId}`, data)
    const business = response.data
    setBusinesses((prev) =>
      prev.map((b) => (b.id === businessId ? business : b)),
    )
    if (activeBusiness?.id === businessId) {
      setActiveBusiness(business)
      await AsyncStorage.setItem(
        AUTH_STORAGE_KEYS.business,
        JSON.stringify(business),
      )
    }
    return business
  }

  // Flush pending business creation when coming back online
  useEffect(() => {
    const unsub = NetInfo.addEventListener(async (s) => {
      if (s.isConnected) {
        const pendingRaw = await AsyncStorage.getItem(
          'bizsawa_pending_business',
        )
        if (pendingRaw) {
          try {
            const pending = JSON.parse(pendingRaw)
            const { _pendingId, _offlinePending, ...data } = pending
            const res = await api.post<Business>('/businesses', data)
            const created: Business = { ...res.data, role: res.data.role ?? 'OWNER' }
            await AsyncStorage.removeItem('bizsawa_pending_business')
            setBusinesses((prev) => [
              created,
              ...prev.filter((b) => b.id !== _pendingId),
            ])
            await selectBusiness(created)
            queryClient.clear()
          } catch {}
        }
        const updatesRaw = await AsyncStorage.getItem(
          'bizsawa_pending_business_updates',
        )
        if (updatesRaw) {
          try {
            const updates: any[] = JSON.parse(updatesRaw)
            for (const u of updates) {
              await api.put(`/businesses/${u.businessId}`, u.data)
            }
            await AsyncStorage.removeItem('bizsawa_pending_business_updates')
            void refreshBusinesses()
          } catch {}
        }
      }
    })
    return () => unsub()
  }, [])

  useEffect(() => {
    if (isAuthenticated) {
      // Hydrate immediately from storage so offline observers have correct bid
      void hydrateFromStorage().then(() => void refreshBusinesses())
    } else {
      setBusinesses([])
      setActiveBusiness(null)
      setActiveRole(null)
    }
  }, [isAuthenticated, userId])

  const value = useMemo<BusinessContextType>(
    () => ({
      businesses,
      activeBusiness,
      activeBusinessId: activeBusiness?.id ?? null,
      activeRole,
      isLoading,
      refreshBusinesses,
      createBusiness,
      updateBusiness,
      selectBusiness,
      can: (resource, action) => canRole(activeRole, resource, action),
    }),
    [businesses, activeBusiness, activeRole, isLoading],
  )

  return (
    <BusinessContext.Provider value={value}>
      {children}
    </BusinessContext.Provider>
  )
}
