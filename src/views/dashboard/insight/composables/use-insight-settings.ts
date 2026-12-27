import { reactive, watch } from 'vue'
import type { DataSourceMode, InsightLimits, InsightSettings } from '../types'

const STORAGE_KEY = 'greptimedb_insight_settings_v1'

const DEFAULT_SETTINGS: InsightSettings = {
  sourceMode: 'auto',
  metricsDb: '',
  refreshIntervalMs: 10_000,
  limits: {
    writeBufferMB: null,
    queryMemoryMB: null,
    scanMemoryMB: null,
    writeCacheGB: null,
    storageQuotaGB: null,
  },
}

function cloneDefaults(): InsightSettings {
  return {
    ...DEFAULT_SETTINGS,
    limits: { ...DEFAULT_SETTINGS.limits },
  }
}

function loadSettings(): InsightSettings {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return cloneDefaults()
    const parsed = JSON.parse(raw)
    return {
      sourceMode: (['auto', 'metrics', 'promql'].includes(parsed.sourceMode)
        ? parsed.sourceMode
        : 'auto') as DataSourceMode,
      metricsDb: typeof parsed.metricsDb === 'string' ? parsed.metricsDb : '',
      refreshIntervalMs:
        typeof parsed.refreshIntervalMs === 'number' && parsed.refreshIntervalMs >= 0
          ? parsed.refreshIntervalMs
          : 10_000,
      limits: {
        writeBufferMB: typeof parsed.limits?.writeBufferMB === 'number' ? parsed.limits.writeBufferMB : null,
        queryMemoryMB: typeof parsed.limits?.queryMemoryMB === 'number' ? parsed.limits.queryMemoryMB : null,
        scanMemoryMB: typeof parsed.limits?.scanMemoryMB === 'number' ? parsed.limits.scanMemoryMB : null,
        writeCacheGB: typeof parsed.limits?.writeCacheGB === 'number' ? parsed.limits.writeCacheGB : null,
        storageQuotaGB: typeof parsed.limits?.storageQuotaGB === 'number' ? parsed.limits.storageQuotaGB : null,
      },
    }
  } catch {
    return cloneDefaults()
  }
}

export function useInsightSettings() {
  const settings = reactive<InsightSettings>(loadSettings())

  watch(
    () => ({ ...settings, limits: { ...settings.limits } }),
    (next) => {
      try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
      } catch {
        // Ignore storage quota errors
      }
    },
    { deep: true }
  )

  const updateLimits = (next: Partial<InsightLimits>) => {
    settings.limits = { ...settings.limits, ...next }
  }

  return {
    settings,
    updateLimits,
  }
}
