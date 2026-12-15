import { useCallback, useEffect, useState } from 'react'
import {
  AppState,
  Linking,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native'
import {
  currentAppVersion,
  DEFAULT_STORE_URL,
  fetchAppConfig,
  shouldBlockVersion,
} from '../lib/versionGate'

/**
 * Blocks the app when the backend raises its minimum supported version.
 *
 * The gate lives in the JS bundle, so it protects builds that include it.
 * A build older than the one that introduced this component (the Watermelon
 * app) cannot be blocked from here; retire it through the store/OTA rollout.
 * Network failures fail open so offline users are never locked out.
 */
export function VersionGate() {
  const [blocked, setBlocked] = useState(false)
  const [message, setMessage] = useState('Please update BizSawa to continue.')
  const [storeUrl, setStoreUrl] = useState(DEFAULT_STORE_URL)

  const check = useCallback(async () => {
    const config = await fetchAppConfig()
    if (shouldBlockVersion(config)) {
      setMessage(
        config?.message ||
          `Version ${currentAppVersion()} is no longer supported. Update to keep using BizSawa.`,
      )
      setStoreUrl(config?.storeUrl || DEFAULT_STORE_URL)
      setBlocked(true)
    } else {
      setBlocked(false)
    }
  }, [])

  useEffect(() => {
    void check()
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') void check()
    })
    return () => subscription.remove()
  }, [check])

  return (
    <Modal
      visible={blocked}
      transparent={false}
      animationType='fade'
      // Back button must not dismiss a forced update.
      onRequestClose={() => {}}
    >
      <View style={styles.screen}>
        <Text style={styles.title}>Update required</Text>
        <Text style={styles.body}>{message}</Text>
        <Text style={styles.version}>
          Installed version: {currentAppVersion()}
        </Text>
        <Pressable
          accessibilityRole='button'
          onPress={() => void Linking.openURL(storeUrl)}
          style={({ pressed }) => [
            styles.button,
            pressed && styles.buttonPressed,
          ]}
        >
          <Text style={styles.buttonText}>Update BizSawa</Text>
        </Pressable>
      </View>
    </Modal>
  )
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
    backgroundColor: '#F4F9F7',
  },
  title: {
    fontSize: 24,
    fontWeight: '700',
    color: '#0F2F2A',
    textAlign: 'center',
  },
  body: {
    marginTop: 12,
    fontSize: 16,
    lineHeight: 23,
    color: '#3F5D57',
    textAlign: 'center',
  },
  version: {
    marginTop: 16,
    fontSize: 13,
    color: '#6C8580',
  },
  button: {
    marginTop: 28,
    minWidth: 220,
    borderRadius: 14,
    backgroundColor: '#006B5F',
    paddingVertical: 15,
    paddingHorizontal: 24,
  },
  buttonPressed: {
    opacity: 0.85,
  },
  buttonText: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '600',
    textAlign: 'center',
  },
})
