import type {
  ActiveSourceKind,
  AlertItem,
  BgTaskItem,
  CacheRow,
  DetailMetricRow,
  InsightLimits,
  InsightSnapshot,
  ProtocolPillData,
  RuntimeThreadPool,
  StageSegment,
  WatermarkLevel,
  WorkerCell,
} from '../types'
import {
  formatBytes,
  formatBytesPerSec,
  formatCompactNumber,
  formatDurationMs,
  formatPercent,
  formatRate,
  getErrorLevel,
  getLatencyLevel,
  getLevelHigherBetter,
  getLevelHigherWorse,
  maxLevel,
} from '../spec/watermarks'
import { buildGreptimeReleaseUrl, normalizeVersionTag } from '../spec/github-links'
import type { InfoSchemaData } from './info-schema-provider'
import { createEmptyTelemetry, type TelemetryMetrics } from './telemetry'

export { createEmptyTelemetry, type TelemetryMetrics }

function sumDefined(...vals: Array<number | null | undefined>): number | null {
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

function sumOpMap(map: Record<string, number>, pattern: RegExp): number | null {
  let sum = 0
  let any = false
  Object.keys(map).forEach((k) => {
    if (pattern.test(k)) {
      sum += map[k]
      any = true
    }
  })
  return any ? sum : null
}

function maxOpMap(map: Record<string, number>, pattern: RegExp): number | null {
  let max: number | null = null
  Object.keys(map).forEach((k) => {
    if (pattern.test(k) && Number.isFinite(map[k])) {
      max = max === null ? map[k] : Math.max(max, map[k])
    }
  })
  return max
}

function buildStages(
  raw: Record<string, number>,
  order: Array<{ key: string; label: string; color: string }>
): { stages: StageSegment[]; totalAvgMs: number | null } {
  const stages: StageSegment[] = []
  let sum = 0
  order.forEach(({ key, label, color }) => {
    const val = raw[key]
    if (val !== undefined && Number.isFinite(val) && val > 0) {
      stages.push({ stage: key, label, avgMs: val, color })
      sum += val
    }
  })
  const explicitTotal = raw.total
  let totalAvgMs: number | null = null
  if (explicitTotal !== undefined && Number.isFinite(explicitTotal)) {
    totalAvgMs = explicitTotal
  } else if (stages.length > 0) {
    totalAvgMs = sum
  }
  return { stages, totalAvgMs }
}

const QUERY_STAGE_ORDER = [
  { key: 'parse_sql', label: 'parse', color: '#473460' },
  { key: 'parse_promql', label: 'promql', color: '#5a4a70' },
  { key: 'analyze_logicalplan', label: 'analyze', color: '#6b47a8' },
  { key: 'optimize_logicalplan', label: 'opt', color: '#702fed' },
  { key: 'create_physicalplan', label: 'plan', color: '#9d6eff' },
  { key: 'optimize_physicalplan', label: 'opt_phy', color: '#b492ff' },
  { key: 'execute_plan', label: 'exec', color: '#00bbb2' },
]

const WRITE_STAGE_ORDER = [
  { key: 'prepare_ctx', label: 'prepare', color: '#473460' },
  { key: 'write_wal', label: 'write_wal', color: '#702fed' },
  { key: 'write_memtable', label: 'memtable', color: '#20c37b' },
]

const READ_STAGE_ORDER = [
  { key: 'prepare_scan', label: 'prep', color: '#473460' },
  { key: 'build_parts', label: 'parts', color: '#5a4a70' },
  { key: 'build_reader', label: 'reader', color: '#702fed' },
  { key: 'scan_memtable', label: 'mem', color: '#9d6eff' },
  { key: 'fetch_pages', label: 'fetch', color: '#00bbb2' },
  { key: 'flat_merge', label: 'merge', color: '#34d399' },
  { key: 'yield', label: 'yield', color: '#20c37b' },
]

const CACHE_LABEL_MAP: Record<string, string> = {
  sst_meta: 'sst_meta',
  sst_meta_decoded: 'sst_meta_dec',
  page: 'page',
  vector: 'vector',
  file: 'write_cache',
  index_metadata: 'index_meta',
  index_content: 'index_data',
  index: 'index',
  manifest: 'manifest',
  selector_result: 'selector',
  range_result: 'range',
}

function levelByActivity(active: boolean, activeLevel: WatermarkLevel = 2): WatermarkLevel {
  return active ? activeLevel : 0
}

function levelByErrorOrActivity(
  errRate: number | null | undefined,
  errLevel: WatermarkLevel,
  active: boolean,
  activeLevel: WatermarkLevel = 2
): WatermarkLevel {
  if (errRate && errRate > 0) return errLevel
  return active ? activeLevel : 0
}

function computeProtocolLevel(
  errRate: number | null,
  qps: number | null,
  conns?: number | null,
  errCrit = false
): WatermarkLevel {
  if (errRate && errRate > 0) return errCrit ? 5 : getErrorLevel(errRate, 1)
  if (qps && qps > 0) return 2
  if (conns && conns > 0) return 1
  return 0
}

function computeF3Level(
  droppedRate: number | null,
  failuresRate: number | null,
  pendingRows: number | null,
  samplesRate: number | null = null
): WatermarkLevel {
  if ((droppedRate && droppedRate > 0) || (failuresRate && failuresRate > 0)) return 5
  if (pendingRows && pendingRows > 100_000) return 3
  return levelByActivity((pendingRows !== null && pendingRows > 0) || Boolean(samplesRate && samplesRate > 0), 2)
}

function computeF7Level(
  mergeScanErrors: number | null,
  fallbackErrors: number | null,
  mergeScanRegions: number | null
): WatermarkLevel {
  if (mergeScanErrors && mergeScanErrors > 0) return 5
  if (fallbackErrors && fallbackErrors > 0) return 3
  return levelByActivity(Boolean(mergeScanRegions && mergeScanRegions > 0), 2)
}

function computeWorkerLevel(stall: boolean, waitP99: number | null, regs: number | null): WatermarkLevel {
  if (stall) return 5
  if (waitP99 !== null) {
    return getLatencyLevel(waitP99, { normal: 4, warn: 15, high: 35, critical: 80 })
  }
  return levelByActivity(Boolean(regs && regs > 0), 1)
}

function computeD4Level(
  writeRejectRate: number | null,
  stallingCount: number,
  writeStallRate: number | null,
  totalAvgMs: number | null
): WatermarkLevel {
  if (writeRejectRate && writeRejectRate > 0) return 5
  if (stallingCount > 0 || (writeStallRate && writeStallRate > 0)) return 4
  return getLatencyLevel(totalAvgMs, { normal: 3, warn: 10, high: 30, critical: 80 })
}

function computeD4AlertLabel(
  writeRejectRate: number | null,
  stallingCount: number,
  writeStallRate: number | null,
  totalAvgMs: number | null
): string {
  if (writeRejectRate && writeRejectRate > 0) return `Write reject ${formatRate(writeRejectRate)}`
  if (stallingCount > 0 || (writeStallRate && writeStallRate > 0)) return 'Write stall'
  return `Write avg ${formatDurationMs(totalAvgMs)}`
}

function computeFlushLevel(failureRate: number | null, inflight: number | null): WatermarkLevel {
  if (failureRate && failureRate > 0) return 5
  if (inflight && inflight > 4) return 3
  return levelByActivity(Boolean(inflight && inflight > 0), 2)
}

function formatTimestampLocal(ms: number): string {
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(
    d.getMinutes()
  )}:${pad(d.getSeconds())}`
}

function formatCores(millicores: number): string {
  const cores = millicores / 1000
  if (cores >= 10) return cores.toFixed(0)
  if (cores >= 1) return cores.toFixed(1)
  return cores.toFixed(2)
}

export function buildInsightSnapshot(params: {
  telemetry: TelemetryMetrics
  info: InfoSchemaData
  limits: InsightLimits
  activeSource: ActiveSourceKind
  sampleCount: number
  isSamplingRates: boolean
  formatTimestamp?: (ms: number) => string
}): InsightSnapshot {
  const { telemetry: t, info, limits, activeSource, sampleCount, isSamplingRates, formatTimestamp } = params
  const fmtTimestamp = formatTimestamp ?? formatTimestampLocal
  const alerts: AlertItem[] = []
  const details: Record<string, DetailMetricRow[]> = {}

  const wbLimitBytes = limits.writeBufferMB ? limits.writeBufferMB * 1024 * 1024 : null

  const pushAlert = (level: WatermarkLevel, cardId: string, moduleId: string, label: string) => {
    if (level >= 3) {
      alerts.push({ id: `${moduleId}-${alerts.length}`, cardId, moduleId, level, label })
    }
  }

  // ==================== 1. PROCESS RESOURCES ====================
  const cpuTotalMillicores = info.cpuTotalMillicores ?? t.cpuLimitMillicores
  const cpuPct =
    info.cpuUsedMillicores !== null && cpuTotalMillicores && cpuTotalMillicores > 0
      ? Math.min(100, (info.cpuUsedMillicores / cpuTotalMillicores) * 100)
      : t.processCpuPct
  const cpuUsedMillicores =
    info.cpuUsedMillicores ??
    (cpuPct !== null && cpuTotalMillicores && cpuTotalMillicores > 0
      ? Math.round((cpuPct / 100) * cpuTotalMillicores)
      : null)

  const memUsedBytes = info.memUsedBytes ?? t.cgroupsMemBytes ?? t.processMemBytes
  const memTotalBytes = info.memTotalBytes ?? t.processMemLimitBytes
  const memPct =
    memUsedBytes !== null && memTotalBytes && memTotalBytes > 0
      ? Math.min(100, (memUsedBytes / memTotalBytes) * 100)
      : null
  const rssBytes = t.processMemBytes
  const jemallocFragRatio =
    t.jemallocAllocatedBytes !== null &&
    t.jemallocAllocatedBytes > 0 &&
    t.jemallocResidentBytes !== null &&
    t.jemallocResidentBytes > 0
      ? t.jemallocResidentBytes / t.jemallocAllocatedBytes
      : null
  const startTimeMs =
    info.startTimeMs ?? (t.processStartTimeSecs !== null ? Math.round(t.processStartTimeSecs * 1000) : null)

  const threadsIdlePct =
    t.threadsIdle !== null && t.threadsAlive && t.threadsAlive > 0
      ? Math.min(100, (t.threadsIdle / t.threadsAlive) * 100)
      : null

  const poolNames = Array.from(
    new Set([...Object.keys(t.threadsAliveByPool), ...Object.keys(t.threadsIdleByPool)])
  ).sort((a, b) => {
    if (a === 'global-worker') return -1
    if (b === 'global-worker') return 1
    return a.localeCompare(b)
  })
  const runtimePools: RuntimeThreadPool[] = poolNames
    .map((name) => {
      const alive = t.threadsAliveByPool[name] ?? 0
      const idle = t.threadsIdleByPool[name] ?? 0
      const idlePct = alive > 0 ? Math.min(100, (idle / alive) * 100) : 0
      return { name, idle, alive, idlePct }
    })
    .filter((p) => p.alive > 0)

  const cpuLvl = getLevelHigherWorse(cpuPct)
  if (cpuLvl >= 3) {
    pushAlert(cpuLvl, 'process-cpu', 'host_resources', `Process CPU ${formatPercent(cpuPct, 0)}`)
  }

  const memLvl = getLevelHigherWorse(memPct)
  if (memLvl >= 3) {
    pushAlert(memLvl, 'process-mem', 'process_memory', `Memory ${formatPercent(memPct, 0)}`)
  }

  const fdPct = t.openFds !== null && t.maxFds && t.maxFds > 0 ? Math.min(100, (t.openFds / t.maxFds) * 100) : null
  const fdLvl = getLevelHigherWorse(fdPct)
  if (fdLvl >= 3) {
    pushAlert(fdLvl, 'process-fds', 'process_fds', `Open FDs ${formatPercent(fdPct, 0)}`)
  }

  const thrLvl = getLevelHigherBetter(threadsIdlePct, { low: 60, normal: 35, warn: 20, high: 10 })
  if (thrLvl >= 3) {
    pushAlert(thrLvl, 'process-threads', 'D16', `Idle Threads ${formatPercent(threadsIdlePct, 0)}`)
  }

  const versionTag = normalizeVersionTag(info.version)
  const cpuDetailVal =
    cpuPct !== null && cpuUsedMillicores !== null && cpuTotalMillicores
      ? `${formatPercent(cpuPct)} (${formatCores(cpuUsedMillicores)} / ${formatCores(cpuTotalMillicores)} cores)`
      : formatPercent(cpuPct)

  const hostRows: DetailMetricRow[] = [
    { label: 'Host / Addr', value: info.hostname || info.addr || 'localhost' },
    {
      label: 'Version',
      value: versionTag || '—',
      href: buildGreptimeReleaseUrl(info.version) ?? undefined,
    },
    ...(startTimeMs !== null ? [{ label: 'Start Time', value: fmtTimestamp(startTimeMs) }] : []),
    { label: 'Uptime', value: info.uptime || '—' },
    { label: 'CPU', value: cpuDetailVal, level: getLevelHigherWorse(cpuPct) },
    {
      label: t.cgroupsMemBytes !== null ? 'Container / Total Memory' : 'Process Memory',
      value: memTotalBytes
        ? `${formatBytes(memUsedBytes)} / ${formatBytes(memTotalBytes)} (${formatPercent(memPct, 0)})`
        : formatBytes(memUsedBytes),
      level: getLevelHigherWorse(memPct),
    },
  ]
  if (rssBytes !== null) {
    hostRows.push({ label: 'Process RSS', value: formatBytes(rssBytes) })
  }
  if (t.processVirtualMemBytes !== null) {
    hostRows.push({ label: 'Virtual Memory (VSZ)', value: formatBytes(t.processVirtualMemBytes) })
  }
  if (t.jemallocAllocatedBytes !== null || t.jemallocResidentBytes !== null) {
    hostRows.push({
      label: 'jemalloc Allocated / Active / Resident',
      value: `${formatBytes(t.jemallocAllocatedBytes)} / ${formatBytes(t.jemallocActiveBytes)} / ${formatBytes(
        t.jemallocResidentBytes
      )}`,
    })
  }
  if (t.jemallocMappedBytes !== null || t.jemallocRetainedBytes !== null || t.jemallocMetadataBytes !== null) {
    hostRows.push({
      label: 'jemalloc Mapped / Retained / Metadata',
      value: `${formatBytes(t.jemallocMappedBytes)} / ${formatBytes(t.jemallocRetainedBytes)} / ${formatBytes(
        t.jemallocMetadataBytes
      )}`,
    })
  }
  if (jemallocFragRatio !== null) {
    hostRows.push({
      label: 'jemalloc Resident / Allocated Ratio',
      value: `${jemallocFragRatio.toFixed(1)}x`,
    })
  }
  if (t.openFds !== null) {
    hostRows.push({
      label: 'Open File Descriptors (FDs)',
      value: t.maxFds
        ? `${formatCompactNumber(t.openFds)} / ${formatCompactNumber(t.maxFds)} (${formatPercent(fdPct, 1)})`
        : formatCompactNumber(t.openFds),
      level: fdLvl,
    })
  }
  if (t.processThreads !== null) {
    hostRows.push({ label: 'OS Threads (process_threads)', value: formatCompactNumber(t.processThreads) })
  }
  hostRows.push({
    label: 'Runtime Threads (idle / alive)',
    value:
      t.threadsAlive !== null ? `${t.threadsIdle ?? 0} / ${t.threadsAlive} (${formatPercent(threadsIdlePct, 0)})` : '—',
    level: thrLvl,
  })
  runtimePools.forEach((pool) => {
    hostRows.push({
      label: `Runtime Pool [${pool.name}]`,
      value: `${pool.idle} / ${pool.alive} idle (${formatPercent(pool.idlePct, 0)})`,
      level: getLevelHigherBetter(pool.idlePct, { low: 60, normal: 35, warn: 20, high: 10 }),
    })
  })
  details.host_resources = hostRows

  // Dedicated Memory sub-module drawer (Cgroups / RSS / Page Cache est. / VSZ)
  const pageCacheEstBytes =
    t.cgroupsMemBytes !== null && rssBytes !== null && t.cgroupsMemBytes > rssBytes
      ? t.cgroupsMemBytes - rssBytes
      : null
  const memRows: DetailMetricRow[] = [
    {
      label: t.cgroupsMemBytes !== null ? 'Container / Total Memory' : 'Process Memory',
      value: memTotalBytes
        ? `${formatBytes(memUsedBytes)} / ${formatBytes(memTotalBytes)} (${formatPercent(memPct, 1)})`
        : formatBytes(memUsedBytes),
      level: getLevelHigherWorse(memPct),
    },
  ]
  if (rssBytes !== null) {
    memRows.push({ label: 'Process RSS (Physical)', value: formatBytes(rssBytes) })
  }
  if (pageCacheEstBytes !== null) {
    memRows.push({ label: 'OS Page Cache (Est. Cgroups − RSS)', value: formatBytes(pageCacheEstBytes) })
  }
  if (t.processVirtualMemBytes !== null) {
    memRows.push({ label: 'Virtual Memory (VSZ)', value: formatBytes(t.processVirtualMemBytes) })
  }
  if (memTotalBytes !== null) {
    memRows.push({ label: 'Memory Limit', value: formatBytes(memTotalBytes) })
  }
  if (t.jemallocAllocatedBytes !== null || t.jemallocResidentBytes !== null) {
    memRows.push({
      label: 'jemalloc Allocated / Resident',
      value: `${formatBytes(t.jemallocAllocatedBytes)} / ${formatBytes(t.jemallocResidentBytes)}`,
    })
  }
  details.process_memory = memRows

  // Dedicated Rust Heap (jemalloc) sub-module drawer
  const heapRows: DetailMetricRow[] = [
    { label: 'jemalloc Allocated (Live Objects)', value: formatBytes(t.jemallocAllocatedBytes) },
    { label: 'jemalloc Active (Pages in Use)', value: formatBytes(t.jemallocActiveBytes) },
    { label: 'jemalloc Resident (RSS Pages)', value: formatBytes(t.jemallocResidentBytes) },
  ]
  if (t.jemallocMappedBytes !== null) {
    heapRows.push({ label: 'jemalloc Mapped', value: formatBytes(t.jemallocMappedBytes) })
  }
  if (t.jemallocRetainedBytes !== null) {
    heapRows.push({ label: 'jemalloc Retained (Virtual)', value: formatBytes(t.jemallocRetainedBytes) })
  }
  if (t.jemallocMetadataBytes !== null) {
    heapRows.push({ label: 'jemalloc Metadata', value: formatBytes(t.jemallocMetadataBytes) })
  }
  if (jemallocFragRatio !== null) {
    heapRows.push({ label: 'Resident / Allocated Ratio', value: `${jemallocFragRatio.toFixed(1)}x` })
  }
  if (rssBytes !== null) {
    heapRows.push({ label: 'Process RSS (Reference)', value: formatBytes(rssBytes) })
  }
  details.process_heap = heapRows

  // Dedicated Open FDs sub-module drawer
  const fdRows: DetailMetricRow[] = [
    { label: 'Open File Descriptors', value: formatCompactNumber(t.openFds), level: fdLvl },
    { label: 'Max FDs Limit (ulimit)', value: formatCompactNumber(t.maxFds) },
    { label: 'FD Utilization', value: formatPercent(fdPct, 2), level: fdLvl },
    {
      label: 'Active Wire Connections (MySQL / PG)',
      value: `${t.mysqlConns ?? '—'} / ${t.pgConns ?? '—'}`,
    },
    { label: 'Total SST Files (region_statistics)', value: formatCompactNumber(info.sstNum) },
  ]
  details.process_fds = fdRows

  const isLiveMetrics = activeSource === 'metrics' && !isSamplingRates
  const zeroIfLive = (v: number | null): number | null => {
    if (v !== null) return v
    return isLiveMetrics ? 0 : null
  }

  // ==================== 2. INGRESS & FRONTEND ====================
  const otlpRows = sumDefined(t.otlpMetricsRate, t.otlpLogsRate, t.otlpTracesRate)
  const logsDocs = sumDefined(t.logsHttpRate, t.lokiLogsRate, t.esDocsRate)
  const totalWriteRows = t.ingestRowsRate ?? t.mitoWriteRowsRate ?? sumDefined(t.prwSamplesRate, otlpRows, logsDocs)
  const grpcInfluxRows =
    totalWriteRows !== null
      ? Math.max(0, totalWriteRows - (t.prwSamplesRate ?? 0) - (otlpRows ?? 0) - (logsDocs ?? 0))
      : null

  const totalReadQps = sumDefined(t.mysqlQps, t.pgQps, t.httpSqlQps, t.promqlQps, t.grpcQueryQps)
  const queryP99Ms = t.httpP99Ms ?? t.mysqlP99Ms ?? t.pgP99Ms ?? t.grpcP99Ms
  const serverErrorRate = sumDefined(t.serversErrorRate, t.http5xxRate)
  const userErrorRate = zeroIfLive(sumDefined(serverErrorRate, t.http4xxRate))
  let http4xxLevel: WatermarkLevel = 0
  if (t.http4xxRate && t.http4xxRate >= 5) {
    http4xxLevel = 4
  } else if (t.http4xxRate && t.http4xxRate > 0) {
    http4xxLevel = 3
  }
  const errorLevel =
    userErrorRate === 0 ? (2 as WatermarkLevel) : maxLevel(getErrorLevel(serverErrorRate, 1), http4xxLevel)
  const p99Lvl = getLatencyLevel(queryP99Ms, { normal: 20, warn: 120, high: 300, critical: 600 })

  const ingressLevel = maxLevel(errorLevel, p99Lvl)
  if (p99Lvl >= 3) {
    pushAlert(p99Lvl, 'card-ingress-read', 'ingress_read', `Query P99 ${formatDurationMs(queryP99Ms)}`)
  }
  details.ingress = [
    { label: 'Total Write Rate', value: formatRate(totalWriteRows, ' rows/s') },
    { label: 'Prometheus Remote Write', value: formatRate(t.prwSamplesRate, ' samples/s') },
    { label: 'OTLP (Metrics / Logs / Traces)', value: formatRate(otlpRows, ' rows/s') },
    { label: 'Logs (HTTP / Loki / ES)', value: formatRate(logsDocs, ' docs/s') },
    { label: 'SQL / Influx / gRPC', value: formatRate(grpcInfluxRows, ' rows/s') },
    { label: 'InfluxDB Write QPS', value: formatRate(t.influxWriteQps, ' req/s') },
  ]
  details.ingress_read = [
    { label: 'Total Query Rate', value: formatRate(totalReadQps, ' req/s') },
    { label: 'Query P99 Latency', value: formatDurationMs(queryP99Ms), level: p99Lvl },
    { label: 'HTTP SQL QPS', value: formatRate(t.httpSqlQps, ' req/s') },
    { label: 'PromQL QPS', value: formatRate(t.promqlQps, ' req/s') },
    { label: 'MySQL Query QPS', value: formatRate(t.mysqlQps, ' req/s') },
    { label: 'PostgreSQL Query QPS', value: formatRate(t.pgQps, ' req/s') },
    { label: 'gRPC Query QPS', value: formatRate(t.grpcQueryQps, ' req/s') },
  ]
  details.ingress_error = [
    { label: 'User Error Rate (Total)', value: formatRate(userErrorRate, '/s'), level: errorLevel },
    {
      label: 'HTTP 4xx Errors (Client)',
      value: formatRate(zeroIfLive(t.http4xxRate), '/s'),
      level: http4xxLevel > 0 ? http4xxLevel : undefined,
    },
    {
      label: 'HTTP 5xx Errors (Server)',
      value: formatRate(zeroIfLive(t.http5xxRate), '/s'),
      level: t.http5xxRate && t.http5xxRate > 0 ? getErrorLevel(t.http5xxRate, 1) : undefined,
    },
    {
      label: 'Wire Protocol Errors (MySQL / PG / gRPC)',
      value: formatRate(zeroIfLive(t.serversErrorRate), '/s'),
      level: t.serversErrorRate && t.serversErrorRate > 0 ? getErrorLevel(t.serversErrorRate, 1) : undefined,
    },
    { label: 'Active MySQL Connections', value: t.mysqlConns !== null ? String(t.mysqlConns) : '—' },
    { label: 'Active PostgreSQL Connections', value: t.pgConns !== null ? String(t.pgConns) : '—' },
    { label: 'Auth Failures', value: formatRate(zeroIfLive(t.authFailureRate), '/s') },
  ]

  // F1 Protocols
  let httpProtoLevel: WatermarkLevel = levelByActivity(Boolean(t.httpQps && t.httpQps > 0))
  if (t.http5xxRate && t.http5xxRate > 0) {
    httpProtoLevel = getErrorLevel(t.http5xxRate, 1)
  } else if (http4xxLevel > 0) {
    httpProtoLevel = http4xxLevel
  }

  const protocols: ProtocolPillData[] = [
    {
      key: 'http',
      name: 'HTTP',
      qps: t.httpQps,
      p99Ms: t.httpP99Ms,
      level: httpProtoLevel,
    },
    {
      key: 'grpc',
      name: 'gRPC',
      qps: t.grpcQps,
      p99Ms: t.grpcP99Ms,
      level: levelByActivity(Boolean(t.grpcQps && t.grpcQps > 0)),
    },
    {
      key: 'mysql',
      name: 'MySQL',
      qps: t.mysqlQps,
      p99Ms: t.mysqlP99Ms,
      connections: t.mysqlConns,
      level: computeProtocolLevel(null, t.mysqlQps, t.mysqlConns),
    },
    {
      key: 'pg',
      name: 'PG',
      qps: t.pgQps,
      p99Ms: t.pgP99Ms,
      connections: t.pgConns,
      level: computeProtocolLevel(null, t.pgQps, t.pgConns),
    },
    {
      key: 'prw',
      name: 'PRW',
      qps: t.prwSamplesRate,
      p99Ms: t.prwFlushP99Ms,
      level: computeProtocolLevel(t.prwDroppedRowsRate, t.prwSamplesRate, null, true),
    },
    {
      key: 'otlp',
      name: 'OTLP',
      qps: otlpRows,
      p99Ms: null,
      level: levelByActivity(Boolean(otlpRows && otlpRows > 0)),
    },
  ]
  const f1TotalQps = sumDefined(t.httpQps, t.grpcQps, t.mysqlQps, t.pgQps)
  const f1Level = errorLevel
  if (f1Level >= 3) pushAlert(f1Level, 'card-F1', 'F1', `Protocol err ${formatRate(userErrorRate)}`)
  details.F1 = [
    { label: 'Total Protocol QPS (HTTP / gRPC / MySQL / PG)', value: formatRate(f1TotalQps, ' req/s') },
    { label: 'HTTP QPS / P99', value: `${formatRate(t.httpQps)} · ${formatDurationMs(t.httpP99Ms)}` },
    ...(t.http4xxRate !== null || t.http5xxRate !== null
      ? [
          {
            label: 'HTTP Errors (4xx / 5xx)',
            value: `${formatRate(t.http4xxRate ?? 0)} / ${formatRate(t.http5xxRate ?? 0)}`,
            level: maxLevel(http4xxLevel, getErrorLevel(t.http5xxRate, 1)),
          },
        ]
      : []),
    { label: 'InfluxDB Write QPS', value: formatRate(t.influxWriteQps) },
    { label: 'PRW Samples Rate', value: formatRate(t.prwSamplesRate, ' samples/s') },
    { label: 'OTLP Rows Rate', value: formatRate(otlpRows, ' rows/s') },
    { label: 'gRPC QPS / P99', value: `${formatRate(t.grpcQps)} · ${formatDurationMs(t.grpcP99Ms)}` },
    { label: 'MySQL QPS / Conns', value: `${formatRate(t.mysqlQps)} · ${t.mysqlConns ?? '—'}` },
    { label: 'PostgreSQL QPS / Conns', value: `${formatRate(t.pgQps)} · ${t.pgConns ?? '—'}` },
    { label: 'Protocol Error Rate (Total)', value: formatRate(userErrorRate), level: errorLevel },
  ]

  // F2 Admission & Sessions
  const reqMemRejectedRate = zeroIfLive(t.reqMemRejectedRate)
  const authFailureRate = zeroIfLive(t.authFailureRate)
  const reqMemPct =
    t.reqMemInUseBytes !== null && t.reqMemLimitBytes && t.reqMemLimitBytes > 0
      ? Math.min(100, (t.reqMemInUseBytes / t.reqMemLimitBytes) * 100)
      : null
  const activeQueries = info.runningQueries.length > 0 ? info.runningQueries.length : t.processListGauge ?? 0
  const longestQueryMs = info.runningQueries.length > 0 ? info.runningQueries[0].elapsedMs : null
  const f2Level: WatermarkLevel =
    reqMemRejectedRate && reqMemRejectedRate > 0
      ? 5
      : maxLevel(getLevelHigherWorse(reqMemPct), getErrorLevel(authFailureRate, 5))
  if (f2Level >= 3) pushAlert(f2Level, 'card-F2', 'F2', `Request Mem ${formatPercent(reqMemPct, 0)}`)
  details.F2 = [
    {
      label: 'Request Memory',
      value: t.reqMemLimitBytes
        ? `${formatBytes(t.reqMemInUseBytes)} / ${formatBytes(t.reqMemLimitBytes)} (${formatPercent(reqMemPct, 0)})`
        : formatBytes(t.reqMemInUseBytes),
      level: getLevelHigherWorse(reqMemPct),
    },
    {
      label: 'Memory Rejections',
      value: formatRate(reqMemRejectedRate),
      level: reqMemRejectedRate && reqMemRejectedRate > 0 ? 5 : 2,
    },
    { label: 'Active Queries (process_list)', value: String(activeQueries) },
    { label: 'Longest Active Query', value: formatDurationMs(longestQueryMs) },
    { label: 'Auth Failures', value: formatRate(authFailureRate) },
  ]

  // F3 PRW Batcher
  const f3Level = computeF3Level(t.prwDroppedRowsRate, t.prwFlushFailuresRate, t.prwPendingRows, t.prwSamplesRate)
  if (f3Level >= 3) pushAlert(f3Level, 'card-F3', 'F3', `PRW batcher`)
  const f3HasAsyncBatcher = t.prwPendingRows !== null || t.prwFlushP99Ms !== null
  details.F3 = [
    { label: 'PRW Samples Rate', value: formatRate(t.prwSamplesRate, ' samples/s') },
    { label: 'Ingest Mode', value: f3HasAsyncBatcher ? 'Async Batcher' : 'Direct (sync)' },
    { label: 'Pending Rows', value: formatCompactNumber(t.prwPendingRows) },
    { label: 'Pending Batches / Workers', value: `${t.prwPendingBatches ?? '—'} / ${t.prwPendingWorkers ?? '—'}` },
    { label: 'Flush P99 Latency', value: formatDurationMs(t.prwFlushP99Ms) },
    {
      label: 'Dropped Rows',
      value: formatRate(t.prwDroppedRowsRate),
      level: t.prwDroppedRowsRate && t.prwDroppedRowsRate > 0 ? 5 : 2,
    },
    { label: 'Flush Failures', value: formatRate(t.prwFlushFailuresRate) },
  ]

  // F4 Pipeline ETL (cap cache-hit degradation at L4 and ignore ultra-low lookup rates < 2/s)
  let f4Level: WatermarkLevel = levelByActivity(Boolean(logsDocs && logsDocs > 0))
  if (t.pipelineCacheHitPct !== null) {
    if (t.pipelineCacheLookupRate !== null && t.pipelineCacheLookupRate < 2) {
      f4Level = t.pipelineCacheHitPct >= 80 ? 2 : levelByActivity(Boolean(logsDocs && logsDocs > 0), 1)
    } else {
      const rawF4Lvl = getLevelHigherBetter(t.pipelineCacheHitPct, { low: 95, normal: 85, warn: 70, high: 50 })
      f4Level = rawF4Lvl === 5 ? 4 : rawF4Lvl
    }
  }
  if (f4Level >= 3) pushAlert(f4Level, 'card-F4', 'F4', `Pipeline cache ${formatPercent(t.pipelineCacheHitPct, 0)}`)
  details.F4 = [
    { label: 'Logs Ingestion (HTTP / Loki / ES)', value: formatRate(logsDocs, ' docs/s') },
    { label: 'Pipeline Cache Hit Rate', value: formatPercent(t.pipelineCacheHitPct), level: f4Level },
  ]

  // F5 Operator
  const f5PendingLvl: WatermarkLevel = t.flowMirrorPendingRows !== null && t.flowMirrorPendingRows > 10_000 ? 3 : 0
  const f5Level = maxLevel(
    f5PendingLvl,
    levelByErrorOrActivity(t.flowMirrorDroppedRate, 3, Boolean(totalWriteRows && totalWriteRows > 0))
  )
  if (f5Level >= 3) {
    pushAlert(
      f5Level,
      'card-F5',
      'F5',
      t.flowMirrorDroppedRate && t.flowMirrorDroppedRate > 0
        ? `Flow mirror drop ${formatRate(t.flowMirrorDroppedRate)}`
        : `Flow mirror pending ${formatCompactNumber(t.flowMirrorPendingRows)}`
    )
  }
  details.F5 = [
    { label: 'Ingest Rows Rate', value: formatRate(totalWriteRows, ' rows/s') },
    { label: 'Bulk Insert Throughput', value: formatBytesPerSec(t.bulkBytesRate) },
    { label: 'Auto Create / Alter Tables', value: formatRate(t.autoDdlRate) },
    { label: 'Delete Rows Rate', value: formatRate(t.deleteRowsRate, ' rows/s') },
    { label: 'Flow Dirty-Window Mirror', value: formatRate(t.flowMirrorRate) },
    {
      label: 'Flow Mirror Pending Rows',
      value: formatCompactNumber(t.flowMirrorPendingRows),
      level: f5PendingLvl > 0 ? f5PendingLvl : undefined,
    },
    {
      label: 'Flow Mirror Dropped',
      value: formatRate(t.flowMirrorDroppedRate),
      level: t.flowMirrorDroppedRate && t.flowMirrorDroppedRate > 0 ? 3 : 2,
    },
  ]

  // F6 Query Engine
  const qWaterfall = buildStages(t.queryStageAvgMs, QUERY_STAGE_ORDER)
  const qLimitBytes = limits.queryMemoryMB ? limits.queryMemoryMB * 1024 * 1024 : null
  const queryMemPct =
    t.queryMemUsageBytes !== null && qLimitBytes && qLimitBytes > 0
      ? Math.min(100, (t.queryMemUsageBytes / qLimitBytes) * 100)
      : null
  const f6Level: WatermarkLevel =
    t.queryMemRejectedRate && t.queryMemRejectedRate > 0
      ? 5
      : maxLevel(
          getLevelHigherWorse(queryMemPct),
          getLatencyLevel(qWaterfall.totalAvgMs, { normal: 15, warn: 100, high: 250, critical: 500 })
        )
  if (f6Level >= 3) pushAlert(f6Level, 'card-F6', 'F6', `Query ${formatDurationMs(qWaterfall.totalAvgMs)}`)
  const mergeScanPollAvgMs =
    t.queryStageAvgMs.merge_scan_poll !== undefined && Number.isFinite(t.queryStageAvgMs.merge_scan_poll)
      ? t.queryStageAvgMs.merge_scan_poll
      : null
  details.F6 = [
    { label: 'Query Avg Total', value: formatDurationMs(qWaterfall.totalAvgMs), level: f6Level },
    ...qWaterfall.stages.map((st) => ({ label: `Stage: ${st.stage}`, value: formatDurationMs(st.avgMs) })),
    ...(mergeScanPollAvgMs !== null && mergeScanPollAvgMs > 0
      ? [{ label: 'Sub-stage: merge_scan_poll (in execute_plan)', value: formatDurationMs(mergeScanPollAvgMs) }]
      : []),
    {
      label: 'Query Memory Pool',
      value: qLimitBytes
        ? `${formatBytes(t.queryMemUsageBytes)} / ${formatBytes(qLimitBytes)} (${formatPercent(queryMemPct, 0)})`
        : formatBytes(t.queryMemUsageBytes),
    },
    {
      label: 'Query Memory Rejections',
      value: formatRate(t.queryMemRejectedRate),
      level: t.queryMemRejectedRate && t.queryMemRejectedRate > 0 ? 5 : 2,
    },
  ]

  // F7 MergeScan
  const f7Level = computeF7Level(t.mergeScanErrorsRate, t.pushdownFallbackErrorsRate, t.mergeScanRegions)
  if (f7Level >= 3) pushAlert(f7Level, 'card-F7', 'F7', `MergeScan err`)
  details.F7 = [
    { label: 'MergeScan Regions Fan-out', value: formatCompactNumber(t.mergeScanRegions) },
    { label: 'MergeScan Errors', value: formatRate(t.mergeScanErrorsRate), level: f7Level },
    { label: 'Pushdown Fallback Errors', value: formatRate(t.pushdownFallbackErrorsRate) },
    { label: 'Dynamic Filter RPCs', value: formatRate(t.dynFilterRate) },
  ]

  // F8 Metadata Cache (cap cold-start cache-hit degradation at L4 and ignore low-volume < 5/s lookups)
  const effectiveMetaHitPct = t.metaCacheHitPct ?? t.pipelineCacheHitPct
  const metaLowVolume =
    t.metaCacheHitPct !== null
      ? t.metaCacheLookupRate !== null && t.metaCacheLookupRate < 5
      : t.pipelineCacheLookupRate !== null && t.pipelineCacheLookupRate < 2
  let rawF8MetaLvl: WatermarkLevel
  if (metaLowVolume) {
    rawF8MetaLvl =
      effectiveMetaHitPct !== null && effectiveMetaHitPct >= 80 ? 2 : levelByActivity(effectiveMetaHitPct !== null, 1)
  } else {
    rawF8MetaLvl = getLevelHigherBetter(effectiveMetaHitPct, { low: 92, normal: 80, warn: 65, high: 45 })
  }
  const rawF8OtlpLvl = getLevelHigherBetter(t.otlpAuxCacheHitPct, { low: 92, normal: 80, warn: 65, high: 45 })
  const f8Level = maxLevel(
    rawF8MetaLvl === 5 ? 4 : rawF8MetaLvl,
    rawF8OtlpLvl === 5 ? 4 : rawF8OtlpLvl,
    getLatencyLevel(t.catalogKvRemoteP99Ms, { normal: 5, warn: 20, high: 60, critical: 150 })
  )
  if (f8Level >= 3) {
    pushAlert(
      f8Level,
      'card-F8',
      'F8',
      t.catalogKvRemoteP99Ms !== null && t.catalogKvRemoteP99Ms >= 20
        ? `KV P99 ${formatDurationMs(t.catalogKvRemoteP99Ms)}`
        : `Meta cache ${formatPercent(effectiveMetaHitPct, 0)}`
    )
  }
  details.F8 = [
    { label: 'Metadata / Catalog Load P99', value: formatDurationMs(t.catalogKvRemoteP99Ms) },
    { label: 'Meta Route/Table Cache Hit', value: formatPercent(t.metaCacheHitPct) },
    { label: 'Pipeline Cache Hit', value: formatPercent(t.pipelineCacheHitPct) },
    { label: 'OTLP Aux Cache Hit', value: formatPercent(t.otlpAuxCacheHitPct) },
  ]

  const frontendLevel = maxLevel(f1Level, f2Level, f3Level, f4Level, f5Level, f6Level, f7Level, f8Level)

  // ==================== 3. DATANODE (D1–D16) ====================
  const putQps = sumOpMap(t.regionReqQpsByType, /^(put|puts|insert|inserts|row_insert|row_inserts)$/i)
  const bulkQps = sumOpMap(t.regionReqQpsByType, /bulk/i)
  const queryQps = sumOpMap(t.regionReqQpsByType, /^(query|scan|get)$/i) ?? t.mitoScanQps
  const findP99 = (pattern: RegExp): number | null => {
    const k = Object.keys(t.regionReqP99MsByType).find((key) => pattern.test(key))
    return k !== undefined ? t.regionReqP99MsByType[k] : null
  }
  const putP99Ms = findP99(/^(put|puts|insert|inserts)$/i)
  const queryRegionP99Ms = findP99(/^(query|scan|get)$/i) ?? t.mitoScanP99Ms
  const regionFailRate = zeroIfLive(t.regionFailRate)
  const d1TotalQps = sumDefined(putQps, bulkQps, queryQps)
  const d1Level = levelByErrorOrActivity(regionFailRate, 5, Boolean(putQps || queryQps))
  if (d1Level >= 5) pushAlert(5, 'card-D1', 'D1', `Region Fail ${formatRate(regionFailRate)}`)
  details.D1 = [
    { label: 'Total Region QPS (Put + Bulk + Query)', value: formatRate(d1TotalQps, ' ops/s') },
    { label: 'Put QPS / P99', value: `${formatRate(putQps)} · ${formatDurationMs(putP99Ms)}` },
    { label: 'Bulk QPS', value: formatRate(bulkQps) },
    { label: 'Query QPS / P99', value: `${formatRate(queryQps)} · ${formatDurationMs(queryRegionP99Ms)}` },
    { label: 'Region Request Failures', value: formatRate(regionFailRate), level: d1Level },
  ]

  // D2 Engine Layer
  const mitoRegions = t.mitoRegionCount ?? info.totalRegions
  const d2Level = levelByErrorOrActivity(t.metricForbiddenRate, 3, Boolean(mitoRegions), 1)
  if (d2Level >= 3) pushAlert(d2Level, 'card-D2', 'D2', `Metric forbidden ${formatRate(t.metricForbiddenRate)}`)
  details.D2 = [
    { label: 'Mito2 Internal Regions (incl. Metric data+meta)', value: formatCompactNumber(mitoRegions) },
    { label: 'Table Regions (region_statistics)', value: formatCompactNumber(info.totalRegions) },
    { label: 'Metric Logical Regions', value: formatCompactNumber(t.metricLogicalRegions) },
    { label: 'Metric Physical Regions', value: formatCompactNumber(t.metricPhysicalRegions) },
    { label: 'Forbidden Requests', value: formatRate(t.metricForbiddenRate) },
  ]

  // D3 Region Workers Grid
  const workerKeys = Array.from(
    new Set([
      ...Object.keys(t.workerRegions),
      ...Object.keys(t.workerWaitP99Ms),
      ...Object.keys(t.workerInflightBatches),
      ...Object.keys(t.workerStalling),
    ])
  ).sort((a, b) => Number(a) - Number(b) || a.localeCompare(b))

  let maxWorkerWaitMs: number | null = null
  let totalInflightBatches: number | null = null
  let stallingCount = 0
  const workers: WorkerCell[] = workerKeys.map((wk) => {
    const waitP99 = t.workerWaitP99Ms[wk] ?? null
    const waitAvg = t.workerWaitAvgMs[wk] ?? null
    const regs = t.workerRegions[wk] ?? null
    const inflight = t.workerInflightBatches[wk] ?? null
    const stall = (t.workerStalling[wk] ?? 0) > 0
    if (waitP99 !== null) {
      maxWorkerWaitMs = maxWorkerWaitMs === null ? waitP99 : Math.max(maxWorkerWaitMs, waitP99)
    }
    if (inflight !== null) {
      totalInflightBatches = (totalInflightBatches ?? 0) + inflight
    }
    if (stall) stallingCount += 1
    const lvl = computeWorkerLevel(stall, waitP99, regs)
    return {
      worker: wk,
      waitP99Ms: waitP99,
      waitAvgMs: waitAvg,
      regions: regs,
      inflightBatches: inflight,
      stalling: stall,
      level: lvl,
    }
  })

  let d3Level: WatermarkLevel = 0
  if (stallingCount > 0) {
    d3Level = 5
  } else if (workers.length > 0) {
    d3Level = maxLevel(...workers.map((w) => w.level))
  }
  if (d3Level >= 3) {
    pushAlert(
      d3Level,
      'card-D3',
      'D3',
      stallingCount > 0 ? `${stallingCount} worker stall` : `Worker wait ${formatDurationMs(maxWorkerWaitMs)}`
    )
  }
  details.D3 = [
    { label: 'Active Workers', value: String(workers.length) },
    { label: 'Max Worker Wait P99', value: formatDurationMs(maxWorkerWaitMs), level: d3Level },
    { label: 'In-flight Write Batches', value: formatCompactNumber(totalInflightBatches) },
    { label: 'Stalling Workers', value: String(stallingCount), level: stallingCount > 0 ? 5 : 2 },
    ...workers.slice(0, 8).map((w) => ({
      label: `Worker #${w.worker}`,
      value: `P99 ${formatDurationMs(w.waitP99Ms)} · ${w.regions ?? 0} regions${w.stalling ? ' · STALL' : ''}`,
      level: w.level,
    })),
  ]

  // D4 Write Path
  const wWaterfall = buildStages(t.writeStageAvgMs, WRITE_STAGE_ORDER)
  const d4Level = computeD4Level(t.writeRejectRate, stallingCount, t.writeStallRate, wWaterfall.totalAvgMs)
  if (d4Level >= 3) {
    pushAlert(
      d4Level,
      'card-D4',
      'D4',
      computeD4AlertLabel(t.writeRejectRate, stallingCount, t.writeStallRate, wWaterfall.totalAvgMs)
    )
  }
  details.D4 = [
    { label: 'Write Stage Total Avg', value: formatDurationMs(wWaterfall.totalAvgMs), level: d4Level },
    { label: 'Write Rows Rate', value: formatRate(t.mitoWriteRowsRate ?? totalWriteRows, ' rows/s') },
    ...wWaterfall.stages.map((st) => ({ label: `Stage: ${st.stage}`, value: formatDurationMs(st.avgMs) })),
    { label: 'Write Stalling Count', value: String(stallingCount), level: stallingCount > 0 ? 4 : 2 },
    {
      label: 'Write Reject Rate',
      value: formatRate(t.writeRejectRate),
      level: t.writeRejectRate && t.writeRejectRate > 0 ? 5 : 2,
    },
  ]

  // D5 WAL
  let d5Level: WatermarkLevel = getLatencyLevel(t.walSyncP99Ms, { normal: 5, warn: 15, high: 40, critical: 100 })
  if (t.walFailing || (t.walRejectedAppendsRate && t.walRejectedAppendsRate > 0)) {
    d5Level = 5
  } else if (t.walStalledAppendsRate && t.walStalledAppendsRate > 0) {
    d5Level = maxLevel(d5Level, 4)
  }
  if (d5Level >= 3) {
    const d5Reason =
      t.walRejectedAppendsRate && t.walRejectedAppendsRate > 0
        ? `WAL reject ${formatRate(t.walRejectedAppendsRate)}`
        : `WAL sync ${formatDurationMs(t.walSyncP99Ms)}`
    pushAlert(d5Level, 'card-D5', 'D5', d5Reason)
  }
  const d5Rows: DetailMetricRow[] = [
    { label: 'WAL Engine', value: t.walEngine },
    { label: 'WAL Write Throughput', value: formatBytesPerSec(t.walWriteBytesRate) },
    { label: 'WAL Sync P99', value: formatDurationMs(t.walSyncP99Ms), level: d5Level },
  ]
  if (t.walLogFileCount !== null) {
    d5Rows.push({
      label: t.walEngine.includes('Object') ? 'WAL Indexed Objects' : 'WAL Log Files',
      value: formatCompactNumber(t.walLogFileCount),
    })
  }
  if (t.walLogEntryCount !== null) {
    d5Rows.push({ label: 'WAL Log Entries', value: formatCompactNumber(t.walLogEntryCount) })
  }
  if (t.walMemUsageBytes !== null) {
    d5Rows.push({ label: 'WAL Memory Usage', value: formatBytes(t.walMemUsageBytes) })
  }
  if (t.walUnpersistedBytes !== null) {
    d5Rows.push({ label: 'WAL Unpersisted Bytes', value: formatBytes(t.walUnpersistedBytes) })
  }
  if (t.walStalledAppendsRate !== null || t.walRejectedAppendsRate !== null) {
    d5Rows.push({
      label: 'WAL Stalled / Rejected Appends',
      value: `${formatRate(t.walStalledAppendsRate)} / ${formatRate(t.walRejectedAppendsRate)}`,
      level: d5Level >= 4 ? d5Level : undefined,
    })
  }
  details.D5 = d5Rows

  // D6 Write Buffer / Memtable
  const wbPct =
    t.writeBufferBytes !== null && wbLimitBytes && wbLimitBytes > 0
      ? Math.min(100, (t.writeBufferBytes / wbLimitBytes) * 100)
      : null
  const d6Level: WatermarkLevel =
    wbPct !== null ? getLevelHigherWorse(wbPct) : levelByActivity(Boolean(t.writeBufferBytes && t.writeBufferBytes > 0))
  if (d6Level >= 3) pushAlert(d6Level, 'card-D6', 'D6', `Write Buffer ${formatPercent(wbPct, 0)}`)
  details.D6 = [
    {
      label: 'Write Buffer Bytes',
      value: wbLimitBytes
        ? `${formatBytes(t.writeBufferBytes)} / ${formatBytes(wbLimitBytes)} (${formatPercent(wbPct, 0)})`
        : formatBytes(t.writeBufferBytes),
      level: d6Level,
    },
    { label: 'Active Time Series', value: formatCompactNumber(t.activeSeries) },
    { label: 'Field Builders', value: formatCompactNumber(t.fieldBuilders) },
    { label: 'Memtable Size (region_statistics)', value: formatBytes(info.memtableBytes) },
  ]

  // D9 Scan & Row-Group Pruning
  const rWaterfall = buildStages(t.readStageAvgMs, READ_STAGE_ORDER)
  const rgBefore = t.rowGroupsByType.before_filtering ?? 0
  const rgMinmax = t.rowGroupsByType.minmax_index_filtered ?? 0
  const rgInv = t.rowGroupsByType.inverted_index_filtered ?? 0
  const rgBf = t.rowGroupsByType.bloom_filter_index_filtered ?? 0
  const rgFt = t.rowGroupsByType.fulltext_index_filtered ?? 0
  const rgFilteredTotal = rgMinmax + rgInv + rgBf + rgFt
  const pruneRatePct = rgBefore > 0 ? Math.min(100, (rgFilteredTotal / rgBefore) * 100) : null

  const scanLimitBytes = limits.scanMemoryMB ? limits.scanMemoryMB * 1024 * 1024 : null
  const scanMemPct =
    t.scanMemBytes !== null && scanLimitBytes && scanLimitBytes > 0
      ? Math.min(100, (t.scanMemBytes / scanLimitBytes) * 100)
      : null

  const d9Level: WatermarkLevel =
    (t.scanRejectedRate && t.scanRejectedRate > 0) || (t.scanExhaustedRate && t.scanExhaustedRate > 0)
      ? 5
      : maxLevel(
          getLevelHigherWorse(scanMemPct),
          getLatencyLevel(rWaterfall.totalAvgMs, { normal: 20, warn: 80, high: 200, critical: 500 })
        )
  if (d9Level >= 3) pushAlert(d9Level, 'card-D9', 'D9', `Scan ${formatDurationMs(rWaterfall.totalAvgMs)}`)
  const rowsBeforeFilter = t.rowsInRowGroupByType.before_filtering ?? null
  const rowsAfterFilter = t.rowsInRowGroupByType.after_filtering ?? null
  const rowsMinmaxFiltered = t.rowsInRowGroupByType.minmax_index_filtered ?? 0
  const rowsInvFiltered = t.rowsInRowGroupByType.inverted_index_filtered ?? 0
  const rowsBfFiltered = t.rowsInRowGroupByType.bloom_filter_index_filtered ?? 0
  const rowsFtFiltered = t.rowsInRowGroupByType.fulltext_index_filtered ?? 0
  const rowsIndexFilteredTotal = rowsMinmaxFiltered + rowsInvFiltered + rowsBfFiltered + rowsFtFiltered
  let rowFilterDropPct: number | null = null
  if (rowsBeforeFilter !== null && rowsBeforeFilter > 0) {
    if (rowsAfterFilter !== null) {
      rowFilterDropPct = Math.max(0, Math.min(100, ((rowsBeforeFilter - rowsAfterFilter) / rowsBeforeFilter) * 100))
    } else {
      rowFilterDropPct = Math.max(0, Math.min(100, (rowsIndexFilteredTotal / rowsBeforeFilter) * 100))
    }
  }
  const mergeDedupRate = t.mergeFilterRowsByType.dedup ?? null

  const d9Rows: DetailMetricRow[] = [
    { label: 'Scan Avg Latency', value: formatDurationMs(rWaterfall.totalAvgMs), level: d9Level },
    ...rWaterfall.stages.map((st) => ({ label: `Stage: ${st.stage}`, value: formatDurationMs(st.avgMs) })),
    { label: 'In-Progress Scans', value: formatCompactNumber(t.inProgressScans) },
    {
      label: 'SSTs / Scan (Avg / P99)',
      value:
        t.readSstCountAvg !== null || t.readSstCountP99 !== null
          ? `${formatCompactNumber(t.readSstCountAvg)} / ${formatCompactNumber(t.readSstCountP99)}`
          : '—',
    },
    { label: 'Row-Group Pruning Rate', value: formatPercent(pruneRatePct) },
    { label: 'Read Rows Rate', value: formatRate(t.readRowsRate, ' rows/s') },
  ]
  if (rowsBeforeFilter !== null) {
    d9Rows.push({
      label: 'Row-Group Rows (Before / Filtered)',
      value: `${formatRate(rowsBeforeFilter, ' rows/s')}${
        rowFilterDropPct !== null ? ` (${formatPercent(rowFilterDropPct, 1)} filtered)` : ''
      }`,
    })
  }
  if (mergeDedupRate !== null) {
    d9Rows.push({ label: 'Merge Dedup Filtered Rows', value: formatRate(mergeDedupRate, ' rows/s') })
  }
  d9Rows.push(
    { label: 'Scan Memory Usage', value: formatBytes(t.scanMemBytes) },
    {
      label: 'Scan Rejected / Exhausted',
      value: `${formatRate(t.scanRejectedRate)} / ${formatRate(t.scanExhaustedRate)}`,
    }
  )
  details.D9 = d9Rows

  // D10 Index
  const invP99 = t.indexApplyP99MsByType.inverted_index ?? t.indexApplyP99MsByType.inverted ?? null
  const bfP99 =
    t.indexApplyP99MsByType.bloom_filter_index ??
    t.indexApplyP99MsByType.bloom_filter ??
    t.indexApplyP99MsByType.bloom ??
    null
  const ftP99 = t.indexApplyP99MsByType.fulltext_index ?? t.indexApplyP99MsByType.fulltext ?? null
  const useRowLevelContrib = rgFilteredTotal <= 0 && rowsIndexFilteredTotal > 0
  const contribTotal = useRowLevelContrib ? rowsIndexFilteredTotal : rgFilteredTotal || 1
  const pruneContrib = useRowLevelContrib
    ? {
        minmax: (rowsMinmaxFiltered / contribTotal) * 100,
        inverted: (rowsInvFiltered / contribTotal) * 100,
        bloom: (rowsBfFiltered / contribTotal) * 100,
        fulltext: (rowsFtFiltered / contribTotal) * 100,
      }
    : {
        minmax: rgFilteredTotal > 0 ? (rgMinmax / contribTotal) * 100 : 0,
        inverted: rgFilteredTotal > 0 ? (rgInv / contribTotal) * 100 : 0,
        bloom: rgFilteredTotal > 0 ? (rgBf / contribTotal) * 100 : 0,
        fulltext: rgFilteredTotal > 0 ? (rgFt / contribTotal) * 100 : 0,
      }
  const d10Level: WatermarkLevel =
    t.indexCleanupFailureRate && t.indexCleanupFailureRate > 0
      ? 4
      : maxLevel(
          getLatencyLevel(invP99, { normal: 5, warn: 20, high: 50, critical: 120 }),
          getLatencyLevel(bfP99, { normal: 5, warn: 20, high: 50, critical: 120 }),
          getLatencyLevel(ftP99, { normal: 15, warn: 50, high: 120, critical: 300 })
        )
  if (d10Level >= 3) {
    const worstIdxMs = Math.max(invP99 ?? 0, bfP99 ?? 0, ftP99 ?? 0)
    pushAlert(
      d10Level,
      'card-D10',
      'D10',
      t.indexCleanupFailureRate && t.indexCleanupFailureRate > 0
        ? `Index cleanup fail`
        : `Index P99 ${formatDurationMs(worstIdxMs)}`
    )
  }
  details.D10 = [
    { label: 'Inverted Index Apply P99', value: formatDurationMs(invP99) },
    { label: 'Bloom Filter Apply P99', value: formatDurationMs(bfP99) },
    { label: 'Fulltext Index Apply P99', value: formatDurationMs(ftP99) },
    ...(rowsIndexFilteredTotal > 0
      ? [
          {
            label: 'Rows Filtered (Inv / BF / FT)',
            value: `${formatRate(rowsInvFiltered)} / ${formatRate(rowsBfFiltered)} / ${formatRate(rowsFtFiltered)}`,
          },
        ]
      : []),
    { label: 'Index Build Rate', value: formatRate(t.indexCreateRowsRate, ' rows/s') },
    { label: 'Artifact Cleanup Failures', value: formatRate(t.indexCleanupFailureRate) },
  ]

  // D11 Cache Matrix
  const cacheTypes = Array.from(
    new Set([...Object.keys(t.cacheHitByType), ...Object.keys(t.cacheMissByType), ...Object.keys(t.cacheBytesByType)])
  )
  const preferredOrder = [
    'sst_meta',
    'page',
    'file',
    'index_content',
    'index_metadata',
    'index',
    'sst_meta_decoded',
    'vector',
    'manifest',
    'range_result',
  ]
  cacheTypes.sort((a, b) => {
    const ia = preferredOrder.indexOf(a)
    const ib = preferredOrder.indexOf(b)
    if (ia >= 0 && ib >= 0) return ia - ib
    if (ia >= 0) return -1
    if (ib >= 0) return 1
    return a.localeCompare(b)
  })

  const caches: CacheRow[] = cacheTypes.slice(0, 5).map((type) => {
    const hit = t.cacheHitByType[type] ?? 0
    const miss = t.cacheMissByType[type] ?? 0
    const total = hit + miss
    const hitRatePct = total > 0 ? (hit / total) * 100 : null
    const bytes = t.cacheBytesByType[type] ?? null
    const cap = t.cacheCapacityByType[type] ?? null
    // Query-result caches (range_result / selector_result / prefilter_result) naturally
    // miss when queries advance with wall-clock time; keep them informational.
    const isResultCache = /_result$/.test(type)
    // Avoid false alarms on cold-start or ultra-low traffic (< 2 lookups/s);
    // cache hit degradation caps at L4 (warning) rather than L5 (critical error).
    let lvl: WatermarkLevel = levelByActivity(Boolean(bytes && bytes > 0), 1)
    if (hitRatePct !== null) {
      if (isResultCache || total < 2) {
        lvl = hitRatePct >= 80 ? 2 : levelByActivity(Boolean(bytes && bytes > 0), 1)
      } else {
        const rawLvl = getLevelHigherBetter(hitRatePct, { low: 95, normal: 85, warn: 70, high: 50 })
        lvl = rawLvl === 5 ? 4 : rawLvl
      }
    }
    return {
      type,
      label: CACHE_LABEL_MAP[type] || type,
      hitRatePct,
      bytes,
      capacityBytes: cap,
      level: lvl,
    }
  })

  const d11Level: WatermarkLevel = caches.length > 0 ? maxLevel(...caches.map((c) => c.level)) : 0
  if (d11Level >= 3) pushAlert(d11Level, 'card-D11', 'D11', `Cache hit rate low`)
  let coreCacheHitSum = 0
  let coreCacheMissSum = 0
  Object.keys(t.cacheHitByType).forEach((k) => {
    if (!/_result$/.test(k)) coreCacheHitSum += t.cacheHitByType[k] ?? 0
  })
  Object.keys(t.cacheMissByType).forEach((k) => {
    if (!/_result$/.test(k)) coreCacheMissSum += t.cacheMissByType[k] ?? 0
  })
  const coreCacheHitPct =
    coreCacheHitSum + coreCacheMissSum > 0 ? (coreCacheHitSum / (coreCacheHitSum + coreCacheMissSum)) * 100 : null
  const totalSizeEvictions = Object.values(t.cacheSizeEvictionByType).reduce((acc, v) => acc + v, 0)
  details.D11 = [
    ...(coreCacheHitPct !== null
      ? [{ label: 'Core Cache Hit Rate (Weighted)', value: formatPercent(coreCacheHitPct), level: d11Level }]
      : []),
    ...caches.map((c) => {
      const evictRate = t.cacheEvictionByType[c.type] ?? 0
      const sizeEvictRate = t.cacheSizeEvictionByType[c.type] ?? 0
      let evictSuffix = ''
      if (sizeEvictRate > 0) {
        evictSuffix = ` · size-evict ${formatRate(sizeEvictRate)}`
      } else if (evictRate > 0) {
        evictSuffix = ` · evict ${formatRate(evictRate)}`
      }
      return {
        label: c.label,
        value: `${formatPercent(c.hitRatePct)} · ${formatBytes(c.bytes)}${
          c.capacityBytes ? ` / ${formatBytes(c.capacityBytes)}` : ''
        }${evictSuffix}`,
        level: c.level,
      }
    }),
    ...(Object.keys(t.cacheEvictionByType).length > 0
      ? [
          {
            label: 'Capacity-Driven Evictions (size)',
            value: formatRate(totalSizeEvictions),
            level: totalSizeEvictions > 50 ? (3 as WatermarkLevel) : undefined,
          },
        ]
      : []),
  ]

  // Background Tasks: D7, D8, D12, D14, D16
  const flushLvl = computeFlushLevel(t.flushFailureRate, t.flushInflight)
  if (flushLvl >= 3) {
    pushAlert(
      flushLvl,
      'card-D7',
      'D7',
      t.flushFailureRate && t.flushFailureRate > 0
        ? `Flush fail ${formatRate(t.flushFailureRate)}`
        : `Flush inflight ${t.flushInflight}`
    )
  }

  const compMemPct =
    t.compactionMemInUseBytes !== null && t.compactionMemLimitBytes && t.compactionMemLimitBytes > 0
      ? Math.min(100, (t.compactionMemInUseBytes / t.compactionMemLimitBytes) * 100)
      : null
  const compactLvl: WatermarkLevel =
    (t.compactionFailureRate && t.compactionFailureRate > 0) ||
    (t.compactionMemRejectedRate && t.compactionMemRejectedRate > 0)
      ? 5
      : maxLevel(
          getLevelHigherWorse(compMemPct),
          levelByActivity(Boolean(t.compactionInflight && t.compactionInflight > 0))
        )
  if (compactLvl >= 3) pushAlert(compactLvl, 'card-D8', 'D8', `Compaction ${formatPercent(compMemPct, 0)}`)

  const manifestLvl = getLatencyLevel(t.manifestP99Ms, { normal: 10, warn: 50, high: 150, critical: 400 })
  if (manifestLvl >= 3) pushAlert(manifestLvl, 'card-D12', 'D12', `Manifest P99 ${formatDurationMs(t.manifestP99Ms)}`)
  const gcLvl = levelByErrorOrActivity(t.gcErrorRate, 5, Boolean(t.gcRunsRate && t.gcRunsRate > 0))
  if (gcLvl >= 3) pushAlert(gcLvl, 'card-D14', 'D14', `GC err ${formatRate(t.gcErrorRate)}`)

  const bgTasks: BgTaskItem[] = [
    {
      id: 'D7',
      name: 'FLUSH',
      subLabel: t.flushBytesRate !== null ? formatBytesPerSec(t.flushBytesRate) : 'idle',
      inflight: t.flushInflight,
      active: (t.flushInflight ?? 0) > 0,
      level: flushLvl,
    },
    {
      id: 'D8',
      name: 'COMPACT',
      subLabel: compMemPct !== null ? `mem ${compMemPct.toFixed(0)}%` : `${info.compactionTasksCount ?? 0} tasks`,
      inflight: t.compactionInflight ?? info.compactionTasksCount,
      active: (t.compactionInflight ?? info.compactionTasksCount ?? 0) > 0,
      level: compactLvl,
    },
    {
      id: 'D12',
      name: 'MANIFEST',
      subLabel: t.manifestP99Ms !== null ? formatDurationMs(t.manifestP99Ms) : 'idle',
      inflight: null,
      active: (t.manifestP99Ms ?? 0) > 0,
      level: manifestLvl,
    },
    {
      id: 'D14',
      name: 'GC',
      subLabel: t.gcRunsRate && t.gcRunsRate > 0 ? formatRate(t.gcDeletedFilesRate, ' f/s') : 'idle',
      inflight: null,
      active: (t.gcRunsRate ?? 0) > 0,
      level: gcLvl,
    },
    {
      id: 'D16',
      name: 'RUNTIME',
      subLabel: threadsIdlePct !== null ? `idle ${threadsIdlePct.toFixed(0)}%` : '—',
      inflight: null,
      active: false,
      level: thrLvl,
    },
  ]

  const flushReasonRows: DetailMetricRow[] = Object.entries(t.flushRequestsByReason)
    .filter(([, rate]) => rate > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([reason, rate]) => ({
      label: `Flush Reason: ${reason}`,
      value: formatRate(rate),
      level: /EngineFull|MemtableFull/i.test(reason) ? (3 as WatermarkLevel) : undefined,
    }))

  details.D7 = [
    { label: 'In-flight Flushes', value: formatCompactNumber(t.flushInflight) },
    { label: 'Flush Throughput', value: formatBytesPerSec(t.flushBytesRate) },
    { label: 'Flushed SST Files Rate', value: formatRate(t.flushFilesRate, ' f/s') },
    { label: 'Flush P99 Latency', value: formatDurationMs(t.flushP99Ms) },
    { label: 'Flush Failures', value: formatRate(t.flushFailureRate), level: flushLvl },
    ...flushReasonRows,
  ]

  const compStageRows: DetailMetricRow[] = Object.entries(t.compactionStageAvgMs)
    .filter(([, ms]) => ms > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([stage, ms]) => ({
      label: `Stage: ${stage}`,
      value: formatDurationMs(ms),
    }))

  const l0SstFiles = t.sstFilesByLevel['0'] ?? null
  const l1SstFiles = t.sstFilesByLevel['1'] ?? null

  details.D8 = [
    { label: 'In-flight Compactions', value: formatCompactNumber(t.compactionInflight ?? info.compactionTasksCount) },
    {
      label: 'Ready / Admitted Units',
      value: `${formatCompactNumber(t.compactionReadyUnits)} / ${formatCompactNumber(t.compactionAdmittedUnits)}`,
    },
    { label: 'Compaction Duration P99', value: formatDurationMs(t.compactionTotalP99Ms) },
    {
      label: 'Admission / Memory Wait P99',
      value: `${formatDurationMs(t.compactionAdmissionWaitP99Ms)} / ${formatDurationMs(t.compactionMemWaitP99Ms)}`,
    },
    ...(t.regionCompactionProgressAvgPct !== null
      ? [
          {
            label: 'L1 Compaction Progress (Avg / Min)',
            value: `${formatPercent(t.regionCompactionProgressAvgPct, 0)} / ${formatPercent(
              t.regionCompactionProgressMinPct,
              0
            )}`,
          },
        ]
      : []),
    ...(l0SstFiles !== null || l1SstFiles !== null
      ? [
          {
            label: 'Visible SST Files (L0 / L1)',
            value: `L0 ${formatCompactNumber(l0SstFiles ?? 0)} / L1 ${formatCompactNumber(l1SstFiles ?? 0)}`,
          },
        ]
      : []),
    {
      label: 'Compaction Memory',
      value: t.compactionMemLimitBytes
        ? `${formatBytes(t.compactionMemInUseBytes)} / ${formatBytes(t.compactionMemLimitBytes)} (${formatPercent(
            compMemPct,
            0
          )})`
        : formatBytes(t.compactionMemInUseBytes),
      level: getLevelHigherWorse(compMemPct),
    },
    {
      label: 'Total Compaction I/O (In + Out)',
      value: formatBytesPerSec(sumDefined(t.compactionInputBytesRate, t.compactionOutputBytesRate)),
    },
    {
      label: 'Compaction Input / Output',
      value: `${formatBytesPerSec(t.compactionInputBytesRate)} / ${formatBytesPerSec(t.compactionOutputBytesRate)}`,
    },
    {
      label: 'Failures / Mem Rejects',
      value: `${formatRate(t.compactionFailureRate)} / ${formatRate(t.compactionMemRejectedRate)}`,
    },
    ...compStageRows,
  ]
  details.D12 = [{ label: 'Manifest Op P99', value: formatDurationMs(t.manifestP99Ms), level: manifestLvl }]
  details.D14 = [
    { label: 'GC Runs Rate', value: formatRate(t.gcRunsRate) },
    { label: 'Files Deleted Rate', value: formatRate(t.gcDeletedFilesRate) },
    { label: 'Referenced SST Files', value: formatCompactNumber(t.gcRefFileCount) },
    { label: 'GC Duration P99', value: formatDurationMs(t.gcDurationP99Ms) },
    { label: 'GC Errors Rate', value: formatRate(t.gcErrorRate), level: gcLvl },
  ]

  const d16Rows: DetailMetricRow[] = [
    ...(t.processThreads !== null
      ? [{ label: 'OS Threads (process_threads)', value: formatCompactNumber(t.processThreads) }]
      : []),
    { label: 'Alive Runtime Threads', value: formatCompactNumber(t.threadsAlive) },
    { label: 'Idle Runtime Threads', value: formatCompactNumber(t.threadsIdle) },
    { label: 'Idle Ratio', value: formatPercent(threadsIdlePct, 0), level: thrLvl },
    ...runtimePools.map((pool) => ({
      label: `Pool [${pool.name}]`,
      value: `${pool.idle} / ${pool.alive} idle (${formatPercent(pool.idlePct, 0)})`,
      level: getLevelHigherBetter(pool.idlePct, { low: 60, normal: 35, warn: 20, high: 10 }),
    })),
  ]
  if (t.workloadSchedulerEnabled) {
    d16Rows.push({
      label: 'Workload Scheduler (Active Polls)',
      value: `Enabled · ${formatCompactNumber(t.workloadSchedulerActivePolls)} active`,
    })
    const wlNames = Array.from(
      new Set([
        ...Object.keys(t.workloadSchedulerQueuedByWorkload),
        ...Object.keys(t.workloadSchedulerWaitMsRateByWorkload),
      ])
    ).sort()
    wlNames.forEach((wl) => {
      const queued = t.workloadSchedulerQueuedByWorkload[wl] ?? 0
      const waitMs = t.workloadSchedulerWaitMsRateByWorkload[wl] ?? 0
      d16Rows.push({
        label: `Scheduler [${wl}] Queue / Wait`,
        value: `${formatCompactNumber(queued)} queued · ${formatDurationMs(waitMs)}/s`,
        level: queued > 0 ? (3 as WatermarkLevel) : undefined,
      })
    })
  }
  details.D16 = d16Rows

  const writeRejectRate = zeroIfLive(t.writeRejectRate)
  const opendalErrorRate = zeroIfLive(t.opendalErrorRate)
  const queryMemRejectedRate = zeroIfLive(t.queryMemRejectedRate)
  const mergeScanErrorsRate = zeroIfLive(t.mergeScanErrorsRate)
  const pushdownFallbackErrorsRate = zeroIfLive(t.pushdownFallbackErrorsRate)

  const opReadQps = sumOpMap(t.opendalQpsByOp, /read/i)
  const opReadBytes = sumOpMap(t.opendalBytesByOp, /read/i)
  const opReadP99Ms = maxOpMap(t.opendalP99MsByOp, /read/i)
  const opReadTtfbP99Ms = maxOpMap(t.opendalTtfbP99MsByOp, /read/i)
  const opWriteQps = sumOpMap(t.opendalQpsByOp, /write/i)
  const opWriteBytes = sumOpMap(t.opendalBytesByOp, /write/i)
  const opWriteP99Ms = maxOpMap(t.opendalP99MsByOp, /write/i)
  const opListQps = sumOpMap(t.opendalQpsByOp, /list/i)
  const opInFlightOps = sumOpMap(t.opendalExecutingByOp, /.*/)
  const opReadLatLvl = getLatencyLevel(opReadP99Ms, { normal: 25, warn: 250, high: 800, critical: 2000 })
  const opWriteLatLvl = getLatencyLevel(opWriteP99Ms, { normal: 50, warn: 400, high: 1200, critical: 3000 })
  const d13Level: WatermarkLevel =
    opendalErrorRate && opendalErrorRate > 0
      ? 5
      : maxLevel(opReadLatLvl, opWriteLatLvl, levelByActivity(Boolean(opReadQps || opWriteQps)))
  if (d13Level >= 3) {
    const d13Msg =
      opendalErrorRate && opendalErrorRate > 0
        ? `OpenDAL Error ${formatRate(opendalErrorRate)}`
        : `OpenDAL P99 ${formatDurationMs(Math.max(opReadP99Ms ?? 0, opWriteP99Ms ?? 0))}`
    pushAlert(d13Level, 'card-D13', 'D13', d13Msg)
  }
  details.D13 = [
    {
      label: 'Total Storage I/O (Read + Write)',
      value: formatBytesPerSec(sumDefined(opReadBytes, opWriteBytes)),
    },
    { label: 'Read QPS / Bandwidth', value: `${formatRate(opReadQps)} · ${formatBytesPerSec(opReadBytes)}` },
    { label: 'Read P99 / TTFB P99', value: `${formatDurationMs(opReadP99Ms)} / ${formatDurationMs(opReadTtfbP99Ms)}` },
    { label: 'Write QPS / Bandwidth', value: `${formatRate(opWriteQps)} · ${formatBytesPerSec(opWriteBytes)}` },
    { label: 'Write P99 Latency', value: formatDurationMs(opWriteP99Ms), level: opWriteLatLvl },
    { label: 'List QPS', value: formatRate(opListQps) },
    { label: 'In-flight Storage Ops', value: formatCompactNumber(opInFlightOps) },
    { label: 'Storage Errors (excl. NotFound)', value: formatRate(opendalErrorRate), level: d13Level },
  ]

  const datanodeLevel = maxLevel(
    d1Level,
    d2Level,
    d3Level,
    d4Level,
    d5Level,
    d6Level,
    d9Level,
    d10Level,
    d11Level,
    flushLvl,
    compactLvl,
    manifestLvl,
    gcLvl,
    d13Level
  )

  // ==================== 4. STORAGE ====================
  const schemeLower = (t.opendalScheme || '').toLowerCase()
  const backendLabelMap: Record<string, string> = {
    s3: 'S3',
    oss: 'OSS',
    gcs: 'GCS',
    azblob: 'Azure',
    fs: 'Local FS',
  }
  const backendLabel = backendLabelMap[schemeLower] || (schemeLower ? schemeLower.toUpperCase() : '')
  const isObjectStore = ['s3', 'oss', 'gcs', 'azblob'].includes(schemeLower)

  const objectBytes = sumDefined(info.sstBytes, info.indexBytes, info.manifestBytes)
  const totalDisk = objectBytes && objectBytes > 0 ? objectBytes : info.totalDiskBytes ?? objectBytes
  const shareBase = objectBytes && objectBytes > 0 ? objectBytes : totalDisk
  const sstSharePct =
    info.sstBytes !== null && shareBase && shareBase > 0 ? Math.min(100, (info.sstBytes / shareBase) * 100) : null
  const indexSharePct =
    info.indexBytes !== null && shareBase && shareBase > 0 ? Math.min(100, (info.indexBytes / shareBase) * 100) : null

  const quotaBytes =
    limits.storageQuotaGB && limits.storageQuotaGB > 0 ? limits.storageQuotaGB * 1024 * 1024 * 1024 : null
  const quotaPct =
    totalDisk !== null && quotaBytes && quotaBytes > 0 ? Math.min(100, (totalDisk / quotaBytes) * 100) : null
  const quotaLevel: WatermarkLevel = quotaPct !== null ? getLevelHigherWorse(quotaPct) : 0
  if (quotaLevel >= 3) {
    pushAlert(
      quotaLevel,
      'card-storage-sst',
      'storage',
      `Storage ${backendLabel || 'Disk'} ${formatPercent(quotaPct, 0)}`
    )
  }

  const writeCacheBytes = sumDefined(t.cacheBytesByType.file, t.cacheBytesByType.index, t.cacheBytesByType.manifest)
  const manualWcBytes = limits.writeCacheGB ? limits.writeCacheGB * 1024 * 1024 * 1024 : null
  const writeCacheLimitBytes =
    t.cacheCapacityByType.file && t.cacheCapacityByType.file > 0 ? t.cacheCapacityByType.file : manualWcBytes
  const writeCachePct =
    writeCacheBytes !== null && writeCacheLimitBytes && writeCacheLimitBytes > 0
      ? Math.min(100, (writeCacheBytes / writeCacheLimitBytes) * 100)
      : null
  const writeCacheLevel: WatermarkLevel =
    writeCachePct !== null
      ? getLevelHigherWorse(writeCachePct)
      : levelByActivity(Boolean(writeCacheBytes && writeCacheBytes > 0), 1)
  if (writeCacheLevel >= 3) {
    pushAlert(
      writeCacheLevel,
      'card-storage-wcache',
      'storage_wcache',
      `Write Cache ${formatPercent(writeCachePct, 0)}`
    )
  }

  let wcLimitDisplay = 'N/A (Local FS)'
  if (writeCacheLimitBytes) {
    wcLimitDisplay = formatBytes(writeCacheLimitBytes)
  } else if (isObjectStore) {
    wcLimitDisplay = 'Not Set (Limits)'
  }

  details.storage_wcache = [
    { label: 'Storage Backend (OpenDAL)', value: backendLabel || 'Local FS' },
    {
      label: 'Local Write Cache Used',
      value: writeCacheLimitBytes
        ? `${formatBytes(writeCacheBytes)} / ${formatBytes(writeCacheLimitBytes)} (${formatPercent(writeCachePct, 1)})`
        : formatBytes(writeCacheBytes),
      level: writeCacheLevel,
    },
    { label: 'SST File Cache (`file`)', value: formatBytes(t.cacheBytesByType.file ?? null) },
    { label: 'Index Cache (`index`)', value: formatBytes(t.cacheBytesByType.index ?? null) },
    { label: 'Manifest Cache (`manifest`)', value: formatBytes(t.cacheBytesByType.manifest ?? null) },
    { label: 'Configured Capacity Limit', value: wcLimitDisplay },
  ]

  details.storage = [
    ...(backendLabel ? [{ label: 'Storage Backend (OpenDAL)', value: backendLabel }] : []),
    {
      label: isObjectStore ? 'Object Storage Used' : 'Persisted Files (SST + Index + Manifest)',
      value: quotaBytes
        ? `${formatBytes(totalDisk)} / ${formatBytes(quotaBytes)} (${formatPercent(quotaPct, 1)})`
        : `${formatBytes(totalDisk)}${isObjectStore ? ' (Elastic)' : ''}`,
      level: quotaLevel > 0 ? quotaLevel : undefined,
    },
    ...(info.totalDiskBytes !== null && info.totalDiskBytes !== totalDisk
      ? [{ label: 'Est. Total Region Disk (incl. Mem/WAL)', value: formatBytes(info.totalDiskBytes) }]
      : []),
    {
      label: 'Parquet SST Size / Total Files',
      value: `${formatBytes(info.sstBytes)} (${formatCompactNumber(info.sstNum)} files)`,
    },
    ...(l0SstFiles !== null || l1SstFiles !== null
      ? [
          {
            label: 'Data Region SSTs by Level (L0 / L1)',
            value: `L0 ${formatCompactNumber(l0SstFiles ?? 0)} / L1 ${formatCompactNumber(l1SstFiles ?? 0)}`,
          },
        ]
      : []),
    ...(t.regionCompactionProgressAvgPct !== null
      ? [
          {
            label: 'L1 Compaction Progress (Avg / Min)',
            value: `${formatPercent(t.regionCompactionProgressAvgPct, 0)} / ${formatPercent(
              t.regionCompactionProgressMinPct,
              0
            )}`,
          },
        ]
      : []),
    { label: 'Index Size', value: formatBytes(info.indexBytes) },
    { label: 'Manifest Size', value: formatBytes(info.manifestBytes) },
    { label: 'Memtable Size', value: formatBytes(info.memtableBytes) },
    {
      label: 'Local Write Cache',
      value: writeCacheLimitBytes
        ? `${formatBytes(writeCacheBytes)} / ${formatBytes(writeCacheLimitBytes)} (${formatPercent(writeCachePct, 1)})`
        : formatBytes(writeCacheBytes),
      level: writeCacheLevel,
    },
  ]

  // ==================== 5. FLOWNODE ====================
  const activeFlows = info.flowsCount ?? t.flowTaskCount
  const flowErrorRate = zeroIfLive(t.flowErrorRate)
  const flowLevel: WatermarkLevel =
    flowErrorRate && flowErrorRate > 0
      ? 5
      : getLatencyLevel(t.flowBatchQueryP99Ms, { normal: 200, warn: 1000, high: 3000, critical: 8000 })
  if (flowLevel >= 3) {
    pushAlert(
      flowLevel,
      'card-FL2',
      'FL2',
      flowErrorRate && flowErrorRate > 0
        ? `Flow err ${formatRate(flowErrorRate)}`
        : `Flow ${formatDurationMs(t.flowBatchQueryP99Ms)}`
    )
  }
  details.FL1 = [
    { label: 'Dirty Windows', value: formatCompactNumber(t.flowDirtyWindows) },
    ...(t.flowQueryWindowAvgSecs !== null
      ? [{ label: 'Avg Query Window Size', value: formatDurationMs(t.flowQueryWindowAvgSecs * 1000) }]
      : []),
    ...(t.flowStalledWindowAvgSecs !== null
      ? [
          {
            label: 'Stalled Window Lag',
            value: formatDurationMs(t.flowStalledWindowAvgSecs * 1000),
            level: t.flowStalledWindowAvgSecs >= 60 ? (3 as WatermarkLevel) : undefined,
          },
        ]
      : []),
  ]
  details.FL2 = [
    { label: 'Batch Query Avg', value: formatDurationMs(t.flowBatchQueryP99Ms), level: flowLevel },
    ...(t.flowSlowQueryP99Ms !== null
      ? [{ label: 'Slow Query P99', value: formatDurationMs(t.flowSlowQueryP99Ms) }]
      : []),
  ]
  details.FL3 = [
    { label: 'Flow In / Out Rows', value: `${formatRate(t.flowInRowsRate)} / ${formatRate(t.flowOutRowsRate)}` },
    { label: 'Batching Errors', value: formatRate(flowErrorRate), level: flowLevel },
  ]

  // ==================== 6. ANIMATED PIPES ====================
  const feToDnWrite = putQps ?? bulkQps ?? totalWriteRows
  const feToDnRead = queryQps ?? totalReadQps
  const dnToStorageWrite = t.flushBytesRate ?? opWriteBytes
  const storageToDnRead = opReadBytes

  const pipes = {
    p1WriteIn: {
      id: 'p1',
      rate: totalWriteRows,
      displayText: isSamplingRates ? '...' : formatRate(totalWriteRows, '/s'),
      direction: 'forward' as const,
      channel: 'write' as const,
      level: maxLevel(errorLevel, f3Level),
      sampling: isSamplingRates,
    },
    p2QueryIn: {
      id: 'p2',
      rate: totalReadQps,
      displayText: isSamplingRates ? '...' : formatRate(totalReadQps, '/s'),
      direction: 'reverse' as const,
      channel: 'read' as const,
      level: maxLevel(p99Lvl, f6Level),
      sampling: isSamplingRates,
    },
    p3FeToDnWrite: {
      id: 'p3',
      rate: feToDnWrite,
      displayText: isSamplingRates ? '...' : formatRate(feToDnWrite, '/s'),
      direction: 'forward' as const,
      channel: 'write' as const,
      level: maxLevel(d3Level, d4Level),
      sampling: isSamplingRates,
    },
    p4FeToDnRead: {
      id: 'p4',
      rate: feToDnRead,
      displayText: isSamplingRates ? '...' : formatRate(feToDnRead, '/s'),
      direction: 'reverse' as const,
      channel: 'read' as const,
      level: maxLevel(f7Level, d9Level),
      sampling: isSamplingRates,
    },
    p5DnToStorageWrite: {
      id: 'p5',
      rate: dnToStorageWrite,
      displayText: isSamplingRates ? '...' : formatBytesPerSec(dnToStorageWrite),
      direction: 'forward' as const,
      channel: 'write' as const,
      level: maxLevel(flushLvl, d13Level),
      sampling: isSamplingRates,
    },
    p6StorageToDnRead: {
      id: 'p6',
      rate: storageToDnRead,
      displayText: isSamplingRates ? '...' : formatBytesPerSec(storageToDnRead),
      direction: 'reverse' as const,
      channel: 'read' as const,
      level: maxLevel(d9Level, d13Level),
      sampling: isSamplingRates,
    },
  }

  return {
    timestamp: Date.now(),
    deployMode: info.deployMode,
    nodeCount: info.nodeCount,
    activeSource,
    sampleCount,
    isSamplingRates,
    process: {
      hostname: info.hostname,
      addr: info.addr,
      version: info.version,
      gitCommit: info.gitCommit,
      uptime: info.uptime,
      startTimeMs,
      cpuPct,
      cpuUsedMillicores,
      cpuTotalMillicores,
      memUsedBytes,
      memTotalBytes,
      memPct,
      rssBytes,
      virtualMemBytes: t.processVirtualMemBytes,
      cgroupsMemBytes: t.cgroupsMemBytes,
      jemallocAllocatedBytes: t.jemallocAllocatedBytes,
      jemallocResidentBytes: t.jemallocResidentBytes,
      jemallocFragRatio,
      osThreads: t.processThreads,
      threadsAlive: t.threadsAlive,
      threadsIdle: t.threadsIdle,
      threadsIdlePct,
      runtimePools,
      openFds: t.openFds,
      maxFds: t.maxFds,
      fdPct,
    },
    control: {
      databases: info.databases,
      tables: info.tables,
      regions: info.totalRegions ?? mitoRegions,
      totalRows: info.totalRows,
      activeProcedures: info.activeProcedures,
      flowsCount: activeFlows,
      walEngine: t.walEngine,
      metadataEngine: 'RaftEngine KV',
    },
    ingress: {
      totalWriteRows,
      prwSamples: t.prwSamplesRate,
      otlpRows,
      logsDocs,
      grpcInfluxRows,
      totalReadQps,
      queryP99Ms,
      userErrorRate,
      mysqlConns: t.mysqlConns,
      pgConns: t.pgConns,
      level: ingressLevel,
      errorLevel,
    },
    frontend: {
      level: frontendLevel,
      f1: { protocols, errorRate: userErrorRate, level: f1Level },
      f2: {
        reqMemInUseBytes: t.reqMemInUseBytes,
        reqMemLimitBytes: t.reqMemLimitBytes,
        reqMemPct,
        reqMemRejectedRate,
        activeQueries,
        longestQueryMs,
        authFailureRate,
        level: f2Level,
      },
      f3: {
        samplesRate: t.prwSamplesRate,
        pendingRows: t.prwPendingRows,
        pendingBatches: t.prwPendingBatches,
        pendingWorkers: t.prwPendingWorkers,
        flushP99Ms: t.prwFlushP99Ms,
        droppedRowsRate: t.prwDroppedRowsRate,
        flushFailuresRate: t.prwFlushFailuresRate,
        level: f3Level,
        unsupported: !t.hasPrwMetrics && activeSource !== 'sql_only',
      },
      f4: {
        logsIngestRate: logsDocs,
        pipelineCacheHitPct: t.pipelineCacheHitPct,
        level: f4Level,
        unsupported: logsDocs === null && t.pipelineCacheHitPct === null && activeSource !== 'sql_only',
      },
      f5: {
        ingestRowsRate: totalWriteRows,
        bulkBytesRate: t.bulkBytesRate,
        bulkRowsRate: t.bulkRowsRate,
        autoDdlRate: t.autoDdlRate,
        deleteRowsRate: t.deleteRowsRate,
        flowMirrorRate: t.flowMirrorRate,
        flowMirrorDroppedRate: t.flowMirrorDroppedRate,
        level: f5Level,
      },
      f6: {
        stages: qWaterfall.stages,
        totalAvgMs: qWaterfall.totalAvgMs,
        queryMemUsageBytes: t.queryMemUsageBytes,
        queryMemPct,
        queryMemRejectedRate,
        level: f6Level,
      },
      f7: {
        mergeScanRegions: t.mergeScanRegions,
        mergeScanErrorsRate,
        pushdownFallbackErrorsRate,
        dynFilterRate: t.dynFilterRate,
        level: f7Level,
      },
      f8: {
        catalogKvRemoteP99Ms: t.catalogKvRemoteP99Ms,
        pipelineHitPct: effectiveMetaHitPct,
        otlpAuxHitPct: t.otlpAuxCacheHitPct,
        level: f8Level,
      },
    },
    datanode: {
      level: datanodeLevel,
      leaderRegions: info.leaderRegions,
      followerRegions: info.followerRegions,
      d1: {
        putQps,
        putP99Ms,
        bulkQps,
        queryQps,
        queryP99Ms: queryRegionP99Ms,
        failRate: regionFailRate,
        level: d1Level,
      },
      d2: {
        metricLogicalRegions: t.metricLogicalRegions,
        metricPhysicalRegions: t.metricPhysicalRegions,
        mitoRegions,
        forbiddenRate: t.metricForbiddenRate,
        level: d2Level,
      },
      d3: {
        workers,
        maxWaitP99Ms: maxWorkerWaitMs,
        totalInflightBatches,
        stallingCount,
        level: d3Level,
      },
      d4: {
        stages: wWaterfall.stages,
        totalAvgMs: wWaterfall.totalAvgMs,
        writeRowsRate: t.mitoWriteRowsRate ?? totalWriteRows,
        writeStallCount: stallingCount,
        writeRejectRate,
        level: d4Level,
      },
      d5: {
        engine: t.walEngine,
        writeBytesRate: t.walWriteBytesRate,
        syncP99Ms: t.walSyncP99Ms,
        logFileCount: t.walLogFileCount,
        unpersistedBytes: t.walUnpersistedBytes,
        failing: t.walFailing,
        level: d5Level,
      },
      d6: {
        writeBufferBytes: t.writeBufferBytes,
        writeBufferLimitBytes: wbLimitBytes,
        writeBufferPct: wbPct,
        activeSeries: t.activeSeries,
        fieldBuilders: t.fieldBuilders,
        memtableBytes: info.memtableBytes,
        level: d6Level,
      },
      d9: {
        stages: rWaterfall.stages,
        totalAvgMs: rWaterfall.totalAvgMs,
        pruneRatePct,
        readRowsRate: t.readRowsRate,
        inProgressScans: t.inProgressScans,
        readSstCountAvg: t.readSstCountAvg,
        scanMemBytes: t.scanMemBytes,
        scanMemPct,
        scanRejectedRate: t.scanRejectedRate,
        scanExhaustedRate: t.scanExhaustedRate,
        level: d9Level,
      },
      d10: {
        invertedP99Ms: invP99,
        bloomP99Ms: bfP99,
        fulltextP99Ms: ftP99,
        createRowsRate: t.indexCreateRowsRate,
        cleanupFailuresRate: t.indexCleanupFailureRate,
        pruneContrib,
        level: d10Level,
      },
      d11: {
        caches,
        level: d11Level,
      },
      d13: {
        scheme: backendLabel,
        readQps: opReadQps,
        readBytesRate: opReadBytes,
        readP99Ms: opReadP99Ms,
        writeQps: opWriteQps,
        writeBytesRate: opWriteBytes,
        writeP99Ms: opWriteP99Ms,
        listQps: opListQps,
        inFlightOps: opInFlightOps,
        errorRate: opendalErrorRate,
        level: d13Level,
      },
      bgTasks,
      flushBytesRate: t.flushBytesRate,
      flushInflight: t.flushInflight,
      compactionInflight: t.compactionInflight,
      compactionMemInUseBytes: t.compactionMemInUseBytes,
      compactionMemLimitBytes: t.compactionMemLimitBytes,
      compactionMemPct: compMemPct,
    },
    storage: {
      scheme: schemeLower,
      backendLabel,
      totalDiskBytes: totalDisk,
      objectBytes,
      sstBytes: info.sstBytes,
      sstNum: info.sstNum,
      l0SstFiles,
      l1SstFiles,
      compactionProgressAvgPct: t.regionCompactionProgressAvgPct,
      sstSharePct,
      indexBytes: info.indexBytes,
      indexSharePct,
      manifestBytes: info.manifestBytes,
      memtableBytes: info.memtableBytes,
      quotaBytes,
      quotaPct,
      quotaLevel,
      writeCacheBytes,
      writeCacheLimitBytes,
      writeCachePct,
      writeCacheLevel,
    },
    flownode: {
      activeFlows,
      dirtyWindows: t.flowDirtyWindows,
      batchQueryP99Ms: t.flowBatchQueryP99Ms,
      inRowsRate: t.flowInRowsRate,
      outRowsRate: t.flowOutRowsRate,
      errorRate: flowErrorRate,
      level: flowLevel,
    },
    pipes,
    alerts: alerts.sort((a, b) => b.level - a.level),
    details,
    runningQueries: info.runningQueries.slice(0, 5),
    compactionTasksCount: info.compactionTasksCount,
  }
}
