<template>
  <div class="role-container role-container--purple-top">
    <div class="role-header">
      <div class="role-header__left">
        <span class="role-header__title">{{ $t('insight.section.datanode') }}</span>
        <NodeHeatStrip
          v-if="isCluster"
          role="DATANODE"
          :nodes="nodes"
          :pinned-node-id="pinnedNodeId"
          @pin="$emit('pin', $event)"
          @open-matrix="$emit('open-matrix', $event)"
        />
        <span v-else class="role-badge">{{ $t('insight.section.embedded') }}</span>
      </div>
      <div class="role-header__status tabular">
        <span class="region-meta">
          Region L {{ data.leaderRegions ?? data.d2.mitoRegions ?? '—' }} / F {{ data.followerRegions ?? 0 }}
        </span>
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
      <!-- Entry & Dispatch Row: D1 + D2 + D3 -->
      <div class="grid-12">
        <SubModuleCard
          card-id="card-D1"
          class="col-4"
          :level="data.d1.level"
          :flashing="flashingCardId === 'card-D1'"
          @select="$emit('select', 'D1')"
        >
          <div class="card-head">
            <span class="card-title">{{ $t('insight.card.d1') }}</span>
            <span class="card-metric tabular" :style="{ color: WATERMARK_STYLES[data.d1.level].text }">
              fail {{ formatRate(data.d1.failRate, '') }}
            </span>
          </div>
          <div class="stack-xs tabular">
            <div class="kv-row">
              <span class="kv-k">put</span>
              <span class="kv-v"
                >{{ formatRate(data.d1.putQps) }}
                <span class="kv-sub">{{ formatDurationMs(data.d1.putP99Ms) }}</span></span
              >
            </div>
            <div class="kv-row">
              <span class="kv-k">bulk</span>
              <span class="kv-v">{{ formatRate(data.d1.bulkQps) }}</span>
            </div>
            <div class="kv-row">
              <span class="kv-k">query</span>
              <span class="kv-v"
                >{{ formatRate(data.d1.queryQps) }}
                <span class="kv-sub">{{ formatDurationMs(data.d1.queryP99Ms) }}</span></span
              >
            </div>
          </div>
        </SubModuleCard>

        <SubModuleCard
          card-id="card-D2"
          class="col-3"
          :level="data.d2.level"
          :flashing="flashingCardId === 'card-D2'"
          @select="$emit('select', 'D2')"
        >
          <div class="card-head">
            <span class="card-title">{{ $t('insight.card.d2') }}</span>
          </div>
          <div class="stack-xs tabular">
            <div class="kv-row">
              <span class="kv-k">{{ $t('insight.lbl.metricLogical') }}</span>
              <span class="kv-v kv-v--purple">{{ formatCompactNumber(data.d2.metricLogicalRegions) }}</span>
            </div>
            <div class="kv-row">
              <span class="kv-k">{{ $t('insight.lbl.metricPhysical') }}</span>
              <span class="kv-v">{{ formatCompactNumber(data.d2.metricPhysicalRegions) }}</span>
            </div>
            <div class="kv-row">
              <span class="kv-k">{{ $t('insight.lbl.mitoRegion') }}</span>
              <span class="kv-v kv-v--bold">{{ formatCompactNumber(data.d2.mitoRegions) }}</span>
            </div>
          </div>
        </SubModuleCard>

        <SubModuleCard
          card-id="card-D3"
          class="col-5"
          :level="data.d3.level"
          :flashing="flashingCardId === 'card-D3'"
          @select="$emit('select', 'D3')"
        >
          <div class="card-head">
            <span class="card-title">
              {{ $t('insight.card.d3') }}
              <span class="title-sub">
                ({{ data.d3.workers.length
                }}<template v-if="isCluster"> · {{ pinnedNodeId ? pinnedNodeId : 'cluster' }}</template
                >)
              </span>
            </span>
            <span class="card-metric tabular" :style="{ color: WATERMARK_STYLES[data.d3.level].text }">
              P99 {{ formatDurationMs(data.d3.maxWaitP99Ms) }}
            </span>
          </div>
          <WorkerGrid :workers="data.d3.workers" />
          <div class="kv-row tabular">
            <span class="kv-k"
              >{{ $t('insight.lbl.inflight') }}
              <strong class="kv-v">{{ formatCompactNumber(data.d3.totalInflightBatches) }}</strong></span
            >
            <span
              class="kv-v kv-v--bold"
              :style="{ color: data.d3.stallingCount > 0 ? WATERMARK_STYLES[5].text : WATERMARK_STYLES[2].text }"
            >
              stall {{ data.d3.stallingCount }}
            </span>
          </div>
        </SubModuleCard>
      </div>

      <!-- WRITE PATH: D4 -> D5 -> D6 -->
      <div class="lane lane--write">
        <div class="lane__head">
          <span class="lane__title lane__title--write">▸ {{ $t('insight.lane.write') }}</span>
          <span class="lane__hint">{{ $t('insight.lbl.dnWriteHint') }}</span>
        </div>
        <div class="grid-12">
          <SubModuleCard
            card-id="card-D4"
            class="col-5"
            :level="data.d4.level"
            :flashing="flashingCardId === 'card-D4'"
            @select="$emit('select', 'D4')"
          >
            <div class="card-head">
              <span class="card-title">{{ $t('insight.card.d4') }}</span>
              <span class="card-metric tabular" :style="{ color: WATERMARK_STYLES[data.d4.level].text }">
                avg {{ formatDurationMs(data.d4.totalAvgMs) }}
              </span>
            </div>
            <StageWaterfall :segments="data.d4.stages" :fallback-labels="['prepare', 'write_wal', 'memtable']" />
            <div class="kv-row tabular" style="margin-top: 6px">
              <span class="kv-v kv-v--bold">{{ formatRate(data.d4.writeRowsRate, ' rows/s') }}</span>
              <span
                class="kv-v kv-v--bold"
                :style="{ color: data.d4.level >= 4 ? WATERMARK_STYLES[data.d4.level].text : WATERMARK_STYLES[2].text }"
              >
                {{ $t('insight.lbl.stall') }} {{ data.d4.writeStallCount }} · {{ $t('insight.lbl.rejectShort') }}
                {{ formatRate(data.d4.writeRejectRate, '') }}
              </span>
            </div>
          </SubModuleCard>

          <SubModuleCard
            card-id="card-D5"
            class="col-3 card-col-between"
            :level="data.d5.level"
            :flashing="flashingCardId === 'card-D5'"
            @select="$emit('select', 'D5')"
          >
            <div class="card-head">
              <span class="card-title">{{ $t('insight.card.d5') }}</span>
              <span class="tag-write">{{ shortWalLabel(data.d5.engine) }}</span>
            </div>
            <div class="mid-num tabular">{{ formatBytesPerSec(data.d5.writeBytesRate) }}</div>
            <div class="kv-row tabular">
              <span class="kv-k">sync P99</span>
              <span class="kv-v kv-v--bold" :style="{ color: WATERMARK_STYLES[data.d5.level].text }">
                {{ formatDurationMs(data.d5.syncP99Ms) }}
              </span>
            </div>
          </SubModuleCard>

          <SubModuleCard
            card-id="card-D6"
            class="col-4 card-col-between"
            :level="data.d6.level"
            :flashing="flashingCardId === 'card-D6'"
            @select="$emit('select', 'D6')"
          >
            <div class="card-head">
              <span class="card-title">{{ $t('insight.card.d6') }}</span>
              <span
                class="card-metric tabular"
                :style="{ color: data.d6.writeBufferPct !== null ? WATERMARK_STYLES[data.d6.level].text : '#702fed' }"
              >
                {{
                  data.d6.writeBufferPct !== null ? `${data.d6.writeBufferPct.toFixed(0)}%` : $t('insight.lbl.absolute')
                }}
              </span>
            </div>
            <div>
              <WatermarkBar
                :percent="data.d6.writeBufferPct"
                :level="data.d6.level"
                :height="6"
                :brand-accent="data.d6.writeBufferPct === null && (data.d6.writeBufferBytes ?? 0) > 0"
              />
              <div class="wb-sub tabular">
                {{
                  data.d6.writeBufferLimitBytes
                    ? `${formatBytes(data.d6.writeBufferBytes)} / ${formatBytes(data.d6.writeBufferLimitBytes)}`
                    : formatBytes(data.d6.writeBufferBytes)
                }}
              </div>
            </div>
            <div class="kv-row tabular">
              <span class="kv-k"
                >{{ $t('insight.lbl.activeSeries') }}
                <strong class="kv-v">{{ formatCompactNumber(data.d6.activeSeries) }}</strong></span
              >
            </div>
          </SubModuleCard>
        </div>
      </div>

      <!-- READ PATH: D9 <- D10 <- D11 -->
      <div class="lane lane--read">
        <div class="lane__head">
          <span class="lane__title lane__title--read">◂ {{ $t('insight.lane.read') }}</span>
          <span class="lane__hint">{{ $t('insight.lbl.dnReadHint') }}</span>
        </div>
        <div class="grid-12">
          <SubModuleCard
            card-id="card-D9"
            class="col-5"
            :level="data.d9.level"
            :flashing="flashingCardId === 'card-D9'"
            @select="$emit('select', 'D9')"
          >
            <div class="card-head">
              <span class="card-title">{{ $t('insight.card.d9') }}</span>
              <span class="card-metric tabular" :style="{ color: WATERMARK_STYLES[data.d9.level].text }">
                avg {{ formatDurationMs(data.d9.totalAvgMs) }}
              </span>
            </div>
            <StageWaterfall :segments="data.d9.stages" :fallback-labels="['prep', 'mem', 'fetch', 'merge', 'yield']" />
            <div class="stack-xs" style="margin-top: 6px">
              <div>
                <div class="kv-row tabular" style="margin-bottom: 2px">
                  <span class="kv-k">{{ $t('insight.lbl.pruneRate') }}</span>
                  <span
                    class="kv-v kv-v--bold"
                    :style="{ color: pruneLevel > 0 ? WATERMARK_STYLES[pruneLevel].text : '#8b7ba8' }"
                  >
                    {{ formatPercent(data.d9.pruneRatePct) }}
                  </span>
                </div>
                <WatermarkBar :percent="data.d9.pruneRatePct" :level="pruneLevel" :height="5" />
              </div>
              <div class="kv-row tabular">
                <span class="kv-k"
                  >{{ $t('insight.lbl.readOut') }}
                  <strong class="kv-v">{{ formatRate(data.d9.readRowsRate) }}</strong></span
                >
                <span class="kv-k"
                  >{{ $t('insight.lbl.scanMem') }}
                  <strong class="kv-v">{{ formatBytes(data.d9.scanMemBytes) }}</strong></span
                >
              </div>
            </div>
          </SubModuleCard>

          <SubModuleCard
            card-id="card-D10"
            class="col-3 card-col-between"
            :level="data.d10.level"
            :flashing="flashingCardId === 'card-D10'"
            @select="$emit('select', 'D10')"
          >
            <div class="card-head">
              <span class="card-title">{{ $t('insight.card.d10') }}</span>
              <span class="mini-dot" :style="{ background: WATERMARK_STYLES[data.d10.level].bar }" />
            </div>
            <div class="stack-xs tabular">
              <div class="kv-row">
                <span class="kv-k">Inverted</span>
                <span class="kv-v">{{ formatDurationMs(data.d10.invertedP99Ms) }}</span>
              </div>
              <div class="kv-row">
                <span class="kv-k">Bloom</span>
                <span class="kv-v">{{ formatDurationMs(data.d10.bloomP99Ms) }}</span>
              </div>
              <div class="kv-row">
                <span class="kv-k">Fulltext</span>
                <span class="kv-v">{{ formatDurationMs(data.d10.fulltextP99Ms) }}</span>
              </div>
            </div>
            <div>
              <div class="contrib-label">{{ $t('insight.lbl.pruneContrib') }}</div>
              <div class="contrib-bar">
                <div :style="{ width: `${data.d10.pruneContrib.minmax}%`, background: '#702fed' }" />
                <div :style="{ width: `${data.d10.pruneContrib.inverted}%`, background: '#a77bff' }" />
                <div :style="{ width: `${data.d10.pruneContrib.bloom}%`, background: '#00bbb2' }" />
                <div :style="{ width: `${data.d10.pruneContrib.fulltext}%`, background: '#20c37b' }" />
              </div>
            </div>
          </SubModuleCard>

          <SubModuleCard
            card-id="card-D11"
            class="col-4"
            :level="data.d11.level"
            :flashing="flashingCardId === 'card-D11'"
            @select="$emit('select', 'D11')"
          >
            <div class="card-head">
              <span class="card-title">{{ $t('insight.card.d11') }}</span>
              <span class="title-sub">{{ $t('insight.lbl.hitRate') }}</span>
            </div>
            <CacheMatrix :caches="data.d11.caches" />
          </SubModuleCard>
        </div>
      </div>

      <!-- BACKGROUND TASKS STRIP: D7, D8, D12, D14, D16 -->
      <div class="bg-strip" id="card-D8">
        <div class="bg-strip__head">
          <span class="bg-strip__title">{{ $t('insight.lane.bgTasks') }}</span>
        </div>
        <div class="bg-strip__pills">
          <StatusPill v-for="item in data.bgTasks" :key="item.id" :item="item" @select="$emit('select', $event)" />
        </div>
      </div>

      <!-- D13 ACCESS LAYER · OPENDAL -->
      <SubModuleCard
        card-id="card-D13"
        :level="data.d13.level"
        :flashing="flashingCardId === 'card-D13'"
        @select="$emit('select', 'D13')"
      >
        <div class="inline-bar tabular">
          <span class="card-title">
            D13 Access Layer · OpenDAL
            <span v-if="data.d13.scheme" class="tag-write" style="margin-left: 4px">{{ data.d13.scheme }}</span>
          </span>
          <div class="inline-bar__items">
            <span class="kv-k">
              Read
              <strong class="kv-v"
                >{{ formatRate(data.d13.readQps) }} · {{ formatBytesPerSec(data.d13.readBytesRate) }}</strong
              >
            </span>
            <span class="kv-k">
              Write
              <strong class="kv-v"
                >{{ formatRate(data.d13.writeQps) }} · {{ formatBytesPerSec(data.d13.writeBytesRate) }}</strong
              >
            </span>
            <span class="kv-k"
              >List <strong class="kv-v">{{ formatRate(data.d13.listQps) }}</strong></span
            >
            <span class="kv-v kv-v--bold" :style="{ color: WATERMARK_STYLES[data.d13.level].text }">
              {{ $t('insight.lbl.error') }} {{ formatRate(data.d13.errorRate) }}
            </span>
          </div>
        </div>
      </SubModuleCard>
    </div>
  </div>
</template>

<script setup lang="ts">
  import { computed } from 'vue'
  import type { ClusterNodeSummary, DatanodeData, NodeRole } from '../../types'
  import {
    formatBytes,
    formatBytesPerSec,
    formatCompactNumber,
    formatDurationMs,
    formatPercent,
    formatRate,
    WATERMARK_STYLES,
  } from '../../spec/watermarks'
  import SubModuleCard from '../module/SubModuleCard.vue'
  import StageWaterfall from '../module/StageWaterfall.vue'
  import WorkerGrid from '../module/WorkerGrid.vue'
  import CacheMatrix from '../module/CacheMatrix.vue'
  import WatermarkBar from '../primitives/WatermarkBar.vue'
  import StatusPill from '../primitives/StatusPill.vue'
  import NodeHeatStrip from '../cluster/NodeHeatStrip.vue'

  const props = withDefaults(
    defineProps<{
      data: DatanodeData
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

  const pinnedNodeMeta = computed(() => {
    if (!props.pinnedNodeId) return ''
    const node = props.nodes.find((n) => n.id === props.pinnedNodeId)
    if (!node) return ''
    const parts: string[] = []
    if (node.cpuPct !== null) parts.push(`CPU ${formatPercent(node.cpuPct, 0)}`)
    if (node.memPct !== null) parts.push(`Mem ${formatPercent(node.memPct, 0)}`)
    if (node.writeBufferPct !== null) parts.push(`WB ${formatPercent(node.writeBufferPct, 0)}`)
    if (node.stallingCount > 0) parts.push(`STALL ${node.stallingCount}`)
    return parts.join(' · ')
  })

  // Pruning rate is informational (unfiltered full scans legitimately prune 0%)
  const pruneLevel = computed(() => {
    const pct = props.data.d9.pruneRatePct
    if (pct === null || pct <= 0) return 0
    if (pct >= 70) return 2
    return 1
  })

  function shortWalLabel(engine: string): string {
    if (engine.includes('Object')) return 'OSS-WAL'
    if (engine.includes('Kafka')) return 'Kafka'
    return 'Raft'
  }
</script>

<style scoped lang="less">
  @import '../../styles/shared.less';

  .region-meta {
    font-size: 11px;
    color: var(--gpt-brand-700, #5a4a70);
    margin-right: 4px;
  }

  .wb-sub {
    font-size: 11px;
    color: var(--gpt-brand-700, #5a4a70);
    font-weight: 500;
    margin-top: 3px;
  }

  .contrib-label {
    font-size: 10px;
    color: var(--gpt-text-secondary, #8b7ba8);
    margin-bottom: 2px;
  }

  .contrib-bar {
    height: 7px;
    border-radius: 3px;
    overflow: hidden;
    display: flex;
    gap: 1px;
    background: #eeecf0;
  }

  .bg-strip {
    border-radius: 6px;
    background: #f7f5fa;
    border: 1px solid rgba(71, 52, 96, 0.1);
    padding: 7px 9px;
  }

  .bg-strip__head {
    margin-bottom: 6px;
  }

  .bg-strip__title {
    font-size: 11px;
    font-weight: 700;
    color: var(--gpt-brand-700, #5a4a70);
  }

  .bg-strip__pills {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
</style>
