<template>
  <div class="compactor-wrap">
    <div class="compactor-arrows">
      <span> <strong class="arrow-write">⇄</strong> Offloaded Compaction (D8 ↔ Remote Pool) </span>
    </div>

    <div class="role-container">
      <div class="role-header">
        <div class="role-header__left">
          <span class="role-header__title">{{ $t('insight.card.remoteCompactor') }}</span>
          <span class="role-badge">Offloaded</span>
        </div>
        <div class="role-header__status">
          <span class="health-dot" :style="{ background: WATERMARK_STYLES[data.level].bar }" />
          <span class="health-label" :style="{ color: WATERMARK_STYLES[data.level].text }">
            {{ $t(`insight.watermark.${data.level}`) }}
          </span>
        </div>
      </div>

      <div class="compactor-body">
        <SubModuleCard
          card-id="card-remote_compactor"
          :level="data.level"
          :flashing="flashingCardId === 'card-remote_compactor'"
          @select="$emit('select', 'remote_compactor')"
        >
          <div class="compactor-grid tabular">
            <div>
              <div class="kv-row" style="margin-bottom: 3px">
                <span class="kv-k">Jobs / Slots</span>
                <span class="kv-v kv-v--bold" :style="{ color: WATERMARK_STYLES[data.level].text }">
                  {{ data.runningJobs ?? '—' }} / {{ data.maxJobs ?? '—' }}
                  <template v-if="data.utilizationPct !== null">
                    ({{ formatPercent(data.utilizationPct, 0) }})
                  </template>
                </span>
              </div>
              <WatermarkBar :percent="data.utilizationPct" :level="data.level" :height="6" />
            </div>

            <div class="kv-col">
              <span class="kv-k">Queued</span>
              <span
                class="mid-num"
                :style="{ color: (data.queuedJobs ?? 0) > 0 ? WATERMARK_STYLES[Math.max(3, data.level) as WatermarkLevel].text : WATERMARK_STYLES[2].text }"
              >
                {{ formatCompactNumber(data.queuedJobs) }}
              </span>
            </div>

            <div class="kv-col">
              <span class="kv-k">L0 Rewrite</span>
              <span class="mid-num">{{ formatBytesPerSec(data.l0InputBytesRate) }}</span>
            </div>
          </div>
        </SubModuleCard>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
  import type { RemoteCompactorData, WatermarkLevel } from '../../types'
  import { formatBytesPerSec, formatCompactNumber, formatPercent, WATERMARK_STYLES } from '../../spec/watermarks'
  import SubModuleCard from '../module/SubModuleCard.vue'
  import WatermarkBar from '../primitives/WatermarkBar.vue'

  defineProps<{
    data: RemoteCompactorData
    flashingCardId: string | null
  }>()

  defineEmits<{
    (e: 'select', moduleId: string): void
  }>()
</script>

<style scoped lang="less">
  @import '../../styles/shared.less';

  .compactor-arrows {
    display: flex;
    align-items: center;
    padding: 2px 0 4px 24px;
    font-size: 10px;
    color: var(--gpt-text-secondary, #8b7ba8);
  }

  .arrow-write {
    color: var(--gpt-main-purple, #702fed);
  }

  .compactor-body {
    padding: 8px;
    background: rgba(250, 250, 250, 0.5);
  }

  .compactor-grid {
    display: grid;
    grid-template-columns: 1.5fr 0.7fr 1fr;
    align-items: center;
    gap: 12px;
  }

  .kv-col {
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
</style>
