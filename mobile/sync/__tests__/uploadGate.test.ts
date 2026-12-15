import { describe, expect, it } from 'vitest'
import { waitForUploadsDrained } from '../powersync/uploadGate'

function source(sequence: Array<unknown | null>) {
  let i = 0
  return {
    getNextCrudTransaction: async () => {
      const value = sequence[Math.min(i, sequence.length - 1)]
      i += 1
      return value
    },
  }
}

describe('waitForUploadsDrained', () => {
  it('returns true immediately when the queue is empty', async () => {
    expect(
      await waitForUploadsDrained(source([null]), { pollMs: 1 }),
    ).toBe(true)
  })

  it('waits for queued transactions to finish', async () => {
    const db = source([{ id: 'tx1' }, { id: 'tx2' }, null])
    expect(await waitForUploadsDrained(db, { pollMs: 1 })).toBe(true)
  })

  it('returns false when the queue does not drain before the timeout', async () => {
    const db = source([{ id: 'tx1' }])
    expect(
      await waitForUploadsDrained(db, { timeoutMs: 20, pollMs: 5 }),
    ).toBe(false)
  })
})
