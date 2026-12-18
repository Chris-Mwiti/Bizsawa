import { describe, expect, it } from 'vitest'
import { compareVersions, isVersionBelow, parseVersion } from '../version'

describe('version comparison', () => {
  it('parses one to three numeric segments', () => {
    expect(parseVersion('1')).toEqual([1])
    expect(parseVersion('1.2')).toEqual([1, 2])
    expect(parseVersion('1.2.3')).toEqual([1, 2, 3])
    expect(parseVersion('1.2.3-beta.1')).toEqual([1, 2, 3])
  })

  it('rejects malformed values', () => {
    expect(parseVersion('')).toBeNull()
    expect(parseVersion('v1.2.3')).toBeNull()
    expect(parseVersion('1.2.3.4')).toBeNull()
    expect(parseVersion(null)).toBeNull()
  })

  it('compares numeric segments and pads missing ones', () => {
    expect(compareVersions('1.2.9', '1.3.0')).toBe(-1)
    expect(compareVersions('1.3', '1.3.0')).toBe(0)
    expect(compareVersions('1.10.0', '1.9.9')).toBe(1)
  })

  it('only blocks a valid, older current version', () => {
    expect(isVersionBelow('1.3.0', '1.4.0')).toBe(true)
    expect(isVersionBelow('1.4.0', '1.4.0')).toBe(false)
    expect(isVersionBelow('1.5.0', '1.4.0')).toBe(false)
    expect(isVersionBelow('dev', '1.4.0')).toBe(false)
    expect(isVersionBelow('1.3.0', 'not-a-version')).toBe(false)
  })
})
