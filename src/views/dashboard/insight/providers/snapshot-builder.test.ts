import { describe, expect, it } from 'vitest'
import { buildInsightSnapshot, createEmptyTelemetry } from './snapshot-builder'
import type { InfoSchemaData } from './info-schema-provider'

function makeBaseInfo(overrides: Partial<InfoSchemaData> = {}): InfoSchemaData {
  return {
    deployMode: 'standalone',
    nodeCount: 1,
    hostname: 'greptime-local',
    addr: '127.0.0.1:4000',
    version: '1.4.0',
    gitCommit: 'abcdef',
    uptime: '1h 20m',
    startTimeMs: 1_700_000_000_000,
    cpuUsedMillicores: 800,
    cpuTotalMillicores: 4000,
    memUsedBytes: 2 * 1024 ** 3,
    memTotalBytes: 8 * 1024 ** 3,
    databases: 3,
    tables: 18,
    totalRegions: 42,
    leaderRegions: 42,
    followerRegions: 0,
    totalRows: 12_500_000,
    totalDiskBytes: 100 * 1024 ** 3,
    sstBytes: 80 * 1024 ** 3,
    sstNum: 120,
    indexBytes: 15 * 1024 ** 3,
    manifestBytes: 5 * 1024 ** 3,
    memtableBytes: 128 * 1024 ** 2,
    activeProcedures: 0,
    flowsCount: 0,
    compactionTasksCount: 1,
    runningQueries: [],
    ...overrides,
  }
}

describe('buildInsightSnapshot (Standalone mode)', () => {
  it('computes healthy watermarks and absolute write buffer when limits are unset', () => {
    const t = createEmptyTelemetry()
    t.threadsAlive = 32
    t.threadsIdle = 28
    t.ingestRowsRate = 50_000
    t.httpQps = 120
    t.httpP99Ms = 15
    t.httpSqlQps = 120
    t.writeBufferBytes = 400 * 1024 ** 2
    t.workerRegions = { '0': 20, '1': 22 }
    t.workerWaitP99Ms = { '0': 2, '1': 3 }
    t.cacheHitByType = { sst_meta: 95, page: 90 }
    t.cacheMissByType = { sst_meta: 5, page: 10 }
    t.cacheBytesByType = { sst_meta: 50 * 1024 ** 2, page: 200 * 1024 ** 2 }
    t.flushBytesRate = 12 * 1024 ** 2

    const snap = buildInsightSnapshot({
      telemetry: t,
      info: makeBaseInfo(),
      limits: { writeBufferMB: null, queryMemoryMB: null, scanMemoryMB: null, writeCacheGB: null },
      activeSource: 'metrics',
      sampleCount: 3,
      isSamplingRates: false,
    })

    expect(snap.deployMode).toBe('standalone')
    expect(snap.process.cpuPct).toBeCloseTo(20, 1)
    expect(snap.process.memPct).toBeCloseTo(25, 1)
    expect(snap.process.threadsIdlePct).toBeCloseTo(87.5, 1)
    expect(snap.datanode.d6.writeBufferPct).toBeNull()
    expect(snap.datanode.d6.level).toBe(2)
    expect(snap.datanode.d3.workers).toHaveLength(2)
    expect(snap.datanode.bgTasks).toHaveLength(5)
    expect(snap.alerts).toHaveLength(0)
    expect(snap.storage.sstSharePct).toBeCloseTo(80, 1)
  })

  it('escalates D6, D3, and global alerts when manual write buffer limit is exceeded and a worker stalls', () => {
    const t = createEmptyTelemetry()
    t.writeBufferBytes = 960 * 1024 ** 2
    t.workerRegions = { '0': 10, '1': 12 }
    t.workerWaitP99Ms = { '0': 3, '1': 95 }
    t.workerStalling = { '0': 0, '1': 2 }
    t.writeRejectRate = 5

    const snap = buildInsightSnapshot({
      telemetry: t,
      info: makeBaseInfo(),
      limits: { writeBufferMB: 1024, queryMemoryMB: null, scanMemoryMB: null, writeCacheGB: null },
      activeSource: 'metrics',
      sampleCount: 5,
      isSamplingRates: false,
    })

    expect(snap.datanode.d6.writeBufferPct).toBeCloseTo(93.75, 1)
    expect(snap.datanode.d6.level).toBe(4) // 93.75% -> High (L4)
    expect(snap.datanode.d3.stallingCount).toBe(1)
    expect(snap.datanode.d3.level).toBe(5) // Stall -> Critical (L5)
    expect(snap.datanode.d4.level).toBe(5) // Reject > 0 -> Critical (L5)
    expect(snap.datanode.level).toBe(5)
    expect(snap.alerts.length).toBeGreaterThanOrEqual(3)
    expect(snap.alerts[0].level).toBe(5)
  })

  it('auto-detects S3 backend, defaults to elastic mode, and applies optional soft storage quota + auto write cache', () => {
    const t = createEmptyTelemetry()
    t.opendalScheme = 's3'
    t.cacheBytesByType = { file: 180 * 1024 * 1024 }
    t.cacheCapacityByType = { file: 256 * 1024 * 1024 }

    const elasticSnap = buildInsightSnapshot({
      telemetry: t,
      info: makeBaseInfo(),
      limits: {
        writeBufferMB: null,
        queryMemoryMB: null,
        scanMemoryMB: null,
        writeCacheGB: null,
        storageQuotaGB: null,
      },
      activeSource: 'metrics',
      sampleCount: 3,
      isSamplingRates: false,
    })

    expect(elasticSnap.storage.scheme).toBe('s3')
    expect(elasticSnap.storage.backendLabel).toBe('S3')
    expect(elasticSnap.datanode.d13.scheme).toBe('S3')
    expect(elasticSnap.storage.quotaBytes).toBeNull()
    expect(elasticSnap.storage.quotaLevel).toBe(0)
    expect(elasticSnap.storage.writeCachePct).toBeCloseTo(70.3, 1)
    expect(elasticSnap.storage.writeCacheLevel).toBe(3) // 70.3% -> L3

    // Set soft quota = 110 GB against 100 GB object storage (80 SST + 15 Index + 5 Manifest) -> 90.9% L4
    const quotaSnap = buildInsightSnapshot({
      telemetry: t,
      info: makeBaseInfo(),
      limits: { writeBufferMB: null, queryMemoryMB: null, scanMemoryMB: null, writeCacheGB: null, storageQuotaGB: 110 },
      activeSource: 'metrics',
      sampleCount: 3,
      isSamplingRates: false,
    })

    expect(quotaSnap.storage.quotaPct).toBeCloseTo(90.9, 1)
    expect(quotaSnap.storage.quotaLevel).toBe(4) // 90.9% -> L4 High
    expect(quotaSnap.alerts.some((a) => a.moduleId === 'storage')).toBe(true)
  })

  it('enforces alert consistency invariant: any module at level >= 3 surfaces at least one alert', () => {
    const t = createEmptyTelemetry()
    t.catalogKvRemoteP99Ms = 35 // F8 -> L3
    t.indexApplyP99MsByType = { bloom_filter_index: 65 } // D10 -> L4
    t.manifestP99Ms = 70 // D12 -> L3
    t.flowBatchQueryP99Ms = 1500 // FL2 -> L3

    const snap = buildInsightSnapshot({
      telemetry: t,
      info: makeBaseInfo(),
      limits: {
        writeBufferMB: null,
        queryMemoryMB: null,
        scanMemoryMB: null,
        writeCacheGB: null,
        storageQuotaGB: null,
      },
      activeSource: 'metrics',
      sampleCount: 3,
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

  it('degrades gracefully in SQL-only mode without crashing or inventing false rates', () => {
    const snap = buildInsightSnapshot({
      telemetry: createEmptyTelemetry(),
      info: makeBaseInfo(),
      limits: { writeBufferMB: null, queryMemoryMB: null, scanMemoryMB: null, writeCacheGB: null },
      activeSource: 'sql_only',
      sampleCount: 0,
      isSamplingRates: false,
    })

    expect(snap.activeSource).toBe('sql_only')
    expect(snap.ingress.totalWriteRows).toBeNull()
    expect(snap.ingress.totalReadQps).toBeNull()
    expect(snap.control.databases).toBe(3)
    expect(snap.control.tables).toBe(18)
    expect(snap.storage.sstBytes).toBe(80 * 1024 ** 3)
  })

  it('surfaces P0/P1 alerts and L3 breakdowns (FD pressure, OpenDAL latency, L0/L1 SST, WAL, D9, D16 scheduler)', () => {
    const t = createEmptyTelemetry()
    t.openFds = 900
    t.maxFds = 1000 // 90% -> L4 alert
    t.processMemBytes = 1024 * 1024 * 1024 // 1 GB RSS
    t.processVirtualMemBytes = 4 * 1024 * 1024 * 1024 // 4 GB VSZ
    t.cgroupsMemBytes = 2 * 1024 * 1024 * 1024 // 2 GB cgroups
    t.processThreads = 76
    t.threadsAliveByPool = { 'global-worker': 18, 'compact-worker': 10 }
    t.threadsIdleByPool = { 'global-worker': 15, 'compact-worker': 8 }
    t.jemallocAllocatedBytes = 128 * 1024 * 1024
    t.jemallocResidentBytes = 256 * 1024 * 1024
    t.jemallocMappedBytes = 320 * 1024 * 1024
    t.walLogFileCount = 6
    t.walLogEntryCount = 1200
    t.sstFilesByLevel = { '0': 5, '1': 19 }
    t.regionCompactionProgressAvgPct = 78
    t.regionCompactionProgressMinPct = 40
    t.compactionTotalP99Ms = 420
    t.inProgressScans = 3
    t.readSstCountAvg = 2.5
    t.opendalScheme = 's3'
    t.opendalQpsByOp = { read: 10, write: 4 }
    t.opendalP99MsByOp = { read: 900, write: 120 } // read 900ms >= 800ms -> L4 alert
    t.opendalExecutingByOp = { read: 2 }
    t.workloadSchedulerEnabled = true
    t.workloadSchedulerActivePolls = 5
    t.workloadSchedulerQueuedByWorkload = { query: 2 }

    const snap = buildInsightSnapshot({
      telemetry: t,
      info: makeBaseInfo(),
      limits: { writeBufferMB: null, queryMemoryMB: null, scanMemoryMB: null, writeCacheGB: null },
      activeSource: 'metrics',
      sampleCount: 4,
      isSamplingRates: false,
    })

    expect(snap.process.fdPct).toBeCloseTo(90, 1)
    expect(snap.process.rssBytes).toBe(1024 * 1024 * 1024)
    expect(snap.process.jemallocFragRatio).toBeCloseTo(2.0, 1)
    expect(snap.process.osThreads).toBe(76)
    expect(snap.process.runtimePools.map((p) => p.name)).toEqual(['global-worker', 'compact-worker'])
    expect(snap.alerts.some((a) => a.moduleId === 'process_fds')).toBe(true)
    expect(snap.details.host_resources.some((r) => r.label === 'Process RSS')).toBe(true)
    expect(snap.details.process_memory.some((r) => r.label === 'OS Page Cache (Est. Cgroups − RSS)')).toBe(true)
    expect(snap.details.process_heap.some((r) => r.label === 'jemalloc Allocated (Live Objects)')).toBe(true)
    expect(snap.details.process_fds.some((r) => r.label === 'Open File Descriptors')).toBe(true)
    expect(snap.details.host_resources.some((r) => r.label === 'Runtime Pool [global-worker]')).toBe(true)
    expect(snap.details.D16.some((r) => r.label === 'Pool [compact-worker]')).toBe(true)
    expect(snap.datanode.d5.logFileCount).toBe(6)
    expect(snap.datanode.d9.inProgressScans).toBe(3)
    expect(snap.datanode.d9.readSstCountAvg).toBe(2.5)
    expect(snap.datanode.d13.readP99Ms).toBe(900)
    expect(snap.datanode.d13.level).toBe(4)
    expect(snap.alerts.some((a) => a.moduleId === 'D13')).toBe(true)
    expect(snap.storage.l0SstFiles).toBe(5)
    expect(snap.storage.l1SstFiles).toBe(19)
    expect(snap.details.host_resources.some((r) => r.label.includes('jemalloc'))).toBe(true)
    expect(snap.details.D8.some((r) => r.label === 'Compaction Duration P99')).toBe(true)
    expect(snap.details.D16.some((r) => r.label.includes('Scheduler [query]'))).toBe(true)
  })

  it('tracks HTTP 4xx user errors without false L5 criticals, avoids F4 low-volume cache criticals, excludes nested F6 stages, and keeps storage/region totals consistent', () => {
    const t = createEmptyTelemetry()
    t.httpQps = 20
    t.http4xxRate = 3 // client SQL errors -> L3 Elevated, NOT L5 Critical
    t.http5xxRate = 0
    t.serversErrorRate = 0
    t.prwSamplesRate = 400
    t.hasPrwMetrics = true
    t.logsHttpRate = 120
    t.pipelineCacheHitPct = 66.7
    t.pipelineCacheLookupRate = 1.0 // low-volume < 2/s -> informational, must NOT alert L5
    t.queryStageAvgMs = {
      analyze_logicalplan: 0.4,
      create_physicalplan: 1.2,
      execute_plan: 25.0,
      merge_scan_poll: 4.0, // nested inside execute_plan, must NOT double-count
    }
    t.mitoRegionCount = 39 // includes internal metric metadata regions
    t.rowsInRowGroupByType = {
      before_filtering: 1000,
      inverted_index_filtered: 250,
      bloom_filter_index_filtered: 50,
    }
    t.cacheBytesByType = { file: 900 * 1024 * 1024 }
    t.cacheCapacityByType = { file: 1000 * 1024 * 1024 } // 90% -> card-storage-wcache alert

    const info = makeBaseInfo({
      totalRegions: 23,
      leaderRegions: 23,
      totalDiskBytes: 10 * 1024 ** 2, // includes memtable/WAL estimate
      sstBytes: 1 * 1024 ** 2,
      indexBytes: 0,
      manifestBytes: 256 * 1024,
      memtableBytes: 20 * 1024 ** 2,
    })

    const snap = buildInsightSnapshot({
      telemetry: t,
      info,
      limits: { writeBufferMB: null, queryMemoryMB: null, scanMemoryMB: null, writeCacheGB: null },
      activeSource: 'metrics',
      sampleCount: 4,
      isSamplingRates: false,
    })

    // HTTP 4xx surfaces in userErrorRate as L3 (Elevated), not L5 Critical
    expect(snap.ingress.userErrorRate).toBeCloseTo(3, 1)
    expect(snap.ingress.errorLevel).toBe(3)
    expect(snap.frontend.f1.level).toBe(3)

    // Verify Ingress Query P99 >= 600ms pushes a Critical alert targeting card-ingress-read
    const slowT = createEmptyTelemetry()
    slowT.httpQps = 10
    slowT.httpP99Ms = 810
    const slowSnap = buildInsightSnapshot({
      telemetry: slowT,
      info,
      limits: { writeBufferMB: null, queryMemoryMB: null, scanMemoryMB: null, writeCacheGB: null },
      activeSource: 'metrics',
      sampleCount: 4,
      isSamplingRates: false,
    })
    expect(slowSnap.ingress.level).toBe(5)
    expect(slowSnap.alerts.some((a) => a.cardId === 'card-ingress-read' && a.level === 5)).toBe(true)

    // Direct PRW mode lights up F3 as Healthy with samplesRate
    expect(snap.frontend.f3.level).toBe(2)
    expect(snap.frontend.f3.samplesRate).toBe(400)

    // Low-volume F4 pipeline cache miss does NOT escalate to L5 Critical
    expect(snap.frontend.f4.level).toBeLessThan(3)

    // F6 totalAvgMs excludes nested merge_scan_poll (0.4 + 1.2 + 25.0 = 26.6ms)
    expect(snap.frontend.f6.totalAvgMs).toBeCloseTo(26.6, 1)
    expect(snap.details.F6.some((r) => r.label.includes('merge_scan_poll'))).toBe(true)

    // Control plane regions aligns with region_statistics (23), while D2 shows internal Mito count (39)
    expect(snap.control.regions).toBe(23)
    expect(snap.datanode.d2.mitoRegions).toBe(39)

    // D9/D10 compute row-level index filtering from *_index_filtered labels
    expect(snap.details.D9.some((r) => r.label.includes('Row-Group Rows') && r.value.includes('30.0%'))).toBe(true)
    expect(snap.datanode.d10.pruneContrib.inverted).toBeCloseTo(83.3, 0)
    expect(snap.datanode.d10.pruneContrib.bloom).toBeCloseTo(16.7, 0)

    // Storage total uses persisted files (1.25 MB) so SST share is 80%, not 10%
    expect(snap.storage.sstSharePct).toBeCloseTo(80, 1)
    expect(snap.alerts.some((a) => a.cardId === 'card-storage-wcache' && a.moduleId === 'storage_wcache')).toBe(true)
    expect(snap.details.ingress_read.some((r) => r.label === 'Total Query Rate')).toBe(true)
    expect(snap.details.ingress_error.some((r) => r.label === 'User Error Rate (Total)')).toBe(true)
    expect(snap.details.storage_wcache.some((r) => r.label === 'Local Write Cache Used')).toBe(true)
  })

  it('guards F8 Meta Cache against low-volume cold-start false alerts while alerting under real load', () => {
    const info = makeBaseInfo()
    const cold = createEmptyTelemetry()
    cold.metaCacheHitPct = 19
    cold.metaCacheLookupRate = 1.2
    const coldSnap = buildInsightSnapshot({
      telemetry: cold,
      info,
      limits: { writeBufferMB: null, queryMemoryMB: null, scanMemoryMB: null, writeCacheGB: null },
      activeSource: 'metrics',
      sampleCount: 3,
      isSamplingRates: false,
    })
    expect(coldSnap.frontend.f8.level).toBeLessThan(3)
    expect(coldSnap.alerts.some((a) => a.cardId === 'card-F8')).toBe(false)

    const busy = createEmptyTelemetry()
    busy.metaCacheHitPct = 19
    busy.metaCacheLookupRate = 18
    const busySnap = buildInsightSnapshot({
      telemetry: busy,
      info,
      limits: { writeBufferMB: null, queryMemoryMB: null, scanMemoryMB: null, writeCacheGB: null },
      activeSource: 'metrics',
      sampleCount: 3,
      isSamplingRates: false,
    })
    expect(busySnap.frontend.f8.level).toBe(4)
    expect(busySnap.alerts.some((a) => a.cardId === 'card-F8' && a.level === 4)).toBe(true)
  })

  it('pushes top-bar Locate alerts for process CPU, Memory, Open FDs, and Idle Threads exhaustion', () => {
    const info = makeBaseInfo({
      cpuUsedMillicores: 3600,
      cpuTotalMillicores: 4000, // 90% -> L4
      memUsedBytes: 920 * 1024 ** 2,
      memTotalBytes: 1000 * 1024 ** 2, // 92% -> L4/L5
    })
    const t = createEmptyTelemetry()
    t.openFds = 240
    t.maxFds = 256 // 93.75% -> L4/L5
    t.threadsAlive = 32
    t.threadsIdle = 2 // 6.25% -> L5
    const snap = buildInsightSnapshot({
      telemetry: t,
      info,
      limits: { writeBufferMB: null, queryMemoryMB: null, scanMemoryMB: null, writeCacheGB: null },
      activeSource: 'metrics',
      sampleCount: 3,
      isSamplingRates: false,
    })
    expect(snap.alerts.some((a) => a.cardId === 'process-cpu' && a.level >= 4)).toBe(true)
    expect(snap.alerts.some((a) => a.cardId === 'process-mem' && a.level >= 4)).toBe(true)
    expect(snap.alerts.some((a) => a.cardId === 'process-fds' && a.level >= 4)).toBe(true)
    expect(snap.alerts.some((a) => a.cardId === 'process-threads' && a.level === 5)).toBe(true)
  })
})
