import { describe, expect, it } from 'vitest'
import { buildInsightSnapshot, createEmptyTelemetry } from './snapshot-builder'
import { buildNodeMatcherFragment } from './promql-provider'
import type { InfoSchemaData, RawClusterNode } from './info-schema-provider'

function makeBaseInfo(overrides?: Partial<InfoSchemaData>): InfoSchemaData {
  return {
    deployMode: 'standalone',
    nodeCount: 1,
    nodes: [],
    hostname: 'localhost',
    addr: '127.0.0.1:4000',
    version: '1.0.0',
    gitCommit: 'abc1234',
    uptime: '1d 2h',
    cpuUsedMillicores: 2000,
    cpuTotalMillicores: 8000,
    memUsedBytes: 4 * 1024 * 1024 * 1024,
    memTotalBytes: 16 * 1024 * 1024 * 1024,
    databases: 3,
    tables: 42,
    totalRegions: 64,
    leaderRegions: 64,
    followerRegions: 0,
    totalRows: 1_000_000,
    totalDiskBytes: 100 * 1024 * 1024 * 1024,
    sstBytes: 80 * 1024 * 1024 * 1024,
    sstNum: 200,
    indexBytes: 15 * 1024 * 1024 * 1024,
    manifestBytes: 5 * 1024 * 1024 * 1024,
    memtableBytes: 256 * 1024 * 1024,
    activeProcedures: 0,
    flowsCount: 0,
    compactionTasksCount: 0,
    runningQueries: [],
    ...overrides,
  }
}

function makeRawNode(
  partial: Partial<RawClusterNode> & { role: RawClusterNode['role']; hostname: string }
): RawClusterNode {
  return {
    peerId: null,
    addr: `${partial.hostname}:4001`,
    version: '1.4.0',
    gitCommit: 'abc1234',
    uptime: '3d 4h',
    activeTime: '2s',
    cpuUsedMillicores: 2000,
    cpuTotalMillicores: 8000,
    memUsedBytes: 4 * 1024 * 1024 * 1024,
    memTotalBytes: 16 * 1024 * 1024 * 1024,
    isLeader: false,
    leaderRegions: null,
    followerRegions: null,
    workloads: [],
    ...partial,
  }
}

describe('buildInsightSnapshot (Standalone compatibility)', () => {
  it('computes healthy watermarks, pruning rate, storage shares, and keeps cluster modules off in standalone', () => {
    const telemetry = createEmptyTelemetry()
    telemetry.ingestRowsRate = 50_000
    telemetry.writeBufferBytes = 400 * 1024 * 1024
    telemetry.rowGroupsByType = {
      before_filtering: 100,
      minmax_index_filtered: 50,
      inverted_index_filtered: 30,
      bloom_filter_index_filtered: 10,
      fulltext_index_filtered: 0,
    }
    telemetry.cacheHitByType = { sst_meta: 99, page: 94 }
    telemetry.cacheMissByType = { sst_meta: 1, page: 6 }
    // Even if cluster fields are populated, standalone must ignore them
    telemetry.metaInactiveRegions = 12
    telemetry.d15ExpiredRegions = 4
    telemetry.compactorRunningJobs = 3

    const snap = buildInsightSnapshot({
      telemetry,
      info: makeBaseInfo(),
      limits: { writeBufferMB: 1024, queryMemoryMB: null, scanMemoryMB: null, writeCacheGB: 50 },
      activeSource: 'metrics',
      metricsDb: '',
      sampleCount: 5,
      isSamplingRates: false,
    })

    expect(snap.deployMode).toBe('standalone')
    expect(snap.process.cpuPct).toBeCloseTo(25, 1)
    expect(snap.process.memPct).toBeCloseTo(25, 1)
    expect(snap.datanode.d6.level).toBe(1) // 400/1024 = 39% -> L1 Low
    expect(snap.datanode.d9.pruneRatePct).toBeCloseTo(90, 1)
    expect(snap.storage.sstSharePct).toBeCloseTo(80, 1)
    expect(snap.datanode.bgTasks).toHaveLength(5) // D7, D8, D12, D14, D16 (no D15)
    expect(snap.datanode.bgTasks.find((b) => b.id === 'D15')).toBeUndefined()
    expect(snap.cluster.nodes).toHaveLength(0)
    expect(snap.cluster.remoteCompactor.visible).toBe(false)
    expect(snap.alerts).toHaveLength(0)
  })

  it('escalates watermarks and surfaces alerts on stalls, write buffer saturation, and errors', () => {
    const telemetry = createEmptyTelemetry()
    telemetry.writeBufferBytes = 980 * 1024 * 1024
    telemetry.workerStalling = { '0': 0, '1': 1 }
    telemetry.workerWaitP99Ms = { '0': 2, '1': 120 }
    telemetry.opendalErrorRate = 3.5

    const snap = buildInsightSnapshot({
      telemetry,
      info: makeBaseInfo(),
      limits: { writeBufferMB: 1024, queryMemoryMB: null, scanMemoryMB: null, writeCacheGB: null },
      activeSource: 'metrics',
      metricsDb: '',
      sampleCount: 5,
      isSamplingRates: false,
    })

    expect(snap.datanode.d6.level).toBe(5) // 95.7% -> L5 Critical
    expect(snap.datanode.d3.level).toBe(5) // stall -> L5 Critical
    expect(snap.datanode.d13.level).toBe(5) // OpenDAL error -> L5 Critical
    expect(snap.alerts.length).toBeGreaterThanOrEqual(3)
    expect(snap.alerts[0].level).toBe(5)
  })
})

describe('buildInsightSnapshot (Cluster multi-node mode)', () => {
  function makeClusterInfo(): InfoSchemaData {
    const nodes: RawClusterNode[] = [
      makeRawNode({ peerId: 1, role: 'METASRV', hostname: 'ms-0', addr: '10.0.0.1:3002', isLeader: true }),
      makeRawNode({ peerId: 2, role: 'METASRV', hostname: 'ms-1', addr: '10.0.0.2:3002', isLeader: false }),
      makeRawNode({ peerId: 3, role: 'METASRV', hostname: 'ms-2', addr: '10.0.0.3:3002', isLeader: false }),
      makeRawNode({ peerId: 10, role: 'FRONTEND', hostname: 'fe-0', addr: '10.0.1.1:4001' }),
      makeRawNode({ peerId: 11, role: 'FRONTEND', hostname: 'fe-1', addr: '10.0.1.2:4001' }),
      makeRawNode({
        peerId: 20,
        role: 'DATANODE',
        hostname: 'dn-0',
        addr: '10.0.2.1:4001',
        leaderRegions: 120,
        followerRegions: 0,
      }),
      makeRawNode({
        peerId: 21,
        role: 'DATANODE',
        hostname: 'dn-1',
        addr: '10.0.2.2:4001',
        leaderRegions: 115,
        followerRegions: 0,
      }),
      makeRawNode({
        peerId: 22,
        role: 'DATANODE',
        hostname: 'dn-2',
        addr: '10.0.2.3:4001',
        leaderRegions: 110,
        followerRegions: 0,
      }),
      makeRawNode({
        peerId: 23,
        role: 'DATANODE',
        hostname: 'dn-3',
        addr: '10.0.2.4:4001',
        leaderRegions: 118,
        followerRegions: 0,
      }),
      makeRawNode({
        peerId: 24,
        role: 'DATANODE',
        hostname: 'dn-4',
        addr: '10.0.2.5:4001',
        cpuUsedMillicores: 7200,
        cpuTotalMillicores: 8000, // 90% CPU
        leaderRegions: 240,
        followerRegions: 5,
      }),
      makeRawNode({ peerId: 30, role: 'FLOWNODE', hostname: 'fl-0', addr: '10.0.3.1:4001' }),
    ]
    return makeBaseInfo({
      deployMode: 'cluster',
      nodeCount: nodes.length,
      nodes,
      totalRegions: 708,
      leaderRegions: 703,
      followerRegions: 5,
      activeProcedures: 2,
    })
  }

  it('implements anti-averaging worst-node hotspot detection when 1 of 5 datanodes is stalling', () => {
    const t = createEmptyTelemetry()
    // 4 healthy datanodes (~35% WB), 1 hot datanode dn-4 (~93% WB + stalling)
    t.writeBufferBytes = (350 * 4 + 950) * 1024 * 1024
    t.perNodeWriteBufferBytes = {
      'dn-0': 350 * 1024 * 1024,
      'dn-1': 350 * 1024 * 1024,
      'dn-2': 350 * 1024 * 1024,
      'dn-3': 350 * 1024 * 1024,
      'dn-4': 950 * 1024 * 1024,
    }
    t.perNodeStalling = { 'dn-0': 0, 'dn-1': 0, 'dn-2': 0, 'dn-3': 0, 'dn-4': 2 }
    t.perNodePromSelector = { 'dn-4': 'pod=dn-4' }
    t.metaHbConns = 11
    t.metaHbRecvRate = 22
    t.metaKvCacheHitPct = 98.5
    t.f9GrpcQpsByType = { put: 1400, query: 320 }
    t.f9GrpcP99Ms = 12
    t.f10HbSendRate = 2
    t.d15LeaseElapsedSec = 2.4
    t.d15LeaderLeases = 703
    t.d15ExpiredRegions = 0
    t.compactorRunningJobs = 6
    t.compactorMaxJobs = 8
    t.compactorQueuedJobs = 3
    t.compactorL0InputBytesRate = 120 * 1024 * 1024

    const snap = buildInsightSnapshot({
      telemetry: t,
      info: makeClusterInfo(),
      limits: { writeBufferMB: 1024, queryMemoryMB: null, scanMemoryMB: null, writeCacheGB: null },
      activeSource: 'promql',
      metricsDb: 'greptime_metrics',
      sampleCount: 0,
      isSamplingRates: false,
    })

    expect(snap.deployMode).toBe('cluster')
    expect(snap.cluster.metasrv.leaderName).toBe('ms-0')
    expect(snap.cluster.metasrvs).toHaveLength(3)
    expect(snap.cluster.frontends).toHaveLength(2)
    expect(snap.cluster.datanodes).toHaveLength(5)
    expect(snap.cluster.flownodes).toHaveLength(1)

    // Anti-averaging: worst node dn-4 elevates datanode container and D6 despite low cluster avg (~46%)
    expect(snap.datanode.hotspot.worstNodeId).toBe('dn-4')
    expect(snap.datanode.hotspot.worstLevel).toBe(5)
    expect(snap.datanode.level).toBe(5)
    expect(snap.datanode.d6.level).toBe(4) // 950/1024 = 92.8% -> L4 High
    expect(snap.cluster.datanodes.find((n) => n.id === 'dn-4')?.promMatch).toBe('pod=dn-4')

    // Cluster-only D15 LEASE pill, F9 gRPC pipe preference, Remote Compactor visibility
    expect(snap.datanode.bgTasks).toHaveLength(6)
    expect(snap.datanode.bgTasks.find((b) => b.id === 'D15')?.level).toBe(2)
    expect(snap.pipes.p3FeToDnWrite.rate).toBe(1400)
    expect(snap.pipes.p4FeToDnRead.rate).toBe(320)
    expect(snap.cluster.remoteCompactor.visible).toBe(true)
    expect(snap.cluster.remoteCompactor.utilizationPct).toBeCloseTo(75, 1)
    expect(snap.cluster.remoteCompactor.level).toBe(3) // 75% -> L3
    expect(snap.alerts.some((a) => a.label.includes('dn-4'))).toBe(true)
  })

  it('supports independent per-role pinning and updates pinned node region counts', () => {
    const t = createEmptyTelemetry()
    t.metaInactiveRegions = 2
    t.d15ExpiredRegions = 1

    const snap = buildInsightSnapshot({
      telemetry: t,
      info: makeClusterInfo(),
      limits: { writeBufferMB: 1024, queryMemoryMB: null, scanMemoryMB: null, writeCacheGB: null },
      activeSource: 'promql',
      metricsDb: 'greptime_metrics',
      sampleCount: 0,
      isSamplingRates: false,
      scope: { pinnedFrontend: null, pinnedDatanode: 'dn-4', pinnedMetasrv: null },
    })

    expect(snap.cluster.scope.pinnedDatanode).toBe('dn-4')
    expect(snap.cluster.scope.pinnedFrontend).toBeNull()
    expect(snap.datanode.leaderRegions).toBe(240)
    expect(snap.datanode.followerRegions).toBe(5)
    expect(snap.cluster.metasrv.m3.level).toBe(4) // inactive regions > 0
    expect(snap.datanode.d15.level).toBe(5) // expired regions > 0
  })

  it('auto-detects S3 backend, defaults to elastic mode, and applies optional soft storage quota + auto write cache', () => {
    const t = createEmptyTelemetry()
    t.opendalScheme = 's3'
    t.cacheBytesByType = { file: 180 * 1024 * 1024 }
    t.cacheCapacityByType = { file: 256 * 1024 * 1024 }

    const elasticSnap = buildInsightSnapshot({
      telemetry: t,
      info: makeClusterInfo(),
      limits: {
        writeBufferMB: null,
        queryMemoryMB: null,
        scanMemoryMB: null,
        writeCacheGB: null,
        storageQuotaGB: null,
      },
      activeSource: 'promql',
      metricsDb: 'greptime_metrics',
      sampleCount: 0,
      isSamplingRates: false,
    })

    expect(elasticSnap.storage.scheme).toBe('s3')
    expect(elasticSnap.storage.backendLabel).toBe('S3')
    expect(elasticSnap.datanode.d13.scheme).toBe('S3')
    expect(elasticSnap.storage.quotaBytes).toBeNull()
    expect(elasticSnap.storage.quotaLevel).toBe(0)
    expect(elasticSnap.storage.writeCachePct).toBeCloseTo(70.3, 1)
    expect(elasticSnap.storage.writeCacheLevel).toBe(3) // 70.3% -> L3

    // Now set soft quota = 110 GB against 100 GB object storage (80 SST + 15 Index + 5 Manifest) -> 90.9% L4
    const quotaSnap = buildInsightSnapshot({
      telemetry: t,
      info: makeClusterInfo(),
      limits: { writeBufferMB: null, queryMemoryMB: null, scanMemoryMB: null, writeCacheGB: null, storageQuotaGB: 110 },
      activeSource: 'promql',
      metricsDb: 'greptime_metrics',
      sampleCount: 0,
      isSamplingRates: false,
    })

    expect(quotaSnap.storage.quotaPct).toBeCloseTo(90.9, 1)
    expect(quotaSnap.storage.quotaLevel).toBe(4) // 90.9% -> L4 High
    expect(quotaSnap.alerts.some((a) => a.moduleId === 'storage')).toBe(true)
  })

  it('enforces alert consistency invariant: any module or role at level >= 3 surfaces at least one alert', () => {
    const t = createEmptyTelemetry()
    t.catalogKvRemoteP99Ms = 35 // F8 -> L3
    t.indexApplyP99MsByType = { bloom_filter_index: 65 } // D10 -> L4
    t.manifestP99Ms = 70 // D12 -> L3
    t.flowBatchQueryP99Ms = 1500 // FL2 -> L3

    const snap = buildInsightSnapshot({
      telemetry: t,
      info: makeClusterInfo(),
      limits: {
        writeBufferMB: null,
        queryMemoryMB: null,
        scanMemoryMB: null,
        writeCacheGB: null,
        storageQuotaGB: null,
      },
      activeSource: 'promql',
      metricsDb: 'greptime_metrics',
      sampleCount: 0,
      isSamplingRates: false,
    })

    expect(snap.frontend.level).toBeGreaterThanOrEqual(3)
    expect(snap.datanode.level).toBeGreaterThanOrEqual(4)
    expect(snap.flownode.level).toBeGreaterThanOrEqual(3)
    expect(snap.alerts.some((a) => a.moduleId === 'F8')).toBe(true)
    expect(snap.alerts.some((a) => a.moduleId === 'D10')).toBe(true)
    expect(snap.alerts.some((a) => a.moduleId === 'D12')).toBe(true)
    expect(snap.alerts.some((a) => a.moduleId === 'FL2')).toBe(true)
  })

  it('resolves exact pod/instance Prometheus selectors for healthy Metasrv and Frontend nodes with zero errors', () => {
    const t = createEmptyTelemetry()
    t.perNodePromSelector = {
      'ms-0': 'pod=ms-0',
      'fe-1': 'pod=fe-1',
      'dn-0': 'pod=dn-0',
    }
    const snap = buildInsightSnapshot({
      telemetry: t,
      info: makeClusterInfo(),
      limits: {
        writeBufferMB: null,
        queryMemoryMB: null,
        scanMemoryMB: null,
        writeCacheGB: null,
        storageQuotaGB: null,
      },
      activeSource: 'promql',
      metricsDb: 'greptime_metrics',
      sampleCount: 0,
      isSamplingRates: false,
    })

    expect(snap.cluster.metasrvs.find((n) => n.id === 'ms-0')?.promMatch).toBe('pod=ms-0')
    expect(snap.cluster.frontends.find((n) => n.id === 'fe-1')?.promMatch).toBe('pod=fe-1')
    expect(snap.cluster.datanodes.find((n) => n.id === 'dn-0')?.promMatch).toBe('pod=dn-0')
  })

  it('detects stale/offline nodes from cluster_info active_time and escalates to Critical L5', () => {
    const info = makeClusterInfo()
    const dn2 = info.nodes.find((n) => n.hostname === 'dn-2')
    const fe0 = info.nodes.find((n) => n.hostname === 'fe-0')
    expect(dn2).toBeDefined()
    expect(fe0).toBeDefined()
    if (!dn2 || !fe0) return
    dn2.activeTime = '45s 120ms' // > 20s datanode threshold -> Offline!
    fe0.activeTime = '17s 500ms' // < 55s frontend threshold -> Still healthy!

    const snap = buildInsightSnapshot({
      telemetry: createEmptyTelemetry(),
      info,
      limits: {
        writeBufferMB: null,
        queryMemoryMB: null,
        scanMemoryMB: null,
        writeCacheGB: null,
        storageQuotaGB: null,
      },
      activeSource: 'promql',
      metricsDb: 'greptime_metrics',
      sampleCount: 0,
      isSamplingRates: false,
    })

    const dn2Summary = snap.cluster.datanodes.find((n) => n.id === 'dn-2')
    const fe0Summary = snap.cluster.frontends.find((n) => n.id === 'fe-0')
    expect(dn2Summary?.level).toBe(5)
    expect(dn2Summary?.worstReason).toContain('Offline')
    expect(fe0Summary?.level).toBeLessThan(3)
    expect(snap.datanode.level).toBe(5)
    expect(snap.alerts.some((a) => a.label.includes('dn-2') && a.label.includes('Offline'))).toBe(true)
  })

  it('retires replaced/scaled-in Frontend zombies, preserves clean same-hostname IDs, and tracks rolling versions', () => {
    const info = makeClusterInfo()
    // Add a replaced Frontend (K8s Deployment fe-1 -> fe-1-v2) and same-hostname IP replacement (fe-0 .20 -> .27)
    const oldFe1 = info.nodes.find((n) => n.hostname === 'fe-1')
    const oldFe0 = info.nodes.find((n) => n.hostname === 'fe-0')
    expect(oldFe1).toBeDefined()
    expect(oldFe0).toBeDefined()
    if (!oldFe1 || !oldFe0) return
    oldFe1.activeTime = '1m 38s'
    oldFe1.version = '1.4.0-beta.2'
    oldFe1.memUsedBytes = 500 * 1024 * 1024

    oldFe0.activeTime = '1m 50s'
    oldFe0.version = '1.4.0-beta.2'

    info.nodes.push(
      makeRawNode({
        peerId: -1,
        role: 'FRONTEND',
        hostname: 'fe-1-v2',
        addr: '10.0.1.26:4001',
        version: '1.4.0-beta.3',
        uptime: '1m 34s',
        activeTime: '4s',
      }),
      makeRawNode({
        peerId: -1,
        role: 'FRONTEND',
        hostname: 'fe-0',
        addr: '10.0.1.27:4001',
        version: '1.4.0-beta.3',
        uptime: '1m 33s',
        activeTime: '3s',
      })
    )
    info.nodeCount = info.nodes.length

    const snap = buildInsightSnapshot({
      telemetry: createEmptyTelemetry(),
      info,
      limits: {
        writeBufferMB: null,
        queryMemoryMB: null,
        scanMemoryMB: null,
        writeCacheGB: null,
        storageQuotaGB: null,
      },
      activeSource: 'promql',
      metricsDb: 'greptime_metrics',
      sampleCount: 0,
      isSamplingRates: false,
    })

    // Only the 2 live Frontends remain active; dead fe-1 & old fe-0 move to retiredNodes without raising Critical alerts
    expect(snap.cluster.frontends.map((n) => n.id).sort()).toEqual(['fe-0', 'fe-1-v2'])
    expect(snap.cluster.frontends.find((n) => n.id === 'fe-0')?.addr).toBe('10.0.1.27:4001')
    expect(snap.cluster.retiredNodes.filter((n) => n.role === 'FRONTEND')).toHaveLength(2)
    expect(snap.frontend.level).toBeLessThan(3)
    expect(snap.cluster.metasrv.m1.frontendCount).toBe(2)
    // Active rolling versions detected across cluster (excluding retired 1.4.0-beta.2 zombies)
    expect(snap.cluster.versions).toEqual(['1.4.0', '1.4.0-beta.3'])
  })

  it('retires dead Metasrv etcd candidates (600s lease) via PromQL sample timestamp lag without retiring fresh peers', () => {
    const info = makeClusterInfo()
    const ms0 = info.nodes.find((n) => n.hostname === 'ms-0')
    const ms1 = info.nodes.find((n) => n.hostname === 'ms-1')
    const ms2 = info.nodes.find((n) => n.hostname === 'ms-2')
    expect(ms0 && ms1 && ms2).toBeTruthy()
    if (!ms0 || !ms1 || !ms2) return
    ms0.isLeader = false
    ms0.uptime = '11m 5s'
    ms1.isLeader = false
    ms1.uptime = '11m 5s'
    ms2.isLeader = true
    ms2.uptime = '2m 10s'
    // Brand-new Metasrv peer ms-3 that hasn't been scraped yet
    info.nodes.push(
      makeRawNode({
        peerId: 3,
        role: 'METASRV',
        hostname: 'ms-3',
        addr: '10.0.0.4:3002',
        uptime: '12s',
        isLeader: false,
      })
    )

    const nowSec = 1_798_461_500
    const t = createEmptyTelemetry()
    t.perNodePromSelector = {
      '10.0.0.1:4000': 'instance=10.0.0.1:4000',
      '10.0.0.2:4000': 'instance=10.0.0.2:4000',
      '10.0.0.3:4000': 'instance=10.0.0.3:4000',
    }
    t.perNodeSampleTsSec = {
      '10.0.0.1:4000': nowSec - 120, // dead ms-0 lagging 120s behind leader
      '10.0.0.2:4000': nowSec - 3, // healthy ms-1
      '10.0.0.3:4000': nowSec - 2, // leader ms-2
    }

    const snap = buildInsightSnapshot({
      telemetry: t,
      info,
      limits: {
        writeBufferMB: null,
        queryMemoryMB: null,
        scanMemoryMB: null,
        writeCacheGB: null,
        storageQuotaGB: null,
      },
      activeSource: 'promql',
      metricsDb: 'greptime_metrics',
      sampleCount: 0,
      isSamplingRates: false,
    })

    // Dead ms-0 retired; healthy ms-1, leader ms-2, and freshly-started ms-3 stay active
    expect(snap.cluster.metasrvs.map((n) => n.id).sort()).toEqual(['ms-1', 'ms-2', 'ms-3'])
    expect(snap.cluster.retiredNodes.some((n) => n.addr === '10.0.0.1:3002')).toBe(true)
  })
})

describe('buildNodeMatcherFragment', () => {
  it('builds exact pod/instance selectors and escapes raw hostnames safely', () => {
    expect(buildNodeMatcherFragment(null)).toBe('')
    expect(buildNodeMatcherFragment('pod=greptime-dn-4')).toBe('pod="greptime-dn-4"')
    expect(buildNodeMatcherFragment('instance=10.0.2.5:4000')).toBe('instance="10.0.2.5:4000"')
    expect(buildNodeMatcherFragment('10.0.2.5')).toBe('instance=~".*10\\\\.0\\\\.2\\\\.5.*"')
  })
})
