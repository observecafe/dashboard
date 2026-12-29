<template>
  <div ref="pageRef" class="insight-page">
    <!-- ==================== 1. STANDARD PAGE HEADER (.gpt-page-header) ==================== -->
    <header class="gpt-page-header insight-page-header">
      <div class="insight-page-header__main">
        <h1 class="insight-page-header__title">{{ $t('insight.title') }}</h1>
        <span class="gpt-text-page-subtitle insight-page-header__subtitle">
          {{ $t('insight.subtitle') }}
          <template v-if="snapshot">
            ·
            {{ isCluster ? `${$t('insight.mode.cluster')} (${snapshot.nodeCount})` : $t('insight.mode.standalone') }}
          </template>
        </span>
      </div>

      <div v-if="!isCluster" class="insight-page-header__actions">
        <!-- Refresh Interval Selector -->
        <div class="toolbar-control">
          <span class="live-dot" :class="{ 'is-live': settings.refreshIntervalMs > 0 }" />
          <a-select
            v-model="settings.refreshIntervalMs"
            size="small"
            popup-container=".insight-page"
            :style="{ width: '96px' }"
          >
            <a-option :value="5000">5s</a-option>
            <a-option :value="10000">10s</a-option>
            <a-option :value="30000">30s</a-option>
            <a-option :value="0">{{ $t('insight.refresh.paused') }}</a-option>
          </a-select>
          <a-tooltip mini :content="$t('insight.refresh.now')">
            <a-button size="small" type="outline" :loading="refreshing" @click="refreshNow">
              <template #icon>
                <svg class="icon-14">
                  <use href="#refresh" />
                </svg>
              </template>
            </a-button>
          </a-tooltip>
        </div>

        <!-- Limits Settings Button -->
        <a-button size="small" type="outline" @click="limitsModalVisible = true">
          {{ $t('insight.limits.button') }}
        </a-button>

        <!-- Fit View Toggle -->
        <a-button size="small" :type="fitScale ? 'primary' : 'outline'" @click="toggleFitScale">
          {{ $t('insight.fitWindow') }}
        </a-button>

        <!-- Fullscreen Toggle -->
        <a-button size="small" :type="isFullscreen ? 'primary' : 'outline'" @click="toggleFullscreen">
          {{ $t('insight.fullscreen') }}
        </a-button>
      </div>
    </header>

    <!-- ==================== 2. SECONDARY STATUS & ALERT TOOLBAR (.gpt-results-toolbar) ==================== -->
    <div v-if="!isCluster && snapshot" class="gpt-results-toolbar insight-status-bar tabular">
      <div class="insight-status-bar__left">
        <template v-if="snapshot.process.version">
          <a
            v-if="versionReleaseUrl"
            :href="versionReleaseUrl"
            target="_blank"
            rel="noopener noreferrer"
            class="insight-status-bar__ver insight-gh-link"
          >
            GreptimeDB {{ normalizedVersionTag }}
          </a>
          <strong v-else class="insight-status-bar__ver">GreptimeDB {{ normalizedVersionTag }}</strong>
          <span class="status-sep">·</span>
        </template>
        <a
          v-if="snapshot.activeSource === 'metrics'"
          :href="metricsEndpointUrl"
          target="_blank"
          rel="noopener noreferrer"
          class="insight-gh-link"
          :title="metricsEndpointUrl"
        >
          {{ activeSourceLabel }}
        </a>
        <span v-else>{{ activeSourceLabel }}</span>
        <template v-if="snapshot.activeSource === 'metrics'">
          <span class="status-sep">·</span>
          <span>{{ $t('insight.source.samples', { count: snapshot.sampleCount }) }}</span>
        </template>

        <div class="watermark-legend">
          <span class="legend-item"><i style="background: #d2cce0" />{{ $t('insight.legend.idle') }}</span>
          <span class="legend-item"><i style="background: #4ade9c" />{{ $t('insight.legend.low') }}</span>
          <span class="legend-item"><i style="background: #20c37b" />{{ $t('insight.legend.normal') }}</span>
          <span class="legend-item"><i style="background: #e5b822" />{{ $t('insight.legend.warn') }}</span>
          <span class="legend-item"><i style="background: #f08c2e" />{{ $t('insight.legend.high') }}</span>
          <span class="legend-item"><i style="background: #ea325f" />{{ $t('insight.legend.critical') }}</span>
        </div>
      </div>

      <div class="insight-status-bar__right">
        <div class="alert-strip">
          <span v-if="snapshot.alerts.length === 0" class="alert-ok">
            <i class="status-dot-green" />
            {{ $t('insight.status.allHealthy') }}
          </span>
          <template v-else>
            <button
              v-if="criticalAlerts.length > 0"
              type="button"
              class="alert-pill alert-pill--crit"
              @click="focusAlert(criticalAlerts[0].cardId)"
            >
              {{ $t('insight.status.criticalCount', { count: criticalAlerts.length }) }}
            </button>
            <button
              v-if="warningAlerts.length > 0"
              type="button"
              class="alert-pill alert-pill--warn"
              @click="focusAlert(warningAlerts[0].cardId)"
            >
              {{ $t('insight.status.warningCount', { count: warningAlerts.length }) }}
            </button>
            <button type="button" class="alert-locate-link" @click="focusAlert(snapshot.alerts[0].cardId)">
              {{ $t('insight.status.locate', { label: snapshot.alerts[0].label }) }}
            </button>
          </template>
        </div>

        <span class="status-divider" />
        <span class="status-time">{{ $t('insight.status.lastRefresh') }}: {{ formattedTime }}</span>
      </div>
    </div>

    <!-- ==================== CONTEXT BANNERS ==================== -->
    <a-alert v-if="!isCluster && snapshot?.activeSource === 'sql_only'" type="warning" banner class="insight-banner">
      {{ $t('insight.degradedBanner') }}
    </a-alert>

    <!-- ==================== SCROLLABLE WORKBENCH CANVAS ==================== -->
    <main ref="viewportRef" class="insight-canvas">
      <div v-if="loading && !snapshot" class="insight-loading">
        <a-spin />
      </div>

      <!-- Distributed Cluster Notice (Standalone-Only Dashboard Insight) -->
      <div v-else-if="snapshot && isCluster" class="cluster-notice-wrap">
        <div class="cluster-notice-card">
          <div class="cluster-notice-card__badge">
            {{ $t('insight.clusterNotice.badge', { nodes: snapshot.nodeCount }) }}
          </div>
          <h2 class="cluster-notice-card__title">{{ $t('insight.clusterNotice.title') }}</h2>
          <p class="cluster-notice-card__desc">
            {{ $t('insight.clusterNotice.desc', { nodes: snapshot.nodeCount }) }}
          </p>
          <div class="cluster-notice-card__meta tabular">
            <a
              v-if="snapshot.process.version && versionReleaseUrl"
              :href="versionReleaseUrl"
              target="_blank"
              rel="noopener noreferrer"
              class="insight-gh-link"
            >
              GreptimeDB {{ normalizedVersionTag }}
            </a>
            <span v-else-if="snapshot.process.version">GreptimeDB {{ normalizedVersionTag }}</span>
            <span v-if="snapshot.process.addr || appStore.host">{{ snapshot.process.addr || appStore.host }}</span>
          </div>
          <a-button type="outline" size="small" :loading="refreshing" @click="refreshNow">
            {{ $t('insight.clusterNotice.recheck') }}
          </a-button>
        </div>
      </div>

      <div v-else-if="snapshot" ref="scalerRef" class="insight-scaler" :style="scalerStyle">
        <!-- SURFACE 1: UNIFIED PROCESS & LOCAL CONTROL OVERVIEW CARD -->
        <section class="overview-card">
          <div id="process-header" class="process-header">
            <div class="process-identity">
              <span class="process-badge">{{ $t('insight.process.badge') }}</span>
              <span class="process-host" :title="`Host: ${processHostLabel}`">
                <span class="process-host__prefix">Host</span>
                {{ processHostLabel }}
              </span>
              <span v-if="snapshot.process.uptime" class="process-meta tabular">
                · {{ $t('insight.process.uptime') }} <strong>{{ snapshot.process.uptime }}</strong>
              </span>
              <span v-if="snapshot.isSamplingRates" class="sampling-pill">
                {{ $t('insight.samplingHint') }}
              </span>
            </div>

            <div class="process-resources">
              <div
                id="process-cpu"
                class="res-clickable"
                :class="{ 'res-flashing': flashingCardId === 'process-cpu' }"
                @click="openModuleDrawer('host_resources')"
              >
                <WatermarkRing
                  :label="$t('insight.process.cpu')"
                  :percent="snapshot.process.cpuPct"
                  :level="cpuLevel"
                  :sub="cpuCoresSub"
                />
              </div>

              <div
                id="process-mem"
                class="res-bar-box res-clickable"
                :class="{ 'res-flashing': flashingCardId === 'process-mem' }"
                @click="openModuleDrawer('process_memory')"
              >
                <div class="res-bar-head tabular">
                  <span class="res-label">{{ $t('insight.process.memory') }}</span>
                  <span class="res-val" :style="memLevel >= 3 ? { color: WATERMARK_STYLES[memLevel].text } : undefined">
                    {{
                      snapshot.process.memTotalBytes
                        ? `${formatBytes(snapshot.process.memUsedBytes)} / ${formatBytes(
                            snapshot.process.memTotalBytes
                          )} (${formatPercent(snapshot.process.memPct, 0)})`
                        : formatBytes(snapshot.process.memUsedBytes)
                    }}
                  </span>
                </div>
                <WatermarkBar
                  :percent="snapshot.process.memPct"
                  :level="memLevel"
                  :height="6"
                  :brand-accent="snapshot.process.memPct === null && (snapshot.process.memUsedBytes ?? 0) > 0"
                />
                <div
                  v-if="snapshot.process.rssBytes !== null || snapshot.process.virtualMemBytes !== null"
                  class="res-bar-sub tabular"
                >
                  <span v-if="snapshot.process.rssBytes !== null"
                    >RSS {{ formatBytes(snapshot.process.rssBytes) }}</span
                  >
                  <span v-if="snapshot.process.virtualMemBytes !== null"
                    >VSZ {{ formatBytes(snapshot.process.virtualMemBytes) }}</span
                  >
                </div>
              </div>

              <div
                v-if="
                  snapshot.process.jemallocAllocatedBytes !== null || snapshot.process.jemallocResidentBytes !== null
                "
                class="res-bar-box res-bar-box--heap res-clickable"
                @click="openModuleDrawer('process_heap')"
              >
                <div class="res-bar-head tabular">
                  <span class="res-label">{{ $t('insight.process.heap') }}</span>
                  <span class="res-val">{{ formatBytes(snapshot.process.jemallocAllocatedBytes) }}</span>
                </div>
                <WatermarkBar :percent="heapAllocRatioPct" :level="2" :height="6" brand-accent />
                <div class="res-bar-sub tabular">
                  <span>Res {{ formatBytes(snapshot.process.jemallocResidentBytes) }}</span>
                  <span v-if="snapshot.process.jemallocFragRatio !== null">
                    {{ snapshot.process.jemallocFragRatio.toFixed(1) }}x
                  </span>
                </div>
              </div>

              <div
                v-if="snapshot.process.openFds !== null"
                id="process-fds"
                class="res-bar-box res-bar-box--fd res-clickable"
                :class="{ 'res-flashing': flashingCardId === 'process-fds' }"
                @click="openModuleDrawer('process_fds')"
              >
                <div class="res-bar-head tabular">
                  <span class="res-label">{{ $t('insight.process.openFds') }}</span>
                  <span class="res-val" :style="fdLevel >= 3 ? { color: WATERMARK_STYLES[fdLevel].text } : undefined">
                    {{ formatCompactNumber(snapshot.process.openFds) }}
                  </span>
                </div>
                <WatermarkBar :percent="snapshot.process.fdPct" :level="fdLevel" :height="6" />
                <div class="res-bar-sub tabular">
                  <span v-if="snapshot.process.maxFds !== null">
                    / {{ formatCompactNumber(snapshot.process.maxFds) }}
                  </span>
                  <span v-if="snapshot.process.fdPct !== null">{{ formatPercent(snapshot.process.fdPct, 1) }}</span>
                </div>
              </div>

              <div
                id="process-threads"
                class="res-bar-box res-bar-box--sm res-clickable"
                :class="{ 'res-flashing': flashingCardId === 'process-threads' }"
                @click="openModuleDrawer('D16')"
              >
                <div class="res-bar-head tabular">
                  <span class="res-label">{{ $t('insight.process.threads') }}</span>
                  <span class="res-val" :style="{ color: WATERMARK_STYLES[thrLevel].text }">
                    {{
                      snapshot.process.threadsAlive !== null
                        ? `${formatPercent(snapshot.process.threadsIdlePct, 0)} (${snapshot.process.threadsIdle ?? 0}/${
                            snapshot.process.threadsAlive
                          })`
                        : '—'
                    }}
                  </span>
                </div>
                <WatermarkBar :percent="snapshot.process.threadsIdlePct" :level="thrLevel" :height="6" />
                <div
                  v-if="snapshot.process.osThreads !== null || snapshot.process.runtimePools.length > 0"
                  class="res-bar-sub tabular"
                >
                  <span v-if="snapshot.process.osThreads !== null">
                    {{ $t('insight.process.osThreads', { count: snapshot.process.osThreads }) }}
                  </span>
                  <span v-if="snapshot.process.runtimePools.length > 0">
                    {{ $t('insight.process.pools', { count: snapshot.process.runtimePools.length }) }}
                  </span>
                </div>
              </div>
            </div>
          </div>

          <!-- Integrated Local Control Plane Strip -->
          <div class="local-control-bar tabular">
            <div class="local-control-bar__items">
              <span class="local-control-bar__title">
                <i class="status-dot-green" />
                {{ $t('insight.localControl.title') }}
              </span>
              <span
                >{{ $t('insight.localControl.metadata') }}: <strong>{{ snapshot.control.metadataEngine }}</strong></span
              >
              <span
                >{{ $t('insight.localControl.procedures') }}:
                <strong class="text-ok">{{ snapshot.control.activeProcedures ?? 0 }}</strong></span
              >
              <span
                >{{ $t('insight.localControl.databases') }}:
                <strong>{{ snapshot.control.databases ?? '—' }}</strong></span
              >
              <span
                >{{ $t('insight.localControl.tables') }}: <strong>{{ snapshot.control.tables ?? '—' }}</strong></span
              >
              <span
                >{{ $t('insight.localControl.regions') }}:
                <strong>{{ formatCompactNumber(snapshot.control.regions) }}</strong></span
              >
              <span
                >{{ $t('insight.localControl.rows') }}:
                <strong class="text-purple">{{ formatCompactNumber(snapshot.control.totalRows) }}</strong></span
              >
            </div>
            <span class="local-control-bar__hint">{{ $t('insight.localControl.standaloneHint') }}</span>
          </div>
        </section>

        <!-- SURFACE 2: 4-COLUMN DATA PLANE WITH ANIMATED PIPES -->
        <div class="data-plane-grid">
          <IngressPanel
            :data="snapshot.ingress"
            :is-sampling="snapshot.isSamplingRates"
            :flashing-card-id="flashingCardId"
            @select="openModuleDrawer"
          />

          <!-- Pipe Bridge 1: Ingress <-> Frontend -->
          <div class="pipe-col">
            <FlowPipe :pipe="snapshot.pipes.p1WriteIn" :sub-label="$t('insight.pipe.write')" />
            <FlowPipe :pipe="snapshot.pipes.p2QueryIn" :sub-label="$t('insight.pipe.read')" />
          </div>

          <div class="fe-flow-col">
            <FrontendContainer
              class="fe-flow-col__fe"
              :data="snapshot.frontend"
              :flashing-card-id="flashingCardId"
              @select="openModuleDrawer"
            />
            <FlownodeBar
              :data="snapshot.flownode"
              :mirror-rate="snapshot.frontend.f5.flowMirrorRate"
              :flashing-card-id="flashingCardId"
              @select="openModuleDrawer"
            />
          </div>

          <!-- Pipe Bridge 2: Frontend <-> Datanode -->
          <div class="pipe-col">
            <FlowPipe :pipe="snapshot.pipes.p3FeToDnWrite" :sub-label="$t('insight.pipe.inProcWrite')" />
            <FlowPipe :pipe="snapshot.pipes.p4FeToDnRead" :sub-label="$t('insight.pipe.regionRead')" />
          </div>

          <DatanodeContainer :data="snapshot.datanode" :flashing-card-id="flashingCardId" @select="openModuleDrawer" />

          <!-- Pipe Bridge 3: Datanode <-> Storage -->
          <div class="pipe-col">
            <FlowPipe :pipe="snapshot.pipes.p5DnToStorageWrite" :sub-label="$t('insight.pipe.flushWrite')" />
            <FlowPipe :pipe="snapshot.pipes.p6StorageToDnRead" :sub-label="$t('insight.pipe.sstRead')" />
          </div>

          <StoragePanel :data="snapshot.storage" :flashing-card-id="flashingCardId" @select="openModuleDrawer" />
        </div>
      </div>
    </main>

    <!-- ==================== L3 DETAIL DRAWER ==================== -->
    <DetailDrawer
      :visible="drawerVisible"
      :module-id="activeModuleId"
      :level="activeModuleLevel"
      :rows="activeModuleRows"
      :running-queries="snapshot?.runningQueries ?? []"
      :trend-points="trendPoints"
      @close="drawerVisible = false"
    />

    <!-- ==================== MANUAL LIMITS MODAL ==================== -->
    <LimitsModal
      :visible="limitsModalVisible"
      :limits="settings.limits"
      :detected-limits="detectedLimits"
      @close="limitsModalVisible = false"
      @save="updateLimits"
    />
  </div>
</template>

<script setup lang="ts">
  import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
  import { useI18n } from 'vue-i18n'
  import { useAppStore } from '@/store'
  import { useDateTimeFormat } from '@/hooks/use-date-time-format'
  import type { TrendPoint, WatermarkLevel } from './types'
  import { buildGreptimeReleaseUrl, normalizeVersionTag } from './spec/github-links'
  import {
    formatBytes,
    formatCompactNumber,
    formatPercent,
    getLatencyLevel,
    getLevelHigherBetter,
    getLevelHigherWorse,
    WATERMARK_STYLES,
  } from './spec/watermarks'
  import useInsightEngine from './composables/use-insight-engine'
  import FlowPipe from './components/primitives/FlowPipe.vue'
  import WatermarkBar from './components/primitives/WatermarkBar.vue'
  import WatermarkRing from './components/primitives/WatermarkRing.vue'
  import DetailDrawer from './components/primitives/DetailDrawer.vue'
  import LimitsModal from './components/shell/LimitsModal.vue'
  import IngressPanel from './components/sections/IngressPanel.vue'
  import FrontendContainer from './components/sections/FrontendContainer.vue'
  import DatanodeContainer from './components/sections/DatanodeContainer.vue'
  import StoragePanel from './components/sections/StoragePanel.vue'
  import FlownodeBar from './components/sections/FlownodeBar.vue'

  defineOptions({
    name: 'Insight',
  })

  const { t } = useI18n()
  const appStore = useAppStore()
  const { formatDateTime } = useDateTimeFormat()

  const { snapshot, loading, refreshing, settings, detectedLimits, refreshNow, updateLimits, loadModuleTrend } =
    useInsightEngine()

  const pageRef = ref<HTMLElement | null>(null)
  const viewportRef = ref<HTMLElement | null>(null)
  const scalerRef = ref<HTMLElement | null>(null)
  const fitScale = ref(false)
  const scaleFactor = ref(1)
  const isFullscreen = ref(false)
  const limitsModalVisible = ref(false)
  const flashingCardId = ref<string | null>(null)

  // L3 Detail Drawer state
  const drawerVisible = ref(false)
  const activeModuleId = ref<string | null>(null)
  const trendPoints = ref<TrendPoint[]>([])

  const isCluster = computed(() => snapshot.value?.deployMode === 'cluster')
  const processHostLabel = computed(
    () => snapshot.value?.process.hostname || snapshot.value?.process.addr || appStore.host || 'localhost'
  )
  const normalizedVersionTag = computed(() => normalizeVersionTag(snapshot.value?.process.version))
  const versionReleaseUrl = computed(() => buildGreptimeReleaseUrl(snapshot.value?.process.version))
  const metricsEndpointUrl = computed(() => {
    const base = (appStore.host || window.location.origin).trim().replace(/\/+$/, '')
    return `${base}/metrics`
  })

  const activeSourceLabel = computed(() => {
    const src = snapshot.value?.activeSource
    if (src === 'metrics') return t('insight.source.metrics')
    return t('insight.source.sqlOnly')
  })

  const cpuLevel = computed(() => getLevelHigherWorse(snapshot.value?.process.cpuPct))
  const cpuCoresSub = computed(() => {
    const p = snapshot.value?.process
    if (!p?.cpuTotalMillicores) return ''
    const totalC = p.cpuTotalMillicores / 1000
    const totalStr = totalC >= 10 ? totalC.toFixed(0) : totalC.toFixed(1)
    if (p.cpuUsedMillicores !== null) {
      const usedC = p.cpuUsedMillicores / 1000
      const usedStr = usedC >= 10 ? usedC.toFixed(1) : usedC.toFixed(2)
      return `${usedStr} / ${totalStr}C`
    }
    return `${totalStr}C`
  })
  const heapAllocRatioPct = computed(() => {
    const alloc = snapshot.value?.process.jemallocAllocatedBytes
    const res = snapshot.value?.process.jemallocResidentBytes
    if (alloc === null || alloc === undefined || !res || res <= 0) return null
    return Math.min(100, (alloc / res) * 100)
  })
  const memLevel = computed(() => getLevelHigherWorse(snapshot.value?.process.memPct))
  const fdLevel = computed(() => getLevelHigherWorse(snapshot.value?.process.fdPct))
  const thrLevel = computed(() =>
    getLevelHigherBetter(snapshot.value?.process.threadsIdlePct, { low: 60, normal: 35, warn: 20, high: 10 })
  )

  const criticalAlerts = computed(() => (snapshot.value?.alerts || []).filter((a) => a.level === 5))
  const warningAlerts = computed(() => (snapshot.value?.alerts || []).filter((a) => a.level === 3 || a.level === 4))

  const formattedTime = computed(() => {
    if (!snapshot.value) return '----/--/-- --:--:--'
    return formatDateTime(snapshot.value.timestamp, 'TimestampMillisecond') || '--:--:--'
  })

  const scalerStyle = computed(() => {
    if (!fitScale.value || Math.abs(scaleFactor.value - 1) < 0.01) return undefined
    return {
      transform: `scale(${scaleFactor.value.toFixed(3)})`,
      transformOrigin: scaleFactor.value < 1 ? 'top left' : 'top center',
    }
  })

  const activeModuleRows = computed(() => {
    if (!activeModuleId.value || !snapshot.value) return []
    return snapshot.value.details[activeModuleId.value] || []
  })

  const activeModuleLevel = computed<WatermarkLevel | null>(() => {
    const id = activeModuleId.value
    const s = snapshot.value
    if (!id || !s) return null
    const map: Record<string, WatermarkLevel> = {
      host_resources: cpuLevel.value,
      process_memory: memLevel.value,
      process_heap: (s.process.jemallocAllocatedBytes ?? 0) > 0 ? 2 : 0,
      process_fds: fdLevel.value,
      ingress: (s.ingress.totalWriteRows ?? 0) > 0 ? 2 : 0,
      ingress_read: getLatencyLevel(s.ingress.queryP99Ms, { normal: 20, warn: 120, high: 300, critical: 600 }),
      ingress_error: s.ingress.errorLevel,
      F1: s.frontend.f1.level,
      F2: s.frontend.f2.level,
      F3: s.frontend.f3.level,
      F4: s.frontend.f4.level,
      F5: s.frontend.f5.level,
      F6: s.frontend.f6.level,
      F7: s.frontend.f7.level,
      F8: s.frontend.f8.level,
      D1: s.datanode.d1.level,
      D2: s.datanode.d2.level,
      D3: s.datanode.d3.level,
      D4: s.datanode.d4.level,
      D5: s.datanode.d5.level,
      D6: s.datanode.d6.level,
      D9: s.datanode.d9.level,
      D10: s.datanode.d10.level,
      D11: s.datanode.d11.level,
      D13: s.datanode.d13.level,
      storage: s.storage.quotaLevel,
      storage_wcache: s.storage.writeCacheLevel,
      FL1: s.flownode.level,
      FL2: s.flownode.level,
      FL3: s.flownode.level,
    }
    const bg = s.datanode.bgTasks.find((b) => b.id === id)
    if (bg) return bg.level
    return map[id] ?? 0
  })

  function recomputeFitScale() {
    if (!fitScale.value || !viewportRef.value) {
      scaleFactor.value = 1
      return
    }
    const availW = viewportRef.value.clientWidth - 32
    const availH = viewportRef.value.clientHeight - 32
    const natW = scalerRef.value?.offsetWidth || 1210
    const natH = scalerRef.value?.offsetHeight || 740
    const ratio = Math.min(availW / natW, availH / natH)
    scaleFactor.value = Math.max(0.65, Math.min(1.22, ratio))
  }

  function toggleFitScale() {
    fitScale.value = !fitScale.value
    nextTick(recomputeFitScale)
  }

  function handleWindowResize() {
    if (fitScale.value) recomputeFitScale()
  }

  interface WebkitDocument extends Document {
    webkitFullscreenElement?: Element | null
    webkitExitFullscreen?: () => Promise<void> | void
  }

  interface WebkitHTMLElement extends HTMLElement {
    webkitRequestFullscreen?: () => Promise<void> | void
  }

  function getFullscreenElement(): Element | null {
    const doc = document as WebkitDocument
    return doc.fullscreenElement ?? doc.webkitFullscreenElement ?? null
  }

  function handleFullscreenChange() {
    isFullscreen.value = Boolean(getFullscreenElement())
    handleWindowResize()
  }

  onMounted(() => {
    window.addEventListener('resize', handleWindowResize)
    document.addEventListener('fullscreenchange', handleFullscreenChange)
    document.addEventListener('webkitfullscreenchange', handleFullscreenChange)
  })

  onBeforeUnmount(() => {
    window.removeEventListener('resize', handleWindowResize)
    document.removeEventListener('fullscreenchange', handleFullscreenChange)
    document.removeEventListener('webkitfullscreenchange', handleFullscreenChange)
  })

  function toggleFullscreen() {
    if (!pageRef.value) return
    const doc = document as WebkitDocument
    const el = pageRef.value as WebkitHTMLElement
    if (getFullscreenElement()) {
      const exitFn = doc.exitFullscreen?.bind(doc) ?? doc.webkitExitFullscreen?.bind(doc)
      if (exitFn) Promise.resolve(exitFn()).catch(() => undefined)
    } else {
      const reqFn = el.requestFullscreen?.bind(el) ?? el.webkitRequestFullscreen?.bind(el)
      if (reqFn) Promise.resolve(reqFn()).catch(() => undefined)
    }
  }

  function focusAlert(cardId: string) {
    const el = document.getElementById(cardId)
    if (!el) return
    el.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' })
    flashingCardId.value = cardId
    setTimeout(() => {
      if (flashingCardId.value === cardId) flashingCardId.value = null
    }, 1500)
  }

  function openModuleDrawer(moduleId: string) {
    activeModuleId.value = moduleId
    drawerVisible.value = true
    trendPoints.value = loadModuleTrend(moduleId)
  }

  // Keep drawer sparkline refreshed on every new sample while open
  watch(
    () => snapshot.value?.timestamp,
    () => {
      if (drawerVisible.value && activeModuleId.value && snapshot.value?.activeSource === 'metrics') {
        trendPoints.value = loadModuleTrend(activeModuleId.value)
      }
    }
  )
</script>

<style scoped lang="less">
  .insight-page {
    --ins-stage-gap: 10px;
    --ins-role-radius: var(--gpt-radius-md, 8px);
    --ins-role-pad: 9px;
    --ins-role-gap: 8px;
    --ins-card-radius: 6px;
    --ins-card-pad: 8px;
    --ins-card-title-fs: 11px;
    --ins-body-fs: 11px;
    --ins-metric-fs: 10.5px;
    --ins-hero-fs: 17px;
    --ins-mid-fs: 14px;
    --ins-role-title-fs: 12px;
    --ins-pipe-rate-fs: 11px;
    --ins-pipe-sub-fs: 9.5px;

    position: relative;
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
    background: var(--gpt-bg-app);
    color: var(--gpt-text-primary);
    overflow: hidden;

    &:fullscreen,
    &:-webkit-full-screen {
      background: var(--gpt-bg-app);
      width: 100%;
      height: 100%;
    }

    @media (min-width: 1800px) {
      --ins-stage-gap: 14px;
      --ins-role-pad: 12px;
      --ins-role-gap: 10px;
      --ins-card-pad: 10px 11px;
      --ins-card-title-fs: 12px;
      --ins-body-fs: 11.5px;
      --ins-metric-fs: 11px;
      --ins-hero-fs: 20px;
      --ins-mid-fs: 16px;
      --ins-role-title-fs: 12.5px;
      --ins-pipe-rate-fs: 11.5px;
      --ins-pipe-sub-fs: 10px;
    }

    @media (min-width: 2200px) and (min-height: 1050px) {
      --ins-stage-gap: 16px;
      --ins-role-pad: 14px;
      --ins-role-gap: 12px;
      --ins-card-pad: 12px 14px;
      --ins-card-title-fs: 13px;
      --ins-body-fs: 12.5px;
      --ins-metric-fs: 12px;
      --ins-hero-fs: 24px;
      --ins-mid-fs: 18px;
      --ins-role-title-fs: 13px;
      --ins-pipe-rate-fs: 12px;
      --ins-pipe-sub-fs: 11px;
    }
  }

  /* ---- Standard Dashboard Page Header ---- */
  .insight-page-header {
    justify-content: space-between;
    gap: var(--gpt-gap-lg);
    flex-wrap: wrap;
  }

  .insight-page-header__main {
    display: flex;
    align-items: baseline;
    gap: var(--gpt-gap-lg);
    min-width: 0;
    flex-wrap: wrap;
  }

  .insight-page-header__title {
    margin: 0;
    font-size: var(--gpt-font-xl);
    font-weight: var(--gpt-font-weight-bold);
    line-height: 1.2;
    color: var(--gpt-text-primary);
  }

  .insight-page-header__subtitle {
    font-size: var(--gpt-font-md);
    font-weight: var(--gpt-font-weight-regular);
    color: var(--gpt-text-secondary);
  }

  .insight-page-header__actions {
    display: flex;
    align-items: center;
    gap: var(--gpt-gap-md);
    flex-wrap: wrap;
  }

  .toolbar-control {
    display: inline-flex;
    align-items: center;
    gap: var(--gpt-gap-sm);
  }

  .live-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--gpt-text-muted);

    &.is-live {
      background: var(--success-color, #20c37b);
      animation: insight-live-pulse 1.8s ease-in-out infinite;
    }
  }

  @keyframes insight-live-pulse {
    0%,
    100% {
      opacity: 1;
    }
    50% {
      opacity: 0.4;
    }
  }

  /* ---- Secondary Status, Legend & Alert Bar (replaces bottom double footer) ---- */
  .insight-status-bar {
    min-height: 36px;
    padding: 5px var(--gpt-page-padding-x);
    font-size: var(--gpt-font-sm);
    color: var(--gpt-text-secondary);
    flex-wrap: wrap;
  }

  .insight-status-bar__left,
  .insight-status-bar__right {
    display: flex;
    align-items: center;
    gap: var(--gpt-gap-md);
    flex-wrap: wrap;
  }

  .insight-status-bar__ver {
    color: var(--gpt-text-primary);
    font-weight: 600;
  }

  .status-sep {
    color: var(--gpt-text-muted);
  }

  .status-divider {
    width: 1px;
    height: 12px;
    background: var(--gpt-border-strong);
  }

  .status-time {
    color: var(--gpt-text-secondary);
    white-space: nowrap;
  }

  .watermark-legend {
    display: none;
    align-items: center;
    gap: 8px;
    padding-left: var(--gpt-gap-md);
    border-left: 1px solid var(--gpt-border-default);
    font-size: var(--gpt-font-sm);
    color: var(--gpt-text-secondary);

    @media (min-width: 1320px) {
      display: inline-flex;
    }
  }

  .legend-item {
    display: inline-flex;
    align-items: center;
    gap: 4px;

    i {
      display: inline-block;
      width: 8px;
      height: 8px;
      border-radius: 2px;
    }
  }

  .insight-banner {
    flex-shrink: 0;
  }

  /* ---- Main Workbench Canvas (aligned with Flow / Signals Explore) ---- */
  .insight-canvas {
    flex: 1;
    min-height: 0;
    overflow: auto;
    display: flex;
    flex-direction: column;
    padding: 12px var(--gpt-page-padding-x);
    background: var(--gpt-bg-app);

    @media (min-width: 1800px) {
      padding: 16px 20px;
    }

    @media (min-width: 2200px) {
      padding: 20px 24px;
    }
  }

  .insight-loading {
    height: 360px;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .cluster-notice-wrap {
    flex: 1;
    min-height: 420px;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 24px;
  }

  .cluster-notice-card {
    max-width: 520px;
    width: 100%;
    padding: 28px 32px;
    border-radius: var(--gpt-radius-md);
    background: var(--gpt-bg-panel);
    border: 1px solid var(--gpt-border-default);
    box-shadow: var(--gpt-shadow-sm);
    text-align: center;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 12px;
  }

  .cluster-notice-card__badge {
    font-size: var(--gpt-font-sm);
    font-weight: 600;
    padding: 2px 10px;
    border-radius: 999px;
    background: var(--gpt-nav-active-bg);
    color: var(--gpt-main-purple);
  }

  .cluster-notice-card__title {
    margin: 0;
    font-size: var(--gpt-font-xl);
    font-weight: 700;
    color: var(--gpt-text-primary);
  }

  .cluster-notice-card__desc {
    margin: 0;
    font-size: var(--gpt-font-md);
    line-height: 1.65;
    color: var(--gpt-brand-700);
  }

  .cluster-notice-card__meta {
    display: inline-flex;
    align-items: center;
    gap: 12px;
    font-size: var(--gpt-font-sm);
    color: var(--gpt-text-secondary);
    padding: 4px 12px;
    border-radius: var(--gpt-radius-sm);
    background: var(--gpt-bg-surface);
    border: 1px solid var(--gpt-border-default);
  }

  .insight-scaler {
    width: 100%;
    min-width: 1180px;
    max-width: 2240px;
    margin: 0 auto;
    flex: 1 0 auto;
    display: flex;
    flex-direction: column;
    gap: var(--ins-stage-gap);
    transform-origin: top left;
    transition: transform 0.2s ease;
  }

  /* ---- Surface 1: Unified Process & Control Overview Card (.gpt-surface-card) ---- */
  .overview-card {
    flex-shrink: 0;
    background: var(--gpt-bg-panel);
    border: 1px solid var(--gpt-border-default);
    border-radius: var(--gpt-radius-md);
    box-shadow: var(--gpt-shadow-sm);
    overflow: hidden;
  }

  .process-header {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 10px 14px;

    @media (min-width: 1800px) {
      padding: 12px 18px;
    }
  }

  .process-identity {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
  }

  .process-badge {
    font-size: var(--gpt-font-sm);
    font-weight: 700;
    padding: 2px 8px;
    border-radius: var(--gpt-radius-sm);
    background: var(--gpt-main-dark);
    color: var(--gpt-text-inverse);
    letter-spacing: 0.02em;
  }

  .process-host {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: var(--gpt-font-md);
    font-weight: 700;
    color: var(--gpt-text-primary);
  }

  .process-host__prefix {
    font-size: 10px;
    font-weight: 600;
    padding: 1px 5px;
    border-radius: 4px;
    background: var(--gpt-table-head-bg, #f4f2f8);
    color: var(--gpt-text-secondary);
    text-transform: uppercase;
    letter-spacing: 0.03em;
  }

  .process-meta {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--gpt-font-base);
    color: var(--gpt-text-secondary);

    strong {
      color: var(--gpt-text-primary);
    }
  }

  .insight-gh-link {
    color: var(--gpt-main-purple, #702fed);
    font-weight: 600;
    text-decoration: none;

    &:hover {
      text-decoration: underline;
    }
  }

  .sampling-pill {
    font-size: var(--gpt-font-sm);
    padding: 1px 8px;
    border-radius: 999px;
    background: var(--gpt-nav-active-bg);
    color: var(--gpt-main-purple);
    font-weight: 600;
  }

  .process-resources {
    display: flex;
    align-items: center;
    gap: 16px;
    flex-wrap: wrap;
  }

  .res-clickable {
    cursor: pointer;
    border-radius: var(--gpt-radius-sm);
    padding: 2px 5px;
    transition: background-color 0.15s ease, box-shadow 0.15s ease;

    &:hover {
      background: var(--gpt-nav-active-bg);
    }

    &.res-flashing {
      outline: 2px solid var(--gpt-main-purple, #702fed);
      outline-offset: 2px;
      box-shadow: 0 0 0 4px rgba(112, 47, 237, 0.2);
    }
  }

  .res-bar-box {
    width: 218px;

    &--heap {
      width: 164px;
    }

    &--fd {
      width: 118px;
    }

    &--sm {
      width: 168px;
    }

    @media (min-width: 2200px) and (min-height: 1050px) {
      width: 260px;

      &--heap {
        width: 196px;
      }

      &--fd {
        width: 142px;
      }

      &--sm {
        width: 204px;
      }
    }
  }

  .res-bar-head {
    display: flex;
    justify-content: space-between;
    font-size: var(--ins-body-fs);
    margin-bottom: 3px;
    gap: 6px;
  }

  .res-bar-sub {
    display: flex;
    justify-content: space-between;
    font-size: 10px;
    color: var(--gpt-text-secondary);
    margin-top: 2px;
    gap: 6px;
    white-space: nowrap;
  }

  .res-label {
    color: var(--gpt-text-secondary);
    white-space: nowrap;
  }

  .res-val {
    font-weight: 600;
    color: var(--gpt-text-primary);
    white-space: nowrap;
  }

  .local-control-bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 6px 14px;
    background: var(--gpt-bg-header);
    border-top: 1px solid var(--gpt-border-default);
    font-size: var(--ins-body-fs);
    color: var(--gpt-text-secondary);

    @media (min-width: 1800px) {
      padding: 8px 18px;
    }

    strong {
      color: var(--gpt-text-primary);
    }
  }

  .local-control-bar__items {
    display: flex;
    align-items: center;
    gap: 14px;
    flex-wrap: wrap;
  }

  .local-control-bar__title {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    color: var(--gpt-text-primary);
    font-weight: 600;
  }

  .local-control-bar__hint {
    font-size: var(--gpt-font-sm);
    color: var(--gpt-text-muted);
  }

  .status-dot-green {
    display: inline-block;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--success-color, #20c37b);
  }

  .text-ok {
    color: #0d8a55 !important;
  }

  .text-purple {
    color: var(--gpt-main-purple) !important;
  }

  /* ---- Surface 2: 4-Column Data Plane Stage ---- */
  .data-plane-grid {
    flex: 1 0 auto;
    max-height: 800px;
    display: grid;
    align-items: stretch;
    grid-template-columns: 164px 32px minmax(334px, 1fr) 34px minmax(436px, 1.32fr) 32px 192px;

    @media (min-width: 1800px) {
      grid-template-columns:
        minmax(196px, 0.44fr)
        minmax(42px, 52px)
        minmax(420px, 1fr)
        minmax(48px, 58px)
        minmax(540px, 1.34fr)
        minmax(42px, 52px)
        minmax(210px, 0.48fr);
    }

    @media (min-width: 2200px) and (min-height: 1050px) {
      grid-template-columns:
        minmax(224px, 0.44fr)
        minmax(48px, 60px)
        minmax(480px, 1fr)
        minmax(54px, 66px)
        minmax(620px, 1.36fr)
        minmax(48px, 60px)
        minmax(240px, 0.48fr);
    }
  }

  .fe-flow-col {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
  }

  .fe-flow-col__fe {
    flex: 1;
  }

  .pipe-col {
    display: flex;
    flex-direction: column;
    justify-content: space-around;
    padding: 48px 0 96px;
  }

  .alert-strip {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .alert-ok {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    color: #0d8a55;
    font-weight: 600;
  }

  .alert-pill {
    font-size: var(--gpt-font-sm);
    font-weight: 700;
    padding: 1px 9px;
    border-radius: 999px;
    border: 1px solid transparent;
    cursor: pointer;

    &--crit {
      background: var(--danger-bg-color, #fff0f4);
      border-color: rgba(234, 50, 95, 0.4);
      color: #c81e45;
    }

    &--warn {
      background: var(--warning-bg-color, #fcf7e6);
      border-color: rgba(220, 174, 40, 0.45);
      color: #9a7308;
    }
  }

  .alert-locate-link {
    border: none;
    background: transparent;
    color: var(--gpt-main-purple);
    font-size: var(--gpt-font-sm);
    font-weight: 600;
    cursor: pointer;
    padding: 0;

    &:hover {
      text-decoration: underline;
    }
  }

  .tabular {
    font-variant-numeric: tabular-nums;
  }
</style>
