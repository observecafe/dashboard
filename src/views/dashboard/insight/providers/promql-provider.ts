import {
  isPromQueryPlanError,
  queryInsightPromInstant,
  queryInsightPromRange,
  type InsightPromVectorSample,
} from '@/api/insight'
import type { ClusterScope, NodeRole, TrendPoint } from '../types'
import { MODULE_SPECS } from '../spec/modules'
import type { RawClusterNode } from './info-schema-provider'
import {
  assignNodeIds,
  classifyRawClusterNodes,
  findNodePromKey,
  hostWithoutPort,
  type PromDiscoveryContext,
} from './cluster-snapshot-builder'
import { createEmptyTelemetry, type TelemetryMetrics } from './telemetry'

const MARKER_LABEL = 'insight_key'
const SPLIT_CACHE_TTL_MS = 5 * 60 * 1000
const MAX_PROM_ALLOWLIST_NODES = 24

type PromVectorSample = InsightPromVectorSample

export interface PromQLScopeSelectors {
  frontend?: string | null
  datanode?: string | null
  metasrv?: string | null
}

/** Maps `${db}:${batchId}` -> expiry epoch ms so planner-error splits heal automatically. */
const splitBatchCache = new Map<string, number>()

export function resetPromQLBatchCache(): void {
  splitBatchCache.clear()
}

function isBatchSplitCached(cacheKey: string): boolean {
  const expiresAt = splitBatchCache.get(cacheKey)
  if (!expiresAt) return false
  if (Date.now() > expiresAt) {
    splitBatchCache.delete(cacheKey)
    return false
  }
  return true
}

interface MarkedPromItem {
  key: string
  expr: string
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

function mapByNode(
  samples: PromVectorSample[],
  selectorRegistry: Record<string, string>,
  podByKey: Record<string, string>,
  sampleTsRegistry?: Record<string, number>
): Record<string, number> {
  const out: Record<string, number> = {}
  samples.forEach((s) => {
    const pod = s.metric?.pod?.trim()
    const instance = s.metric?.instance?.trim()
    // Key by `instance` first so a pod whose IP changed during rolling upgrade
    // never merges old-IP and new-IP samples into the same bucket.
    const key = instance || pod
    if (!key) return
    if (!selectorRegistry[key]) {
      selectorRegistry[key] = instance ? `instance=${instance}` : `pod=${pod}`
    }
    if (pod && !podByKey[key]) {
      podByKey[key] = pod
    }
    const v = Number(s.value?.[1])
    if (Number.isFinite(v)) {
      if (sampleTsRegistry) {
        sampleTsRegistry[key] = Math.max(sampleTsRegistry[key] ?? 0, v)
      } else {
        out[key] = (out[key] || 0) + v
      }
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
      // eslint-disable-next-line no-await-in-loop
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

async function queryPromInstant(query: string, db: string): Promise<PromVectorSample[]> {
  try {
    return await queryInsightPromInstant(query, db, 6000)
  } catch {
    return []
  }
}

/**
 * Execute a homogeneous batch of flat scalar PromQL expressions joined via `or`
 * with `label_replace` markers. If any GreptimeDB version rejects the combined
 * `or` plan (e.g. cold metric table schema alignment race), transparently falls
 * back to individual instant queries and caches split mode per `(db, batchId)`.
 */
async function queryPromMarkedBatch(
  batchId: string,
  items: MarkedPromItem[],
  db: string
): Promise<Record<string, number>> {
  if (items.length === 0) return {}
  const cacheKey = `${db}:${batchId}`

  if (!isBatchSplitCached(cacheKey)) {
    const joined = items.map((item) => wrapMarker(item.expr, item.key)).join(' or ')
    try {
      const samples = await queryInsightPromInstant(joined, db, 6000)
      return mapByMarker(samples)
    } catch (err) {
      // Only cache split mode for genuine PromQL planner/schema errors (HTTP 400);
      // never let transient 5xx/failover/network blips permanently degrade the session.
      if (isPromQueryPlanError(err)) {
        splitBatchCache.set(cacheKey, Date.now() + SPLIT_CACHE_TTL_MS)
      }
    }
  }

  const individual = await runWithConcurrency(
    items.map((item) => async () => {
      const samples = await queryPromInstant(item.expr, db)
      return { key: item.key, val: scalarOf(samples) }
    }),
    6
  )
  const out: Record<string, number> = {}
  individual.forEach(({ key, val }) => {
    if (val !== null) out[key] = val
  })
  return out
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
 * Probe candidate databases on the connected GreptimeDB instance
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

  const probeQueries = [
    'count(greptime_mito_region_count)',
    'count(greptime_mito_write_buffer_bytes)',
    'count(greptime_servers_http_requests_elapsed_count)',
  ]

  for (let i = 0; i < candidates.length; i += 1) {
    const db = candidates[i]
    for (let j = 0; j < probeQueries.length; j += 1) {
      // eslint-disable-next-line no-await-in-loop
      const samples = await queryPromInstant(probeQueries[j], db)
      const cnt = scalarOf(samples)
      if (cnt !== null && cnt > 0) {
        return db
      }
    }
  }
  return null
}

/**
 * Discover active Prometheus `(instance, pod)` keys and their latest actual scrape
 * timestamps (via `timestamp(...)`) in one lightweight pre-flight query. Falls back
 * to `count by (instance, pod)` on older GreptimeDB versions if needed.
 */
async function discoverPromInstances(db: string, t: TelemetryMetrics): Promise<PromDiscoveryContext> {
  const tsSamples = await queryPromInstant('max by (instance, pod) (timestamp(greptime_runtime_threads_alive))', db)
  if (tsSamples.length > 0) {
    mapByNode(tsSamples, t.perNodePromSelector, t.perNodePodByKey, t.perNodeSampleTsSec)
  } else {
    const fallbackSamples = await queryPromInstant('count by (instance, pod) (greptime_runtime_threads_alive)', db)
    mapByNode(fallbackSamples, t.perNodePromSelector, t.perNodePodByKey)
  }
  return {
    selectorByKey: t.perNodePromSelector,
    podByKey: t.perNodePodByKey,
    sampleTsSec: t.perNodeSampleTsSec,
  }
}

function buildInstancesMatcher(instances: string[], exclude = false): string {
  const unique = Array.from(new Set(instances.filter(Boolean)))
  if (unique.length === 0) return ''
  if (unique.length === 1) {
    return `${exclude ? 'instance!=' : 'instance='}"${escapePromValue(unique[0])}"`
  }
  const op = exclude ? '!~' : '=~'
  return `instance${op}"${unique.map(escapePromRegex).join('|')}"`
}

function resolveLiveRoleFragments(
  rawNodes: RawClusterNode[],
  scope: ClusterScope | undefined,
  discovery: PromDiscoveryContext
): { frontend: string; datanode: string; metasrv: string; flownode: string } {
  const classified = classifyRawClusterNodes(rawNodes, discovery)
  const activeRaw = classified.filter((c) => c.lifecycle !== 'retired').map((c) => c.raw)
  const retiredRaw = classified.filter((c) => c.lifecycle === 'retired').map((c) => c.raw)
  const activeIds = assignNodeIds(activeRaw)
  const discoveryKeys = Object.keys(discovery.selectorByKey)

  const matchRawToSelector = (node: RawClusterNode): { key: string | null; selector: string | null } => {
    const key = findNodePromKey(node, discoveryKeys, discovery.podByKey, discovery.sampleTsSec)
    return { key, selector: key ? discovery.selectorByKey[key] : null }
  }

  // Track all instances matched by active nodes across the cluster so any other discovered
  // instance can be recognized as stale/retired when using denylist mode on > 24-node clusters.
  const allActiveMatchedKeys = new Set<string>()
  const activeByRole: Record<NodeRole, Array<{ id: string; raw: RawClusterNode; key: string | null }>> = {
    STANDALONE: [],
    FRONTEND: [],
    DATANODE: [],
    METASRV: [],
    FLOWNODE: [],
  }
  activeRaw.forEach((raw, i) => {
    const { key } = matchRawToSelector(raw)
    if (key) allActiveMatchedKeys.add(key)
    activeByRole[raw.role].push({ id: activeIds[i], raw, key })
  })

  const retiredKeys = new Set<string>()
  retiredRaw.forEach((raw) => {
    const { key } = matchRawToSelector(raw)
    if (key && !allActiveMatchedKeys.has(key)) retiredKeys.add(key)
  })
  // Any discovered instance not matched by any active node is also stale (e.g. removed from cluster_info)
  discoveryKeys.forEach((k) => {
    if (!allActiveMatchedKeys.has(k) && discovery.selectorByKey[k]?.startsWith('instance=')) {
      retiredKeys.add(k)
    }
  })

  const buildForRole = (role: NodeRole, pinnedId: string | null | undefined): string => {
    const entries = activeByRole[role]

    // 1. Pinned mode: resolve directly against fresh active node list (zero 1-tick IP lag)
    if (pinnedId) {
      const pinned = entries.find((e) => e.id === pinnedId)
      if (pinned) {
        if (pinned.key && discovery.selectorByKey[pinned.key]) {
          return buildNodeMatcherFragment(discovery.selectorByKey[pinned.key])
        }
        const fallbackToken = hostWithoutPort(pinned.raw.addr) || pinned.raw.hostname || pinnedId
        return buildNodeMatcherFragment(fallbackToken)
      }
      // Pinned node retired or vanished -> fall through to live cluster All mode immediately
    }

    // 2. Cluster All mode: scope PromQL to currently active instances to eliminate 5m lookback ghost series
    const liveInstances = entries
      .map((e) => (e.key && discovery.selectorByKey[e.key]?.startsWith('instance=') ? e.key : ''))
      .filter(Boolean)

    if (liveInstances.length === 0) return ''
    if (liveInstances.length <= MAX_PROM_ALLOWLIST_NODES) {
      return buildInstancesMatcher(liveInstances, false)
    }
    const staleInstances = Array.from(retiredKeys).filter((k) => discovery.selectorByKey[k]?.startsWith('instance='))
    if (staleInstances.length > 0 && staleInstances.length <= MAX_PROM_ALLOWLIST_NODES) {
      return buildInstancesMatcher(staleInstances, true)
    }
    return ''
  }

  return {
    frontend: buildForRole('FRONTEND', scope?.pinnedFrontend),
    datanode: buildForRole('DATANODE', scope?.pinnedDatanode),
    metasrv: buildForRole('METASRV', scope?.pinnedMetasrv),
    flownode: buildForRole('FLOWNODE', null),
  }
}

/**
 * PromQL provider: fetches batched instant PromQL queries against a
 * metrics database on the connected GreptimeDB instance.
 * Supports independent per-role node pinning, live-instance filtering (preventing 5m lookback
 * double-counting across rolling upgrades/scale-in), and per-node heat strip telemetry.
 */
export async function fetchPromQLTelemetry(
  db: string,
  scopeSelectors?: PromQLScopeSelectors,
  isCluster?: boolean,
  rawNodes?: RawClusterNode[],
  scope?: ClusterScope
): Promise<TelemetryMetrics> {
  const clusterMode = Boolean(isCluster)
  const t = createEmptyTelemetry()

  let feFrag = buildNodeMatcherFragment(scopeSelectors?.frontend)
  let dnFrag = buildNodeMatcherFragment(scopeSelectors?.datanode)
  let msFrag = buildNodeMatcherFragment(scopeSelectors?.metasrv)
  let flFrag = ''

  let preflightDiscovered = false
  if (clusterMode && rawNodes && rawNodes.length > 0) {
    const discovery = await discoverPromInstances(db, t)
    preflightDiscovered = true
    const resolved = resolveLiveRoleFragments(rawNodes, scope, discovery)
    feFrag = resolved.frontend
    dnFrag = resolved.datanode
    msFrag = resolved.metasrv
    flFrag = resolved.flownode
  }

  const fe = (extra = '') => buildSelector(feFrag, extra)
  const dn = (extra = '') => buildSelector(dnFrag, extra)
  const ms = (extra = '') => buildSelector(msFrag, extra)
  const fl = (extra = '') => buildSelector(flFrag, extra)

  // Batch 1: Flat scalar rates & ingress metrics (Frontend-scoped; no nested `or`)
  const batchScalarIngressItems: MarkedPromItem[] = [
    { key: 'ingest_rows', expr: `sum(rate(greptime_table_operator_ingest_rows${fe()}[1m]))` },
    { key: 'prw_samples', expr: `sum(rate(greptime_servers_prometheus_remote_write_samples${fe()}[1m]))` },
    { key: 'otlp_m', expr: `sum(rate(greptime_frontend_otlp_metrics_rows${fe()}[1m]))` },
    { key: 'otlp_l', expr: `sum(rate(greptime_frontend_otlp_logs_rows${fe()}[1m]))` },
    { key: 'otlp_t', expr: `sum(rate(greptime_frontend_otlp_traces_rows${fe()}[1m]))` },
    { key: 'logs_http', expr: `sum(rate(greptime_servers_http_logs_ingestion_counter${fe()}[1m]))` },
    { key: 'logs_loki', expr: `sum(rate(greptime_servers_loki_logs_ingestion_counter${fe()}[1m]))` },
    { key: 'logs_es', expr: `sum(rate(greptime_servers_elasticsearch_logs_docs_count${fe()}[1m]))` },
    {
      key: 'http_qps',
      expr: `sum(rate(greptime_servers_http_requests_elapsed_count${fe('path!~"/health|/metrics|/config"')}[1m]))`,
    },
    { key: 'grpc_qps', expr: `sum(rate(greptime_servers_grpc_db_request_elapsed_count${fe()}[1m]))` },
    {
      key: 'grpc_qps_fb',
      expr: `sum(rate(greptime_servers_grpc_requests_elapsed_count${fe(
        'path!~"/greptime.v1.HealthCheck.*|/greptime.v1.flow.*|/arrow.flight.protocol.FlightService/DoGet"'
      )}[1m]))`,
    },
    { key: 'mysql_qps', expr: `sum(rate(greptime_servers_mysql_query_elapsed_count${fe()}[1m]))` },
    { key: 'pg_qps', expr: `sum(rate(greptime_servers_postgres_query_elapsed_count${fe()}[1m]))` },
    { key: 'http_sql_qps', expr: `sum(rate(greptime_servers_http_sql_elapsed_count${fe()}[1m]))` },
    { key: 'promql_qps', expr: `sum(rate(greptime_servers_http_prometheus_promql_elapsed_count${fe()}[1m]))` },
    { key: 'promql_qps_fb', expr: `sum(rate(greptime_servers_http_promql_elapsed_count${fe()}[1m]))` },
    { key: 'grpc_qry_qps', expr: `sum(rate(greptime_frontend_grpc_handle_query_elapsed_count${fe()}[1m]))` },
    { key: 'srv_err', expr: `sum(rate(greptime_servers_error${fe()}[1m]))` },
    {
      key: 'http_5xx',
      expr: `sum(rate(greptime_servers_http_requests_elapsed_count${fe(
        'path!~"/health|/metrics|/config",code=~"5.."'
      )}[1m]))`,
    },
  ]

  // Batch 2: Flat Frontend admission, PRW batcher, operator, metadata cache, runtime gauges
  const batchFrontendGaugeItems: MarkedPromItem[] = [
    { key: 'mysql_conns', expr: `sum(greptime_servers_mysql_connection_count${fe()})` },
    { key: 'pg_conns', expr: `sum(greptime_servers_postgres_connection_count${fe()})` },
    { key: 'req_mem_use', expr: `sum(greptime_servers_request_memory_in_use_bytes${fe()})` },
    { key: 'req_mem_lim', expr: `sum(greptime_servers_request_memory_limit_bytes${fe()})` },
    { key: 'req_mem_rej', expr: `sum(rate(greptime_servers_request_memory_rejected_total${fe()}[1m]))` },
    { key: 'auth_fail', expr: `sum(rate(greptime_servers_auth_failure_count${fe()}[1m]))` },
    { key: 'prw_pending', expr: `sum(greptime_prom_store_pending_rows${fe()})` },
    { key: 'prw_batches', expr: `sum(greptime_prom_store_pending_batches${fe()})` },
    { key: 'prw_drop', expr: `sum(rate(greptime_pending_rows_flush_dropped_rows${fe()}[1m]))` },
    { key: 'prw_fail', expr: `sum(rate(greptime_pending_rows_flush_failures${fe()}[1m]))` },
    { key: 'bulk_bps', expr: `sum(rate(greptime_table_operator_bulk_insert_message_size_sum${fe()}[1m]))` },
    { key: 'auto_ddl', expr: `sum(rate(greptime_table_operator_create_alter_on_demand_count${fe()}[1m]))` },
    { key: 'auto_ddl_fb', expr: `sum(rate(greptime_table_operator_create_table_count${fe()}[1m]))` },
    { key: 'flow_mirror', expr: `sum(rate(greptime_table_operator_mirror_rows${fe()}[1m]))` },
    { key: 'qry_mem', expr: `sum(greptime_query_memory_pool_usage_bytes${fe()})` },
    { key: 'qry_mem_rej', expr: `sum(rate(greptime_query_memory_pool_rejected_total${fe()}[1m]))` },
    { key: 'ms_regions_fb', expr: `sum(greptime_query_merge_scan_regions${fe()})` },
    { key: 'ms_err', expr: `sum(rate(greptime_query_merge_scan_errors_total${fe()}[1m]))` },
    { key: 'fb_err', expr: `sum(rate(greptime_push_down_fallback_errors_total${fe()}[1m]))` },
    {
      key: 'dyn_filter_fb',
      expr: `sum(rate(greptime_grpc_region_request_count${fe('request_type="RemoteDynFilter"')}[1m]))`,
    },
    {
      key: 'meta_cache_get',
      expr: `sum(rate(greptime_meta_cache_container_cache_get${fe(
        'name=~"table_route_cache|partition_info_cache|table_info_cache|table_cache"'
      )}[1m]))`,
    },
    {
      key: 'meta_cache_miss',
      expr: `sum(rate(greptime_meta_cache_container_cache_miss${fe(
        'name=~"table_route_cache|partition_info_cache|table_info_cache|table_cache"'
      )}[1m]))`,
    },
    { key: 'f9_poll_qps', expr: `sum(rate(greptime_query_stage_elapsed_count${fe('stage="merge_scan_poll"')}[1m]))` },
    { key: 'thr_alive', expr: `sum(greptime_runtime_threads_alive${dn()})` },
    { key: 'thr_idle', expr: `sum(greptime_runtime_threads_idle${dn()})` },
  ]

  // Batch 3: Flat Datanode gauges & counters (Datanode-scoped) + Flownode
  const batchDatanodeScalarItems: MarkedPromItem[] = [
    { key: 'wb_bytes', expr: `sum(greptime_mito_write_buffer_bytes${dn()})` },
    { key: 'active_series', expr: `sum(greptime_mito_memtable_active_series_count${dn()})` },
    { key: 'field_builders', expr: `sum(greptime_mito_memtable_field_builder_count${dn()})` },
    { key: 'mito_regions', expr: `sum(greptime_mito_region_count${dn()})` },
    { key: 'metric_logical', expr: `sum(greptime_metric_engine_logical_region_count${dn()})` },
    { key: 'metric_physical', expr: `sum(greptime_metric_engine_physical_region_count${dn()})` },
    { key: 'mito_write_rows', expr: `sum(rate(greptime_mito_write_rows_total${dn('type!="delete"')}[1m]))` },
    { key: 'region_fail', expr: `sum(rate(greptime_datanode_region_request_fail_count${dn()}[1m]))` },
    { key: 'write_reject', expr: `sum(rate(greptime_mito_write_reject_total${dn()}[1m]))` },
    { key: 'write_stall', expr: `sum(rate(greptime_mito_write_stall_total${dn()}[1m]))` },
    { key: 'flush_inflight', expr: `sum(greptime_mito_inflight_flush_count${dn()})` },
    { key: 'flush_bps', expr: `sum(rate(greptime_mito_flush_bytes_total${dn()}[1m]))` },
    { key: 'flush_fail', expr: `sum(rate(greptime_mito_flush_failure_total${dn()}[1m]))` },
    { key: 'compact_inflight', expr: `sum(greptime_mito_inflight_compaction_count${dn()})` },
    { key: 'compact_mem_use', expr: `sum(greptime_mito_compaction_memory_in_use_bytes${dn()})` },
    { key: 'compact_mem_lim', expr: `sum(greptime_mito_compaction_memory_limit_bytes${dn()})` },
    { key: 'compact_fail', expr: `sum(rate(greptime_mito_compaction_failure_total${dn()}[1m]))` },
    { key: 'scan_mem', expr: `sum(greptime_mito_scan_memory_usage_bytes${dn()})` },
    { key: 'read_rows', expr: `sum(rate(greptime_mito_read_rows_return_sum${dn()}[1m]))` },
    { key: 'read_rows_fb', expr: `sum(rate(greptime_mito_read_rows_total${dn('type!="compaction"')}[1m]))` },
    { key: 'mito_scan_qps', expr: `sum(rate(greptime_mito_read_stage_elapsed_count${dn('stage="scan"')}[1m]))` },
    { key: 'scan_rej', expr: `sum(rate(greptime_mito_scan_requests_rejected_total${dn()}[1m]))` },
    { key: 'scan_exh', expr: `sum(rate(greptime_mito_scan_memory_exhausted_total${dn()}[1m]))` },
    { key: 'index_create_rows', expr: `sum(rate(greptime_index_create_rows_total${dn()}[1m]))` },
    { key: 'wal_raft_bps', expr: `sum(rate(raft_engine_write_size_sum${dn()}[1m]))` },
    { key: 'opendal_err', expr: `sum(rate(opendal_operation_errors_total${dn('error!="NotFound"')}[1m]))` },
    { key: 'gc_runs', expr: `sum(rate(greptime_mito_gc_runs_total${dn()}[1m]))` },
    { key: 'gc_err', expr: `sum(rate(greptime_mito_gc_errors_total${dn()}[1m]))` },
    { key: 'flow_tasks', expr: `sum(greptime_flow_task_count${fl()})` },
    { key: 'flow_dirty', expr: `sum(greptime_flow_batching_engine_bulk_mark_time_window${fl()})` },
    { key: 'flow_err', expr: `sum(rate(greptime_flow_batching_error_count${fl()}[1m]))` },
  ]

  // Latency P99 histograms & ratio queries run individually (never `or`-chained across tables)
  // to stay compatible with GreptimeDB v1.0–v1.1 PromQL planner (pre-#8504) and schema races.
  const latencyTasks: Array<() => Promise<PromVectorSample[]>> = [
    () =>
      queryPromInstant(
        `histogram_quantile(0.99, sum by (le) (rate(greptime_servers_http_requests_elapsed_bucket${fe(
          'path!~"/health|/metrics|/config"'
        )}[1m])))`,
        db
      ),
    () =>
      queryPromInstant(
        `histogram_quantile(0.99, sum by (le) (rate(greptime_servers_grpc_db_request_elapsed_bucket${fe()}[1m])))`,
        db
      ),
    () =>
      queryPromInstant(
        `histogram_quantile(0.99, sum by (le) (rate(greptime_servers_grpc_requests_elapsed_bucket${fe(
          'path!~"/greptime.v1.HealthCheck.*|/greptime.v1.flow.*"'
        )}[1m])))`,
        db
      ),
    () =>
      queryPromInstant(
        `histogram_quantile(0.99, sum by (le) (rate(greptime_meta_cache_container_load_cache_bucket${fe(
          'name=~"table_route_cache|partition_info_cache|table_info_cache|table_cache"'
        )}[1m])))`,
        db
      ),
    () =>
      queryPromInstant(
        `histogram_quantile(0.99, sum by (le) (rate(greptime_catalog_kv_get_remote_bucket${fe()}[1m])))`,
        db
      ),
    () =>
      queryPromInstant(
        `histogram_quantile(0.99, sum by (le) (rate(greptime_mito_read_stage_elapsed_bucket${dn(
          'stage="scan"'
        )}[1m])))`,
        db
      ),
    () =>
      queryPromInstant(
        `histogram_quantile(0.99, sum by (le) (rate(raft_engine_sync_log_duration_seconds_bucket${dn()}[1m])))`,
        db
      ),
    () =>
      queryPromInstant(
        `histogram_quantile(0.99, sum by (le) (rate(greptime_manifest_op_elapsed_bucket${dn()}[1m])))`,
        db
      ),
    () =>
      queryPromInstant(
        `sum(rate(greptime_flow_batching_engine_query_time_secs_sum${fl()}[1m])) / sum(rate(greptime_flow_batching_engine_query_time_secs_count${fl()}[1m]))`,
        db
      ),
    () =>
      queryPromInstant(
        `sum(rate(greptime_query_merge_scan_regions_sum${fe()}[1m])) / sum(rate(greptime_query_merge_scan_regions_count${fe()}[1m]))`,
        db
      ),
    // Keep `greptime_query_remote_dyn_filter_update_rpc_total` isolated from `batchFrontendGauges`:
    // its lazily-added `status` tag column can trigger a transient logical-vs-physical cache race
    // in GreptimeDB v1.2–v1.4 multi-Frontend clusters (`No field named status.`).
    () => queryPromInstant(`sum(rate(greptime_query_remote_dyn_filter_update_rpc_total${fe()}[1m]))`, db),
  ]

  const baseVectorTasks: Array<() => Promise<PromVectorSample[]>> = [
    ...latencyTasks,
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
    () => queryPromInstant(`sum by (direction) (rate(greptime_flow_processed_rows${fl()}[1m]))`, db),
  ]

  // Cluster-only flat scalar batches (zero overhead in standalone mode; no histograms or nested `or`)
  const batchMetasrvItems: MarkedPromItem[] = [
    { key: 'meta_hb_conn', expr: `sum(greptime_meta_heartbeat_connection_num${ms()})` },
    { key: 'meta_hb_recv', expr: `sum(rate(greptime_meta_heartbeat_recv${ms()}[1m]))` },
    { key: 'meta_hb_drop', expr: `sum(rate(greptime_meta_heartbeat_dropped${ms()}[1m]))` },
    { key: 'meta_inactive', expr: `sum(greptime_meta_inactive_regions${ms()})` },
    { key: 'meta_mig_rate', expr: `sum(rate(greptime_meta_region_migration_execute${ms()}[1m]))` },
    { key: 'meta_mig_fail', expr: `sum(rate(greptime_meta_region_migration_fail${ms()}[1m]))` },
    { key: 'meta_kv_hit', expr: `sum(rate(greptime_meta_kv_cache_hit${ms()}[1m]))` },
    { key: 'meta_kv_miss', expr: `sum(rate(greptime_meta_kv_cache_miss${ms()}[1m]))` },
    { key: 'meta_gc_cand', expr: `sum(greptime_metasrv_gc_candidate_regions${ms()})` },
    { key: 'meta_gc_fail', expr: `sum(rate(greptime_metasrv_gc_failed_regions_total${ms()}[1m]))` },
    { key: 'meta_bal', expr: `sum(rate(greptime_region_balancer_actions_total${ms()}[1m]))` },
  ]

  const batchClusterExtraItems: MarkedPromItem[] = [
    { key: 'f10_send', expr: `sum(rate(greptime_frontend_heartbeat_send_count${fe()}[1m]))` },
    { key: 'f10_fail', expr: `sum(rate(greptime_frontend_heartbeat_recv_count${fe('result!~"ok|success"')}[1m]))` },
    // `greptime_last_received_heartbeat_lease_elapsed` is recorded in milliseconds in GreptimeDB
    { key: 'd15_elapsed_ms', expr: `max(greptime_last_received_heartbeat_lease_elapsed${dn()})` },
    { key: 'd15_leader', expr: `sum(greptime_heartbeat_region_leases${dn('region_role="leader"')})` },
    { key: 'd15_leader_fb', expr: `sum(greptime_heartbeat_region_leases${dn('role="leader"')})` },
    { key: 'd15_follower', expr: `sum(greptime_heartbeat_region_leases${dn('region_role="follower"')})` },
    { key: 'd15_follower_fb', expr: `sum(greptime_heartbeat_region_leases${dn('role="follower"')})` },
    { key: 'd15_expired', expr: `sum(greptime_lease_expired_region${dn()})` },
    { key: 'rc_running', expr: 'sum(greptime_compactor_running_jobs)' },
    { key: 'rc_max', expr: 'sum(greptime_compactor_max_background_jobs)' },
    { key: 'rc_queued', expr: 'sum(greptime_compactor_queued_jobs)' },
    { key: 'rc_l0_bps', expr: 'sum(rate(greptime_mito_remote_compaction_l0_input_bytes_total[1m]))' },
  ]

  const clusterVectorTasks: Array<() => Promise<PromVectorSample[]>> = isCluster
    ? [
        () =>
          queryPromInstant(
            `histogram_quantile(0.99, sum by (le) (rate(greptime_meta_handler_execute_bucket${ms()}[1m])))`,
            db
          ),
        () =>
          queryPromInstant(
            `histogram_quantile(0.99, sum by (le) (rate(greptime_meta_leader_cache_kv_load_bucket${ms()}[1m])))`,
            db
          ),
        () =>
          queryPromInstant(
            `histogram_quantile(0.99, sum by (le) (rate(greptime_grpc_region_request_bucket${fe()}[1m])))`,
            db
          ),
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
        // Unfiltered per-node discovery (skipped if pre-flight discovery already ran) + breakdown
        () =>
          preflightDiscovered
            ? Promise.resolve([])
            : queryPromInstant('count by (instance, pod) (greptime_runtime_threads_alive)', db),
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

  const [m1, m2, m3, mm, me, allVectors] = await Promise.all([
    queryPromMarkedBatch('scalar_ingress', batchScalarIngressItems, db),
    queryPromMarkedBatch('frontend_gauges', batchFrontendGaugeItems, db),
    queryPromMarkedBatch('datanode_scalars', batchDatanodeScalarItems, db),
    isCluster ? queryPromMarkedBatch('metasrv', batchMetasrvItems, db) : Promise.resolve({} as Record<string, number>),
    isCluster
      ? queryPromMarkedBatch('cluster_extras', batchClusterExtraItems, db)
      : Promise.resolve({} as Record<string, number>),
    runWithConcurrency([...baseVectorTasks, ...clusterVectorTasks], 8),
  ])

  const [
    sHttpP99,
    sGrpcP99,
    sGrpcP99Fb,
    sMetaLoadP99,
    sMetaLoadP99Fb,
    sMitoScanP99,
    sWalP99,
    sManifestP99,
    sFlowP99,
    sMsRegionsDiv,
    sDynFilter,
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
  ] = allVectors

  const g = (m: Record<string, number>, k: string) => (m[k] !== undefined ? m[k] : null)
  const gFb = (m: Record<string, number>, primary: string, fallback: string) => g(m, primary) ?? g(m, fallback)
  const sMs = (samples: PromVectorSample[]) => {
    const v = scalarOf(samples)
    return v !== null ? v * 1000 : null
  }

  t.ingestRowsRate = g(m1, 'ingest_rows')
  t.prwSamplesRate = g(m1, 'prw_samples')
  t.otlpMetricsRate = g(m1, 'otlp_m')
  t.otlpLogsRate = g(m1, 'otlp_l')
  t.otlpTracesRate = g(m1, 'otlp_t')
  t.logsHttpRate = g(m1, 'logs_http')
  t.lokiLogsRate = g(m1, 'logs_loki')
  t.esDocsRate = g(m1, 'logs_es')
  t.httpQps = g(m1, 'http_qps')
  t.grpcQps = gFb(m1, 'grpc_qps', 'grpc_qps_fb')
  t.mysqlQps = g(m1, 'mysql_qps')
  t.pgQps = g(m1, 'pg_qps')
  t.httpSqlQps = g(m1, 'http_sql_qps')
  t.promqlQps = gFb(m1, 'promql_qps', 'promql_qps_fb')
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
  t.autoDdlRate = gFb(m2, 'auto_ddl', 'auto_ddl_fb')
  t.flowMirrorRate = g(m2, 'flow_mirror')
  t.queryMemUsageBytes = g(m2, 'qry_mem')
  t.queryMemRejectedRate = g(m2, 'qry_mem_rej')
  t.mergeScanRegions = scalarOf(sMsRegionsDiv) ?? g(m2, 'ms_regions_fb')
  t.mergeScanErrorsRate = g(m2, 'ms_err')
  t.pushdownFallbackErrorsRate = g(m2, 'fb_err')
  t.dynFilterRate = scalarOf(sDynFilter) ?? g(m2, 'dyn_filter_fb')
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
  t.readRowsRate = gFb(m3, 'read_rows', 'read_rows_fb')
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

  t.httpP99Ms = sMs(sHttpP99)
  t.grpcP99Ms = sMs(sGrpcP99) ?? sMs(sGrpcP99Fb)
  t.catalogKvRemoteP99Ms = sMs(sMetaLoadP99) ?? sMs(sMetaLoadP99Fb)
  t.mitoScanP99Ms = sMs(sMitoScanP99)
  t.walSyncP99Ms = sMs(sWalP99)
  t.manifestP99Ms = sMs(sManifestP99)
  t.flowBatchQueryP99Ms = sMs(sFlowP99)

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

  if (isCluster && allVectors.length >= baseVectorTasks.length + 12) {
    const [
      sMetaHandlerP99,
      sMetaLeaderLoadP99,
      sF9P99,
      sF9Types,
      sD1Types,
      sD1P99,
      sNodeDiscovery,
      sPerNodeWb,
      sPerNodeStall,
      sPerNodeReqMem,
      sPerNodeErr,
      sPerNodeWait,
    ] = allVectors.slice(baseVectorTasks.length)

    t.metaHbConns = g(mm, 'meta_hb_conn')
    t.metaHbRecvRate = g(mm, 'meta_hb_recv')
    t.metaHbDroppedRate = g(mm, 'meta_hb_drop')
    t.metaHandlerP99Ms = sMs(sMetaHandlerP99)
    t.metaInactiveRegions = g(mm, 'meta_inactive')
    t.metaMigrationRate = g(mm, 'meta_mig_rate')
    t.metaMigrationFailRate = g(mm, 'meta_mig_fail')
    const kvHit = mm.meta_kv_hit ?? 0
    const kvMiss = mm.meta_kv_miss ?? 0
    if (kvHit + kvMiss > 0) {
      t.metaKvCacheHitPct = (kvHit / (kvHit + kvMiss)) * 100
    }
    t.metaLeaderCacheLoadP99Ms = sMs(sMetaLeaderLoadP99)
    t.metaGcCandidateRegions = g(mm, 'meta_gc_cand')
    t.metaGcFailedRate = g(mm, 'meta_gc_fail')
    t.metaBalancerActionsRate = g(mm, 'meta_bal')

    t.f9GrpcQpsByType = mapByLabel(sF9Types, 'request_type')
    t.f9GrpcP99Ms = sMs(sF9P99)
    t.f10HbSendRate = g(me, 'f10_send')
    t.f10HbRecvFailRate = g(me, 'f10_fail')
    t.d15LeaseElapsedSec = me.d15_elapsed_ms !== undefined ? me.d15_elapsed_ms / 1000 : null
    t.d15LeaderLeases = gFb(me, 'd15_leader', 'd15_leader_fb')
    t.d15FollowerLeases = gFb(me, 'd15_follower', 'd15_follower_fb')
    t.d15ExpiredRegions = g(me, 'd15_expired')
    t.compactorRunningJobs = g(me, 'rc_running')
    t.compactorMaxJobs = g(me, 'rc_max')
    t.compactorQueuedJobs = g(me, 'rc_queued')
    t.compactorL0InputBytesRate = g(me, 'rc_l0_bps')

    t.regionReqQpsByType = mapByLabel(sD1Types, 'datanode_region_request_type')
    t.regionReqP99MsByType = secMapToMs(mapByLabel(sD1P99, 'datanode_region_request_type'))

    // Populate universal node selector registry first so all roles get exact instance/pod matchers
    if (!preflightDiscovered) {
      mapByNode(sNodeDiscovery, t.perNodePromSelector, t.perNodePodByKey)
    }
    t.perNodeWriteBufferBytes = mapByNode(sPerNodeWb, t.perNodePromSelector, t.perNodePodByKey)
    t.perNodeStalling = mapByNode(sPerNodeStall, t.perNodePromSelector, t.perNodePodByKey)
    t.perNodeReqMemPct = mapByNode(sPerNodeReqMem, t.perNodePromSelector, t.perNodePodByKey)
    t.perNodeErrorRate = mapByNode(sPerNodeErr, t.perNodePromSelector, t.perNodePodByKey)
    t.perNodeMaxWorkerWaitMs = secMapToMs(mapByNode(sPerNodeWait, t.perNodePromSelector, t.perNodePodByKey))
  }

  return t
}

async function queryPromRange(
  query: string,
  startSec: number,
  endSec: number,
  stepSec: number,
  db: string
): Promise<TrendPoint[]> {
  try {
    const result = await queryInsightPromRange(query, startSec, endSec, stepSec, db, 8000)
    if (result.length === 0) return []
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

/**
 * Fetch historical trend points via PromQL `query_range` for L3 Drawer.
 * Starts with 1h @ 60s step, and automatically falls back to a fine-grained
 * 10m @ 10s step window on newly started clusters with < 2 points in the 1h view.
 */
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
  const oneHourPoints = await queryPromRange(query, endSec - 3600, endSec, 60, db)
  if (oneHourPoints.length >= 2) {
    return oneHourPoints
  }

  const finePoints = await queryPromRange(query, endSec - 600, endSec, 10, db)
  return finePoints.length >= oneHourPoints.length ? finePoints : oneHourPoints
}
