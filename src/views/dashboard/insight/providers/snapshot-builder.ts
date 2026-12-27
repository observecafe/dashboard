import type {
  ActiveSourceKind,
  AlertItem,
  BgTaskItem,
  CacheRow,
  ClusterNodeSummary,
  ClusterScope,
  DetailMetricRow,
  InsightLimits,
  InsightSnapshot,
  MetasrvData,
  ProtocolPillData,
  RemoteCompactorData,
  RoleHotspotSummary,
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
import type { InfoSchemaData, RawClusterNode } from './info-schema-provider'

/**
 * Canonical intermediate telemetry bag emitted identically by both
 * DirectMetricsProvider (`/metrics`) and PromQLProvider (Scheme a).
 */
export interface TelemetryMetrics {
  /** Fallback Linux process CPU % when cluster_info lacks cpu columns */
  processCpuPct: number | null
  processMemBytes: number | null
  processMemLimitBytes: number | null
  threadsAlive: number | null
  threadsIdle: number | null

  // Ingress & F1
  ingestRowsRate: number | null
  prwSamplesRate: number | null
  otlpMetricsRate: number | null
  otlpLogsRate: number | null
  otlpTracesRate: number | null
  logsHttpRate: number | null
  lokiLogsRate: number | null
  esDocsRate: number | null
  influxWriteQps: number | null
  httpQps: number | null
  httpP99Ms: number | null
  grpcQps: number | null
  grpcP99Ms: number | null
  mysqlQps: number | null
  mysqlP99Ms: number | null
  mysqlConns: number | null
  pgQps: number | null
  pgP99Ms: number | null
  pgConns: number | null
  httpSqlQps: number | null
  promqlQps: number | null
  grpcQueryQps: number | null
  serversErrorRate: number | null
  http5xxRate: number | null

  // F2 Admission
  reqMemInUseBytes: number | null
  reqMemLimitBytes: number | null
  reqMemRejectedRate: number | null
  processListGauge: number | null
  authFailureRate: number | null

  // F3 PRW Batcher
  prwPendingRows: number | null
  prwPendingBatches: number | null
  prwPendingWorkers: number | null
  prwFlushP99Ms: number | null
  prwDroppedRowsRate: number | null
  prwFlushFailuresRate: number | null
  hasPrwMetrics: boolean

  // F4 Pipeline & F8 Frontend Cache
  pipelineCacheHitPct: number | null
  otlpAuxCacheHitPct: number | null
  metaCacheHitPct: number | null
  catalogKvRemoteP99Ms: number | null

  // F5 Operator
  bulkBytesRate: number | null
  bulkRowsRate: number | null
  autoDdlRate: number | null
  deleteRowsRate: number | null
  flowMirrorRate: number | null
  flowMirrorDroppedRate: number | null

  // F6 Query Engine & F7 MergeScan
  queryStageAvgMs: Record<string, number>
  queryMemUsageBytes: number | null
  queryMemRejectedRate: number | null
  mergeScanRegions: number | null
  mergeScanErrorsRate: number | null
  pushdownFallbackErrorsRate: number | null
  dynFilterRate: number | null

  // D1 Region Server & D2 Engines
  regionReqQpsByType: Record<string, number>
  regionReqP99MsByType: Record<string, number>
  mitoScanQps: number | null
  mitoScanP99Ms: number | null
  regionFailRate: number | null
  metricLogicalRegions: number | null
  metricPhysicalRegions: number | null
  mitoRegionCount: number | null
  metricForbiddenRate: number | null

  // D3 Region Workers
  workerRegions: Record<string, number>
  workerWaitP99Ms: Record<string, number>
  workerWaitAvgMs: Record<string, number>
  workerInflightBatches: Record<string, number>
  workerStalling: Record<string, number>

  // D4 Write Path
  writeStageAvgMs: Record<string, number>
  mitoWriteRowsRate: number | null
  writeRejectRate: number | null
  writeStallRate: number | null

  // D5 WAL
  walEngine: string
  walWriteBytesRate: number | null
  walSyncP99Ms: number | null
  walFailing: boolean

  // D6 Memtable / Write Buffer
  writeBufferBytes: number | null
  activeSeries: number | null
  fieldBuilders: number | null

  // D7 Flush & D8 Compaction
  flushInflight: number | null
  flushBytesRate: number | null
  flushP99Ms: number | null
  flushFailureRate: number | null
  compactionInflight: number | null
  compactionReadyUnits: number | null
  compactionMemInUseBytes: number | null
  compactionMemLimitBytes: number | null
  compactionFailureRate: number | null
  compactionMemRejectedRate: number | null
  compactionInputBytesRate: number | null
  compactionOutputBytesRate: number | null

  // D9 Scan & D10 Index
  readStageAvgMs: Record<string, number>
  readRowsRate: number | null
  rowGroupsByType: Record<string, number>
  scanMemBytes: number | null
  scanRejectedRate: number | null
  scanExhaustedRate: number | null
  indexApplyP99MsByType: Record<string, number>
  indexCreateRowsRate: number | null
  indexCleanupFailureRate: number | null

  // D11 Cache Matrix
  cacheHitByType: Record<string, number>
  cacheMissByType: Record<string, number>
  cacheBytesByType: Record<string, number>
  cacheCapacityByType: Record<string, number>
  totalCacheBytes: number | null

  // D12 Manifest, D13 OpenDAL, D14 GC
  manifestP99Ms: number | null
  opendalScheme: string
  opendalQpsByOp: Record<string, number>
  opendalBytesByOp: Record<string, number>
  opendalErrorRate: number | null
  gcRunsRate: number | null
  gcDeletedFilesRate: number | null
  gcErrorRate: number | null

  // Flownode
  flowTaskCount: number | null
  flowDirtyWindows: number | null
  flowBatchQueryP99Ms: number | null
  flowInRowsRate: number | null
  flowOutRowsRate: number | null
  flowErrorRate: number | null

  // Cluster: Metasrv (M1–M5)
  metaHbConns: number | null
  metaHbRecvRate: number | null
  metaHbDroppedRate: number | null
  metaHandlerP99Ms: number | null
  metaInactiveRegions: number | null
  metaMigrationRate: number | null
  metaMigrationFailRate: number | null
  metaKvCacheHitPct: number | null
  metaLeaderCacheLoadP99Ms: number | null
  metaGcCandidateRegions: number | null
  metaGcFailedRate: number | null
  metaBalancerActionsRate: number | null

  // Cluster: Frontend F9/F10, Datanode D15, Remote Compactor
  f9GrpcQpsByType: Record<string, number>
  f9MergeScanPollRate: number | null
  f9GrpcP99Ms: number | null
  f10HbSendRate: number | null
  f10HbRecvFailRate: number | null
  d15LeaseElapsedSec: number | null
  d15LeaderLeases: number | null
  d15FollowerLeases: number | null
  d15ExpiredRegions: number | null
  compactorRunningJobs: number | null
  compactorMaxJobs: number | null
  compactorQueuedJobs: number | null
  compactorL0InputBytesRate: number | null

  // Cluster: Per-node telemetry keyed by Prometheus pod/instance
  perNodePromSelector: Record<string, string>
  perNodeWriteBufferBytes: Record<string, number>
  perNodeStalling: Record<string, number>
  perNodeReqMemPct: Record<string, number>
  perNodeErrorRate: Record<string, number>
  perNodeMaxWorkerWaitMs: Record<string, number>
}

export function createEmptyTelemetry(): TelemetryMetrics {
  return {
    processCpuPct: null,
    processMemBytes: null,
    processMemLimitBytes: null,
    threadsAlive: null,
    threadsIdle: null,
    ingestRowsRate: null,
    prwSamplesRate: null,
    otlpMetricsRate: null,
    otlpLogsRate: null,
    otlpTracesRate: null,
    logsHttpRate: null,
    lokiLogsRate: null,
    esDocsRate: null,
    influxWriteQps: null,
    httpQps: null,
    httpP99Ms: null,
    grpcQps: null,
    grpcP99Ms: null,
    mysqlQps: null,
    mysqlP99Ms: null,
    mysqlConns: null,
    pgQps: null,
    pgP99Ms: null,
    pgConns: null,
    httpSqlQps: null,
    promqlQps: null,
    grpcQueryQps: null,
    serversErrorRate: null,
    http5xxRate: null,
    reqMemInUseBytes: null,
    reqMemLimitBytes: null,
    reqMemRejectedRate: null,
    processListGauge: null,
    authFailureRate: null,
    prwPendingRows: null,
    prwPendingBatches: null,
    prwPendingWorkers: null,
    prwFlushP99Ms: null,
    prwDroppedRowsRate: null,
    prwFlushFailuresRate: null,
    hasPrwMetrics: false,
    pipelineCacheHitPct: null,
    otlpAuxCacheHitPct: null,
    metaCacheHitPct: null,
    catalogKvRemoteP99Ms: null,
    bulkBytesRate: null,
    bulkRowsRate: null,
    autoDdlRate: null,
    deleteRowsRate: null,
    flowMirrorRate: null,
    flowMirrorDroppedRate: null,
    queryStageAvgMs: {},
    queryMemUsageBytes: null,
    queryMemRejectedRate: null,
    mergeScanRegions: null,
    mergeScanErrorsRate: null,
    pushdownFallbackErrorsRate: null,
    dynFilterRate: null,
    regionReqQpsByType: {},
    regionReqP99MsByType: {},
    mitoScanQps: null,
    mitoScanP99Ms: null,
    regionFailRate: null,
    metricLogicalRegions: null,
    metricPhysicalRegions: null,
    mitoRegionCount: null,
    metricForbiddenRate: null,
    workerRegions: {},
    workerWaitP99Ms: {},
    workerWaitAvgMs: {},
    workerInflightBatches: {},
    workerStalling: {},
    writeStageAvgMs: {},
    mitoWriteRowsRate: null,
    writeRejectRate: null,
    writeStallRate: null,
    walEngine: 'RaftEngine',
    walWriteBytesRate: null,
    walSyncP99Ms: null,
    walFailing: false,
    writeBufferBytes: null,
    activeSeries: null,
    fieldBuilders: null,
    flushInflight: null,
    flushBytesRate: null,
    flushP99Ms: null,
    flushFailureRate: null,
    compactionInflight: null,
    compactionReadyUnits: null,
    compactionMemInUseBytes: null,
    compactionMemLimitBytes: null,
    compactionFailureRate: null,
    compactionMemRejectedRate: null,
    compactionInputBytesRate: null,
    compactionOutputBytesRate: null,
    readStageAvgMs: {},
    readRowsRate: null,
    rowGroupsByType: {},
    scanMemBytes: null,
    scanRejectedRate: null,
    scanExhaustedRate: null,
    indexApplyP99MsByType: {},
    indexCreateRowsRate: null,
    indexCleanupFailureRate: null,
    cacheHitByType: {},
    cacheMissByType: {},
    cacheBytesByType: {},
    cacheCapacityByType: {},
    totalCacheBytes: null,
    manifestP99Ms: null,
    opendalScheme: '',
    opendalQpsByOp: {},
    opendalBytesByOp: {},
    opendalErrorRate: null,
    gcRunsRate: null,
    gcDeletedFilesRate: null,
    gcErrorRate: null,
    flowTaskCount: null,
    flowDirtyWindows: null,
    flowBatchQueryP99Ms: null,
    flowInRowsRate: null,
    flowOutRowsRate: null,
    flowErrorRate: null,
    metaHbConns: null,
    metaHbRecvRate: null,
    metaHbDroppedRate: null,
    metaHandlerP99Ms: null,
    metaInactiveRegions: null,
    metaMigrationRate: null,
    metaMigrationFailRate: null,
    metaKvCacheHitPct: null,
    metaLeaderCacheLoadP99Ms: null,
    metaGcCandidateRegions: null,
    metaGcFailedRate: null,
    metaBalancerActionsRate: null,
    f9GrpcQpsByType: {},
    f9MergeScanPollRate: null,
    f9GrpcP99Ms: null,
    f10HbSendRate: null,
    f10HbRecvFailRate: null,
    d15LeaseElapsedSec: null,
    d15LeaderLeases: null,
    d15FollowerLeases: null,
    d15ExpiredRegions: null,
    compactorRunningJobs: null,
    compactorMaxJobs: null,
    compactorQueuedJobs: null,
    compactorL0InputBytesRate: null,
    perNodePromSelector: {},
    perNodeWriteBufferBytes: {},
    perNodeStalling: {},
    perNodeReqMemPct: {},
    perNodeErrorRate: {},
    perNodeMaxWorkerWaitMs: {},
  }
}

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
  const totalAvgMs =
    explicitTotal !== undefined && Number.isFinite(explicitTotal) ? explicitTotal : stages.length > 0 ? sum : null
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
  { key: 'merge_scan_poll', label: 'poll', color: '#20c37b' },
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

function parseHumanDurationToSec(raw: string): number | null {
  if (!raw || !raw.trim()) return null
  let totalSec = 0
  let matched = false
  const regex = /(\d+(?:\.\d+)?)\s*(days?|d|hours?|h|mins?|m(?!s)|secs?|s|ms)/gi
  let m: RegExpExecArray | null = regex.exec(raw)
  while (m !== null) {
    const val = Number(m[1])
    const unit = m[2].toLowerCase()
    if (Number.isFinite(val)) {
      matched = true
      if (unit === 'ms') totalSec += val / 1000
      else if (unit.startsWith('s')) totalSec += val
      else if (unit.startsWith('m')) totalSec += val * 60
      else if (unit.startsWith('h')) totalSec += val * 3600
      else if (unit.startsWith('d')) totalSec += val * 86400
    }
    m = regex.exec(raw)
  }
  return matched ? totalSec : null
}

function hostWithoutPort(addr: string): string {
  const trimmed = addr.trim()
  if (!trimmed) return ''
  // IPv6 bracketed address [::1]:4000
  if (trimmed.startsWith('[')) {
    const end = trimmed.indexOf(']')
    return end > 0 ? trimmed.slice(1, end) : trimmed
  }
  const colonIdx = trimmed.lastIndexOf(':')
  return colonIdx > 0 ? trimmed.slice(0, colonIdx) : trimmed
}

function findNodeMetric<T>(node: RawClusterNode, map: Record<string, T>): { key: string; value: T } | null {
  const keys = Object.keys(map)
  if (keys.length === 0) return null

  const host = node.hostname.trim().toLowerCase()
  const addr = node.addr.trim().toLowerCase()
  const addrHost = hostWithoutPort(addr)

  // 1. Exact match against hostname or peer_addr
  for (let i = 0; i < keys.length; i += 1) {
    const k = keys[i]
    const kl = k.toLowerCase()
    if ((host && kl === host) || (addr && kl === addr)) {
      return { key: k, value: map[k] }
    }
  }
  // 2. Hostname or IP prefix match (ports often differ: peer_addr 4001 vs metrics 4000)
  for (let i = 0; i < keys.length; i += 1) {
    const k = keys[i]
    const kl = k.toLowerCase()
    const kHost = hostWithoutPort(kl)
    if ((host && kHost === host) || (addrHost && kHost === addrHost)) {
      return { key: k, value: map[k] }
    }
  }
  // 3. Substring match for K8s FQDN vs short pod name
  if (host && host.length >= 3) {
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i]
      const kl = k.toLowerCase()
      if (kl.startsWith(`${host}.`) || kl.startsWith(`${host}:`) || host.startsWith(`${kl}.`)) {
        return { key: k, value: map[k] }
      }
    }
  }
  return null
}

function makeEmptyHotspot(): RoleHotspotSummary {
  return {
    worstNodeId: null,
    worstLevel: 0,
    worstReason: '',
    avgCpuPct: null,
    maxCpuPct: null,
    avgMemPct: null,
    maxMemPct: null,
    affectedNodes: 0,
  }
}

function computeRoleHotspot(nodes: ClusterNodeSummary[]): RoleHotspotSummary {
  if (nodes.length === 0) return makeEmptyHotspot()

  let worst = nodes[0]
  let cpuSum = 0
  let cpuCount = 0
  let maxCpu: number | null = null
  let memSum = 0
  let memCount = 0
  let maxMem: number | null = null
  let affectedNodes = 0

  const scoreOf = (n: ClusterNodeSummary) =>
    n.level * 1_000_000 +
    n.stallingCount * 10_000 +
    (n.writeBufferPct ?? 0) * 100 +
    (n.reqMemPct ?? 0) * 100 +
    (n.cpuPct ?? 0) * 10 +
    (n.memPct ?? 0)

  nodes.forEach((n) => {
    if (scoreOf(n) > scoreOf(worst)) {
      worst = n
    }
    if (n.level >= 3) affectedNodes += 1
    if (n.cpuPct !== null) {
      cpuSum += n.cpuPct
      cpuCount += 1
      maxCpu = maxCpu === null ? n.cpuPct : Math.max(maxCpu, n.cpuPct)
    }
    if (n.memPct !== null) {
      memSum += n.memPct
      memCount += 1
      maxMem = maxMem === null ? n.memPct : Math.max(maxMem, n.memPct)
    }
  })

  return {
    worstNodeId: worst.id,
    worstLevel: worst.level,
    worstReason: worst.worstReason,
    avgCpuPct: cpuCount > 0 ? cpuSum / cpuCount : null,
    maxCpuPct: maxCpu,
    avgMemPct: memCount > 0 ? memSum / memCount : null,
    maxMemPct: maxMem,
    affectedNodes,
  }
}

function buildClusterNodes(
  rawNodes: RawClusterNode[],
  t: TelemetryMetrics,
  wbLimitBytes: number | null
): ClusterNodeSummary[] {
  if (rawNodes.length === 0) return []

  // Count duplicate hostnames so local multi-node clusters get unique node IDs
  const hostCounts = new Map<string, number>()
  rawNodes.forEach((n) => {
    const h = n.hostname.trim()
    if (h) hostCounts.set(h, (hostCounts.get(h) || 0) + 1)
  })

  return rawNodes.map((n, idx) => {
    const roleShort =
      n.role === 'FRONTEND'
        ? 'fe'
        : n.role === 'DATANODE'
        ? 'dn'
        : n.role === 'METASRV'
        ? 'ms'
        : n.role === 'FLOWNODE'
        ? 'fl'
        : 'node'

    const baseHost = n.hostname.trim()
    let id = baseHost || n.addr || `${roleShort}-${n.peerId ?? idx}`
    if (baseHost && (hostCounts.get(baseHost) || 0) > 1) {
      id = n.addr || `${roleShort}-${n.peerId ?? idx}`
    }

    const cpuPct =
      n.cpuUsedMillicores !== null && n.cpuTotalMillicores && n.cpuTotalMillicores > 0
        ? Math.min(100, (n.cpuUsedMillicores / n.cpuTotalMillicores) * 100)
        : null
    const memPct =
      n.memUsedBytes !== null && n.memTotalBytes && n.memTotalBytes > 0
        ? Math.min(100, (n.memUsedBytes / n.memTotalBytes) * 100)
        : null

    const wbMatch = n.role === 'DATANODE' ? findNodeMetric(n, t.perNodeWriteBufferBytes) : null
    const stallMatch = n.role === 'DATANODE' ? findNodeMetric(n, t.perNodeStalling) : null
    const waitMatch = n.role === 'DATANODE' ? findNodeMetric(n, t.perNodeMaxWorkerWaitMs) : null
    const reqMemMatch = n.role === 'FRONTEND' ? findNodeMetric(n, t.perNodeReqMemPct) : null
    const errMatch = findNodeMetric(n, t.perNodeErrorRate)

    const selectorMatch = findNodeMetric(n, t.perNodePromSelector)
    const matchedPromKey =
      wbMatch?.key || stallMatch?.key || waitMatch?.key || reqMemMatch?.key || errMatch?.key || selectorMatch?.key || ''
    const promMatch =
      selectorMatch?.value ||
      (matchedPromKey && t.perNodePromSelector[matchedPromKey]) ||
      matchedPromKey ||
      baseHost ||
      hostWithoutPort(n.addr) ||
      n.addr

    const writeBufferBytes = wbMatch?.value ?? null
    const writeBufferPct =
      writeBufferBytes !== null && wbLimitBytes && wbLimitBytes > 0
        ? Math.min(100, (writeBufferBytes / wbLimitBytes) * 100)
        : null
    const stallingCount = stallMatch?.value ? Math.round(stallMatch.value) : 0
    const reqMemPct = reqMemMatch?.value ?? null
    const errorRate = errMatch?.value ?? null
    const workerWaitMs = waitMatch?.value ?? null

    // Anti-averaging node health level + primary cause label
    const candidates: Array<{ level: WatermarkLevel; reason: string }> = []
    // Detect stale/offline nodes whose last heartbeat (`active_time`) exceeded threshold.
    // Datanode/Flownode heartbeat every ~3s; Frontend heartbeats every ~18s.
    const activeSec = parseHumanDurationToSec(n.activeTime)
    const staleThresholdSec = n.role === 'FRONTEND' ? 55 : n.role === 'DATANODE' || n.role === 'FLOWNODE' ? 20 : null
    if (activeSec !== null && staleThresholdSec !== null && activeSec > staleThresholdSec) {
      candidates.push({ level: 5, reason: `Offline (${n.activeTime.trim()})` })
    }
    if (stallingCount > 0) {
      candidates.push({ level: 5, reason: `Stall ${stallingCount}` })
    }
    if (errorRate !== null && errorRate > 0) {
      candidates.push({ level: getErrorLevel(errorRate, 1), reason: `Err ${formatRate(errorRate)}` })
    }
    if (writeBufferPct !== null) {
      candidates.push({ level: getLevelHigherWorse(writeBufferPct), reason: `WB ${writeBufferPct.toFixed(0)}%` })
    }
    if (reqMemPct !== null) {
      candidates.push({ level: getLevelHigherWorse(reqMemPct), reason: `ReqMem ${reqMemPct.toFixed(0)}%` })
    }
    if (workerWaitMs !== null && workerWaitMs > 0) {
      candidates.push({
        level: getLatencyLevel(workerWaitMs, { normal: 4, warn: 15, high: 35, critical: 80 }),
        reason: `Wait ${formatDurationMs(workerWaitMs)}`,
      })
    }
    if (cpuPct !== null) {
      candidates.push({ level: getLevelHigherWorse(cpuPct), reason: `CPU ${cpuPct.toFixed(0)}%` })
    }
    if (memPct !== null) {
      candidates.push({ level: getLevelHigherWorse(memPct), reason: `Mem ${memPct.toFixed(0)}%` })
    }

    let level: WatermarkLevel = 1
    let worstReason = 'Healthy'
    if (candidates.length > 0) {
      candidates.sort((a, b) => b.level - a.level)
      level = candidates[0].level === 0 ? 1 : candidates[0].level
      worstReason = candidates[0].reason
    }

    return {
      id,
      peerId: n.peerId,
      role: n.role,
      hostname: n.hostname,
      addr: n.addr,
      promMatch,
      version: n.version,
      uptime: n.uptime,
      activeTime: n.activeTime,
      isLeader: n.isLeader,
      cpuPct,
      memUsedBytes: n.memUsedBytes,
      memTotalBytes: n.memTotalBytes,
      memPct,
      leaderRegions: n.leaderRegions,
      followerRegions: n.followerRegions,
      workloads: n.workloads,
      writeBufferBytes,
      writeBufferPct,
      reqMemPct,
      stallingCount,
      errorRate,
      level,
      worstReason,
    }
  })
}

export function buildInsightSnapshot(params: {
  telemetry: TelemetryMetrics
  info: InfoSchemaData
  limits: InsightLimits
  activeSource: ActiveSourceKind
  metricsDb: string
  sampleCount: number
  isSamplingRates: boolean
  scope?: ClusterScope
}): InsightSnapshot {
  const { telemetry: t, info, limits, activeSource, metricsDb, sampleCount, isSamplingRates } = params
  const scope: ClusterScope = params.scope ?? {
    pinnedFrontend: null,
    pinnedDatanode: null,
    pinnedMetasrv: null,
  }
  const isCluster = info.deployMode === 'cluster'
  const alerts: AlertItem[] = []
  const details: Record<string, DetailMetricRow[]> = {}

  const wbLimitBytes = limits.writeBufferMB ? limits.writeBufferMB * 1024 * 1024 : null

  // Pre-build cluster node summaries & per-role hotspot rollups (empty in standalone)
  const clusterNodes = isCluster ? buildClusterNodes(info.nodes || [], t, wbLimitBytes) : []
  const frontends = clusterNodes.filter((n) => n.role === 'FRONTEND')
  const datanodes = clusterNodes.filter((n) => n.role === 'DATANODE')
  const metasrvs = clusterNodes.filter((n) => n.role === 'METASRV')
  const flownodes = clusterNodes.filter((n) => n.role === 'FLOWNODE')

  const feHotspot = isCluster ? computeRoleHotspot(frontends) : makeEmptyHotspot()
  const dnHotspot = isCluster ? computeRoleHotspot(datanodes) : makeEmptyHotspot()
  const msHotspot = isCluster ? computeRoleHotspot(metasrvs) : makeEmptyHotspot()

  const pinnedDnNode = scope.pinnedDatanode ? datanodes.find((n) => n.id === scope.pinnedDatanode) ?? null : null

  const pushAlert = (level: WatermarkLevel, cardId: string, moduleId: string, label: string) => {
    if (level >= 3) {
      alerts.push({ id: `${moduleId}-${alerts.length}`, cardId, moduleId, level, label })
    }
  }

  // ==================== 1. PROCESS RESOURCES ====================
  const cpuPct =
    info.cpuUsedMillicores !== null && info.cpuTotalMillicores && info.cpuTotalMillicores > 0
      ? Math.min(100, (info.cpuUsedMillicores / info.cpuTotalMillicores) * 100)
      : t.processCpuPct

  const memUsedBytes = info.memUsedBytes ?? t.processMemBytes
  const memTotalBytes = info.memTotalBytes ?? t.processMemLimitBytes
  const memPct =
    memUsedBytes !== null && memTotalBytes && memTotalBytes > 0
      ? Math.min(100, (memUsedBytes / memTotalBytes) * 100)
      : null

  const threadsIdlePct =
    t.threadsIdle !== null && t.threadsAlive && t.threadsAlive > 0
      ? Math.min(100, (t.threadsIdle / t.threadsAlive) * 100)
      : null

  const thrLvl = getLevelHigherBetter(threadsIdlePct, { low: 60, normal: 35, warn: 20, high: 10 })

  details.host_resources = [
    { label: 'Host / Addr', value: info.hostname || info.addr || 'localhost' },
    { label: 'Version', value: info.version || '—' },
    { label: 'Uptime', value: info.uptime || '—' },
    { label: 'CPU', value: formatPercent(cpuPct), level: getLevelHigherWorse(cpuPct) },
    {
      label: 'Memory',
      value: memTotalBytes ? `${formatBytes(memUsedBytes)} / ${formatBytes(memTotalBytes)}` : formatBytes(memUsedBytes),
      level: getLevelHigherWorse(memPct),
    },
    {
      label: 'Runtime Threads (idle / alive)',
      value:
        t.threadsAlive !== null
          ? `${t.threadsIdle ?? 0} / ${t.threadsAlive} (${formatPercent(threadsIdlePct, 0)})`
          : '—',
      level: thrLvl,
    },
  ]

  const isLiveMetrics = (activeSource === 'metrics' && !isSamplingRates) || activeSource === 'promql'
  const zeroIfLive = (v: number | null): number | null => (v !== null ? v : isLiveMetrics ? 0 : null)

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
  const userErrorRate = zeroIfLive(sumDefined(t.serversErrorRate, t.http5xxRate))
  const errorLevel = getErrorLevel(userErrorRate, 1)
  const p99Lvl = getLatencyLevel(queryP99Ms, { normal: 20, warn: 120, high: 300, critical: 600 })

  const ingressLevel = maxLevel(errorLevel, p99Lvl)
  details.ingress = [
    { label: 'Total Write Rate', value: formatRate(totalWriteRows, ' rows/s') },
    { label: 'Prometheus Remote Write', value: formatRate(t.prwSamplesRate, ' samples/s') },
    { label: 'OTLP (Metrics / Logs / Traces)', value: formatRate(otlpRows, ' rows/s') },
    { label: 'Logs (HTTP / Loki / ES)', value: formatRate(logsDocs, ' docs/s') },
    { label: 'Total Query Rate', value: formatRate(totalReadQps, ' req/s') },
    { label: 'Query P99 Latency', value: formatDurationMs(queryP99Ms), level: p99Lvl },
    { label: 'User Error Rate', value: formatRate(userErrorRate, '/s'), level: errorLevel },
  ]

  // F1 Protocols
  const protocols: ProtocolPillData[] = [
    {
      key: 'http',
      name: 'HTTP',
      qps: t.httpQps,
      p99Ms: t.httpP99Ms,
      level: t.http5xxRate && t.http5xxRate > 0 ? getErrorLevel(t.http5xxRate, 1) : t.httpQps && t.httpQps > 0 ? 2 : 0,
    },
    {
      key: 'grpc',
      name: 'gRPC',
      qps: t.grpcQps,
      p99Ms: t.grpcP99Ms,
      level: t.grpcQps && t.grpcQps > 0 ? 2 : 0,
    },
    {
      key: 'mysql',
      name: 'MySQL',
      qps: t.mysqlQps,
      p99Ms: t.mysqlP99Ms,
      connections: t.mysqlConns,
      level: t.mysqlQps && t.mysqlQps > 0 ? 2 : t.mysqlConns && t.mysqlConns > 0 ? 1 : 0,
    },
    {
      key: 'pg',
      name: 'PG',
      qps: t.pgQps,
      p99Ms: t.pgP99Ms,
      connections: t.pgConns,
      level: t.pgQps && t.pgQps > 0 ? 2 : t.pgConns && t.pgConns > 0 ? 1 : 0,
    },
    {
      key: 'prw',
      name: 'PRW',
      qps: t.prwSamplesRate,
      p99Ms: t.prwFlushP99Ms,
      level: t.prwDroppedRowsRate && t.prwDroppedRowsRate > 0 ? 5 : t.prwSamplesRate && t.prwSamplesRate > 0 ? 2 : 0,
    },
    {
      key: 'otlp',
      name: 'OTLP',
      qps: otlpRows,
      p99Ms: null,
      level: otlpRows && otlpRows > 0 ? 2 : 0,
    },
  ]
  const f1Level = errorLevel
  if (f1Level >= 3) pushAlert(f1Level, 'card-F1', 'F1', `F1 Protocol err ${formatRate(userErrorRate)}`)
  details.F1 = [
    { label: 'HTTP QPS / P99', value: `${formatRate(t.httpQps)} · ${formatDurationMs(t.httpP99Ms)}` },
    { label: 'gRPC QPS / P99', value: `${formatRate(t.grpcQps)} · ${formatDurationMs(t.grpcP99Ms)}` },
    { label: 'MySQL QPS / Conns', value: `${formatRate(t.mysqlQps)} · ${t.mysqlConns ?? '—'}` },
    { label: 'PostgreSQL QPS / Conns', value: `${formatRate(t.pgQps)} · ${t.pgConns ?? '—'}` },
    { label: 'Protocol Error Rate', value: formatRate(userErrorRate), level: errorLevel },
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
  if (f2Level >= 3) pushAlert(f2Level, 'card-F2', 'F2', `F2 Request Mem ${formatPercent(reqMemPct, 0)}`)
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
  const f3Level: WatermarkLevel =
    (t.prwDroppedRowsRate && t.prwDroppedRowsRate > 0) || (t.prwFlushFailuresRate && t.prwFlushFailuresRate > 0)
      ? 5
      : t.prwPendingRows && t.prwPendingRows > 100_000
      ? 3
      : t.prwPendingRows !== null && t.prwPendingRows > 0
      ? 2
      : 0
  if (f3Level >= 3) pushAlert(f3Level, 'card-F3', 'F3', `F3 PRW batcher`)
  details.F3 = [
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

  // F4 Pipeline ETL
  const f4Level: WatermarkLevel =
    t.pipelineCacheHitPct !== null ? getLevelHigherBetter(t.pipelineCacheHitPct) : logsDocs && logsDocs > 0 ? 2 : 0
  if (f4Level >= 3) pushAlert(f4Level, 'card-F4', 'F4', `F4 Pipeline cache ${formatPercent(t.pipelineCacheHitPct, 0)}`)
  details.F4 = [
    { label: 'Logs Ingestion (HTTP / Loki / ES)', value: formatRate(logsDocs, ' docs/s') },
    { label: 'Pipeline Cache Hit Rate', value: formatPercent(t.pipelineCacheHitPct), level: f4Level },
  ]

  // F5 Operator
  const f5Level: WatermarkLevel =
    t.flowMirrorDroppedRate && t.flowMirrorDroppedRate > 0 ? 3 : totalWriteRows && totalWriteRows > 0 ? 2 : 0
  if (f5Level >= 3) pushAlert(f5Level, 'card-F5', 'F5', `F5 Flow mirror drop ${formatRate(t.flowMirrorDroppedRate)}`)
  details.F5 = [
    { label: 'Ingest Rows Rate', value: formatRate(totalWriteRows, ' rows/s') },
    { label: 'Bulk Insert Throughput', value: formatBytesPerSec(t.bulkBytesRate) },
    { label: 'Auto Create / Alter Tables', value: formatRate(t.autoDdlRate) },
    { label: 'Delete Rows Rate', value: formatRate(t.deleteRowsRate, ' rows/s') },
    { label: 'Flow Dirty-Window Mirror', value: formatRate(t.flowMirrorRate) },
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
  if (f6Level >= 3) pushAlert(f6Level, 'card-F6', 'F6', `F6 Query ${formatDurationMs(qWaterfall.totalAvgMs)}`)
  details.F6 = [
    { label: 'Query Avg Total', value: formatDurationMs(qWaterfall.totalAvgMs), level: f6Level },
    ...qWaterfall.stages.map((st) => ({ label: `Stage: ${st.stage}`, value: formatDurationMs(st.avgMs) })),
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
  const f7Level: WatermarkLevel =
    t.mergeScanErrorsRate && t.mergeScanErrorsRate > 0
      ? 5
      : t.pushdownFallbackErrorsRate && t.pushdownFallbackErrorsRate > 0
      ? 3
      : t.mergeScanRegions && t.mergeScanRegions > 0
      ? 2
      : 0
  if (f7Level >= 3) pushAlert(f7Level, 'card-F7', 'F7', `F7 MergeScan err`)
  details.F7 = [
    { label: 'MergeScan Regions Fan-out', value: formatCompactNumber(t.mergeScanRegions) },
    { label: 'MergeScan Errors', value: formatRate(t.mergeScanErrorsRate), level: f7Level },
    { label: 'Pushdown Fallback Errors', value: formatRate(t.pushdownFallbackErrorsRate) },
    { label: 'Dynamic Filter RPCs', value: formatRate(t.dynFilterRate) },
  ]

  // F8 Metadata Cache (cap cold-start cache-hit degradation at L4 like D11/M4; reserve L5 for latency/errors)
  const effectiveMetaHitPct = t.metaCacheHitPct ?? t.pipelineCacheHitPct
  const rawF8MetaLvl = getLevelHigherBetter(effectiveMetaHitPct, { low: 92, normal: 80, warn: 65, high: 45 })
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
        ? `F8 KV P99 ${formatDurationMs(t.catalogKvRemoteP99Ms)}`
        : `F8 Meta cache ${formatPercent(effectiveMetaHitPct, 0)}`
    )
  }
  details.F8 = [
    { label: 'Metadata / Catalog Load P99', value: formatDurationMs(t.catalogKvRemoteP99Ms) },
    { label: 'Meta Route/Table Cache Hit', value: formatPercent(t.metaCacheHitPct) },
    { label: 'Pipeline Cache Hit', value: formatPercent(t.pipelineCacheHitPct) },
    { label: 'OTLP Aux Cache Hit', value: formatPercent(t.otlpAuxCacheHitPct) },
  ]

  // F9 Region gRPC Router & F10 Frontend Heartbeat (Cluster-only)
  const f9PutQps = sumOpMap(t.f9GrpcQpsByType, /^(put|puts|insert|inserts|row_insert|row_inserts)$/i)
  const f9BulkQps = sumOpMap(t.f9GrpcQpsByType, /bulk/i)
  const f9QueryQps = sumOpMap(t.f9GrpcQpsByType, /^(query|scan|get)$/i) ?? t.f9MergeScanPollRate
  const f9Level: WatermarkLevel = maxLevel(
    getLatencyLevel(t.f9GrpcP99Ms, { normal: 15, warn: 60, high: 200, critical: 500 }),
    f9PutQps || f9BulkQps || f9QueryQps ? 2 : 0
  )
  if (isCluster && f9Level >= 3) {
    pushAlert(f9Level, 'card-F9', 'F9', `F9 gRPC P99 ${formatDurationMs(t.f9GrpcP99Ms)}`)
  }
  details.F9 = [
    { label: 'gRPC Put / Inserts QPS', value: formatRate(f9PutQps) },
    { label: 'gRPC Bulk QPS', value: formatRate(f9BulkQps) },
    { label: 'Region Query / Scan RPC QPS', value: formatRate(f9QueryQps) },
    { label: 'gRPC Region Request P99', value: formatDurationMs(t.f9GrpcP99Ms), level: f9Level },
  ]

  const f10RecvFailRate = zeroIfLive(t.f10HbRecvFailRate)
  const f10Level: WatermarkLevel =
    f10RecvFailRate && f10RecvFailRate > 0 ? 5 : t.f10HbSendRate && t.f10HbSendRate > 0 ? 2 : 0
  if (isCluster && f10Level >= 5) {
    pushAlert(5, 'card-F10', 'F10', `F10 FE Heartbeat fail ${formatRate(f10RecvFailRate)}`)
  }
  details.F10 = [
    { label: 'Heartbeat Send Rate', value: formatRate(t.f10HbSendRate) },
    { label: 'Heartbeat Recv Failures', value: formatRate(f10RecvFailRate), level: f10Level },
  ]

  const frontendBaseLevel = maxLevel(
    f1Level,
    f2Level,
    f3Level,
    f4Level,
    f5Level,
    f6Level,
    f7Level,
    f8Level,
    isCluster ? f9Level : 0,
    isCluster ? f10Level : 0
  )
  const frontendLevel =
    isCluster && !scope.pinnedFrontend ? maxLevel(frontendBaseLevel, feHotspot.worstLevel) : frontendBaseLevel
  if (isCluster && !scope.pinnedFrontend && feHotspot.worstLevel >= 3 && feHotspot.worstNodeId) {
    pushAlert(feHotspot.worstLevel, 'card-F2', 'F2', `FE Hotspot ${feHotspot.worstNodeId} · ${feHotspot.worstReason}`)
  }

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
  const d1Level: WatermarkLevel = regionFailRate && regionFailRate > 0 ? 5 : putQps || queryQps ? 2 : 0
  if (d1Level >= 5) pushAlert(5, 'card-D1', 'D1', `D1 Region Fail ${formatRate(regionFailRate)}`)
  details.D1 = [
    { label: 'Put QPS / P99', value: `${formatRate(putQps)} · ${formatDurationMs(putP99Ms)}` },
    { label: 'Bulk QPS', value: formatRate(bulkQps) },
    { label: 'Query QPS / P99', value: `${formatRate(queryQps)} · ${formatDurationMs(queryRegionP99Ms)}` },
    { label: 'Region Request Failures', value: formatRate(regionFailRate), level: d1Level },
  ]

  // D2 Engine Layer
  const mitoRegions = t.mitoRegionCount ?? info.totalRegions
  const d2Level: WatermarkLevel = t.metricForbiddenRate && t.metricForbiddenRate > 0 ? 3 : mitoRegions ? 1 : 0
  if (d2Level >= 3) pushAlert(d2Level, 'card-D2', 'D2', `D2 Metric forbidden ${formatRate(t.metricForbiddenRate)}`)
  details.D2 = [
    { label: 'Mito2 Regions', value: formatCompactNumber(mitoRegions) },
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
    const lvl: WatermarkLevel = stall
      ? 5
      : waitP99 !== null
      ? getLatencyLevel(waitP99, { normal: 4, warn: 15, high: 35, critical: 80 })
      : regs && regs > 0
      ? 1
      : 0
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

  const d3Level: WatermarkLevel =
    stallingCount > 0 ? 5 : workers.length > 0 ? maxLevel(...workers.map((w) => w.level)) : 0
  if (d3Level >= 3) {
    pushAlert(
      d3Level,
      'card-D3',
      'D3',
      stallingCount > 0 ? `D3 ${stallingCount} worker stall` : `D3 Worker wait ${formatDurationMs(maxWorkerWaitMs)}`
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
  const d4Level: WatermarkLevel =
    t.writeRejectRate && t.writeRejectRate > 0
      ? 5
      : stallingCount > 0 || (t.writeStallRate && t.writeStallRate > 0)
      ? 4
      : getLatencyLevel(wWaterfall.totalAvgMs, { normal: 3, warn: 10, high: 30, critical: 80 })
  if (d4Level >= 3) {
    pushAlert(
      d4Level,
      'card-D4',
      'D4',
      t.writeRejectRate && t.writeRejectRate > 0
        ? `D4 Write reject ${formatRate(t.writeRejectRate)}`
        : stallingCount > 0 || (t.writeStallRate && t.writeStallRate > 0)
        ? `D4 Write stall`
        : `D4 Write avg ${formatDurationMs(wWaterfall.totalAvgMs)}`
    )
  }
  details.D4 = [
    { label: 'Write Rows Rate', value: formatRate(t.mitoWriteRowsRate ?? totalWriteRows, ' rows/s') },
    { label: 'Write Stage Total Avg', value: formatDurationMs(wWaterfall.totalAvgMs), level: d4Level },
    ...wWaterfall.stages.map((st) => ({ label: `Stage: ${st.stage}`, value: formatDurationMs(st.avgMs) })),
    { label: 'Write Stalling Count', value: String(stallingCount), level: stallingCount > 0 ? 4 : 2 },
    {
      label: 'Write Reject Rate',
      value: formatRate(t.writeRejectRate),
      level: t.writeRejectRate && t.writeRejectRate > 0 ? 5 : 2,
    },
  ]

  // D5 WAL
  const d5Level: WatermarkLevel = t.walFailing
    ? 5
    : getLatencyLevel(t.walSyncP99Ms, { normal: 5, warn: 15, high: 40, critical: 100 })
  if (d5Level >= 3) pushAlert(d5Level, 'card-D5', 'D5', `D5 WAL sync ${formatDurationMs(t.walSyncP99Ms)}`)
  details.D5 = [
    { label: 'WAL Engine', value: t.walEngine },
    { label: 'WAL Write Throughput', value: formatBytesPerSec(t.walWriteBytesRate) },
    { label: 'WAL Sync P99', value: formatDurationMs(t.walSyncP99Ms), level: d5Level },
  ]

  // D6 Write Buffer / Memtable
  // In Cluster All mode, scale cluster denominator by datanode count and use anti-averaging worst-node %
  const effectiveWbLimitBytes =
    isCluster && !scope.pinnedDatanode && wbLimitBytes && datanodes.length > 1
      ? wbLimitBytes * datanodes.length
      : wbLimitBytes
  const aggWbPct =
    t.writeBufferBytes !== null && effectiveWbLimitBytes && effectiveWbLimitBytes > 0
      ? Math.min(100, (t.writeBufferBytes / effectiveWbLimitBytes) * 100)
      : null
  const maxNodeWbPct =
    isCluster && !scope.pinnedDatanode
      ? datanodes.reduce<number | null>(
          (acc, n) =>
            n.writeBufferPct !== null ? (acc === null ? n.writeBufferPct : Math.max(acc, n.writeBufferPct)) : acc,
          null
        )
      : null
  const wbPct = maxNodeWbPct !== null ? Math.max(maxNodeWbPct, aggWbPct ?? 0) : aggWbPct
  const d6Level: WatermarkLevel =
    wbPct !== null ? getLevelHigherWorse(wbPct) : t.writeBufferBytes && t.writeBufferBytes > 0 ? 2 : 0
  if (d6Level >= 3) pushAlert(d6Level, 'card-D6', 'D6', `D6 Write Buffer ${formatPercent(wbPct, 0)}`)
  details.D6 = [
    {
      label: isCluster && !scope.pinnedDatanode ? 'Cluster Write Buffer Bytes' : 'Write Buffer Bytes',
      value: effectiveWbLimitBytes
        ? `${formatBytes(t.writeBufferBytes)} / ${formatBytes(effectiveWbLimitBytes)} (${formatPercent(wbPct, 0)})`
        : formatBytes(t.writeBufferBytes),
      level: d6Level,
    },
    ...(maxNodeWbPct !== null && dnHotspot.worstNodeId
      ? [
          {
            label: `Worst Node (${dnHotspot.worstNodeId})`,
            value: formatPercent(maxNodeWbPct, 0),
            level: getLevelHigherWorse(maxNodeWbPct),
          },
        ]
      : []),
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
  if (d9Level >= 3) pushAlert(d9Level, 'card-D9', 'D9', `D9 Scan ${formatDurationMs(rWaterfall.totalAvgMs)}`)
  details.D9 = [
    { label: 'Scan Avg Latency', value: formatDurationMs(rWaterfall.totalAvgMs), level: d9Level },
    ...rWaterfall.stages.map((st) => ({ label: `Stage: ${st.stage}`, value: formatDurationMs(st.avgMs) })),
    { label: 'Row-Group Pruning Rate', value: formatPercent(pruneRatePct) },
    { label: 'Read Rows Rate', value: formatRate(t.readRowsRate, ' rows/s') },
    { label: 'Scan Memory Usage', value: formatBytes(t.scanMemBytes) },
    {
      label: 'Scan Rejected / Exhausted',
      value: `${formatRate(t.scanRejectedRate)} / ${formatRate(t.scanExhaustedRate)}`,
    },
  ]

  // D10 Index
  const invP99 = t.indexApplyP99MsByType.inverted_index ?? t.indexApplyP99MsByType.inverted ?? null
  const bfP99 =
    t.indexApplyP99MsByType.bloom_filter_index ??
    t.indexApplyP99MsByType.bloom_filter ??
    t.indexApplyP99MsByType.bloom ??
    null
  const ftP99 = t.indexApplyP99MsByType.fulltext_index ?? t.indexApplyP99MsByType.fulltext ?? null
  const contribTotal = rgFilteredTotal || 1
  const pruneContrib = {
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
        ? `D10 Index cleanup fail`
        : `D10 Index P99 ${formatDurationMs(worstIdxMs)}`
    )
  }
  details.D10 = [
    { label: 'Inverted Index Apply P99', value: formatDurationMs(invP99) },
    { label: 'Bloom Filter Apply P99', value: formatDurationMs(bfP99) },
    { label: 'Fulltext Index Apply P99', value: formatDurationMs(ftP99) },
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
    let lvl: WatermarkLevel = bytes && bytes > 0 ? 1 : 0
    if (hitRatePct !== null) {
      if (isResultCache || total < 2) {
        lvl = hitRatePct >= 80 ? 2 : bytes && bytes > 0 ? 1 : 0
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
  if (d11Level >= 3) pushAlert(d11Level, 'card-D11', 'D11', `D11 Cache hit rate low`)
  details.D11 = caches.map((c) => ({
    label: c.label,
    value: `${formatPercent(c.hitRatePct)} · ${formatBytes(c.bytes)}${
      c.capacityBytes ? ` / ${formatBytes(c.capacityBytes)}` : ''
    }`,
    level: c.level,
  }))

  // Background Tasks: D7, D8, D12, D14, D16
  const flushLvl: WatermarkLevel =
    t.flushFailureRate && t.flushFailureRate > 0
      ? 5
      : t.flushInflight && t.flushInflight > 4
      ? 3
      : t.flushInflight && t.flushInflight > 0
      ? 2
      : 0
  if (flushLvl >= 3) {
    pushAlert(
      flushLvl,
      'card-D7',
      'D7',
      t.flushFailureRate && t.flushFailureRate > 0
        ? `D7 Flush fail ${formatRate(t.flushFailureRate)}`
        : `D7 Flush inflight ${t.flushInflight}`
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
      : maxLevel(getLevelHigherWorse(compMemPct), t.compactionInflight && t.compactionInflight > 0 ? 2 : 0)
  if (compactLvl >= 3) pushAlert(compactLvl, 'card-D8', 'D8', `D8 Compaction ${formatPercent(compMemPct, 0)}`)

  const manifestLvl = getLatencyLevel(t.manifestP99Ms, { normal: 10, warn: 50, high: 150, critical: 400 })
  if (manifestLvl >= 3)
    pushAlert(manifestLvl, 'card-D12', 'D12', `D12 Manifest P99 ${formatDurationMs(t.manifestP99Ms)}`)
  const gcLvl: WatermarkLevel = t.gcErrorRate && t.gcErrorRate > 0 ? 5 : t.gcRunsRate && t.gcRunsRate > 0 ? 2 : 0
  if (gcLvl >= 3) pushAlert(gcLvl, 'card-D14', 'D14', `D14 GC err ${formatRate(t.gcErrorRate)}`)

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

  // D15 Region Leases (Cluster-only)
  const d15ExpiredRegions = zeroIfLive(t.d15ExpiredRegions)
  const d15Level: WatermarkLevel =
    d15ExpiredRegions && d15ExpiredRegions > 0
      ? 5
      : t.d15LeaseElapsedSec !== null && t.d15LeaseElapsedSec > 15
      ? 5
      : t.d15LeaseElapsedSec !== null && t.d15LeaseElapsedSec > 8
      ? 3
      : t.d15LeaseElapsedSec !== null || (t.d15LeaderLeases ?? 0) > 0
      ? 2
      : 0
  if (isCluster) {
    bgTasks.push({
      id: 'D15',
      name: 'LEASE',
      subLabel:
        d15ExpiredRegions && d15ExpiredRegions > 0
          ? `exp ${d15ExpiredRegions}`
          : t.d15LeaseElapsedSec !== null
          ? `${t.d15LeaseElapsedSec.toFixed(1)}s`
          : 'ok',
      inflight: d15ExpiredRegions,
      active: (d15ExpiredRegions ?? 0) > 0,
      level: d15Level,
    })
    if (d15Level >= 3) {
      pushAlert(
        d15Level,
        'card-D8',
        'D15',
        d15ExpiredRegions && d15ExpiredRegions > 0
          ? `D15 ${d15ExpiredRegions} expired leases`
          : `D15 Lease ${t.d15LeaseElapsedSec?.toFixed(1)}s`
      )
    }
  }
  details.D15 = [
    {
      label: 'Last Heartbeat Lease Elapsed',
      value: t.d15LeaseElapsedSec !== null ? `${t.d15LeaseElapsedSec.toFixed(2)} s` : '—',
      level: d15Level,
    },
    { label: 'Leader Region Leases', value: formatCompactNumber(t.d15LeaderLeases) },
    { label: 'Follower Region Leases', value: formatCompactNumber(t.d15FollowerLeases) },
    {
      label: 'Expired Region Leases',
      value: formatCompactNumber(d15ExpiredRegions),
      level: d15ExpiredRegions && d15ExpiredRegions > 0 ? 5 : 2,
    },
  ]

  details.D7 = [
    { label: 'In-flight Flushes', value: formatCompactNumber(t.flushInflight) },
    { label: 'Flush Throughput', value: formatBytesPerSec(t.flushBytesRate) },
    { label: 'Flush P99 Latency', value: formatDurationMs(t.flushP99Ms) },
    { label: 'Flush Failures', value: formatRate(t.flushFailureRate), level: flushLvl },
  ]
  details.D8 = [
    { label: 'In-flight Compactions', value: formatCompactNumber(t.compactionInflight ?? info.compactionTasksCount) },
    { label: 'Ready Units', value: formatCompactNumber(t.compactionReadyUnits) },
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
      label: 'Compaction Input / Output',
      value: `${formatBytesPerSec(t.compactionInputBytesRate)} / ${formatBytesPerSec(t.compactionOutputBytesRate)}`,
    },
    {
      label: 'Failures / Mem Rejects',
      value: `${formatRate(t.compactionFailureRate)} / ${formatRate(t.compactionMemRejectedRate)}`,
    },
  ]
  details.D12 = [{ label: 'Manifest Op P99', value: formatDurationMs(t.manifestP99Ms), level: manifestLvl }]
  details.D14 = [
    { label: 'GC Runs Rate', value: formatRate(t.gcRunsRate) },
    { label: 'Files Deleted Rate', value: formatRate(t.gcDeletedFilesRate) },
    { label: 'GC Errors Rate', value: formatRate(t.gcErrorRate), level: gcLvl },
  ]
  details.D16 = [
    { label: 'Alive Threads', value: formatCompactNumber(t.threadsAlive) },
    { label: 'Idle Threads', value: formatCompactNumber(t.threadsIdle) },
    { label: 'Idle Ratio', value: formatPercent(threadsIdlePct, 0), level: thrLvl },
  ]

  const writeRejectRate = zeroIfLive(t.writeRejectRate)
  const opendalErrorRate = zeroIfLive(t.opendalErrorRate)
  const queryMemRejectedRate = zeroIfLive(t.queryMemRejectedRate)
  const mergeScanErrorsRate = zeroIfLive(t.mergeScanErrorsRate)
  const pushdownFallbackErrorsRate = zeroIfLive(t.pushdownFallbackErrorsRate)

  const opReadQps = sumOpMap(t.opendalQpsByOp, /read/i)
  const opReadBytes = sumOpMap(t.opendalBytesByOp, /read/i)
  const opWriteQps = sumOpMap(t.opendalQpsByOp, /write/i)
  const opWriteBytes = sumOpMap(t.opendalBytesByOp, /write/i)
  const opListQps = sumOpMap(t.opendalQpsByOp, /list/i)
  const d13Level: WatermarkLevel = opendalErrorRate && opendalErrorRate > 0 ? 5 : opReadQps || opWriteQps ? 2 : 0
  if (d13Level >= 5) pushAlert(5, 'card-D13', 'D13', `D13 OpenDAL Error ${formatRate(opendalErrorRate)}`)
  details.D13 = [
    { label: 'Read QPS / Bandwidth', value: `${formatRate(opReadQps)} · ${formatBytesPerSec(opReadBytes)}` },
    { label: 'Write QPS / Bandwidth', value: `${formatRate(opWriteQps)} · ${formatBytesPerSec(opWriteBytes)}` },
    { label: 'List QPS', value: formatRate(opListQps) },
    { label: 'Storage Errors (excl. NotFound)', value: formatRate(opendalErrorRate), level: d13Level },
  ]

  const datanodeBaseLevel = maxLevel(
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
    d13Level,
    isCluster ? d15Level : 0
  )
  const datanodeLevel =
    isCluster && !scope.pinnedDatanode ? maxLevel(datanodeBaseLevel, dnHotspot.worstLevel) : datanodeBaseLevel
  if (isCluster && !scope.pinnedDatanode && dnHotspot.worstLevel >= 3 && dnHotspot.worstNodeId) {
    pushAlert(dnHotspot.worstLevel, 'card-D3', 'D3', `DN Hotspot ${dnHotspot.worstNodeId} · ${dnHotspot.worstReason}`)
  }

  // ==================== 3B. CLUSTER METASRV & REMOTE COMPACTOR ====================
  const leaderMetaNode = metasrvs.find((n) => n.isLeader)
  const leaderName = leaderMetaNode?.id || metasrvs[0]?.id || '—'
  const metaHbDroppedRate = zeroIfLive(t.metaHbDroppedRate)
  const metaInactiveRegions = zeroIfLive(t.metaInactiveRegions)
  const metaMigrationRate = zeroIfLive(t.metaMigrationRate)
  const metaMigrationFailRate = zeroIfLive(t.metaMigrationFailRate)
  const metaGcFailedRate = zeroIfLive(t.metaGcFailedRate)

  const m1Level: WatermarkLevel = !isCluster
    ? 0
    : frontends.length === 0 || datanodes.length === 0
    ? 3
    : metasrvs.length > 0
    ? 2
    : 1
  const m2Level: WatermarkLevel =
    metaHbDroppedRate && metaHbDroppedRate > 0
      ? 5
      : maxLevel(
          getLatencyLevel(t.metaHandlerP99Ms, { normal: 10, warn: 50, high: 150, critical: 400 }),
          t.metaHbConns && t.metaHbConns > 0 ? 2 : 0
        )
  const m3Level: WatermarkLevel =
    metaMigrationFailRate && metaMigrationFailRate > 0
      ? 5
      : metaInactiveRegions && metaInactiveRegions > 5
      ? 5
      : metaInactiveRegions && metaInactiveRegions > 0
      ? 4
      : metaMigrationRate && metaMigrationRate > 0
      ? 3
      : metaInactiveRegions !== null
      ? 2
      : 0
  const rawM4CacheLvl = getLevelHigherBetter(t.metaKvCacheHitPct)
  const m4Level: WatermarkLevel = maxLevel(
    rawM4CacheLvl === 5 ? 4 : rawM4CacheLvl,
    getLatencyLevel(t.metaLeaderCacheLoadP99Ms, { normal: 20, warn: 100, high: 300, critical: 1000 })
  )
  const m5Level: WatermarkLevel =
    metaGcFailedRate && metaGcFailedRate > 0
      ? 5
      : (info.activeProcedures ?? 0) > 5
      ? 3
      : (info.activeProcedures ?? 0) > 0 || (t.metaBalancerActionsRate ?? 0) > 0
      ? 2
      : info.activeProcedures !== null
      ? 1
      : 0

  const metasrvLevel: WatermarkLevel = isCluster
    ? maxLevel(m1Level, m2Level, m3Level, m4Level, m5Level, scope.pinnedMetasrv ? 0 : msHotspot.worstLevel)
    : 0

  if (isCluster) {
    if (m1Level >= 3) pushAlert(m1Level, 'card-M1', 'M1', `M1 Topology degraded`)
    if (m2Level >= 3) pushAlert(m2Level, 'card-M2', 'M2', `M2 Heartbeat ${formatDurationMs(t.metaHandlerP99Ms)}`)
    if (m3Level >= 3) {
      pushAlert(
        m3Level,
        'card-M3',
        'M3',
        metaInactiveRegions && metaInactiveRegions > 0
          ? `M3 ${metaInactiveRegions} inactive regions`
          : metaMigrationFailRate && metaMigrationFailRate > 0
          ? `M3 Region migration fail`
          : `M3 Region migrating`
      )
    }
    if (m4Level >= 3) pushAlert(m4Level, 'card-M4', 'M4', `M4 KV Cache ${formatPercent(t.metaKvCacheHitPct, 0)}`)
    if (m5Level >= 3) {
      pushAlert(
        m5Level,
        'card-M5',
        'M5',
        metaGcFailedRate && metaGcFailedRate > 0
          ? `M5 GC fail ${formatRate(metaGcFailedRate)}`
          : `M5 Procedures ${info.activeProcedures}`
      )
    }
    if (!scope.pinnedMetasrv && msHotspot.worstLevel >= 3 && msHotspot.worstNodeId) {
      pushAlert(msHotspot.worstLevel, 'card-M1', 'M1', `MS Hotspot ${msHotspot.worstNodeId} · ${msHotspot.worstReason}`)
    }
  }

  details.M1 = [
    { label: 'Metasrv Leader', value: leaderName },
    { label: 'Frontend Nodes', value: String(frontends.length) },
    { label: 'Datanode Nodes', value: String(datanodes.length) },
    { label: 'Metasrv Nodes', value: String(metasrvs.length) },
    { label: 'Flownode Nodes', value: String(flownodes.length) },
  ]
  details.M2 = [
    { label: 'Heartbeat Connections', value: formatCompactNumber(t.metaHbConns) },
    { label: 'Heartbeat Recv Rate', value: formatRate(t.metaHbRecvRate) },
    {
      label: 'Heartbeat Dropped Rate',
      value: formatRate(metaHbDroppedRate),
      level: metaHbDroppedRate && metaHbDroppedRate > 0 ? 5 : 2,
    },
    { label: 'Handler Execute P99', value: formatDurationMs(t.metaHandlerP99Ms), level: m2Level },
  ]
  details.M3 = [
    {
      label: 'Inactive Regions',
      value: formatCompactNumber(metaInactiveRegions),
      level: metaInactiveRegions && metaInactiveRegions > 0 ? 4 : 2,
    },
    { label: 'Region Migration Rate', value: formatRate(metaMigrationRate) },
    {
      label: 'Region Migration Failures',
      value: formatRate(metaMigrationFailRate),
      level: metaMigrationFailRate && metaMigrationFailRate > 0 ? 5 : 2,
    },
  ]
  details.M4 = [
    { label: 'KV Cache Hit Rate', value: formatPercent(t.metaKvCacheHitPct), level: m4Level },
    { label: 'Leader Cache Load P99', value: formatDurationMs(t.metaLeaderCacheLoadP99Ms) },
  ]
  details.M5 = [
    { label: 'Active Procedures', value: formatCompactNumber(info.activeProcedures) },
    { label: 'GC Candidate Regions', value: formatCompactNumber(t.metaGcCandidateRegions) },
    {
      label: 'GC Failed Regions Rate',
      value: formatRate(metaGcFailedRate),
      level: metaGcFailedRate && metaGcFailedRate > 0 ? 5 : 2,
    },
    { label: 'Region Balancer Actions', value: formatRate(t.metaBalancerActionsRate) },
  ]

  const metasrv: MetasrvData = {
    level: metasrvLevel,
    leaderName,
    onlineNodes: clusterNodes.length || info.nodeCount,
    totalNodes: clusterNodes.length || info.nodeCount,
    m1: {
      leaderName,
      frontendCount: frontends.length,
      datanodeCount: datanodes.length,
      metasrvCount: metasrvs.length,
      flownodeCount: flownodes.length,
      level: m1Level,
    },
    m2: {
      heartbeatConnections: t.metaHbConns,
      heartbeatRecvRate: t.metaHbRecvRate,
      heartbeatDroppedRate: metaHbDroppedRate,
      handlerP99Ms: t.metaHandlerP99Ms,
      level: m2Level,
    },
    m3: {
      inactiveRegions: metaInactiveRegions,
      migrationRate: metaMigrationRate,
      migrationFailRate: metaMigrationFailRate,
      level: m3Level,
    },
    m4: {
      kvCacheHitPct: t.metaKvCacheHitPct,
      leaderCacheLoadP99Ms: t.metaLeaderCacheLoadP99Ms,
      level: m4Level,
    },
    m5: {
      activeProcedures: info.activeProcedures,
      gcCandidateRegions: t.metaGcCandidateRegions,
      gcFailedRate: metaGcFailedRate,
      balancerActionsRate: t.metaBalancerActionsRate,
      level: m5Level,
    },
  }

  const rcVisible =
    isCluster && (t.compactorRunningJobs !== null || t.compactorMaxJobs !== null || t.compactorQueuedJobs !== null)
  const rcUtilPct =
    t.compactorRunningJobs !== null && t.compactorMaxJobs && t.compactorMaxJobs > 0
      ? Math.min(100, (t.compactorRunningJobs / t.compactorMaxJobs) * 100)
      : null
  const rcLevel: WatermarkLevel = !rcVisible
    ? 0
    : (t.compactorQueuedJobs ?? 0) > 10
    ? 4
    : rcUtilPct !== null
    ? getLevelHigherWorse(rcUtilPct)
    : (t.compactorRunningJobs ?? 0) > 0
    ? 2
    : 0
  const remoteCompactor: RemoteCompactorData = {
    visible: rcVisible,
    runningJobs: t.compactorRunningJobs,
    maxJobs: t.compactorMaxJobs,
    queuedJobs: t.compactorQueuedJobs,
    utilizationPct: rcUtilPct,
    l0InputBytesRate: t.compactorL0InputBytesRate,
    level: rcLevel,
  }
  if (rcVisible && rcLevel >= 3) {
    pushAlert(rcLevel, 'card-remote_compactor', 'remote_compactor', `Compactor ${formatPercent(rcUtilPct, 0)}`)
  }
  details.remote_compactor = [
    {
      label: 'Running / Max Jobs',
      value: `${t.compactorRunningJobs ?? '—'} / ${t.compactorMaxJobs ?? '—'} (${formatPercent(rcUtilPct, 0)})`,
      level: rcLevel,
    },
    { label: 'Queued Jobs', value: formatCompactNumber(t.compactorQueuedJobs) },
    { label: 'L0 Input Rewrite Throughput', value: formatBytesPerSec(t.compactorL0InputBytesRate) },
  ]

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
  const totalDisk = isObjectStore ? objectBytes ?? info.totalDiskBytes : info.totalDiskBytes ?? objectBytes
  const shareBase = isObjectStore ? objectBytes ?? totalDisk : totalDisk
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
  const effectiveManualWcBytes =
    isCluster && !scope.pinnedDatanode && manualWcBytes && datanodes.length > 1
      ? manualWcBytes * datanodes.length
      : manualWcBytes
  const writeCacheLimitBytes =
    t.cacheCapacityByType.file && t.cacheCapacityByType.file > 0 ? t.cacheCapacityByType.file : effectiveManualWcBytes
  const writeCachePct =
    writeCacheBytes !== null && writeCacheLimitBytes && writeCacheLimitBytes > 0
      ? Math.min(100, (writeCacheBytes / writeCacheLimitBytes) * 100)
      : null
  const writeCacheLevel: WatermarkLevel =
    writeCachePct !== null ? getLevelHigherWorse(writeCachePct) : writeCacheBytes && writeCacheBytes > 0 ? 1 : 0
  if (writeCacheLevel >= 3) {
    pushAlert(writeCacheLevel, 'card-storage-wc', 'storage', `Write Cache ${formatPercent(writeCachePct, 0)}`)
  }

  details.storage = [
    ...(backendLabel ? [{ label: 'Storage Backend (OpenDAL)', value: backendLabel }] : []),
    {
      label: isObjectStore ? 'Object Storage Used' : 'Total Disk Size',
      value: quotaBytes
        ? `${formatBytes(totalDisk)} / ${formatBytes(quotaBytes)} (${formatPercent(quotaPct, 1)})`
        : `${formatBytes(totalDisk)}${isObjectStore ? ' (Elastic)' : ''}`,
      level: quotaLevel > 0 ? quotaLevel : undefined,
    },
    {
      label: 'Parquet SST Size / Files',
      value: `${formatBytes(info.sstBytes)} (${formatCompactNumber(info.sstNum)} files)`,
    },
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
        ? `FL3 Flow err ${formatRate(flowErrorRate)}`
        : `FL2 Flow ${formatDurationMs(t.flowBatchQueryP99Ms)}`
    )
  }
  details.FL1 = [{ label: 'Dirty Windows', value: formatCompactNumber(t.flowDirtyWindows) }]
  details.FL2 = [{ label: 'Batch Query P99', value: formatDurationMs(t.flowBatchQueryP99Ms), level: flowLevel }]
  details.FL3 = [
    { label: 'Flow In / Out Rows', value: `${formatRate(t.flowInRowsRate)} / ${formatRate(t.flowOutRowsRate)}` },
    { label: 'Batching Errors', value: formatRate(flowErrorRate), level: flowLevel },
  ]

  // ==================== 6. ANIMATED PIPES ====================
  const feToDnWrite = isCluster
    ? f9PutQps ?? f9BulkQps ?? putQps ?? bulkQps ?? totalWriteRows
    : putQps ?? bulkQps ?? totalWriteRows
  const feToDnRead = isCluster ? f9QueryQps ?? queryQps ?? totalReadQps : queryQps ?? totalReadQps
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
    metricsDb,
    sampleCount,
    isSamplingRates,
    process: {
      hostname: info.hostname,
      addr: info.addr,
      version: info.version,
      gitCommit: info.gitCommit,
      uptime: info.uptime,
      cpuPct,
      cpuUsedMillicores: info.cpuUsedMillicores,
      cpuTotalMillicores: info.cpuTotalMillicores,
      memUsedBytes,
      memTotalBytes,
      memPct,
      threadsAlive: t.threadsAlive,
      threadsIdle: t.threadsIdle,
      threadsIdlePct,
    },
    control: {
      databases: info.databases,
      tables: info.tables,
      regions: isCluster ? info.totalRegions ?? mitoRegions : mitoRegions,
      totalRows: info.totalRows,
      activeProcedures: info.activeProcedures,
      flowsCount: activeFlows,
      walEngine: t.walEngine,
      metadataEngine: info.deployMode === 'standalone' ? 'RaftEngine KV' : 'Metasrv KV',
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
      f9: {
        putQps: f9PutQps,
        bulkQps: f9BulkQps,
        queryQps: f9QueryQps,
        p99Ms: t.f9GrpcP99Ms,
        level: f9Level,
      },
      f10: {
        sendRate: t.f10HbSendRate,
        recvFailRate: f10RecvFailRate,
        level: f10Level,
      },
      hotspot: feHotspot,
    },
    datanode: {
      level: datanodeLevel,
      leaderRegions: pinnedDnNode?.leaderRegions ?? info.leaderRegions,
      followerRegions: pinnedDnNode?.followerRegions ?? info.followerRegions,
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
        failing: t.walFailing,
        level: d5Level,
      },
      d6: {
        writeBufferBytes: t.writeBufferBytes,
        writeBufferLimitBytes: effectiveWbLimitBytes,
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
        writeQps: opWriteQps,
        writeBytesRate: opWriteBytes,
        listQps: opListQps,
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
      d15: {
        lastLeaseElapsedSec: t.d15LeaseElapsedSec,
        leaderLeases: t.d15LeaderLeases,
        followerLeases: t.d15FollowerLeases,
        expiredRegions: d15ExpiredRegions,
        level: d15Level,
      },
      hotspot: dnHotspot,
    },
    storage: {
      scheme: schemeLower,
      backendLabel,
      totalDiskBytes: totalDisk,
      objectBytes,
      sstBytes: info.sstBytes,
      sstNum: info.sstNum,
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
    cluster: {
      nodes: clusterNodes,
      frontends,
      datanodes,
      metasrvs,
      flownodes,
      scope,
      metasrv,
      remoteCompactor,
    },
  }
}
