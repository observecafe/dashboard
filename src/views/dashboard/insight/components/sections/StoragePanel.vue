<template>
  <div class="role-container role-container--dark-top">
    <div class="role-header">
      <div class="role-header__left">
        <span class="role-header__title">{{ $t('insight.section.storage') }}</span>
        <span v-if="data.backendLabel" class="storage-backend-pill" :class="{ 'is-object': isObjectStore }">
          {{ data.backendLabel }}
        </span>
      </div>
      <span
        class="storage-total tabular"
        :style="{ color: data.quotaLevel >= 3 ? WATERMARK_STYLES[data.quotaLevel].text : undefined }"
      >
        {{ formatBytes(data.totalDiskBytes) }}
      </span>
    </div>

    <div class="role-body role-body--stack">
      <!-- Data Composition Cylinders (Elastic share by default; Watermark bar if soft quota set) -->
      <SubModuleCard
        card-id="card-storage-sst"
        class="storage-card storage-card--comp"
        :level="data.quotaLevel"
        @select="$emit('select', 'storage')"
      >
        <div>
          <div class="card-head">
            <span class="card-title">{{ $t('insight.storage.composition') }}</span>
            <span class="title-sub">
              {{
                data.quotaBytes
                  ? $t('insight.storage.quota')
                  : isObjectStore
                  ? $t('insight.storage.elastic')
                  : $t('insight.storage.shareHint')
              }}
            </span>
          </div>

          <div v-if="data.quotaBytes" class="quota-box tabular">
            <div class="kv-row" style="margin-bottom: 2px">
              <span class="kv-k">{{ formatBytes(data.totalDiskBytes) }} / {{ formatBytes(data.quotaBytes) }}</span>
              <span class="kv-v kv-v--bold" :style="{ color: WATERMARK_STYLES[data.quotaLevel].text }">
                {{ data.quotaPct !== null ? `${data.quotaPct.toFixed(1)}%` : '—' }}
              </span>
            </div>
            <WatermarkBar :percent="data.quotaPct" :level="data.quotaLevel" :height="5" />
          </div>
        </div>

        <div class="cyl-group">
          <div class="cyl-row">
            <StorageCylinder :percent="data.sstSharePct" mode="purple" :width="40" :height="62" />
            <div class="cyl-info tabular">
              <div class="cyl-title">Parquet SST</div>
              <div class="cyl-primary">
                {{ formatBytes(data.sstBytes) }}
                <span v-if="data.sstSharePct !== null">({{ data.sstSharePct.toFixed(0) }}%)</span>
              </div>
              <div class="cyl-sub">{{ $t('insight.storage.sstFiles') }}: {{ formatCompactNumber(data.sstNum) }}</div>
              <div v-if="data.l0SstFiles !== null || data.l1SstFiles !== null" class="cyl-sub">
                L0 {{ formatCompactNumber(data.l0SstFiles ?? 0) }} · L1 {{ formatCompactNumber(data.l1SstFiles ?? 0) }}
              </div>
            </div>
          </div>

          <div class="cyl-row cyl-row--divider">
            <StorageCylinder :percent="data.indexSharePct" mode="purple" :width="40" :height="50" />
            <div class="cyl-info tabular">
              <div class="cyl-title">{{ $t('insight.lbl.indexStorage') }}</div>
              <div class="cyl-primary">
                {{ formatBytes(data.indexBytes) }}
                <span v-if="data.indexSharePct !== null">({{ data.indexSharePct.toFixed(0) }}%)</span>
              </div>
            </div>
          </div>
        </div>

        <div class="stack-xs kv-row--divider tabular">
          <div class="kv-row">
            <span class="kv-k">Manifest</span>
            <span class="kv-v">{{ formatBytes(data.manifestBytes) }}</span>
          </div>
          <div class="kv-row">
            <span class="kv-k">Memtable</span>
            <span class="kv-v">{{ formatBytes(data.memtableBytes) }}</span>
          </div>
        </div>
      </SubModuleCard>

      <!-- Local Write Cache Cylinder (Bounded -> Green/Yellow/Orange/Red Watermark) -->
      <SubModuleCard
        card-id="card-storage-wcache"
        class="storage-card storage-card--cache"
        :level="data.writeCacheLevel"
        @select="$emit('select', 'D11')"
      >
        <div class="card-head">
          <span class="card-title">{{ $t('insight.storage.localWriteCache') }}</span>
          <span
            class="card-metric tabular"
            :style="{ color: data.writeCachePct !== null ? WATERMARK_STYLES[data.writeCacheLevel].text : '#702fed' }"
          >
            {{
              data.writeCachePct !== null
                ? `${data.writeCachePct.toFixed(0)}%`
                : data.writeCacheBytes && data.writeCacheBytes > 0
                ? $t('insight.lbl.absolute')
                : '—'
            }}
          </span>
        </div>
        <div class="cyl-row cyl-row--center">
          <StorageCylinder
            :percent="data.writeCachePct ?? (data.writeCacheBytes && data.writeCacheBytes > 0 ? 22 : null)"
            :mode="data.writeCachePct !== null ? 'watermark' : 'purple'"
            :level="data.writeCacheLevel"
            :width="40"
            :height="60"
          />
          <div class="cyl-info tabular">
            <div class="cyl-title">
              {{
                data.writeCacheLimitBytes
                  ? `${formatBytes(data.writeCacheBytes)} / ${formatBytes(data.writeCacheLimitBytes)}`
                  : formatBytes(data.writeCacheBytes)
              }}
            </div>
            <div class="cyl-sub">{{ $t('insight.storage.diskWatermark') }}</div>
            <div class="cyl-status" :style="{ color: WATERMARK_STYLES[data.writeCacheLevel].text }">
              {{ $t(`insight.watermark.${data.writeCacheLevel}`) }}
            </div>
          </div>
        </div>
      </SubModuleCard>
    </div>
  </div>
</template>

<script setup lang="ts">
  import { computed } from 'vue'
  import type { StorageData } from '../../types'
  import { formatBytes, formatCompactNumber, WATERMARK_STYLES } from '../../spec/watermarks'
  import SubModuleCard from '../module/SubModuleCard.vue'
  import StorageCylinder from '../primitives/StorageCylinder.vue'
  import WatermarkBar from '../primitives/WatermarkBar.vue'

  const props = defineProps<{
    data: StorageData
  }>()

  defineEmits<{
    (e: 'select', moduleId: string): void
  }>()

  const isObjectStore = computed(() => ['s3', 'oss', 'gcs', 'azblob'].includes(props.data.scheme))
</script>

<style scoped lang="less">
  @import '../../styles/shared.less';

  .storage-backend-pill {
    font-size: 9px;
    font-weight: 700;
    padding: 1px 5px;
    border-radius: 4px;
    background: #f0edf5;
    color: var(--gpt-brand-700, #5a4a70);

    &.is-object {
      background: #efe6ff;
      color: var(--gpt-main-purple, #702fed);
      border: 1px solid rgba(112, 47, 237, 0.25);
    }
  }

  .quota-box {
    margin-bottom: 6px;
    padding-bottom: 6px;
    border-bottom: 1px solid rgba(71, 52, 96, 0.08);
  }

  .storage-total {
    font-size: 11px;
    font-weight: 700;
    color: var(--gpt-main-purple, #702fed);
  }

  .storage-card {
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    gap: 8px;

    &--comp {
      flex: 1.85;
    }

    &--cache {
      flex: 1;
    }
  }

  .cyl-group {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .cyl-row {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 4px 0;

    &--divider {
      border-top: 1px solid rgba(71, 52, 96, 0.08);
      padding-top: 10px;
    }

    &--center {
      flex: 1;
    }
  }

  .cyl-info {
    min-width: 0;
    font-size: 11px;
  }

  .cyl-title {
    font-weight: 700;
    color: var(--gpt-main-dark, #473460);
    white-space: nowrap;
  }

  .cyl-primary {
    font-weight: 700;
    color: var(--gpt-main-purple, #702fed);
    margin-top: 2px;
    white-space: nowrap;
  }

  .cyl-sub {
    color: var(--gpt-text-secondary, #8b7ba8);
    margin-top: 2px;
  }

  .cyl-status {
    font-weight: 600;
    margin-top: 2px;
  }
</style>
