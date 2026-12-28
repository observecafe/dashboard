import { afterEach, describe, expect, it, vi } from 'vitest'
import axios from 'axios'
import { DirectMetricsProvider, parseRunningConfigLimits } from './direct-metrics-provider'
import {
  fetchPromQLModuleTrend,
  fetchPromQLTelemetry,
  probeMetricsDatabase,
  resetPromQLBatchCache,
} from './promql-provider'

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

describe('DirectMetricsProvider OpenDAL primary-scheme filtering', () => {
  afterEach(() => {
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
})

describe('PromQL compatibility layer (v1.0–v1.4+)', () => {
  afterEach(() => {
    resetPromQLBatchCache()
    vi.restoreAllMocks()
  })

  it('probes candidate metrics DBs without multi-table `or` joins', async () => {
    const seenQueries: string[] = []
    vi.spyOn(axios, 'get').mockImplementation(async (_url, cfg: any) => {
      const q = String(cfg?.params?.query || '')
      seenQueries.push(q)
      if (cfg?.params?.db === 'greptime_metrics' && q === 'count(greptime_mito_region_count)') {
        return { data: { result: [{ metric: {}, value: [1, '4'] }] } } as any
      }
      return { data: { result: [] } } as any
    })

    const db = await probeMetricsDatabase(['public', 'greptime_metrics'])
    expect(db).toBe('greptime_metrics')
    expect(seenQueries).toEqual(['count(greptime_mito_region_count)'])
  })

  it('auto-splits a failing `or` batch into individual queries and recovers metrics', async () => {
    let combinedAttempts = 0
    vi.spyOn(axios, 'get').mockImplementation(async (_url, cfg: any) => {
      const q = String(cfg?.params?.query || '')
      // Simulate GreptimeDB returning HTTP 400 on combined `or` batch for `scalar_ingress`
      if (q.includes(' or ') && q.includes('ingest_rows')) {
        combinedAttempts += 1
        throw new Error('HTTP 400: No field named status.')
      }
      if (q.includes('greptime_table_operator_ingest_rows')) {
        return { data: { result: [{ metric: {}, value: [1, '42.5'] }] } } as any
      }
      if (q.includes('greptime_servers_http_requests_elapsed_bucket')) {
        return { data: { result: [{ metric: {}, value: [1, '0.012'] }] } } as any
      }
      if (q.includes('greptime_flow_batching_engine_query_time_secs_sum')) {
        return { data: { result: [{ metric: {}, value: [1, '0.021'] }] } } as any
      }
      return { data: { result: [] } } as any
    })

    const t1 = await fetchPromQLTelemetry('greptime_metrics', undefined, false)
    expect(t1.ingestRowsRate).toBeCloseTo(42.5, 4)
    expect(t1.httpP99Ms).toBeCloseTo(12, 4)
    expect(t1.flowBatchQueryP99Ms).toBeCloseTo(21, 4)
    expect(combinedAttempts).toBe(1)

    // Second poll uses cached split mode — does not re-trigger the failing combined `or` query
    const t2 = await fetchPromQLTelemetry('greptime_metrics', undefined, false)
    expect(t2.ingestRowsRate).toBeCloseTo(42.5, 4)
    expect(combinedAttempts).toBe(1)
  })

  it('falls back from 1h@60s to 10m@10s in fetchPromQLModuleTrend on newly started clusters', async () => {
    const steps: string[] = []
    vi.spyOn(axios, 'get').mockImplementation(async (_url, cfg: any) => {
      const step = String(cfg?.params?.step || '')
      steps.push(step)
      if (step === '60') {
        // Fresh cluster < 2 minutes old only returns 1 point at 60s alignment
        return { data: { result: [{ metric: { operation: 'write' }, values: [[1000, '1024']] }] } } as any
      }
      return {
        data: {
          result: [
            {
              metric: { operation: 'write' },
              values: [
                [990, '512'],
                [1000, '1024'],
                [1010, '2048'],
              ],
            },
          ],
        },
      } as any
    })

    const pts = await fetchPromQLModuleTrend('D13', 'greptime_metrics')
    expect(steps).toEqual(['60', '10'])
    expect(pts).toHaveLength(3)
    expect(pts[2].value).toBe(2048)
  })
})
