import axios from 'axios'
import type { InsightLimits, TrendPoint } from '../types'
import { MODULE_SPECS } from '../spec/modules'
import { MetricsRingBuffer, parsePrometheusText } from './prom-text-parser'
import { createEmptyTelemetry, type TelemetryMetrics } from './snapshot-builder'

function secToMs(val: number | null): number | null {
  return val !== null && Number.isFinite(val) ? val * 1000 : null
}

function mapSecToMs(map: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {}
  Object.keys(map).forEach((k) => {
    out[k] = map[k] * 1000
  })
  return out
}

function parseHumanSizeToMB(raw: string): number | null {
  const match = raw.trim().match(/^(\d+(?:\.\d+)?)\s*(B|KB|KiB|MB|MiB|GB|GiB|TB|TiB)?$/i)
  if (!match) return null
  const num = Number(match[1])
  if (!Number.isFinite(num)) return null
  const unit = (match[2] || 'B').toUpperCase()
  if (unit === 'B') return Math.round(num / (1024 * 1024))
  if (unit === 'KB' || unit === 'KIB') return Math.round(num / 1024)
  if (unit === 'MB' || unit === 'MIB') return Math.round(num)
  if (unit === 'GB' || unit === 'GIB') return Math.round(num * 1024)
  if (unit === 'TB' || unit === 'TIB') return Math.round(num * 1024 * 1024)
  return null
}

export class DirectMetricsProvider {
  private readonly buffer = new MetricsRingBuffer(60)

  private available: boolean | null = null

  reset(): void {
    this.buffer.clear()
    this.available = null
  }

  get sampleCount(): number {
    return this.buffer.length
  }

  get isAvailable(): boolean | null {
    return this.available
  }

  /** Fetch one `/metrics` snapshot and push into ring buffer. Returns false if endpoint unreachable/404. */
  async sample(): Promise<boolean> {
    try {
      const res: unknown = await axios.get('/metrics', {
        suppressErrorToast: true,
        responseType: 'text',
        timeout: 8000,
      })
      const text =
        typeof res === 'string'
          ? res
          : typeof (res as { data?: unknown })?.data === 'string'
          ? (res as { data: string }).data
          : ''
      if (!text || text.trimStart().startsWith('<')) {
        // Guard against SPA HTML fallback returning index.html on 404
        this.available = false
        return false
      }
      this.buffer.push(parsePrometheusText(text, Date.now()))
      this.available = true
      return true
    } catch {
      this.available = false
      return false
    }
  }

  /** Extract full TelemetryMetrics from the ring buffer using candidate fallback chains. */
  extractTelemetry(): TelemetryMetrics {
    const b = this.buffer
    const t = createEmptyTelemetry()
    if (!b.latest) return t

    // Process CPU / Mem fallback (Linux only)
    const cpuCoresRate = b.getCounterRate('process_cpu_seconds_total')
    const cpuLimitMilli = b.getGaugeSum('greptime_cpu_limit_in_millicores')
    if (cpuCoresRate !== null && cpuLimitMilli && cpuLimitMilli > 0) {
      t.processCpuPct = Math.min(100, ((cpuCoresRate * 1000) / cpuLimitMilli) * 100)
    } else if (cpuCoresRate !== null) {
      t.processCpuPct = Math.min(100, cpuCoresRate * 100)
    }
    t.processMemBytes = b.getGaugeSum('process_resident_memory_bytes')
    t.processMemLimitBytes = b.getGaugeSum('greptime_memory_limit_in_bytes')
    t.threadsAlive = b.getGaugeSum('greptime_runtime_threads_alive')
    t.threadsIdle = b.getGaugeSum('greptime_runtime_threads_idle')

    // Ingress & F1
    t.ingestRowsRate = b.getCounterRate('greptime_table_operator_ingest_rows')
    t.prwSamplesRate = b.getCounterRate('greptime_servers_prometheus_remote_write_samples')
    t.otlpMetricsRate = b.getCounterRate('greptime_frontend_otlp_metrics_rows')
    t.otlpLogsRate = b.getCounterRate('greptime_frontend_otlp_logs_rows')
    t.otlpTracesRate = b.getCounterRate('greptime_frontend_otlp_traces_rows')
    t.logsHttpRate = b.getCounterRate('greptime_servers_http_logs_ingestion_counter')
    t.lokiLogsRate = b.getCounterRate('greptime_servers_loki_logs_ingestion_counter')
    t.esDocsRate = b.getCounterRate('greptime_servers_elasticsearch_logs_docs_count')
    t.influxWriteQps = b.getCounterRate('greptime_servers_http_influxdb_write_elapsed_count')

    const nonHealthPath = { path: /^(?!\/(health|metrics|config)$).*$/ }
    t.httpQps = b.getCounterRate('greptime_servers_http_requests_elapsed_count', nonHealthPath)
    t.httpP99Ms = secToMs(b.getHistogramQuantile('greptime_servers_http_requests_elapsed', 0.99, nonHealthPath))
    t.http5xxRate = b.getCounterRate('greptime_servers_http_requests_elapsed_count', {
      path: /^(?!\/(health|metrics|config)$).*$/,
      code: /^5\d\d$/,
    })

    t.grpcQps = b.getCounterRate('greptime_servers_grpc_requests_elapsed_count')
    t.grpcP99Ms = secToMs(b.getHistogramQuantile('greptime_servers_grpc_requests_elapsed', 0.99))
    t.mysqlQps = b.getCounterRate('greptime_servers_mysql_query_elapsed_count')
    t.mysqlP99Ms = secToMs(b.getHistogramQuantile('greptime_servers_mysql_query_elapsed', 0.99))
    t.mysqlConns = b.getGaugeSum('greptime_servers_mysql_connection_count')
    t.pgQps = b.getCounterRate('greptime_servers_postgres_query_elapsed_count')
    t.pgP99Ms = secToMs(b.getHistogramQuantile('greptime_servers_postgres_query_elapsed', 0.99))
    t.pgConns = b.getGaugeSum('greptime_servers_postgres_connection_count')
    t.httpSqlQps = b.getCounterRate('greptime_servers_http_sql_elapsed_count')
    t.promqlQps = b.getCounterRate([
      'greptime_servers_http_prometheus_promql_elapsed_count',
      'greptime_servers_http_promql_elapsed_count',
    ])
    t.grpcQueryQps = b.getCounterRate('greptime_frontend_grpc_handle_query_elapsed_count')
    t.serversErrorRate = b.getCounterRate('greptime_servers_error')

    // F2 Admission
    t.reqMemInUseBytes = b.getGaugeSum('greptime_servers_request_memory_in_use_bytes')
    const rawReqLim = b.getGaugeSum('greptime_servers_request_memory_limit_bytes')
    t.reqMemLimitBytes = rawReqLim !== null && rawReqLim > 0 ? rawReqLim : null
    t.reqMemRejectedRate = b.getCounterRate('greptime_servers_request_memory_rejected_total')
    t.processListGauge = b.getGaugeSum('greptime_process_list_count')
    t.authFailureRate = b.getCounterRate('greptime_servers_auth_failure_count')

    // F3 PRW Batcher
    t.hasPrwMetrics = b.hasAnyMetric([
      'greptime_prom_store_pending_rows',
      'greptime_prom_store_flush_total',
      'greptime_servers_prometheus_remote_write_samples',
    ])
    t.prwPendingRows = b.getGaugeSum('greptime_prom_store_pending_rows')
    t.prwPendingBatches = b.getGaugeSum('greptime_prom_store_pending_batches')
    t.prwPendingWorkers = b.getGaugeSum('greptime_prom_store_pending_workers')
    t.prwFlushP99Ms = secToMs(b.getHistogramQuantile('greptime_prom_store_flush_elapsed', 0.99))
    t.prwDroppedRowsRate = b.getCounterRate('greptime_pending_rows_flush_dropped_rows')
    t.prwFlushFailuresRate = b.getCounterRate('greptime_pending_rows_flush_failures')

    // F4 Pipeline & F8 Frontend Caches
    const feHits = b.getCounterRateByLabel('greptime_frontend_cache_hit', 'type')
    const feMiss = b.getCounterRateByLabel('greptime_frontend_cache_miss', 'type')
    const pipeHit = (feHits.pipeline ?? 0) + (feHits.pipeline_original ?? 0)
    const pipeMiss = (feMiss.pipeline ?? 0) + (feMiss.pipeline_original ?? 0)
    if (pipeHit + pipeMiss > 0) {
      t.pipelineCacheHitPct = (pipeHit / (pipeHit + pipeMiss)) * 100
    }
    const otlpHit = feHits.otlp_trace_aux ?? 0
    const otlpMiss = feMiss.otlp_trace_aux ?? 0
    if (otlpHit + otlpMiss > 0) {
      t.otlpAuxCacheHitPct = (otlpHit / (otlpHit + otlpMiss)) * 100
    }
    t.catalogKvRemoteP99Ms = secToMs(
      b.getHistogramQuantile('greptime_catalog_kv_get_remote', 0.99) ??
        b.getHistogramQuantile('greptime_meta_cache_container_load_cache', 0.99)
    )
    const metaCacheGet = b.getCounterRate('greptime_meta_cache_container_cache_get')
    const metaCacheMiss = b.getCounterRate('greptime_meta_cache_container_cache_miss')
    if (metaCacheGet && metaCacheGet > 0) {
      t.metaCacheHitPct = Math.max(0, Math.min(100, ((metaCacheGet - (metaCacheMiss ?? 0)) / metaCacheGet) * 100))
    }

    // F5 Operator
    t.bulkBytesRate = b.getCounterRate('greptime_table_operator_bulk_insert_message_size_sum')
    t.bulkRowsRate = b.getCounterRate('greptime_table_operator_bulk_insert_message_rows_sum')
    t.autoDdlRate = b.getCounterRate([
      'greptime_table_operator_create_alter_on_demand_count',
      'greptime_table_operator_create_table_count',
    ])
    t.deleteRowsRate = b.getCounterRate('greptime_table_operator_delete_rows')
    t.flowMirrorRate = b.getCounterRate('greptime_table_operator_mirror_rows')
    t.flowMirrorDroppedRate = b.getCounterRate('greptime_operator_dist_mirror_dropped_rows')

    // F6 Query Engine & F7 MergeScan
    t.queryStageAvgMs = mapSecToMs(b.getHistogramAvgByLabel('greptime_query_stage_elapsed', 'stage'))
    t.queryMemUsageBytes = b.getGaugeSum('greptime_query_memory_pool_usage_bytes')
    t.queryMemRejectedRate = b.getCounterRate('greptime_query_memory_pool_rejected_total')
    const msSumRate = b.getCounterRate('greptime_query_merge_scan_regions_sum')
    const msCntRate = b.getCounterRate('greptime_query_merge_scan_regions_count')
    t.mergeScanRegions =
      msSumRate !== null && msCntRate && msCntRate > 0
        ? msSumRate / msCntRate
        : b.getGaugeSum('greptime_query_merge_scan_regions')
    t.mergeScanErrorsRate = b.getCounterRate('greptime_query_merge_scan_errors_total')
    t.pushdownFallbackErrorsRate = b.getCounterRate('greptime_push_down_fallback_errors_total')
    t.dynFilterRate = b.getCounterRate('greptime_query_remote_dyn_filter_update_rpc_total')

    // D1 Region Server & D2 Engines
    const hasDnHandle = b.hasAnyMetric(['greptime_datanode_handle_region_request_elapsed_count'])
    const regElapsedBase = hasDnHandle
      ? 'greptime_datanode_handle_region_request_elapsed'
      : 'greptime_mito_handle_request_elapsed'
    const regTypeLabel = hasDnHandle ? 'datanode_region_request_type' : 'type'
    t.regionReqQpsByType = b.getCounterRateByLabel(`${regElapsedBase}_count`, regTypeLabel)
    t.regionReqP99MsByType = mapSecToMs(b.getHistogramQuantileByLabel(regElapsedBase, 0.99, regTypeLabel))
    t.mitoScanQps = b.getCounterRate('greptime_mito_read_stage_elapsed_count', { stage: 'scan' })
    t.mitoScanP99Ms = secToMs(b.getHistogramQuantile('greptime_mito_read_stage_elapsed', 0.99, { stage: 'scan' }))
    t.regionFailRate = b.getCounterRate([
      'greptime_datanode_region_request_fail_count',
      'greptime_datanode_region_failed_insert_count',
    ])
    t.metricLogicalRegions = b.getGaugeSum('greptime_metric_engine_logical_region_count')
    t.metricPhysicalRegions = b.getGaugeSum('greptime_metric_engine_physical_region_count')
    t.mitoRegionCount = b.getGaugeSum('greptime_mito_region_count')
    t.metricForbiddenRate = b.getCounterRate('greptime_metric_engine_forbidden_request')

    // D3 Region Workers
    t.workerRegions = b.getGaugeByLabel('greptime_mito_region_count', 'worker')
    t.workerWaitP99Ms = mapSecToMs(b.getHistogramQuantileByLabel('greptime_mito_request_wait_time', 0.99, 'worker'))
    t.workerWaitAvgMs = mapSecToMs(b.getHistogramAvgByLabel('greptime_mito_request_wait_time', 'worker'))
    t.workerInflightBatches = b.getGaugeByLabel('greptime_mito_write_inflight_batches', 'worker')
    t.workerStalling = b.getGaugeByLabel('greptime_mito_write_stalling_count', 'worker')

    // D4 Write Path
    t.writeStageAvgMs = mapSecToMs(b.getHistogramAvgByLabel('greptime_mito_write_stage_elapsed', 'stage'))
    t.mitoWriteRowsRate = b.getCounterRate('greptime_mito_write_rows_total')
    t.writeRejectRate = b.getCounterRate('greptime_mito_write_reject_total')
    t.writeStallRate = b.getCounterRate('greptime_mito_write_stall_total')

    // D5 WAL (Auto-detect RaftEngine / Kafka / Object-Store WAL)
    if (
      b.hasAnyMetric([
        'greptime_logstore_object_store_wal_created_objects_total',
        'greptime_logstore_object_store_wal_append_ack_seconds_bucket',
      ])
    ) {
      t.walEngine = 'Object-Store WAL'
      t.walWriteBytesRate = b.getCounterRate('greptime_logstore_object_store_wal_object_bytes_sum')
      t.walSyncP99Ms = secToMs(b.getHistogramQuantile('greptime_logstore_object_store_wal_append_ack_seconds', 0.99))
      t.walFailing = (b.getGaugeSum('greptime_logstore_object_store_wal_failing') ?? 0) > 0
    } else if (b.hasAnyMetric(['greptime_logstore_kafka_client_bytes_total'])) {
      t.walEngine = 'Kafka WAL'
      t.walWriteBytesRate = b.getCounterRate('greptime_logstore_kafka_client_bytes_total')
      t.walSyncP99Ms = secToMs(b.getHistogramQuantile('greptime_logstore_op_elapsed', 0.99))
    } else {
      t.walEngine = 'RaftEngine'
      t.walWriteBytesRate = b.getCounterRate('raft_engine_write_size_sum')
      t.walSyncP99Ms = secToMs(
        b.getHistogramQuantile('raft_engine_sync_log_duration_seconds', 0.99) ??
          b.getHistogramQuantile('greptime_logstore_op_elapsed', 0.99)
      )
    }

    // D6 Memtable / Write Buffer
    t.writeBufferBytes = b.getGaugeSum('greptime_mito_write_buffer_bytes')
    t.activeSeries = b.getGaugeSum('greptime_mito_memtable_active_series_count')
    t.fieldBuilders = b.getGaugeSum('greptime_mito_memtable_field_builder_count')

    // D7 Flush & D8 Compaction
    t.flushInflight = b.getGaugeSum('greptime_mito_inflight_flush_count')
    t.flushBytesRate = b.getCounterRate('greptime_mito_flush_bytes_total')
    t.flushP99Ms = secToMs(b.getHistogramQuantile('greptime_mito_flush_elapsed', 0.99))
    t.flushFailureRate = b.getCounterRate('greptime_mito_flush_failure_total')

    t.compactionInflight = b.getGaugeSum('greptime_mito_inflight_compaction_count')
    t.compactionReadyUnits = b.getGaugeSum('greptime_mito_compaction_ready_units')
    t.compactionMemInUseBytes = b.getGaugeSum('greptime_mito_compaction_memory_in_use_bytes')
    const rawCompLim = b.getGaugeSum('greptime_mito_compaction_memory_limit_bytes')
    t.compactionMemLimitBytes = rawCompLim !== null && rawCompLim > 0 ? rawCompLim : null
    t.compactionFailureRate = b.getCounterRate('greptime_mito_compaction_failure_total')
    t.compactionMemRejectedRate = b.getCounterRate('greptime_mito_compaction_memory_rejected_total')
    t.compactionInputBytesRate = b.getCounterRate('greptime_mito_compaction_input_bytes')
    t.compactionOutputBytesRate = b.getCounterRate('greptime_mito_compaction_output_bytes')

    // D9 Scan & D10 Index
    t.readStageAvgMs = mapSecToMs(b.getHistogramAvgByLabel('greptime_mito_read_stage_elapsed', 'stage'))
    t.readRowsRate =
      b.getCounterRate('greptime_mito_read_rows_return_sum') ??
      b.getCounterRate('greptime_mito_read_rows_total', { type: /^(?!compaction$).*$/ })
    t.rowGroupsByType = b.getCounterRateByLabel('greptime_mito_read_row_groups_total', 'type')
    t.scanMemBytes = b.getGaugeSum('greptime_mito_scan_memory_usage_bytes')
    t.scanRejectedRate = b.getCounterRate('greptime_mito_scan_requests_rejected_total')
    t.scanExhaustedRate = b.getCounterRate('greptime_mito_scan_memory_exhausted_total')
    t.indexApplyP99MsByType = mapSecToMs(b.getHistogramQuantileByLabel('greptime_index_apply_elapsed', 0.99, 'type'))
    t.indexCreateRowsRate = b.getCounterRate('greptime_index_create_rows_total')
    t.indexCleanupFailureRate = b.getCounterRate('greptime_mito_index_artifact_cleanup_failure_total')

    // D11 Cache Matrix
    t.cacheHitByType = b.getCounterRateByLabel('greptime_mito_cache_hit', 'type')
    t.cacheMissByType = b.getCounterRateByLabel('greptime_mito_cache_miss', 'type')
    t.cacheBytesByType = b.getGaugeByLabel('greptime_mito_cache_bytes', 'type')
    t.cacheCapacityByType = b.getGaugeByLabel('greptime_mito_cache_capacity_bytes', 'type')
    t.totalCacheBytes = b.getGaugeSum('greptime_mito_cache_bytes')

    // D12 Manifest, D13 OpenDAL, D14 GC
    t.manifestP99Ms = secToMs(b.getHistogramQuantile('greptime_manifest_op_elapsed', 0.99))
    const opSchemes = Object.keys(b.getCounterRateByLabel('opendal_operation_duration_seconds_count', 'scheme'))
    const preferredObjScheme = ['s3', 'oss', 'gcs', 'azblob'].find((sc) =>
      opSchemes.some((s) => s.toLowerCase() === sc)
    )
    t.opendalScheme = preferredObjScheme || opSchemes[0] || ''
    const schemeFilter = preferredObjScheme ? { scheme: new RegExp(`^${preferredObjScheme}$`, 'i') } : undefined
    t.opendalQpsByOp = b.getCounterRateByLabel('opendal_operation_duration_seconds_count', 'operation', schemeFilter)
    t.opendalBytesByOp = b.getCounterRateByLabel('opendal_operation_bytes_sum', 'operation', schemeFilter)
    t.opendalErrorRate = b.getCounterRate('opendal_operation_errors_total', { error: /^(?!NotFound$).+$/ })
    t.gcRunsRate = b.getCounterRate('greptime_mito_gc_runs_total')
    t.gcDeletedFilesRate = b.getCounterRate('greptime_mito_gc_files_deleted_total')
    t.gcErrorRate = b.getCounterRate(['greptime_mito_gc_errors_total', 'greptime_mito_sweep_errors_total'])

    // Flownode
    t.flowTaskCount = b.getGaugeSum('greptime_flow_task_count')
    t.flowDirtyWindows = b.getGaugeSum('greptime_flow_batching_engine_bulk_mark_time_window')
    const flowQSum = b.getCounterRate('greptime_flow_batching_engine_query_time_secs_sum')
    const flowQCnt = b.getCounterRate('greptime_flow_batching_engine_query_time_secs_count')
    t.flowBatchQueryP99Ms = flowQSum !== null && flowQCnt && flowQCnt > 0 ? (flowQSum / flowQCnt) * 1000 : null
    const flowByDir = b.getCounterRateByLabel('greptime_flow_processed_rows', 'direction')
    if (Object.keys(flowByDir).length > 0) {
      let fIn = 0
      let fOut = 0
      let hasIn = false
      let hasOut = false
      Object.keys(flowByDir).forEach((dir) => {
        if (/(^|-)in(-|$)|ingress/i.test(dir)) {
          fIn += flowByDir[dir]
          hasIn = true
        } else if (/(^|-)out(-|$)|egress/i.test(dir)) {
          fOut += flowByDir[dir]
          hasOut = true
        }
      })
      if (hasIn) t.flowInRowsRate = fIn
      if (hasOut) t.flowOutRowsRate = fOut
    }
    t.flowErrorRate = b.getCounterRate('greptime_flow_batching_error_count')

    // Best-effort cluster metrics if directly scraped from a cluster Frontend/Datanode
    t.f9GrpcQpsByType = b.getCounterRateByLabel('greptime_grpc_region_request_count', 'request_type')
    t.f9GrpcP99Ms = secToMs(b.getHistogramQuantile('greptime_grpc_region_request', 0.99))
    t.f10HbSendRate = b.getCounterRate('greptime_frontend_heartbeat_send_count')
    t.f10HbRecvFailRate = b.getCounterRate('greptime_frontend_heartbeat_recv_count', {
      result: /^(?!ok|success).*$/i,
    })
    const leaseMs = b.getGaugeSum('greptime_last_received_heartbeat_lease_elapsed')
    t.d15LeaseElapsedSec = leaseMs !== null ? leaseMs / 1000 : null
    t.d15ExpiredRegions = b.getGaugeSum('greptime_lease_expired_region')

    return t
  }

  /** Extract live in-session sparkline for a module from the ring buffer. */
  getModuleTrend(moduleId: string): TrendPoint[] {
    const spec = MODULE_SPECS[moduleId]
    if (!spec?.trendMetric) return []
    if (spec.trendMetric.kind === 'counter_rate') {
      return this.buffer.getCounterRateHistory(spec.trendMetric.candidates)
    }
    return this.buffer.getGaugeHistory(spec.trendMetric.candidates)
  }
}

function splitTomlSections(toml: string): Map<string, string> {
  const sections = new Map<string, string[]>()
  let current = ''
  toml.split(/\r?\n/).forEach((rawLine) => {
    // Strip trailing comments outside quotes (TOML config from /config has no inline # inside quoted strings)
    const commentIdx = rawLine.indexOf('#')
    const line = (commentIdx >= 0 ? rawLine.slice(0, commentIdx) : rawLine).trim()
    if (!line) return
    const secMatch = line.match(/^\[([^\]]+)\]$/)
    if (secMatch) {
      current = secMatch[1].trim().toLowerCase()
      if (!sections.has(current)) sections.set(current, [])
      return
    }
    const list = sections.get(current) || []
    list.push(line)
    sections.set(current, list)
  })
  const out = new Map<string, string>()
  sections.forEach((lines, key) => out.set(key, lines.join('\n')))
  return out
}

/**
 * Parse GreptimeDB `/config` TOML text into reference capacity limits,
 * respecting `[storage]` vs `[region_engine.mito]` semantics across v1.0–v1.4+.
 */
export function parseRunningConfigLimits(toml: string): Partial<InsightLimits> | null {
  if (!toml || toml.trimStart().startsWith('<')) return null
  const sections = splitTomlSections(toml)
  const storageSec = sections.get('storage') || ''
  const mitoSec = sections.get('region_engine.mito') || ''
  const querySec = sections.get('query') || ''
  const allUncommented = Array.from(sections.values()).join('\n')

  const out: Partial<InsightLimits> = {}

  const wbMatch =
    mitoSec.match(/^\s*global_write_buffer_size\s*=\s*"([^"]+)"/m) ||
    allUncommented.match(/^\s*global_write_buffer_size\s*=\s*"([^"]+)"/m)
  if (wbMatch) {
    const mb = parseHumanSizeToMB(wbMatch[1])
    if (mb && mb > 0) out.writeBufferMB = mb
  }

  const qmMatch =
    querySec.match(/^\s*memory_pool_size\s*=\s*"([^"]+)"/m) ||
    allUncommented.match(/^\s*memory_pool_size\s*=\s*"([^"]+)"/m)
  if (qmMatch) {
    const mb = parseHumanSizeToMB(qmMatch[1])
    if (mb && mb > 0) out.queryMemoryMB = mb
  }

  const smMatch = mitoSec.match(/^\s*scan_memory_limit\s*=\s*"([^"]+)"/m)
  if (smMatch) {
    const mb = parseHumanSizeToMB(smMatch[1])
    if (mb && mb > 0) out.scanMemoryMB = mb
  }

  const storageTypeMatch = storageSec.match(/^\s*type\s*=\s*"([^"]+)"/m)
  const storageType = (storageTypeMatch?.[1] || 'File').trim().toLowerCase()
  const isObjectStore = storageType !== 'file'

  const writeCacheTrue = /^\s*enable_write_cache\s*=\s*true\b/im.test(mitoSec)
  const writeCacheFalse = /^\s*enable_write_cache\s*=\s*false\b/im.test(mitoSec)
  // GreptimeDB enables Mito write cache automatically when using object storage unless explicitly disabled
  const writeCacheEnabled = writeCacheTrue || (isObjectStore && !writeCacheFalse)

  const readCacheExplicitTrue = /^\s*enable_read_cache\s*=\s*true\b/im.test(storageSec)

  const writeCacheSizeMatch = mitoSec.match(/^\s*write_cache_size\s*=\s*"([^"]+)"/m)
  const readCacheCapMatch = storageSec.match(/^\s*cache_capacity\s*=\s*"([^"]+)"/m)

  if (writeCacheEnabled && writeCacheSizeMatch) {
    const mb = parseHumanSizeToMB(writeCacheSizeMatch[1])
    if (mb && mb > 0) out.writeCacheGB = Number(Math.max(0.01, mb / 1024).toFixed(2))
  } else if (isObjectStore && readCacheExplicitTrue && readCacheCapMatch) {
    const mb = parseHumanSizeToMB(readCacheCapMatch[1])
    if (mb && mb > 0) out.writeCacheGB = Number(Math.max(0.01, mb / 1024).toFixed(2))
  }

  return Object.keys(out).length > 0 ? out : null
}

/**
 * Best-effort optional probe of `GET /config` (running TOML) to pre-fill manual
 * reference limits for Q4 a+b without touching GreptimeDB backend code.
 */
export async function probeRunningConfigLimits(): Promise<Partial<InsightLimits> | null> {
  try {
    const res: unknown = await axios.get('/config', {
      suppressErrorToast: true,
      responseType: 'text',
      timeout: 5000,
    })
    const toml =
      typeof res === 'string'
        ? res
        : typeof (res as { data?: unknown })?.data === 'string'
        ? (res as { data: string }).data
        : ''
    return parseRunningConfigLimits(toml)
  } catch {
    return null
  }
}
