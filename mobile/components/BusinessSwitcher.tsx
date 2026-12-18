import React, { useState } from 'react'
import { ActivityIndicator, Alert, Pressable, Text, View } from 'react-native'
import { useRouter } from 'expo-router'
import { useQueryClient } from '@tanstack/react-query'
import NetInfo from '@react-native-community/netinfo'
import { usePowerSyncOrNull } from '@powersync/react'
import { Building2, Check, ChevronsUpDown, Plus } from 'lucide-react-native'
import { useBusinessContext } from '../contexts/BusinessContext'
import { useSubscription } from '../hooks/api/useSubscription'
import { businessLimit, canCreateBusiness } from '../lib/businessLimits'
import type { Business, Role } from '../lib/api-dtos'
import { waitForUploadsDrained } from '../sync/powersync/uploadGate'
import { PaywallModal } from './PaywallModal'
import { Button } from './ui/Button'
import { Sheet } from './ui/Sheet'

const ROLE_LABELS: Record<Role, string> = {
  OWNER: 'Owner',
  MANAGER: 'Manager',
  CASHIER: 'Cashier',
  VIEWER: 'Viewer',
}

function initials(name: string): string {
  return name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0] ?? '')
    .join('')
    .toUpperCase()
}

export function BusinessSwitcher() {
  const router = useRouter()
  const queryClient = useQueryClient()
  const db = usePowerSyncOrNull()
  const { subscription } = useSubscription()
  const {
    businesses,
    activeBusiness,
    activeBusinessId,
    activeRole,
    isLoading,
    refreshBusinesses,
    selectBusiness,
  } = useBusinessContext()

  const [open, setOpen] = useState(false)
  const [switchingId, setSwitchingId] = useState<string | null>(null)
  const [preparingAdd, setPreparingAdd] = useState(false)
  const [paywallOpen, setPaywallOpen] = useState(false)

  const planCode = subscription?.planCode
  const limit = businessLimit(planCode)
  const busy = switchingId !== null || preparingAdd

  const current =
    activeBusiness ?? businesses.find((item) => item.id === activeBusinessId) ?? null

  const roleFor = (business: Business): Role | null =>
    business.role ?? (business.id === activeBusinessId ? activeRole : null)

  const ensureSafeToSwitch = async (): Promise<boolean> => {
    try {
      const net = await NetInfo.fetch()
      if (!net.isConnected) {
        Alert.alert(
          'You are offline',
          'Connect to the internet to switch or add a business.',
        )
        return false
      }
      if (db) {
        const drained = await waitForUploadsDrained(db)
        if (!drained) {
          Alert.alert(
            'Still syncing',
            'Pending changes have not finished uploading. Check your connection and try again.',
          )
          return false
        }
      }
      return true
    } catch {
      Alert.alert('Could not check sync status', 'Try again in a moment.')
      return false
    }
  }

  const handleOpen = () => {
    setOpen(true)
    void refreshBusinesses({ silent: true }).catch(() => {})
  }

  const handleSwitch = async (business: Business) => {
    if (busy) return
    if (business.id === activeBusinessId) {
      setOpen(false)
      return
    }

    setSwitchingId(business.id)
    try {
      if (!(await ensureSafeToSwitch())) return
      await selectBusiness(business)
      queryClient.clear()
      setOpen(false)
      router.replace('/(tabs)')
    } catch (e: any) {
      Alert.alert(
        'Could not switch business',
        e?.friendlyMessage || e?.message || 'Try again.',
      )
    } finally {
      setSwitchingId(null)
    }
  }

  const handleAdd = async () => {
    if (busy) return
    if (!canCreateBusiness(planCode, businesses.length)) {
      setPaywallOpen(true)
      return
    }

    setPreparingAdd(true)
    try {
      if (!(await ensureSafeToSwitch())) return
      setOpen(false)
      router.push({ pathname: '/auth/business-setup', params: { add: '1' } })
    } finally {
      setPreparingAdd(false)
    }
  }

  return (
    <>
      <Pressable
        onPress={handleOpen}
        accessibilityRole='button'
        accessibilityLabel={`Switch business, currently ${current?.name ?? 'none selected'}`}
        className='mr-3 flex-row items-center gap-1.5 rounded-full bg-gray-100 px-2.5 py-1.5'
      >
        <Building2 size={14} color='#006B5F' />
        <Text
          numberOfLines={1}
          className='font-geist-bold text-xs font-bold text-gray-900'
          style={{ maxWidth: 110 }}
        >
          {current?.name ?? 'Select business'}
        </Text>
        <ChevronsUpDown size={12} color='#6B7280' />
      </Pressable>

      <Sheet
        visible={open}
        onClose={() => {
          if (!busy) setOpen(false)
        }}
        eyebrow='Workspace'
        title='Switch business'
        subtitle='Switching resyncs that business onto this device.'
        footer={
          <View className='gap-2'>
            <Button
              variant='secondary'
              onPress={handleAdd}
              loading={preparingAdd}
              disabled={switchingId !== null}
            >
              <View className='flex-row items-center gap-2'>
                <Plus size={16} color='#111827' />
                <Text className='font-geist-bold text-sm font-bold text-gray-900'>
                  Add business
                </Text>
              </View>
            </Button>
            <Text className='text-center font-sans text-xs text-gray-500'>
              {Number.isFinite(limit)
                ? `${businesses.length} of ${limit} business${limit === 1 ? '' : 'es'} used`
                : `${businesses.length} businesses`}
            </Text>
          </View>
        }
      >
        {isLoading && businesses.length === 0 ? (
          <View className='items-center py-8'>
            <ActivityIndicator color='#006B5F' />
          </View>
        ) : businesses.length === 0 ? (
          <View className='items-center gap-1 py-8'>
            <Text className='font-geist-bold text-sm font-bold text-gray-900'>
              No businesses yet
            </Text>
            <Text className='text-center font-sans text-xs text-gray-500'>
              Add your first business to start selling.
            </Text>
          </View>
        ) : (
          businesses.map((business) => {
            const isActive = business.id === activeBusinessId
            const role = roleFor(business)
            const isSwitching = switchingId === business.id
            return (
              <Pressable
                key={business.id}
                onPress={() => handleSwitch(business)}
                disabled={busy}
                accessibilityRole='button'
                accessibilityLabel={`Switch to ${business.name}${isActive ? ', current business' : ''}`}
                className={`flex-row items-center gap-3 rounded-2xl border px-4 py-3 ${
                  isActive
                    ? 'border-accent bg-accent-soft'
                    : 'border-gray-200 bg-white'
                } ${busy && !isSwitching ? 'opacity-60' : ''}`}
              >
                <View className='h-10 w-10 items-center justify-center rounded-2xl bg-gray-100'>
                  <Text className='font-geist-bold text-sm font-bold text-gray-700'>
                    {initials(business.name)}
                  </Text>
                </View>
                <View className='flex-1'>
                  <Text
                    numberOfLines={1}
                    className='font-geist-bold text-sm font-bold text-gray-900'
                  >
                    {business.name}
                  </Text>
                  <Text className='font-sans text-xs text-gray-500'>
                    {role ? ROLE_LABELS[role] : 'Member'}
                  </Text>
                </View>
                {isSwitching ? (
                  <ActivityIndicator color='#006B5F' />
                ) : isActive ? (
                  <Check size={18} color='#006B5F' />
                ) : null}
              </Pressable>
            )
          })
        )}
      </Sheet>

      <PaywallModal
        visible={paywallOpen}
        onClose={() => setPaywallOpen(false)}
        feature={`Your plan includes ${Number.isFinite(limit) ? limit : 1} business${limit === 1 ? '' : 'es'}. Upgrade to add more.`}
        onSuccess={() => setOpen(false)}
      />
    </>
  )
}
