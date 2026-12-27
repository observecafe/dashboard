import axios from 'axios'
import type { TrendPoint } from '../types'
import { MODULE_SPECS } from '../spec/modules'
import { createEmptyTelemetry, type TelemetryMetrics } from './snapshot-builder'

const PROM_BASE = '/v1/prometheus/api/v1'
const MARKER_LABEL = 'insight_key'

interface PromVectorSample {
  metric: Record<string, string>
  value: [number, string]
}

interface PromMatrixSeries {
  metric: Record<string, string>
  values: Array<[number, string]>
}

export interface PromQLScopeSelectors {
  frontend?: string | null
  datanode?: string | null
  metasrv?: string | null
}

async function queryPromInstant(query: string, db: string): Promise<PromVectorSample[]> {
  try {
    const res: any = await axios.get(`${PROM_BASE}/query`, {
      suppressErrorToast: true,
      timeout: 6000,
      params: { query, db },
    })
    const result = res?.data?.result ?? res?.result
    return Array.isArray(result) ? result : []
  } catch {
    return []
  }
}

function scalarOf(samples: PromVectorSample[]): number | null {
  if (!samples.length) return null
  const n = Number(samples[0]?.value?.[1])
  return Number.isFinite(n) ? n : null
}

function mapByLabel(samples: PromVectorSample[], label: string): Record<string, number> {
  const out: Record<string, number> = {}
  samples.forEach((s) => {
    const k = s.metric?.[label] ?? ''
    const v = Number(s.value?.[1])
    if (k && Number.isFinite(v)) {
      out[k] = (out[k] || 0) + v
    }
  })
  return out
}

function mapByNode(samples: PromVectorSample[], selectorRegistry: Record<string, string>): Record<string, number> {
  const out: Record<string, number> = {}
  samples.forEach((s) => {
    const pod = s.metric?.pod?.trim()
    const instance = s.metric?.instance?.trim()
    const key = pod || instance
    if (key && !selectorRegistry[key]) {
      selectorRegistry[key] = pod ? `pod=${pod}` : `instance=${instance}`
    }
    const v = Number(s.value?.[1])
    if (key && Number.isFinite(v)) {
      out[key] = (out[key] || 0) + v
    }
  })
  return out
}

function mapByMarker(samples: PromVectorSample[]): Record<string, number> {
  return mapByLabel(samples, MARKER_LABEL)
}

async function runWithConcurrency<T>(tasks: Array<() => Promise<T>>, maxConcurrency = 6): Promise<T[]> {
  const results: T[] = new Array(tasks.length)
  let nextIndex = 0

  async function worker() {
    while (nextIndex < tasks.length) {
      const idx = nextIndex
      nextIndex += 1
      results[idx] = await tasks[idx]()
    }
  }

  const workers = Array.from({ length: Math.min(maxConcurrency, tasks.length) }, () => worker())
  await Promise.all(workers)
  return results
}

function wrapMarker(expr: string, key: string): string {
  return `label_replace(${expr}, "${MARKER_LABEL}", "${key}", "", "")`
}

function escapePromValue(val: string): string {
  return val.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

function escapePromRegex(val: string): string {
  const regexEscaped = val.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return escapePromValue(regexEscaped)
}

/**
 * Convert a `promMatch` token (`pod=foo`, `instance=10.0.0.1:4000`, or raw hostname)
 * into a PromQL label matcher fragment (without surrounding braces).
 */
export function buildNodeMatcherFragment(promMatch?: string | null): string {
  const raw = promMatch?.trim()
  if (!raw) return ''
  if (raw.startsWith('pod=')) {
    return `pod="${escapePromValue(raw.slice(4))}"`
  }
  if (raw.startsWith('instance=')) {
    return `instance="${escapePromValue(raw.slice(9))}"`
  }
  return `instance=~".*${escapePromRegex(raw)}.*"`
}

function buildSelector(nodeFrag: string, extra = ''): string {
  const parts = [extra, nodeFrag].filter(Boolean)
  return parts.length > 0 ? `{${parts.join(',')}}` : ''
}

function injectNodeSelectorIntoExpr(expr: string, nodeFrag: string): string {
  if (!nodeFrag) return expr
  return expr.replace(
    /\b((?:greptime|raft_engine|opendal|process)_[a-zA-Z0-9_:]+)(?:\{([^}]*)\})?/g,
    (_m, metric: string, existing?: string) => {
      const merged = existing && existing.trim() ? `${existing.trim()},${nodeFrag}` : nodeFrag
      return `${metric}{${merged}}`
    }
  )
}

/**
 * Probe candidate databases on the connected GreptimeDB instance (Scheme a)
 * to discover where GreptimeDB Prometheus metrics are stored.
 */
export async function probeMetricsDatabase(availableDatabases: string[]): Promise<string | null> {
  const preferred = ['greptime_metrics', 'greptime_private', 'metrics', 'public']
  const candidates = Array.from(
    new Set([
      ...preferred.filter((d) => availableDatabases.includes(d) || d === 'greptime_private'),
      ...availableDatabases.filter((d) => d.toLowerCase().includes('metric')),
    ])
  )

  for (let i = 0; i < candidates.length; i += 1) {
    const db = candidates[i]
    // eslint-disable-next-line no-await-in-loop
    const samples = await queryPromInstant(
      'count(greptime_mito_region_count) or count(greptime_mito_write_buffer_bytes) or count(greptime_servers_http_requests_elapsed_count)',
      db
    )
    const cnt = scalarOf(samples)
    if (cnt !== null && cnt > 0) {
      return db
    }
  }
  return null
}

/**
 * Scheme (a) PromQL provider: fetches batched instant PromQL queries against a
 * metrics database on the connected GreptimeDB instance.
 * Supports independent per-role node pinning and per-node heat strip telemetry in cluster mode.
 */
export async function fetchPromQLTelemetry(
  db: string,
  scopeSelectors?: PromQLScopeSelectors,
  isCluster = false
): Promise<TelemetryMetrics> {
  const t = createEmptyTelemetry()

  const feFrag = buildNodeMatcherFragment(scopeSelectors?.frontend)
  const dnFrag = buildNodeMatcherFragment(scopeSelectors?.datanode)
  const msFrag = buildNodeMatcherFragment(scopeSelectors?.metasrv)

  const fe = (extra = '') => buildSelector(feFrag, extra)
  const dn = (extra = '') => buildSelector(dnFrag, extra)
  const ms = (extra = '') => buildSelector(msFrag, extra)

  // Batch 1: Scalar rates & ingress metrics (Frontend-scoped)
  const batchScalarIngress = [
    wrapMarker(`sum(rate(greptime_table_operator_ingest_rows${fe()}[1m]))`, 'ingest_rows'),
    wrapMarker(`sum(rate(greptime_servers_prometheus_remote_write_samples${fe()}[1m]))`, 'prw_samples'),
    wrapMarker(`sum(rate(greptime_frontend_otlp_metrics_rows${fe()}[1m]))`, 'otlp_m'),
    wrapMarker(`sum(rate(greptime_frontend_otlp_logs_rows${fe()}[1m]))`, 'otlp_l'),
    wrapMarker(`sum(rate(greptime_frontend_otlp_traces_rows${fe()}[1m]))`, 'otlp_t'),
    wrapMarker(`sum(rate(greptime_servers_http_logs_ingestion_counter${fe()}[1m]))`, 'logs_http'),
    wrapMarker(`sum(rate(greptime_servers_loki_logs_ingestion_counter${fe()}[1m]))`, 'logs_loki'),
    wrapMarker(`sum(rate(greptime_servers_elasticsearch_logs_docs_count${fe()}[1m]))`, 'logs_es'),
    wrapMarker(
      `sum(rate(greptime_servers_http_requests_elapsed_count${fe('path!~"/health|/metrics|/config"')}[1m]))`,
      'http_qps'
    ),
    wrapMarker(
      `sum(rate(greptime_servers_grpc_db_request_elapsed_count${fe()}[1m])) or sum(rate(greptime_servers_grpc_requests_elapsed_count${fe(
        'path!~"/greptime.v1.HealthCheck.*|/greptime.v1.flow.*|/arrow.flight.protocol.FlightService/DoGet"'
      )}[1m]))`,
      'grpc_qps'
    ),
    wrapMarker(`sum(rate(greptime_servers_mysql_query_elapsed_count${fe()}[1m]))`, 'mysql_qps'),
    wrapMarker(`sum(rate(greptime_servers_postgres_query_elapsed_count${fe()}[1m]))`, 'pg_qps'),
    wrapMarker(`sum(rate(greptime_servers_http_sql_elapsed_count${fe()}[1m]))`, 'http_sql_qps'),
    wrapMarker(
      `sum(rate(greptime_servers_http_prometheus_promql_elapsed_count${fe()}[1m])) or sum(rate(greptime_servers_http_promql_elapsed_count${fe()}[1m]))`,
      'promql_qps'
    ),
    wrapMarker(`sum(rate(greptime_frontend_grpc_handle_query_elapsed_count${fe()}[1m]))`, 'grpc_qry_qps'),
    wrapMarker(`sum(rate(greptime_servers_error${fe()}[1m]))`, 'srv_err'),
    wrapMarker(
      `sum(rate(greptime_servers_http_requests_elapsed_count${fe(
        'path!~"/health|/metrics|/config",code=~"5.."'
      )}[1m]))`,
      'http_5xx'
    ),
  ].join(' or ')

  // Batch 2: Frontend admission, PRW batcher, operator, metadata cache, runtime gauges
  const batchFrontendGauges = [
    wrapMarker(`sum(greptime_servers_mysql_connection_count${fe()})`, 'mysql_conns'),
    wrapMarker(`sum(greptime_servers_postgres_connection_count${fe()})`, 'pg_conns'),
    wrapMarker(`sum(greptime_servers_request_memory_in_use_bytes${fe()})`, 'req_mem_use'),
    wrapMarker(`sum(greptime_servers_request_memory_limit_bytes${fe()})`, 'req_mem_lim'),
    wrapMarker(`sum(rate(greptime_servers_request_memory_rejected_total${fe()}[1m]))`, 'req_mem_rej'),
    wrapMarker(`sum(rate(greptime_servers_auth_failure_count${fe()}[1m]))`, 'auth_fail'),
    wrapMarker(`sum(greptime_prom_store_pending_rows${fe()})`, 'prw_pending'),
    wrapMarker(`sum(greptime_prom_store_pending_batches${fe()})`, 'prw_batches'),
    wrapMarker(`sum(rate(greptime_pending_rows_flush_dropped_rows${fe()}[1m]))`, 'prw_drop'),
    wrapMarker(`sum(rate(greptime_pending_rows_flush_failures${fe()}[1m]))`, 'prw_fail'),
    wrapMarker(`sum(rate(greptime_table_operator_bulk_insert_message_size_sum${fe()}[1m]))`, 'bulk_bps'),
    wrapMarker(
      `sum(rate(greptime_table_operator_create_alter_on_demand_count${fe()}[1m])) or sum(rate(greptime_table_operator_create_table_count${fe()}[1m]))`,
      'auto_ddl'
    ),
    wrapMarker(`sum(rate(greptime_table_operator_mirror_rows${fe()}[1m]))`, 'flow_mirror'),
    wrapMarker(`sum(greptime_query_memory_pool_usage_bytes${fe()})`, 'qry_mem'),
    wrapMarker(`sum(rate(greptime_query_memory_pool_rejected_total${fe()}[1m]))`, 'qry_mem_rej'),
    wrapMarker(
      `(sum(rate(greptime_query_merge_scan_regions_sum${fe()}[1m])) / sum(rate(greptime_query_merge_scan_regions_count${fe()}[1m]))) or sum(greptime_query_merge_scan_regions${fe()})`,
      'ms_regions'
    ),
    wrapMarker(`sum(rate(greptime_query_merge_scan_errors_total${fe()}[1m]))`, 'ms_err'),
    wrapMarker(`sum(rate(greptime_push_down_fallback_errors_total${fe()}[1m]))`, 'fb_err'),
    wrapMarker(
      `sum(rate(greptime_query_remote_dyn_filter_update_rpc_total${fe()}[1m])) or sum(rate(greptime_grpc_region_request_count${fe(
        'request_type="RemoteDynFilter"'
      )}[1m]))`,
      'dyn_filter'
    ),
    wrapMarker(
      `sum(rate(greptime_meta_cache_container_cache_get${fe(
        'name=~"table_route_cache|partition_info_cache|table_info_cache|table_cache"'
      )}[1m]))`,
      'meta_cache_get'
    ),
    wrapMarker(
      `sum(rate(greptime_meta_cache_container_cache_miss${fe(
        'name=~"table_route_cache|partition_info_cache|table_info_cache|table_cache"'
      )}[1m]))`,
      'meta_cache_miss'
    ),
    wrapMarker(`sum(rate(greptime_query_stage_elapsed_count${fe('stage="merge_scan_poll"')}[1m]))`, 'f9_poll_qps'),
    wrapMarker(`sum(greptime_runtime_threads_alive${dn()})`, 'thr_alive'),
    wrapMarker(`sum(greptime_runtime_threads_idle${dn()})`, 'thr_idle'),
  ].join(' or ')

  // Batch 3: Datanode gauges & counters (Datanode-scoped) + Flownode
  const batchDatanodeScalars = [
    wrapMarker(`sum(greptime_mito_write_buffer_bytes${dn()})`, 'wb_bytes'),
    wrapMarker(`sum(greptime_mito_memtable_active_series_count${dn()})`, 'active_series'),
    wrapMarker(`sum(greptime_mito_memtable_field_builder_count${dn()})`, 'field_builders'),
    wrapMarker(`sum(greptime_mito_region_count${dn()})`, 'mito_regions'),
    wrapMarker(`sum(greptime_metric_engine_logical_region_count${dn()})`, 'metric_logical'),
    wrapMarker(`sum(greptime_metric_engine_physical_region_count${dn()})`, 'metric_physical'),
    wrapMarker(`sum(rate(greptime_mito_write_rows_total${dn('type!="delete"')}[1m]))`, 'mito_write_rows'),
    wrapMarker(`sum(rate(greptime_datanode_region_request_fail_count${dn()}[1m]))`, 'region_fail'),
    wrapMarker(`sum(rate(greptime_mito_write_reject_total${dn()}[1m]))`, 'write_reject'),
    wrapMarker(`sum(rate(greptime_mito_write_stall_total${dn()}[1m]))`, 'write_stall'),
    wrapMarker(`sum(greptime_mito_inflight_flush_count${dn()})`, 'flush_inflight'),
    wrapMarker(`sum(rate(greptime_mito_flush_bytes_total${dn()}[1m]))`, 'flush_bps'),
    wrapMarker(`sum(rate(greptime_mito_flush_failure_total${dn()}[1m]))`, 'flush_fail'),
    wrapMarker(`sum(greptime_mito_inflight_compaction_count${dn()})`, 'compact_inflight'),
    wrapMarker(`sum(greptime_mito_compaction_memory_in_use_bytes${dn()})`, 'compact_mem_use'),
    wrapMarker(`sum(greptime_mito_compaction_memory_limit_bytes${dn()})`, 'compact_mem_lim'),
    wrapMarker(`sum(rate(greptime_mito_compaction_failure_total${dn()}[1m]))`, 'compact_fail'),
    wrapMarker(`sum(greptime_mito_scan_memory_usage_bytes${dn()})`, 'scan_mem'),
    wrapMarker(
      `sum(rate(greptime_mito_read_rows_return_sum${dn()}[1m])) or sum(rate(greptime_mito_read_rows_total${dn(
        'type!="compaction"'
      )}[1m]))`,
      'read_rows'
    ),
    wrapMarker(`sum(rate(greptime_mito_read_stage_elapsed_count${dn('stage="scan"')}[1m]))`, 'mito_scan_qps'),
    wrapMarker(`sum(rate(greptime_mito_scan_requests_rejected_total${dn()}[1m]))`, 'scan_rej'),
    wrapMarker(`sum(rate(greptime_mito_scan_memory_exhausted_total${dn()}[1m]))`, 'scan_exh'),
    wrapMarker(`sum(rate(greptime_index_create_rows_total${dn()}[1m]))`, 'index_create_rows'),
    wrapMarker(`sum(rate(raft_engine_write_size_sum${dn()}[1m]))`, 'wal_raft_bps'),
    wrapMarker(`sum(rate(opendal_operation_errors_total${dn('error!="NotFound"')}[1m]))`, 'opendal_err'),
    wrapMarker(`sum(rate(greptime_mito_gc_runs_total${dn()}[1m]))`, 'gc_runs'),
    wrapMarker(`sum(rate(greptime_mito_gc_errors_total${dn()}[1m]))`, 'gc_err'),
    wrapMarker('sum(greptime_flow_task_count)', 'flow_tasks'),
    wrapMarker('sum(greptime_flow_batching_engine_bulk_mark_time_window)', 'flow_dirty'),
    wrapMarker('sum(rate(greptime_flow_batching_error_count[1m]))', 'flow_err'),
  ].join(' or ')

  // Batch 4: Key P99 histograms
  const batchP99 = [
    wrapMarker(
      `histogram_quantile(0.99, sum by (le) (rate(greptime_servers_http_requests_elapsed_bucket${fe(
        'path!~"/health|/metrics|/config"'
      )}[1m])))`,
      'http_p99'
    ),
    wrapMarker(
      `histogram_quantile(0.99, sum by (le) (rate(greptime_servers_grpc_db_request_elapsed_bucket${fe()}[1m]))) or histogram_quantile(0.99, sum by (le) (rate(greptime_servers_grpc_requests_elapsed_bucket${fe(
        'path!~"/greptime.v1.HealthCheck.*|/greptime.v1.flow.*"'
      )}[1m])))`,
      'grpc_p99'
    ),
    wrapMarker(
      `histogram_quantile(0.99, sum by (le) (rate(greptime_meta_cache_container_load_cache_bucket${fe(
        'name=~"table_route_cache|partition_info_cache|table_info_cache|table_cache"'
      )}[1m]))) or histogram_quantile(0.99, sum by (le) (rate(greptime_catalog_kv_get_remote_bucket${fe()}[1m])))`,
      'meta_load_p99'
    ),
    wrapMarker(
      `histogram_quantile(0.99, sum by (le) (rate(greptime_mito_read_stage_elapsed_bucket${dn('stage="scan"')}[1m])))`,
      'mito_scan_p99'
    ),
    wrapMarker(
      `histogram_quantile(0.99, sum by (le) (rate(raft_engine_sync_log_duration_seconds_bucket${dn()}[1m])))`,
      'wal_p99'
    ),
    wrapMarker(
      `histogram_quantile(0.99, sum by (le) (rate(greptime_manifest_op_elapsed_bucket${dn()}[1m])))`,
      'manifest_p99'
    ),
    wrapMarker(
      'sum(rate(greptime_flow_batching_engine_query_time_secs_sum[1m])) / sum(rate(greptime_flow_batching_engine_query_time_secs_count[1m]))',
      'flow_p99'
    ),
  ].join(' or ')

  const baseTasks: Array<() => Promise<PromVectorSample[]>> = [
    () => queryPromInstant(batchScalarIngress, db),
    () => queryPromInstant(batchFrontendGauges, db),
    () => queryPromInstant(batchDatanodeScalars, db),
    () => queryPromInstant(batchP99, db),
    // Stage waterfalls
    () =>
      queryPromInstant(
        `sum by (stage) (rate(greptime_query_stage_elapsed_sum${fe()}[1m])) / sum by (stage) (rate(greptime_query_stage_elapsed_count${fe()}[1m]))`,
        db
      ),
    () =>
      queryPromInstant(
        `sum by (stage) (rate(greptime_mito_write_stage_elapsed_sum${dn()}[1m])) / sum by (stage) (rate(greptime_mito_write_stage_elapsed_count${dn()}[1m]))`,
        db
      ),
    () =>
      queryPromInstant(
        `sum by (stage) (rate(greptime_mito_read_stage_elapsed_sum${dn()}[1m])) / sum by (stage) (rate(greptime_mito_read_stage_elapsed_count${dn()}[1m]))`,
        db
      ),
    // Workers (P99 wait, regions, inflight batches, stalling)
    () =>
      queryPromInstant(
        `histogram_quantile(0.99, sum by (worker, le) (rate(greptime_mito_request_wait_time_bucket${dn()}[1m])))`,
        db
      ),
    () => queryPromInstant(`sum by (worker) (greptime_mito_region_count${dn()})`, db),
    () => queryPromInstant(`sum by (worker) (greptime_mito_write_stalling_count${dn()})`, db),
    () => queryPromInstant(`sum by (worker) (greptime_mito_write_inflight_batches${dn()})`, db),
    // Caches, Row groups, Index P99, OpenDAL, Flow processed rows
    () => queryPromInstant(`sum by (type) (rate(greptime_mito_cache_hit${dn()}[1m]))`, db),
    () => queryPromInstant(`sum by (type) (rate(greptime_mito_cache_miss${dn()}[1m]))`, db),
    () => queryPromInstant(`sum by (type) (greptime_mito_cache_bytes${dn()})`, db),
    () => queryPromInstant(`sum by (type) (greptime_mito_cache_capacity_bytes${dn()})`, db),
    () => queryPromInstant(`sum by (type) (rate(greptime_mito_read_row_groups_total${dn()}[1m]))`, db),
    () =>
      queryPromInstant(
        `histogram_quantile(0.99, sum by (type, le) (rate(greptime_index_apply_elapsed_bucket${dn()}[1m])))`,
        db
      ),
    () => queryPromInstant(`sum by (operation, scheme) (rate(opendal_operation_bytes_sum${dn()}[1m]))`, db),
    () =>
      queryPromInstant(`sum by (operation, scheme) (rate(opendal_operation_duration_seconds_count${dn()}[1m]))`, db),
    () => queryPromInstant('sum by (direction) (rate(greptime_flow_processed_rows[1m]))', db),
  ]

  // Cluster-only extra batches (zero overhead in standalone mode)
  const batchMetasrv = [
    wrapMarker(`sum(greptime_meta_heartbeat_connection_num${ms()})`, 'meta_hb_conn'),
    wrapMarker(`sum(rate(greptime_meta_heartbeat_recv${ms()}[1m]))`, 'meta_hb_recv'),
    wrapMarker(`sum(rate(greptime_meta_heartbeat_dropped${ms()}[1m]))`, 'meta_hb_drop'),
    wrapMarker(
      `histogram_quantile(0.99, sum by (le) (rate(greptime_meta_handler_execute_bucket${ms()}[1m])))`,
      'meta_handler_p99'
    ),
    wrapMarker(`sum(greptime_meta_inactive_regions${ms()})`, 'meta_inactive'),
    wrapMarker(`sum(rate(greptime_meta_region_migration_execute${ms()}[1m]))`, 'meta_mig_rate'),
    wrapMarker(`sum(rate(greptime_meta_region_migration_fail${ms()}[1m]))`, 'meta_mig_fail'),
    wrapMarker(`sum(rate(greptime_meta_kv_cache_hit${ms()}[1m]))`, 'meta_kv_hit'),
    wrapMarker(`sum(rate(greptime_meta_kv_cache_miss${ms()}[1m]))`, 'meta_kv_miss'),
    wrapMarker(
      `histogram_quantile(0.99, sum by (le) (rate(greptime_meta_leader_cache_kv_load_bucket${ms()}[1m])))`,
      'meta_load_p99'
    ),
    wrapMarker(`sum(greptime_metasrv_gc_candidate_regions${ms()})`, 'meta_gc_cand'),
    wrapMarker(`sum(rate(greptime_metasrv_gc_failed_regions_total${ms()}[1m]))`, 'meta_gc_fail'),
    wrapMarker(`sum(rate(greptime_region_balancer_actions_total${ms()}[1m]))`, 'meta_bal'),
  ].join(' or ')

  const batchClusterExtras = [
    wrapMarker(
      `histogram_quantile(0.99, sum by (le) (rate(greptime_grpc_region_request_bucket${fe()}[1m])))`,
      'f9_p99'
    ),
    wrapMarker(`sum(rate(greptime_frontend_heartbeat_send_count${fe()}[1m]))`, 'f10_send'),
    wrapMarker(`sum(rate(greptime_frontend_heartbeat_recv_count${fe('result!~"ok|success"')}[1m]))`, 'f10_fail'),
    // `greptime_last_received_heartbeat_lease_elapsed` is recorded in milliseconds in GreptimeDB
    wrapMarker(`max(greptime_last_received_heartbeat_lease_elapsed${dn()})`, 'd15_elapsed_ms'),
    wrapMarker(
      `sum(greptime_heartbeat_region_leases${dn('region_role="leader"')}) or sum(greptime_heartbeat_region_leases${dn(
        'role="leader"'
      )})`,
      'd15_leader'
    ),
    wrapMarker(
      `sum(greptime_heartbeat_region_leases${dn('region_role="follower"')}) or sum(greptime_heartbeat_region_leases${dn(
        'role="follower"'
      )})`,
      'd15_follower'
    ),
    wrapMarker(`sum(greptime_lease_expired_region${dn()})`, 'd15_expired'),
    wrapMarker('sum(greptime_compactor_running_jobs)', 'rc_running'),
    wrapMarker('sum(greptime_compactor_max_background_jobs)', 'rc_max'),
    wrapMarker('sum(greptime_compactor_queued_jobs)', 'rc_queued'),
    wrapMarker('sum(rate(greptime_mito_remote_compaction_l0_input_bytes_total[1m]))', 'rc_l0_bps'),
  ].join(' or ')

  const clusterTasks: Array<() => Promise<PromVectorSample[]>> = isCluster
    ? [
        () => queryPromInstant(batchMetasrv, db),
        () => queryPromInstant(batchClusterExtras, db),
        () => queryPromInstant(`sum by (request_type) (rate(greptime_grpc_region_request_count${fe()}[1m]))`, db),
        () =>
          queryPromInstant(
            `sum by (datanode_region_request_type) (rate(greptime_datanode_handle_region_request_elapsed_count${dn()}[1m]))`,
            db
          ),
        () =>
          queryPromInstant(
            `histogram_quantile(0.99, sum by (datanode_region_request_type, le) (rate(greptime_datanode_handle_region_request_elapsed_bucket${dn()}[1m])))`,
            db
          ),
        // Unfiltered per-node discovery + breakdown for Node Heat Strip & Comparison Matrix
        () => queryPromInstant('count by (instance, pod) (greptime_runtime_threads_alive)', db),
        () => queryPromInstant('sum by (instance, pod) (greptime_mito_write_buffer_bytes)', db),
        () => queryPromInstant('sum by (instance, pod) (greptime_mito_write_stalling_count)', db),
        () =>
          queryPromInstant(
            '(sum by (instance, pod) (greptime_servers_request_memory_in_use_bytes) / sum by (instance, pod) (greptime_servers_request_memory_limit_bytes)) * 100',
            db
          ),
        () => queryPromInstant('sum by (instance, pod) (rate(greptime_servers_error[1m]))', db),
        () =>
          queryPromInstant(
            'histogram_quantile(0.99, sum by (instance, pod, le) (rate(greptime_mito_request_wait_time_bucket[1m])))',
            db
          ),
      ]
    : []

  const allResults = await runWithConcurrency([...baseTasks, ...clusterTasks], 8)

  const [
    s1,
    s2,
    s3,
    s4,
    qStages,
    wStages,
    rStages,
    wWaitP99,
    wRegs,
    wStall,
    wInflight,
    cHit,
    cMiss,
    cBytes,
    cCap,
    rg,
    idxP99,
    odBytes,
    odQps,
    flowRows,
  ] = allResults

  const m1 = mapByMarker(s1)
  const m2 = mapByMarker(s2)
  const m3 = mapByMarker(s3)
  const m4 = mapByMarker(s4)

  const g = (m: Record<string, number>, k: string) => (m[k] !== undefined ? m[k] : null)

  t.ingestRowsRate = g(m1, 'ingest_rows')
  t.prwSamplesRate = g(m1, 'prw_samples')
  t.otlpMetricsRate = g(m1, 'otlp_m')
  t.otlpLogsRate = g(m1, 'otlp_l')
  t.otlpTracesRate = g(m1, 'otlp_t')
  t.logsHttpRate = g(m1, 'logs_http')
  t.lokiLogsRate = g(m1, 'logs_loki')
  t.esDocsRate = g(m1, 'logs_es')
  t.httpQps = g(m1, 'http_qps')
  t.grpcQps = g(m1, 'grpc_qps')
  t.mysqlQps = g(m1, 'mysql_qps')
  t.pgQps = g(m1, 'pg_qps')
  t.httpSqlQps = g(m1, 'http_sql_qps')
  t.promqlQps = g(m1, 'promql_qps')
  t.grpcQueryQps = g(m1, 'grpc_qry_qps')
  t.serversErrorRate = g(m1, 'srv_err')
  t.http5xxRate = g(m1, 'http_5xx')

  t.mysqlConns = g(m2, 'mysql_conns')
  t.pgConns = g(m2, 'pg_conns')
  t.reqMemInUseBytes = g(m2, 'req_mem_use')
  const rawReqLim = g(m2, 'req_mem_lim')
  t.reqMemLimitBytes = rawReqLim !== null && rawReqLim > 0 ? rawReqLim : null
  t.reqMemRejectedRate = g(m2, 'req_mem_rej')
  t.authFailureRate = g(m2, 'auth_fail')
  t.prwPendingRows = g(m2, 'prw_pending')
  t.prwPendingBatches = g(m2, 'prw_batches')
  t.prwDroppedRowsRate = g(m2, 'prw_drop')
  t.prwFlushFailuresRate = g(m2, 'prw_fail')
  t.hasPrwMetrics = t.prwPendingRows !== null || t.prwSamplesRate !== null
  t.bulkBytesRate = g(m2, 'bulk_bps')
  t.autoDdlRate = g(m2, 'auto_ddl')
  t.flowMirrorRate = g(m2, 'flow_mirror')
  t.queryMemUsageBytes = g(m2, 'qry_mem')
  t.queryMemRejectedRate = g(m2, 'qry_mem_rej')
  t.mergeScanRegions = g(m2, 'ms_regions')
  t.mergeScanErrorsRate = g(m2, 'ms_err')
  t.pushdownFallbackErrorsRate = g(m2, 'fb_err')
  t.dynFilterRate = g(m2, 'dyn_filter')
  t.f9MergeScanPollRate = g(m2, 'f9_poll_qps')
  const mcGet = m2.meta_cache_get ?? 0
  const mcMiss = m2.meta_cache_miss ?? 0
  if (mcGet > 0) {
    t.metaCacheHitPct = Math.max(0, Math.min(100, ((mcGet - mcMiss) / mcGet) * 100))
  }
  t.threadsAlive = g(m2, 'thr_alive')
  t.threadsIdle = g(m2, 'thr_idle')

  t.writeBufferBytes = g(m3, 'wb_bytes')
  t.activeSeries = g(m3, 'active_series')
  t.fieldBuilders = g(m3, 'field_builders')
  t.mitoRegionCount = g(m3, 'mito_regions')
  t.metricLogicalRegions = g(m3, 'metric_logical')
  t.metricPhysicalRegions = g(m3, 'metric_physical')
  t.mitoWriteRowsRate = g(m3, 'mito_write_rows')
  t.regionFailRate = g(m3, 'region_fail')
  t.writeRejectRate = g(m3, 'write_reject')
  t.writeStallRate = g(m3, 'write_stall')
  t.flushInflight = g(m3, 'flush_inflight')
  t.flushBytesRate = g(m3, 'flush_bps')
  t.flushFailureRate = g(m3, 'flush_fail')
  t.compactionInflight = g(m3, 'compact_inflight')
  t.compactionMemInUseBytes = g(m3, 'compact_mem_use')
  const rawCompLim = g(m3, 'compact_mem_lim')
  t.compactionMemLimitBytes = rawCompLim !== null && rawCompLim > 0 ? rawCompLim : null
  t.compactionFailureRate = g(m3, 'compact_fail')
  t.scanMemBytes = g(m3, 'scan_mem')
  t.readRowsRate = g(m3, 'read_rows')
  t.mitoScanQps = g(m3, 'mito_scan_qps')
  t.scanRejectedRate = g(m3, 'scan_rej')
  t.scanExhaustedRate = g(m3, 'scan_exh')
  t.indexCreateRowsRate = g(m3, 'index_create_rows')
  t.walWriteBytesRate = g(m3, 'wal_raft_bps')
  t.opendalErrorRate = g(m3, 'opendal_err')
  t.gcRunsRate = g(m3, 'gc_runs')
  t.gcErrorRate = g(m3, 'gc_err')
  t.flowTaskCount = g(m3, 'flow_tasks')
  t.flowDirtyWindows = g(m3, 'flow_dirty')
  t.flowErrorRate = g(m3, 'flow_err')

  t.httpP99Ms = m4.http_p99 !== undefined ? m4.http_p99 * 1000 : null
  t.grpcP99Ms = m4.grpc_p99 !== undefined ? m4.grpc_p99 * 1000 : null
  t.catalogKvRemoteP99Ms = m4.meta_load_p99 !== undefined ? m4.meta_load_p99 * 1000 : null
  t.mitoScanP99Ms = m4.mito_scan_p99 !== undefined ? m4.mito_scan_p99 * 1000 : null
  t.walSyncP99Ms = m4.wal_p99 !== undefined ? m4.wal_p99 * 1000 : null
  t.manifestP99Ms = m4.manifest_p99 !== undefined ? m4.manifest_p99 * 1000 : null
  t.flowBatchQueryP99Ms = m4.flow_p99 !== undefined ? m4.flow_p99 * 1000 : null

  const secMapToMs = (raw: Record<string, number>) => {
    const out: Record<string, number> = {}
    Object.keys(raw).forEach((k) => {
      out[k] = raw[k] * 1000
    })
    return out
  }

  t.queryStageAvgMs = secMapToMs(mapByLabel(qStages, 'stage'))
  t.writeStageAvgMs = secMapToMs(mapByLabel(wStages, 'stage'))
  t.readStageAvgMs = secMapToMs(mapByLabel(rStages, 'stage'))
  t.workerWaitP99Ms = secMapToMs(mapByLabel(wWaitP99, 'worker'))
  t.workerRegions = mapByLabel(wRegs, 'worker')
  t.workerStalling = mapByLabel(wStall, 'worker')
  t.workerInflightBatches = mapByLabel(wInflight, 'worker')
  t.cacheHitByType = mapByLabel(cHit, 'type')
  t.cacheMissByType = mapByLabel(cMiss, 'type')
  t.cacheBytesByType = mapByLabel(cBytes, 'type')
  t.cacheCapacityByType = mapByLabel(cCap, 'type')
  t.rowGroupsByType = mapByLabel(rg, 'type')
  t.indexApplyP99MsByType = secMapToMs(mapByLabel(idxP99, 'type'))
  // Detect primary OpenDAL storage scheme (prefer object store s3/oss/gcs/azblob over local fs cache)
  const detectedSchemes = new Set<string>()
  ;[...odBytes, ...odQps].forEach((s) => {
    const sc = s.metric?.scheme?.trim().toLowerCase()
    if (sc) detectedSchemes.add(sc)
  })
  const preferredObjScheme = ['s3', 'oss', 'gcs', 'azblob'].find((sc) => detectedSchemes.has(sc))
  t.opendalScheme = preferredObjScheme || Array.from(detectedSchemes)[0] || ''

  // When an object store is active alongside local fs write-cache, report object store I/O in D13
  const filterPrimaryOpendal = (samples: PromVectorSample[]) =>
    preferredObjScheme ? samples.filter((s) => s.metric?.scheme?.toLowerCase() === preferredObjScheme) : samples
  t.opendalBytesByOp = mapByLabel(filterPrimaryOpendal(odBytes), 'operation')
  t.opendalQpsByOp = mapByLabel(filterPrimaryOpendal(odQps), 'operation')

  const flowDirMap = mapByLabel(flowRows, 'direction')
  let fIn = 0
  let fOut = 0
  let hasIn = false
  let hasOut = false
  Object.keys(flowDirMap).forEach((dir) => {
    if (/(^|-)in(-|$)|ingress/i.test(dir)) {
      fIn += flowDirMap[dir]
      hasIn = true
    } else if (/(^|-)out(-|$)|egress/i.test(dir)) {
      fOut += flowDirMap[dir]
      hasOut = true
    }
  })
  if (hasIn) t.flowInRowsRate = fIn
  if (hasOut) t.flowOutRowsRate = fOut

  if (isCluster && allResults.length >= baseTasks.length + 11) {
    const [
      sMeta,
      sExtras,
      sF9Types,
      sD1Types,
      sD1P99,
      sNodeDiscovery,
      sPerNodeWb,
      sPerNodeStall,
      sPerNodeReqMem,
      sPerNodeErr,
      sPerNodeWait,
    ] = allResults.slice(baseTasks.length)

    const mm = mapByMarker(sMeta)
    const me = mapByMarker(sExtras)

    t.metaHbConns = g(mm, 'meta_hb_conn')
    t.metaHbRecvRate = g(mm, 'meta_hb_recv')
    t.metaHbDroppedRate = g(mm, 'meta_hb_drop')
    t.metaHandlerP99Ms = mm.meta_handler_p99 !== undefined ? mm.meta_handler_p99 * 1000 : null
    t.metaInactiveRegions = g(mm, 'meta_inactive')
    t.metaMigrationRate = g(mm, 'meta_mig_rate')
    t.metaMigrationFailRate = g(mm, 'meta_mig_fail')
    const kvHit = mm.meta_kv_hit ?? 0
    const kvMiss = mm.meta_kv_miss ?? 0
    if (kvHit + kvMiss > 0) {
      t.metaKvCacheHitPct = (kvHit / (kvHit + kvMiss)) * 100
    }
    t.metaLeaderCacheLoadP99Ms = mm.meta_load_p99 !== undefined ? mm.meta_load_p99 * 1000 : null
    t.metaGcCandidateRegions = g(mm, 'meta_gc_cand')
    t.metaGcFailedRate = g(mm, 'meta_gc_fail')
    t.metaBalancerActionsRate = g(mm, 'meta_bal')

    t.f9GrpcQpsByType = mapByLabel(sF9Types, 'request_type')
    t.f9GrpcP99Ms = me.f9_p99 !== undefined ? me.f9_p99 * 1000 : null
    t.f10HbSendRate = g(me, 'f10_send')
    t.f10HbRecvFailRate = g(me, 'f10_fail')
    t.d15LeaseElapsedSec = me.d15_elapsed_ms !== undefined ? me.d15_elapsed_ms / 1000 : null
    t.d15LeaderLeases = g(me, 'd15_leader')
    t.d15FollowerLeases = g(me, 'd15_follower')
    t.d15ExpiredRegions = g(me, 'd15_expired')
    t.compactorRunningJobs = g(me, 'rc_running')
    t.compactorMaxJobs = g(me, 'rc_max')
    t.compactorQueuedJobs = g(me, 'rc_queued')
    t.compactorL0InputBytesRate = g(me, 'rc_l0_bps')

    t.regionReqQpsByType = mapByLabel(sD1Types, 'datanode_region_request_type')
    t.regionReqP99MsByType = secMapToMs(mapByLabel(sD1P99, 'datanode_region_request_type'))

    // Populate universal node selector registry first so all roles get exact pod/instance matchers
    mapByNode(sNodeDiscovery, t.perNodePromSelector)
    t.perNodeWriteBufferBytes = mapByNode(sPerNodeWb, t.perNodePromSelector)
    t.perNodeStalling = mapByNode(sPerNodeStall, t.perNodePromSelector)
    t.perNodeReqMemPct = mapByNode(sPerNodeReqMem, t.perNodePromSelector)
    t.perNodeErrorRate = mapByNode(sPerNodeErr, t.perNodePromSelector)
    t.perNodeMaxWorkerWaitMs = secMapToMs(mapByNode(sPerNodeWait, t.perNodePromSelector))
  }

  return t
}

/** Fetch 1h historical trend points via PromQL `query_range` for L3 Drawer. */
export async function fetchPromQLModuleTrend(
  moduleId: string,
  db: string,
  pinnedPromMatch?: string | null
): Promise<TrendPoint[]> {
  const spec = MODULE_SPECS[moduleId]
  if (!spec?.promql) return []
  const firstExpr = spec.promql.split('\n')[0].trim()
  if (!firstExpr || firstExpr.toUpperCase().startsWith('SELECT')) return []

  const nodeFrag = buildNodeMatcherFragment(pinnedPromMatch)
  const query = nodeFrag ? injectNodeSelectorIntoExpr(firstExpr, nodeFrag) : firstExpr

  const endSec = Math.floor(Date.now() / 1000)
  const startSec = endSec - 3600
  try {
    const res: any = await axios.get(`${PROM_BASE}/query_range`, {
      suppressErrorToast: true,
      timeout: 8000,
      params: {
        query,
        start: String(startSec),
        end: String(endSec),
        step: '60',
        db,
      },
    })
    const result: PromMatrixSeries[] = res?.data?.result ?? res?.result ?? []
    if (!Array.isArray(result) || result.length === 0) return []
    const byTs = new Map<number, number>()
    result.forEach((series) => {
      series.values?.forEach(([tsSec, rawVal]) => {
        const v = Number(rawVal)
        if (Number.isFinite(v)) {
          byTs.set(tsSec * 1000, (byTs.get(tsSec * 1000) || 0) + v)
        }
      })
    })
    return Array.from(byTs.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([ts, value]) => ({ ts, value }))
  } catch {
    return []
  }
}
