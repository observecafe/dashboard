# Insight — Standalone Live Architecture Telemetry

English | [简体中文](./README.zh-CN.md)

**Insight** (`Dashboard → Insight` / `透视`) provides a real-time architectural telemetry view of a running **Standalone GreptimeDB** instance with **zero GreptimeDB backend modifications** and **zero external Prometheus / collector dependencies**.

> **Distributed Clusters**: When Dashboard is connected to a multi-node distributed cluster, Insight automatically detects the topology via `information_schema.cluster_info`, halts standalone polling, and displays a guidance card pointing to the dedicated standalone Cluster Insight application.

## Key Capabilities

- **Focused Standalone Architecture View**:
  - Renders the single-process execution topology (`.process-shell`): process CPU/memory & idle threads bar, Local Control Plane (`RaftEngine KV`, procedures, DBs, tables, regions, total rows), **Ingress**, embedded **Frontend (`F1–F8`)**, embedded **Datanode · Mito (`D1–D14`, `D16` + 5 background tasks)**, **Storage**, and embedded **Flownode (`BatchingEngine`)**.
- **Zero-Dependency Native Telemetry**:
  - Directly combines GreptimeDB's built-in `GET /metrics`, `POST /v1/sql` (`information_schema`), and `GET /config` — no external Prometheus server or metrics writeback pipeline is required.
  - Automatically falls back to a graceful **SQL Only** metadata view (process identity, DB/table/region counts, storage composition, flows, and active queries) if `/metrics` is disabled or unreachable.
- **2-Frame Delta Engine + 2-Hour Adaptive Session Trends**:
  - Keeps only the latest **2 full `/metrics` frames** in memory (`< 3 MB`) to compute reset-safe counter rates, histogram averages (`Δsum / Δcount`), and interpolated P99 latencies, with a fast 2-second follow-up sample on first load.
  - Records lightweight per-module scalar `{ ts, value }` series spanning up to **2 hours** with an adaptive point cap matched to the active refresh interval (`5s → 1440`, `10s → 720`, `30s → 240`), persisted per browser tab and per `host` in `sessionStorage` so L3 trend sparklines survive `F5` reloads and sidebar route switches without cross-tab conflicts.
- **Storage Backend Auto-Detection & Soft Quota**:
  - Automatically detects OpenDAL backend (`S3`, `OSS`, `GCS`, `Azure`, `Local FS`), displays object storage as **Elastic** by default with an optional configurable **Soft Quota (GB)** watermark, tracks local Write Cache usage, and supports one-click **Limits → Detect from `/config`** auto-fill.
- **L0–L5 Watermark Health & L3 Drill-Down**:
  - Color-coded health states (`Idle`, `Low`, `Healthy`, `Elevated`, `High`, `Critical`) across cards and animated throughput pipes, click-to-inspect L3 `DetailDrawer` with buffered 2-hour sparklines, and quick navigation to **Visualization (Perses)**.

---

## Architecture & Data Collection

### Overall Frontend Architecture

Insight runs entirely inside GreptimeDB Dashboard using a four-layer unidirectional pipeline that converts raw `/metrics` exposition text and `information_schema` tables into a canonical `TelemetryMetrics` bag before computing L0–L5 watermarks and rendering the Standalone topology:

```mermaid
flowchart LR
  subgraph API["1. API Layer (src/api/insight.ts)"]
    SQL["POST /v1/sql (editorAPI)"]
    METRICS["GET /metrics (Prometheus text)"]
    CFG["GET /config (Running TOML)"]
  end

  subgraph PROVIDERS["2. Data Providers (insight/providers/)"]
    INFO["info-schema-provider.ts (Schema-driven discovery)"]
    DIRECT["direct-metrics-provider.ts (2-frame ring + 2h scalar trends)"]
    SESSION["sessionStorage (per-tab, per-host)"]
  end

  subgraph ENGINE["3. Snapshot & Watermark Engine"]
    BAG["Canonical TelemetryMetrics (telemetry.ts)"]
    SNAP["snapshot-builder.ts"]
    WM["L0-L5 Watermarks & Formatters (watermarks.ts)"]
  end

  subgraph UI["4. Orchestrator & UI"]
    HOOK["use-insight-engine.ts & use-insight-settings.ts"]
    VIEW["index.vue (.process-shell / Cluster Notice Card)"]
    DRAWER["L3 DetailDrawer & LimitsModal"]
  end

  SQL --> INFO
  METRICS --> DIRECT
  CFG --> DIRECT
  DIRECT <--> SESSION

  DIRECT --> BAG
  INFO --> SNAP
  BAG --> SNAP
  WM --> SNAP

  SNAP --> HOOK
  HOOK --> VIEW
  HOOK --> DRAWER
```

**Module Responsibilities**:

- **`src/api/insight.ts`**: Centralizes Insight HTTP calls (`/v1/sql`, `/metrics`, `/config`) with `suppressErrorToast: true` and bounded timeouts so background telemetry polling never disrupts other Dashboard pages.
- **`info-schema-provider.ts`**: Queries `information_schema.columns` once per host to discover available system tables and columns across GreptimeDB versions, reads `cluster_info` first to detect `standalone` vs `cluster`, returns early on distributed clusters without firing standalone SQL queries, and otherwise concurrently fetches `region_statistics`, `schemata`, `tables`, `procedure_info`, `flows`, `compaction_tasks` (`v1.4+`), and `process_list`.
- **`direct-metrics-provider.ts` + `prom-text-parser.ts`**: Parses Prometheus text exposition (`0.0.4`) into a 2-frame `MetricsRingBuffer(2)` for reset-safe counter rates, histogram averages, and linearly interpolated P99 quantiles; maintains a lightweight 2-hour per-module scalar trend map with adaptive point caps (`computeAdaptiveTrendCap`) hydrated from and persisted to `sessionStorage` via `@/utils/storage`; and implements section-aware TOML parsing for `GET /config` (`parseRunningConfigLimits`).
- **`telemetry.ts` + `snapshot-builder.ts`**: Merges `InfoSchemaData`, `TelemetryMetrics`, and persisted `InsightLimits` into an immutable `InsightSnapshot` containing L0–L5 health levels, animated flow pipe metrics, alerts, and L3 drawer detail rows.
- **`use-insight-engine.ts`**: Coordinates polling lifecycle (`5s` / `10s` / `30s` / paused), per-host provider caching across Vue route switches, fast 2-second second sample on `/metrics`, tab-visibility pause/resume (`document.hidden`), and clean short-circuiting when a distributed cluster is detected.

### Data Collection & Degradation Flow

```mermaid
flowchart TD
  START["Poll Tick Starts"] --> INFO["Query information_schema.cluster_info"]
  INFO --> MODE{"deployMode"}

  MODE -- "Cluster (>1 nodes or non-STANDALONE role)" --> NOTICE["Stop Polling & Show Standalone-Only Cluster Notice Card"]
  MODE -- "Standalone (1 STANDALONE node)" --> META["Fetch region_statistics, tables, procedures, flows, process_list"]
  META --> M1["Fetch GET /metrics -> MetricsRingBuffer(2) + 2h Scalar Trends"]
  M1 -- "OK" --> DIR["Active: /metrics (Direct) + optional /config probe"]
  M1 -- "404 / Unreachable" --> SQL_ONLY["Active: SQL Only (Metadata & Storage Degraded View)"]
```

#### Step-by-Step Standalone Collection Flow

1. **Topology & Metadata Snapshot**: `fetchInfoSchemaData()` discovers supported `information_schema` columns once per host and reads `cluster_info`. If more than one node or a distributed role (`METASRV` / `FRONTEND` / `DATANODE` / `FLOWNODE`) is present, Insight stops polling immediately and displays the Standalone-only cluster notice card. Otherwise it concurrently queries process resources, DB/table/region totals, SST/Index/Manifest/Memtable sizes, flows, compaction tasks (`v1.4+`), and active queries.
2. **2-Frame `/metrics` Delta Engine**: `DirectMetricsProvider.sample()` fetches raw Prometheus text from `GET /metrics` in a single request and pushes the parsed frame into `MetricsRingBuffer(2)`. After the very first frame, `use-insight-engine.ts` triggers a fast follow-up sample **2 seconds later** so delta rates (`rows/s`, `QPS`, `B/s`) and P99 latencies populate immediately, then switches to the configured polling interval (default `10s`).
3. **2-Hour Adaptive Trend Buffer (`sessionStorage`)**: On each successful sample, `DirectMetricsProvider` appends one lightweight scalar `{ ts, value }` point per module (`~25` series total), prunes points older than `2h`, and caps each series adaptively by the active refresh interval (`5s → 1440`, `10s → 720`, `30s → 240`). Compact `[tsSec, value]` tuples are saved to `sessionStorage` keyed by `host`, so refreshing (`F5`) or switching Dashboard tabs keeps recent L3 sparklines intact while isolating multiple browser tabs cleanly.
4. **Optional `/config` Limit Auto-Probe**: Clicking **Limits → Detect from `/config`** calls `GET /config` and parses `[storage]`, `[region_engine.mito]`, and `[query]` sections to auto-fill `writeBufferMB`, `queryMemoryMB`, `scanMemoryMB`, and (only when local write/read cache is enabled) `writeCacheGB`.

---

## Visual Review Gallery

### 1. Standalone Live Overview (Local FS + Active Flownode)

Single-process architecture view on Standalone GreptimeDB `v1.4.0-beta.3` showing live write/query throughput, stage waterfalls, cache hit rates, Parquet SST storage, and embedded Flownode (`1 active flows`):

![Standalone Local FS Overview](./screenshots/standalone-local-fs-overview.png)

### 2. Standalone with MinIO S3 & `/config` Auto-Probe

Standalone view with S3 object storage (`Elastic` mode), local Write Cache tracking, and reference limits auto-filled from `GET /config`:

![Standalone S3 with Config Probe](./screenshots/standalone-s3-config-probe.png)

---

## GreptimeDB v1.0+ Standalone Compatibility Matrix

Insight requires **zero GreptimeDB backend modifications** and is end-to-end verified across Standalone GreptimeDB `v1.0.0` through `v1.4.0-beta.3`:

| GreptimeDB Version | Standalone (Local FS) | Standalone (MinIO S3) | Version-Specific Adaptation |
| --- | :---: | :---: | --- |
| `v1.0.0` | PASS | PASS | Missing `D3 In-flight`, `D11` capacity gauges, and `compaction_tasks` table degrade cleanly to `—` |
| `v1.1.4` | PASS | — | `0` SQL/JS errors; all P99 & Flownode latencies populated |
| `v1.2.1` | PASS | — | Full standalone `/metrics` + `information_schema` compatibility |
| `v1.3.3` | PASS | — | Full standalone `/metrics` + `information_schema` compatibility |
| `v1.4.0-beta.2` | PASS | PASS | Full telemetry incl. `D3 In-flight`, `D11` per-cache `/capacity`, `compaction_tasks` |
| `v1.4.0-beta.3` | PASS | — | Full telemetry + `0` HTTP/SQL/JS errors; 2h adaptive `sessionStorage` L3 trend buffer verified live |

Key cross-version safeguards built into Insight:

- **Schema-Driven `information_schema` Discovery**: Queries `information_schema.columns` once per host so version-gated tables (e.g. `compaction_tasks` added in `v1.4`) are never queried on `v1.0–v1.3`.
- **Section-Aware `/config` Limit Probe**: Parses `[storage]`, `[region_engine.mito]`, and `[query]` separately so Local FS (`type = "File"`, `enable_write_cache = false`) never gets a bogus `5 GB` write-cache limit, while S3 prioritizes `write_cache_size` over `[storage].cache_capacity`.
- **OpenDAL Storage Isolation**: Counts only object/file-store schemes (`s3`, `oss`, `gcs`, `azblob`, `fs`) when inferring the active Storage backend so auxiliary internal OpenDAL traffic cannot trigger false backend badges.

---

## To-Do: Follow-Up GreptimeDB Telemetry Enhancements

Insight works with **zero GreptimeDB backend modifications** on existing versions (verified across `v1.0.0`–`v1.4.0-beta.3`). To eliminate remaining manual reference limits and frontend workarounds, the following metrics are tracked for follow-up PRs in `GreptimeTeam/greptimedb`:

### P0 — Missing Capacity / Limit Gauges (Auto Watermark Denominators)

GreptimeDB already follows the `*_limit_bytes` gauge convention for request memory (`greptime_servers_request_memory_limit_bytes`) and compaction memory (`greptime_mito_compaction_memory_limit_bytes`). Exposing symmetric limit gauges for the remaining resource pools lets Insight compute exact utilization percentages out of the box without manual **Limits** configuration:

- [ ] **D6 Global Write Buffer Limits** (`src/mito2/src/metrics.rs`, `src/mito2/src/config.rs`): expose `greptime_mito_write_buffer_limit_bytes` (`global_write_buffer_size`) and `greptime_mito_write_buffer_reject_limit_bytes` (`global_write_buffer_reject_size`) alongside existing `greptime_mito_write_buffer_bytes`.
- [ ] **D11 / Storage Local Write Cache Capacity** (`src/mito2/src/metrics.rs`, `src/mito2/src/cache/write_cache.rs`): populate `greptime_mito_cache_capacity_bytes` for `type="file"` (and `manifest` / `sst_meta` / `index_metadata`), in addition to the existing `page` and `index_content` entries.
- [ ] **F6 Query Memory Pool Limit** (`src/query/src/metrics.rs`): expose `greptime_query_memory_pool_limit_bytes` (`0` when unlimited) alongside `greptime_query_memory_pool_usage_bytes` and `greptime_query_memory_pool_rejected_total`.
- [ ] **D9 Scan Memory Pool Limit** (`src/mito2/src/metrics.rs`): expose `greptime_mito_scan_memory_limit_bytes` alongside `greptime_mito_scan_memory_usage_bytes` and `greptime_mito_scan_memory_exhausted_total`.

### P1 — Histogram Precision & Coverage Gaps

- [ ] **FL2 Flownode Batching Query Latency Buckets** (`src/flow/src/metrics.rs`): add sub-second buckets (e.g. `[0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 20, 40, 80, 160]`) to `greptime_flow_batching_engine_query_time_secs` (currently starts at `[0, 5, 10, ...]` seconds, which distorts P99 on millisecond queries and forces Insight to display exact averages instead).
- [ ] **D6 Active Series on `PartitionTreeMemtable`** (`src/mito2/src/metrics.rs`, `src/mito2/src/memtable/`): update `greptime_mito_memtable_active_series_count` in the default `PartitionTreeMemtable` (currently only updated in `TimeSeriesMemtable` and `SimpleBulkMemtable`).
- [ ] **D1 Region Read Entrypoint Telemetry** (`src/datanode/src/region_server.rs`): record region read / Flight `DoGet` latency under `greptime_datanode_handle_region_request_elapsed{datanode_region_request_type="Query"}` (or a dedicated `greptime_datanode_handle_region_read_elapsed`) so D1 does not need to fall back to `greptime_mito_read_stage_elapsed{stage="scan"}`.

### P2 — Storage, Protocol & Flow Observability

- [ ] **Storage Backend Info & Local Disk Space Gauges** (`src/datanode/src/datanode.rs`): expose startup static info gauge `greptime_storage_backend_info{scheme, bucket, write_cache_enabled}` (eliminating cold-start inference from OpenDAL I/O metrics) plus local disk gauges `greptime_local_disk_{total,available}_bytes{dir="data|wal|write_cache"}`.
- [ ] **Ingress Per-Protocol Ingest Rows & HTTP/gRPC Active Connections** (`src/servers-api/src/metrics.rs`): add a `protocol` label to `greptime_table_operator_ingest_rows` (enabling exact per-protocol write breakdowns instead of subtracting PRW/OTLP/Logs) and expose `greptime_servers_{http,grpc}_connection_count` alongside MySQL/PG connection gauges.
- [ ] **FL1 Flownode Batching Active Tasks & Pending Windows** (`src/flow/src/metrics.rs`): emit persistent gauges `greptime_flow_batching_active_tasks` and `greptime_flow_batching_pending_windows` initialized to `0`.

### P3 — Zero-Initialization for Critical Error / Saturation Counters

- [ ] **Pre-initialize critical alert counters/gauges to `0` on startup**: initialize high-severity series (`greptime_servers_error`, `greptime_mito_flush_failure_total`, `greptime_mito_compaction_failure_total`, `greptime_mito_write_reject_total`, `greptime_mito_write_stall_total`, `greptime_mito_gc_runs_total`) at startup so delta rates capture the very first failure transition without missing the initial event.
