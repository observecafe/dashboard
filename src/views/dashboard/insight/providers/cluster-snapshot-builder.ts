import type {
  ClusterNodeSummary,
  ClusterScope,
  DetailMetricRow,
  MetasrvData,
  NodeLifecycle,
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

/**
 * Thresholds aligned with GreptimeDB heartbeat constants:
 * - Datanode / Flownode heartbeat every ~3s (lease ~10s)
 * - Frontend heartbeats every ~18s (`NodeExpiryListener` retains keys up to 24h)
 * - Metasrv candidates live in etcd with a 600s lease TTL and `active_time = null`
 */
const FRONTEND_SUSPECT_SEC = 55
const FRONTEND_RETIRED_SEC = 120
const FRONTEND_SAME_HOST_STALE_SEC = 25
const DATANODE_SUSPECT_SEC = 20
const DATANODE_DRAINED_RETIRED_SEC = 35
const DATANODE_RETIRED_SEC = 90
const FLOWNODE_SUSPECT_SEC = 20
const FLOWNODE_RETIRED_SEC = 120
const METASRV_PROM_SUSPECT_LAG_SEC = 25
const METASRV_PROM_RETIRED_LAG_SEC = 60

export interface PromDiscoveryContext {
  selectorByKey: Record<string, string>
  podByKey: Record<string, string>
  sampleTsSec: Record<string, number>
}

export interface ClassifiedRawNode {
  raw: RawClusterNode
  lifecycle: NodeLifecycle
  staleLagSec?: number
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

export function hostWithoutPort(addr: string): string {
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

function pickFreshestKey(keys: string[], sampleTsSec?: Record<string, number>): string {
  if (keys.length <= 1 || !sampleTsSec) return keys[0]
  return [...keys].sort((a, b) => (sampleTsSec[b] ?? 0) - (sampleTsSec[a] ?? 0))[0]
}

/**
 * Resolve the Prometheus per-node key (typically `instance`, or `pod` when `instance` is absent)
 * matching a `cluster_info` node. Matches by exact `peer_addr` IP/host BEFORE falling back to
 * `pod` / `hostname`, and picks the freshest timestamp when multiple IPs share a pod name.
 */
export function findNodePromKey(
  node: RawClusterNode,
  keys: string[],
  podByKey?: Record<string, string>,
  sampleTsSec?: Record<string, number>
): string | null {
  if (keys.length === 0) return null

  const host = node.hostname.trim().toLowerCase()
  const addr = node.addr.trim().toLowerCase()
  const addrHost = hostWithoutPort(addr)

  // 1. Exact match against peer_addr (most specific across IP changes)
  if (addr) {
    const exactAddr = keys.find((k) => k.toLowerCase() === addr)
    if (exactAddr) return exactAddr
  }

  // 2. Host/IP match against instance without port (ports differ: gRPC 4001/3002 vs HTTP 4000)
  if (addrHost) {
    const ipMatches = keys.filter((k) => hostWithoutPort(k.toLowerCase()) === addrHost)
    if (ipMatches.length > 0) return pickFreshestKey(ipMatches, sampleTsSec)
  }

  // 3. Exact match against hostname or pod label (pick freshest IP if a pod rolled to a new IP)
  if (host) {
    const hostMatches = keys.filter((k) => {
      const kl = k.toLowerCase()
      const kPod = podByKey?.[k]?.trim().toLowerCase() || ''
      return kl === host || hostWithoutPort(kl) === host || kPod === host
    })
    if (hostMatches.length > 0) return pickFreshestKey(hostMatches, sampleTsSec)
  }

  // 4. FQDN / prefix fallback (e.g. K8s short pod name vs headless FQDN)
  if (host && host.length >= 3) {
    const prefixMatches = keys.filter((k) => {
      const kl = k.toLowerCase()
      const kPod = podByKey?.[k]?.trim().toLowerCase() || ''
      return (
        kl.startsWith(`${host}.`) ||
        kl.startsWith(`${host}:`) ||
        host.startsWith(`${kl}.`) ||
        (kPod && (kPod.startsWith(`${host}.`) || host.startsWith(`${kPod}.`)))
      )
    })
    if (prefixMatches.length > 0) return pickFreshestKey(prefixMatches, sampleTsSec)
  }

  return null
}

function findNodeMetric<T>(
  node: RawClusterNode,
  map: Record<string, T>,
  podByKey?: Record<string, string>,
  sampleTsSec?: Record<string, number>
): { key: string; value: T } | null {
  const key = findNodePromKey(node, Object.keys(map), podByKey, sampleTsSec)
  return key !== null ? { key, value: map[key] } : null
}

/**
 * Classify raw `information_schema.cluster_info` rows into `online`, `suspect`, or `retired`:
 * - Separates genuine short-term outages (`suspect`) from rolling-upgrade/scale-in zombie rows
 *   that GreptimeDB retains in memory (24h for Frontend/Flownode, 50–110s for Datanode, 600s in
 *   etcd for Metasrv candidates).
 */
export function classifyRawClusterNodes(
  rawNodes: RawClusterNode[],
  promDiscovery?: PromDiscoveryContext
): ClassifiedRawNode[] {
  if (rawNodes.length === 0) return []

  const discoveryKeys = promDiscovery ? Object.keys(promDiscovery.selectorByKey) : []
  const podByKey = promDiscovery?.podByKey
  const sampleTsSec = promDiscovery?.sampleTsSec

  const activeSecByIdx = rawNodes.map((n) => parseHumanDurationToSec(n.activeTime))
  const uptimeSecByIdx = rawNodes.map((n) => parseHumanDurationToSec(n.uptime))
  const promKeyByIdx = rawNodes.map((n) =>
    discoveryKeys.length > 0 ? findNodePromKey(n, discoveryKeys, podByKey, sampleTsSec) : null
  )
  const promTsByIdx = promKeyByIdx.map((k) => (k !== null && sampleTsSec?.[k] !== undefined ? sampleTsSec[k] : null))

  // Compute global fresh PromQL reference per role so stale/unscraped remnants are detected cleanly
  let maxPromTsGlobal: number | null = null
  let maxMetaPromTs: number | null = null
  let hasAnyMetaPromMatch = false
  rawNodes.forEach((n, i) => {
    const ts = promTsByIdx[i]
    if (ts !== null) {
      maxPromTsGlobal = maxPromTsGlobal === null ? ts : Math.max(maxPromTsGlobal, ts)
      if (n.role === 'METASRV') {
        maxMetaPromTs = maxMetaPromTs === null ? ts : Math.max(maxMetaPromTs, ts)
      }
    }
    if (n.role === 'METASRV' && promKeyByIdx[i] !== null) {
      hasAnyMetaPromMatch = true
    }
  })

  const isClearlyOnline = (n: RawClusterNode, idx: number): boolean => {
    const sec = activeSecByIdx[idx]
    if (n.role === 'FRONTEND') return sec === null || sec <= FRONTEND_SUSPECT_SEC
    if (n.role === 'DATANODE') return sec === null || sec <= DATANODE_SUSPECT_SEC
    if (n.role === 'FLOWNODE') return sec === null || sec <= FLOWNODE_SUSPECT_SEC
    if (n.role === 'METASRV') return n.isLeader
    return true
  }

  const onlineIndicesByRole = new Map<NodeRole, number[]>()
  rawNodes.forEach((n, i) => {
    if (isClearlyOnline(n, i)) {
      const list = onlineIndicesByRole.get(n.role) || []
      list.push(i)
      onlineIndicesByRole.set(n.role, list)
    }
  })

  const hasNewerOnlineSameHost = (n: RawClusterNode, idx: number, roleOnline: number[]): boolean => {
    const host = n.hostname.trim().toLowerCase()
    if (!host) return false
    const myActive = activeSecByIdx[idx] ?? 0
    return roleOnline.some((otherIdx) => {
      if (otherIdx === idx) return false
      const other = rawNodes[otherIdx]
      if (other.hostname.trim().toLowerCase() !== host) return false
      if (other.addr === n.addr) return false
      const otherActive = activeSecByIdx[otherIdx] ?? 0
      return otherActive < myActive
    })
  }

  const hasRollingReplacement = (n: RawClusterNode, idx: number, roleOnline: number[]): boolean => {
    const myActive = activeSecByIdx[idx]
    if (myActive === null) return false
    return roleOnline.some((otherIdx) => {
      if (otherIdx === idx) return false
      const other = rawNodes[otherIdx]
      const otherUptime = uptimeSecByIdx[otherIdx]
      const versionChanged = Boolean(n.version && other.version && other.version !== n.version)
      const startedRecently = otherUptime !== null && otherUptime <= myActive + 180
      return versionChanged || startedRecently
    })
  }

  const isPromStaleOrMissing = (idx: number, refTs: number | null, lagSec: number): boolean => {
    if (discoveryKeys.length === 0) return false
    const k = promKeyByIdx[idx]
    if (k === null) return true
    const ts = promTsByIdx[idx]
    if (refTs !== null && ts !== null) {
      return refTs - ts > lagSec
    }
    return false
  }

  return rawNodes.map((n, idx) => {
    const activeSec = activeSecByIdx[idx]
    const roleOnline = onlineIndicesByRole.get(n.role) || []
    const otherOnlineCount = roleOnline.filter((i) => i !== idx).length

    if (n.role === 'STANDALONE') {
      return { raw: n, lifecycle: 'online' as NodeLifecycle }
    }

    if (n.role === 'FRONTEND') {
      if (activeSec !== null && activeSec > FRONTEND_SUSPECT_SEC) {
        if (otherOnlineCount > 0) {
          if (
            hasNewerOnlineSameHost(n, idx, roleOnline) ||
            hasRollingReplacement(n, idx, roleOnline) ||
            activeSec > FRONTEND_RETIRED_SEC
          ) {
            return { raw: n, lifecycle: 'retired' as NodeLifecycle }
          }
        }
        return { raw: n, lifecycle: 'suspect' as NodeLifecycle }
      }
      // Same-hostname IP change right after restart (before crossing 55s heartbeat threshold)
      if (
        activeSec !== null &&
        activeSec > FRONTEND_SAME_HOST_STALE_SEC &&
        hasNewerOnlineSameHost(n, idx, roleOnline) &&
        isPromStaleOrMissing(idx, maxPromTsGlobal, 20)
      ) {
        return { raw: n, lifecycle: 'retired' as NodeLifecycle }
      }
      return { raw: n, lifecycle: 'online' as NodeLifecycle }
    }

    if (n.role === 'DATANODE') {
      if (activeSec !== null && activeSec > DATANODE_SUSPECT_SEC) {
        if (otherOnlineCount > 0) {
          const isDrained = (n.leaderRegions ?? 0) === 0 && (n.followerRegions ?? 0) === 0
          if (activeSec > DATANODE_RETIRED_SEC || (isDrained && activeSec > DATANODE_DRAINED_RETIRED_SEC)) {
            return { raw: n, lifecycle: 'retired' as NodeLifecycle }
          }
        }
        return { raw: n, lifecycle: 'suspect' as NodeLifecycle }
      }
      return { raw: n, lifecycle: 'online' as NodeLifecycle }
    }

    if (n.role === 'FLOWNODE') {
      if (activeSec !== null && activeSec > FLOWNODE_SUSPECT_SEC) {
        if (
          activeSec > FLOWNODE_RETIRED_SEC ||
          (otherOnlineCount > 0 &&
            (hasNewerOnlineSameHost(n, idx, roleOnline) || hasRollingReplacement(n, idx, roleOnline)))
        ) {
          return { raw: n, lifecycle: 'retired' as NodeLifecycle }
        }
        return { raw: n, lifecycle: 'suspect' as NodeLifecycle }
      }
      return { raw: n, lifecycle: 'online' as NodeLifecycle }
    }

    // METASRV: `active_time` is always null; cross-check against PromQL scrape timestamps
    // to detect dead etcd candidates lingering up to their 600s lease TTL.
    if (n.role === 'METASRV') {
      if (n.isLeader) {
        return { raw: n, lifecycle: 'online' as NodeLifecycle }
      }
      const hasLeader = rawNodes.some((other) => other.role === 'METASRV' && other.isLeader)
      const myUptime = uptimeSecByIdx[idx]
      const isWarmEnough = myUptime === null || myUptime >= 90
      if (hasLeader && hasAnyMetaPromMatch && maxMetaPromTs !== null) {
        const myKey = promKeyByIdx[idx]
        if (myKey === null) {
          if (isWarmEnough) {
            return { raw: n, lifecycle: 'retired' as NodeLifecycle }
          }
          return { raw: n, lifecycle: 'online' as NodeLifecycle }
        }
        const myTs = promTsByIdx[idx]
        if (myTs !== null) {
          const lag = maxMetaPromTs - myTs
          if (lag > METASRV_PROM_RETIRED_LAG_SEC) {
            return { raw: n, lifecycle: 'retired' as NodeLifecycle, staleLagSec: lag }
          }
          if (lag > METASRV_PROM_SUSPECT_LAG_SEC) {
            return { raw: n, lifecycle: 'suspect' as NodeLifecycle, staleLagSec: lag }
          }
        }
      }
      return { raw: n, lifecycle: 'online' as NodeLifecycle }
    }

    return { raw: n, lifecycle: 'online' as NodeLifecycle }
  })
}

/**
 * Assign deterministic, human-readable node IDs to a set of nodes.
 * Computing duplicates strictly within active nodes ensures a retired same-hostname
 * pod never forces its live replacement to degrade from hostname to raw IP:port.
 */
export function assignNodeIds(nodes: RawClusterNode[]): string[] {
  const hostCounts = new Map<string, number>()
  nodes.forEach((n) => {
    const h = n.hostname.trim()
    if (h) hostCounts.set(h, (hostCounts.get(h) || 0) + 1)
  })
  return nodes.map((n, idx) => {
    const roleShort = ROLE_SHORT_PREFIX[n.role] || 'node'
    const baseHost = n.hostname.trim()
    if (baseHost && (hostCounts.get(baseHost) || 0) === 1) {
      return baseHost
    }
    return n.addr || `${roleShort}-${n.peerId ?? idx}`
  })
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

function buildSingleClusterNode(
  item: ClassifiedRawNode,
  id: string,
  t: TelemetryMetrics,
  wbLimitBytes: number | null
): ClusterNodeSummary {
  const { raw: n, lifecycle, staleLagSec } = item
  const baseHost = n.hostname.trim()
  const podByKey = t.perNodePodByKey
  const sampleTsSec = t.perNodeSampleTsSec

  const cpuPct =
    n.cpuUsedMillicores !== null && n.cpuTotalMillicores && n.cpuTotalMillicores > 0
      ? Math.min(100, (n.cpuUsedMillicores / n.cpuTotalMillicores) * 100)
      : null
  const memPct =
    n.memUsedBytes !== null && n.memTotalBytes && n.memTotalBytes > 0
      ? Math.min(100, (n.memUsedBytes / n.memTotalBytes) * 100)
      : null

  const wbMatch = n.role === 'DATANODE' ? findNodeMetric(n, t.perNodeWriteBufferBytes, podByKey, sampleTsSec) : null
  const stallMatch = n.role === 'DATANODE' ? findNodeMetric(n, t.perNodeStalling, podByKey, sampleTsSec) : null
  const waitMatch = n.role === 'DATANODE' ? findNodeMetric(n, t.perNodeMaxWorkerWaitMs, podByKey, sampleTsSec) : null
  const reqMemMatch = n.role === 'FRONTEND' ? findNodeMetric(n, t.perNodeReqMemPct, podByKey, sampleTsSec) : null
  const errMatch = findNodeMetric(n, t.perNodeErrorRate, podByKey, sampleTsSec)

  const selectorMatch = findNodeMetric(n, t.perNodePromSelector, podByKey, sampleTsSec)
  const matchedPromKey =
    selectorMatch?.key || wbMatch?.key || stallMatch?.key || waitMatch?.key || reqMemMatch?.key || errMatch?.key || ''
  const promMatch =
    selectorMatch?.value ||
    (matchedPromKey && t.perNodePromSelector[matchedPromKey]) ||
    matchedPromKey ||
    hostWithoutPort(n.addr) ||
    baseHost ||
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

  if (lifecycle === 'retired') {
    let retiredReason = 'Retired'
    if (n.activeTime.trim()) {
      retiredReason = `Retired (${n.activeTime.trim()})`
    } else if (staleLagSec !== undefined) {
      retiredReason = `Retired (${Math.round(staleLagSec)}s)`
    }
    return {
      id,
      peerId: n.peerId,
      role: n.role,
      hostname: n.hostname,
      addr: n.addr,
      promMatch,
      lifecycle,
      version: n.version,
      uptime: n.uptime,
      activeTime: n.activeTime,
      isLeader: false,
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
      level: 0,
      worstReason: retiredReason,
    }
  }

  // Anti-averaging node health level + primary cause label
  const candidates: Array<{ level: WatermarkLevel; reason: string }> = []
  if (lifecycle === 'suspect') {
    if (n.role === 'METASRV' && staleLagSec !== undefined) {
      candidates.push({ level: 4, reason: `Stale (${Math.round(staleLagSec)}s)` })
    } else {
      candidates.push({ level: 5, reason: `Offline (${n.activeTime.trim() || 'stale'})` })
    }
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
    lifecycle,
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
}

export function buildClusterNodePartitions(
  rawNodes: RawClusterNode[],
  t: TelemetryMetrics,
  wbLimitBytes: number | null
): { activeNodes: ClusterNodeSummary[]; retiredNodes: ClusterNodeSummary[] } {
  if (rawNodes.length === 0) return { activeNodes: [], retiredNodes: [] }

  const discovery: PromDiscoveryContext = {
    selectorByKey: t.perNodePromSelector,
    podByKey: t.perNodePodByKey,
    sampleTsSec: t.perNodeSampleTsSec,
  }
  const classified = classifyRawClusterNodes(rawNodes, discovery)
  const activeClassified = classified.filter((c) => c.lifecycle !== 'retired')
  const retiredClassified = classified.filter((c) => c.lifecycle === 'retired')

  const activeIds = assignNodeIds(activeClassified.map((c) => c.raw))
  const activeIdSet = new Set(activeIds)

  const activeNodes = activeClassified.map((item, i) => buildSingleClusterNode(item, activeIds[i], t, wbLimitBytes))
  const retiredNodes = retiredClassified.map((item, i) => {
    const baseHost = item.raw.hostname.trim()
    let id = item.raw.addr || baseHost || `${ROLE_SHORT_PREFIX[item.raw.role] || 'node'}-${item.raw.peerId ?? i}`
    if (baseHost && !activeIdSet.has(baseHost) && item.raw.addr) {
      id = `${baseHost} (${item.raw.addr})`
    }
    return buildSingleClusterNode(item, id, t, wbLimitBytes)
  })

  return { activeNodes, retiredNodes }
}

/** Backwards-compatible wrapper returning active cluster nodes. */
export function buildClusterNodes(
  rawNodes: RawClusterNode[],
  t: TelemetryMetrics,
  wbLimitBytes: number | null
): ClusterNodeSummary[] {
  return buildClusterNodePartitions(rawNodes, t, wbLimitBytes).activeNodes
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
