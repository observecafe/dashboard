import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import axios from 'axios'
import { isUnsupportedSqlError } from '@/api/insight'
import {
  computeAdaptiveTrendCap,
  DirectMetricsProvider,
  parseRunningConfigLimits,
  TREND_WINDOW_MS,
} from './direct-metrics-provider'

function createMemoryStorage(): Storage {
  const store = new Map<string, string>()
  return {
    get length() {
      return store.size
    },
    clear: () => store.clear(),
    getItem: (k: string) => (store.has(k) ? store.get(k) ?? null : null),
    key: (idx: number) => Array.from(store.keys())[idx] ?? null,
    removeItem: (k: string) => {
      store.delete(k)
    },
    setItem: (k: string, v: string) => {
      store.set(k, v)
    },
  }
}

describe('parseRunningConfigLimits (GreptimeDB v1.0–v1.4+ /config compatibility)', () => {
  it('omits writeCacheGB on Local FS when enable_write_cache = false (v1.0–v1.4 default)', () => {
    const toml = `
[query]
memory_pool_size = "50%"

[storage]
type = "File"
data_home = "/tmp/greptimedb_data"

[region_engine.mito]
global_write_buffer_size = "1.0GiB"
enable_write_cache = false
write_cache_size = "5.0GiB"
scan_memory_limit = "0B"
`
    expect(parseRunningConfigLimits(toml)).toEqual({
      writeBufferMB: 1024,
    })
  })

  it('prefers write_cache_size over [storage].cache_capacity on S3 with write cache enabled (v1.0 S3)', () => {
    const toml = `
[storage]
type = "S3"
bucket = "greptime-s3"
cache_capacity = "5.0GiB"

[region_engine.mito]
global_write_buffer_size = "1.0GiB"
enable_write_cache = true
write_cache_size = "256.0MiB"
scan_memory_limit = "512MiB"
`
    expect(parseRunningConfigLimits(toml)).toEqual({
      writeBufferMB: 1024,
      scanMemoryMB: 512,
      writeCacheGB: 0.25,
    })
  })

  it('falls back to [storage].cache_capacity when S3 write cache is disabled but read cache is explicitly enabled', () => {
    const toml = `
[storage]
type = "S3"
enable_read_cache = true
cache_capacity = "2GiB"

[region_engine.mito]
global_write_buffer_size = "512MiB"
enable_write_cache = false
write_cache_size = "5GiB"
`
    expect(parseRunningConfigLimits(toml)).toEqual({
      writeBufferMB: 512,
      writeCacheGB: 2,
    })
  })

  it('omits writeCacheGB on S3 when both write cache and read cache are disabled', () => {
    const toml = `
[storage]
type = "S3"
enable_read_cache = false
cache_capacity = "5GiB"

[region_engine.mito]
global_write_buffer_size = "64MiB"
enable_write_cache = false
write_cache_size = "5GiB"
`
    expect(parseRunningConfigLimits(toml)).toEqual({
      writeBufferMB: 64,
    })
  })

  it('ignores commented-out examples and HTML SPA fallback responses', () => {
    expect(parseRunningConfigLimits('<!doctype html><html></html>')).toBeNull()
    const toml = `
[storage]
# type = "S3"
type = "File"

[region_engine.mito]
# enable_write_cache = true
enable_write_cache = false
write_cache_size = "5GiB"
global_write_buffer_size = "2GiB"
`
    expect(parseRunningConfigLimits(toml)).toEqual({
      writeBufferMB: 2048,
    })
  })
})

describe('DirectMetricsProvider standalone telemetry & 2h adaptive sessionStorage trend buffer', () => {
  beforeEach(() => {
    vi.stubGlobal('sessionStorage', createMemoryStorage())
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('isolates S3 I/O from local fs write-cache I/O on Standalone S3', async () => {
    const provider = new DirectMetricsProvider()
    const frame1 = `
opendal_operation_duration_seconds_count{operation="write",scheme="s3"} 10
opendal_operation_duration_seconds_count{operation="write",scheme="fs"} 100
opendal_operation_bytes_sum{operation="write",scheme="s3"} 1000
opendal_operation_bytes_sum{operation="write",scheme="fs"} 99000
`
    const frame2 = `
opendal_operation_duration_seconds_count{operation="write",scheme="s3"} 30
opendal_operation_duration_seconds_count{operation="write",scheme="fs"} 500
opendal_operation_bytes_sum{operation="write",scheme="s3"} 11000
opendal_operation_bytes_sum{operation="write",scheme="fs"} 599000
`
    vi.spyOn(Date, 'now').mockReturnValueOnce(10_000).mockReturnValueOnce(20_000)
    vi.spyOn(axios, 'get')
      .mockResolvedValueOnce(frame1 as any)
      .mockResolvedValueOnce(frame2 as any)

    await provider.sample()
    await provider.sample()
    const t = provider.extractTelemetry()

    expect(t.opendalScheme).toBe('s3')
    expect(t.opendalQpsByOp.write).toBeCloseTo(2, 4) // (30 - 10) / 10s, NOT including fs
    expect(t.opendalBytesByOp.write).toBeCloseTo(1000, 4) // (11000 - 1000) / 10s, NOT including fs
  })

  it('computes adaptive 2-hour point capacities from refresh interval', () => {
    expect(computeAdaptiveTrendCap(5_000)).toBe(1440) // 2h @ 5s
    expect(computeAdaptiveTrendCap(10_000)).toBe(720) // 2h @ 10s
    expect(computeAdaptiveTrendCap(30_000)).toBe(240) // 2h @ 30s
    expect(computeAdaptiveTrendCap(0)).toBe(720) // paused default
  })

  it('persists scalar trends to sessionStorage per host, survives reload, and prunes points older than 2h', async () => {
    const baseMs = 1_700_000_000_000
    const p1 = new DirectMetricsProvider()
    p1.setRefreshInterval(10_000)
    p1.attachHost('http://localhost:4000')

    vi.spyOn(axios, 'get')
      .mockResolvedValueOnce(
        'greptime_mito_write_buffer_bytes 1048576\ngreptime_table_operator_ingest_rows 100\n' as any
      )
      .mockResolvedValueOnce(
        'greptime_mito_write_buffer_bytes 2097152\ngreptime_table_operator_ingest_rows 300\n' as any
      )
      .mockResolvedValueOnce(
        'greptime_mito_write_buffer_bytes 3145728\ngreptime_table_operator_ingest_rows 600\n' as any
      )

    const nowSpy = vi.spyOn(Date, 'now')
    nowSpy.mockReturnValue(baseMs)
    await p1.sample()
    nowSpy.mockReturnValue(baseMs + 10_000)
    await p1.sample()
    nowSpy.mockReturnValue(baseMs + 20_000)
    await p1.sample()

    expect(p1.sampleCount).toBe(3)
    expect(p1.getModuleTrend('D6')).toHaveLength(3)
    expect(p1.getModuleTrend('F5').map((pt) => pt.value)).toEqual([20, 30]) // (300-100)/10s, (600-300)/10s

    // Simulate F5 page reload on the same host within 2h: trends hydrate seamlessly
    nowSpy.mockReturnValue(baseMs + 30_000)
    const reloaded = new DirectMetricsProvider()
    reloaded.setRefreshInterval(10_000)
    reloaded.attachHost('http://localhost:4000')
    expect(reloaded.getModuleTrend('D6')).toHaveLength(3)
    expect(reloaded.getModuleTrend('F5')).toHaveLength(2)

    // Different host gets completely isolated storage
    const otherHost = new DirectMetricsProvider()
    otherHost.attachHost('http://10.0.0.9:4000')
    expect(otherHost.getModuleTrend('D6')).toHaveLength(0)

    // Points older than TREND_WINDOW_MS (2h) are pruned cleanly on hydration
    nowSpy.mockReturnValue(baseMs + TREND_WINDOW_MS + 60_000)
    const expired = new DirectMetricsProvider()
    expired.attachHost('http://localhost:4000')
    expect(expired.getModuleTrend('D6')).toHaveLength(0)
  })

  it('smoothly trims trend history when refresh interval increases without dropping recent points', async () => {
    const baseMs = 1_700_000_000_000
    const provider = new DirectMetricsProvider()
    provider.setRefreshInterval(5_000) // cap = 1440
    provider.attachHost('http://localhost:4000')
    expect(provider.trendCapacity).toBe(1440)

    const nowSpy = vi.spyOn(Date, 'now')
    vi.spyOn(axios, 'get').mockImplementation(async () => 'greptime_mito_write_buffer_bytes 1024\n' as any)
    for (let i = 0; i < 5; i += 1) {
      nowSpy.mockReturnValue(baseMs + i * 5_000)
      // eslint-disable-next-line no-await-in-loop
      await provider.sample()
    }
    expect(provider.getModuleTrend('D6')).toHaveLength(5)

    // Switching to 30s adjusts cap to 240 while retaining existing 5 recent points
    nowSpy.mockReturnValue(baseMs + 25_000)
    provider.setRefreshInterval(30_000)
    expect(provider.trendCapacity).toBe(240)
    expect(provider.getModuleTrend('D6')).toHaveLength(5)
  })

  it('records histogram_stage_sum_ms (F6) and histogram_avg (F7) trends cleanly', async () => {
    const baseMs = 1_700_000_000_000
    const provider = new DirectMetricsProvider()
    provider.attachHost('http://localhost:4000')

    vi.spyOn(axios, 'get')
      .mockResolvedValueOnce(
        [
          'greptime_query_stage_elapsed_sum{stage="analyze_logicalplan"} 0.01',
          'greptime_query_stage_elapsed_count{stage="analyze_logicalplan"} 10',
          'greptime_query_stage_elapsed_sum{stage="exec"} 0.04',
          'greptime_query_stage_elapsed_count{stage="exec"} 10',
          'greptime_query_merge_scan_regions_sum 10',
          'greptime_query_merge_scan_regions_count 10',
        ].join('\n') as any
      )
      .mockResolvedValueOnce(
        [
          'greptime_query_stage_elapsed_sum{stage="analyze_logicalplan"} 0.03',
          'greptime_query_stage_elapsed_count{stage="analyze_logicalplan"} 20',
          'greptime_query_stage_elapsed_sum{stage="exec"} 0.14',
          'greptime_query_stage_elapsed_count{stage="exec"} 20',
          'greptime_query_merge_scan_regions_sum 40',
          'greptime_query_merge_scan_regions_count 20',
        ].join('\n') as any
      )

    const nowSpy = vi.spyOn(Date, 'now')
    nowSpy.mockReturnValue(baseMs)
    await provider.sample()
    nowSpy.mockReturnValue(baseMs + 10_000)
    await provider.sample()

    // analyze delta: 0.02s / 10 = 2ms; exec delta: 0.10s / 10 = 10ms -> total = 12ms
    expect(provider.getModuleTrend('F6').map((p) => p.value)).toEqual([12])
    // merge_scan_regions delta: (40-10) / (20-10) = 3 regions
    expect(provider.getModuleTrend('F7').map((p) => p.value)).toEqual([3])
  })
})

describe('SQL error classification', () => {
  it('classifies SQL unsupported vs transient network/5xx errors accurately', () => {
    expect(isUnsupportedSqlError({ error: 'Table not found: information_schema.compaction_tasks' })).toBe(true)
    expect(isUnsupportedSqlError({ error: 'Unsupported operation: process_list' })).toBe(true)
    expect(isUnsupportedSqlError({ error: 'Internal error: 1003' })).toBe(false)
    expect(isUnsupportedSqlError({ error: 'Request failed with status code 502' })).toBe(false)
    expect(isUnsupportedSqlError({ error: 'timeout of 5000ms exceeded' })).toBe(false)
  })
})
