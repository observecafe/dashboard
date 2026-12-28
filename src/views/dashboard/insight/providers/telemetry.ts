/**
 * Canonical intermediate telemetry bag emitted identically by both
 * DirectMetricsProvider (`/metrics`) and PromQLProvider.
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

  // Cluster: Per-node telemetry keyed by Prometheus instance (or pod when instance absent)
  perNodePromSelector: Record<string, string>
  perNodePodByKey: Record<string, string>
  perNodeSampleTsSec: Record<string, number>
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
    perNodePodByKey: {},
    perNodeSampleTsSec: {},
    perNodeWriteBufferBytes: {},
    perNodeStalling: {},
    perNodeReqMemPct: {},
    perNodeErrorRate: {},
    perNodeMaxWorkerWaitMs: {},
  }
}
