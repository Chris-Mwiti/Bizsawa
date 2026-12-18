import type {
  CommonPowerSyncDatabase,
  PowerSyncBackendConnector,
  PowerSyncCredentials,
} from '@powersync/common'
import { api } from '../../lib/api'
import { extractRejectedIds } from '../pushResult'
import {
  getPowerSyncUrlOverride,
  normalizePowerSyncUrlForWeb,
} from './config'
import { buildPushRequest } from './pushRequest'

interface PowerSyncTokenResponse {
  token: string
  expires_at?: string
  powersync_url: string
}

interface PushResponse {
  applied?: Record<string, string[]>
  conflicts?: any[]
  errors?: Record<string, string[]>
  rejected?: Record<string, string[]>
  lww_applied?: Record<string, string[]>
}

let uploading = false

export class ApiPowerSyncConnector implements PowerSyncBackendConnector {
  async fetchCredentials(): Promise<PowerSyncCredentials | null> {
    const response = await api.post<PowerSyncTokenResponse>('/powersync/token')
    const endpoint =
      getPowerSyncUrlOverride() ||
      normalizePowerSyncUrlForWeb(response.data.powersync_url?.replace(/\/$/, ''))

    if (!endpoint || !response.data.token) {
      throw new Error('PowerSync credentials unavailable')
    }

    return {
      endpoint,
      token: response.data.token,
      expiresAt: response.data.expires_at
        ? new Date(response.data.expires_at)
        : undefined,
    }
  }

  async uploadData(database: CommonPowerSyncDatabase): Promise<void> {
    if (uploading) return
    uploading = true
    try {
      const deviceId = await database.getClientId()
      while (true) {
        const tx = await database.getNextCrudTransaction()
        if (!tx) break
        const push = await buildPushRequest(database, tx.crud, deviceId)
        const response = await api.post<PushResponse>('/sync/push', push)
        const body = response.data ?? {}
        if (body.conflicts?.length) {
          console.warn('[PowerSync] upload conflicts', body.conflicts)
          await recordPowerSyncConflicts(database, body.conflicts, deviceId)
        }
        const rejected = extractRejectedIds(body)
        if (rejected) {
          // The server refused these records. Do NOT complete the transaction:
          // completing it discards the CRUD entries, so the local rows are then
          // dropped by the next sync checkpoint (data loss). Throwing keeps the
          // batch queued so PowerSync retries it.
          console.warn('[PowerSync] upload rejected', rejected)
          throw new Error(
            `PowerSync upload rejected: ${JSON.stringify(rejected)}`,
          )
        }
        if (body.errors) {
          console.warn('[PowerSync] upload errors', body.errors)
        }
        await tx.complete()
      }
    } finally {
      uploading = false
    }
  }
}

async function recordPowerSyncConflicts(
  database: CommonPowerSyncDatabase,
  conflicts: any[],
  deviceId: string
): Promise<void> {
  try {
    await database.writeTransaction(async (tx) => {
      const now = new Date().toISOString()
      for (const conflict of conflicts) {
        const table = String(conflict.table_name || conflict.Table || '')
        const recordId = String(conflict.record_id || conflict.RecordID || conflict.id || conflict.ID || '')
        if (!table || !recordId) continue
        const id = `${table}:${recordId}`
        const clientPayload =
          conflict.client_payload ?? conflict.ClientPayload ?? null
        const serverPayload =
          conflict.server_payload ?? conflict.ServerPayload ?? null
        await tx.execute(
          `INSERT INTO conflicts (id, table_name, record_id, client_payload, server_payload, client_version, server_version, client_device_id, server_device_id, resolution, resolved_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             client_payload=excluded.client_payload,
             server_payload=excluded.server_payload,
             client_version=excluded.client_version,
             server_version=excluded.server_version,
             client_device_id=excluded.client_device_id,
             server_device_id=excluded.server_device_id,
             resolution=NULL,
             resolved_at=NULL,
             created_at=excluded.created_at`,
          [
            id,
            table,
            recordId,
            clientPayload == null ? null : JSON.stringify(clientPayload),
            serverPayload == null ? null : JSON.stringify(serverPayload),
            Number(conflict.client_version ?? conflict.ClientVersion ?? 0),
            Number(conflict.server_version ?? conflict.ServerVersion ?? 0),
            String(conflict.client_device_id ?? conflict.ClientDeviceID ?? deviceId ?? null),
            String(conflict.server_device_id ?? conflict.ServerDeviceID ?? null),
            null,
            null,
            conflict.created_at ?? conflict.CreatedAt ?? now,
          ]
        )
      }
    })
  } catch (e) {
    console.warn('[PowerSync] recordPowerSyncConflicts failed', (e as any)?.message)
  }
}
