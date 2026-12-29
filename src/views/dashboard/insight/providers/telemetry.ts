/**
 * Canonical intermediate telemetry bag emitted by DirectMetricsProvider (`/metrics`).
 */
export interface TelemetryMetrics {
  /** Fallback Linux process CPU % when cluster_info lacks cpu columns */
  processCpuPct: number | null
  cpuLimitMillicores: number | null
  processMemBytes: number | null
  processVirtualMemBytes: number | null
  processMemLimitBytes: number | null
  cgroupsMemBytes: number | null
  openFds: number | null
  maxFds: number | null
  processThreads: number | null
  processStartTimeSecs: number | null
  jemallocAllocatedBytes: number | null
  jemallocActiveBytes: number | null
  jemallocResidentBytes: number | null
  jemallocMappedBytes: number | null
  jemallocRetainedBytes: number | null
  jemallocMetadataBytes: number | null
  threadsAlive: number | null
  threadsIdle: number | null
  threadsAliveByPool: Record<string, number>
  threadsIdleByPool: Record<string, number>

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
  http4xxRate: number | null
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
  pipelineCacheLookupRate: number | null
  otlpAuxCacheHitPct: number | null
  metaCacheHitPct: number | null
  metaCacheLookupRate: number | null
  catalogKvRemoteP99Ms: number | null

  // F5 Operator
  bulkBytesRate: number | null
  bulkRowsRate: number | null
  autoDdlRate: number | null
  deleteRowsRate: number | null
  flowMirrorRate: number | null
  flowMirrorPendingRows: number | null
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
  walLogFileCount: number | null
  walLogEntryCount: number | null
  walMemUsageBytes: number | null
  walUnpersistedBytes: number | null
  walStalledAppendsRate: number | null
  walRejectedAppendsRate: number | null
  walFailing: boolean

  // D6 Memtable / Write Buffer
  writeBufferBytes: number | null
  activeSeries: number | null
  fieldBuilders: number | null

  // D7 Flush & D8 Compaction
  flushInflight: number | null
  flushBytesRate: number | null
  flushFilesRate: number | null
  flushP99Ms: number | null
  flushFailureRate: number | null
  flushRequestsByReason: Record<string, number>
  compactionInflight: number | null
  compactionReadyUnits: number | null
  compactionAdmittedUnits: number | null
  compactionMemInUseBytes: number | null
  compactionMemLimitBytes: number | null
  compactionTotalP99Ms: number | null
  compactionAdmissionWaitP99Ms: number | null
  compactionMemWaitP99Ms: number | null
  compactionStageAvgMs: Record<string, number>
  compactionFailureRate: number | null
  compactionMemRejectedRate: number | null
  compactionInputBytesRate: number | null
  compactionOutputBytesRate: number | null
  sstFilesByLevel: Record<string, number>
  regionCompactionProgressAvgPct: number | null
  regionCompactionProgressMinPct: number | null

  // D9 Scan & D10 Index
  readStageAvgMs: Record<string, number>
  readRowsRate: number | null
  inProgressScans: number | null
  readSstCountAvg: number | null
  readSstCountP99: number | null
  rowGroupsByType: Record<string, number>
  rowsInRowGroupByType: Record<string, number>
  mergeFilterRowsByType: Record<string, number>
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
  cacheEvictionByType: Record<string, number>
  cacheSizeEvictionByType: Record<string, number>
  totalCacheBytes: number | null

  // D12 Manifest, D13 OpenDAL, D14 GC, D16 Scheduler
  manifestP99Ms: number | null
  opendalScheme: string
  opendalQpsByOp: Record<string, number>
  opendalBytesByOp: Record<string, number>
  opendalP99MsByOp: Record<string, number>
  opendalTtfbP99MsByOp: Record<string, number>
  opendalExecutingByOp: Record<string, number>
  opendalErrorRate: number | null
  gcRunsRate: number | null
  gcDeletedFilesRate: number | null
  gcErrorRate: number | null
  gcRefFileCount: number | null
  gcDurationP99Ms: number | null
  workloadSchedulerEnabled: boolean
  workloadSchedulerActivePolls: number | null
  workloadSchedulerQueuedByWorkload: Record<string, number>
  workloadSchedulerWaitMsRateByWorkload: Record<string, number>

  // Flownode
  flowTaskCount: number | null
  flowDirtyWindows: number | null
  flowBatchQueryP99Ms: number | null
  flowQueryWindowAvgSecs: number | null
  flowStalledWindowAvgSecs: number | null
  flowSlowQueryP99Ms: number | null
  flowInRowsRate: number | null
  flowOutRowsRate: number | null
  flowErrorRate: number | null
}

export function createEmptyTelemetry(): TelemetryMetrics {
  return {
    processCpuPct: null,
    cpuLimitMillicores: null,
    processMemBytes: null,
    processVirtualMemBytes: null,
    processMemLimitBytes: null,
    cgroupsMemBytes: null,
    openFds: null,
    maxFds: null,
    processThreads: null,
    processStartTimeSecs: null,
    jemallocAllocatedBytes: null,
    jemallocActiveBytes: null,
    jemallocResidentBytes: null,
    jemallocMappedBytes: null,
    jemallocRetainedBytes: null,
    jemallocMetadataBytes: null,
    threadsAlive: null,
    threadsIdle: null,
    threadsAliveByPool: {},
    threadsIdleByPool: {},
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
    http4xxRate: null,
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
    pipelineCacheLookupRate: null,
    otlpAuxCacheHitPct: null,
    metaCacheHitPct: null,
    metaCacheLookupRate: null,
    catalogKvRemoteP99Ms: null,
    bulkBytesRate: null,
    bulkRowsRate: null,
    autoDdlRate: null,
    deleteRowsRate: null,
    flowMirrorRate: null,
    flowMirrorPendingRows: null,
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
    walLogFileCount: null,
    walLogEntryCount: null,
    walMemUsageBytes: null,
    walUnpersistedBytes: null,
    walStalledAppendsRate: null,
    walRejectedAppendsRate: null,
    walFailing: false,
    writeBufferBytes: null,
    activeSeries: null,
    fieldBuilders: null,
    flushInflight: null,
    flushBytesRate: null,
    flushFilesRate: null,
    flushP99Ms: null,
    flushFailureRate: null,
    flushRequestsByReason: {},
    compactionInflight: null,
    compactionReadyUnits: null,
    compactionAdmittedUnits: null,
    compactionMemInUseBytes: null,
    compactionMemLimitBytes: null,
    compactionTotalP99Ms: null,
    compactionAdmissionWaitP99Ms: null,
    compactionMemWaitP99Ms: null,
    compactionStageAvgMs: {},
    compactionFailureRate: null,
    compactionMemRejectedRate: null,
    compactionInputBytesRate: null,
    compactionOutputBytesRate: null,
    sstFilesByLevel: {},
    regionCompactionProgressAvgPct: null,
    regionCompactionProgressMinPct: null,
    readStageAvgMs: {},
    readRowsRate: null,
    inProgressScans: null,
    readSstCountAvg: null,
    readSstCountP99: null,
    rowGroupsByType: {},
    rowsInRowGroupByType: {},
    mergeFilterRowsByType: {},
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
    cacheEvictionByType: {},
    cacheSizeEvictionByType: {},
    totalCacheBytes: null,
    manifestP99Ms: null,
    opendalScheme: '',
    opendalQpsByOp: {},
    opendalBytesByOp: {},
    opendalP99MsByOp: {},
    opendalTtfbP99MsByOp: {},
    opendalExecutingByOp: {},
    opendalErrorRate: null,
    gcRunsRate: null,
    gcDeletedFilesRate: null,
    gcErrorRate: null,
    gcRefFileCount: null,
    gcDurationP99Ms: null,
    workloadSchedulerEnabled: false,
    workloadSchedulerActivePolls: null,
    workloadSchedulerQueuedByWorkload: {},
    workloadSchedulerWaitMsRateByWorkload: {},
    flowTaskCount: null,
    flowDirtyWindows: null,
    flowBatchQueryP99Ms: null,
    flowQueryWindowAvgSecs: null,
    flowStalledWindowAvgSecs: null,
    flowSlowQueryP99Ms: null,
    flowInRowsRate: null,
    flowOutRowsRate: null,
    flowErrorRate: null,
  }
}
