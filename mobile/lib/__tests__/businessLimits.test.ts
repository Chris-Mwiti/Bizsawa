import { describe, expect, it } from 'vitest'
import { businessLimit, canCreateBusiness } from '../businessLimits'

describe('businessLimits', () => {
  it('allows one business on the free plan', () => {
    expect(businessLimit('free')).toBe(1)
    expect(canCreateBusiness('free', 0)).toBe(true)
    expect(canCreateBusiness('free', 1)).toBe(false)
  })

  it('allows five businesses on premium', () => {
    expect(businessLimit('premium')).toBe(5)
    expect(canCreateBusiness('premium', 4)).toBe(true)
    expect(canCreateBusiness('premium', 5)).toBe(false)
  })

  it('does not cap enterprise', () => {
    expect(businessLimit('enterprise')).toBe(Infinity)
    expect(canCreateBusiness('enterprise', 100)).toBe(true)
  })

  it('defaults to the free limit when the plan is unknown', () => {
    expect(businessLimit(undefined)).toBe(1)
  })
})
