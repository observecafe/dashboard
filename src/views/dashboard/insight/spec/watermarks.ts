import type { WatermarkLevel } from '../types'

export interface WatermarkStyle {
  bar: string
  bg: string
  border: string
  text: string
  top: string
}

/**
 * Light-theme L0-L5 watermark palette calibrated for WCAG AA+ contrast on
 * GreptimeDB Dashboard's white / #f9f8f7 surfaces, anchored on
 * --success-color (#20c37b), --warning-color (#dcae28), --danger-color (#ea325f).
 */
export const WATERMARK_STYLES: Record<WatermarkLevel, WatermarkStyle> = {
  0: {
    bar: '#d2cce0',
    bg: '#f4f2f8',
    border: '#d8d2e5',
    text: '#8b7ba8',
    top: '#e2dce9',
  },
  1: {
    bar: '#4ade9c',
    bg: '#ecfdf5',
    border: '#86efbf',
    text: '#0f9d68',
    top: '#86efbf',
  },
  2: {
    bar: '#20c37b',
    bg: '#e9f9f2',
    border: '#4dd499',
    text: '#0d8a55',
    top: '#5fe0a7',
  },
  3: {
    bar: '#e5b822',
    bg: '#fcf7e6',
    border: '#ebd075',
    text: '#9a7308',
    top: '#f5d76e',
  },
  4: {
    bar: '#f08c2e',
    bg: '#fff3e6',
    border: '#f5b06d',
    text: '#b85000',
    top: '#f7ac65',
  },
  5: {
    bar: '#ea325f',
    bg: '#fff0f4',
    border: '#f47b99',
    text: '#c81e45',
    top: '#f46c8e',
  },
}

/**
 * Higher-is-worse watermark (CPU%, Memory%, WriteBuffer%, Saturation%).
 */
export function getLevelHigherWorse(pct: number | null | undefined): WatermarkLevel {
  if (pct === null || pct === undefined || Number.isNaN(pct)) return 0
  if (pct <= 0) return 0
  if (pct < 40) return 1
  if (pct < 70) return 2
  if (pct < 85) return 3
  if (pct < 95) return 4
  return 5
}

/**
 * Higher-is-better watermark (Cache Hit%, Idle Thread%).
 */
export function getLevelHigherBetter(
  pct: number | null | undefined,
  thresholds = { low: 96, normal: 90, warn: 82, high: 70 }
): WatermarkLevel {
  if (pct === null || pct === undefined || Number.isNaN(pct)) return 0
  if (pct >= thresholds.low) return 1
  if (pct >= thresholds.normal) return 2
  if (pct >= thresholds.warn) return 3
  if (pct >= thresholds.high) return 4
  return 5
}

/**
 * Latency watermark in milliseconds.
 */
export function getLatencyLevel(
  ms: number | null | undefined,
  t = { normal: 5, warn: 30, high: 120, critical: 400 }
): WatermarkLevel {
  if (ms === null || ms === undefined || Number.isNaN(ms)) return 0
  if (ms <= 0) return 0
  if (ms < t.normal) return 1
  if (ms < t.warn) return 2
  if (ms < t.high) return 3
  if (ms < t.critical) return 4
  return 5
}

/**
 * Error rate watermark.
 */
export function getErrorLevel(rate: number | null | undefined, critThreshold = 1): WatermarkLevel {
  if (rate === null || rate === undefined || Number.isNaN(rate)) return 0
  if (rate <= 0) return 2
  if (rate >= critThreshold) return 5
  return 3
}

export function maxLevel(...levels: WatermarkLevel[]): WatermarkLevel {
  return Math.max(0, ...levels) as WatermarkLevel
}

// ==================== FORMATTERS ====================

export function formatCompactNumber(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—'
  const abs = Math.abs(n)
  if (abs >= 1e9) return `${(n / 1e9).toFixed(2)}B`
  if (abs >= 1e6) return `${(n / 1e6).toFixed(2)}M`
  if (abs >= 1e3) return `${(n / 1e3).toFixed(1)}k`
  if (abs === 0) return '0'
  if (Number.isInteger(n)) return String(n)
  if (abs < 10) return n.toFixed(1)
  return Math.round(n).toLocaleString()
}

export function formatRate(n: number | null | undefined, unit = '/s'): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—'
  if (n === 0) return `0${unit}`
  if (n > 0 && n < 0.05) return `<0.1${unit}`
  return `${formatCompactNumber(n)}${unit}`
}

function byteDecimals(val: number, unitIdx: number, compact = false): number {
  if (unitIdx === 0) return 0
  if (compact) return val >= 10 ? 0 : 1
  if (val >= 100) return 0
  return val >= 10 ? 1 : 2
}

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return '—'
  if (bytes === 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB']
  let val = Math.abs(bytes)
  let idx = 0
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024
    idx += 1
  }
  const decimals = byteDecimals(val, idx)
  return `${bytes < 0 ? '-' : ''}${val.toFixed(decimals)} ${units[idx]}`
}

export function formatBytesCompact(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return '—'
  if (bytes === 0) return '0B'
  const units = ['B', 'K', 'M', 'G', 'T', 'P']
  let val = Math.abs(bytes)
  let idx = 0
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024
    idx += 1
  }
  const decimals = byteDecimals(val, idx, true)
  return `${bytes < 0 ? '-' : ''}${val.toFixed(decimals)}${units[idx]}`
}

export function formatBytesPerSec(bps: number | null | undefined): string {
  if (bps === null || bps === undefined || !Number.isFinite(bps)) return '—'
  if (bps === 0) return '0 B/s'
  return `${formatBytes(bps)}/s`
}

export function formatDurationMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return '—'
  if (ms === 0) return '0 ms'
  if (ms < 1) return `${(ms * 1000).toFixed(0)} µs`
  if (ms < 10) return `${ms.toFixed(1)} ms`
  if (ms < 1000) return `${Math.round(ms)} ms`
  return `${(ms / 1000).toFixed(2)} s`
}

export function formatPercent(pct: number | null | undefined, digits = 1): string {
  if (pct === null || pct === undefined || !Number.isFinite(pct)) return '—'
  return `${Math.max(0, Math.min(100, pct)).toFixed(digits)}%`
}
