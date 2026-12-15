import AsyncStorage from '@react-native-async-storage/async-storage'

const MIGRATION_FLAG = 'bizsawa_powersync_migrated_v1'

/**
 * WatermelonDB has been removed; PowerSync is the sole data path.
 * Keep this function as a harmless no-op for callers that still invoke it
 * during startup so the migration flag is recorded.
 */
export async function migrateWatermelonToPowerSync(): Promise<boolean> {
  try {
    const already = await AsyncStorage.getItem(MIGRATION_FLAG)
    if (already === '1') return false
    await AsyncStorage.setItem(MIGRATION_FLAG, '1')
    return true
  } catch {
    return false
  }
}