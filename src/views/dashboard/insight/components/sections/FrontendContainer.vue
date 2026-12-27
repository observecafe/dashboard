<template>
  <div class="role-container role-container--purple-top">
    <div class="role-header">
      <div class="role-header__left">
        <span class="role-header__title">{{ $t('insight.section.frontend') }}</span>
        <NodeHeatStrip
          v-if="isCluster"
          role="FRONTEND"
          :nodes="nodes"
          :pinned-node-id="pinnedNodeId"
          @pin="$emit('pin', $event)"
          @open-matrix="$emit('open-matrix', $event)"
        />
        <span v-else class="role-badge">{{ $t('insight.section.embedded') }}</span>
      </div>
      <div class="role-header__status">
        <span class="health-dot" :style="{ background: WATERMARK_STYLES[data.level].bar }" />
        <span class="health-label" :style="{ color: WATERMARK_STYLES[data.level].text }">
          {{ $t(`insight.watermark.${data.level}`) }}
        </span>
      </div>
    </div>

    <div class="role-body">
      <!-- Cluster Pinned or Anti-Averaging Hotspot Banner -->
      <div v-if="isCluster && pinnedNodeId" class="scope-banner scope-banner--pinned tabular">
        <span class="scope-banner__text">
          <span>{{ $t('insight.cluster.pinnedBadge', { node: pinnedNodeId }) }}</span>
          <span v-if="pinnedNodeMeta" class="scope-banner__sub">{{ pinnedNodeMeta }}</span>
        </span>
        <button type="button" class="scope-banner__btn" @click="$emit('pin', null)">
          × {{ $t('insight.cluster.backToAll') }}
        </button>
      </div>
      <div
        v-else-if="isCluster && data.hotspot.worstLevel >= 3 && data.hotspot.worstNodeId"
        class="scope-banner tabular"
        :style="{
          background: WATERMARK_STYLES[data.hotspot.worstLevel].bg,
          borderColor: WATERMARK_STYLES[data.hotspot.worstLevel].border,
          color: WATERMARK_STYLES[data.hotspot.worstLevel].text,
        }"
      >
        <span class="scope-banner__text">
          <span
            >⚠ {{ $t('insight.cluster.hotspotPrefix', { node: data.hotspot.worstNodeId }) }} ·
            {{ data.hotspot.worstReason }}</span
          >
          <span v-if="data.hotspot.avgCpuPct !== null" class="scope-banner__sub">
            ({{ $t('insight.cluster.clusterAvg', { avg: `CPU ${formatPercent(data.hotspot.avgCpuPct, 0)}` }) }})
          </span>
        </span>
        <button type="button" class="scope-banner__btn" @click="$emit('pin', data.hotspot.worstNodeId)">
          {{ $t('insight.cluster.pinAction', { node: data.hotspot.worstNodeId }) }}
        </button>
      </div>
      <!-- Entry Row: F1 Protocol + F2 Admission -->
      <div class="grid-12">
        <SubModuleCard
          card-id="card-F1"
          class="col-7"
          :level="data.f1.level"
          :flashing="flashingCardId === 'card-F1'"
          @select="$emit('select', 'F1')"
        >
          <div class="card-head">
            <span class="card-title">{{ $t('insight.card.f1') }}</span>
            <span class="card-metric tabular" :style="{ color: WATERMARK_STYLES[data.f1.level].text }">
              err {{ formatRate(data.f1.errorRate) }}
            </span>
          </div>
          <div class="proto-grid">
            <div v-for="p in data.f1.protocols" :key="p.key" class="proto-pill tabular">
              <span class="proto-pill__name">
                <i class="mini-dot" :style="{ background: WATERMARK_STYLES[p.level].bar }" />
                {{ p.name }}
              </span>
              <span class="proto-pill__val">
                {{ formatProtoVal(p.qps, p.connections) }}
              </span>
            </div>
          </div>
        </SubModuleCard>

        <SubModuleCard
          card-id="card-F2"
          class="col-5 card-col-between"
          :level="data.f2.level"
          :flashing="flashingCardId === 'card-F2'"
          @select="$emit('select', 'F2')"
        >
          <div class="card-head">
            <span class="card-title">{{ $t('insight.card.f2') }}</span>
            <span class="mini-dot" :style="{ background: WATERMARK_STYLES[data.f2.level].bar }" />
          </div>
          <div class="stack-sm">
            <div>
              <div class="kv-row tabular" style="margin-bottom: 2px">
                <span class="kv-k">{{ $t('insight.lbl.reqMem') }}</span>
                <span class="kv-v kv-v--bold" :style="{ color: WATERMARK_STYLES[reqMemLevel].text }">
                  {{
                    data.f2.reqMemPct !== null
                      ? `${data.f2.reqMemPct.toFixed(0)}%`
                      : formatBytes(data.f2.reqMemInUseBytes)
                  }}
                </span>
              </div>
              <WatermarkBar
                :percent="data.f2.reqMemPct"
                :level="reqMemLevel"
                :height="5"
                :brand-accent="data.f2.reqMemPct === null && (data.f2.reqMemInUseBytes ?? 0) > 0"
              />
            </div>
            <div class="kv-row tabular">
              <span class="kv-k">{{ $t('insight.lbl.rejected') }}</span>
              <span
                class="kv-v kv-v--bold"
                :style="{
                  color: (data.f2.reqMemRejectedRate ?? 0) > 0 ? WATERMARK_STYLES[5].text : WATERMARK_STYLES[2].text,
                }"
              >
                {{ formatRate(data.f2.reqMemRejectedRate) }}
              </span>
            </div>
            <div class="kv-row tabular">
              <span class="kv-k">{{ $t('insight.lbl.activeQueries') }}</span>
              <span class="kv-v kv-v--bold">{{ data.f2.activeQueries ?? 0 }}</span>
            </div>
            <div class="kv-row tabular">
              <span class="kv-k">{{ $t('insight.lbl.authFail') }}</span>
              <span class="kv-v">{{ formatRate(data.f2.authFailureRate) }}</span>
            </div>
          </div>
        </SubModuleCard>
      </div>

      <!-- WRITE LANE: F3 + F4 -> F5 -->
      <div class="lane lane--write">
        <div class="lane__head">
          <span class="lane__title lane__title--write">▸ {{ $t('insight.lane.write') }}</span>
          <span class="lane__hint">{{ $t('insight.lbl.feWriteHint') }}</span>
        </div>
        <div class="grid-12">
          <div class="col-6 stack-md">
            <SubModuleCard
              card-id="card-F3"
              :level="data.f3.level"
              :unsupported="data.f3.unsupported"
              :flashing="flashingCardId === 'card-F3'"
              @select="$emit('select', 'F3')"
            >
              <div class="card-head">
                <span class="card-title">{{ $t('insight.card.f3') }}</span>
                <span
                  class="card-metric tabular"
                  :style="{
                    color: (data.f3.droppedRowsRate ?? 0) > 0 ? WATERMARK_STYLES[5].text : WATERMARK_STYLES[2].text,
                  }"
                >
                  {{ $t('insight.lbl.dropped') }} {{ formatRate(data.f3.droppedRowsRate, '') }}
                </span>
              </div>
              <div class="kv-row tabular">
                <span class="kv-k"
                  >{{ $t('insight.lbl.pending') }}
                  <strong class="kv-v">{{ formatCompactNumber(data.f3.pendingRows) }}</strong></span
                >
                <span class="kv-k"
                  >P99
                  <strong :style="{ color: WATERMARK_STYLES[data.f3.level].text }">{{
                    formatDurationMs(data.f3.flushP99Ms)
                  }}</strong></span
                >
              </div>
            </SubModuleCard>

            <SubModuleCard
              card-id="card-F4"
              :level="data.f4.level"
              :unsupported="data.f4.unsupported"
              :flashing="flashingCardId === 'card-F4'"
              @select="$emit('select', 'F4')"
            >
              <div class="card-head">
                <span class="card-title">{{ $t('insight.card.f4') }}</span>
                <span class="card-metric tabular" :style="{ color: WATERMARK_STYLES[data.f4.level].text }">
                  {{ $t('insight.lbl.cache') }} {{ formatPercent(data.f4.pipelineCacheHitPct) }}
                </span>
              </div>
              <div class="kv-row tabular">
                <span class="kv-k">{{ $t('insight.lbl.logsIn') }}</span>
                <span class="kv-v">{{ formatRate(data.f4.logsIngestRate, ' docs/s') }}</span>
              </div>
            </SubModuleCard>
          </div>

          <SubModuleCard
            card-id="card-F5"
            class="col-6 card-col-between"
            :level="data.f5.level"
            :flashing="flashingCardId === 'card-F5'"
            @select="$emit('select', 'F5')"
          >
            <div class="card-head">
              <span class="card-title">{{ $t('insight.card.f5') }}</span>
              <span class="mini-dot" :style="{ background: WATERMARK_STYLES[data.f5.level].bar }" />
            </div>
            <div class="mid-num tabular">
              {{ formatCompactNumber(data.f5.ingestRowsRate) }}
              <span class="hero-unit">rows/s</span>
            </div>
            <div class="stack-xs tabular">
              <div class="kv-row">
                <span class="kv-k">{{ $t('insight.lbl.bulk') }}</span>
                <span class="kv-v">{{ formatBytesPerSec(data.f5.bulkBytesRate) }}</span>
              </div>
              <div class="kv-row">
                <span class="kv-k">{{ $t('insight.lbl.autoDdl') }}</span>
                <span class="kv-v">{{ formatRate(data.f5.autoDdlRate) }}</span>
              </div>
              <div class="kv-row">
                <span class="kv-k">{{ $t('insight.lbl.flowMirror') }}</span>
                <span class="kv-v kv-v--purple">{{ formatRate(data.f5.flowMirrorRate) }}</span>
              </div>
            </div>
          </SubModuleCard>
        </div>
      </div>

      <!-- READ LANE: F6 Query Engine <- F7 MergeScan -->
      <div class="lane lane--read">
        <div class="lane__head">
          <span class="lane__title lane__title--read">◂ {{ $t('insight.lane.read') }}</span>
          <span class="lane__hint">{{ $t('insight.lbl.feReadHint') }}</span>
        </div>
        <div class="grid-12">
          <SubModuleCard
            card-id="card-F6"
            class="col-7"
            :level="data.f6.level"
            :flashing="flashingCardId === 'card-F6'"
            @select="$emit('select', 'F6')"
          >
            <div class="card-head">
              <span class="card-title">{{ $t('insight.card.f6') }}</span>
              <span class="card-metric tabular" :style="{ color: WATERMARK_STYLES[data.f6.level].text }">
                avg {{ formatDurationMs(data.f6.totalAvgMs) }}
              </span>
            </div>
            <StageWaterfall :segments="data.f6.stages" :fallback-labels="['parse', 'opt', 'plan', 'exec', 'poll']" />
            <div class="kv-row kv-row--divider tabular" style="margin-top: 6px">
              <span class="kv-k">
                {{ $t('insight.lbl.queryMem') }}
                <strong class="kv-v">{{ formatBytes(data.f6.queryMemUsageBytes) }}</strong>
              </span>
              <span
                class="kv-v kv-v--bold"
                :style="{
                  color: (data.f6.queryMemRejectedRate ?? 0) > 0 ? WATERMARK_STYLES[5].text : WATERMARK_STYLES[2].text,
                }"
              >
                {{ $t('insight.lbl.rejectShort') }} {{ formatRate(data.f6.queryMemRejectedRate, '') }}
              </span>
            </div>
          </SubModuleCard>

          <SubModuleCard
            card-id="card-F7"
            class="col-5 card-col-between"
            :level="data.f7.level"
            :flashing="flashingCardId === 'card-F7'"
            @select="$emit('select', 'F7')"
          >
            <div class="card-head">
              <span class="card-title">{{ $t('insight.card.f7') }}</span>
              <span class="mini-dot" :style="{ background: WATERMARK_STYLES[data.f7.level].bar }" />
            </div>
            <div class="stack-xs tabular">
              <div class="kv-row">
                <span class="kv-k">{{ $t('insight.lbl.fanout') }}</span>
                <span class="kv-v kv-v--bold">{{ formatCompactNumber(data.f7.mergeScanRegions) }}</span>
              </div>
              <div class="kv-row">
                <span class="kv-k">{{ $t('insight.lbl.scanErr') }}</span>
                <span
                  class="kv-v kv-v--bold"
                  :style="{
                    color: (data.f7.mergeScanErrorsRate ?? 0) > 0 ? WATERMARK_STYLES[5].text : WATERMARK_STYLES[2].text,
                  }"
                >
                  {{ formatRate(data.f7.mergeScanErrorsRate) }}
                </span>
              </div>
              <div class="kv-row">
                <span class="kv-k">{{ $t('insight.lbl.fallback') }}</span>
                <span class="kv-v">{{ formatRate(data.f7.pushdownFallbackErrorsRate) }}</span>
              </div>
              <div class="kv-row">
                <span class="kv-k">DynFilter</span>
                <span class="kv-v kv-v--purple">{{ formatRate(data.f7.dynFilterRate) }}</span>
              </div>
            </div>
          </SubModuleCard>
        </div>
      </div>

      <!-- SHARED FOOTER: F8 Metadata & Frontend Caches -->
      <SubModuleCard
        card-id="card-F8"
        :level="data.f8.level"
        :flashing="flashingCardId === 'card-F8'"
        @select="$emit('select', 'F8')"
      >
        <div class="inline-bar tabular">
          <span class="card-title">{{ $t('insight.card.f8') }}</span>
          <div class="inline-bar__items">
            <span class="kv-k"
              >{{ $t('insight.lbl.kvReadP99') }}
              <strong class="kv-v">{{ formatDurationMs(data.f8.catalogKvRemoteP99Ms) }}</strong></span
            >
            <span class="kv-k"
              >meta_cache <strong class="kv-v">{{ formatPercent(data.f8.pipelineHitPct) }}</strong></span
            >
            <span class="kv-k"
              >otlp_aux <strong class="kv-v">{{ formatPercent(data.f8.otlpAuxHitPct) }}</strong></span
            >
          </div>
        </div>
      </SubModuleCard>

      <!-- CLUSTER-ONLY ROW: F9 Region gRPC Router + F10 Heartbeat -->
      <div v-if="isCluster" class="grid-12">
        <SubModuleCard
          card-id="card-F9"
          class="col-7"
          :level="data.f9.level"
          :flashing="flashingCardId === 'card-F9'"
          @select="$emit('select', 'F9')"
        >
          <div class="card-head">
            <span class="card-title">{{ $t('insight.card.f9') }}</span>
            <span class="card-metric tabular" :style="{ color: WATERMARK_STYLES[data.f9.level].text }">
              P99 {{ formatDurationMs(data.f9.p99Ms) }}
            </span>
          </div>
          <div class="inline-bar__items tabular" style="font-size: 11px">
            <span class="kv-k"
              >put <strong class="kv-v">{{ formatRate(data.f9.putQps) }}</strong></span
            >
            <span class="kv-k"
              >bulk <strong class="kv-v">{{ formatRate(data.f9.bulkQps) }}</strong></span
            >
            <span class="kv-k"
              >query <strong class="kv-v">{{ formatRate(data.f9.queryQps) }}</strong></span
            >
          </div>
        </SubModuleCard>

        <SubModuleCard
          card-id="card-F10"
          class="col-5"
          :level="data.f10.level"
          :flashing="flashingCardId === 'card-F10'"
          @select="$emit('select', 'F10')"
        >
          <div class="card-head">
            <span class="card-title">{{ $t('insight.card.f10') }}</span>
            <span class="mini-dot" :style="{ background: WATERMARK_STYLES[data.f10.level].bar }" />
          </div>
          <div class="kv-row tabular">
            <span class="kv-k"
              >send <strong class="kv-v">{{ formatRate(data.f10.sendRate) }}</strong></span
            >
            <span
              class="kv-v kv-v--bold"
              :style="{ color: (data.f10.recvFailRate ?? 0) > 0 ? WATERMARK_STYLES[5].text : WATERMARK_STYLES[2].text }"
            >
              fail {{ formatRate(data.f10.recvFailRate, '') }}
            </span>
          </div>
        </SubModuleCard>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
  import { computed } from 'vue'
  import type { ClusterNodeSummary, FrontendData, NodeRole } from '../../types'
  import {
    formatBytes,
    formatBytesPerSec,
    formatCompactNumber,
    formatDurationMs,
    formatPercent,
    formatRate,
    getLevelHigherWorse,
    WATERMARK_STYLES,
  } from '../../spec/watermarks'
  import SubModuleCard from '../module/SubModuleCard.vue'
  import StageWaterfall from '../module/StageWaterfall.vue'
  import WatermarkBar from '../primitives/WatermarkBar.vue'
  import NodeHeatStrip from '../cluster/NodeHeatStrip.vue'

  const props = withDefaults(
    defineProps<{
      data: FrontendData
      flashingCardId: string | null
      isCluster?: boolean
      nodes?: ClusterNodeSummary[]
      pinnedNodeId?: string | null
    }>(),
    {
      isCluster: false,
      nodes: () => [],
      pinnedNodeId: null,
    }
  )

  defineEmits<{
    (e: 'select', moduleId: string): void
    (e: 'pin', nodeId: string | null): void
    (e: 'open-matrix', role: NodeRole): void
  }>()

  const reqMemLevel = computed(() => getLevelHigherWorse(props.data.f2.reqMemPct))

  const pinnedNodeMeta = computed(() => {
    if (!props.pinnedNodeId) return ''
    const node = props.nodes.find((n) => n.id === props.pinnedNodeId)
    if (!node) return ''
    const parts: string[] = []
    if (node.cpuPct !== null) parts.push(`CPU ${formatPercent(node.cpuPct, 0)}`)
    if (node.memPct !== null) parts.push(`Mem ${formatPercent(node.memPct, 0)}`)
    if (node.reqMemPct !== null) parts.push(`ReqMem ${formatPercent(node.reqMemPct, 0)}`)
    return parts.join(' · ')
  })

  function formatProtoVal(qps: number | null, conns?: number | null): string {
    const rate = formatRate(qps)
    if (conns !== undefined && conns !== null) {
      return `${rate} · ${conns}`
    }
    return rate
  }
</script>

<style scoped lang="less">
  @import '../../styles/shared.less';

  .proto-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 4px;
  }

  .proto-pill {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 3px 6px;
    border-radius: 4px;
    background: #fafafa;
    border: 1px solid rgba(71, 52, 96, 0.09);
    font-size: 11px;
    gap: 4px;
  }

  .proto-pill__name {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-weight: 600;
    color: var(--gpt-main-dark, #473460);
  }

  .proto-pill__val {
    color: var(--gpt-brand-700, #5a4a70);
    white-space: nowrap;
  }
</style>
