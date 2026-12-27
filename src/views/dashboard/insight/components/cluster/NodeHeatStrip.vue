<template>
  <div class="heat-strip tabular">
    <button
      type="button"
      class="heat-pill heat-pill--all"
      :class="{ 'is-active': !pinnedNodeId }"
      @click="$emit('pin', null)"
    >
      {{ $t('insight.cluster.allNodes', { count: nodes.length }) }}
    </button>

    <a-tooltip v-for="node in visibleNodes" :key="node.id" mini :content="formatNodeTooltip(node)">
      <button
        type="button"
        class="heat-pill"
        :class="{
          'is-pinned': pinnedNodeId === node.id,
          'is-critical': node.level === 5,
        }"
        :style="pillStyle(node)"
        @click="$emit('pin', pinnedNodeId === node.id ? null : node.id)"
      >
        <i
          class="heat-dot"
          :class="{ 'is-pulse': node.level === 5 }"
          :style="{ background: WATERMARK_STYLES[node.level].bar }"
        />
        <span v-if="node.isLeader" class="leader-star">★</span>
        <span class="heat-pill__name">{{ shortLabel(node.id) }}</span>
      </button>
    </a-tooltip>

    <button
      v-if="hiddenHealthyCount > 0"
      type="button"
      class="heat-pill heat-pill--rest"
      @click="$emit('open-matrix', role)"
    >
      {{ $t('insight.cluster.healthyRest', { count: hiddenHealthyCount }) }}
    </button>

    <button v-if="nodes.length > 0" type="button" class="heat-compare-btn" @click="$emit('open-matrix', role)">
      {{ $t('insight.cluster.compareNodes') }} ↗
    </button>
  </div>
</template>

<script setup lang="ts">
  import { computed } from 'vue'
  import type { ClusterNodeSummary, NodeRole } from '../../types'
  import { formatBytes, formatPercent, WATERMARK_STYLES } from '../../spec/watermarks'

  const COMPACT_THRESHOLD = 12
  const LARGE_CLUSTER_TOP_K = 4

  const props = defineProps<{
    role: NodeRole
    nodes: ClusterNodeSummary[]
    pinnedNodeId: string | null
  }>()

  defineEmits<{
    (e: 'pin', nodeId: string | null): void
    (e: 'open-matrix', role: NodeRole): void
  }>()

  const isCompactMode = computed(() => props.nodes.length > COMPACT_THRESHOLD)

  const visibleNodes = computed(() => {
    if (!isCompactMode.value) return props.nodes

    // For N > 12: show top unhealthy nodes (L3–L5, up to 4), plus pinned node if outside top-K
    const unhealthy = [...props.nodes]
      .filter((n) => n.level >= 3)
      .sort((a, b) => b.level - a.level || b.stallingCount - a.stallingCount)
      .slice(0, LARGE_CLUSTER_TOP_K)

    const picked = new Map<string, ClusterNodeSummary>()
    unhealthy.forEach((n) => picked.set(n.id, n))

    // If cluster is completely healthy, show leader or first 2 nodes so pills aren't empty
    if (picked.size === 0) {
      const sorted = [...props.nodes].sort((a, b) => Number(b.isLeader) - Number(a.isLeader))
      sorted.slice(0, 2).forEach((n) => picked.set(n.id, n))
    }

    if (props.pinnedNodeId && !picked.has(props.pinnedNodeId)) {
      const pinned = props.nodes.find((n) => n.id === props.pinnedNodeId)
      if (pinned) picked.set(pinned.id, pinned)
    }

    return Array.from(picked.values())
  })

  const hiddenHealthyCount = computed(() => {
    if (!isCompactMode.value) return 0
    return Math.max(0, props.nodes.length - visibleNodes.value.length)
  })

  function shortLabel(id: string): string {
    if (id.length <= 13) return id
    const parts = id.split('-')
    if (parts.length >= 2) {
      const tail = parts.slice(-2).join('-')
      if (tail.length <= 13) return tail
    }
    return `…${id.slice(-11)}`
  }

  function pillStyle(node: ClusterNodeSummary) {
    const s = WATERMARK_STYLES[node.level]
    const pinned = props.pinnedNodeId === node.id
    return {
      background: s.bg,
      borderColor: pinned ? '#702fed' : s.border,
      color: s.text,
      boxShadow: pinned ? '0 0 0 1.5px rgba(112, 47, 237, 0.35)' : undefined,
    }
  }

  function formatNodeTooltip(node: ClusterNodeSummary): string {
    const parts = [node.id]
    if (node.isLeader) parts[0] += ' (Leader)'
    if (node.addr && node.addr !== node.id) parts.push(node.addr)
    if (node.cpuPct !== null) parts.push(`CPU ${formatPercent(node.cpuPct, 0)}`)
    if (node.memPct !== null) {
      parts.push(`Mem ${formatPercent(node.memPct, 0)}`)
    } else if (node.memUsedBytes !== null) {
      parts.push(`Mem ${formatBytes(node.memUsedBytes)}`)
    }
    if (node.writeBufferPct !== null) parts.push(`WB ${formatPercent(node.writeBufferPct, 0)}`)
    if (node.reqMemPct !== null) parts.push(`ReqMem ${formatPercent(node.reqMemPct, 0)}`)
    if (node.leaderRegions !== null) {
      parts.push(`Reg L${node.leaderRegions}/F${node.followerRegions ?? 0}`)
    }
    if (node.stallingCount > 0) parts.push(`STALL ${node.stallingCount}`)
    return parts.join(' · ')
  }
</script>

<style scoped lang="less">
  .heat-strip {
    display: inline-flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 4px;
  }

  .heat-pill {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 1px 6px;
    border-radius: 999px;
    border: 1px solid rgba(71, 52, 96, 0.14);
    background: #ffffff;
    font-size: 10px;
    font-weight: 600;
    line-height: 16px;
    cursor: pointer;
    transition: transform 0.12s ease, box-shadow 0.12s ease, border-color 0.12s ease;

    &:hover {
      transform: translateY(-0.5px);
      border-color: #702fed;
    }

    &--all {
      color: var(--gpt-brand-700, #5a4a70);
      background: #f0edf5;
      border-color: rgba(71, 52, 96, 0.15);

      &.is-active {
        background: var(--gpt-main-dark, #473460);
        border-color: var(--gpt-main-dark, #473460);
        color: #ffffff;
      }
    }

    &--rest {
      background: #ecfdf5;
      border-color: #86efbf;
      color: #0f9d68;
    }

    &.is-pinned {
      font-weight: 700;
    }
  }

  .heat-pill__name {
    max-width: 92px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .heat-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    flex-shrink: 0;

    &.is-pulse {
      animation: heat-crit-pulse 1.5s ease-in-out infinite;
    }
  }

  @keyframes heat-crit-pulse {
    0%,
    100% {
      opacity: 1;
      transform: scale(1);
    }
    50% {
      opacity: 0.45;
      transform: scale(1.25);
    }
  }

  .leader-star {
    color: #d97706;
    font-size: 9px;
    line-height: 1;
  }

  .heat-compare-btn {
    border: 1px dashed rgba(112, 47, 237, 0.35);
    background: #faf7ff;
    color: var(--gpt-main-purple, #702fed);
    border-radius: 999px;
    padding: 1px 7px;
    font-size: 10px;
    font-weight: 600;
    line-height: 16px;
    cursor: pointer;
    transition: background-color 0.12s ease, border-color 0.12s ease;

    &:hover {
      background: #f0e6ff;
      border-color: #702fed;
    }
  }

  .tabular {
    font-variant-numeric: tabular-nums;
  }
</style>
