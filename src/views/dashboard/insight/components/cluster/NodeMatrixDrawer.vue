<template>
  <a-drawer :visible="visible" :width="880" :footer="false" unmount-on-close @cancel="$emit('close')">
    <template #title>
      <div class="matrix-title">
        <span>{{ $t('insight.matrix.title', { role: roleLabel, count: nodes.length }) }}</span>
        <a-button v-if="pinnedNodeId" size="mini" type="outline" @click="handlePin(null)">
          {{ $t('insight.cluster.backToAll') }}
        </a-button>
      </div>
    </template>

    <div class="matrix-toolbar">
      <a-input
        v-model="searchQuery"
        size="small"
        allow-clear
        :placeholder="`${roleLabel} hostname / addr...`"
        style="max-width: 260px"
      />
      <div class="matrix-sort-group">
        <button
          v-for="col in sortOptions"
          :key="col.key"
          type="button"
          class="sort-chip"
          :class="{ 'is-active': sortBy === col.key }"
          @click="toggleSort(col.key)"
        >
          {{ col.label }}
          <span v-if="sortBy === col.key">{{ sortDesc ? '↓' : '↑' }}</span>
        </button>
      </div>
    </div>

    <div class="matrix-table-wrap tabular">
      <table class="matrix-table">
        <thead>
          <tr>
            <th>{{ $t('insight.matrix.node') }}</th>
            <th>{{ $t('insight.matrix.version') }}</th>
            <th>{{ $t('insight.matrix.status') }}</th>
            <th>{{ $t('insight.matrix.cpu') }}</th>
            <th>{{ $t('insight.matrix.memory') }}</th>
            <th>{{ $t('insight.matrix.pressure') }}</th>
            <th v-if="role === 'DATANODE'">{{ $t('insight.matrix.regions') }}</th>
            <th>{{ $t('insight.matrix.stalls') }}</th>
            <th>{{ $t('insight.matrix.uptime') }}</th>
            <th>{{ $t('insight.matrix.action') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="node in sortedNodes" :key="node.id" :class="{ 'is-pinned-row': pinnedNodeId === node.id }">
            <td>
              <div class="node-cell">
                <span class="node-cell__id">
                  <span v-if="node.isLeader" class="leader-star">★</span>
                  {{ node.id }}
                </span>
                <span v-if="node.addr && node.addr !== node.id" class="node-cell__addr">{{ node.addr }}</span>
              </div>
            </td>
            <td>
              <span class="version-tag" :class="{ 'is-upgraded': hasMixedVersions && node.version === latestVersion }">
                {{ node.version ? `v${node.version}` : '—' }}
              </span>
            </td>
            <td>
              <span
                class="status-chip"
                :style="{
                  background: WATERMARK_STYLES[node.level].bg,
                  borderColor: WATERMARK_STYLES[node.level].border,
                  color: WATERMARK_STYLES[node.level].text,
                }"
              >
                <i class="dot" :style="{ background: WATERMARK_STYLES[node.level].bar }" />
                {{ node.worstReason || $t(`insight.watermark.${node.level}`) }}
              </span>
            </td>
            <td>
              <div class="metric-bar-cell">
                <span>{{ formatPercent(node.cpuPct, 0) }}</span>
                <WatermarkBar :percent="node.cpuPct" :level="getLevelHigherWorse(node.cpuPct)" :height="4" />
              </div>
            </td>
            <td>
              <div class="metric-bar-cell">
                <span>
                  {{
                    node.memPct !== null
                      ? `${formatPercent(node.memPct, 0)} (${formatBytes(node.memUsedBytes)})`
                      : formatBytes(node.memUsedBytes)
                  }}
                </span>
                <WatermarkBar :percent="node.memPct" :level="getLevelHigherWorse(node.memPct)" :height="4" />
              </div>
            </td>
            <td>
              <template v-if="node.role === 'DATANODE'">
                <span :style="{ color: WATERMARK_STYLES[getLevelHigherWorse(node.writeBufferPct)].text }">
                  {{
                    node.writeBufferPct !== null
                      ? `WB ${formatPercent(node.writeBufferPct, 0)}`
                      : formatBytes(node.writeBufferBytes)
                  }}
                </span>
              </template>
              <template v-else-if="node.role === 'FRONTEND'">
                <span :style="{ color: WATERMARK_STYLES[getLevelHigherWorse(node.reqMemPct)].text }">
                  {{ node.reqMemPct !== null ? `Req ${formatPercent(node.reqMemPct, 0)}` : '—' }}
                </span>
              </template>
              <template v-else>—</template>
            </td>
            <td v-if="role === 'DATANODE'">
              <span v-if="node.leaderRegions !== null">
                L {{ node.leaderRegions }} / F {{ node.followerRegions ?? 0 }}
              </span>
              <span v-else>—</span>
            </td>
            <td>
              <span v-if="node.stallingCount > 0" class="crit-text"> stall {{ node.stallingCount }} </span>
              <span v-else-if="node.errorRate && node.errorRate > 0" class="crit-text">
                err {{ formatRate(node.errorRate) }}
              </span>
              <span v-else class="ok-text">0</span>
            </td>
            <td class="muted-cell">{{ node.uptime || '—' }}</td>
            <td>
              <a-button
                v-if="canPin"
                size="mini"
                :type="pinnedNodeId === node.id ? 'primary' : 'outline'"
                @click="handlePin(pinnedNodeId === node.id ? null : node.id)"
              >
                {{ pinnedNodeId === node.id ? $t('insight.matrix.pinned') : $t('insight.matrix.pin') }}
              </a-button>
              <span v-else class="muted-cell">—</span>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <div v-if="retiredNodes.length > 0" class="retired-section tabular">
      <button type="button" class="retired-toggle" @click="showRetired = !showRetired">
        <span
          >{{ showRetired ? '▾' : '▸' }} {{ $t('insight.matrix.retiredToggle', { count: retiredNodes.length }) }}</span
        >
      </button>
      <div v-if="showRetired" class="matrix-table-wrap retired-table-wrap">
        <table class="matrix-table">
          <thead>
            <tr>
              <th>{{ $t('insight.matrix.node') }}</th>
              <th>{{ $t('insight.matrix.version') }}</th>
              <th>{{ $t('insight.matrix.status') }}</th>
              <th>{{ $t('insight.matrix.uptime') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="node in retiredNodes" :key="`retired-${node.id}-${node.addr}`" class="retired-row">
              <td>
                <div class="node-cell">
                  <span class="node-cell__id">{{ node.id }}</span>
                  <span v-if="node.addr && node.addr !== node.id" class="node-cell__addr">{{ node.addr }}</span>
                </div>
              </td>
              <td class="muted-cell">{{ node.version ? `v${node.version}` : '—' }}</td>
              <td class="muted-cell">{{ node.worstReason }}</td>
              <td class="muted-cell">{{ node.uptime || '—' }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </a-drawer>
</template>

<script setup lang="ts">
  import { computed, ref } from 'vue'
  import { useI18n } from 'vue-i18n'
  import type { ClusterNodeSummary, NodeRole } from '../../types'
  import { formatBytes, formatPercent, formatRate, getLevelHigherWorse, WATERMARK_STYLES } from '../../spec/watermarks'
  import WatermarkBar from '../primitives/WatermarkBar.vue'

  type SortKey = 'level' | 'cpu' | 'mem' | 'pressure' | 'regions'

  const props = withDefaults(
    defineProps<{
      visible: boolean
      role: NodeRole | null
      nodes: ClusterNodeSummary[]
      retiredNodes?: ClusterNodeSummary[]
      pinnedNodeId: string | null
    }>(),
    {
      retiredNodes: () => [],
    }
  )

  const emit = defineEmits<{
    (e: 'close'): void
    (e: 'pin', role: NodeRole, nodeId: string | null): void
  }>()

  const { t } = useI18n()
  const searchQuery = ref('')
  const sortBy = ref<SortKey>('level')
  const sortDesc = ref(true)
  const showRetired = ref(false)

  const distinctVersions = computed(() =>
    Array.from(new Set(props.nodes.map((n) => n.version.trim()).filter(Boolean))).sort()
  )
  const hasMixedVersions = computed(() => distinctVersions.value.length > 1)
  const latestVersion = computed(() => distinctVersions.value[distinctVersions.value.length - 1] || '')

  const roleLabel = computed(() => props.role || 'CLUSTER')
  const canPin = computed(() => props.role === 'FRONTEND' || props.role === 'DATANODE' || props.role === 'METASRV')

  const sortOptions = computed(() => [
    { key: 'level' as SortKey, label: t('insight.matrix.status') },
    { key: 'cpu' as SortKey, label: t('insight.matrix.cpu') },
    { key: 'mem' as SortKey, label: t('insight.matrix.memory') },
    { key: 'pressure' as SortKey, label: t('insight.matrix.pressure') },
    ...(props.role === 'DATANODE' ? [{ key: 'regions' as SortKey, label: t('insight.matrix.regions') }] : []),
  ])

  const sortedNodes = computed(() => {
    const q = searchQuery.value.trim().toLowerCase()
    const filtered = q
      ? props.nodes.filter(
          (n) =>
            n.id.toLowerCase().includes(q) || n.addr.toLowerCase().includes(q) || n.hostname.toLowerCase().includes(q)
        )
      : [...props.nodes]

    const valOf = (n: ClusterNodeSummary): number => {
      if (sortBy.value === 'cpu') return n.cpuPct ?? -1
      if (sortBy.value === 'mem') return n.memPct ?? -1
      if (sortBy.value === 'pressure') return n.writeBufferPct ?? n.reqMemPct ?? n.writeBufferBytes ?? -1
      if (sortBy.value === 'regions') return n.leaderRegions ?? -1
      return n.level * 10000 + n.stallingCount * 1000 + (n.writeBufferPct ?? n.reqMemPct ?? n.cpuPct ?? 0)
    }

    filtered.sort((a, b) => {
      const diff = valOf(b) - valOf(a)
      return sortDesc.value ? diff : -diff
    })
    return filtered
  })

  function toggleSort(key: SortKey) {
    if (sortBy.value === key) {
      sortDesc.value = !sortDesc.value
    } else {
      sortBy.value = key
      sortDesc.value = true
    }
  }

  function handlePin(nodeId: string | null) {
    if (!props.role) return
    emit('pin', props.role, nodeId)
    emit('close')
  }
</script>

<style scoped lang="less">
  .matrix-title {
    display: flex;
    align-items: center;
    gap: 10px;
    font-size: 14px;
    font-weight: 700;
    color: var(--gpt-main-dark, #473460);
  }

  .matrix-toolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    margin-bottom: 12px;
  }

  .matrix-sort-group {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
  }

  .sort-chip {
    border: 1px solid rgba(71, 52, 96, 0.14);
    background: #fafafa;
    color: var(--gpt-brand-700, #5a4a70);
    border-radius: 999px;
    padding: 2px 9px;
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;

    &.is-active {
      background: #f7f3fc;
      border-color: #702fed;
      color: #702fed;
    }
  }

  .matrix-table-wrap {
    overflow-x: auto;
    border: 1px solid rgba(71, 52, 96, 0.1);
    border-radius: 6px;
  }

  .matrix-table {
    width: 100%;
    border-collapse: collapse;
    font-size: 12px;

    th {
      text-align: left;
      padding: 8px 8px;
      background: #faf8fe;
      color: var(--gpt-text-secondary, #8b7ba8);
      font-size: 11px;
      font-weight: 600;
      border-bottom: 1px solid rgba(71, 52, 96, 0.1);
      white-space: nowrap;
    }

    td {
      padding: 8px 8px;
      border-bottom: 1px solid rgba(71, 52, 96, 0.06);
      color: var(--gpt-main-dark, #473460);
      vertical-align: middle;
      white-space: nowrap;
    }

    tr:last-child td {
      border-bottom: none;
    }

    tr.is-pinned-row td {
      background: #faf6ff;
    }
  }

  .node-cell {
    display: flex;
    flex-direction: column;
    gap: 1px;
  }

  .node-cell__id {
    font-weight: 700;
    color: var(--gpt-main-dark, #473460);
  }

  .node-cell__addr {
    font-size: 10px;
    color: var(--gpt-text-secondary, #8b7ba8);
  }

  .leader-star {
    color: #d97706;
    margin-right: 2px;
  }

  .status-chip {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 2px 7px;
    border-radius: 999px;
    border: 1px solid;
    font-size: 11px;
    font-weight: 600;
    white-space: nowrap;
  }

  .dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
  }

  .metric-bar-cell {
    min-width: 72px;
    display: flex;
    flex-direction: column;
    gap: 3px;
    font-size: 11px;
  }

  .crit-text {
    color: #c81e45;
    font-weight: 700;
  }

  .ok-text {
    color: #0d8a55;
    font-weight: 600;
  }

  .muted-cell {
    color: var(--gpt-text-secondary, #8b7ba8);
    font-size: 11px;
  }

  .version-tag {
    display: inline-block;
    font-size: 11px;
    color: var(--gpt-brand-700, #5a4a70);
    padding: 1px 6px;
    border-radius: 4px;
    background: #f4f1f8;

    &.is-upgraded {
      background: #f3ebff;
      color: var(--gpt-main-purple, #702fed);
      font-weight: 600;
    }
  }

  .retired-section {
    margin-top: 14px;
  }

  .retired-toggle {
    border: 1px dashed rgba(71, 52, 96, 0.2);
    background: #fafafa;
    color: var(--gpt-text-secondary, #8b7ba8);
    border-radius: 6px;
    padding: 4px 10px;
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;

    &:hover {
      border-color: #702fed;
      color: var(--gpt-main-purple, #702fed);
    }
  }

  .retired-table-wrap {
    margin-top: 8px;
    opacity: 0.85;
  }

  .retired-row td {
    background: #fcfbfd;
  }

  .tabular {
    font-variant-numeric: tabular-nums;
  }
</style>
