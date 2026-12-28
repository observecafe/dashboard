<template>
  <div ref="pageRef" class="insight-page">
    <!-- ==================== TOP TOOLBAR ==================== -->
    <header class="insight-toolbar">
      <div class="insight-toolbar__left">
        <div class="insight-title-group">
          <h1 class="insight-title">{{ $t('insight.title') }}</h1>
          <span class="insight-badge">{{ $t('insight.subtitle') }}</span>
          <span v-if="snapshot" class="mode-pill">
            {{
              snapshot.deployMode === 'cluster'
                ? `${$t('insight.mode.cluster')} (${snapshot.nodeCount})`
                : $t('insight.mode.standalone')
            }}
          </span>
        </div>
      </div>

      <div class="insight-toolbar__right">
        <!-- Data Source Selector -->
        <div class="toolbar-control">
          <span class="toolbar-control__label">{{ $t('insight.source.label') }}</span>
          <a-select
            :model-value="selectedSourceValue"
            size="mini"
            :style="{ width: '176px' }"
            @change="handleSourceSelect"
          >
            <a-option value="auto">{{ $t('insight.source.auto') }} ({{ activeSourceLabel }})</a-option>
            <a-option value="metrics">{{ $t('insight.source.metrics') }}</a-option>
            <a-optgroup :label="$t('insight.source.promqlGroup')">
              <a-option v-for="db in availableDatabases" :key="db" :value="`promql:${db}`">
                PromQL · {{ db }}
              </a-option>
            </a-optgroup>
          </a-select>
        </div>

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
    <a-alert v-if="isCluster && snapshot?.activeSource !== 'promql'" type="info" banner closable class="insight-banner">
      {{ $t('insight.cluster.promqlHint', { nodes: snapshot?.nodeCount ?? 0 }) }}
    </a-alert>

    <a-alert v-else-if="snapshot?.activeSource === 'sql_only'" type="warning" banner class="insight-banner">
      {{ $t('insight.degradedBanner') }}
    </a-alert>

    <a-alert v-if="pinNotice" type="info" banner closable class="insight-banner" @close="clearPinNotice">
      {{ $t('insight.cluster.pinAutoReset', { node: pinNotice.nodeId }) }}
    </a-alert>

    <!-- ==================== SCROLLABLE ARCHITECTURE CANVAS ==================== -->
    <main ref="viewportRef" class="insight-canvas">
      <div v-if="loading && !snapshot" class="insight-loading">
        <a-spin />
      </div>

      <div v-else-if="snapshot" class="insight-scaler" :style="scalerStyle">
        <!-- OUTER SHELL: Standalone Process Container vs Distributed Cluster Stack -->
        <div :class="isCluster ? 'cluster-shell' : 'process-shell'">
          <!-- CLUSTER TOP CONTROL PLANE: METASRV (M1–M5) -->
          <MetasrvBar
            v-if="isCluster"
            :data="snapshot.cluster.metasrv"
            :nodes="snapshot.cluster.metasrvs"
            :pinned-node-id="snapshot.cluster.scope.pinnedMetasrv"
            :flashing-card-id="flashingCardId"
            :databases="snapshot.control.databases"
            :tables="snapshot.control.tables"
            :total-regions="snapshot.control.regions"
            :total-rows="snapshot.control.totalRows"
            @select="openModuleDrawer"
            @pin="pinNode('METASRV', $event)"
            @open-matrix="openMatrixDrawer"
          />

          <!-- STANDALONE PROCESS RESOURCE BAR + LOCAL CONTROL PLANE -->
          <template v-else>
            <div class="process-header">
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
                          ? `${formatPercent(snapshot.process.threadsIdlePct, 0)} (${
                              snapshot.process.threadsIdle ?? 0
                            }/${snapshot.process.threadsAlive})`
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
                  >{{ $t('insight.localControl.metadata') }}:
                  <strong>{{ snapshot.control.metadataEngine }}</strong></span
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
          </template>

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

            <FrontendContainer
              :data="snapshot.frontend"
              :flashing-card-id="flashingCardId"
              :is-cluster="isCluster"
              :nodes="snapshot.cluster.frontends"
              :pinned-node-id="snapshot.cluster.scope.pinnedFrontend"
              @select="openModuleDrawer"
              @pin="pinNode('FRONTEND', $event)"
              @open-matrix="openMatrixDrawer"
            />

            <!-- Pipe Bridge 2: Frontend <-> Datanode -->
            <div class="pipe-col">
              <FlowPipe
                :pipe="snapshot.pipes.p3FeToDnWrite"
                :sub-label="isCluster ? $t('insight.cluster.grpcWrite') : $t('insight.pipe.inProcWrite')"
              />
              <FlowPipe
                :pipe="snapshot.pipes.p4FeToDnRead"
                :sub-label="isCluster ? $t('insight.cluster.mergeScan') : $t('insight.pipe.regionRead')"
              />
            </div>

            <DatanodeContainer
              :data="snapshot.datanode"
              :flashing-card-id="flashingCardId"
              :is-cluster="isCluster"
              :nodes="snapshot.cluster.datanodes"
              :pinned-node-id="snapshot.cluster.scope.pinnedDatanode"
              @select="openModuleDrawer"
              @pin="pinNode('DATANODE', $event)"
              @open-matrix="openMatrixDrawer"
            />

            <!-- Pipe Bridge 3: Datanode <-> Storage -->
            <div class="pipe-col">
              <FlowPipe :pipe="snapshot.pipes.p5DnToStorageWrite" :sub-label="$t('insight.pipe.flushWrite')" />
              <FlowPipe :pipe="snapshot.pipes.p6StorageToDnRead" :sub-label="$t('insight.pipe.sstRead')" />
            </div>

            <StoragePanel :data="snapshot.storage" @select="openModuleDrawer" />
          </div>

          <!-- ==================== AUXILIARY PLANE: FLOWNODE & OPTIONAL REMOTE COMPACTOR ==================== -->
          <div class="aux-grid">
            <div class="aux-grid__flow">
              <FlownodeBar
                :data="snapshot.flownode"
                :mirror-rate="snapshot.frontend.f5.flowMirrorRate"
                :is-cluster="isCluster"
                :node-count="snapshot.cluster.flownodes.length"
                @select="openModuleDrawer"
              />
            </div>
            <div v-if="isCluster && snapshot.cluster.remoteCompactor.visible" class="aux-grid__compactor">
              <RemoteCompactorBar
                :data="snapshot.cluster.remoteCompactor"
                :flashing-card-id="flashingCardId"
                @select="openModuleDrawer"
              />
            </div>
          </div>
        </div>
      </div>
    </main>

    <!-- ==================== BOTTOM GLOBAL STATUS & ALERT BAR ==================== -->
    <footer class="insight-footer tabular">
      <div class="insight-footer__left">
        <strong v-if="clusterVersionLabel">GreptimeDB {{ clusterVersionLabel }}</strong>
        <span v-if="isRollingUpgrade" class="rolling-pill">{{ $t('insight.cluster.rollingBadge') }}</span>
        <span v-if="clusterVersionLabel">·</span>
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
      :trend-loading="trendLoading"
      :active-source="snapshot?.activeSource ?? 'sql_only'"
      @close="drawerVisible = false"
    />

    <!-- ==================== MANUAL LIMITS MODAL (Q4 a+b) ==================== -->
    <LimitsModal
      :visible="limitsModalVisible"
      :limits="settings.limits"
      @close="limitsModalVisible = false"
      @save="updateLimits"
    />

    <!-- ==================== CLUSTER NODE COMPARISON MATRIX DRAWER ==================== -->
    <NodeMatrixDrawer
      :visible="matrixVisible"
      :role="matrixRole"
      :nodes="matrixNodes"
      :retired-nodes="matrixRetiredNodes"
      :pinned-node-id="matrixPinnedNodeId"
      @close="matrixVisible = false"
      @pin="pinNode"
    />
  </div>
</template>

<script setup lang="ts">
  import { computed, ref, watch } from 'vue'
  import { useI18n } from 'vue-i18n'
  import { useAppStore } from '@/store'
  import type { NodeRole, TrendPoint, WatermarkLevel } from './types'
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
  import MetasrvBar from './components/cluster/MetasrvBar.vue'
  import NodeMatrixDrawer from './components/cluster/NodeMatrixDrawer.vue'
  import RemoteCompactorBar from './components/cluster/RemoteCompactorBar.vue'

  defineOptions({
    name: 'Insight',
  })

  const { t } = useI18n()
  const appStore = useAppStore()

  const {
    snapshot,
    loading,
    refreshing,
    settings,
    detectedMetricsDb,
    pinNotice,
    clearPinNotice,
    refreshNow,
    pinNode,
    switchSource,
    updateLimits,
    loadModuleTrend,
  } = useInsightEngine()

  const pageRef = ref<HTMLElement | null>(null)
  const viewportRef = ref<HTMLElement | null>(null)
  const fitScale = ref(false)
  const scaleFactor = ref(1)
  const limitsModalVisible = ref(false)
  const flashingCardId = ref<string | null>(null)

  // L3 Detail Drawer state
  const drawerVisible = ref(false)
  const activeModuleId = ref<string | null>(null)
  const trendPoints = ref<TrendPoint[]>([])
  const trendLoading = ref(false)

  // Cluster Node Comparison Matrix Drawer state
  const matrixVisible = ref(false)
  const matrixRole = ref<NodeRole | null>(null)

  const isCluster = computed(() => snapshot.value?.deployMode === 'cluster')

  const isRollingUpgrade = computed(() => (snapshot.value?.cluster.versions?.length ?? 0) > 1)

  const clusterVersionLabel = computed(() => {
    const versions = snapshot.value?.cluster.versions || []
    if (versions.length > 1) {
      return `v${versions[0]} → v${versions[versions.length - 1]}`
    }
    const ver = versions[0] || snapshot.value?.process.version
    return ver ? `v${ver}` : ''
  })

  const matrixNodes = computed(() => {
    const c = snapshot.value?.cluster
    if (!c || !matrixRole.value) return []
    if (matrixRole.value === 'FRONTEND') return c.frontends
    if (matrixRole.value === 'DATANODE') return c.datanodes
    if (matrixRole.value === 'METASRV') return c.metasrvs
    if (matrixRole.value === 'FLOWNODE') return c.flownodes
    return c.nodes
  })

  const matrixRetiredNodes = computed(() => {
    const retired = snapshot.value?.cluster.retiredNodes || []
    if (!matrixRole.value) return retired
    return retired.filter((n) => n.role === matrixRole.value)
  })

  const matrixPinnedNodeId = computed(() => {
    const scope = snapshot.value?.cluster.scope
    if (!scope || !matrixRole.value) return null
    if (matrixRole.value === 'FRONTEND') return scope.pinnedFrontend
    if (matrixRole.value === 'DATANODE') return scope.pinnedDatanode
    if (matrixRole.value === 'METASRV') return scope.pinnedMetasrv
    return null
  })

  function openMatrixDrawer(role: NodeRole) {
    matrixRole.value = role
    matrixVisible.value = true
  }

  const availableDatabases = computed(() => {
    const dbs = new Set<string>(appStore.databaseList || [])
    if (detectedMetricsDb.value) dbs.add(detectedMetricsDb.value)
    if (settings.metricsDb) dbs.add(settings.metricsDb)
    return Array.from(dbs).sort()
  })

  const selectedSourceValue = computed(() => {
    if (settings.sourceMode === 'metrics') return 'metrics'
    if (settings.sourceMode === 'promql') {
      const db = settings.metricsDb || detectedMetricsDb.value
      return db ? `promql:${db}` : 'auto'
    }
    return 'auto'
  })

  const activeSourceLabel = computed(() => {
    const src = snapshot.value?.activeSource
    if (src === 'metrics') return t('insight.source.metrics')
    if (src === 'promql') return t('insight.source.promql', { db: snapshot.value?.metricsDb || '—' })
    return t('insight.source.sqlOnly')
  })

  const cpuLevel = computed(() => getLevelHigherWorse(snapshot.value?.process.cpuPct))
  const memLevel = computed(() => getLevelHigherWorse(snapshot.value?.process.memPct))
  const thrLevel = computed(() =>
    getLevelHigherBetter(snapshot.value?.process.threadsIdlePct, { low: 60, normal: 35, warn: 20, high: 10 })
  )

  const criticalAlerts = computed(() => (snapshot.value?.alerts || []).filter((a) => a.level === 5))
  const warningAlerts = computed(() => (snapshot.value?.alerts || []).filter((a) => a.level === 3 || a.level === 4))

  const formattedTime = computed(() => {
    if (!snapshot.value) return '--:--:--'
    return new Date(snapshot.value.timestamp).toLocaleTimeString([], { hour12: false })
  })

  const scalerStyle = computed(() => ({
    transform: fitScale.value && scaleFactor.value < 1 ? `scale(${scaleFactor.value.toFixed(3)})` : undefined,
  }))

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
      ingress: s.ingress.level,
      F1: s.frontend.f1.level,
      F2: s.frontend.f2.level,
      F3: s.frontend.f3.level,
      F4: s.frontend.f4.level,
      F5: s.frontend.f5.level,
      F6: s.frontend.f6.level,
      F7: s.frontend.f7.level,
      F8: s.frontend.f8.level,
      F9: s.frontend.f9.level,
      F10: s.frontend.f10.level,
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
      D15: s.datanode.d15.level,
      storage: Math.max(s.storage.quotaLevel, s.storage.writeCacheLevel) as WatermarkLevel,
      FL1: s.flownode.level,
      FL2: s.flownode.level,
      FL3: s.flownode.level,
      M1: s.cluster.metasrv.m1.level,
      M2: s.cluster.metasrv.m2.level,
      M3: s.cluster.metasrv.m3.level,
      M4: s.cluster.metasrv.m4.level,
      M5: s.cluster.metasrv.m5.level,
      remote_compactor: s.cluster.remoteCompactor.level,
    }
    const bg = s.datanode.bgTasks.find((b) => b.id === id)
    if (bg) return bg.level
    return map[id] ?? 0
  })

  function handleSourceSelect(val: unknown) {
    const str = String(val)
    if (str === 'auto') {
      switchSource('auto')
    } else if (str === 'metrics') {
      switchSource('metrics')
    } else if (str.startsWith('promql:')) {
      switchSource('promql', str.slice('promql:'.length))
    }
  }

  function toggleFitScale() {
    fitScale.value = !fitScale.value
    if (fitScale.value && viewportRef.value) {
      const avail = viewportRef.value.clientWidth - 24
      scaleFactor.value = Math.min(1, avail / 1200)
    } else {
      scaleFactor.value = 1
    }
  }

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

  async function openModuleDrawer(moduleId: string) {
    activeModuleId.value = moduleId
    drawerVisible.value = true
    trendLoading.value = true
    try {
      trendPoints.value = await loadModuleTrend(moduleId)
    } finally {
      trendLoading.value = false
    }
  }

  // Keep drawer sparkline refreshed on every new sample while open
  watch(
    () => snapshot.value?.timestamp,
    async () => {
      if (drawerVisible.value && activeModuleId.value && snapshot.value?.activeSource === 'metrics') {
        trendPoints.value = await loadModuleTrend(activeModuleId.value)
      }
    }
  )
</script>

<style scoped lang="less">
  .insight-page {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
    background: var(--gpt-bg-app, #f9f8f7);
    color: var(--gpt-main-dark, #473460);
    overflow: hidden;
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

  .rolling-pill {
    font-size: 10px;
    font-weight: 600;
    padding: 0 6px;
    border-radius: 999px;
    background: #f3ebff;
    border: 1px solid rgba(112, 47, 237, 0.35);
    color: var(--gpt-main-purple, #702fed);
  }

  .toolbar-control {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: 11px;
  }

  .toolbar-control__label {
    color: var(--gpt-text-secondary, #8b7ba8);
    font-weight: 500;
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
    padding: 10px 12px;
    background-color: var(--gpt-bg-app, #f9f8f7);
    background-image: radial-gradient(rgba(71, 52, 96, 0.065) 1px, transparent 1px);
    background-size: 20px 20px;
  }

  .insight-loading {
    height: 360px;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .insight-scaler {
    min-width: 1180px;
    max-width: 1720px;
    margin: 0 auto;
    transform-origin: top left;
    transition: transform 0.2s ease;
  }

  .process-shell {
    background: var(--gpt-bg-panel, #ffffff);
    border: 1px solid rgba(71, 52, 96, 0.14);
    border-radius: 10px;
    box-shadow: 0 2px 10px rgba(71, 52, 96, 0.05);
    padding: 12px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .cluster-shell {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .process-header {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding-bottom: 10px;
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
    width: 176px;

    &--sm {
      width: 152px;
    }
  }

  .res-bar-head {
    display: flex;
    justify-content: space-between;
    font-size: 11px;
    margin-bottom: 4px;
    gap: 6px;
  }

  .res-label {
    color: var(--gpt-text-secondary, #8b7ba8);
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
    grid-template-columns: 148px 42px minmax(334px, 1fr) 44px minmax(394px, 1.2fr) 42px 164px;
  }

  .pipe-col {
    display: flex;
    flex-direction: column;
    justify-content: space-around;
    padding: 52px 0;
  }

  .aux-grid {
    display: grid;
    grid-template-columns: repeat(12, minmax(0, 1fr));
    gap: 12px;
  }

  .aux-grid__flow {
    grid-column: span 7 / span 7;
  }

  .aux-grid__compactor {
    grid-column: span 5 / span 5;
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
