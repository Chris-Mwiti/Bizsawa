import Constants from 'expo-constants'
import { getApiRoot } from './api'
import { isVersionBelow } from './version'

export interface RemoteAppConfig {
  minSupportedVersion?: string
  latestVersion?: string
  storeUrl?: string
  message?: string
}

export const DEFAULT_STORE_URL =
  'https://play.google.com/store/apps/details?id=com.bizsawa.mobile'

/** Native binary version. Falls back to the bundled manifest version on web. */
export function currentAppVersion(): string {
  return Constants.nativeAppVersion || Constants.expoConfig?.version || '0.0.0'
}

/** Public, unauthenticated fetch. Failures return null and fail open. */
export async function fetchAppConfig(
  timeoutMs = 5000,
): Promise<RemoteAppConfig | null> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)

  try {
    const response = await fetch(`${getApiRoot()}/app-config`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    })
    if (!response.ok) return null
    return (await response.json()) as RemoteAppConfig
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

export function shouldBlockVersion(
  config: RemoteAppConfig | null,
  current = currentAppVersion(),
): boolean {
  if (!config?.minSupportedVersion) return false
  return isVersionBelow(current, config.minSupportedVersion)
}
