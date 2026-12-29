<template>
  <div class="role-container">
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
        :flashing="flashingCardId === 'card-storage-sst'"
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
        :flashing="flashingCardId === 'card-storage-wcache'"
        @select="$emit('select', 'storage_wcache')"
      >
        <div class="card-head storage-cache-head">
          <span class="card-title storage-cache-title">{{ $t('insight.storage.localWriteCache') }}</span>
          <span class="card-metric tabular" :style="{ color: writeCacheBadgeColor }">
            {{ writeCacheBadgeText }}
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
            <template v-if="isLocalFsDisabled">
              <div class="cyl-title cyl-title--muted">{{ $t('insight.storage.localFsDisabled') }}</div>
              <div class="cyl-sub">{{ $t('insight.storage.objectStoreOnly') }}</div>
            </template>
            <template v-else>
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
            </template>
          </div>
        </div>
      </SubModuleCard>
    </div>
  </div>
</template>

<script setup lang="ts">
  import { computed } from 'vue'
  import { useI18n } from 'vue-i18n'
  import type { StorageData } from '../../types'
  import { formatBytes, formatCompactNumber, WATERMARK_STYLES } from '../../spec/watermarks'
  import SubModuleCard from '../module/SubModuleCard.vue'
  import StorageCylinder from '../primitives/StorageCylinder.vue'
  import WatermarkBar from '../primitives/WatermarkBar.vue'

  const props = defineProps<{
    data: StorageData
    flashingCardId?: string | null
  }>()

  defineEmits<{
    (e: 'select', moduleId: string): void
  }>()

  const { t } = useI18n()

  const isObjectStore = computed(() => ['s3', 'oss', 'gcs', 'azblob'].includes(props.data.scheme))
  const isLocalFsDisabled = computed(
    () =>
      !isObjectStore.value &&
      props.data.scheme === 'fs' &&
      (props.data.writeCacheBytes === null || props.data.writeCacheBytes <= 0)
  )

  const writeCacheBadgeText = computed(() => {
    if (props.data.writeCachePct !== null) {
      if (props.data.writeCachePct > 0 && props.data.writeCachePct < 1) return '<1%'
      return `${props.data.writeCachePct.toFixed(0)}%`
    }
    if (props.data.writeCacheBytes && props.data.writeCacheBytes > 0) {
      return t('insight.lbl.absolute')
    }
    if (isLocalFsDisabled.value) {
      return t('insight.storage.writeCacheOff')
    }
    return '—'
  })

  const writeCacheBadgeColor = computed(() => {
    if (props.data.writeCachePct !== null) {
      return WATERMARK_STYLES[props.data.writeCacheLevel].text
    }
    if (isLocalFsDisabled.value) {
      return '#8b7ba8'
    }
    return '#702fed'
  })
</script>

<style scoped lang="less">
  @import '../../styles/shared.less';

  .storage-backend-pill {
    font-size: 9.5px;
    font-weight: 600;
    padding: 1px 6px;
    border-radius: var(--gpt-radius-sm);
    background: var(--gpt-table-head-bg);
    color: var(--gpt-text-secondary);

    &.is-object {
      background: var(--gpt-nav-active-bg);
      color: var(--gpt-main-purple);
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

  .storage-cache-head {
    flex-wrap: wrap;
    row-gap: 2px;
  }

  .storage-cache-title {
    white-space: normal;
    overflow: visible;
    text-overflow: unset;
    line-height: 1.2;
  }

  .cyl-info {
    min-width: 0;
    font-size: 11px;
  }

  .cyl-title {
    font-weight: 700;
    color: var(--gpt-main-dark, #473460);
    white-space: normal;
    line-height: 1.25;

    &--muted {
      font-weight: 600;
      color: var(--gpt-text-secondary, #8b7ba8);
      white-space: normal;
      line-height: 1.3;
    }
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
