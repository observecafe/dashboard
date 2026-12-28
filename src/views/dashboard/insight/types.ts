export type WatermarkLevel = 0 | 1 | 2 | 3 | 4 | 5

export type DeployMode = 'standalone' | 'cluster'

export type NodeRole = 'STANDALONE' | 'FRONTEND' | 'DATANODE' | 'METASRV' | 'FLOWNODE'

export type NodeLifecycle = 'online' | 'suspect' | 'retired'

export type DataSourceMode = 'auto' | 'metrics' | 'promql'

export type ActiveSourceKind = 'metrics' | 'promql' | 'sql_only'

export interface ClusterScope {
  pinnedFrontend: string | null
  pinnedDatanode: string | null
  pinnedMetasrv: string | null
}

export interface ClusterNodeSummary {
  id: string
  peerId: number | null
  role: NodeRole
  hostname: string
  addr: string
  /** Matched Prometheus label selector value (`instance` or `pod`) used when pinning */
  promMatch: string
  /** Lifecycle classification separating active nodes from stale/retired rolling-upgrade remnants */
  lifecycle: NodeLifecycle
  version: string
  uptime: string
  activeTime: string
  isLeader: boolean
  cpuPct: number | null
  memUsedBytes: number | null
  memTotalBytes: number | null
  memPct: number | null
  leaderRegions: number | null
  followerRegions: number | null
  workloads: string[]
  writeBufferBytes: number | null
  writeBufferPct: number | null
  reqMemPct: number | null
  stallingCount: number
  errorRate: number | null
  level: WatermarkLevel
  worstReason: string
}

export interface RoleHotspotSummary {
  worstNodeId: string | null
  worstLevel: WatermarkLevel
  worstReason: string
  avgCpuPct: number | null
  maxCpuPct: number | null
  avgMemPct: number | null
  maxMemPct: number | null
  affectedNodes: number
}

export interface MetasrvData {
  level: WatermarkLevel
  leaderName: string
  onlineNodes: number
  totalNodes: number
  m1: {
    leaderName: string
    frontendCount: number
    datanodeCount: number
    metasrvCount: number
    flownodeCount: number
    level: WatermarkLevel
  }
  m2: {
    heartbeatConnections: number | null
    heartbeatRecvRate: number | null
    heartbeatDroppedRate: number | null
    handlerP99Ms: number | null
    level: WatermarkLevel
  }
  m3: {
    inactiveRegions: number | null
    migrationRate: number | null
    migrationFailRate: number | null
    level: WatermarkLevel
  }
  m4: {
    kvCacheHitPct: number | null
    leaderCacheLoadP99Ms: number | null
    level: WatermarkLevel
  }
  m5: {
    activeProcedures: number | null
    gcCandidateRegions: number | null
    gcFailedRate: number | null
    balancerActionsRate: number | null
    level: WatermarkLevel
  }
}

export interface RemoteCompactorData {
  visible: boolean
  runningJobs: number | null
  maxJobs: number | null
  queuedJobs: number | null
  utilizationPct: number | null
  l0InputBytesRate: number | null
  level: WatermarkLevel
}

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
}

export interface TrendPoint {
  ts: number
  value: number
}

export interface ProcessResources {
  hostname: string
  addr: string
  version: string
  gitCommit: string
  uptime: string
  cpuPct: number | null
  cpuUsedMillicores: number | null
  cpuTotalMillicores: number | null
  memUsedBytes: number | null
  memTotalBytes: number | null
  memPct: number | null
  threadsAlive: number | null
  threadsIdle: number | null
  threadsIdlePct: number | null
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
  /** Cluster-only: gRPC Region Router */
  f9: {
    putQps: number | null
    bulkQps: number | null
    queryQps: number | null
    p99Ms: number | null
    level: WatermarkLevel
  }
  /** Cluster-only: Frontend heartbeat to Metasrv */
  f10: {
    sendRate: number | null
    recvFailRate: number | null
    level: WatermarkLevel
  }
  hotspot: RoleHotspotSummary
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
    writeQps: number | null
    writeBytesRate: number | null
    listQps: number | null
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
  /** Cluster-only: Region lease heartbeat health */
  d15: {
    lastLeaseElapsedSec: number | null
    leaderLeases: number | null
    followerLeases: number | null
    expiredRegions: number | null
    level: WatermarkLevel
  }
  hotspot: RoleHotspotSummary
}

export interface StorageData {
  scheme: string
  backendLabel: string
  totalDiskBytes: number | null
  objectBytes: number | null
  sstBytes: number | null
  sstNum: number | null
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
  metricsDb: string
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
  /** Multi-node cluster state (populated in cluster mode; empty/inactive in standalone) */
  cluster: {
    nodes: ClusterNodeSummary[]
    retiredNodes: ClusterNodeSummary[]
    frontends: ClusterNodeSummary[]
    datanodes: ClusterNodeSummary[]
    metasrvs: ClusterNodeSummary[]
    flownodes: ClusterNodeSummary[]
    /** Distinct GreptimeDB versions observed across active nodes (length > 1 during rolling upgrade) */
    versions: string[]
    scope: ClusterScope
    metasrv: MetasrvData
    remoteCompactor: RemoteCompactorData
  }
}

export interface InsightLimits {
  writeBufferMB: number | null
  queryMemoryMB: number | null
  scanMemoryMB: number | null
  writeCacheGB: number | null
  storageQuotaGB?: number | null
}

export interface InsightSettings {
  sourceMode: DataSourceMode
  metricsDb: string
  refreshIntervalMs: number
  limits: InsightLimits
}
