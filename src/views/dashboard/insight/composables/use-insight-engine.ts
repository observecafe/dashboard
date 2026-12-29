import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useAppStore } from '@/store'
import { useDateTimeFormat } from '@/hooks/use-date-time-format'
import type { ActiveSourceKind, InsightLimits, InsightSnapshot, TrendPoint } from '../types'
import { fetchInfoSchemaData, resetInfoSchemaCache, type InfoSchemaData } from '../providers/info-schema-provider'
import {
  buildConfigProbeKey,
  DirectMetricsProvider,
  probeRunningConfigLimits,
} from '../providers/direct-metrics-provider'
import { buildInsightSnapshot, createEmptyTelemetry, type TelemetryMetrics } from '../providers/snapshot-builder'
import useInsightSettings from './use-insight-settings'

/**
 * Reuse one DirectMetricsProvider per host across in-app route switches so
 * switching to another page and returning keeps rates instant and 2h trends intact.
 */
const providerRegistry = new Map<string, DirectMetricsProvider>()

function getProviderForHost(hostKey: string, refreshIntervalMs: number): DirectMetricsProvider {
  let provider = providerRegistry.get(hostKey)
  if (!provider) {
    provider = new DirectMetricsProvider()
    provider.setRefreshInterval(refreshIntervalMs)
    provider.attachHost(hostKey)
    providerRegistry.set(hostKey, provider)
  } else {
    provider.setRefreshInterval(refreshIntervalMs)
  }
  return provider
}

export default function useInsightEngine() {
  const appStore = useAppStore()
  const { formatDateTime, timezone } = useDateTimeFormat()
  const { settings, updateLimits } = useInsightSettings()

  const getHostKey = () => appStore.host || window.location.origin
  let directProvider = getProviderForHost(getHostKey(), settings.refreshIntervalMs)

  const snapshot = ref<InsightSnapshot | null>(null)
  const loading = ref(true)
  const refreshing = ref(false)
  const resolvedSource = ref<ActiveSourceKind>('metrics')
  const detectedLimits = ref<Partial<InsightLimits>>({})

  let lastInfo: InfoSchemaData | null = null
  let lastTelemetry: TelemetryMetrics = createEmptyTelemetry()
  let lastProbedKey = ''
  let lastSeenVersion = ''
  let pollTimer: ReturnType<typeof setTimeout> | null = null
  let isDisposed = false
  let inFlight = false
  let pendingRefresh = false

  function getEffectiveLimits(): InsightLimits {
    const manual = settings.limits
    const auto = detectedLimits.value
    return {
      writeBufferMB: manual.writeBufferMB ?? auto.writeBufferMB ?? null,
      queryMemoryMB: manual.queryMemoryMB ?? auto.queryMemoryMB ?? null,
      scanMemoryMB: manual.scanMemoryMB ?? auto.scanMemoryMB ?? null,
      writeCacheGB: manual.writeCacheGB ?? auto.writeCacheGB ?? null,
      storageQuotaGB: manual.storageQuotaGB ?? null,
    }
  }

  function rebuildFromCache(enrichTrends = false) {
    if (!lastInfo) return
    const built = buildInsightSnapshot({
      telemetry: lastTelemetry,
      info: lastInfo,
      limits: getEffectiveLimits(),
      activeSource: resolvedSource.value,
      sampleCount: directProvider.sampleCount,
      isSamplingRates: resolvedSource.value === 'metrics' && !directProvider.hasDelta,
      formatTimestamp: (ms) => formatDateTime(ms, 'TimestampMillisecond') || '--',
    })
    if (enrichTrends && resolvedSource.value === 'metrics') {
      directProvider.enrichTrendsFromSnapshot(built)
    }
    snapshot.value = built
  }

  function clearTimer() {
    if (pollTimer !== null) {
      clearTimeout(pollTimer)
      pollTimer = null
    }
  }

  function scheduleNext(onTick: () => void) {
    clearTimer()
    if (isDisposed || document.hidden) return
    // Do not continuously poll when connected to a distributed cluster (handled by standalone Cluster Insight app)
    if (lastInfo?.deployMode === 'cluster') return

    // Fast 2-second second sample when only 1 frame is buffered (no delta yet),
    // even if paused, so initial loads never stall on "Sampling first delta...".
    const needsSecondFrame =
      resolvedSource.value === 'metrics' && directProvider.sampleCount > 0 && !directProvider.hasDelta
    if (needsSecondFrame) {
      pollTimer = setTimeout(() => {
        onTick()
      }, 2000)
      return
    }

    if (settings.refreshIntervalMs <= 0) return

    pollTimer = setTimeout(() => {
      onTick()
    }, settings.refreshIntervalMs)
  }

  async function tick(): Promise<void> {
    if (isDisposed || inFlight) return
    inFlight = true
    refreshing.value = true

    try {
      const hostKey = getHostKey()
      directProvider = getProviderForHost(hostKey, settings.refreshIntervalMs)

      let info = await fetchInfoSchemaData(hostKey)
      if (lastSeenVersion && info.version && info.version !== lastSeenVersion) {
        resetInfoSchemaCache()
        info = await fetchInfoSchemaData(hostKey)
      }
      if (info.version) {
        lastSeenVersion = info.version
      }
      lastInfo = info

      if (info.deployMode === 'cluster') {
        resolvedSource.value = 'sql_only'
        lastTelemetry = createEmptyTelemetry()
      } else {
        const ok = await directProvider.sample()
        if (ok) {
          resolvedSource.value = 'metrics'
          lastTelemetry = directProvider.extractTelemetry()

          const probeKey = buildConfigProbeKey(hostKey, info, lastTelemetry)
          if (probeKey !== lastProbedKey) {
            lastProbedKey = probeKey
            const auto = await probeRunningConfigLimits()
            if (!isDisposed) {
              detectedLimits.value = auto ?? {}
            }
          }
        } else {
          resolvedSource.value = 'sql_only'
          lastTelemetry = createEmptyTelemetry()
        }
      }

      rebuildFromCache(true)
    } finally {
      loading.value = false
      refreshing.value = false
      inFlight = false
      if (pendingRefresh && !isDisposed) {
        pendingRefresh = false
        tick()
      } else {
        scheduleNext(tick)
      }
    }
  }

  async function refreshNow() {
    clearTimer()
    if (inFlight) {
      pendingRefresh = true
      return
    }
    await tick()
  }

  function loadModuleTrend(moduleId: string): TrendPoint[] {
    if (resolvedSource.value !== 'metrics') return []
    return directProvider.getModuleTrend(moduleId)
  }

  function onVisibilityChange() {
    if (document.hidden) {
      clearTimer()
    } else if (settings.refreshIntervalMs > 0) {
      tick()
    }
  }

  // Recompute watermarks instantly when manual limits or dashboard timezone change
  watch(
    () => ({ ...settings.limits, tz: timezone.value }),
    () => {
      rebuildFromCache(false)
    }
  )

  // Reschedule timer & adapt 2h trend cap when refresh interval changes
  watch(
    () => settings.refreshIntervalMs,
    (ms) => {
      directProvider.setRefreshInterval(ms)
      scheduleNext(tick)
    }
  )

  // Switch provider & reset SQL schema cache if user changes GreptimeDB host in global settings
  watch(
    () => appStore.host,
    () => {
      resetInfoSchemaCache()
      lastProbedKey = ''
      lastSeenVersion = ''
      detectedLimits.value = {}
      directProvider = getProviderForHost(getHostKey(), settings.refreshIntervalMs)
      clearTimer()
      tick()
    }
  )

  onMounted(() => {
    document.addEventListener('visibilitychange', onVisibilityChange)
    tick()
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
    detectedLimits,
    resolvedSource,
    refreshNow,
    updateLimits,
    probeRunningConfigLimits,
    loadModuleTrend,
  }
}
