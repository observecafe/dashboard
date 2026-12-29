import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import axios from 'axios'
import { isUnsupportedSqlError } from '@/api/insight'
import { MODULE_SPECS } from '../spec/modules'
import { buildGreptimeReleaseUrl } from '../spec/github-links'
import { parseSqlTimestampMs } from './info-schema-provider'
import { buildInsightSnapshot, createEmptyTelemetry } from './snapshot-builder'
import {
  BASELINE_MAX_AGE_MS,
  buildConfigProbeKey,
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

  it('extracts P0/P1 standalone telemetry (FD, jemalloc, WAL backlog, SST levels, OpenDAL P99, table_batcher)', async () => {
    const baseMs = 1_700_000_000_000
    const provider = new DirectMetricsProvider()
    provider.attachHost('http://localhost:4000')

    vi.spyOn(axios, 'get')
      .mockResolvedValueOnce(
        [
          'process_open_fds 850',
          'process_max_fds 1000',
          'process_threads 76',
          'process_virtual_memory_bytes 8589934592',
          'sys_jemalloc_allocated 104857600',
          'sys_jemalloc_resident 209715200',
          'sys_jemalloc_mapped 268435456',
          'greptime_runtime_threads_alive{thread_name="global-worker"} 18',
          'greptime_runtime_threads_idle{thread_name="global-worker"} 15',
          'greptime_table_batcher_pending_rows 120',
          'greptime_table_operator_mirror_pending_rows 45',
          'raft_engine_log_file_count{type="append"} 4',
          'raft_engine_log_entry_count{type="append"} 512',
          'raft_engine_memory_usage 16384',
          'greptime_mito_region_sst_files{level="0",region_id="1"} 3',
          'greptime_mito_region_sst_files{level="1",region_id="1"} 12',
          'greptime_mito_region_compaction_progress{region_id="1"} 0.8',
          'greptime_mito_region_compaction_progress{region_id="2"} 0.4',
          'greptime_mito_in_progress_scan{partition="0",type="SeqScan"} 2',
          'greptime_mito_read_sst_count_sum 10',
          'greptime_mito_read_sst_count_count 5',
          'greptime_mito_cache_eviction{cause="size",type="page"} 10',
          'opendal_operation_duration_seconds_bucket{operation="read",scheme="s3",le="0.1"} 10',
          'opendal_operation_duration_seconds_bucket{operation="read",scheme="s3",le="0.5"} 10',
          'opendal_operation_duration_seconds_bucket{operation="read",scheme="s3",le="+Inf"} 10',
          'opendal_operation_duration_seconds_count{operation="read",scheme="s3"} 10',
          'opendal_operation_executing{operation="read",scheme="s3"} 3',
          'greptime_gc_ref_file_count 24',
          'greptime_workload_scheduler_enabled 1',
          'greptime_workload_scheduler_queued_tasks{workload="query"} 4',
        ].join('\n') as any
      )
      .mockResolvedValueOnce(
        [
          'process_open_fds 850',
          'process_max_fds 1000',
          'process_threads 76',
          'process_virtual_memory_bytes 8589934592',
          'sys_jemalloc_allocated 104857600',
          'sys_jemalloc_resident 209715200',
          'sys_jemalloc_mapped 268435456',
          'greptime_runtime_threads_alive{thread_name="global-worker"} 18',
          'greptime_runtime_threads_idle{thread_name="global-worker"} 15',
          'greptime_table_batcher_pending_rows 120',
          'greptime_table_operator_mirror_pending_rows 45',
          'raft_engine_log_file_count{type="append"} 4',
          'raft_engine_log_entry_count{type="append"} 512',
          'raft_engine_memory_usage 16384',
          'greptime_mito_region_sst_files{level="0",region_id="1"} 3',
          'greptime_mito_region_sst_files{level="1",region_id="1"} 12',
          'greptime_mito_region_compaction_progress{region_id="1"} 0.8',
          'greptime_mito_region_compaction_progress{region_id="2"} 0.4',
          'greptime_mito_in_progress_scan{partition="0",type="SeqScan"} 2',
          'greptime_mito_read_sst_count_sum 25',
          'greptime_mito_read_sst_count_count 10',
          'greptime_mito_cache_eviction{cause="size",type="page"} 40',
          'opendal_operation_duration_seconds_bucket{operation="read",scheme="s3",le="0.1"} 15',
          'opendal_operation_duration_seconds_bucket{operation="read",scheme="s3",le="0.5"} 20',
          'opendal_operation_duration_seconds_bucket{operation="read",scheme="s3",le="+Inf"} 20',
          'opendal_operation_duration_seconds_count{operation="read",scheme="s3"} 20',
          'opendal_operation_executing{operation="read",scheme="s3"} 3',
          'greptime_gc_ref_file_count 24',
          'greptime_workload_scheduler_enabled 1',
          'greptime_workload_scheduler_queued_tasks{workload="query"} 4',
        ].join('\n') as any
      )

    const nowSpy = vi.spyOn(Date, 'now')
    nowSpy.mockReturnValue(baseMs)
    await provider.sample()
    nowSpy.mockReturnValue(baseMs + 10_000)
    await provider.sample()

    const t = provider.extractTelemetry()
    expect(t.openFds).toBe(850)
    expect(t.maxFds).toBe(1000)
    expect(t.processThreads).toBe(76)
    expect(t.processVirtualMemBytes).toBe(8589934592)
    expect(t.jemallocAllocatedBytes).toBe(104857600)
    expect(t.jemallocMappedBytes).toBe(268435456)
    expect(t.threadsAliveByPool['global-worker']).toBe(18)
    expect(t.threadsIdleByPool['global-worker']).toBe(15)
    expect(t.hasPrwMetrics).toBe(true)
    expect(t.prwPendingRows).toBe(120)
    expect(t.flowMirrorPendingRows).toBe(45)
    expect(t.walLogFileCount).toBe(4)
    expect(t.walLogEntryCount).toBe(512)
    expect(t.sstFilesByLevel['0']).toBe(3)
    expect(t.sstFilesByLevel['1']).toBe(12)
    expect(t.regionCompactionProgressAvgPct).toBeCloseTo(60, 1)
    expect(t.regionCompactionProgressMinPct).toBeCloseTo(40, 1)
    expect(t.inProgressScans).toBe(2)
    expect(t.readSstCountAvg).toBeCloseTo(3, 1) // (25-10)/(10-5)
    expect(t.cacheSizeEvictionByType.page).toBeCloseTo(3, 1) // (40-10)/10s
    expect(t.opendalP99MsByOp.read).toBeGreaterThan(400)
    expect(t.opendalExecutingByOp.read).toBe(3)
    expect(t.gcRefFileCount).toBe(24)
    expect(t.workloadSchedulerEnabled).toBe(true)
    expect(t.workloadSchedulerQueuedByWorkload.query).toBe(4)
  })

  it('hydrates cached baseline frame on page reload for instant first-sample delta rates and expires after 5m', async () => {
    const baseMs = 1_700_000_000_000
    const nowSpy = vi.spyOn(Date, 'now')
    const p1 = new DirectMetricsProvider()
    p1.attachHost('http://localhost:4000')

    vi.spyOn(axios, 'get')
      .mockResolvedValueOnce(
        '# HELP greptime_table_operator_ingest_rows rows\n# TYPE greptime_table_operator_ingest_rows counter\ngreptime_table_operator_ingest_rows 100\n' as any
      )
      .mockResolvedValueOnce('greptime_table_operator_ingest_rows 400\n' as any)
      .mockResolvedValueOnce('greptime_table_operator_ingest_rows 900\n' as any)

    nowSpy.mockReturnValue(baseMs)
    await p1.sample()
    expect(p1.hasDelta).toBe(false)

    // Simulate F5 reload 10s later: baseline frame hydrates, so the very first sample yields delta rates!
    nowSpy.mockReturnValue(baseMs + 10_000)
    const reloaded = new DirectMetricsProvider()
    reloaded.attachHost('http://localhost:4000')
    expect(reloaded.hasDelta).toBe(false) // 1 hydrated frame so far
    await reloaded.sample()
    expect(reloaded.sampleCount).toBe(1)
    expect(reloaded.hasDelta).toBe(true)
    expect(reloaded.extractTelemetry().ingestRowsRate).toBeCloseTo(30, 1) // (400-100)/10s

    // Simulate reload after BASELINE_MAX_AGE_MS (5 min): stale baseline discarded cleanly
    nowSpy.mockReturnValue(baseMs + 10_000 + BASELINE_MAX_AGE_MS + 1000)
    const expired = new DirectMetricsProvider()
    expired.attachHost('http://localhost:4000')
    await expired.sample()
    expect(expired.hasDelta).toBe(false)
    expect(expired.extractTelemetry().ingestRowsRate).toBeNull()
  })

  it('extracts HTTP 4xx separately, avoids pipeline_original double-miss, filters flush total P99, and excludes nested F6 stages in trend', async () => {
    const baseMs = 1_700_000_000_000
    const provider = new DirectMetricsProvider()
    provider.attachHost('http://localhost:4000')

    vi.spyOn(axios, 'get')
      .mockResolvedValueOnce(
        [
          'greptime_servers_http_requests_elapsed_count{code="200",path="/v1/sql"} 100',
          'greptime_servers_http_requests_elapsed_count{code="400",path="/v1/sql"} 10',
          'greptime_servers_http_requests_elapsed_count{code="500",path="/v1/sql"} 0',
          'greptime_frontend_cache_hit{type="pipeline"} 10',
          'greptime_frontend_cache_miss{type="pipeline"} 2',
          'greptime_frontend_cache_hit{type="pipeline_original"} 0',
          'greptime_frontend_cache_miss{type="pipeline_original"} 2',
          'greptime_mito_flush_elapsed_bucket{type="compact_memtable",le="0.001"} 10',
          'greptime_mito_flush_elapsed_bucket{type="compact_memtable",le="+Inf"} 10',
          'greptime_mito_flush_elapsed_bucket{type="total",le="0.001"} 0',
          'greptime_mito_flush_elapsed_bucket{type="total",le="0.05"} 10',
          'greptime_mito_flush_elapsed_bucket{type="total",le="+Inf"} 10',
          'greptime_query_stage_elapsed_sum{stage="execute_plan"} 0.1',
          'greptime_query_stage_elapsed_count{stage="execute_plan"} 10',
          'greptime_query_stage_elapsed_sum{stage="merge_scan_poll"} 0.05',
          'greptime_query_stage_elapsed_count{stage="merge_scan_poll"} 10',
          'greptime_query_stage_elapsed_sum{stage="build_physicalplan"} 0.02',
          'greptime_query_stage_elapsed_count{stage="build_physicalplan"} 10',
        ].join('\n') as any
      )
      .mockResolvedValueOnce(
        [
          'greptime_servers_http_requests_elapsed_count{code="200",path="/v1/sql"} 200',
          'greptime_servers_http_requests_elapsed_count{code="400",path="/v1/sql"} 40',
          'greptime_servers_http_requests_elapsed_count{code="500",path="/v1/sql"} 0',
          'greptime_frontend_cache_hit{type="pipeline"} 18',
          'greptime_frontend_cache_miss{type="pipeline"} 4',
          'greptime_frontend_cache_hit{type="pipeline_original"} 0',
          'greptime_frontend_cache_miss{type="pipeline_original"} 4',
          'greptime_mito_flush_elapsed_bucket{type="compact_memtable",le="0.001"} 20',
          'greptime_mito_flush_elapsed_bucket{type="compact_memtable",le="+Inf"} 20',
          'greptime_mito_flush_elapsed_bucket{type="total",le="0.001"} 0',
          'greptime_mito_flush_elapsed_bucket{type="total",le="0.05"} 20',
          'greptime_mito_flush_elapsed_bucket{type="total",le="+Inf"} 20',
          'greptime_query_stage_elapsed_sum{stage="execute_plan"} 0.3',
          'greptime_query_stage_elapsed_count{stage="execute_plan"} 20',
          'greptime_query_stage_elapsed_sum{stage="merge_scan_poll"} 0.15',
          'greptime_query_stage_elapsed_count{stage="merge_scan_poll"} 20',
          'greptime_query_stage_elapsed_sum{stage="build_physicalplan"} 0.06',
          'greptime_query_stage_elapsed_count{stage="build_physicalplan"} 20',
        ].join('\n') as any
      )

    const nowSpy = vi.spyOn(Date, 'now')
    nowSpy.mockReturnValue(baseMs)
    await provider.sample()
    nowSpy.mockReturnValue(baseMs + 10_000)
    await provider.sample()

    const t = provider.extractTelemetry()
    expect(t.http4xxRate).toBeCloseTo(3, 1) // (40-10)/10s
    expect(t.http5xxRate).toBe(0)
    // True pipeline hit rate: 8 / (8 + 2) = 80%, NOT 8 / (8 + 2 + 2) = 66.7%
    expect(t.pipelineCacheHitPct).toBeCloseTo(80, 1)
    expect(t.pipelineCacheLookupRate).toBeCloseTo(1, 1)
    // Flush P99 uses type="total" bucket (0.001..0.05 -> ~49.5ms), not diluted by compact_memtable
    expect(t.flushP99Ms).toBeGreaterThan(40)
    // F6 trend uses execute_plan (20ms) and ignores nested merge_scan_poll & build_physicalplan
    expect(provider.getModuleTrend('F6').map((p) => p.value)).toEqual([20])
  })

  it('derives aligned business Live Trend KPIs per module, purges v1 trends, and enriches SQL-backed KPIs', async () => {
    // Every module spec must expose localized Live Trend labels
    Object.values(MODULE_SPECS).forEach((spec) => {
      expect(spec.trendMetric?.label.length).toBeGreaterThan(0)
      expect(spec.trendMetric?.labelZh.length).toBeGreaterThan(0)
    })

    // Seed legacy v1 cache to verify clean purge on attachHost
    sessionStorage.setItem('greptimedb_insight_trends_v1:http://localhost:4000', JSON.stringify({ D10: [[1, 99999]] }))

    const baseMs = 1_700_000_000_000
    const provider = new DirectMetricsProvider()
    provider.attachHost('http://localhost:4000')
    expect(sessionStorage.getItem('greptimedb_insight_trends_v1:http://localhost:4000')).toBeNull()

    vi.spyOn(axios, 'get')
      .mockResolvedValueOnce(
        [
          'greptime_servers_http_requests_elapsed_count{code="200",path="/v1/sql"} 100',
          'greptime_servers_http_requests_elapsed_count{code="200",path="/metrics"} 50',
          'greptime_servers_mysql_query_elapsed_count{db="public"} 10',
          'greptime_servers_http_logs_ingestion_counter{db="public"} 100',
          'greptime_servers_loki_logs_ingestion_counter{db="public"} 50',
          'greptime_servers_prometheus_remote_write_samples{db="public"} 200',
          'greptime_mito_request_wait_time_bucket{worker="0",le="0.01"} 0',
          'greptime_mito_request_wait_time_bucket{worker="0",le="0.05"} 10',
          'greptime_mito_request_wait_time_bucket{worker="0",le="+Inf"} 10',
          'greptime_index_apply_elapsed_bucket{type="inverted_index",le="0.01"} 0',
          'greptime_index_apply_elapsed_bucket{type="inverted_index",le="0.02"} 10',
          'greptime_index_apply_elapsed_bucket{type="inverted_index",le="+Inf"} 10',
          'greptime_mito_cache_hit{type="page"} 90',
          'greptime_mito_cache_miss{type="page"} 10',
          'greptime_runtime_threads_alive 40',
          'greptime_runtime_threads_idle 30',
        ].join('\n') as any
      )
      .mockResolvedValueOnce(
        [
          'greptime_servers_http_requests_elapsed_count{code="200",path="/v1/sql"} 200',
          'greptime_servers_http_requests_elapsed_count{code="200",path="/metrics"} 500',
          'greptime_servers_mysql_query_elapsed_count{db="public"} 60',
          'greptime_servers_http_logs_ingestion_counter{db="public"} 400',
          'greptime_servers_loki_logs_ingestion_counter{db="public"} 250',
          'greptime_servers_prometheus_remote_write_samples{db="public"} 1200',
          'greptime_mito_request_wait_time_bucket{worker="0",le="0.01"} 0',
          'greptime_mito_request_wait_time_bucket{worker="0",le="0.05"} 20',
          'greptime_mito_request_wait_time_bucket{worker="0",le="+Inf"} 20',
          'greptime_index_apply_elapsed_bucket{type="inverted_index",le="0.01"} 0',
          'greptime_index_apply_elapsed_bucket{type="inverted_index",le="0.02"} 20',
          'greptime_index_apply_elapsed_bucket{type="inverted_index",le="+Inf"} 20',
          'greptime_mito_cache_hit{type="page"} 180',
          'greptime_mito_cache_miss{type="page"} 20',
          'greptime_runtime_threads_alive 40',
          'greptime_runtime_threads_idle 20',
        ].join('\n') as any
      )

    const nowSpy = vi.spyOn(Date, 'now')
    nowSpy.mockReturnValue(baseMs)
    await provider.sample()
    nowSpy.mockReturnValue(baseMs + 10_000)
    await provider.sample()

    // F1 sums non-health HTTP (10/s) + MySQL (5/s) = 15 req/s (ignoring /metrics scrape burst)
    expect(provider.getModuleTrend('F1').map((p) => p.value)).toEqual([15])
    // F3 records PRW samples rate (1000/10s = 100 samples/s)
    expect(provider.getModuleTrend('F3').map((p) => p.value)).toEqual([100])
    // F4 sums HTTP logs (30/s) + Loki (20/s) = 50 docs/s
    expect(provider.getModuleTrend('F4').map((p) => p.value)).toEqual([50])
    // D3 records Max Worker Wait P99 in ms (~49.6ms)
    expect(provider.getModuleTrend('D3')[0].value).toBeGreaterThan(40)
    // D10 records Max Index Apply P99 in ms (~19.9ms)
    expect(provider.getModuleTrend('D10')[0].value).toBeGreaterThan(15)
    // D11 records Page Cache Hit Rate % (90 / 100 = 90%)
    expect(provider.getModuleTrend('D11').map((p) => p.value)).toEqual([90])
    // D16 records Runtime Idle Ratio % (30/40 = 75%, then 20/40 = 50%)
    expect(provider.getModuleTrend('D16').map((p) => p.value)).toEqual([75, 50])

    // Snapshot enrichment populates SQL-backed CPU%, Active Queries, and Persisted Storage Used
    const snap = buildInsightSnapshot({
      telemetry: createEmptyTelemetry(),
      info: {
        deployMode: 'standalone',
        nodeCount: 1,
        hostname: 'node',
        addr: '127.0.0.1:4000',
        version: '1.4.0',
        gitCommit: 'abc',
        uptime: '1m',
        startTimeMs: null,
        cpuUsedMillicores: 1200,
        cpuTotalMillicores: 4000, // 30%
        memUsedBytes: null,
        memTotalBytes: null,
        databases: 1,
        tables: 5,
        totalRegions: 10,
        leaderRegions: 10,
        followerRegions: 0,
        totalRows: 100,
        totalDiskBytes: 5_000_000,
        sstBytes: 2_000_000,
        sstNum: 4,
        indexBytes: 100_000,
        manifestBytes: 400_000,
        memtableBytes: 1_000_000,
        activeProcedures: 0,
        flowsCount: 0,
        compactionTasksCount: 0,
        runningQueries: [{ id: '1', query: 'SELECT 1', elapsedMs: 12, client: 'http' }],
      },
      limits: { writeBufferMB: null, queryMemoryMB: null, scanMemoryMB: null, writeCacheGB: null },
      activeSource: 'metrics',
      sampleCount: 2,
      isSamplingRates: false,
    })
    provider.enrichTrendsFromSnapshot(snap)
    expect(provider.getModuleTrend('host_resources').map((p) => p.value)).toEqual([30])
    expect(provider.getModuleTrend('F2').map((p) => p.value)).toEqual([1])
    expect(provider.getModuleTrend('storage').map((p) => p.value)).toEqual([2_500_000])
    // Verify dedicated PROCESS, Ingress Read/Error, and Local Write Cache Live Trends
    const p2 = new DirectMetricsProvider()
    p2.attachHost('http://localhost:4001')
    vi.spyOn(axios, 'get')
      .mockResolvedValueOnce(
        [
          'greptime_cgroups_memory_usage_bytes 4294967296',
          'sys_jemalloc_allocated 536870912',
          'process_open_fds 48',
          'greptime_mito_cache_bytes{type="file"} 104857600',
          'greptime_servers_http_sql_elapsed_count{db="public"} 10',
          'greptime_servers_http_requests_elapsed_count{code="400",path="/v1/sql"} 2',
        ].join('\n') as any
      )
      .mockResolvedValueOnce(
        [
          'greptime_cgroups_memory_usage_bytes 4294967296',
          'sys_jemalloc_allocated 536870912',
          'process_open_fds 48',
          'greptime_mito_cache_bytes{type="file"} 104857600',
          'greptime_servers_http_sql_elapsed_count{db="public"} 60',
          'greptime_servers_http_requests_elapsed_count{code="400",path="/v1/sql"} 12',
        ].join('\n') as any
      )
    nowSpy.mockReturnValue(baseMs + 20_000)
    await p2.sample()
    nowSpy.mockReturnValue(baseMs + 30_000)
    await p2.sample()
    expect(p2.getModuleTrend('process_memory')[0].value).toBe(4294967296)
    expect(p2.getModuleTrend('process_heap')[0].value).toBe(536870912)
    expect(p2.getModuleTrend('process_fds')[0].value).toBe(48)
    expect(p2.getModuleTrend('storage_wcache')[0].value).toBe(104857600)
    expect(p2.getModuleTrend('ingress_read').map((p) => p.value)).toEqual([5]) // (60-10)/10s
    expect(p2.getModuleTrend('ingress_error').map((p) => p.value)).toEqual([1]) // (12-2)/10s
  })

  it('detects S3 opendalScheme on the very first sample while ignoring local fs write_cache', async () => {
    const p = new DirectMetricsProvider()
    vi.spyOn(axios, 'get').mockResolvedValueOnce(
      [
        'opendal_operation_duration_seconds_count{operation="write",root="/greptimedb_data/write_cache",scheme="fs"} 40',
        'opendal_operation_duration_seconds_count{operation="write",root="/data/",scheme="s3"} 12',
      ].join('\n') as any
    )
    expect(await p.sample()).toBe(true)
    expect(p.extractTelemetry().opendalScheme).toBe('s3')
  })

  it('excludes virtual information_schema misses on table_cache/table_name_cache from metaCacheHitPct', async () => {
    const p = new DirectMetricsProvider()
    const nowSpy = vi.spyOn(Date, 'now')
    const baseMs = 1_750_000_000_000
    vi.spyOn(axios, 'get')
      .mockResolvedValueOnce(
        [
          'greptime_meta_cache_container_cache_get{name="table_cache"} 100',
          'greptime_meta_cache_container_cache_miss{name="table_cache"} 100',
          'greptime_meta_cache_container_cache_get{name="table_name_cache"} 100',
          'greptime_meta_cache_container_cache_miss{name="table_name_cache"} 100',
          'greptime_meta_cache_container_cache_get{name="table_schema_name_cache"} 40',
          'greptime_meta_cache_container_cache_miss{name="table_schema_name_cache"} 40',
          'greptime_meta_cache_container_cache_get{name="table_route_cache"} 200',
          'greptime_meta_cache_container_cache_miss{name="table_route_cache"} 2',
        ].join('\n') as any
      )
      .mockResolvedValueOnce(
        [
          'greptime_meta_cache_container_cache_get{name="table_cache"} 180',
          'greptime_meta_cache_container_cache_miss{name="table_cache"} 180',
          'greptime_meta_cache_container_cache_get{name="table_name_cache"} 180',
          'greptime_meta_cache_container_cache_miss{name="table_name_cache"} 180',
          'greptime_meta_cache_container_cache_get{name="table_schema_name_cache"} 80',
          'greptime_meta_cache_container_cache_miss{name="table_schema_name_cache"} 80',
          'greptime_meta_cache_container_cache_get{name="table_route_cache"} 300',
          'greptime_meta_cache_container_cache_miss{name="table_route_cache"} 4',
        ].join('\n') as any
      )
    nowSpy.mockReturnValue(baseMs)
    await p.sample()
    nowSpy.mockReturnValue(baseMs + 10_000)
    await p.sample()
    const t = p.extractTelemetry()
    expect(t.metaCacheHitPct).toBeCloseTo(98, 1)
    expect(t.metaCacheLookupRate).toBeCloseTo(10, 1)
  })

  it('captures OpenDAL HTTP connection and 5xx errors while ignoring 404/NotFound and local fs write-cache noise on S3', async () => {
    const p = new DirectMetricsProvider()
    const nowSpy = vi.spyOn(Date, 'now')
    const baseMs = 1_750_000_000_000
    vi.spyOn(axios, 'get')
      .mockResolvedValueOnce(
        [
          'opendal_operation_duration_seconds_count{operation="write",scheme="s3"} 10',
          'opendal_operation_errors_total{error="Unexpected",operation="read",root="/greptimedb_data/write_cache",scheme="fs"} 100',
          'opendal_operation_errors_total{error="NotFound",scheme="s3"} 5',
          'opendal_http_status_errors_total{scheme="s3",status_code="404"} 5',
          'opendal_http_connection_errors_total{operation="write",scheme="s3"} 0',
          'opendal_http_status_errors_total{scheme="s3",status_code="503"} 0',
        ].join('\n') as any
      )
      .mockResolvedValueOnce(
        [
          'opendal_operation_duration_seconds_count{operation="write",scheme="s3"} 20',
          'opendal_operation_errors_total{error="Unexpected",operation="read",root="/greptimedb_data/write_cache",scheme="fs"} 140',
          'opendal_operation_errors_total{error="NotFound",scheme="s3"} 15',
          'opendal_http_status_errors_total{scheme="s3",status_code="404"} 15',
          'opendal_http_connection_errors_total{operation="write",scheme="s3"} 6',
          'opendal_http_status_errors_total{scheme="s3",status_code="503"} 4',
        ].join('\n') as any
      )
    nowSpy.mockReturnValue(baseMs)
    await p.sample()
    nowSpy.mockReturnValue(baseMs + 10_000)
    await p.sample()
    // 6 conn errors + 4 HTTP 503 errors over 10s = 1.0/s; 404/NotFound and fs write_cache noise ignored
    expect(p.extractTelemetry().opendalErrorRate).toBeCloseTo(1.0, 2)
  })

  it('persists 60s window baseline anchor so rapid F5 reload avoids 0-row micro-window dip', async () => {
    const host = 'http://localhost:4000/f5-smooth'
    const nowSpy = vi.spyOn(Date, 'now')
    const baseMs = 1_760_000_000_000

    const p1 = new DirectMetricsProvider()
    p1.attachHost(host)
    vi.spyOn(axios, 'get')
      .mockResolvedValueOnce('greptime_table_operator_ingest_rows 1000\n' as any)
      .mockResolvedValueOnce('greptime_table_operator_ingest_rows 2000\n' as any)
    nowSpy.mockReturnValue(baseMs)
    await p1.sample()
    nowSpy.mockReturnValue(baseMs + 10_000)
    await p1.sample()

    // Simulate F5 reload just 300ms later (0 new rows written during those 300ms)
    const p2 = new DirectMetricsProvider()
    p2.attachHost(host)
    vi.spyOn(axios, 'get').mockResolvedValueOnce('greptime_table_operator_ingest_rows 2000\n' as any)
    nowSpy.mockReturnValue(baseMs + 10_300)
    await p2.sample()
    // Should compute (2000 - 1000) / 10.3s ≈ 97 rows/s instead of (2000 - 2000) / 0.3s = 0 rows/s!
    expect(p2.extractTelemetry().ingestRowsRate).toBeGreaterThan(90)
  })
})

describe('GitHub version tag link helper', () => {
  it('builds valid GreptimeDB release tag URLs while rejecting non-release or invalid inputs', () => {
    expect(buildGreptimeReleaseUrl('1.4.0-beta.3')).toBe(
      'https://github.com/GreptimeTeam/greptimedb/releases/tag/v1.4.0-beta.3'
    )
    expect(buildGreptimeReleaseUrl('v1.0.0')).toBe('https://github.com/GreptimeTeam/greptimedb/releases/tag/v1.0.0')
    expect(buildGreptimeReleaseUrl('1.2.3-rc.1')).toBe(
      'https://github.com/GreptimeTeam/greptimedb/releases/tag/v1.2.3-rc.1'
    )
    expect(buildGreptimeReleaseUrl('1.4.0-nightly.20260101')).toBeNull()
    expect(buildGreptimeReleaseUrl('unknown')).toBeNull()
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

describe('buildConfigProbeKey (hot-restart & storage backend switch)', () => {
  it('changes when process start time or opendalScheme changes even on the same host and version', () => {
    const k1 = buildConfigProbeKey(
      'http://localhost:4000',
      { hostname: 'mac-mini', version: '1.4.0-beta.3', startTimeMs: 1_760_000_000_000 },
      { processStartTimeSecs: 1_760_000_000, opendalScheme: 'fs' }
    )
    const kSame = buildConfigProbeKey(
      'http://localhost:4000',
      { hostname: 'mac-mini', version: '1.4.0-beta.3', startTimeMs: 1_760_000_000_000 },
      { processStartTimeSecs: 1_760_000_000, opendalScheme: 'fs' }
    )
    const kRestarted = buildConfigProbeKey(
      'http://localhost:4000',
      { hostname: 'mac-mini', version: '1.4.0-beta.3', startTimeMs: 1_760_000_060_000 },
      { processStartTimeSecs: 1_760_000_060, opendalScheme: 's3' }
    )
    expect(k1).toBe(kSame)
    expect(kRestarted).not.toBe(k1)
  })
})

describe('parseSqlTimestampMs (Safari/WebKit strict ISO timestamp parsing)', () => {
  it('parses numeric seconds/milliseconds and space-separated SQL timestamps', () => {
    expect(parseSqlTimestampMs(1_760_000_000)).toBe(1_760_000_000_000)
    expect(parseSqlTimestampMs(1_760_000_000_123)).toBe(1_760_000_000_123)
    expect(parseSqlTimestampMs('2026-12-29 07:31:00Z')).toBe(Date.parse('2026-12-29T07:31:00Z'))
    expect(parseSqlTimestampMs('2026-12-29 07:31:00')).toBe(Date.parse('2026-12-29T07:31:00'))
    expect(parseSqlTimestampMs('')).toBeNull()
  })
})
