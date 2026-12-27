<template>
  <div class="flownode-wrap">
    <div class="flownode-arrows">
      <span>
        <strong class="arrow-write">↓</strong> {{ $t('insight.flow.dirtyMark') }} (<span class="tabular arrow-val">{{
          formatRate(mirrorRate)
        }}</span
        >)
      </span>
      <span><strong class="arrow-read">↑</strong> {{ $t('insight.flow.sqlFeedback') }}</span>
    </div>

    <div class="role-container">
      <div class="role-header">
        <div class="role-header__left">
          <span class="role-header__title">{{ $t('insight.section.flownode') }}</span>
          <span class="role-badge">
            {{ isCluster ? $t('insight.cluster.nodesCount', { count: nodeCount }) : $t('insight.section.embedded') }}
          </span>
          <span
            class="flow-badge tabular"
            :style="{ color: (data.activeFlows ?? 0) > 0 ? WATERMARK_STYLES[2].text : '#8b7ba8' }"
          >
            {{
              (data.activeFlows ?? 0) > 0
                ? `● ${$t('insight.flow.activeFlows', { count: data.activeFlows })}`
                : `○ ${$t('insight.flow.noFlows')}`
            }}
          </span>
        </div>
        <button type="button" class="collapse-btn" @click="manualExpanded = !isExpanded">
          {{ isExpanded ? $t('insight.flow.collapse') : $t('insight.flow.expand') }}
        </button>
      </div>

      <div v-if="isExpanded" class="flownode-grid">
        <SubModuleCard card-id="card-FL1" @select="$emit('select', 'FL1')">
          <div class="kv-k">{{ $t('insight.card.fl1') }}</div>
          <div class="mid-num tabular">
            {{ formatCompactNumber(data.dirtyWindows) }}
            <span class="hero-unit">windows</span>
          </div>
        </SubModuleCard>

        <SubModuleCard card-id="card-FL2" :level="data.level" @select="$emit('select', 'FL2')">
          <div class="kv-k">{{ $t('insight.card.fl2') }}</div>
          <div class="mid-num tabular" :style="{ color: WATERMARK_STYLES[data.level].text }">
            {{ formatDurationMs(data.batchQueryP99Ms) }}
          </div>
        </SubModuleCard>

        <SubModuleCard card-id="card-FL3" :level="errLevel" @select="$emit('select', 'FL3')">
          <div class="card-head">
            <span class="kv-k">{{ $t('insight.card.fl3') }}</span>
            <span class="card-metric tabular" :style="{ color: WATERMARK_STYLES[errLevel].text }">
              err {{ formatRate(data.errorRate, '') }}
            </span>
          </div>
          <div class="mid-num tabular">
            {{ formatCompactNumber(data.inRowsRate) }} / {{ formatCompactNumber(data.outRowsRate) }}
            <span class="hero-unit">in/out</span>
          </div>
        </SubModuleCard>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
  import { computed, ref } from 'vue'
  import type { FlownodeData } from '../../types'
  import {
    formatCompactNumber,
    formatDurationMs,
    formatRate,
    getErrorLevel,
    WATERMARK_STYLES,
  } from '../../spec/watermarks'
  import SubModuleCard from '../module/SubModuleCard.vue'

  const props = withDefaults(
    defineProps<{
      data: FlownodeData
      mirrorRate: number | null
      isCluster?: boolean
      nodeCount?: number
    }>(),
    {
      isCluster: false,
      nodeCount: 0,
    }
  )

  defineEmits<{
    (e: 'select', moduleId: string): void
  }>()

  const manualExpanded = ref<boolean | null>(null)

  const isExpanded = computed(() => {
    if (manualExpanded.value !== null) return manualExpanded.value
    return (props.data.activeFlows ?? 0) > 0
  })

  const errLevel = computed(() => getErrorLevel(props.data.errorRate, 1))
</script>

<style scoped lang="less">
  @import '../../styles/shared.less';

  .flownode-arrows {
    display: flex;
    align-items: center;
    gap: 24px;
    padding: 2px 0 4px 200px;
    font-size: 10px;
    color: var(--gpt-text-secondary, #8b7ba8);
  }

  .arrow-write {
    color: var(--gpt-main-purple, #702fed);
  }

  .arrow-read {
    color: #008f88;
  }

  .arrow-val {
    font-weight: 600;
    color: var(--gpt-main-dark, #473460);
  }

  .flow-badge {
    font-size: 11px;
    font-weight: 600;
  }

  .collapse-btn {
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

  .flownode-grid {
    padding: 8px;
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 8px;
    background: rgba(250, 250, 250, 0.5);
  }
</style>
