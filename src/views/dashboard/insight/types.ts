export type WatermarkLevel = 0 | 1 | 2 | 3 | 4 | 5

export type DeployMode = 'standalone' | 'cluster'

export type ActiveSourceKind = 'metrics' | 'sql_only'

export interface MetricValue {
  /** Raw numeric value, null when unavailable / unsupported in current GreptimeDB version */
  value: number | null
  /** True when the underlying metric does not exist in this GreptimeDB version or config */
  unsupported?: boolean
  /** True while waiting for second sample to compute rate delta */
  sampling?: boolean
}

export interface StageSegment {
  stage: string
  label: string
  avgMs: number
  color: string
}

export interface ProtocolPillData {
  key: string
  name: string
  qps: number | null
  p99Ms: number | null
  connections?: number | null
  level: WatermarkLevel
  unsupported?: boolean
}

export interface WorkerCell {
  worker: string
  waitP99Ms: number | null
  waitAvgMs: number | null
  regions: number | null
  inflightBatches: number | null
  stalling: boolean
  level: WatermarkLevel
}

export interface CacheRow {
  type: string
  label: string
  hitRatePct: number | null
  bytes: number | null
  capacityBytes: number | null
  level: WatermarkLevel
}

export interface BgTaskItem {
  id: string
  name: string
  subLabel: string
  inflight: number | null
  active: boolean
  level: WatermarkLevel
  unsupported?: boolean
}

export interface PipeState {
  id: string
  rate: number | null
  displayText: string
  direction: 'forward' | 'reverse'
  channel: 'write' | 'read'
  level: WatermarkLevel
  sampling?: boolean
}

export interface AlertItem {
  id: string
  cardId: string
  moduleId: string
  level: WatermarkLevel
  label: string
}

export interface DetailMetricRow {
  label: string
  value: string
  level?: WatermarkLevel
  href?: string
}

export interface TrendPoint {
  ts: number
  value: number
}

export interface RuntimeThreadPool {
  name: string
  idle: number
  alive: number
  idlePct: number
}

export interface ProcessResources {
  hostname: string
  addr: string
  version: string
  gitCommit: string
  uptime: string
  startTimeMs: number | null
  cpuPct: number | null
  cpuUsedMillicores: number | null
  cpuTotalMillicores: number | null
  memUsedBytes: number | null
  memTotalBytes: number | null
  memPct: number | null
  rssBytes: number | null
  virtualMemBytes: number | null
  cgroupsMemBytes: number | null
  jemallocAllocatedBytes: number | null
  jemallocResidentBytes: number | null
  jemallocFragRatio: number | null
  osThreads: number | null
  threadsAlive: number | null
  threadsIdle: number | null
  threadsIdlePct: number | null
  runtimePools: RuntimeThreadPool[]
  openFds: number | null
  maxFds: number | null
  fdPct: number | null
}

export interface LocalControlSummary {
  databases: number | null
  tables: number | null
  regions: number | null
  totalRows: number | null
  activeProcedures: number | null
  flowsCount: number | null
  walEngine: string
  metadataEngine: string
}

export interface IngressData {
  totalWriteRows: number | null
  prwSamples: number | null
  otlpRows: number | null
  logsDocs: number | null
  grpcInfluxRows: number | null
  totalReadQps: number | null
  queryP99Ms: number | null
  userErrorRate: number | null
  mysqlConns: number | null
  pgConns: number | null
  level: WatermarkLevel
  errorLevel: WatermarkLevel
}

export interface FrontendData {
  level: WatermarkLevel
  f1: {
    protocols: ProtocolPillData[]
    errorRate: number | null
    level: WatermarkLevel
  }
  f2: {
    reqMemInUseBytes: number | null
    reqMemLimitBytes: number | null
    reqMemPct: number | null
    reqMemRejectedRate: number | null
    activeQueries: number | null
    longestQueryMs: number | null
    authFailureRate: number | null
    level: WatermarkLevel
  }
  f3: {
    samplesRate?: number | null
    pendingRows: number | null
    pendingBatches: number | null
    pendingWorkers: number | null
    flushP99Ms: number | null
    droppedRowsRate: number | null
    flushFailuresRate: number | null
    level: WatermarkLevel
    unsupported: boolean
  }
  f4: {
    logsIngestRate: number | null
    pipelineCacheHitPct: number | null
    level: WatermarkLevel
    unsupported: boolean
  }
  f5: {
    ingestRowsRate: number | null
    bulkBytesRate: number | null
    bulkRowsRate: number | null
    autoDdlRate: number | null
    deleteRowsRate: number | null
    flowMirrorRate: number | null
    flowMirrorDroppedRate: number | null
    level: WatermarkLevel
  }
  f6: {
    stages: StageSegment[]
    totalAvgMs: number | null
    queryMemUsageBytes: number | null
    queryMemPct: number | null
    queryMemRejectedRate: number | null
    level: WatermarkLevel
  }
  f7: {
    mergeScanRegions: number | null
    mergeScanErrorsRate: number | null
    pushdownFallbackErrorsRate: number | null
    dynFilterRate: number | null
    level: WatermarkLevel
  }
  f8: {
    catalogKvRemoteP99Ms: number | null
    pipelineHitPct: number | null
    otlpAuxHitPct: number | null
    level: WatermarkLevel
  }
}

export interface DatanodeData {
  level: WatermarkLevel
  leaderRegions: number | null
  followerRegions: number | null
  d1: {
    putQps: number | null
    putP99Ms: number | null
    bulkQps: number | null
    queryQps: number | null
    queryP99Ms: number | null
    failRate: number | null
    level: WatermarkLevel
  }
  d2: {
    metricLogicalRegions: number | null
    metricPhysicalRegions: number | null
    mitoRegions: number | null
    forbiddenRate: number | null
    level: WatermarkLevel
  }
  d3: {
    workers: WorkerCell[]
    maxWaitP99Ms: number | null
    totalInflightBatches: number | null
    stallingCount: number
    level: WatermarkLevel
  }
  d4: {
    stages: StageSegment[]
    totalAvgMs: number | null
    writeRowsRate: number | null
    writeStallCount: number
    writeRejectRate: number | null
    level: WatermarkLevel
  }
  d5: {
    engine: string
    writeBytesRate: number | null
    syncP99Ms: number | null
    logFileCount: number | null
    unpersistedBytes: number | null
    failing: boolean
    level: WatermarkLevel
  }
  d6: {
    writeBufferBytes: number | null
    writeBufferLimitBytes: number | null
    writeBufferPct: number | null
    activeSeries: number | null
    fieldBuilders: number | null
    memtableBytes: number | null
    level: WatermarkLevel
  }
  d9: {
    stages: StageSegment[]
    totalAvgMs: number | null
    pruneRatePct: number | null
    readRowsRate: number | null
    inProgressScans: number | null
    readSstCountAvg: number | null
    scanMemBytes: number | null
    scanMemPct: number | null
    scanRejectedRate: number | null
    scanExhaustedRate: number | null
    level: WatermarkLevel
  }
  d10: {
    invertedP99Ms: number | null
    bloomP99Ms: number | null
    fulltextP99Ms: number | null
    createRowsRate: number | null
    cleanupFailuresRate: number | null
    pruneContrib: {
      minmax: number
      inverted: number
      bloom: number
      fulltext: number
    }
    level: WatermarkLevel
  }
  d11: {
    caches: CacheRow[]
    level: WatermarkLevel
  }
  d13: {
    scheme: string
    readQps: number | null
    readBytesRate: number | null
    readP99Ms: number | null
    writeQps: number | null
    writeBytesRate: number | null
    writeP99Ms: number | null
    listQps: number | null
    inFlightOps: number | null
    errorRate: number | null
    level: WatermarkLevel
  }
  bgTasks: BgTaskItem[]
  flushBytesRate: number | null
  flushInflight: number | null
  compactionInflight: number | null
  compactionMemInUseBytes: number | null
  compactionMemLimitBytes: number | null
  compactionMemPct: number | null
}

export interface StorageData {
  scheme: string
  backendLabel: string
  totalDiskBytes: number | null
  objectBytes: number | null
  sstBytes: number | null
  sstNum: number | null
  l0SstFiles: number | null
  l1SstFiles: number | null
  compactionProgressAvgPct: number | null
  sstSharePct: number | null
  indexBytes: number | null
  indexSharePct: number | null
  manifestBytes: number | null
  memtableBytes: number | null
  quotaBytes: number | null
  quotaPct: number | null
  quotaLevel: WatermarkLevel
  writeCacheBytes: number | null
  writeCacheLimitBytes: number | null
  writeCachePct: number | null
  writeCacheLevel: WatermarkLevel
}

export interface FlownodeData {
  activeFlows: number | null
  dirtyWindows: number | null
  batchQueryP99Ms: number | null
  inRowsRate: number | null
  outRowsRate: number | null
  errorRate: number | null
  level: WatermarkLevel
}

export interface InsightSnapshot {
  timestamp: number
  deployMode: DeployMode
  nodeCount: number
  activeSource: ActiveSourceKind
  sampleCount: number
  isSamplingRates: boolean
  process: ProcessResources
  control: LocalControlSummary
  ingress: IngressData
  frontend: FrontendData
  datanode: DatanodeData
  storage: StorageData
  flownode: FlownodeData
  pipes: {
    p1WriteIn: PipeState
    p2QueryIn: PipeState
    p3FeToDnWrite: PipeState
    p4FeToDnRead: PipeState
    p5DnToStorageWrite: PipeState
    p6StorageToDnRead: PipeState
  }
  alerts: AlertItem[]
  /** Extra detail rows per module id (for L3 Drawer) */
  details: Record<string, DetailMetricRow[]>
  /** Running queries from process_list */
  runningQueries: Array<{ id: string; query: string; elapsedMs: number; client: string }>
  /** Compaction tasks from information_schema.compaction_tasks */
  compactionTasksCount: number | null
}

export interface InsightLimits {
  writeBufferMB: number | null
  queryMemoryMB: number | null
  scanMemoryMB: number | null
  writeCacheGB: number | null
  storageQuotaGB?: number | null
}

export interface InsightSettings {
  refreshIntervalMs: number
  limits: InsightLimits
}
