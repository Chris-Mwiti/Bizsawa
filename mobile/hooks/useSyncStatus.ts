import {
  usePowerSyncEnabledQuery,
  CONFLICTS_ALL_SQL,
  CONFLICTS_BY_RECORD_SQL,
} from './api/usePowerSyncReads'
import { isPowerSyncEnabledForPlatform } from '../sync/powersync/config'

export type SyncStatus = 'synced' | 'pending' | 'conflict' | 'failed'

function hasUnresolved(rows: any[]): boolean {
  return rows.some((r: any) => r.resolution == null || r.resolution === '')
}

// PowerSync owns writes: local changes apply immediately and upload as a CRUD
// transaction. Per-record "pending" is therefore not stored as Watermelon
// _status; the only client-visible disagreement is an explicit upload conflict
// recorded from POST /sync/push. Returns 'conflict' when an unresolved
// conflict exists for this table/record, otherwise 'synced'.
export function useSyncStatus(table: string, recordId: string): SyncStatus {
  const psEnabled = isPowerSyncEnabledForPlatform()
  const conflicts = usePowerSyncEnabledQuery<any>(CONFLICTS_BY_RECORD_SQL, [
    table,
    recordId,
  ])
  if (psEnabled && conflicts.active && hasUnresolved(conflicts.rows)) {
    return 'conflict'
  }
  return 'synced'
}

// Reactive count of unresolved conflicts for banners/recovery actions.
export function useHasConflicts(): boolean {
  const psEnabled = isPowerSyncEnabledForPlatform()
  const conflicts = usePowerSyncEnabledQuery<any>(CONFLICTS_ALL_SQL, [])
  return psEnabled && conflicts.active && hasUnresolved(conflicts.rows)
}
