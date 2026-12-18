import type { CrudEntry } from '@powersync/common'

export interface TableChanges {
  created: any[]
  updated: any[]
  deleted: string[]
}

export interface PushRequest {
  changes: Record<string, TableChanges>
  device_id: string
}

interface VersionLookup {
  get: <T = any>(sql: string, params?: any[]) => Promise<T | null>
}

/**
 * Build the POST /sync/push body from a PowerSync CRUD transaction.
 *
 * PowerSync PATCH opData contains only the columns that changed, so
 * sync_version is normally absent. Inject the local (last pulled) version so
 * the backend can tell a current edit from a stale one made on another device.
 */
export async function buildPushRequest(
  database: VersionLookup,
  crud: CrudEntry[],
  deviceId: string
): Promise<PushRequest> {
  const changes: Record<string, TableChanges> = {}
  for (const entry of crud) {
    let bucket = changes[entry.table]
    if (!bucket) {
      bucket = { created: [], updated: [], deleted: [] }
      changes[entry.table] = bucket
    }
    if (entry.op === 'PUT') {
      bucket.created.push({ ...(entry.opData ?? {}), id: entry.id })
    } else if (entry.op === 'PATCH') {
      const payload: Record<string, any> = {
        id: entry.id,
        ...(entry.opData ?? {}),
      }
      if (payload.sync_version == null) {
        try {
          const row = await database.get<{ sync_version?: number }>(
            `SELECT sync_version FROM ${entry.table} WHERE id = ?`,
            [entry.id]
          )
          if (row?.sync_version != null) payload.sync_version = row.sync_version
        } catch {
          // Row/table may already be gone locally; let the server fall back.
        }
      }
      bucket.updated.push(payload)
    } else if (entry.op === 'DELETE') {
      bucket.deleted.push(entry.id)
    }
  }
  return { changes, device_id: deviceId }
}
