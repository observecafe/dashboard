import type {
  ClusterNodeSummary,
  ClusterScope,
  DetailMetricRow,
  MetasrvData,
  NodeRole,
  RemoteCompactorData,
  RoleHotspotSummary,
  WatermarkLevel,
} from '../types'
import {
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
import type { TelemetryMetrics } from './telemetry'

const ROLE_SHORT_PREFIX: Record<NodeRole, string> = {
  FRONTEND: 'fe',
  DATANODE: 'dn',
  METASRV: 'ms',
  FLOWNODE: 'fl',
  STANDALONE: 'node',
}

function getStaleThresholdSec(role: NodeRole): number | null {
  if (role === 'FRONTEND') return 55
  if (role === 'DATANODE' || role === 'FLOWNODE') return 20
  return null
}

export function parseHumanDurationToSec(raw: string): number | null {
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

export function makeEmptyHotspot(): RoleHotspotSummary {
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

export function computeRoleHotspot(nodes: ClusterNodeSummary[]): RoleHotspotSummary {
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

export function buildClusterNodes(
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
    const roleShort = ROLE_SHORT_PREFIX[n.role] || 'node'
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
    const staleThresholdSec = getStaleThresholdSec(n.role)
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

function computeM1Level(
  isCluster: boolean,
  frontendCount: number,
  datanodeCount: number,
  metasrvCount: number
): WatermarkLevel {
  if (!isCluster) return 0
  if (frontendCount === 0 || datanodeCount === 0) return 3
  return metasrvCount > 0 ? 2 : 1
}

function computeM3Level(
  migrationFailRate: number | null,
  inactiveRegions: number | null,
  migrationRate: number | null
): WatermarkLevel {
  if (migrationFailRate && migrationFailRate > 0) return 5
  if (inactiveRegions && inactiveRegions > 5) return 5
  if (inactiveRegions && inactiveRegions > 0) return 4
  if (migrationRate && migrationRate > 0) return 3
  return inactiveRegions !== null ? 2 : 0
}

function computeM3AlertLabel(inactiveRegions: number | null, migrationFailRate: number | null): string {
  if (inactiveRegions && inactiveRegions > 0) return `M3 ${inactiveRegions} inactive regions`
  if (migrationFailRate && migrationFailRate > 0) return 'M3 Region migration fail'
  return 'M3 Region migrating'
}

function computeM5Level(
  gcFailedRate: number | null,
  activeProcedures: number | null,
  balancerActionsRate: number | null
): WatermarkLevel {
  if (gcFailedRate && gcFailedRate > 0) return 5
  if ((activeProcedures ?? 0) > 5) return 3
  if ((activeProcedures ?? 0) > 0 || (balancerActionsRate ?? 0) > 0) return 2
  return activeProcedures !== null ? 1 : 0
}

function computeRemoteCompactorLevel(
  visible: boolean,
  queuedJobs: number | null,
  utilPct: number | null,
  runningJobs: number | null
): WatermarkLevel {
  if (!visible) return 0
  if ((queuedJobs ?? 0) > 10) return 4
  if (utilPct !== null) return getLevelHigherWorse(utilPct)
  return (runningJobs ?? 0) > 0 ? 2 : 0
}

export interface BuildMetasrvCompactorParams {
  isCluster: boolean
  t: TelemetryMetrics
  info: InfoSchemaData
  scope: ClusterScope
  clusterNodes: ClusterNodeSummary[]
  frontends: ClusterNodeSummary[]
  datanodes: ClusterNodeSummary[]
  metasrvs: ClusterNodeSummary[]
  flownodes: ClusterNodeSummary[]
  msHotspot: RoleHotspotSummary
  zeroIfLive: (v: number | null) => number | null
  pushAlert: (level: WatermarkLevel, cardId: string, moduleId: string, label: string) => void
  details: Record<string, DetailMetricRow[]>
}

export function buildMetasrvAndCompactor(params: BuildMetasrvCompactorParams): {
  metasrv: MetasrvData
  remoteCompactor: RemoteCompactorData
} {
  const {
    isCluster,
    t,
    info,
    scope,
    clusterNodes,
    frontends,
    datanodes,
    metasrvs,
    flownodes,
    msHotspot,
    zeroIfLive,
    pushAlert,
    details,
  } = params

  const leaderMetaNode = metasrvs.find((n) => n.isLeader)
  const leaderName = leaderMetaNode?.id || metasrvs[0]?.id || '—'
  const metaHbDroppedRate = zeroIfLive(t.metaHbDroppedRate)
  const metaInactiveRegions = zeroIfLive(t.metaInactiveRegions)
  const metaMigrationRate = zeroIfLive(t.metaMigrationRate)
  const metaMigrationFailRate = zeroIfLive(t.metaMigrationFailRate)
  const metaGcFailedRate = zeroIfLive(t.metaGcFailedRate)

  const m1Level = computeM1Level(isCluster, frontends.length, datanodes.length, metasrvs.length)
  const m2Level: WatermarkLevel =
    metaHbDroppedRate && metaHbDroppedRate > 0
      ? 5
      : maxLevel(
          getLatencyLevel(t.metaHandlerP99Ms, { normal: 10, warn: 50, high: 150, critical: 400 }),
          t.metaHbConns && t.metaHbConns > 0 ? 2 : 0
        )
  const m3Level = computeM3Level(metaMigrationFailRate, metaInactiveRegions, metaMigrationRate)
  const rawM4CacheLvl = getLevelHigherBetter(t.metaKvCacheHitPct)
  const m4Level: WatermarkLevel = maxLevel(
    rawM4CacheLvl === 5 ? 4 : rawM4CacheLvl,
    getLatencyLevel(t.metaLeaderCacheLoadP99Ms, { normal: 20, warn: 100, high: 300, critical: 1000 })
  )
  const m5Level = computeM5Level(metaGcFailedRate, info.activeProcedures, t.metaBalancerActionsRate)

  const metasrvLevel: WatermarkLevel = isCluster
    ? maxLevel(m1Level, m2Level, m3Level, m4Level, m5Level, scope.pinnedMetasrv ? 0 : msHotspot.worstLevel)
    : 0

  if (isCluster) {
    if (m1Level >= 3) pushAlert(m1Level, 'card-M1', 'M1', 'M1 Topology degraded')
    if (m2Level >= 3) pushAlert(m2Level, 'card-M2', 'M2', `M2 Heartbeat ${formatDurationMs(t.metaHandlerP99Ms)}`)
    if (m3Level >= 3) {
      pushAlert(m3Level, 'card-M3', 'M3', computeM3AlertLabel(metaInactiveRegions, metaMigrationFailRate))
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
  const rcLevel = computeRemoteCompactorLevel(rcVisible, t.compactorQueuedJobs, rcUtilPct, t.compactorRunningJobs)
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

  return { metasrv, remoteCompactor }
}
