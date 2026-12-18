export interface CrudTransactionSource {
  getNextCrudTransaction(): Promise<unknown | null>
}

export interface UploadGateOptions {
  timeoutMs?: number
  pollMs?: number
}

export async function waitForUploadsDrained(
  db: CrudTransactionSource,
  { timeoutMs = 15000, pollMs = 250 }: UploadGateOptions = {},
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const next = await db.getNextCrudTransaction()
    if (!next) return true
    await new Promise((resolve) => setTimeout(resolve, pollMs))
  }
  return false
}
