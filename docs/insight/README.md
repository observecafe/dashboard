# Insight — Live Architecture Telemetry

English | [简体中文](./README.zh-CN.md)

**Insight** (`Dashboard → Insight` / `透视`) provides a real-time architectural telemetry view of a running GreptimeDB instance or distributed cluster, requiring **zero GreptimeDB backend modifications** and remaining compatible across Standalone and Multi-Node Cluster deployments.

## Key Capabilities

- **Adaptive Standalone & Cluster Layouts**:
  - **Standalone**: Renders a focused single-process view (`.process-shell`, Local Control Plane, embedded Frontend/Datanode/Flownode, 5 background tasks, automatic `/metrics` ring-buffer delta engine + `/config` reference limit probe).
  - **Multi-Node Cluster**: Automatically activates the `Metasrv` control plane (`M1–M5`), per-role `NodeHeatStrip` (`N <= 12` direct pills, `N > 12` Top-K unhealthy + `+N healthy` compaction), anti-averaging worst-node hotspot banners, independent per-role node pinning (`Metasrv` / `Frontend` / `Datanode`), sortable/searchable `NodeMatrixDrawer`, `F9`/`F10`/`D15` distributed cards, and optional `RemoteCompactorBar`.
- **Storage Backend Auto-Detection & Soft Quota**:
  - Automatically detects OpenDAL backend (`S3`, `OSS`, `GCS`, `Azure`, `Local FS`), displays object storage as **Elastic** by default with an optional configurable **Soft Quota (GB)** watermark, and tracks local Write Cache usage.
- **L0–L5 Watermark Health & Drill-Down**:
  - Color-coded health states (`Idle`, `Low`, `Healthy`, `Elevated`, `High`, `Critical`) across cards, animated throughput pipes, stale/offline heartbeat detection (`cluster_info.active_time`), L3 `DetailDrawer` with 1h PromQL trend sparklines, and deep links to **Metrics Query** and **Visualization (Perses)**.
- **Resilient Data Source Fallback**:
  - Supports `Auto`, `PromQL · <metrics_db>`, `/metrics (Direct)`, and graceful `SQL Only` degradation, with progressive first paint from `information_schema`.

---

## Architecture & Data Collection

### Overall Frontend Architecture

Insight is built entirely inside GreptimeDB Dashboard using a four-layer unidirectional pipeline that normalizes heterogeneous data sources into a single canonical `TelemetryMetrics` model before computing watermarks and rendering either the Standalone or Cluster layout:

```mermaid
flowchart LR
  subgraph API["1. API Layer (src/api/insight.ts)"]
    SQL["POST /v1/sql (editorAPI)"]
    PROM["GET /v1/prometheus/api/v1/query & query_range"]
    METRICS["GET /metrics (Prometheus text)"]
    CFG["GET /config (Running TOML)"]
  end

  subgraph PROVIDERS["2. Data Providers (insight/providers/)"]
    INFO["info-schema-provider.ts (Schema-driven discovery)"]
    DIRECT["direct-metrics-provider.ts + MetricsRingBuffer"]
    PROMP["promql-provider.ts (Batched + self-healing split)"]
  end

  subgraph ENGINE["3. Snapshot & Watermark Engine"]
    BAG["Canonical TelemetryMetrics (telemetry.ts)"]
    SNAP["snapshot-builder.ts + cluster-snapshot-builder.ts"]
    WM["L0-L5 Watermarks & Anti-Averaging (watermarks.ts)"]
  end

  subgraph UI["4. Orchestrator & Adaptive UI"]
    HOOK["use-insight-engine.ts & use-insight-settings.ts"]
    VIEW["index.vue (Standalone .process-shell / Cluster .cluster-shell)"]
    DRAWER["L3 DetailDrawer & NodeMatrixDrawer"]
  end

  SQL --> INFO
  METRICS --> DIRECT
  CFG --> DIRECT
  PROM --> PROMP

  DIRECT --> BAG
  PROMP --> BAG
  INFO --> SNAP
  BAG --> SNAP
  WM --> SNAP

  SNAP --> HOOK
  HOOK --> VIEW
  HOOK --> DRAWER
```

**Module Responsibilities**:

- **`src/api/insight.ts`**: Centralizes all HTTP calls (`/v1/sql`, `/v1/prometheus/api/v1/{query,query_range}`, `/metrics`, `/config`) with `suppressErrorToast: true` and bounded timeouts so background telemetry polling never disrupts other Dashboard pages.
- **`info-schema-provider.ts`**: Queries `information_schema.columns` once per host to discover available system tables and columns across GreptimeDB versions, then concurrently fetches `cluster_info`, `region_statistics`, `schemata`, `tables`, `procedure_info`, `flows`, `compaction_tasks` (`v1.4+`), and `process_list` (auto-disabled with 1h TTL via `@/utils/storage` when unsupported on distributed topologies).
- **`direct-metrics-provider.ts` + `prom-text-parser.ts`**: Parses Prometheus text exposition (`0.0.4`) into a 60-frame in-memory `MetricsRingBuffer` to compute reset-safe counter rates, histogram averages (`Δsum / Δcount`), linearly interpolated P99 quantiles, and live in-session sparklines directly in the browser. Also implements section-aware TOML parsing for `GET /config` (`parseRunningConfigLimits`).
- **`promql-provider.ts`**: Auto-discovers where GreptimeDB self-monitoring metrics are stored, runs concurrency-bounded PromQL waves with independent `histogram_quantile` / ratio queries, self-healing `or`-batch splitting, per-role node scoping (`pod` / `instance`), and adaptive trend range queries (`1h @ 60s` with `10m @ 10s` fallback for newly started clusters).
- **`telemetry.ts` + `snapshot-builder.ts` + `cluster-snapshot-builder.ts`**: Merges `InfoSchemaData`, `TelemetryMetrics`, and persisted `InsightLimits` into an immutable `InsightSnapshot` containing L0–L5 health levels, animated flow pipe metrics, per-node heat scores, worst-node hotspot rollups, offline node detection, alerts, and L3 drawer detail rows.
- **`use-insight-engine.ts`**: Coordinates polling lifecycle (`5s` / `10s` / `30s` / paused), `Auto` source resolution, progressive first paint, fast 2s second sample on `/metrics`, tab-visibility pause/resume (`document.hidden`), independent role pinning, and cache resets on host switches.

### Data Source Resolution & Mode Comparison

```mermaid
flowchart TD
  START["Poll Tick Starts"] --> INFO["Fetch information_schema (cluster_info + region_statistics)"]
  INFO --> MODE{"deployMode from cluster_info"}

  MODE -- "Standalone (1 STANDALONE node)" --> S1["Try GET /metrics -> MetricsRingBuffer"]
  S1 -- "OK" --> S_DIR["Active: /metrics (Direct) + optional /config probe"]
  S1 -- "404 / Unreachable" --> S2["Probe PromQL Metrics DB"]
  S2 -- "Found DB" --> S_PROM["Active: PromQL · db"]
  S2 -- "None" --> SQL_ONLY["Active: SQL Only (degraded)"]

  MODE -- "Cluster (>1 nodes or distributed roles)" --> C0["Progressive First Paint (Topology & Storage)"]
  C0 --> C1["Probe PromQL Metrics DB (greptime_metrics, etc.)"]
  C1 -- "Found DB" --> C_PROM["Active: PromQL · db (Full Cluster + Per-Node Pinning)"]
  C1 -- "None" --> C2["Fallback: Try connected Frontend GET /metrics"]
  C2 -- "OK" --> C_DIR["Active: /metrics (Connected FE + Cluster PromQL Hint)"]
  C2 -- "404 / Unreachable" --> SQL_ONLY
```

| Dimension | Standalone Mode | Multi-Node Cluster Mode |
| --- | --- | --- |
| **Topology Detection** | `cluster_info` has 1 `STANDALONE` row | `cluster_info` has `> 1` rows or distributed roles (`METASRV` / `FRONTEND` / `DATANODE` / `FLOWNODE`) |
| **Primary Telemetry Path** | `GET /metrics` directly from the running node (zero external Prometheus required) | PromQL against self-monitoring DB (e.g. `greptime_metrics` populated by Prometheus `remote_write`) |
| **Rate & P99 Computation** | Browser-side `MetricsRingBuffer` (60-frame sliding window, fast 2s 2nd sample for instant rates) | Server-side PromQL `rate(...[1m])` and `histogram_quantile(0.99, ...)` over scraped series |
| **Metadata & Storage** | `information_schema` (`cluster_info`, `region_statistics`, `schemata`, `tables`, `procedure_info`, `flows`, `process_list`) | Same schema-driven `information_schema` queries + JSON `node_status` parsing (`is_leader`, `leader_regions`, `workloads`) & `active_time` offline check |
| **Capacity Reference Limits** | Built-in `GET /config` auto-probe (`[storage]` / `[region_engine.mito]` / `[query]`) + manual **Limits** modal | Manual **Limits** modal (per-node limit auto-scaled by Datanode count in `All` view) + native `*_limit_bytes` / `cache_capacity_bytes` gauges |
| **Scope & Drill-Down** | Single-process view; L3 `DetailDrawer` trend reads ring buffer (up to 10m) | Cluster `All` view with anti-averaging worst-node hotspot + independent `Metasrv` / `Frontend` / `Datanode` pod pinning; L3 `DetailDrawer` runs `query_range` (`1h @ 60s` → `10m @ 10s`) |

#### Standalone Collection Flow (Step-by-Step)

1. **Metadata Snapshot**: `fetchInfoSchemaData()` discovers supported `information_schema` columns once per host and fetches process identity, CPU/Memory, database/table/region counts, SST/Index/Manifest/Memtable sizes, flows, and active queries.
2. **Direct `/metrics` Ring Buffer**: `DirectMetricsProvider.sample()` fetches raw Prometheus text from `GET /metrics` and pushes the parsed frame into `MetricsRingBuffer`. After the initial frame, `use-insight-engine.ts` triggers a fast follow-up sample 2 seconds later so delta rates (`rows/s`, `QPS`, `B/s`) and P99 latencies populate immediately, then switches to the configured polling interval (default `10s`).
3. **Optional `/config` Limit Auto-Probe**: Clicking **Limits → Detect from `/config`** calls `GET /config` and parses `[storage]`, `[region_engine.mito]`, and `[query]` sections to populate `writeBufferMB`, `queryMemoryMB`, `scanMemoryMB`, and (only when write/read cache is enabled) `writeCacheGB`.
4. **Focused UI Rendering**: Cluster-only modules (`MetasrvBar`, `NodeHeatStrip`, `F9`/`F10`, `D15 LEASE`, `RemoteCompactorBar`) stay hidden, rendering `.process-shell` with Local Control Plane and 5 background tasks.

#### Cluster Collection Flow (Step-by-Step)

1. **External Scrape Prerequisite (Standard Self-Monitoring)**: A Prometheus / VictoriaMetrics / OTel collector scrapes `/metrics` from every `Metasrv`, `Frontend`, `Datanode`, `Flownode`, and optional `Compactor` node (preserving `pod` / `instance` labels) and remote-writes the series into a GreptimeDB metrics database (commonly `greptime_metrics`).
2. **Progressive First Paint**: `fetchInfoSchemaData()` queries `information_schema.cluster_info` and `region_statistics` first, immediately painting the cluster topology, Metasrv leader, node counts, and storage composition while PromQL waves run in parallel.
3. **Metrics DB Auto-Discovery**: In `Auto` mode, `probeMetricsDatabase()` checks candidate databases (`greptime_metrics`, `greptime_private`, `metrics`, `public`, or any `*metric*` DB) sequentially using lightweight `count(...)` queries.
4. **Scoped & Unfiltered PromQL Waves**: `fetchPromQLTelemetry()` runs concurrency-bounded waves (`concurrency = 8`):
   - **Scoped role telemetry**: Flat scalar batches (`scalar_ingress`, `frontend_gauges`, `datanode_scalars`, `metasrv`, `cluster_extras`), independent P99/ratio queries, stage waterfalls, workers, caches, and OpenDAL metrics — automatically scoped by `pod="..."` / `instance="..."` when a role is pinned.
   - **Unfiltered per-node telemetry**: Cluster-wide `by (instance, pod)` queries (`runtime_threads_alive`, `write_buffer_bytes`, `write_stalling_count`, `request_memory`, `servers_error`, `request_wait_time`) feed `NodeHeatStrip`, `NodeMatrixDrawer`, and anti-averaging hotspot detection.
5. **Anti-Averaging & Offline Detection**: `buildClusterNodes()` aligns `cluster_info` rows with Prometheus `pod`/`instance` keys, checks heartbeat freshness via `active_time` (`> 20s` for Datanode/Flownode, `> 55s` for Frontend → L5 `Offline`), and escalates each role container's health to the worst node so single-node stalls or outages are never hidden by cluster averages.

---

## Visual Review Gallery

### 1. Multi-Node Cluster Overview on MinIO S3 (1080p)

Full control plane (`Metasrv M1–M5`), data plane (`Ingress → Frontend F1–F10 → Datanode D1–D16 → Storage S3`), and `Flownode` on a live 8-node cluster (`2 MS + 2 FE + 3 DN + 1 FL`):

![Cluster S3 Overview 1080p](./screenshots/cluster-s3-overview-1080p.png)

### 2. Multi-Node Cluster Overview (Chinese Locale `zh-CN`)

![Cluster S3 Overview zh-CN](./screenshots/cluster-s3-overview-zh.png)

### 3. Independent Multi-Role Node Pinning (`ms-0` + `fe-1` + `dn-0`)

Pinning a specific node in any role independently narrows that role's PromQL queries (`pod="fe-1"`, `pod="dn-0"`, `pod="ms-0"`) while keeping cluster-wide topology context intact:

![Triple Node Pinning](./screenshots/cluster-triple-pinning.png)

### 4. Real Chaos Test: Live Datanode Outage (`dn-2`) & Offline Detection

When `dn-2` stops under active multi-protocol traffic, Insight detects heartbeat staleness (`dn-2 · Offline (20s 628ms)`), pulses the affected node pill red, surfaces the worst-node hotspot banner, and correlates cascading `F7`/`F8`/`F9` errors:

![Chaos Test Datanode Offline](./screenshots/cluster-chaos-datanode-offline.png)

### 5. Large-Scale Topology (29 Nodes, 18 Datanodes) & Anti-Averaging Hotspot

For roles with `N > 12` nodes, `NodeHeatStrip` compacts healthy nodes (`All (18) · dn-13 · +17 healthy`) while anti-averaging escalates the container to `Critical` when a single node stalls, alongside `RemoteCompactorBar`:

![29-Node Scale View](./screenshots/cluster-scale-29nodes.png)

Sortable & searchable 18-Datanode comparison drawer (`NodeMatrixDrawer`) automatically surfaces hot nodes at the top:

![18-Datanode Comparison Matrix](./screenshots/cluster-node-matrix-18dns.png)

### 6. Standalone Backward Compatibility (MinIO S3 + `/config` Auto-Probe)

In Standalone mode, all cluster-only modules stay hidden and clicking **Detect from `/config`** automatically fills reference limits (`writeBufferMB` & `cache_capacity`):

![Standalone S3 with Config Probe](./screenshots/standalone-s3-config-probe.png)

---

## GreptimeDB v1.0+ Compatibility Matrix

Insight requires **zero GreptimeDB backend modifications** and is end-to-end verified across GreptimeDB `v1.0.0` through `v1.4.0-beta.3` in both **Standalone** (`/metrics` Direct + `/config` probe) and **7-Node Distributed Cluster** (`2 MS + 2 FE + 2 DN + 1 FL` + `etcd` + MinIO S3 + Prometheus `greptime_metrics`):

| GreptimeDB Version | Standalone (Local FS) | Standalone (MinIO S3) | 7-Node Cluster (MinIO S3) | Version-Specific Adaptation |
| --- | :---: | :---: | :---: | --- |
| `v1.0.0` | PASS | PASS | PASS | Flat scalar PromQL batches + individual P99 queries avoid pre-`#8504` PromQL `or` planner crash (`No field named time.`); `D3 In-flight` / `D11` capacity / `compaction_tasks` degrade cleanly to `—` |
| `v1.1.4` | PASS | — | PASS | Same pre-`#8504` PromQL compatibility; `0` PromQL/SQL/JS errors; all P99 & Flownode latencies populated |
| `v1.2.1` | PASS | — | PASS | `greptime_query_remote_dyn_filter_update_rpc_total` isolated from `batchFrontendGauges` to prevent transient Metric Engine `status`-tag cache race from impacting other Frontend gauges |
| `v1.3.3` | PASS | — | PASS | `information_schema.process_list` distributed 500 auto-disabled after first probe (`localStorage` TTL cache); `0` PromQL/JS errors |
| `v1.4.0-beta.2` | PASS | PASS | PASS | Full telemetry incl. `D3 In-flight`, `D11` per-cache `/capacity`, `compaction_tasks`; 12-round integration & chaos suite verified |
| `v1.4.0-beta.3` | PASS | — | PASS | Full telemetry + `0` PromQL/SQL/JS errors; adaptive `10m@10s` trend fallback renders sparklines on fresh clusters (< 2 min uptime) |

Key cross-version safeguards built into Insight:

- **Schema-Driven `information_schema` Discovery**: Queries `information_schema.columns` once per host so version-gated tables (e.g. `compaction_tasks` added in `v1.4`) are never queried on `v1.0–v1.3`, and unsupported distributed tables (`process_list` on `v1.3+`) auto-disable silently.
- **Planner-Safe PromQL Batching & Self-Healing Split**: Runs `histogram_quantile` and ratio (`/`) queries individually, flattens fallback chains (no nested `or`), and automatically splits any failing `or` batch into individual queries with per-`(db, batchId)` caching.
- **Section-Aware `/config` Limit Probe**: Parses `[storage]` and `[region_engine.mito]` separately so Local FS (`type = "File"`, `enable_write_cache = false`) never gets a bogus `5 GB` write-cache limit, while S3 prioritizes `write_cache_size` over `[storage].cache_capacity`.
- **Adaptive Trend Sparklines**: Queries `1h @ 60s` first and automatically falls back to `10m @ 10s` when a freshly started cluster has fewer than 2 aligned points.

---

## To-Do: Follow-Up GreptimeDB Telemetry Enhancements

Insight works with **zero GreptimeDB backend modifications** on existing versions (verified end-to-end across `v1.0.0`–`v1.4.0-beta.3`). To eliminate remaining manual reference limits and frontend workarounds, the following metrics and improvements are tracked for follow-up PRs in `GreptimeTeam/greptimedb`:

### P0 — Missing Capacity / Limit Gauges (Auto Watermark Denominators)

GreptimeDB already follows the `*_limit_bytes` gauge convention for request memory (`greptime_servers_request_memory_limit_bytes`) and compaction memory (`greptime_mito_compaction_memory_limit_bytes`). Exposing symmetric limit gauges for the remaining resource pools lets Insight compute exact utilization percentages out of the box without manual **Limits** configuration:

- [ ] **D6 Global Write Buffer Limits** (`src/mito2/src/metrics.rs`, `src/mito2/src/config.rs`): expose `greptime_mito_write_buffer_limit_bytes` (`global_write_buffer_size`) and `greptime_mito_write_buffer_reject_limit_bytes` (`global_write_buffer_reject_size`) alongside existing `greptime_mito_write_buffer_bytes`.
- [ ] **D11 / Storage Local Write Cache Capacity** (`src/mito2/src/metrics.rs`, `src/mito2/src/cache/write_cache.rs`): populate `greptime_mito_cache_capacity_bytes` for `type="file"` (and `manifest` / `sst_meta` / `index_metadata`), in addition to the existing `page` and `index_content` entries.
- [ ] **F6 Query Memory Pool Limit** (`src/query/src/metrics.rs`): expose `greptime_query_memory_pool_limit_bytes` (`0` when unlimited) alongside `greptime_query_memory_pool_usage_bytes` and `greptime_query_memory_pool_rejected_total`.
- [ ] **D9 Scan Memory Pool Limit** (`src/mito2/src/metrics.rs`): expose `greptime_mito_scan_memory_limit_bytes` alongside `greptime_mito_scan_memory_usage_bytes` and `greptime_mito_scan_memory_exhausted_total`.

### P1 — Histogram Precision, Coverage Gaps & Unit Consistency

- [ ] **FL2 Flownode Batching Query Latency Buckets** (`src/flow/src/metrics.rs`): add sub-second buckets (e.g. `[0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 20, 40, 80, 160]`) to `greptime_flow_batching_engine_query_time_secs` (currently starts at `[0, 5, 10, ...]` seconds, which distorts `histogram_quantile(0.99)` on millisecond queries and forces Insight to display exact averages instead of P99).
- [ ] **D6 Active Series on `PartitionTreeMemtable`** (`src/mito2/src/metrics.rs`, `src/mito2/src/memtable/`): update `greptime_mito_memtable_active_series_count` in the default `PartitionTreeMemtable` (currently only updated in `TimeSeriesMemtable` and `SimpleBulkMemtable`).
- [ ] **D1 Region Read Entrypoint Telemetry** (`src/datanode/src/region_server.rs`): record region read / Flight `DoGet` latency under `greptime_datanode_handle_region_request_elapsed{datanode_region_request_type="Query"}` (or a dedicated `greptime_datanode_handle_region_read_elapsed`) so D1 does not need to fall back to `greptime_mito_read_stage_elapsed{stage="scan"}`.
- [ ] **D15 Heartbeat Lease Unit Standardization** (`src/datanode/src/metrics.rs`, `src/datanode/src/heartbeat.rs`): clarify unit in help text and consider adding a standard `_seconds` metric alongside `greptime_last_received_heartbeat_lease_elapsed` (currently recorded in milliseconds without a `_ms` suffix).

### P2 — Distributed Operations, Storage & Protocol Observability

- [ ] **F2 Distributed `information_schema.process_list`** (`src/catalog/src/process_manager.rs`): complete remote Frontend `list_process` RPC (or degrade gracefully to local processes on partial failure) so multi-Frontend clusters can display active queries without returning HTTP 500 `Unimplemented`.
- [ ] **Metric Engine PromQL `table_info_cache` Schema Race (`v1.2–v1.4`)** (`src/query/src/promql/planner.rs`): when a new label column (e.g. `status` on `greptime_query_remote_dyn_filter_update_rpc_total`) is lazily added to a logical metric table via another Frontend, refresh the physical table metadata if `scan_tag_columns` references a column absent from the cached physical schema instead of failing with `No field named <tag>`.
- [ ] **Storage Backend Info & Local Disk Space Gauges** (`src/datanode/src/datanode.rs`): expose startup static info gauge `greptime_storage_backend_info{scheme, bucket, write_cache_enabled}` (eliminating cold-start inference from OpenDAL I/O metrics) plus local disk gauges `greptime_local_disk_{total,available}_bytes{dir="data|wal|write_cache"}`.
- [ ] **Ingress Per-Protocol Ingest Rows & HTTP/gRPC Active Connections** (`src/servers-api/src/metrics.rs`): add a `protocol` label to `greptime_table_operator_ingest_rows` (enabling exact per-protocol write breakdowns instead of subtracting PRW/OTLP/Logs) and expose `greptime_servers_{http,grpc}_connection_count` alongside MySQL/PG connection gauges.
- [ ] **Metasrv M1 Leader & Online Node Gauges** (`src/meta-srv/src/metrics.rs`): expose `greptime_meta_is_leader` (`0/1`) and `greptime_meta_online_nodes{role}` in Prometheus metrics so alerting does not rely solely on `information_schema.cluster_info`.
- [ ] **FL1 Flownode Batching Active Tasks & Pending Windows** (`src/flow/src/metrics.rs`): emit persistent gauges `greptime_flow_batching_active_tasks` and `greptime_flow_batching_pending_windows` initialized to `0`.

### P3 — Zero-Initialization for Critical Error / Saturation Counters

- [ ] **Pre-initialize critical alert counters/gauges to `0` on startup**: initialize high-severity series (`greptime_servers_error`, `greptime_mito_flush_failure_total`, `greptime_mito_compaction_failure_total`, `greptime_mito_write_reject_total`, `greptime_mito_write_stall_total`, `greptime_meta_inactive_regions`, `greptime_meta_heartbeat_dropped`, `greptime_lease_expired_region`, `greptime_mito_gc_runs_total`) at startup so Prometheus `rate()` captures the very first failure transition without missing the initial event.
