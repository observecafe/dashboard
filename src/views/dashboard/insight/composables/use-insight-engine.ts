import { onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useAppStore } from '@/store'
import type { ActiveSourceKind, ClusterScope, InsightSnapshot, NodeRole, TrendPoint } from '../types'
import { fetchInfoSchemaData, resetInfoSchemaCache, type InfoSchemaData } from '../providers/info-schema-provider'
import { DirectMetricsProvider, probeRunningConfigLimits } from '../providers/direct-metrics-provider'
import {
  fetchPromQLModuleTrend,
  fetchPromQLTelemetry,
  probeMetricsDatabase,
  type PromQLScopeSelectors,
} from '../providers/promql-provider'
import { buildInsightSnapshot, createEmptyTelemetry, type TelemetryMetrics } from '../providers/snapshot-builder'
import useInsightSettings from './use-insight-settings'

export default function useInsightEngine() {
  const appStore = useAppStore()
  const { settings, updateLimits } = useInsightSettings()

  const directProvider = new DirectMetricsProvider()
  const snapshot = ref<InsightSnapshot | null>(null)
  const loading = ref(true)
  const refreshing = ref(false)
  const detectedMetricsDb = ref<string>('')
  const resolvedSource = ref<ActiveSourceKind>('metrics')
  const clusterScope = reactive<ClusterScope>({
    pinnedFrontend: null,
    pinnedDatanode: null,
    pinnedMetasrv: null,
  })
  const pinNotice = ref<{ role: NodeRole; nodeId: string } | null>(null)

  let lastInfo: InfoSchemaData | null = null
  let lastTelemetry: TelemetryMetrics = createEmptyTelemetry()
  let pollTimer: ReturnType<typeof setTimeout> | null = null
  let isDisposed = false
  let inFlight = false
  let pendingRefresh = false
  let failoverGraceTicks = 0
  const MAX_FAILOVER_GRACE_TICKS = 2

  function clearPinNotice() {
    pinNotice.value = null
  }

  function resolvePromMatchForId(nodeId: string | null): string | null {
    if (!nodeId) return null
    const found = snapshot.value?.cluster.nodes.find((n) => n.id === nodeId)
    return found?.promMatch || nodeId
  }

  function currentPromScopeSelectors(): PromQLScopeSelectors {
    return {
      frontend: resolvePromMatchForId(clusterScope.pinnedFrontend),
      datanode: resolvePromMatchForId(clusterScope.pinnedDatanode),
      metasrv: resolvePromMatchForId(clusterScope.pinnedMetasrv),
    }
  }

  function rebuildFromCache() {
    if (!lastInfo) return
    const activeDb = settings.metricsDb || detectedMetricsDb.value
    const buildParams = {
      telemetry: lastTelemetry,
      info: lastInfo,
      limits: settings.limits,
      activeSource: resolvedSource.value,
      metricsDb: activeDb,
      sampleCount: directProvider.sampleCount,
      isSamplingRates: resolvedSource.value === 'metrics' && directProvider.sampleCount < 2,
      scope: { ...clusterScope },
    }
    let nextSnapshot = buildInsightSnapshot(buildParams)

    // Auto-unpin any pinned node that has been retired or disappeared after rolling upgrade/scale-in
    if (nextSnapshot.deployMode === 'cluster' && nextSnapshot.cluster.nodes.length > 0) {
      let cleared: { role: NodeRole; nodeId: string } | null = null
      if (
        clusterScope.pinnedFrontend &&
        !nextSnapshot.cluster.frontends.some((n) => n.id === clusterScope.pinnedFrontend)
      ) {
        cleared = { role: 'FRONTEND', nodeId: clusterScope.pinnedFrontend }
        clusterScope.pinnedFrontend = null
      }
      if (
        clusterScope.pinnedDatanode &&
        !nextSnapshot.cluster.datanodes.some((n) => n.id === clusterScope.pinnedDatanode)
      ) {
        cleared = { role: 'DATANODE', nodeId: clusterScope.pinnedDatanode }
        clusterScope.pinnedDatanode = null
      }
      if (
        clusterScope.pinnedMetasrv &&
        !nextSnapshot.cluster.metasrvs.some((n) => n.id === clusterScope.pinnedMetasrv)
      ) {
        cleared = { role: 'METASRV', nodeId: clusterScope.pinnedMetasrv }
        clusterScope.pinnedMetasrv = null
      }
      if (cleared) {
        pinNotice.value = cleared
        nextSnapshot = buildInsightSnapshot({ ...buildParams, scope: { ...clusterScope } })
      }
    }

    snapshot.value = nextSnapshot
  }

  async function resolveActiveSource(info: InfoSchemaData): Promise<ActiveSourceKind> {
    if (settings.sourceMode === 'promql') {
      if (!settings.metricsDb && !detectedMetricsDb.value) {
        const found = await probeMetricsDatabase(appStore.databaseList || [])
        if (found) detectedMetricsDb.value = found
      }
      return settings.metricsDb || detectedMetricsDb.value ? 'promql' : 'sql_only'
    }

    if (settings.sourceMode === 'metrics') {
      const ok = await directProvider.sample()
      return ok ? 'metrics' : 'sql_only'
    }

    // Auto mode:
    // 1. In standalone, try direct /metrics first (zero external setup, single HTTP request)
    // 2. If /metrics is unavailable (e.g. 404 on split api_server_port) or in cluster, probe PromQL DB
    if (info.deployMode === 'standalone') {
      const ok = await directProvider.sample()
      if (ok) return 'metrics'
    }

    if (!settings.metricsDb && !detectedMetricsDb.value) {
      const found = await probeMetricsDatabase(appStore.databaseList || [])
      if (found) detectedMetricsDb.value = found
    }
    if (settings.metricsDb || detectedMetricsDb.value) {
      return 'promql'
    }

    // Cluster fallback: try /metrics for at least connected frontend telemetry
    if (info.deployMode === 'cluster') {
      const ok = await directProvider.sample()
      if (ok) return 'metrics'
    }

    return 'sql_only'
  }

  function clearTimer() {
    if (pollTimer !== null) {
      clearTimeout(pollTimer)
      pollTimer = null
    }
  }

  // eslint-disable-next-line prefer-const
  let tick: (isInitial?: boolean) => Promise<void>

  function scheduleNext() {
    clearTimer()
    if (isDisposed || document.hidden) return
    if (settings.refreshIntervalMs <= 0) return

    // Fast 2-second second sample when using /metrics so rates appear immediately
    const delay =
      resolvedSource.value === 'metrics' && directProvider.sampleCount === 1 ? 2000 : settings.refreshIntervalMs

    pollTimer = setTimeout(() => {
      tick(false)
    }, delay)
  }

  tick = async (isInitial = false): Promise<void> => {
    if (isDisposed || inFlight) return
    inFlight = true
    refreshing.value = true

    try {
      const hostKey = appStore.host || window.location.origin
      const info = await fetchInfoSchemaData(hostKey)
      // Guard against transient SQL hiccups flapping a known cluster back into standalone mode
      if (info.nodes.length === 0 && lastInfo && lastInfo.deployMode === 'cluster') {
        info.deployMode = lastInfo.deployMode
        info.nodeCount = lastInfo.nodeCount
        info.nodes = lastInfo.nodes
      } else if (info.deployMode === 'cluster' && lastInfo && lastInfo.deployMode === 'cluster') {
        // Metasrv leader failover resets in-memory heartbeats; briefly carry forward previous
        // data-plane nodes for up to 2 ticks while DNs (3s) and FEs (18s) re-register.
        const isDataPlane = (role: NodeRole) => role === 'FRONTEND' || role === 'DATANODE' || role === 'FLOWNODE'
        const newDataNodes = info.nodes.filter((n) => isDataPlane(n.role))
        const prevDataNodes = lastInfo.nodes.filter((n) => isDataPlane(n.role))
        if (newDataNodes.length === 0 && prevDataNodes.length > 0 && failoverGraceTicks < MAX_FAILOVER_GRACE_TICKS) {
          info.nodes = [...info.nodes, ...prevDataNodes]
          info.nodeCount = info.nodes.length
          failoverGraceTicks += 1
        } else if (newDataNodes.length > 0) {
          failoverGraceTicks = 0
        }
      }
      lastInfo = info

      let source = resolvedSource.value
      let alreadySampledMetrics = false

      // Re-resolve data source if deployMode upgraded from transient standalone -> cluster
      if (
        isInitial ||
        source === 'sql_only' ||
        (info.deployMode === 'cluster' && source === 'metrics' && settings.sourceMode === 'auto')
      ) {
        source = await resolveActiveSource(info)
        resolvedSource.value = source
        alreadySampledMetrics = source === 'metrics' && directProvider.sampleCount > 0
      }

      // Progressive first paint: render live cluster/standalone topology & storage
      // immediately from information_schema instead of blocking on slow PromQL waves.
      if (!snapshot.value && source === 'promql') {
        rebuildFromCache()
        loading.value = false
      }

      if (source === 'metrics') {
        if (!alreadySampledMetrics) {
          const ok = await directProvider.sample()
          if (!ok) {
            resolvedSource.value = 'sql_only'
            lastTelemetry = createEmptyTelemetry()
          } else {
            lastTelemetry = directProvider.extractTelemetry()
          }
        } else {
          lastTelemetry = directProvider.extractTelemetry()
        }
      } else if (source === 'promql') {
        const db = settings.metricsDb || detectedMetricsDb.value
        if (db) {
          lastTelemetry = await fetchPromQLTelemetry(
            db,
            currentPromScopeSelectors(),
            info.deployMode === 'cluster',
            info.nodes,
            { ...clusterScope }
          )
        } else {
          lastTelemetry = createEmptyTelemetry()
        }
      } else {
        lastTelemetry = createEmptyTelemetry()
      }

      rebuildFromCache()
    } finally {
      loading.value = false
      refreshing.value = false
      inFlight = false
      if (pendingRefresh && !isDisposed) {
        pendingRefresh = false
        tick(false)
      } else {
        scheduleNext()
      }
    }
  }

  async function refreshNow() {
    clearTimer()
    if (inFlight) {
      pendingRefresh = true
      return
    }
    await tick(false)
  }

  async function pinNode(role: NodeRole, nodeId: string | null) {
    if (role === 'FRONTEND') {
      clusterScope.pinnedFrontend = nodeId
    } else if (role === 'DATANODE') {
      clusterScope.pinnedDatanode = nodeId
    } else if (role === 'METASRV') {
      clusterScope.pinnedMetasrv = nodeId
    } else {
      return
    }
    pinNotice.value = null
    // Update UI pin badge immediately before async telemetry refetch completes
    rebuildFromCache()
    if (resolvedSource.value === 'promql') {
      await refreshNow()
    }
  }

  async function switchSource(mode: 'auto' | 'metrics' | 'promql', metricsDb = '') {
    settings.sourceMode = mode
    if (mode === 'promql') {
      settings.metricsDb = metricsDb
    }
    directProvider.reset()
    clearTimer()
    await tick(true)
  }

  async function loadModuleTrend(moduleId: string): Promise<TrendPoint[]> {
    if (resolvedSource.value === 'metrics') {
      return directProvider.getModuleTrend(moduleId)
    }
    if (resolvedSource.value === 'promql') {
      const db = settings.metricsDb || detectedMetricsDb.value
      if (db) {
        let pinnedMatch: string | null = null
        if (moduleId.startsWith('F') && !moduleId.startsWith('FL')) {
          pinnedMatch = resolvePromMatchForId(clusterScope.pinnedFrontend)
        } else if (moduleId.startsWith('D')) {
          pinnedMatch = resolvePromMatchForId(clusterScope.pinnedDatanode)
        } else if (moduleId.startsWith('M')) {
          pinnedMatch = resolvePromMatchForId(clusterScope.pinnedMetasrv)
        }
        return fetchPromQLModuleTrend(moduleId, db, pinnedMatch)
      }
    }
    return []
  }

  function onVisibilityChange() {
    if (document.hidden) {
      clearTimer()
    } else if (settings.refreshIntervalMs > 0) {
      tick(false)
    }
  }

  // Recompute watermarks instantly when manual limits change
  watch(
    () => ({ ...settings.limits }),
    () => {
      rebuildFromCache()
    }
  )

  // Reschedule timer when refresh interval changes
  watch(
    () => settings.refreshIntervalMs,
    () => {
      scheduleNext()
    }
  )

  // Reset caches & re-probe if user changes GreptimeDB host in global settings
  watch(
    () => appStore.host,
    () => {
      resetInfoSchemaCache()
      directProvider.reset()
      detectedMetricsDb.value = ''
      clusterScope.pinnedFrontend = null
      clusterScope.pinnedDatanode = null
      clusterScope.pinnedMetasrv = null
      pinNotice.value = null
      failoverGraceTicks = 0
      clearTimer()
      tick(true)
    }
  )

  onMounted(() => {
    document.addEventListener('visibilitychange', onVisibilityChange)
    tick(true)
  })

  onBeforeUnmount(() => {
    isDisposed = true
    clearTimer()
    document.removeEventListener('visibilitychange', onVisibilityChange)
  })

  return {
    snapshot,
    loading,
    refreshing,
    settings,
    detectedMetricsDb,
    resolvedSource,
    clusterScope,
    pinNotice,
    clearPinNotice,
    refreshNow,
    pinNode,
    switchSource,
    updateLimits,
    probeRunningConfigLimits,
    loadModuleTrend,
  }
}
