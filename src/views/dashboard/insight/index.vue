<template>
  <div ref="pageRef" class="insight-page">
    <!-- ==================== TOP TOOLBAR ==================== -->
    <header class="insight-toolbar">
      <div class="insight-toolbar__left">
        <div class="insight-title-group">
          <h1 class="insight-title">{{ $t('insight.title') }}</h1>
          <span class="insight-badge">{{ $t('insight.subtitle') }}</span>
          <span v-if="snapshot" class="mode-pill">
            {{ isCluster ? `${$t('insight.mode.cluster')} (${snapshot.nodeCount})` : $t('insight.mode.standalone') }}
          </span>
        </div>
      </div>

      <div v-if="!isCluster" class="insight-toolbar__right">
        <!-- Refresh Interval Selector -->
        <div class="toolbar-control">
          <span class="live-dot" :class="{ 'is-live': settings.refreshIntervalMs > 0 }" />
          <a-select v-model="settings.refreshIntervalMs" size="mini" :style="{ width: '92px' }">
            <a-option :value="5000">5s</a-option>
            <a-option :value="10000">10s</a-option>
            <a-option :value="30000">30s</a-option>
            <a-option :value="0">{{ $t('insight.refresh.paused') }}</a-option>
          </a-select>
          <a-tooltip mini :content="$t('insight.refresh.now')">
            <a-button size="mini" type="text" :loading="refreshing" @click="refreshNow">
              <template #icon>
                <svg class="icon-14">
                  <use href="#refresh" />
                </svg>
              </template>
            </a-button>
          </a-tooltip>
        </div>

        <!-- Limits Settings Button -->
        <a-button size="mini" type="outline" @click="limitsModalVisible = true">
          {{ $t('insight.limits.button') }}
        </a-button>

        <!-- Fit View Toggle -->
        <a-button size="mini" :type="fitScale ? 'primary' : 'outline'" @click="toggleFitScale">
          {{ $t('insight.fitWindow') }}
        </a-button>

        <!-- Fullscreen Toggle -->
        <a-button size="mini" type="outline" @click="toggleFullscreen">
          {{ $t('insight.fullscreen') }}
        </a-button>

        <!-- Compact Watermark Legend -->
        <div class="watermark-legend">
          <span class="legend-item"><i style="background: #d2cce0" />{{ $t('insight.legend.idle') }}</span>
          <span class="legend-item"><i style="background: #4ade9c" />{{ $t('insight.legend.low') }}</span>
          <span class="legend-item"><i style="background: #20c37b" />{{ $t('insight.legend.normal') }}</span>
          <span class="legend-item"><i style="background: #e5b822" />{{ $t('insight.legend.warn') }}</span>
          <span class="legend-item"><i style="background: #f08c2e" />{{ $t('insight.legend.high') }}</span>
          <span class="legend-item"><i style="background: #ea325f" />{{ $t('insight.legend.critical') }}</span>
        </div>
      </div>
    </header>

    <!-- ==================== CONTEXT BANNERS ==================== -->
    <a-alert v-if="!isCluster && snapshot?.activeSource === 'sql_only'" type="warning" banner class="insight-banner">
      {{ $t('insight.degradedBanner') }}
    </a-alert>

    <!-- ==================== SCROLLABLE ARCHITECTURE CANVAS ==================== -->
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
            <span v-if="snapshot.process.version">GreptimeDB v{{ snapshot.process.version }}</span>
            <span v-if="snapshot.process.addr || appStore.host">{{ snapshot.process.addr || appStore.host }}</span>
          </div>
          <a-button type="outline" size="small" :loading="refreshing" @click="refreshNow">
            {{ $t('insight.clusterNotice.recheck') }}
          </a-button>
        </div>
      </div>

      <div v-else-if="snapshot" ref="scalerRef" class="insight-scaler" :style="scalerStyle">
        <!-- STANDALONE PROCESS CONTAINER -->
        <div class="process-shell">
          <div id="process-header" class="process-header">
            <div class="process-identity">
              <span class="process-badge">{{ $t('insight.process.badge') }}</span>
              <span class="process-host">{{
                snapshot.process.hostname || snapshot.process.addr || appStore.host || 'localhost'
              }}</span>
              <span class="process-meta tabular">
                {{ snapshot.process.version ? `v${snapshot.process.version}` : '' }}
                <template v-if="snapshot.process.uptime">
                  · {{ $t('insight.process.uptime') }} <strong>{{ snapshot.process.uptime }}</strong>
                </template>
              </span>
              <span
                v-if="fdLevel >= 3"
                class="fd-warn-pill tabular"
                :style="{
                  background: WATERMARK_STYLES[fdLevel].bg,
                  color: WATERMARK_STYLES[fdLevel].text,
                  borderColor: WATERMARK_STYLES[fdLevel].border,
                }"
                @click="openModuleDrawer('host_resources')"
              >
                FD {{ formatPercent(snapshot.process.fdPct, 0) }}
              </span>
              <span v-if="snapshot.isSamplingRates" class="sampling-pill">
                {{ $t('insight.samplingHint') }}
              </span>
            </div>

            <div class="process-resources">
              <div class="res-clickable" @click="openModuleDrawer('host_resources')">
                <WatermarkRing
                  :label="$t('insight.process.cpu')"
                  :percent="snapshot.process.cpuPct"
                  :level="cpuLevel"
                />
              </div>

              <div class="res-bar-box res-clickable" @click="openModuleDrawer('host_resources')">
                <div class="res-bar-head tabular">
                  <span class="res-label">{{ $t('insight.process.memory') }}</span>
                  <span class="res-val">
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
                  :height="7"
                  :brand-accent="snapshot.process.memPct === null && (snapshot.process.memUsedBytes ?? 0) > 0"
                />
              </div>

              <div class="res-bar-box res-bar-box--sm res-clickable" @click="openModuleDrawer('D16')">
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
                <WatermarkBar :percent="snapshot.process.threadsIdlePct" :level="thrLevel" :height="7" />
              </div>
            </div>
          </div>

          <!-- Local Control Plane Compact Strip -->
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

          <!-- ==================== 4-COLUMN DATA PLANE WITH ANIMATED PIPES ==================== -->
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
                @select="openModuleDrawer"
              />
            </div>

            <!-- Pipe Bridge 2: Frontend <-> Datanode -->
            <div class="pipe-col">
              <FlowPipe :pipe="snapshot.pipes.p3FeToDnWrite" :sub-label="$t('insight.pipe.inProcWrite')" />
              <FlowPipe :pipe="snapshot.pipes.p4FeToDnRead" :sub-label="$t('insight.pipe.regionRead')" />
            </div>

            <DatanodeContainer
              :data="snapshot.datanode"
              :flashing-card-id="flashingCardId"
              @select="openModuleDrawer"
            />

            <!-- Pipe Bridge 3: Datanode <-> Storage -->
            <div class="pipe-col">
              <FlowPipe :pipe="snapshot.pipes.p5DnToStorageWrite" :sub-label="$t('insight.pipe.flushWrite')" />
              <FlowPipe :pipe="snapshot.pipes.p6StorageToDnRead" :sub-label="$t('insight.pipe.sstRead')" />
            </div>

            <StoragePanel :data="snapshot.storage" @select="openModuleDrawer" />
          </div>
        </div>
      </div>
    </main>

    <!-- ==================== BOTTOM GLOBAL STATUS & ALERT BAR ==================== -->
    <footer v-if="!isCluster" class="insight-footer tabular">
      <div class="insight-footer__left">
        <strong v-if="snapshot?.process.version">GreptimeDB v{{ snapshot.process.version }}</strong>
        <span v-if="snapshot?.process.version">·</span>
        <span>{{ activeSourceLabel }}</span>
        <template v-if="snapshot?.activeSource === 'metrics'">
          <span>·</span>
          <span>{{ $t('insight.source.samples', { count: snapshot.sampleCount }) }}</span>
        </template>
      </div>

      <div class="insight-footer__right">
        <div v-if="snapshot" class="alert-strip">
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

        <span v-if="snapshot" class="footer-time"> {{ $t('insight.status.lastRefresh') }}: {{ formattedTime }} </span>
      </div>
    </footer>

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
  import {
    formatBytes,
    formatCompactNumber,
    formatPercent,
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

  const { snapshot, loading, refreshing, settings, refreshNow, updateLimits, loadModuleTrend } = useInsightEngine()

  const pageRef = ref<HTMLElement | null>(null)
  const viewportRef = ref<HTMLElement | null>(null)
  const scalerRef = ref<HTMLElement | null>(null)
  const fitScale = ref(false)
  const scaleFactor = ref(1)
  const limitsModalVisible = ref(false)
  const flashingCardId = ref<string | null>(null)

  // L3 Detail Drawer state
  const drawerVisible = ref(false)
  const activeModuleId = ref<string | null>(null)
  const trendPoints = ref<TrendPoint[]>([])

  const isCluster = computed(() => snapshot.value?.deployMode === 'cluster')

  const activeSourceLabel = computed(() => {
    const src = snapshot.value?.activeSource
    if (src === 'metrics') return t('insight.source.metrics')
    return t('insight.source.sqlOnly')
  })

  const cpuLevel = computed(() => getLevelHigherWorse(snapshot.value?.process.cpuPct))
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
      transformOrigin: scaleFactor.value < 1 ? 'top left' : 'center center',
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
      host_resources: Math.max(cpuLevel.value, memLevel.value, fdLevel.value) as WatermarkLevel,
      ingress: s.ingress.level,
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
      storage: Math.max(s.storage.quotaLevel, s.storage.writeCacheLevel) as WatermarkLevel,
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
    const availW = viewportRef.value.clientWidth - 36
    const availH = viewportRef.value.clientHeight - 36
    const natW = scalerRef.value?.offsetWidth || 1240
    const natH = scalerRef.value?.offsetHeight || 760
    const ratio = Math.min(availW / natW, availH / natH)
    scaleFactor.value = Math.max(0.65, Math.min(1.28, ratio))
  }

  function toggleFitScale() {
    fitScale.value = !fitScale.value
    nextTick(recomputeFitScale)
  }

  function handleWindowResize() {
    if (fitScale.value) recomputeFitScale()
  }

  onMounted(() => {
    window.addEventListener('resize', handleWindowResize)
    document.addEventListener('fullscreenchange', handleWindowResize)
  })

  onBeforeUnmount(() => {
    window.removeEventListener('resize', handleWindowResize)
    document.removeEventListener('fullscreenchange', handleWindowResize)
  })

  function toggleFullscreen() {
    if (!pageRef.value) return
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => undefined)
    } else {
      pageRef.value.requestFullscreen?.().catch(() => undefined)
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
    --ins-shell-pad: 10px 12px;
    --ins-shell-gap: 8px;
    --ins-shell-radius: 12px;
    --ins-role-radius: 8px;
    --ins-role-pad: 8px;
    --ins-role-gap: 7px;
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

    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
    background: var(--gpt-bg-app, #f6f5f9);
    color: var(--gpt-main-dark, #473460);
    overflow: hidden;

    @media (min-width: 1800px) {
      --ins-shell-pad: 16px 20px;
      --ins-shell-gap: 12px;
      --ins-shell-radius: 14px;
      --ins-role-radius: 10px;
      --ins-role-pad: 11px;
      --ins-role-gap: 10px;
      --ins-card-radius: 8px;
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
      --ins-shell-pad: 22px 26px;
      --ins-shell-gap: 16px;
      --ins-shell-radius: 16px;
      --ins-role-radius: 12px;
      --ins-role-pad: 14px;
      --ins-role-gap: 12px;
      --ins-card-radius: 10px;
      --ins-card-pad: 12px 14px;
      --ins-card-title-fs: 13px;
      --ins-body-fs: 12.5px;
      --ins-metric-fs: 12px;
      --ins-hero-fs: 24px;
      --ins-mid-fs: 18px;
      --ins-role-title-fs: 13.5px;
      --ins-pipe-rate-fs: 12.5px;
      --ins-pipe-sub-fs: 11px;
    }
  }

  .insight-toolbar {
    flex-shrink: 0;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 8px 16px;
    background: var(--gpt-bg-panel, #ffffff);
    border-bottom: 1px solid var(--gpt-border-default, rgba(71, 52, 96, 0.09));
  }

  .insight-toolbar__left,
  .insight-toolbar__right {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }

  .insight-title-group {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .insight-title {
    margin: 0;
    font-size: 16px;
    font-weight: 700;
    color: var(--gpt-main-dark, #473460);
    line-height: 1.2;
  }

  .insight-badge {
    font-size: 11px;
    font-weight: 600;
    padding: 1px 7px;
    border-radius: 4px;
    background: #f7f3fc;
    border: 1px solid rgba(196, 168, 240, 0.65);
    color: var(--gpt-main-purple, #702fed);
  }

  .mode-pill {
    font-size: 11px;
    font-weight: 600;
    padding: 1px 8px;
    border-radius: 999px;
    background: #f0edf5;
    color: var(--gpt-brand-700, #5a4a70);
  }

  .toolbar-control {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: 11px;
  }

  .live-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: #b0a8c4;

    &.is-live {
      background: #20c37b;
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

  .watermark-legend {
    display: none;
    align-items: center;
    gap: 8px;
    padding-left: 8px;
    border-left: 1px solid rgba(71, 52, 96, 0.1);
    font-size: 11px;
    color: var(--gpt-text-secondary, #8b7ba8);

    @media (min-width: 1460px) {
      display: inline-flex;
    }
  }

  .legend-item {
    display: inline-flex;
    align-items: center;
    gap: 4px;

    i {
      display: inline-block;
      width: 9px;
      height: 9px;
      border-radius: 2px;
    }
  }

  .insight-banner {
    flex-shrink: 0;
  }

  .insight-canvas {
    flex: 1;
    min-height: 0;
    overflow: auto;
    display: flex;
    flex-direction: column;
    padding: clamp(10px, 1.8vh, 32px) clamp(12px, 2.2vw, 40px);
    background: radial-gradient(ellipse 78% 52% at 50% 22%, rgba(112, 47, 237, 0.048), transparent 72%),
      var(--gpt-bg-app, #f6f5f9);
  }

  .insight-loading {
    height: 360px;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .cluster-notice-wrap {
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
    border-radius: 12px;
    background: var(--gpt-bg-panel, #ffffff);
    border: 1px solid rgba(112, 47, 237, 0.2);
    box-shadow: 0 4px 20px rgba(71, 52, 96, 0.06);
    text-align: center;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 12px;
  }

  .cluster-notice-card__badge {
    font-size: 11px;
    font-weight: 700;
    padding: 2px 10px;
    border-radius: 999px;
    background: #f7f3fc;
    border: 1px solid rgba(196, 168, 240, 0.7);
    color: var(--gpt-main-purple, #702fed);
  }

  .cluster-notice-card__title {
    margin: 0;
    font-size: 17px;
    font-weight: 700;
    color: var(--gpt-main-dark, #473460);
  }

  .cluster-notice-card__desc {
    margin: 0;
    font-size: 13px;
    line-height: 1.65;
    color: var(--gpt-brand-700, #5a4a70);
  }

  .cluster-notice-card__meta {
    display: inline-flex;
    align-items: center;
    gap: 12px;
    font-size: 11px;
    color: var(--gpt-text-secondary, #8b7ba8);
    padding: 4px 12px;
    border-radius: 6px;
    background: #fafafa;
    border: 1px solid rgba(71, 52, 96, 0.08);
  }

  .insight-scaler {
    width: 100%;
    min-width: 1210px;
    max-width: 1680px;
    margin: auto;
    transform-origin: center center;
    transition: transform 0.2s ease;

    @media (min-width: 1800px) {
      max-width: 1880px;
    }

    @media (min-width: 2200px) and (min-height: 1050px) {
      max-width: 2080px;
    }
  }

  .process-shell {
    background: var(--gpt-bg-panel, #ffffff);
    border: 1px solid rgba(71, 52, 96, 0.11);
    border-radius: var(--ins-shell-radius);
    box-shadow: 0 1px 2px rgba(71, 52, 96, 0.04), 0 12px 32px -10px rgba(71, 52, 96, 0.08);
    padding: var(--ins-shell-pad);
    display: flex;
    flex-direction: column;
    gap: var(--ins-shell-gap);
  }

  .process-header {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding-bottom: var(--ins-shell-gap);
    border-bottom: 1px solid rgba(71, 52, 96, 0.09);
  }

  .process-identity {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
  }

  .process-badge {
    font-size: 11px;
    font-weight: 700;
    padding: 2px 8px;
    border-radius: 4px;
    background: var(--gpt-main-dark, #473460);
    color: #ffffff;
    letter-spacing: 0.02em;
  }

  .process-host {
    font-size: 13px;
    font-weight: 700;
    color: var(--gpt-main-dark, #473460);
  }

  .process-meta {
    font-size: 11px;
    color: var(--gpt-text-secondary, #8b7ba8);

    strong {
      color: var(--gpt-main-dark, #473460);
    }
  }

  .sampling-pill {
    font-size: 11px;
    padding: 1px 8px;
    border-radius: 999px;
    background: #f7f3fc;
    color: var(--gpt-main-purple, #702fed);
    font-weight: 600;
  }

  .fd-warn-pill {
    font-size: 11px;
    font-weight: 700;
    padding: 1px 7px;
    border-radius: 999px;
    border: 1px solid;
    cursor: pointer;
  }

  .process-resources {
    display: flex;
    align-items: center;
    gap: 20px;
    flex-wrap: wrap;
  }

  .res-clickable {
    cursor: pointer;
    border-radius: 6px;
    padding: 2px 4px;
    transition: background-color 0.15s ease;

    &:hover {
      background: rgba(112, 47, 237, 0.05);
    }
  }

  .res-bar-box {
    width: 228px;

    &--sm {
      width: 172px;
    }

    @media (min-width: 2200px) and (min-height: 1050px) {
      width: 268px;

      &--sm {
        width: 204px;
      }
    }
  }

  .res-bar-head {
    display: flex;
    justify-content: space-between;
    font-size: 11px;
    margin-bottom: 4px;
    gap: 8px;
  }

  .res-label {
    color: var(--gpt-text-secondary, #8b7ba8);
    white-space: nowrap;
  }

  .res-val {
    font-weight: 600;
    color: var(--gpt-main-dark, #473460);
    white-space: nowrap;
  }

  .local-control-bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 6px 12px;
    border-radius: 6px;
    background: #fafafa;
    border: 1px solid rgba(71, 52, 96, 0.09);
    font-size: 11px;
    color: var(--gpt-text-secondary, #8b7ba8);

    strong {
      color: var(--gpt-main-dark, #473460);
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
    color: var(--gpt-main-purple, #702fed);
    font-weight: 700;
  }

  .local-control-bar__hint {
    font-size: 11px;
    color: var(--gpt-text-secondary, #8b7ba8);
  }

  .status-dot-green {
    display: inline-block;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: #20c37b;
  }

  .text-ok {
    color: #0d8a55 !important;
  }

  .text-purple {
    color: var(--gpt-main-purple, #702fed) !important;
  }

  .data-plane-grid {
    display: grid;
    align-items: stretch;
    grid-template-columns: 164px 32px minmax(334px, 1fr) 34px minmax(436px, 1.32fr) 32px 176px;

    @media (min-width: 1800px) {
      grid-template-columns:
        minmax(192px, 0.44fr)
        minmax(42px, 50px)
        minmax(420px, 1fr)
        minmax(48px, 56px)
        minmax(540px, 1.32fr)
        minmax(42px, 50px)
        minmax(204px, 0.48fr);
    }

    @media (min-width: 2200px) and (min-height: 1050px) {
      grid-template-columns:
        minmax(220px, 0.44fr)
        minmax(48px, 60px)
        minmax(480px, 1fr)
        minmax(54px, 64px)
        minmax(620px, 1.34fr)
        minmax(48px, 60px)
        minmax(236px, 0.48fr);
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

  .insight-footer {
    flex-shrink: 0;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 6px 16px;
    background: var(--gpt-bg-panel, #ffffff);
    border-top: 1px solid var(--gpt-border-default, rgba(71, 52, 96, 0.09));
    font-size: 11px;
    color: var(--gpt-text-secondary, #8b7ba8);

    strong {
      color: var(--gpt-main-dark, #473460);
    }
  }

  .insight-footer__left,
  .insight-footer__right {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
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
    font-size: 11px;
    font-weight: 700;
    padding: 1px 9px;
    border-radius: 999px;
    border: 1px solid transparent;
    cursor: pointer;

    &--crit {
      background: #fff0f4;
      border-color: #f47b99;
      color: #c81e45;
    }

    &--warn {
      background: #fcf7e6;
      border-color: #ebd075;
      color: #9a7308;
    }
  }

  .alert-locate-link {
    border: none;
    background: transparent;
    color: var(--gpt-main-purple, #702fed);
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;

    &:hover {
      text-decoration: underline;
    }
  }

  .footer-time {
    color: var(--gpt-text-secondary, #8b7ba8);
  }

  .tabular {
    font-variant-numeric: tabular-nums;
  }

  .icon-14 {
    width: 14px;
    height: 14px;
  }
</style>
