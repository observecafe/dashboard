# Insight — Live Architecture Telemetry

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
