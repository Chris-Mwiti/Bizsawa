import NetInfo from '@react-native-community/netinfo'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { AUTH_STORAGE_KEYS } from '../lib/api'
import { getPowerSyncDatabase } from './powersync/database'

let _lastSyncDebug: any = null
let _isSyncing = false

export async function hasStoredSession(): Promise<boolean> {
  try {
    const [access, legacy, refresh] = await AsyncStorage.multiGet([
      AUTH_STORAGE_KEYS.accessToken,
      AUTH_STORAGE_KEYS.legacyToken,
      AUTH_STORAGE_KEYS.refreshToken,
    ])
    return Boolean(access?.[1] || legacy?.[1] || refresh?.[1])
  } catch {
    return false
  }
}

export async function resetLocalDatabase(): Promise<void> {
  try {
    const db: any = getPowerSyncDatabase()
    if (typeof db.disconnectAndClear === 'function') {
      await db.disconnectAndClear()
    }
  } catch (e) {
    console.warn('[Sync] resetLocalDatabase failed', (e as any)?.message)
  }
}

export async function getPendingChangesCount(): Promise<number> {
  try {
    const db: any = getPowerSyncDatabase()
    const stats = await db.getUploadQueueStats?.()
    return Number(stats?.count ?? 0)
  } catch {
    return 0
  }
}

export async function getPendingChangesDebug(): Promise<{
  total: number
  perTable: Record<string, { created: number; updated: number; deleted: number }>
}> {
  const total = await getPendingChangesCount()
  return {
    total,
    perTable: { power_sync_uploads: { created: total, updated: 0, deleted: 0 } },
  }
}

export async function getConflictsCount(): Promise<number> {
  try {
    const db = getPowerSyncDatabase()
    const rows: any[] = await db.getAll(
      `SELECT COUNT(*) AS cnt FROM conflicts WHERE (resolution IS NULL OR resolution = '')`,
      [],
    )
    return Number(rows?.[0]?.cnt ?? 0)
  } catch {
    return 0
  }
}

export async function debugSyncState(): Promise<any> {
  const net = await NetInfo.fetch().catch(
    () => ({ isConnected: null, type: 'unknown' } as any),
  )
  const pending = await getPendingChangesDebug().catch(() => ({
    total: -1,
    perTable: {},
  }))
  const info = {
    net: { isConnected: (net as any).isConnected, type: (net as any).type },
    pending,
    lastSyncDebug: _lastSyncDebug,
    isSyncing: _isSyncing,
    engine: 'powersync',
  }
  console.log('[Sync] debugSyncState', JSON.stringify(info, null, 2))
  return info
}

export async function pushPendingOnly(): Promise<any> {
  // PowerSync uploads automatically; nothing to flush manually.
  return { uploaded: 0, engine: 'powersync' }
}

export async function refreshFromRemote(): Promise<void> {
  // PowerSync pulls automatically; no manual pull needed.
}

export function getLastSyncDebug() {
  return _lastSyncDebug
}

export async function syncNow(_options?: { force?: boolean }): Promise<void> {
  _isSyncing = true
  try {
    _lastSyncDebug = { at: Date.now(), engine: 'powersync' }
  } finally {
    _isSyncing = false
  }
}

export function startSyncEngine() {
  return () => {}
}

export async function getLocalConflicts(): Promise<any[]> {
  try {
    const db = getPowerSyncDatabase()
    const rows: any[] = await db.getAll(
      `SELECT id, table_name, record_id, client_payload, server_payload, client_version, server_version, client_device_id, server_device_id, created_at
       FROM conflicts
       WHERE (resolution IS NULL OR resolution = '')
       ORDER BY created_at DESC`,
      [],
    )
    return rows.map((r: any) => ({
      id: r.id,
      table_name: r.table_name,
      record_id: r.record_id,
      client_payload: (() => {
        try {
          return JSON.parse(r.client_payload)
        } catch {
          return r.client_payload
        }
      })(),
      server_payload: (() => {
        try {
          return JSON.parse(r.server_payload)
        } catch {
          return r.server_payload
        }
      })(),
      client_version: r.client_version,
      server_version: r.server_version,
      client_device_id: r.client_device_id,
      server_device_id: r.server_device_id,
      created_at: r.created_at,
    }))
  } catch {
    return []
  }
}

export async function deleteLocalConflict(
  conflictId: string,
  tableName?: string,
  recordId?: string,
): Promise<void> {
  try {
    const db = getPowerSyncDatabase()
    await db.writeTransaction(async (tx) => {
      if (tableName && recordId) {
        await tx.execute(
          `DELETE FROM conflicts WHERE table_name = ? AND record_id = ?`,
          [tableName, recordId],
        )
      } else {
        await tx.execute(`DELETE FROM conflicts WHERE id = ?`, [conflictId])
      }
    })
  } catch (e) {
    console.warn(
      '[Sync] deleteLocalConflict failed',
      conflictId,
      tableName,
      recordId,
      (e as any)?.message,
    )
  }
}

export async function resolveConflictLocally(
  conflict: {
    id: string
    table_name: string
    record_id: string
    client_payload: any
    server_payload: any
    client_version: number
    server_version: number
  },
  resolution: 'kept_client' | 'kept_server',
): Promise<void> {
  const table = conflict.table_name
  const recordId = conflict.record_id
  try {
    const db = getPowerSyncDatabase()
    const now = new Date().toISOString()
    await db.writeTransaction(async (tx) => {
      await tx.execute(
        `UPDATE conflicts SET resolution = ?, resolved_at = ? WHERE id = ?`,
        [resolution, now, conflict.id],
      )
      if (table && recordId) {
        await tx.execute(
          `DELETE FROM conflicts WHERE table_name = ? AND record_id = ? AND (resolution IS NULL OR resolution = '')`,
          [table, recordId],
        )
      }
    })
  } catch (e) {
    console.warn(
      '[Sync] resolveConflictLocally failed',
      table,
      recordId,
      (e as any)?.message,
    )
    await deleteLocalConflict(conflict.id).catch(() => {})
  }
}

export async function manualSync(): Promise<void> {
  const s = await NetInfo.fetch()
  if (!s.isConnected)
    throw new Error('Offline — changes queued locally (pending)')
  return syncNow()
}