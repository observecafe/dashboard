# Insight — Standalone Live Architecture Telemetry

English | [简体中文](./README.zh-CN.md)

**Insight** (`Dashboard → Insight` / `透视`) provides a real-time architectural telemetry view of a running **Standalone GreptimeDB** instance with **zero GreptimeDB backend modifications** and **zero external Prometheus / collector dependencies**.

> **Distributed Clusters**: When Dashboard is connected to a multi-node distributed cluster, Insight automatically detects the topology via `information_schema.cluster_info`, halts standalone polling, and displays a guidance card pointing to the dedicated standalone Cluster Insight application.

---

## Key Capabilities

- **Single-Process Architecture & Resource Telemetry**:
  - **Process Resource Header (`PROCESS`)**: Displays real-time `Process CPU` (with core quota), `Memory` (`Cgroups` / `RSS` / `VSZ`), `Heap (jemalloc)` (allocated, resident, fragmentation ratio), `Open FDs` (`open / max` ulimit), and `Idle Threads` (OS thread count + per-pool Tokio runtime breakdown). Every resource widget has its own clickable L3 drawer, Live Trend KPI, top-bar alert (`>= L3`), and `Locate:` flash target.
  - **End-to-End Execution Topology**: Renders Local Control Plane (`RaftEngine KV`, procedures, DBs, tables, regions, total rows), **Ingress** (write/read rates, per-protocol breakdown, user error rate, MySQL/PG connections), embedded **Frontend** (Protocols, Admission & Sessions, color-tinted Write Lane vs Read Lane, Metadata & Caches), embedded **Datanode · Mito** (Region Server, Engines, Workers grid `W0–W7`, Write Path, Raft WAL, Write Buffer, Scan, Index, Cache Matrix, 5 Background Task pills, OpenDAL Access Layer), **Storage** (Data Composition + Local Write Cache), and embedded **Flownode (`BatchingEngine`)**.
  - **Quick Context Links**: Clickable GreptimeDB release tag link (opens the exact GitHub release tag for `v1.0+`) and clickable `/metrics (Direct)` link in the status bar.
- **Zero-Dependency Native Telemetry & Graceful Degradation**:
  - Directly combines GreptimeDB's native `GET /metrics`, `POST /v1/sql` (`information_schema`), and `GET /config` — no external Prometheus server or metrics writeback pipeline is needed.
  - Automatically falls back to a graceful **SQL Only** metadata view when `/metrics` is unreachable or returns `502`/`404`, and auto-recovers to `/metrics (Direct)` without requiring a page reload once `/metrics` becomes reachable again.
- **2-Frame Delta Engine + 2-Hour Adaptive Session Trends + F5 Continuity**:
  - Keeps only the latest **2 full `/metrics` frames** in memory (`< 3 MB`) to compute reset-safe counter rates, histogram averages (`Δsum / Δcount`), and linearly interpolated P99 latencies, with a fast 2-second follow-up sample on cold load.
  - Persists a compact 60-second sliding baseline anchor (guarded by a `1 MB` payload safety cap) alongside lightweight per-module `{ ts, value }` series spanning up to **2 hours** with adaptive point caps (`5s → 1440`, `10s → 720`, `30s → 240`), stored per browser tab and per `host` in `sessionStorage` so `F5` reloads never show zero-rate dips and multiple tabs stay isolated.
- **Storage Backend Auto-Detection, Write Cache & Soft Quota**:
  - Automatically identifies the active OpenDAL storage backend (`S3`, `OSS`, `GCS`, `Azure`, `Local FS`) from storage-only schemes.
  - Displays `Local Write Cache` as **`Disabled (Local FS)` / `Off`** on file storage, and live utilization (`<1%`..`100%`) with auto-probed capacity on object storage.
  - Renders object storage as **Elastic** by default with an optional configurable **Soft Quota (GB)** watermark, and automatically probes `GET /config` on initial connect and on same-host restarts (`startTimeMs` / `opendalScheme` change) so limits never go stale.
- **L0–L5 Watermark Health, `Locate:` Navigation & 36 L3 Drawers**:
  - Consistent 6-level light-theme watermarks (`Idle`, `Low`, `Healthy`, `Elevated`, `High`, `Critical`) aligned with GreptimeDB Dashboard's visual palette across cards, background task pills, `PROCESS` widgets, and animated throughput pipes.
  - Top-bar alert counters (`Critical` / `Warning`) and `Locate:` quick-jump automatically scroll to and flash the highest-severity failing module or `PROCESS` resource.
  - **All 36 clickable cards, widgets, and pills** open a dedicated L3 `DetailDrawer` with curated metrics, a module-specific canonical Live Trend KPI chart, and direct navigation to **Visualization (Perses)**.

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
    DIRECT["direct-metrics-provider.ts (2-frame ring + 60s anchor + 2h trends)"]
    SESSION["sessionStorage (per-tab, per-host)"]
  end

  subgraph ENGINE["3. Snapshot & Watermark Engine"]
    BAG["Canonical TelemetryMetrics (telemetry.ts)"]
    SNAP["snapshot-builder.ts"]
    WM["L0-L5 Watermarks & Formatters (watermarks.ts)"]
  end

  subgraph UI["4. Orchestrator & UI"]
    HOOK["use-insight-engine.ts & use-insight-settings.ts"]
    VIEW["index.vue (PROCESS / Topology / Cluster Notice)"]
    DRAWER["36 L3 DetailDrawers & LimitsModal"]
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

- **`src/api/insight.ts`**: Centralizes Insight HTTP calls (`/v1/sql`, `/metrics`, `/config`) with `suppressErrorToast: true` and bounded timeouts so background polling never interrupts other Dashboard views.
- **`info-schema-provider.ts`**: Queries `information_schema.columns` once per host (and automatically resets on hot version change) to discover available system tables and columns across GreptimeDB `v1.0+`; checks `cluster_info` first to detect `standalone` vs `cluster`, short-circuits cleanly on distributed clusters, and otherwise concurrently queries `region_statistics`, `schemata`, `tables`, `procedure_info`, `flows`, `compaction_tasks` (`v1.4+`), and `process_list`.
- **`direct-metrics-provider.ts` + `prom-text-parser.ts`**: Parses Prometheus text (`0.0.4`) into `MetricsRingBuffer(2)` for counter rates, histogram averages, and P99 latencies; tracks per-module canonical Live Trend KPIs (`extractTelemetryTrendValues`) in a 2-hour adaptive `sessionStorage` buffer (`computeAdaptiveTrendCap`) with a 60s baseline anchor (`BASELINE_MAX_BYTES = 1 MB` guard); and provides section-aware `/config` TOML limit parsing (`parseRunningConfigLimits`) plus restart-aware probe keys (`buildConfigProbeKey`).
- **`telemetry.ts` + `snapshot-builder.ts`**: Merges `InfoSchemaData`, `TelemetryMetrics`, and effective `InsightLimits` into an immutable `InsightSnapshot` driving L0–L5 health levels, alert prioritization, `Locate:` card IDs, animated flow pipes, and all 36 L3 drawer tables.
- **`use-insight-engine.ts`**: Coordinates polling intervals (`5s` / `10s` / `30s` / paused), per-host provider caching across Vue route switches, fast 2-second second sample on cold start, automatic `/config` re-probing on restart/storage change, tab-visibility pause/resume (`document.hidden`), and automatic short-circuiting on distributed clusters.

### Data Collection & Degradation Flow

```mermaid
flowchart TD
  START["Poll Tick Starts"] --> INFO["Query information_schema.cluster_info"]
  INFO --> MODE{"deployMode"}

  MODE -- "Cluster (>1 nodes or non-STANDALONE role)" --> NOTICE["Stop Polling & Show Standalone-Only Cluster Notice Card"]
  MODE -- "Standalone (1 STANDALONE node)" --> META["Fetch region_statistics, tables, procedures, flows, process_list"]
  META --> M1["Fetch GET /metrics -> MetricsRingBuffer(2) + 60s Anchor + 2h Trends"]
  M1 -- "OK" --> DIR["Active: /metrics (Direct) + Auto /config Probe on Start/Change"]
  M1 -- "404 / 502 / Unreachable" --> SQL_ONLY["Active: SQL Only (Metadata & Storage Degraded View)"]
```

#### Step-by-Step Standalone Collection Flow

1. **Topology & Metadata Snapshot**: `fetchInfoSchemaData()` discovers supported `information_schema` columns once per host (resetting automatically if backend version changes) and queries `cluster_info`. Distributed topologies immediately pause polling and display the Standalone-only guidance card; standalone nodes concurrently fetch process resources, DB/table/region counts, storage composition, flows, compaction tasks (`v1.4+`), and live `process_list` queries.
2. **2-Frame `/metrics` Delta Engine**: `DirectMetricsProvider.sample()` fetches raw Prometheus text from `GET /metrics` in one request and pushes the parsed frame into `MetricsRingBuffer(2)`. On a cold tab with no stored baseline anchor, `use-insight-engine.ts` triggers a fast follow-up sample **2 seconds later** so rates (`rows/s`, `QPS`, `B/s`) and P99 latencies appear immediately, then transitions to the selected refresh interval (default `10s`).
3. **2-Hour Adaptive Trend & Baseline Continuity (`sessionStorage`)**: Each sample appends one scalar `{ ts, value }` point per module across all 36 drawers, prunes points older than `2h`, and caps series length adaptively (`5s → 1440`, `10s → 720`, `30s → 240`). A compact 60s baseline anchor (skipped automatically if `/metrics` exceeds `1 MB`) prevents post-`F5` zero-rate dips while keeping multiple browser tabs isolated.
4. **Automatic & On-Demand `/config` Limit Probe**: On initial connection, backend restart, or storage backend switch (`buildConfigProbeKey`), Insight probes `GET /config` and parses `[storage]`, `[region_engine.mito]`, and `[query]` sections to auto-populate `writeBufferMB`, `queryMemoryMB`, `scanMemoryMB`, and (only when object-store write/read cache is active) `writeCacheGB`. Users can override any limit or configure an optional object-storage `Soft Quota (GB)` via **Limits**.

---

## Visual Review Gallery

### 1. Standalone Live Overview — MinIO S3 & Multi-Protocol Steady Load

Full standalone view on GreptimeDB `v1.4.0-beta.3` backed by MinIO S3 with all 6 ingest protocols active (`Prom RW`, `OTLP`, `Logs / Loki / ES`, `SQL / Influx / gRPC`, `MySQL`, `PG`), embedded `Flownode`, `Metric Engine` logical/physical regions, `Inverted`/`Bloom` index latencies, `Cache Matrix`, `Elastic` S3 storage, and `Local Write Cache`:

![Standalone MinIO S3 Live Overview](./screenshots/standalone-s3-overview.png)

### 2. Standalone Live Overview — Local FS & Active Flownode

Standalone view on Local FS showing `Local Write Cache` cleanly marked as `Off · Disabled (Local FS)`, active `Flownode` continuous aggregation (`Dirty Windows`, `Batch Query Avg`, `Throughput`), and `Parquet SST` L0/L1 distribution:

![Standalone Local FS Overview](./screenshots/standalone-local-fs-overview.png)

### 3. L3 Detail Drawer & 2-Hour Live Trend Sparkline

Clicking any of the 36 cards, pills, or `PROCESS` widgets opens its dedicated L3 `DetailDrawer` with structured metrics and the module's canonical 2-hour adaptive Live Trend sparkline:

![L3 Detail Drawer with Live Trend](./screenshots/standalone-l3-drawer.png)

### 4. Multi-Fault Diagnostic View (`4 Critical · 2 Warning` + `Locate:` Flash)

Under simultaneous faults (S3 `503 SlowDown`, `Open FDs > 80%`, Flow sink drop, MySQL protocol errors, and `Soft Quota 100%`), Insight escalates exact L3–L5 watermarks across every affected lane and flashes the highest-severity target on `Locate:` click:

![Multi-Fault Chaos & Locate Flash](./screenshots/standalone-fault-multi-alert.png)

### 5. Localized Simplified Chinese UI (`透视`)

Full i18n coverage (`en-US`, `zh-CN`, `ja-JP`) rendered live on MinIO S3:

![Simplified Chinese Insight Overview](./screenshots/standalone-zh-cn-overview.png)

---

## GreptimeDB v1.0+ Compatibility & Automated Verification

Insight requires **zero GreptimeDB backend modifications** and has been verified end-to-end across **78 automated Playwright + Docker integration rounds** (**24 baseline rounds `R01–R24`** + **54 extreme chaos & fault-injection rounds `E01–E54`**, **78 / 78 PASS**) plus **120 Vitest unit test suites (1,010 tests)**:

| GreptimeDB Version | Standalone (Local FS) | Standalone (MinIO S3) | Verified Highlights & Version Adaptation |
| --- | :---: | :---: | --- |
| `v1.0.0` | PASS | PASS | Missing `D3 In-flight`, `D11` capacity gauges, and `compaction_tasks` degrade cleanly to `—`; complex JOIN & S3 verified |
| `v1.1.4` | PASS | PASS | Full P99, Flownode, and S3 `503`/latency chaos verified with `0` SQL/JS errors |
| `v1.2.1` | PASS | PASS | Full `/metrics` + `information_schema` + complex JOIN regression verified |
| `v1.3.3` | PASS | PASS | Dual Critical (S3 `503` + Soft Quota `>95%`) & hot-switch `v1.4 S3 → v1.3.3 FS` without reload verified |
| `v1.4.0-beta.2` | PASS | PASS | Full telemetry incl. `D3 In-flight`, `D11` per-cache capacities, and `compaction_tasks` |
| `v1.4.0-beta.3` | PASS | PASS | 36/36 L3 drawer sweep, 6-way multi-fault storm, S3 proxy chaos (jitter/hang/503/500/403/507/TCP RST/throttle), OOM-Kill `137`, `EMFILE`, and 116s endurance soak verified |

Key cross-version and operational safeguards built into Insight:

- **Schema-Driven `information_schema` Discovery & Version Reset**: Queries `information_schema.columns` once per host and automatically invalidates cached schemas if backend version changes mid-session.
- **Section-Aware & Restart-Aware `/config` Limit Probe**: Parses `[storage]`, `[region_engine.mito]`, and `[query]` independently and re-probes whenever `startTimeMs` or `opendalScheme` changes — even on same-hostname restarts.
- **Accurate `Metadata & Caches` Hit Rate**: Excludes virtual `information_schema` and schema-lookup caches from `meta_cache` hit rate and guards cold-start low-volume samples against false warnings.
- **Complete OpenDAL Error Accounting**: Captures both operation-level failures and HTTP connection / `5xx` errors (`greptime_opendal_http_error_total`, `5xx` status counters) so S3 outages and timeouts escalate immediately to Critical.
- **Process Resource Alerting**: Monitors `Process CPU`, `Memory`, `Open FDs`, and `Idle Threads` with `>= L3` top-bar alerts and `Locate:` flash targeting, surviving real container OOM-Kill (`Exit 137`) and `100% EMFILE` without frontend crashes.

---

## To-Do: Follow-Up GreptimeDB Telemetry Enhancements

Insight works with **zero GreptimeDB backend modifications** on existing versions (verified across `v1.0.0`–`v1.4.0-beta.3`). To eliminate remaining manual reference limits and frontend fallbacks, the following metrics are tracked for follow-up PRs in `GreptimeTeam/greptimedb`:

### P0 — Missing Capacity / Limit Gauges (Auto Watermark Denominators)

GreptimeDB already follows the `*_limit_bytes` gauge convention for request memory (`greptime_servers_request_memory_limit_bytes`) and compaction memory (`greptime_mito_compaction_memory_limit_bytes`). Exposing symmetric limit gauges for the remaining resource pools lets Insight compute exact utilization percentages out of the box without `/config` probing or manual **Limits** configuration:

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
