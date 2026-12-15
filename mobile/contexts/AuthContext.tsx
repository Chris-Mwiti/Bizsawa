import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  ReactNode,
} from 'react'
import {
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native'
import AsyncStorage from '@react-native-async-storage/async-storage'
import NetInfo from '@react-native-community/netinfo'
import { router } from 'expo-router'
import {
  api,
  AUTH_STORAGE_KEYS,
  clearAuthStorage,
  onSessionExpired,
  persistAuthResponse,
  primeAuthCache,
  resetSessionExpired,
} from '../lib/api'
import { useAuth as useClerkAuth } from '@clerk/clerk-expo'
import {
  secureStorage,
  persistSecureAuth,
  getSecureAuth,
  clearSecureAuth,
} from '../lib/secureStorage'
import {
  cacheOfflineCredential,
  verifyOfflineCredential,
  getOfflineCredential,
  decodeJwtExp,
} from '../lib/offlineAuth'
import type {
  AuthResponse,
  Business,
  LoginRequest,
  RegisterRequest,
  UUID,
} from '../lib/api-dtos'
import { perf } from '../lib/perf'

interface UserData {
  id: UUID
  ownerName?: string
  ownerEmail?: string
  name?: string
}

interface AuthTokens {
  access: string
  refresh: string
}

interface AuthContextType {
  isAuthenticated: boolean
  userId: UUID | null
  userData: UserData | null
  authTokens: AuthTokens | null
  isLoading: boolean
  login: (credentials: LoginRequest) => Promise<void>
  loginWithBiometrics: (email: string) => Promise<void>
  syncClerkSession: () => Promise<boolean>
  // Email OTP — BetterAuth EmailOTP plugin parity (Agents_Documents/BetterAuth/EmailOTP.md)
  sendVerificationOtp: (email: string, type: 'sign-in' | 'email-verification' | 'forget-password') => Promise<void>
  checkVerificationOtp: (email: string, type: 'sign-in' | 'email-verification' | 'forget-password', otp: string) => Promise<boolean>
  signInWithOtp: (email: string, otp: string, name?: string, image?: string) => Promise<void>
  verifyEmailWithOtp: (email: string, otp: string) => Promise<void>
  requestPasswordResetOtp: (email: string) => Promise<void>
  resetPasswordWithOtp: (email: string, otp: string, newPassword: string) => Promise<void>
  register: (
    data: Partial<RegisterRequest> & Record<string, unknown>,
  ) => Promise<AuthResponse>
  setSelectedBusinessAuth: (
    business: Business,
    role?: string | null,
  ) => Promise<void>
  logout: () => Promise<void>
}

const AuthContext = createContext<AuthContextType | undefined>(undefined)

export const useAuth = () => {
  const context = useContext(AuthContext)
  if (!context) throw new Error('useAuth must be used within an AuthProvider')
  return context
}

export const AuthProvider: React.FC<{ children: ReactNode }> = ({
  children,
}) => {
  const [isAuthenticated, setIsAuthenticated] = useState(false)
  const [userId, setUserId] = useState<UUID | null>(null)
  const [userData, setUserData] = useState<UserData | null>(null)
  const [authTokens, setAuthTokens] = useState<AuthTokens | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [sessionExpired, setSessionExpired] = useState(false)
  const { signOut: clerkSignOut } = useClerkAuth()

  const handleSessionExpired = useCallback(async () => {
    setSessionExpired(true)
    setIsAuthenticated(false)
    setUserId(null)
    setUserData(null)
    setAuthTokens(null)
    try {
      await clearAuthStorage()
    } catch {}
    try {
      await clearSecureAuth()
    } catch {}
    try {
      await clerkSignOut()
    } catch {}
  }, [clerkSignOut])

  useEffect(() => {
    void checkAuthStatus()
  }, [])

  useEffect(() => {
    return onSessionExpired(() => {
      void handleSessionExpired()
    })
  }, [handleSessionExpired])

  const handleSignInAfterExpiry = () => {
    setSessionExpired(false)
    router.replace('/auth/login')
  }

  const loadBusinessBackCompat = async (
    storedUserId: UUID,
  ): Promise<UserData> => {
    const savedBusiness = await AsyncStorage.getItem(AUTH_STORAGE_KEYS.business)
    if (savedBusiness) {
      const business = JSON.parse(savedBusiness) as Business
      return {
        id: storedUserId,
        name: business.name,
        ownerEmail: business.email,
      }
    }
    return { id: storedUserId }
  }

  const checkAuthStatus = async () => {
    const span = perf.start('startup.auth.check', { phase: 'startup' })
    let outcome = 'valid'
    try {
      // Storage reads + connectivity probe are independent — fire together.
      // Previously 4 sequential AsyncStorage reads + NetInfo.fetch ran back to
      // back on every cold start; now they overlap in one round.
      const netProbe = NetInfo.fetch().catch(
        () => ({ isConnected: true as boolean | null }),
      )
      const [secure, storedAccess, legacyAccess, storedRefresh, storedUserId] =
        await Promise.all([
          getSecureAuth(),
          AsyncStorage.getItem(AUTH_STORAGE_KEYS.accessToken),
          AsyncStorage.getItem(AUTH_STORAGE_KEYS.legacyToken),
          AsyncStorage.getItem(AUTH_STORAGE_KEYS.refreshToken),
          AsyncStorage.getItem(AUTH_STORAGE_KEYS.userId),
        ])
      const access = secure?.access || storedAccess || legacyAccess
      const refresh = secure?.refresh || storedRefresh
      const resolvedUserId = secure?.userId || storedUserId

      if (!access || !refresh || !resolvedUserId) {
        setIsAuthenticated(false)
        outcome = 'no-session'
        return
      }

      // Online detection — offline we deliberately do NOT auto-authenticate
      // (security: cold start while offline must force manual password/biometric).
      // Tokens remain stored so LoginScreen can still do offline credential check.
      // The probe started alongside the storage reads above, so this await
      // usually resolves immediately.
      const net = await netProbe
      const isConnected = net?.isConnected ?? true
      if (isConnected === false) {
        setUserId(resolvedUserId)
        setAuthTokens({ access, refresh })
        setUserData(await loadBusinessBackCompat(resolvedUserId))
        setIsAuthenticated(false)
        outcome = 'offline'
        return
      }

      // Online: validate accessToken expiry locally before marking authenticated
      const expMs = decodeJwtExp(access)
      const isExpired = expMs !== null && Date.now() > expMs
      const isNearExpiry = expMs !== null && expMs - Date.now() < 60 * 1000

      if (isExpired || isNearExpiry) {
        try {
          const response = await api.post<AuthResponse>('/auth/refresh', {
            refreshToken: refresh,
          })
          // Persist rotated tokens (no email/password needed for offline cache refresh)
          await persistAuthResponse(response.data, { preserveBusiness: true })
          await persistSecureAuth({
            accessToken: response.data.accessToken,
            refreshToken: response.data.refreshToken,
            userId: response.data.userId,
          })
          setUserId(response.data.userId)
          setAuthTokens({
            access: response.data.accessToken,
            refresh: response.data.refreshToken,
          })
          setUserData(await loadBusinessBackCompat(response.data.userId))
          setIsAuthenticated(true)
          outcome = 'refreshed'
          return
        } catch {
          // Refresh failed — token revoked/expired, force sign-in
          await clearAuthStorage()
          await clearSecureAuth()
          setUserId(null)
          setAuthTokens(null)
          setUserData(null)
          setIsAuthenticated(false)
          outcome = 'refresh-failed'
          return
        }
      }

      // Token still valid — mark authenticated
      setUserId(resolvedUserId)
      setAuthTokens({ access, refresh })
      setUserData(await loadBusinessBackCompat(resolvedUserId))
      setIsAuthenticated(true)
    } catch (error) {
      console.error('Error checking auth status:', error)
      setIsAuthenticated(false)
      outcome = 'error'
    } finally {
      span.end({ outcome })
      setIsLoading(false)
    }
  }

  const applyAuth = async (
    data: AuthResponse,
    email?: string,
    password?: string,
  ) => {
    resetSessionExpired()
    setSessionExpired(false)
    await persistAuthResponse(data)
    await persistSecureAuth({
      accessToken: data.accessToken,
      refreshToken: data.refreshToken,
      userId: data.userId,
      // Backend resolves the business for the session — keep the secure
      // mirror in sync so offline sign-in restores the same context.
      businessId: data.businessId,
    })
    // Cache offline credential with 7-day grace
    if (email && password) {
      const bizId = await AsyncStorage.getItem(AUTH_STORAGE_KEYS.businessId)
      await cacheOfflineCredential(email, password, data.userId, bizId)
    }
    setUserId(data.userId)
    setAuthTokens({ access: data.accessToken, refresh: data.refreshToken })
    setUserData({ id: data.userId })
    setIsAuthenticated(true)
  }

  const tryOfflineLogin = async (email: string, password: string) => {
    const cred = await verifyOfflineCredential(email, password)
    if (!cred) {
      throw new Error(
        'Offline login not available. Please connect to internet for first login, or check credentials. Offline access expires after 7 days.',
      )
    }
    const secure = await getSecureAuth()
    const businessId =
      cred.businessId ||
      (await secureStorage.getSecure(secureStorage.SECURE_KEYS.businessId)) ||
      (await AsyncStorage.getItem(AUTH_STORAGE_KEYS.businessId))
    setUserId(cred.userId)
    if (secure) {
      setAuthTokens({ access: secure.access, refresh: secure.refresh })
      primeAuthCache({ token: secure.access })
    }
    setUserData({ id: cred.userId })
    setIsAuthenticated(true)
    if (businessId) {
      await AsyncStorage.setItem(AUTH_STORAGE_KEYS.businessId, businessId)
      primeAuthCache({ businessId })
      await secureStorage.setSecure(
        secureStorage.SECURE_KEYS.businessId,
        businessId,
      )
    }
  }

  // Bullet-proof biometric offline: no password, relies on OS biometric + 7-day grace
  const loginWithBiometrics = async (email: string) => {
    const trimmed = email.toLowerCase().trim()
    if (!trimmed) throw new Error('Email is required for biometric login')
    const cred = await getOfflineCredential(trimmed)
    if (!cred) {
      throw new Error(
        'Biometric offline not available. Please login online once to cache credentials (7-day grace).',
      )
    }
    const secure = await getSecureAuth()
    const businessId =
      cred.businessId ||
      (await secureStorage.getSecure(secureStorage.SECURE_KEYS.businessId)) ||
      (await AsyncStorage.getItem(AUTH_STORAGE_KEYS.businessId))
    setUserId(cred.userId)
    if (secure) {
      setAuthTokens({ access: secure.access, refresh: secure.refresh })
      primeAuthCache({ token: secure.access })
    }
    setUserData({ id: cred.userId })
    setIsAuthenticated(true)
    if (businessId) {
      await AsyncStorage.setItem(AUTH_STORAGE_KEYS.businessId, businessId)
      primeAuthCache({ businessId })
      await secureStorage.setSecure(
        secureStorage.SECURE_KEYS.businessId,
        businessId,
      )
    }
  }

  const login = async (credentials: LoginRequest) => {
    const email = String(credentials.email || '').trim()
    const password = String(credentials.password || '')

    // Check connectivity first
    let isConnected: boolean | null = true
    try {
      const net = await NetInfo.fetch()
      isConnected = net.isConnected
    } catch {}

    if (isConnected === false) {
      // Offline path: verify against SecureStore cache
      try {
        await tryOfflineLogin(email, password)
        return
      } catch (offlineErr: any) {
        throw new Error(
          offlineErr.message ||
            'You are offline. Previous login not found or expired.',
        )
      }
    }

    try {
      const response = await api.post<AuthResponse>('/auth/login', credentials)
      await applyAuth(response.data, email, password)
    } catch (error: any) {
      // If network fails but we have offline credential, try it
      if (!error.response) {
        try {
          await tryOfflineLogin(email, password)
          return
        } catch {}
      }
      throw new Error(
        error.friendlyMessage || 'Login failed. Please check your credentials.',
      )
    }
  }

  const syncClerkSession = async (): Promise<boolean> => {
    try {
      const { getClerkInstance } = await import('@clerk/clerk-expo');
      const clerk = getClerkInstance();
      if (!clerk?.session) return false;
      const clerkToken = await clerk.session.getToken();
      if (!clerkToken) return false;
      // Don't send a stale businessId: the backend resolves the business
      // for the signed-in account (owner membership first), so the same
      // email always lands on the same business regardless of whether
      // the user signed in with Google, an email code, or a password.
      const clerkUser = clerk.user as any
      const primaryEmail =
        clerkUser?.primaryEmailAddress?.emailAddress ||
        clerkUser?.emailAddresses?.[0]?.emailAddress ||
        ''
      const response = await api.post<AuthResponse>('/auth/clerk', {
        token: clerkToken,
        email: primaryEmail,
      });
      await applyAuth(response.data);
      // The business the session was scoped to, resolved server-side.
      if (response.data.businessId) {
        await AsyncStorage.setItem(
          AUTH_STORAGE_KEYS.businessId,
          response.data.businessId,
        )
        primeAuthCache({ businessId: response.data.businessId })
      }
      return true;
    } catch (e: any) {
      console.error('[Auth] Clerk session sync error', e);
      return false;
    }
  }

  const register = async (
    data: Partial<RegisterRequest> & Record<string, unknown>,
  ) => {
    try {
      const email = String(data.email ?? data.ownerEmail ?? '').trim()
      const password = String(data.password ?? '')
      const payload: RegisterRequest = {
        email,
        password,
      }
      const response = await api.post<AuthResponse>('/auth/register', payload)
      await applyAuth(response.data, email, password)
      return response.data
    } catch (error: any) {
      throw new Error(
        error.friendlyMessage || 'Registration failed. Please try again.',
      )
    }
  }

  const setSelectedBusinessAuth = async (
    business: Business,
    role?: string | null,
  ) => {
    await AsyncStorage.multiSet([
      [AUTH_STORAGE_KEYS.businessId, business.id],
      [AUTH_STORAGE_KEYS.business, JSON.stringify(business)],
      [AUTH_STORAGE_KEYS.userData, JSON.stringify(business)],
    ])
    // Keep the interceptor cache coherent — otherwise requests keep sending
    // the previous business until the next cold start.
    primeAuthCache({ businessId: business.id })
    if (role) await AsyncStorage.setItem(AUTH_STORAGE_KEYS.role, role)
    setUserData((prev) => ({
      id: prev?.id || userId || business.ownerId,
      name: business.name,
      ownerEmail: business.email,
    }))
  }

  // Email OTP — forget-password & verification (EmailOTP.md)
  const sendVerificationOtp = async (email: string, type: 'sign-in' | 'email-verification' | 'forget-password') => {
    await api.post('/auth/email-otp/send-verification-otp', { email, type })
  }
  const checkVerificationOtp = async (email: string, type: 'sign-in' | 'email-verification' | 'forget-password', otp: string) => {
    const res = await api.post<{ valid: boolean }>('/auth/email-otp/check-verification-otp', { email, type, otp })
    return res.data.valid
  }
  const signInWithOtp = async (email: string, otp: string, name?: string, image?: string) => {
    const payload: any = { email, otp }
    if (name?.trim()) payload.name = name.trim()
    if (image?.trim()) payload.image = image.trim()
    const res = await api.post<AuthResponse>('/auth/sign-in/email-otp', payload)
    await applyAuth(res.data, email, undefined as any)
  }
  const verifyEmailWithOtp = async (email: string, otp: string) => {
    await api.post('/auth/email-otp/verify-email', { email, otp })
  }
  const requestPasswordResetOtp = async (email: string) => {
    await api.post('/auth/email-otp/request-password-reset', { email })
  }
  const resetPasswordWithOtp = async (email: string, otp: string, newPassword: string) => {
    await api.post('/auth/email-otp/reset-password', { email, otp, password: newPassword })
  }

  const logout = async () => {
    try {
      resetSessionExpired()
      setSessionExpired(false)
      // Fully end the Clerk session so a subsequent sign-in can pick a
      // different account instead of silently reusing the previous one.
      try {
        await clerkSignOut()
      } catch {}
      await clearAuthStorage()
      await clearSecureAuth()
      // Keep offline cred for 7 days? On explicit logout we clear it for security
      // To keep offline login after logout, comment next lines
      // SecureStore offline creds are email-scoped; we cannot enumerate, so we keep them
      // but clear grace
      await AsyncStorage.removeItem('HAS_FINISHED_ONBOARDING')
      setIsAuthenticated(false)
      setUserId(null)
      setUserData(null)
      setAuthTokens(null)
      router.replace('/onboarding')
    } catch (error) {
      console.error('Error during logout:', error)
    }
  }

  const value = useMemo<AuthContextType>(
    () => ({
      isAuthenticated,
      userId,
      userData,
      authTokens,
      isLoading,
      login,
      loginWithBiometrics,
      syncClerkSession,
      sendVerificationOtp,
      checkVerificationOtp,
      signInWithOtp,
      verifyEmailWithOtp,
      requestPasswordResetOtp,
      resetPasswordWithOtp,
      register,
      setSelectedBusinessAuth,
      logout,
    }),
    [isAuthenticated, userId, userData, authTokens, isLoading],
  )

  return (
    <>
      <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
      <Modal
        transparent
        visible={sessionExpired}
        animationType='fade'
        onRequestClose={handleSignInAfterExpiry}
      >
        <View style={styles.backdrop}>
          <View style={styles.dialog}>
            <Text style={styles.title}>Session expired</Text>
            <Text style={styles.body}>
              Your session has expired. Please sign in again to continue.
            </Text>
            <Pressable
              accessibilityRole='button'
              style={styles.button}
              onPress={handleSignInAfterExpiry}
            >
              <Text style={styles.buttonText}>Sign in</Text>
            </Pressable>
          </View>
        </View>
      </Modal>
    </>
  )
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(15, 46, 42, 0.55)',
    padding: 24,
  },
  dialog: {
    width: '100%',
    maxWidth: 360,
    borderRadius: 16,
    backgroundColor: '#FFFFFF',
    padding: 24,
  },
  title: {
    fontSize: 18,
    fontWeight: '700',
    color: '#0F2E2A',
  },
  body: {
    marginTop: 8,
    fontSize: 14,
    lineHeight: 20,
    color: '#5B6B67',
  },
  button: {
    marginTop: 20,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 10,
    backgroundColor: '#006B5F',
    paddingVertical: 12,
  },
  buttonText: {
    fontSize: 15,
    fontWeight: '600',
    color: '#FFFFFF',
  },
})
