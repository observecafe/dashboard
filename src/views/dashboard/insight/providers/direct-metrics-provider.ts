import { fetchInsightDirectMetrics, fetchInsightRunningConfig } from '@/api/insight'
import { readJSON, removeKey, sessionStore, writeJSON } from '@/utils/storage'
import type { InsightLimits, InsightSnapshot, TrendPoint } from '../types'
import { MetricsRingBuffer, parsePrometheusText } from './prom-text-parser'
import { createEmptyTelemetry, type TelemetryMetrics } from './telemetry'

export const TREND_WINDOW_MS = 2 * 60 * 60 * 1000
export const MIN_TREND_POINTS = 60
export const MAX_TREND_POINTS = 1440
export const BASELINE_MAX_AGE_MS = 5 * 60 * 1000
const BASELINE_MAX_BYTES = 1_000_000
const LEGACY_TREND_STORAGE_PREFIXES = ['greptimedb_insight_trends_v1:', 'greptimedb_insight_trends_v2:']
const TREND_STORAGE_PREFIX = 'greptimedb_insight_trends_v3:'
const BASELINE_STORAGE_PREFIX = 'greptimedb_insight_baseline_v1:'

function stripPrometheusComments(text: string): string {
  const out: string[] = []
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim()
    if (line && !line.startsWith('#')) {
      out.push(line)
    }
  }
  return out.join('\n')
}

/**
 * Compute adaptive per-module trend point capacity for a 2-hour observation window:
 * - 5s  -> 1440 pts (2h)
 * - 10s ->  720 pts (2h)
 * - 30s ->  240 pts (2h)
 */
export function computeAdaptiveTrendCap(refreshIntervalMs: number): number {
  if (!Number.isFinite(refreshIntervalMs) || refreshIntervalMs <= 0) {
    return Math.ceil(TREND_WINDOW_MS / 10_000)
  }
  const raw = Math.ceil(TREND_WINDOW_MS / Math.max(refreshIntervalMs, 5000))
  return Math.min(MAX_TREND_POINTS, Math.max(MIN_TREND_POINTS, raw))
}

function roundTrendValue(val: number): number {
  if (!Number.isFinite(val)) return 0
  return Math.abs(val) >= 100 ? Math.round(val * 10) / 10 : Math.round(val * 1000) / 1000
}

function secToMs(val: number | null): number | null {
  return val !== null && Number.isFinite(val) ? val * 1000 : null
}

function mapSecToMs(map: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {}
  Object.keys(map).forEach((k) => {
    out[k] = map[k] * 1000
  })
  return out
}

function parseHumanSizeToMB(raw: string): number | null {
  const match = raw.trim().match(/^(\d+(?:\.\d+)?)\s*(B|KB|KiB|MB|MiB|GB|GiB|TB|TiB)?$/i)
  if (!match) return null
  const num = Number(match[1])
  if (!Number.isFinite(num)) return null
  const unit = (match[2] || 'B').toUpperCase()
  if (unit === 'B') return Math.round(num / (1024 * 1024))
  if (unit === 'KB' || unit === 'KIB') return Math.round(num / 1024)
  if (unit === 'MB' || unit === 'MIB') return Math.round(num)
  if (unit === 'GB' || unit === 'GIB') return Math.round(num * 1024)
  if (unit === 'TB' || unit === 'TIB') return Math.round(num * 1024 * 1024)
  return null
}

function sumDefinedValues(...vals: Array<number | null | undefined>): number | null {
  let sum = 0
  let any = false
  for (let i = 0; i < vals.length; i += 1) {
    const v = vals[i]
    if (v !== null && v !== undefined && Number.isFinite(v)) {
      sum += v
      any = true
    }
  }
  return any ? sum : null
}

function sumMatchingMap(map: Record<string, number>, pattern: RegExp): number | null {
  let sum = 0
  let any = false
  Object.keys(map).forEach((k) => {
    if (pattern.test(k) && Number.isFinite(map[k])) {
      sum += map[k]
      any = true
    }
  })
  return any ? sum : null
}

function maxDefinedValues(vals: Array<number | null | undefined>): number | null {
  let max: number | null = null
  for (let i = 0; i < vals.length; i += 1) {
    const v = vals[i]
    if (v !== null && v !== undefined && Number.isFinite(v)) {
      max = max === null ? v : Math.max(max, v)
    }
  }
  return max
}

const F6_NON_ADDITIVE_STAGES = new Set(['build_physicalplan', 'merge_scan_poll', 'Insert Into'])
const D4_WRITE_STAGES = ['prepare_ctx', 'write_wal', 'write_memtable']
const D9_READ_STAGES = [
  'prepare_scan',
  'build_parts',
  'build_reader',
  'scan_memtable',
  'fetch_pages',
  'flat_merge',
  'yield',
]

function sumStageMapMs(
  map: Record<string, number>,
  opts: { allowList?: string[]; exclude?: Set<string> } = {}
): number | null {
  if (map.total !== undefined && Number.isFinite(map.total)) {
    return map.total
  }
  const keys = opts.allowList ?? Object.keys(map).filter((k) => !opts.exclude?.has(k))
  let sum = 0
  let any = false
  keys.forEach((k) => {
    const v = map[k]
    if (v !== undefined && Number.isFinite(v) && v > 0) {
      sum += v
      any = true
    }
  })
  return any ? sum : null
}

/**
 * Weighted hit rate across all core Mito data/index caches (excluding dynamic `*_result` query caches).
 * Always aggregates the same cache set so the trend series never jumps between different cache types.
 */
function computeCoreCacheHitPct(t: TelemetryMetrics): number | null {
  let totalHit = 0
  let totalMiss = 0
  Object.keys(t.cacheHitByType).forEach((k) => {
    if (!/_result$/.test(k)) totalHit += t.cacheHitByType[k] ?? 0
  })
  Object.keys(t.cacheMissByType).forEach((k) => {
    if (!/_result$/.test(k)) totalMiss += t.cacheMissByType[k] ?? 0
  })
  return totalHit + totalMiss > 0 ? (totalHit / (totalHit + totalMiss)) * 100 : null
}

/**
 * Derive each L3 module's single canonical Live Trend scalar directly from
 * extracted TelemetryMetrics so chart curves stay 1:1 aligned with card KPIs.
 */
function extractTelemetryTrendValues(t: TelemetryMetrics): Record<string, number | null> {
  const otlpRows = sumDefinedValues(t.otlpMetricsRate, t.otlpLogsRate, t.otlpTracesRate)
  const logsDocs = sumDefinedValues(t.logsHttpRate, t.lokiLogsRate, t.esDocsRate)
  const totalWriteRows =
    t.ingestRowsRate ?? t.mitoWriteRowsRate ?? sumDefinedValues(t.prwSamplesRate, otlpRows, logsDocs)
  const totalReadQps = sumDefinedValues(t.mysqlQps, t.pgQps, t.httpSqlQps, t.promqlQps, t.grpcQueryQps)
  const userErrorRate = sumDefinedValues(t.serversErrorRate, t.http5xxRate, t.http4xxRate)
  const putQps = sumMatchingMap(t.regionReqQpsByType, /^(put|puts|insert|inserts|row_insert|row_inserts)$/i)
  const bulkQps = sumMatchingMap(t.regionReqQpsByType, /bulk/i)
  const queryQps = sumMatchingMap(t.regionReqQpsByType, /^(query|scan|get)$/i) ?? t.mitoScanQps
  const threadsIdlePct =
    t.threadsIdle !== null && t.threadsAlive && t.threadsAlive > 0
      ? Math.min(100, (t.threadsIdle / t.threadsAlive) * 100)
      : null
  const opReadBytes = sumMatchingMap(t.opendalBytesByOp, /read/i)
  const opWriteBytes = sumMatchingMap(t.opendalBytesByOp, /write/i)
  const writeCacheBytes = sumDefinedValues(
    t.cacheBytesByType.file,
    t.cacheBytesByType.index,
    t.cacheBytesByType.manifest
  )

  return {
    host_resources: t.processCpuPct,
    process_memory: t.cgroupsMemBytes ?? t.processMemBytes,
    process_heap: t.jemallocAllocatedBytes,
    process_fds: t.openFds,
    ingress: totalWriteRows,
    ingress_read: totalReadQps,
    ingress_error: userErrorRate,
    F1: sumDefinedValues(t.httpQps, t.grpcQps, t.mysqlQps, t.pgQps),
    F2: t.processListGauge,
    F3: t.prwSamplesRate,
    F4: logsDocs,
    F5: t.ingestRowsRate ?? t.mitoWriteRowsRate,
    F6: sumStageMapMs(t.queryStageAvgMs, { exclude: F6_NON_ADDITIVE_STAGES }),
    F7: t.mergeScanRegions,
    F8: t.metaCacheHitPct ?? t.pipelineCacheHitPct,
    D1: sumDefinedValues(putQps, bulkQps, queryQps),
    D2: t.mitoRegionCount,
    D3: maxDefinedValues(Object.values(t.workerWaitP99Ms)),
    D4: sumStageMapMs(t.writeStageAvgMs, { allowList: D4_WRITE_STAGES }),
    D5: t.walWriteBytesRate,
    D6: t.writeBufferBytes,
    D7: t.flushBytesRate,
    D8: sumDefinedValues(t.compactionInputBytesRate, t.compactionOutputBytesRate),
    D9: sumStageMapMs(t.readStageAvgMs, { allowList: D9_READ_STAGES }),
    D10: maxDefinedValues(Object.values(t.indexApplyP99MsByType)),
    D11: computeCoreCacheHitPct(t),
    D12: t.manifestP99Ms,
    D13: sumDefinedValues(opReadBytes, opWriteBytes),
    D14: t.gcDeletedFilesRate,
    D16: threadsIdlePct,
    storage_wcache: writeCacheBytes,
    FL1: t.flowDirtyWindows,
    FL2: t.flowBatchQueryP99Ms,
    FL3: t.flowInRowsRate,
  }
}

export class DirectMetricsProvider {
  /** Only keep the latest 2 full `/metrics` snapshots in memory (< 3 MB) for delta rates & P99. */
  private readonly buffer = new MetricsRingBuffer(2)

  /** Lightweight per-module scalar trend history (`{ ts, value }`) bounded by 2h window & adaptive cap. */
  private readonly trends = new Map<string, TrendPoint[]>()

  /** Recent compact `/metrics` snapshots (<= 60s) so F5 reload restores a smooth rate window instead of a 0ms gap. */
  private readonly baselineHistory: Array<{ ts: number; compact: string }> = []

  private hostKey = ''

  private maxTrendPoints = computeAdaptiveTrendCap(10_000)

  private totalSamples = 0

  private lastSampleTs = 0

  private available: boolean | null = null

  attachHost(hostKey: string): void {
    const normalized = hostKey.trim()
    if (normalized === this.hostKey) return
    this.hostKey = normalized
    this.buffer.clear()
    this.trends.clear()
    this.baselineHistory.length = 0
    this.totalSamples = 0
    this.lastSampleTs = 0
    this.available = null
    // Drop legacy cached trends whose metric definitions/units changed in v3
    LEGACY_TREND_STORAGE_PREFIXES.forEach((prefix) => {
      removeKey(`${prefix}${this.hostKey}`, sessionStore())
    })
    this.hydrateBaselineFromSession()
    this.hydrateTrendsFromSession()
  }

  setRefreshInterval(refreshIntervalMs: number): void {
    if (!Number.isFinite(refreshIntervalMs) || refreshIntervalMs <= 0) return
    this.maxTrendPoints = computeAdaptiveTrendCap(refreshIntervalMs)
    this.pruneAllTrends(Date.now())
  }

  get trendCapacity(): number {
    return this.maxTrendPoints
  }

  reset(clearSessionStorage = false): void {
    this.buffer.clear()
    this.trends.clear()
    this.baselineHistory.length = 0
    this.totalSamples = 0
    this.available = null
    if (clearSessionStorage && this.hostKey) {
      removeKey(`${TREND_STORAGE_PREFIX}${this.hostKey}`, sessionStore())
      removeKey(`${BASELINE_STORAGE_PREFIX}${this.hostKey}`, sessionStore())
    }
  }

  get sampleCount(): number {
    return this.totalSamples
  }

  /** True once at least 2 frames exist (hydrated baseline + live sample, or 2 live samples). */
  get hasDelta(): boolean {
    return this.buffer.length >= 2
  }

  get isAvailable(): boolean | null {
    return this.available
  }

  /** Fetch one `/metrics` snapshot and push into the 2-frame delta buffer + scalar trend history. */
  async sample(): Promise<boolean> {
    try {
      const text = await fetchInsightDirectMetrics(8000)
      if (!text || text.trimStart().startsWith('<')) {
        // Guard against SPA HTML fallback returning index.html on 404
        this.available = false
        return false
      }
      const now = Date.now()
      this.buffer.push(parsePrometheusText(text, now))
      this.totalSamples += 1
      this.lastSampleTs = now
      this.available = true
      this.recordModuleTrends(now)
      this.persistTrendsToSession()
      this.persistBaselineToSession(now, text)
      return true
    } catch {
      this.available = false
      return false
    }
  }

  private pruneSeries(points: TrendPoint[], now: number): TrendPoint[] {
    const cutoff = now - TREND_WINDOW_MS
    let startIdx = 0
    while (startIdx < points.length && points[startIdx].ts < cutoff) {
      startIdx += 1
    }
    const recent = startIdx > 0 ? points.slice(startIdx) : points
    if (recent.length > this.maxTrendPoints) {
      return recent.slice(recent.length - this.maxTrendPoints)
    }
    return recent
  }

  private pruneAllTrends(now: number): void {
    this.trends.forEach((pts, id) => {
      const next = this.pruneSeries(pts, now)
      if (next.length > 0) {
        this.trends.set(id, next)
      } else {
        this.trends.delete(id)
      }
    })
  }

  private upsertTrendPoint(moduleId: string, value: number | null, ts: number): void {
    if (value === null || !Number.isFinite(value)) return
    const rounded = roundTrendValue(value)
    const existing = this.trends.get(moduleId) || []
    if (existing.length > 0 && existing[existing.length - 1].ts === ts) {
      existing[existing.length - 1] = { ts, value: rounded }
    } else {
      existing.push({ ts, value: rounded })
    }
    this.trends.set(moduleId, this.pruneSeries(existing, ts))
  }

  private recordModuleTrends(now: number): void {
    const telemetry = this.extractTelemetry()
    const values = extractTelemetryTrendValues(telemetry)
    Object.entries(values).forEach(([moduleId, val]) => {
      this.upsertTrendPoint(moduleId, val, now)
    })
  }

  /**
   * Upsert SQL-enriched snapshot KPIs (cluster_info CPU%, process_list Active Queries,
   * region_statistics Persisted Storage, D2 region fallback) onto the latest sample timestamp.
   */
  enrichTrendsFromSnapshot(snapshot: InsightSnapshot): void {
    const ts = this.lastSampleTs || Date.now()
    this.upsertTrendPoint('host_resources', snapshot.process.cpuPct, ts)
    this.upsertTrendPoint('process_memory', snapshot.process.memUsedBytes, ts)
    this.upsertTrendPoint('process_heap', snapshot.process.jemallocAllocatedBytes, ts)
    this.upsertTrendPoint('process_fds', snapshot.process.openFds, ts)
    this.upsertTrendPoint('ingress_error', snapshot.ingress.userErrorRate, ts)
    this.upsertTrendPoint('F2', snapshot.frontend.f2.activeQueries, ts)
    this.upsertTrendPoint('D2', snapshot.datanode.d2.mitoRegions, ts)
    this.upsertTrendPoint('storage', snapshot.storage.totalDiskBytes, ts)
    this.upsertTrendPoint('storage_wcache', snapshot.storage.writeCacheBytes, ts)
    this.persistTrendsToSession()
  }

  private hydrateBaselineFromSession(): void {
    if (!this.hostKey) return
    const stored = readJSON<{ ts: number; text: string }>(`${BASELINE_STORAGE_PREFIX}${this.hostKey}`, sessionStore())
    if (!stored || typeof stored.ts !== 'number' || typeof stored.text !== 'string') return
    const age = Date.now() - stored.ts
    if (age < 0 || age > BASELINE_MAX_AGE_MS) {
      removeKey(`${BASELINE_STORAGE_PREFIX}${this.hostKey}`, sessionStore())
      return
    }
    const parsed = parsePrometheusText(stored.text, stored.ts)
    if (parsed.metrics.size > 0) {
      this.buffer.push(parsed)
      this.baselineHistory.push({ ts: stored.ts, compact: stored.text })
    }
  }

  private persistBaselineToSession(ts: number, rawText: string): void {
    if (!this.hostKey) return
    const compact = stripPrometheusComments(rawText)
    if (!compact || compact.length > BASELINE_MAX_BYTES) {
      removeKey(`${BASELINE_STORAGE_PREFIX}${this.hostKey}`, sessionStore())
      return
    }
    this.baselineHistory.push({ ts, compact })
    // Keep frames within the 60s rate window (at least 1 entry) so F5 reload has a smooth multi-second dt
    while (this.baselineHistory.length > 1 && ts - this.baselineHistory[0].ts > 60_000) {
      this.baselineHistory.shift()
    }
    const anchor = this.baselineHistory[0]
    writeJSON(`${BASELINE_STORAGE_PREFIX}${this.hostKey}`, { ts: anchor.ts, text: anchor.compact }, sessionStore())
  }

  private hydrateTrendsFromSession(): void {
    if (!this.hostKey) return
    const stored = readJSON<Record<string, Array<[number, number]>>>(
      `${TREND_STORAGE_PREFIX}${this.hostKey}`,
      sessionStore()
    )
    if (!stored || typeof stored !== 'object') return
    const now = Date.now()
    Object.entries(stored).forEach(([moduleId, pairs]) => {
      if (!Array.isArray(pairs)) return
      const pts: TrendPoint[] = []
      pairs.forEach((pair) => {
        if (Array.isArray(pair) && pair.length === 2 && Number.isFinite(pair[0]) && Number.isFinite(pair[1])) {
          pts.push({ ts: pair[0] * 1000, value: pair[1] })
        }
      })
      const valid = this.pruneSeries(pts, now)
      if (valid.length > 0) {
        this.trends.set(moduleId, valid)
      }
    })
  }

  private persistTrendsToSession(): void {
    if (!this.hostKey) return
    const compact: Record<string, Array<[number, number]>> = {}
    this.trends.forEach((pts, moduleId) => {
      if (pts.length > 0) {
        compact[moduleId] = pts.map((p) => [Math.round(p.ts / 1000), p.value])
      }
    })
    writeJSON(`${TREND_STORAGE_PREFIX}${this.hostKey}`, compact, sessionStore())
  }

  /** Extract full TelemetryMetrics from the ring buffer using candidate fallback chains. */
  extractTelemetry(): TelemetryMetrics {
    const b = this.buffer
    const t = createEmptyTelemetry()
    if (!b.latest) return t

    // Process CPU / Mem / Allocator / Threads / FDs
    const cpuCoresRate = b.getCounterRate('process_cpu_seconds_total')
    const cpuLimitMilli = b.getGaugeSum('greptime_cpu_limit_in_millicores')
    t.cpuLimitMillicores = cpuLimitMilli
    if (cpuCoresRate !== null && cpuLimitMilli && cpuLimitMilli > 0) {
      t.processCpuPct = Math.min(100, ((cpuCoresRate * 1000) / cpuLimitMilli) * 100)
    } else if (cpuCoresRate !== null) {
      t.processCpuPct = Math.min(100, cpuCoresRate * 100)
    }
    t.processMemBytes = b.getGaugeSum('process_resident_memory_bytes')
    t.processVirtualMemBytes = b.getGaugeSum('process_virtual_memory_bytes')
    t.processMemLimitBytes = b.getGaugeSum('greptime_memory_limit_in_bytes')
    t.cgroupsMemBytes = b.getGaugeSum('greptime_cgroups_memory_usage_bytes')
    t.openFds = b.getGaugeSum('process_open_fds')
    t.maxFds = b.getGaugeSum('process_max_fds')
    t.processThreads = b.getGaugeSum('process_threads')
    t.processStartTimeSecs = b.getGaugeSum('process_start_time_seconds')
    t.jemallocAllocatedBytes = b.getGaugeSum('sys_jemalloc_allocated')
    t.jemallocActiveBytes = b.getGaugeSum('sys_jemalloc_active')
    t.jemallocResidentBytes = b.getGaugeSum('sys_jemalloc_resident')
    t.jemallocMappedBytes = b.getGaugeSum('sys_jemalloc_mapped')
    t.jemallocRetainedBytes = b.getGaugeSum('sys_jemalloc_retained')
    t.jemallocMetadataBytes = b.getGaugeSum('sys_jemalloc_metadata')
    t.threadsAlive = b.getGaugeSum('greptime_runtime_threads_alive')
    t.threadsIdle = b.getGaugeSum('greptime_runtime_threads_idle')
    t.threadsAliveByPool = b.getGaugeByLabel('greptime_runtime_threads_alive', 'thread_name')
    t.threadsIdleByPool = b.getGaugeByLabel('greptime_runtime_threads_idle', 'thread_name')

    // Ingress & F1
    t.ingestRowsRate = b.getCounterRate('greptime_table_operator_ingest_rows')
    t.prwSamplesRate = b.getCounterRate('greptime_servers_prometheus_remote_write_samples')
    t.otlpMetricsRate = b.getCounterRate('greptime_frontend_otlp_metrics_rows')
    t.otlpLogsRate = b.getCounterRate('greptime_frontend_otlp_logs_rows')
    t.otlpTracesRate = b.getCounterRate('greptime_frontend_otlp_traces_rows')
    t.logsHttpRate = b.getCounterRate('greptime_servers_http_logs_ingestion_counter')
    t.lokiLogsRate = b.getCounterRate('greptime_servers_loki_logs_ingestion_counter')
    t.esDocsRate = b.getCounterRate('greptime_servers_elasticsearch_logs_docs_count')
    t.influxWriteQps = b.getCounterRate('greptime_servers_http_influxdb_write_elapsed_count')

    const nonHealthPath = { path: /^(?!\/(health|metrics|config)$).*$/ }
    t.httpQps = b.getCounterRate('greptime_servers_http_requests_elapsed_count', nonHealthPath)
    t.httpP99Ms = secToMs(b.getHistogramQuantile('greptime_servers_http_requests_elapsed', 0.99, nonHealthPath))
    t.http4xxRate = b.getCounterRate('greptime_servers_http_requests_elapsed_count', {
      path: /^(?!\/(health|metrics|config)$).*$/,
      code: /^4\d\d$/,
    })
    t.http5xxRate = b.getCounterRate('greptime_servers_http_requests_elapsed_count', {
      path: /^(?!\/(health|metrics|config)$).*$/,
      code: /^5\d\d$/,
    })

    t.grpcQps = b.getCounterRate('greptime_servers_grpc_requests_elapsed_count')
    t.grpcP99Ms = secToMs(b.getHistogramQuantile('greptime_servers_grpc_requests_elapsed', 0.99))
    t.mysqlQps = b.getCounterRate('greptime_servers_mysql_query_elapsed_count')
    t.mysqlP99Ms = secToMs(b.getHistogramQuantile('greptime_servers_mysql_query_elapsed', 0.99))
    t.mysqlConns = b.getGaugeSum('greptime_servers_mysql_connection_count')
    t.pgQps = b.getCounterRate('greptime_servers_postgres_query_elapsed_count')
    t.pgP99Ms = secToMs(b.getHistogramQuantile('greptime_servers_postgres_query_elapsed', 0.99))
    t.pgConns = b.getGaugeSum('greptime_servers_postgres_connection_count')
    t.httpSqlQps = b.getCounterRate('greptime_servers_http_sql_elapsed_count')
    t.promqlQps = b.getCounterRate([
      'greptime_servers_http_prometheus_promql_elapsed_count',
      'greptime_servers_http_promql_elapsed_count',
    ])
    t.grpcQueryQps = b.getCounterRate('greptime_frontend_grpc_handle_query_elapsed_count')
    t.serversErrorRate = b.getCounterRate('greptime_servers_error')

    // F2 Admission
    t.reqMemInUseBytes = b.getGaugeSum('greptime_servers_request_memory_in_use_bytes')
    const rawReqLim = b.getGaugeSum('greptime_servers_request_memory_limit_bytes')
    t.reqMemLimitBytes = rawReqLim !== null && rawReqLim > 0 ? rawReqLim : null
    t.reqMemRejectedRate = b.getCounterRate('greptime_servers_request_memory_rejected_total')
    t.processListGauge = b.getGaugeSum('greptime_process_list_count')
    t.authFailureRate = b.getCounterRate('greptime_servers_auth_failure_count')

    // F3 PRW / Table Batcher (compatible with both greptime_prom_store_* and v1.4 greptime_table_batcher_*)
    t.hasPrwMetrics = b.hasAnyMetric([
      'greptime_prom_store_pending_rows',
      'greptime_prom_store_flush_total',
      'greptime_servers_prometheus_remote_write_samples',
      'greptime_table_batcher_pending_rows',
      'greptime_table_batcher_flush_total',
    ])
    t.prwPendingRows = b.getGaugeSum(['greptime_prom_store_pending_rows', 'greptime_table_batcher_pending_rows'])
    t.prwPendingBatches = b.getGaugeSum([
      'greptime_prom_store_pending_batches',
      'greptime_table_batcher_pending_batches',
    ])
    t.prwPendingWorkers = b.getGaugeSum([
      'greptime_prom_store_pending_workers',
      'greptime_table_batcher_pending_workers',
    ])
    t.prwFlushP99Ms = secToMs(
      b.getHistogramQuantile('greptime_prom_store_flush_elapsed', 0.99) ??
        b.getHistogramQuantile('greptime_table_batcher_flush_elapsed', 0.99)
    )
    t.prwDroppedRowsRate = b.getCounterRate([
      'greptime_pending_rows_flush_dropped_rows',
      'greptime_table_batcher_flush_dropped_rows',
    ])
    t.prwFlushFailuresRate = b.getCounterRate([
      'greptime_pending_rows_flush_failures',
      'greptime_table_batcher_flush_failures',
    ])

    // F4 Pipeline & F8 Frontend Caches
    const feHits = b.getCounterRateByLabel('greptime_frontend_cache_hit', 'type')
    const feMiss = b.getCounterRateByLabel('greptime_frontend_cache_miss', 'type')
    const hasCompiledPipeline = (feHits.pipeline ?? 0) + (feMiss.pipeline ?? 0) > 0
    const pipeHit = hasCompiledPipeline ? feHits.pipeline ?? 0 : feHits.pipeline_original ?? 0
    const pipeMiss = hasCompiledPipeline ? feMiss.pipeline ?? 0 : feMiss.pipeline_original ?? 0
    if (pipeHit + pipeMiss > 0) {
      t.pipelineCacheHitPct = (pipeHit / (pipeHit + pipeMiss)) * 100
      t.pipelineCacheLookupRate = pipeHit + pipeMiss
    }
    const otlpHit = feHits.otlp_trace_aux ?? 0
    const otlpMiss = feMiss.otlp_trace_aux ?? 0
    if (otlpHit + otlpMiss > 0) {
      t.otlpAuxCacheHitPct = (otlpHit / (otlpHit + otlpMiss)) * 100
    }
    t.catalogKvRemoteP99Ms = secToMs(
      b.getHistogramQuantile('greptime_catalog_kv_get_remote', 0.99) ??
        b.getHistogramQuantile('greptime_meta_cache_container_load_cache', 0.99)
    )
    // Exclude virtual-table/schema lookup caches that record misses on Dashboard's own information_schema.* polling
    const metaCacheFilter = { name: /^(?!table_cache$|table_name_cache$|table_schema_name_cache$|schema_cache$).+$/ }
    const metaCacheGet = b.getCounterRate('greptime_meta_cache_container_cache_get', metaCacheFilter)
    const metaCacheMiss = b.getCounterRate('greptime_meta_cache_container_cache_miss', metaCacheFilter)
    if (metaCacheGet && metaCacheGet > 0) {
      t.metaCacheHitPct = Math.max(0, Math.min(100, ((metaCacheGet - (metaCacheMiss ?? 0)) / metaCacheGet) * 100))
      t.metaCacheLookupRate = metaCacheGet
    }

    // F5 Operator
    t.bulkBytesRate = b.getCounterRate('greptime_table_operator_bulk_insert_message_size_sum')
    t.bulkRowsRate = b.getCounterRate('greptime_table_operator_bulk_insert_message_rows_sum')
    t.autoDdlRate = b.getCounterRate([
      'greptime_table_operator_create_alter_on_demand_count',
      'greptime_table_operator_create_table_count',
    ])
    t.deleteRowsRate = b.getCounterRate('greptime_table_operator_delete_rows')
    t.flowMirrorRate = b.getCounterRate('greptime_table_operator_mirror_rows')
    t.flowMirrorPendingRows = b.getGaugeSum('greptime_table_operator_mirror_pending_rows')
    t.flowMirrorDroppedRate = b.getCounterRate([
      'greptime_operator_dist_mirror_dropped_rows',
      'greptime_table_batcher_flow_notification_dropped_total',
      'greptime_prom_store_flow_notification_dropped_total',
    ])

    // F6 Query Engine & F7 MergeScan
    t.queryStageAvgMs = mapSecToMs(b.getHistogramAvgByLabel('greptime_query_stage_elapsed', 'stage'))
    t.queryMemUsageBytes = b.getGaugeSum('greptime_query_memory_pool_usage_bytes')
    t.queryMemRejectedRate = b.getCounterRate('greptime_query_memory_pool_rejected_total')
    const msSumRate = b.getCounterRate('greptime_query_merge_scan_regions_sum')
    const msCntRate = b.getCounterRate('greptime_query_merge_scan_regions_count')
    t.mergeScanRegions =
      msSumRate !== null && msCntRate && msCntRate > 0
        ? msSumRate / msCntRate
        : b.getGaugeSum('greptime_query_merge_scan_regions')
    t.mergeScanErrorsRate = b.getCounterRate('greptime_query_merge_scan_errors_total')
    t.pushdownFallbackErrorsRate = b.getCounterRate('greptime_push_down_fallback_errors_total')
    t.dynFilterRate = b.getCounterRate('greptime_query_remote_dyn_filter_update_rpc_total')

    // D1 Region Server & D2 Engines
    const hasDnHandle = b.hasAnyMetric(['greptime_datanode_handle_region_request_elapsed_count'])
    const regElapsedBase = hasDnHandle
      ? 'greptime_datanode_handle_region_request_elapsed'
      : 'greptime_mito_handle_request_elapsed'
    const regTypeLabel = hasDnHandle ? 'datanode_region_request_type' : 'type'
    t.regionReqQpsByType = b.getCounterRateByLabel(`${regElapsedBase}_count`, regTypeLabel)
    t.regionReqP99MsByType = mapSecToMs(b.getHistogramQuantileByLabel(regElapsedBase, 0.99, regTypeLabel))
    t.mitoScanQps = b.getCounterRate('greptime_mito_read_stage_elapsed_count', { stage: 'scan' })
    t.mitoScanP99Ms = secToMs(b.getHistogramQuantile('greptime_mito_read_stage_elapsed', 0.99, { stage: 'scan' }))
    t.regionFailRate = b.getCounterRate([
      'greptime_datanode_region_request_fail_count',
      'greptime_datanode_region_failed_insert_count',
    ])
    t.metricLogicalRegions = b.getGaugeSum('greptime_metric_engine_logical_region_count')
    t.metricPhysicalRegions = b.getGaugeSum('greptime_metric_engine_physical_region_count')
    t.mitoRegionCount = b.getGaugeSum('greptime_mito_region_count')
    t.metricForbiddenRate = b.getCounterRate('greptime_metric_engine_forbidden_request')

    // D3 Region Workers
    t.workerRegions = b.getGaugeByLabel('greptime_mito_region_count', 'worker')
    t.workerWaitP99Ms = mapSecToMs(b.getHistogramQuantileByLabel('greptime_mito_request_wait_time', 0.99, 'worker'))
    t.workerWaitAvgMs = mapSecToMs(b.getHistogramAvgByLabel('greptime_mito_request_wait_time', 'worker'))
    t.workerInflightBatches = b.getGaugeByLabel('greptime_mito_write_inflight_batches', 'worker')
    t.workerStalling = b.getGaugeByLabel('greptime_mito_write_stalling_count', 'worker')

    // D4 Write Path
    t.writeStageAvgMs = mapSecToMs(b.getHistogramAvgByLabel('greptime_mito_write_stage_elapsed', 'stage'))
    t.mitoWriteRowsRate = b.getCounterRate('greptime_mito_write_rows_total')
    t.writeRejectRate = b.getCounterRate('greptime_mito_write_reject_total')
    t.writeStallRate = b.getCounterRate('greptime_mito_write_stall_total')

    // D5 WAL (Auto-detect RaftEngine / Kafka / Object-Store WAL)
    if (
      b.hasAnyMetric([
        'greptime_logstore_object_store_wal_created_objects_total',
        'greptime_logstore_object_store_wal_append_ack_seconds_bucket',
      ])
    ) {
      t.walEngine = 'Object-Store WAL'
      t.walWriteBytesRate = b.getCounterRate('greptime_logstore_object_store_wal_object_bytes_sum')
      t.walSyncP99Ms = secToMs(b.getHistogramQuantile('greptime_logstore_object_store_wal_append_ack_seconds', 0.99))
      t.walLogFileCount = b.getGaugeSum('greptime_logstore_object_store_wal_indexed_objects')
      t.walUnpersistedBytes = b.getGaugeSum('greptime_logstore_object_store_wal_unpersisted_bytes')
      t.walStalledAppendsRate = b.getCounterRate('greptime_logstore_object_store_wal_stalled_appends_total')
      t.walRejectedAppendsRate = b.getCounterRate('greptime_logstore_object_store_wal_rejected_appends_total')
      t.walFailing = (b.getGaugeSum('greptime_logstore_object_store_wal_failing') ?? 0) > 0
    } else if (b.hasAnyMetric(['greptime_logstore_kafka_client_bytes_total'])) {
      t.walEngine = 'Kafka WAL'
      t.walWriteBytesRate = b.getCounterRate('greptime_logstore_kafka_client_bytes_total')
      t.walSyncP99Ms = secToMs(b.getHistogramQuantile('greptime_logstore_op_elapsed', 0.99))
    } else {
      t.walEngine = 'RaftEngine'
      t.walWriteBytesRate = b.getCounterRate('raft_engine_write_size_sum')
      t.walSyncP99Ms = secToMs(
        b.getHistogramQuantile('raft_engine_sync_log_duration_seconds', 0.99) ??
          b.getHistogramQuantile('greptime_logstore_op_elapsed', 0.99)
      )
      t.walLogFileCount = b.getGaugeSum('raft_engine_log_file_count')
      t.walLogEntryCount = b.getGaugeSum('raft_engine_log_entry_count')
      t.walMemUsageBytes = b.getGaugeSum('raft_engine_memory_usage')
    }

    // D6 Memtable / Write Buffer
    t.writeBufferBytes = b.getGaugeSum('greptime_mito_write_buffer_bytes')
    t.activeSeries = b.getGaugeSum('greptime_mito_memtable_active_series_count')
    t.fieldBuilders = b.getGaugeSum('greptime_mito_memtable_field_builder_count')

    // D7 Flush & D8 Compaction
    t.flushInflight = b.getGaugeSum('greptime_mito_inflight_flush_count')
    t.flushBytesRate = b.getCounterRate('greptime_mito_flush_bytes_total')
    t.flushFilesRate = b.getCounterRate('greptime_mito_flush_file_total')
    t.flushP99Ms = secToMs(
      b.getHistogramQuantile('greptime_mito_flush_elapsed', 0.99, { type: 'total' }) ??
        b.getHistogramQuantile('greptime_mito_flush_elapsed', 0.99)
    )
    t.flushFailureRate = b.getCounterRate('greptime_mito_flush_failure_total')
    t.flushRequestsByReason = b.getCounterRateByLabel('greptime_mito_flush_requests_total', 'reason')

    t.compactionInflight = b.getGaugeSum('greptime_mito_inflight_compaction_count')
    t.compactionReadyUnits = b.getGaugeSum('greptime_mito_compaction_ready_units')
    t.compactionAdmittedUnits = b.getGaugeSum('greptime_mito_compaction_admitted_units')
    t.compactionMemInUseBytes = b.getGaugeSum('greptime_mito_compaction_memory_in_use_bytes')
    const rawCompLim = b.getGaugeSum('greptime_mito_compaction_memory_limit_bytes')
    t.compactionMemLimitBytes = rawCompLim !== null && rawCompLim > 0 ? rawCompLim : null
    t.compactionTotalP99Ms = secToMs(b.getHistogramQuantile('greptime_mito_compaction_total_elapsed', 0.99))
    t.compactionAdmissionWaitP99Ms = secToMs(
      b.getHistogramQuantile('greptime_mito_compaction_admission_wait_seconds', 0.99)
    )
    t.compactionMemWaitP99Ms = secToMs(b.getHistogramQuantile('greptime_mito_compaction_memory_wait_seconds', 0.99))
    t.compactionStageAvgMs = mapSecToMs(b.getHistogramAvgByLabel('greptime_mito_compaction_stage_elapsed', 'stage'))
    t.compactionFailureRate = b.getCounterRate('greptime_mito_compaction_failure_total')
    t.compactionMemRejectedRate = b.getCounterRate('greptime_mito_compaction_memory_rejected_total')
    t.compactionInputBytesRate = b.getCounterRate('greptime_mito_compaction_input_bytes')
    t.compactionOutputBytesRate = b.getCounterRate('greptime_mito_compaction_output_bytes')
    t.sstFilesByLevel = b.getGaugeByLabel('greptime_mito_region_sst_files', 'level')
    const compProgressValues = Object.values(b.getGaugeByLabel('greptime_mito_region_compaction_progress', 'region_id'))
    if (compProgressValues.length > 0) {
      const avg = compProgressValues.reduce((acc, v) => acc + v, 0) / compProgressValues.length
      const min = Math.min(...compProgressValues)
      t.regionCompactionProgressAvgPct = Math.max(0, Math.min(100, avg * 100))
      t.regionCompactionProgressMinPct = Math.max(0, Math.min(100, min * 100))
    }

    // D9 Scan & D10 Index
    t.readStageAvgMs = mapSecToMs(b.getHistogramAvgByLabel('greptime_mito_read_stage_elapsed', 'stage'))
    t.readRowsRate =
      b.getCounterRate('greptime_mito_read_rows_return_sum') ??
      b.getCounterRate('greptime_mito_read_rows_total', { type: /^(?!compaction$).*$/ })
    t.inProgressScans = b.getGaugeSum('greptime_mito_in_progress_scan')
    const sstScanSum = b.getCounterRate('greptime_mito_read_sst_count_sum')
    const sstScanCnt = b.getCounterRate('greptime_mito_read_sst_count_count')
    t.readSstCountAvg = sstScanSum !== null && sstScanCnt && sstScanCnt > 0 ? sstScanSum / sstScanCnt : null
    t.readSstCountP99 = b.getHistogramQuantile('greptime_mito_read_sst_count', 0.99)
    t.rowGroupsByType = b.getCounterRateByLabel('greptime_mito_read_row_groups_total', 'type')
    t.rowsInRowGroupByType = b.getCounterRateByLabel('greptime_mito_read_rows_in_row_group_total', 'type')
    t.mergeFilterRowsByType = b.getCounterRateByLabel('greptime_mito_merge_filter_rows_total', 'type')
    t.scanMemBytes = b.getGaugeSum('greptime_mito_scan_memory_usage_bytes')
    t.scanRejectedRate = b.getCounterRate('greptime_mito_scan_requests_rejected_total')
    t.scanExhaustedRate = b.getCounterRate('greptime_mito_scan_memory_exhausted_total')
    t.indexApplyP99MsByType = mapSecToMs(b.getHistogramQuantileByLabel('greptime_index_apply_elapsed', 0.99, 'type'))
    t.indexCreateRowsRate = b.getCounterRate('greptime_index_create_rows_total')
    t.indexCleanupFailureRate = b.getCounterRate('greptime_mito_index_artifact_cleanup_failure_total')

    // D11 Cache Matrix
    t.cacheHitByType = b.getCounterRateByLabel('greptime_mito_cache_hit', 'type')
    t.cacheMissByType = b.getCounterRateByLabel('greptime_mito_cache_miss', 'type')
    t.cacheBytesByType = b.getGaugeByLabel('greptime_mito_cache_bytes', 'type')
    t.cacheCapacityByType = b.getGaugeByLabel('greptime_mito_cache_capacity_bytes', 'type')
    t.cacheEvictionByType = b.getCounterRateByLabel('greptime_mito_cache_eviction', 'type')
    t.cacheSizeEvictionByType = b.getCounterRateByLabel('greptime_mito_cache_eviction', 'type', { cause: 'size' })
    t.totalCacheBytes = b.getGaugeSum('greptime_mito_cache_bytes')

    // D12 Manifest, D13 OpenDAL, D14 GC, D16 Workload Scheduler
    t.manifestP99Ms = secToMs(b.getHistogramQuantile('greptime_manifest_op_elapsed', 0.99))
    const rawSchemes = Object.keys(b.getGaugeByLabel('opendal_operation_duration_seconds_count', 'scheme'))
    const opSchemes =
      rawSchemes.length > 0 ? rawSchemes : Object.keys(b.getGaugeByLabel('opendal_operation_executing', 'scheme'))
    const preferredObjScheme = ['s3', 'oss', 'gcs', 'azblob'].find((sc) =>
      opSchemes.some((s) => s.toLowerCase() === sc)
    )
    t.opendalScheme = preferredObjScheme || opSchemes[0] || ''
    const schemeFilter = preferredObjScheme ? { scheme: new RegExp(`^${preferredObjScheme}$`, 'i') } : undefined
    t.opendalQpsByOp = b.getCounterRateByLabel('opendal_operation_duration_seconds_count', 'operation', schemeFilter)
    t.opendalBytesByOp = b.getCounterRateByLabel('opendal_operation_bytes_sum', 'operation', schemeFilter)
    t.opendalP99MsByOp = mapSecToMs(
      b.getHistogramQuantileByLabel('opendal_operation_duration_seconds', 0.99, 'operation', schemeFilter)
    )
    t.opendalTtfbP99MsByOp = mapSecToMs(
      b.getHistogramQuantileByLabel('opendal_operation_ttfb_seconds', 0.99, 'operation', schemeFilter)
    )
    t.opendalExecutingByOp = b.getGaugeByLabel('opendal_operation_executing', 'operation', schemeFilter)
    const opErrRate = b.getCounterRate('opendal_operation_errors_total', {
      ...(schemeFilter || {}),
      error: /^(?!NotFound$).+$/,
    })
    const httpConnErrRate = b.getCounterRate('opendal_http_connection_errors_total', schemeFilter)
    const http5xxErrRate = b.getCounterRate('opendal_http_status_errors_total', {
      ...(schemeFilter || {}),
      status_code: /^5/,
    })
    t.opendalErrorRate = sumDefinedValues(opErrRate, httpConnErrRate, http5xxErrRate)
    t.gcRunsRate = b.getCounterRate('greptime_mito_gc_runs_total')
    t.gcDeletedFilesRate = b.getCounterRate('greptime_mito_gc_files_deleted_total')
    t.gcErrorRate = b.getCounterRate(['greptime_mito_gc_errors_total', 'greptime_mito_sweep_errors_total'])
    t.gcRefFileCount = b.getGaugeSum('greptime_gc_ref_file_count')
    t.gcDurationP99Ms = secToMs(b.getHistogramQuantile('greptime_mito_gc_duration_seconds', 0.99))

    t.workloadSchedulerEnabled = (b.getGaugeSum('greptime_workload_scheduler_enabled') ?? 0) > 0
    t.workloadSchedulerActivePolls = b.getGaugeSum('greptime_workload_scheduler_active_polls')
    t.workloadSchedulerQueuedByWorkload = b.getGaugeByLabel('greptime_workload_scheduler_queued_tasks', 'workload')
    t.workloadSchedulerWaitMsRateByWorkload = mapSecToMs(
      b.getCounterRateByLabel('greptime_workload_scheduler_admission_wait_seconds_total', 'workload')
    )

    // Flownode
    t.flowTaskCount = b.getGaugeSum('greptime_flow_task_count')
    t.flowDirtyWindows = b.getGaugeSum('greptime_flow_batching_engine_bulk_mark_time_window')
    const flowQSum = b.getCounterRate('greptime_flow_batching_engine_query_time_secs_sum')
    const flowQCnt = b.getCounterRate('greptime_flow_batching_engine_query_time_secs_count')
    t.flowBatchQueryP99Ms = flowQSum !== null && flowQCnt && flowQCnt > 0 ? (flowQSum / flowQCnt) * 1000 : null
    const flowWinSum = b.getCounterRate('greptime_flow_batching_engine_query_window_size_secs_sum')
    const flowWinCnt = b.getCounterRate('greptime_flow_batching_engine_query_window_size_secs_count')
    t.flowQueryWindowAvgSecs = flowWinSum !== null && flowWinCnt && flowWinCnt > 0 ? flowWinSum / flowWinCnt : null
    const flowStallSum = b.getCounterRate('greptime_flow_batching_engine_stalled_window_size_secs_sum')
    const flowStallCnt = b.getCounterRate('greptime_flow_batching_engine_stalled_window_size_secs_count')
    t.flowStalledWindowAvgSecs =
      flowStallSum !== null && flowStallCnt && flowStallCnt > 0 ? flowStallSum / flowStallCnt : null
    t.flowSlowQueryP99Ms = secToMs(b.getHistogramQuantile('greptime_flow_batching_engine_slow_query_secs', 0.99))
    const flowByDir = b.getCounterRateByLabel('greptime_flow_processed_rows', 'direction')
    if (Object.keys(flowByDir).length > 0) {
      let fIn = 0
      let fOut = 0
      let hasIn = false
      let hasOut = false
      Object.keys(flowByDir).forEach((dir) => {
        if (/(^|-)in(-|$)|ingress/i.test(dir)) {
          fIn += flowByDir[dir]
          hasIn = true
        } else if (/(^|-)out(-|$)|egress/i.test(dir)) {
          fOut += flowByDir[dir]
          hasOut = true
        }
      })
      if (hasIn) t.flowInRowsRate = fIn
      if (hasOut) t.flowOutRowsRate = fOut
    }
    t.flowErrorRate = b.getCounterRate('greptime_flow_batching_error_count')

    return t
  }

  /** Return live 2-hour adaptive scalar sparkline points for a module. */
  getModuleTrend(moduleId: string): TrendPoint[] {
    const pts = this.trends.get(moduleId)
    return pts ? [...pts] : []
  }
}

function splitTomlSections(toml: string): Map<string, string> {
  const sections = new Map<string, string[]>()
  let current = ''
  toml.split(/\r?\n/).forEach((rawLine) => {
    // Strip trailing comments outside quotes (TOML config from /config has no inline # inside quoted strings)
    const commentIdx = rawLine.indexOf('#')
    const line = (commentIdx >= 0 ? rawLine.slice(0, commentIdx) : rawLine).trim()
    if (!line) return
    const secMatch = line.match(/^\[([^\]]+)\]$/)
    if (secMatch) {
      current = secMatch[1].trim().toLowerCase()
      if (!sections.has(current)) sections.set(current, [])
      return
    }
    const list = sections.get(current) || []
    list.push(line)
    sections.set(current, list)
  })
  const out = new Map<string, string>()
  sections.forEach((lines, key) => out.set(key, lines.join('\n')))
  return out
}

/**
 * Parse GreptimeDB `/config` TOML text into reference capacity limits,
 * respecting `[storage]` vs `[region_engine.mito]` semantics across v1.0–v1.4+.
 */
export function parseRunningConfigLimits(toml: string): Partial<InsightLimits> | null {
  if (!toml || toml.trimStart().startsWith('<')) return null
  const sections = splitTomlSections(toml)
  const storageSec = sections.get('storage') || ''
  const mitoSec = sections.get('region_engine.mito') || ''
  const querySec = sections.get('query') || ''
  const allUncommented = Array.from(sections.values()).join('\n')

  const out: Partial<InsightLimits> = {}

  const wbMatch =
    mitoSec.match(/^\s*global_write_buffer_size\s*=\s*"([^"]+)"/m) ||
    allUncommented.match(/^\s*global_write_buffer_size\s*=\s*"([^"]+)"/m)
  if (wbMatch) {
    const mb = parseHumanSizeToMB(wbMatch[1])
    if (mb && mb > 0) out.writeBufferMB = mb
  }

  const qmMatch =
    querySec.match(/^\s*memory_pool_size\s*=\s*"([^"]+)"/m) ||
    allUncommented.match(/^\s*memory_pool_size\s*=\s*"([^"]+)"/m)
  if (qmMatch) {
    const mb = parseHumanSizeToMB(qmMatch[1])
    if (mb && mb > 0) out.queryMemoryMB = mb
  }

  const smMatch = mitoSec.match(/^\s*scan_memory_limit\s*=\s*"([^"]+)"/m)
  if (smMatch) {
    const mb = parseHumanSizeToMB(smMatch[1])
    if (mb && mb > 0) out.scanMemoryMB = mb
  }

  const storageTypeMatch = storageSec.match(/^\s*type\s*=\s*"([^"]+)"/m)
  const storageType = (storageTypeMatch?.[1] || 'File').trim().toLowerCase()
  const isObjectStore = storageType !== 'file'

  const writeCacheTrue = /^\s*enable_write_cache\s*=\s*true\b/im.test(mitoSec)
  const writeCacheFalse = /^\s*enable_write_cache\s*=\s*false\b/im.test(mitoSec)
  // GreptimeDB enables Mito write cache automatically when using object storage unless explicitly disabled
  const writeCacheEnabled = writeCacheTrue || (isObjectStore && !writeCacheFalse)

  const readCacheExplicitTrue = /^\s*enable_read_cache\s*=\s*true\b/im.test(storageSec)

  const writeCacheSizeMatch = mitoSec.match(/^\s*write_cache_size\s*=\s*"([^"]+)"/m)
  const readCacheCapMatch = storageSec.match(/^\s*cache_capacity\s*=\s*"([^"]+)"/m)

  if (writeCacheEnabled && writeCacheSizeMatch) {
    const mb = parseHumanSizeToMB(writeCacheSizeMatch[1])
    if (mb && mb > 0) out.writeCacheGB = Number(Math.max(0.01, mb / 1024).toFixed(2))
  } else if (isObjectStore && readCacheExplicitTrue && readCacheCapMatch) {
    const mb = parseHumanSizeToMB(readCacheCapMatch[1])
    if (mb && mb > 0) out.writeCacheGB = Number(Math.max(0.01, mb / 1024).toFixed(2))
  }

  return Object.keys(out).length > 0 ? out : null
}

export function buildConfigProbeKey(
  hostKey: string,
  info: { hostname: string; version: string; startTimeMs: number | null },
  telemetry: Pick<TelemetryMetrics, 'processStartTimeSecs' | 'opendalScheme'>
): string {
  const startKey =
    info.startTimeMs ?? (telemetry.processStartTimeSecs !== null ? Math.round(telemetry.processStartTimeSecs) : '')
  return `${hostKey}|${info.hostname || ''}|${info.version || ''}|${startKey}|${telemetry.opendalScheme || ''}`
}

/**
 * Best-effort optional probe of `GET /config` (running TOML) to pre-fill manual
 * reference limits without touching GreptimeDB backend code.
 */
export async function probeRunningConfigLimits(): Promise<Partial<InsightLimits> | null> {
  try {
    const toml = await fetchInsightRunningConfig(5000)
    return parseRunningConfigLimits(toml)
  } catch {
    return null
  }
}
