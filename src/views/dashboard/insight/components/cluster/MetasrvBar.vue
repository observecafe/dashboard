<template>
  <div class="metasrv-wrap">
    <div class="role-container role-container--dark-top">
      <div class="role-header">
        <div class="role-header__left">
          <span class="role-header__title">{{ $t('insight.cluster.metasrvTitle') }}</span>
          <NodeHeatStrip
            role="METASRV"
            :nodes="nodes"
            :pinned-node-id="pinnedNodeId"
            @pin="$emit('pin', $event)"
            @open-matrix="$emit('openMatrix', $event)"
          />
        </div>

        <div class="role-header__status tabular">
          <span class="meta-stat">
            {{ $t('insight.cluster.leader') }}: <strong class="kv-v">{{ data.leaderName }}</strong>
          </span>
          <span class="meta-sep">·</span>
          <span class="meta-stat">
            {{ $t('insight.localControl.databases') }}: <strong class="kv-v">{{ databases ?? '—' }}</strong>
          </span>
          <span class="meta-stat">
            {{ $t('insight.localControl.tables') }}: <strong class="kv-v">{{ tables ?? '—' }}</strong>
          </span>
          <span class="meta-stat">
            {{ $t('insight.localControl.regions') }}:
            <strong class="kv-v">{{ formatCompactNumber(totalRegions) }}</strong>
          </span>
          <span class="meta-stat">
            {{ $t('insight.localControl.rows') }}:
            <strong class="kv-v kv-v--purple">{{ formatCompactNumber(totalRows) }}</strong>
          </span>
          <span class="meta-sep">·</span>
          <span class="health-dot" :style="{ background: WATERMARK_STYLES[data.level].bar }" />
          <span class="health-label" :style="{ color: WATERMARK_STYLES[data.level].text }">
            {{ $t(`insight.watermark.${data.level}`) }}
          </span>
        </div>
      </div>

      <div class="metasrv-body">
        <div v-if="pinnedNodeId" class="scope-banner scope-banner--pinned tabular" style="margin-bottom: 8px">
          <span class="scope-banner__text">
            <span>{{ $t('insight.cluster.pinnedBadge', { node: pinnedNodeId }) }}</span>
            <span v-if="pinnedNodeMeta" class="scope-banner__sub">{{ pinnedNodeMeta }}</span>
          </span>
          <button type="button" class="scope-banner__btn" @click="$emit('pin', null)">
            × {{ $t('insight.cluster.backToAll') }}
          </button>
        </div>
        <div class="metasrv-grid">
          <!-- M1 Leader & Topology -->
          <SubModuleCard
            card-id="card-M1"
            :level="data.m1.level"
            :flashing="flashingCardId === 'card-M1'"
            @select="$emit('select', 'M1')"
          >
            <div class="card-head">
              <span class="card-title">{{ $t('insight.card.m1') }}</span>
              <span class="mini-dot" :style="{ background: WATERMARK_STYLES[data.m1.level].bar }" />
            </div>
            <div class="meta-leader tabular">★ {{ data.m1.leaderName }}</div>
            <div class="roster-pills tabular">
              <span
                >FE <strong>{{ data.m1.frontendCount }}</strong></span
              >
              <span
                >DN <strong>{{ data.m1.datanodeCount }}</strong></span
              >
              <span
                >MS <strong>{{ data.m1.metasrvCount }}</strong></span
              >
              <span v-if="data.m1.flownodeCount > 0"
                >FL <strong>{{ data.m1.flownodeCount }}</strong></span
              >
            </div>
          </SubModuleCard>

          <!-- M2 Heartbeats & Leases -->
          <SubModuleCard
            card-id="card-M2"
            :level="data.m2.level"
            :flashing="flashingCardId === 'card-M2'"
            @select="$emit('select', 'M2')"
          >
            <div class="card-head">
              <span class="card-title">{{ $t('insight.card.m2') }}</span>
              <span class="card-metric tabular" :style="{ color: WATERMARK_STYLES[data.m2.level].text }">
                P99 {{ formatDurationMs(data.m2.handlerP99Ms) }}
              </span>
            </div>
            <div class="stack-xs tabular">
              <div class="kv-row">
                <span class="kv-k">{{ $t('insight.cluster.hbConn') }}</span>
                <span class="kv-v kv-v--bold">{{ formatCompactNumber(data.m2.heartbeatConnections) }}</span>
              </div>
              <div class="kv-row">
                <span class="kv-k">recv / drop</span>
                <span class="kv-v">
                  {{ formatRate(data.m2.heartbeatRecvRate) }} ·
                  <strong
                    :style="{
                      color:
                        (data.m2.heartbeatDroppedRate ?? 0) > 0 ? WATERMARK_STYLES[5].text : WATERMARK_STYLES[2].text,
                    }"
                  >
                    {{ formatRate(data.m2.heartbeatDroppedRate, '') }}
                  </strong>
                </span>
              </div>
            </div>
          </SubModuleCard>

          <!-- M3 Region Supervisor & Migration -->
          <SubModuleCard
            card-id="card-M3"
            :level="data.m3.level"
            :flashing="flashingCardId === 'card-M3'"
            @select="$emit('select', 'M3')"
          >
            <div class="card-head">
              <span class="card-title">{{ $t('insight.card.m3') }}</span>
              <span class="mini-dot" :style="{ background: WATERMARK_STYLES[data.m3.level].bar }" />
            </div>
            <div class="stack-xs tabular">
              <div class="kv-row">
                <span class="kv-k">inactive</span>
                <span
                  class="kv-v kv-v--bold"
                  :style="{
                    color:
                      (data.m3.inactiveRegions ?? 0) > 0
                        ? WATERMARK_STYLES[data.m3.level].text
                        : WATERMARK_STYLES[2].text,
                  }"
                >
                  {{ formatCompactNumber(data.m3.inactiveRegions) }}
                </span>
              </div>
              <div class="kv-row">
                <span class="kv-k">mig / fail</span>
                <span class="kv-v">
                  {{ formatRate(data.m3.migrationRate) }} ·
                  <strong
                    :style="{
                      color: (data.m3.migrationFailRate ?? 0) > 0 ? WATERMARK_STYLES[5].text : WATERMARK_STYLES[2].text,
                    }"
                  >
                    {{ formatRate(data.m3.migrationFailRate, '') }}
                  </strong>
                </span>
              </div>
            </div>
          </SubModuleCard>

          <!-- M4 KV Cache -->
          <SubModuleCard
            card-id="card-M4"
            :level="data.m4.level"
            :flashing="flashingCardId === 'card-M4'"
            @select="$emit('select', 'M4')"
          >
            <div class="card-head">
              <span class="card-title">{{ $t('insight.card.m4') }}</span>
              <span class="card-metric tabular" :style="{ color: WATERMARK_STYLES[data.m4.level].text }">
                {{ formatPercent(data.m4.kvCacheHitPct) }}
              </span>
            </div>
            <WatermarkBar :percent="data.m4.kvCacheHitPct" :level="data.m4.level" :height="5" />
            <div class="kv-row tabular" style="margin-top: 4px">
              <span class="kv-k">load P99</span>
              <span class="kv-v">{{ formatDurationMs(data.m4.leaderCacheLoadP99Ms) }}</span>
            </div>
          </SubModuleCard>

          <!-- M5 Maintenance & Autopilot -->
          <SubModuleCard
            card-id="card-M5"
            :level="data.m5.level"
            :flashing="flashingCardId === 'card-M5'"
            @select="$emit('select', 'M5')"
          >
            <div class="card-head">
              <span class="card-title">{{ $t('insight.card.m5') }}</span>
              <span class="mini-dot" :style="{ background: WATERMARK_STYLES[data.m5.level].bar }" />
            </div>
            <div class="stack-xs tabular">
              <div class="kv-row">
                <span class="kv-k">{{ $t('insight.localControl.procedures') }}</span>
                <span class="kv-v kv-v--bold">{{ data.m5.activeProcedures ?? 0 }}</span>
              </div>
              <div class="kv-row">
                <span class="kv-k">GC / Bal</span>
                <span class="kv-v">
                  {{ formatCompactNumber(data.m5.gcCandidateRegions) }} · {{ formatRate(data.m5.balancerActionsRate) }}
                </span>
              </div>
            </div>
          </SubModuleCard>
        </div>
      </div>
    </div>

    <!-- Subtle Control-Plane to Data-Plane Connectors -->
    <div class="control-connectors">
      <span class="connector-tag">
        <i class="connector-line" />
        Metadata &amp; Cache Invalidation ↓
      </span>
      <span class="connector-tag">
        <i class="connector-line" />
        Region Leases &amp; Procedures ↓
      </span>
    </div>
  </div>
</template>

<script setup lang="ts">
  import { computed } from 'vue'
  import type { ClusterNodeSummary, MetasrvData, NodeRole } from '../../types'
  import {
    formatCompactNumber,
    formatDurationMs,
    formatPercent,
    formatRate,
    WATERMARK_STYLES,
  } from '../../spec/watermarks'
  import SubModuleCard from '../module/SubModuleCard.vue'
  import WatermarkBar from '../primitives/WatermarkBar.vue'
  import NodeHeatStrip from './NodeHeatStrip.vue'

  const props = defineProps<{
    data: MetasrvData
    nodes: ClusterNodeSummary[]
    pinnedNodeId: string | null
    flashingCardId: string | null
    databases: number | null
    tables: number | null
    totalRegions: number | null
    totalRows: number | null
  }>()

  defineEmits<{
    (e: 'select', moduleId: string): void
    (e: 'pin', nodeId: string | null): void
    (e: 'openMatrix', role: NodeRole): void
  }>()

  const pinnedNodeMeta = computed(() => {
    if (!props.pinnedNodeId) return ''
    const node = props.nodes.find((n) => n.id === props.pinnedNodeId)
    if (!node) return ''
    const parts: string[] = []
    if (node.isLeader) parts.push('Leader')
    if (node.version) parts.push(`v${node.version}`)
    if (node.cpuPct !== null) parts.push(`CPU ${formatPercent(node.cpuPct, 0)}`)
    if (node.memPct !== null) parts.push(`Mem ${formatPercent(node.memPct, 0)}`)
    return parts.join(' · ')
  })
</script>

<style scoped lang="less">
  @import '../../styles/shared.less';

  .metasrv-wrap {
    display: flex;
    flex-direction: column;
  }

  .meta-stat {
    font-size: 11px;
    color: var(--gpt-text-secondary, #8b7ba8);
  }

  .meta-sep {
    color: rgba(71, 52, 96, 0.25);
    font-size: 11px;
  }

  .metasrv-body {
    padding: 8px 9px;
    background: rgba(250, 250, 250, 0.45);
  }

  .metasrv-grid {
    display: grid;
    grid-template-columns: repeat(5, minmax(0, 1fr));
    gap: 8px;
  }

  .meta-leader {
    font-size: 12px;
    font-weight: 700;
    color: var(--gpt-main-dark, #473460);
    margin-bottom: 4px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .roster-pills {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    font-size: 10px;
    color: var(--gpt-text-secondary, #8b7ba8);

    strong {
      color: var(--gpt-main-dark, #473460);
    }
  }

  .control-connectors {
    display: flex;
    align-items: center;
    justify-content: space-around;
    padding: 2px 140px;
    font-size: 10px;
    color: var(--gpt-text-secondary, #8b7ba8);
  }

  .connector-tag {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }

  .connector-line {
    display: inline-block;
    width: 1px;
    height: 12px;
    border-left: 1.5px dashed rgba(112, 47, 237, 0.4);
  }
</style>
