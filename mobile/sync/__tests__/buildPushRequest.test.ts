import { describe, expect, it } from 'vitest'
import { buildPushRequest } from '../powersync/pushRequest'

function lookup(rows: Record<string, any>) {
  return {
    get: async (sql: string, _params?: any[]) => {
      const table = sql.match(/FROM\s+(\w+)/i)?.[1]
      return table ? (rows[table] ?? null) : null
    },
  }
}

describe('buildPushRequest', () => {
  it('injects the local sync_version into PATCH entries', async () => {
    const crud = [
      { id: 'p1', table: 'products', op: 'PATCH', opData: { price: 350 } },
    ] as any

    const req = await buildPushRequest(
      lookup({ products: { sync_version: 7 } }),
      crud,
      'dev-a'
    )

    expect(req.changes.products.updated[0]).toEqual({
      id: 'p1',
      price: 350,
      sync_version: 7,
    })
    expect(req.device_id).toBe('dev-a')
  })

  it('keeps a sync_version already present in opData', async () => {
    const crud = [
      {
        id: 'p1',
        table: 'products',
        op: 'PATCH',
        opData: { price: 350, sync_version: 2 },
      },
    ] as any

    const req = await buildPushRequest(
      lookup({ products: { sync_version: 7 } }),
      crud,
      'dev-a'
    )

    expect(req.changes.products.updated[0].sync_version).toBe(2)
  })

  it('omits sync_version when the local row lookup fails', async () => {
    const crud = [
      { id: 'p1', table: 'products', op: 'PATCH', opData: { price: 350 } },
    ] as any

    const req = await buildPushRequest(
      {
        get: async () => {
          throw new Error('missing')
        },
      },
      crud,
      'dev-a'
    )

    expect(req.changes.products.updated[0]).toEqual({ id: 'p1', price: 350 })
  })

  it('groups created and deleted entries', async () => {
    const crud = [
      { id: 'c1', table: 'products', op: 'PUT', opData: { name: 'X' } },
      { id: 'd1', table: 'products', op: 'DELETE', opData: null },
    ] as any

    const req = await buildPushRequest(lookup({}), crud, 'dev-a')

    expect(req.changes.products.created[0]).toEqual({ name: 'X', id: 'c1' })
    expect(req.changes.products.deleted).toEqual(['d1'])
  })
})
