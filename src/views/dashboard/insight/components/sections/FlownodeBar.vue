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

    <div class="role-container flow-container">
      <div class="role-header flow-header">
        <div class="role-header__left flow-header__left">
          <span class="role-header__title">{{ $t('insight.section.flownode') }}</span>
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
        <SubModuleCard card-id="card-FL1" :flashing="flashingCardId === 'card-FL1'" @select="$emit('select', 'FL1')">
          <div class="flow-card-label">{{ $t('insight.card.fl1') }}</div>
          <div class="flow-val tabular">
            {{ formatCompactNumber(data.dirtyWindows) }}
            <span class="hero-unit">win</span>
          </div>
        </SubModuleCard>

        <SubModuleCard
          card-id="card-FL2"
          :level="data.level"
          :flashing="flashingCardId === 'card-FL2'"
          @select="$emit('select', 'FL2')"
        >
          <div class="flow-card-label">{{ $t('insight.card.fl2') }}</div>
          <div class="flow-val tabular" :style="{ color: WATERMARK_STYLES[data.level].text }">
            {{ formatDurationMs(data.batchQueryP99Ms) }}
          </div>
        </SubModuleCard>

        <SubModuleCard
          card-id="card-FL3"
          :level="errLevel"
          :flashing="flashingCardId === 'card-FL3'"
          @select="$emit('select', 'FL3')"
        >
          <div class="card-head flow-card-head">
            <span class="flow-card-label">{{ $t('insight.card.fl3') }}</span>
            <span class="flow-err tabular" :style="{ color: WATERMARK_STYLES[errLevel].text }">
              err {{ formatRate(data.errorRate, '') }}
            </span>
          </div>
          <div class="flow-val tabular">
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

  const props = defineProps<{
    data: FlownodeData
    mirrorRate: number | null
    flashingCardId?: string | null
  }>()

  defineEmits<{
    (e: 'select', moduleId: string): void
  }>()

  const manualExpanded = ref<boolean | null>(null)

  const isExpanded = computed(() => {
    if (props.flashingCardId && props.flashingCardId.startsWith('card-FL')) return true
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
    justify-content: space-around;
    gap: 10px;
    padding: 1px 6px 3px;
    font-size: 10px;
    color: var(--gpt-text-secondary, #8b7ba8);
    white-space: nowrap;
  }

  .flow-container {
    box-shadow: var(--gpt-shadow-sm);
  }

  .flow-header {
    padding: 5px 10px;
    flex-wrap: nowrap;
  }

  .flow-header__left {
    min-width: 0;
    overflow: hidden;
  }

  .flow-header .role-header__title {
    white-space: nowrap;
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
    font-size: 10.5px;
    font-weight: 600;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .collapse-btn {
    border: none;
    background: transparent;
    color: var(--gpt-main-purple, #702fed);
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
    flex-shrink: 0;
    white-space: nowrap;

    &:hover {
      text-decoration: underline;
    }
  }

  .flownode-grid {
    padding: 6px;
    display: grid;
    grid-template-columns: minmax(0, 0.9fr) minmax(0, 1fr) minmax(0, 1.28fr);
    gap: 6px;
    background: var(--gpt-bg-surface);
  }

  .flow-card-head {
    margin-bottom: 2px;
  }

  .flow-card-label {
    font-size: 10px;
    color: var(--gpt-text-secondary, #8b7ba8);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .flow-err {
    font-size: 10px;
    font-weight: 700;
    white-space: nowrap;
    flex-shrink: 0;
  }

  .flow-val {
    font-size: 13px;
    font-weight: 700;
    color: var(--gpt-main-dark, #473460);
    line-height: 1.3;
    margin-top: 2px;
    white-space: nowrap;
  }
</style>
