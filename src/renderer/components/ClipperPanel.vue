<template>
  <div class="mc-root">
    <div class="mc-actions">
      <button class="mc-btn" :disabled="busy" @click="clipCurrent">
        {{ busyAction === 'current' ? '剪藏中…' : '剪藏当前页' }}
      </button>
      <span class="mc-hint">{{ activeTabHint }}</span>
    </div>

    <div class="mc-url-row">
      <input
        v-model="urlInput"
        class="mc-input"
        type="text"
        placeholder="粘贴 URL 剪藏"
        spellcheck="false"
        @keyup.enter="clipUrl"
      />
      <button class="mc-btn" :disabled="busy || !urlInput.trim()" @click="clipUrl">
        {{ busyAction === 'url' ? '抓取中…' : '剪藏' }}
      </button>
    </div>

    <div v-if="status" class="mc-status" :class="statusType">{{ status }}</div>

    <div class="mc-section">最近剪藏</div>
    <div class="mc-list">
      <button
        v-for="clip in clips"
        :key="clip.file"
        class="mc-item"
        type="button"
        :title="clip.url || clip.file"
        @click="openClip(clip)"
      >
        <span class="mc-item-title">{{ clip.title }}</span>
        <span class="mc-item-time">{{ shortTime(clip.clippedAt) }}</span>
      </button>
      <div v-if="!clips.length" class="mc-empty">暂无剪藏</div>
    </div>

    <div class="mc-section">设置</div>
    <div class="mc-settings">
      <label class="mc-field">
        <span class="mc-field-label">保存目录</span>
        <input
          v-model="outputDir"
          class="mc-input"
          type="text"
          placeholder="默认 ~/.mir/clips"
          spellcheck="false"
          @change="saveSettings"
        />
      </label>
      <label class="mc-check">
        <input v-model="dispatchToMir" type="checkbox" @change="saveSettings" />
        <span>剪藏后投递 Mirai 后台分身</span>
      </label>
      <label class="mc-check">
        <input v-model="autoExtract" type="checkbox" @change="saveSettings" />
        <span>未选中文本时自动提取正文</span>
      </label>
    </div>
  </div>
</template>

<script>
import { ref, computed, onMounted, onUnmounted } from 'vue';
import { invoke, notify, getActiveBrowserTab } from '../api';

export default {
  name: 'ClipperPanel',
  setup() {

    const outputDir = ref('');
    const dispatchToMir = ref(true);
    const autoExtract = ref(true);
    const clips = ref([]);
    const urlInput = ref('');
    const status = ref('');
    const statusType = ref('info');
    const busyAction = ref('');
    const busy = computed(() => Boolean(busyAction.value));
    const activeTab = ref(null);

    const activeTabHint = computed(() => {
      const tab = activeTab.value;
      if (!tab) return '未检测到内置浏览器标签页';
      const label = tab.title || tab.url || '';
      return label.length > 42 ? `${label.slice(0, 41)}…` : label;
    });

    function setStatus(text, type = 'info') {
      status.value = text;
      statusType.value = type;
    }

    function shortTime(iso) {
      if (!iso) return '';
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return '';
      const pad = (n) => String(n).padStart(2, '0');
      return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    }

    function refreshActiveTab() {
      activeTab.value = getActiveBrowserTab();
    }

    async function refreshClips() {
      try {
        const data = await invoke('clipper:list');
        clips.value = data.clips || [];
      } catch (err) {
        setStatus(err.message || String(err), 'error');
      }
    }

    async function loadSettings() {
      try {
        const data = await invoke('clipper:settings');
        const s = data.settings || {};
        outputDir.value = s.outputDir || '';
        dispatchToMir.value = s.dispatchToMir !== false;
        autoExtract.value = s.autoExtractWhenNoSelection !== false;
      } catch (err) {
        setStatus(err.message || String(err), 'error');
      }
    }

    async function saveSettings() {
      try {
        await invoke('clipper:saveSettings', {
          outputDir: outputDir.value,
          dispatchToMir: dispatchToMir.value,
          autoExtractWhenNoSelection: autoExtract.value
        });
      } catch (err) {
        setStatus(err.message || String(err), 'error');
      }
    }

    async function clipCurrent() {
      if (busy.value) return;
      busyAction.value = 'current';
      setStatus('正在读取当前标签页…');
      try {
        const tab = getActiveBrowserTab();
        const data = await invoke('clipper:clipCurrent', tab ? { tabId: tab.tabId, url: tab.url } : {});
        const dispatchNote = data.dispatch?.dispatched ? '，已投递 Mirai 后台分身' : '';
        setStatus(`已剪藏：${data.clip?.title || data.file}${dispatchNote}`, 'success');
        if (!data.dispatch?.dispatched && data.dispatch?.error) {
          notify(`剪藏已保存，但投递 Mirai 失败：${data.dispatch.error}`, 'warning');
        }
        await refreshClips();
      } catch (err) {
        setStatus(err.message || String(err), 'error');
      } finally {
        busyAction.value = '';
      }
    }

    async function clipUrl() {
      const url = urlInput.value.trim();
      if (!url || busy.value) return;
      busyAction.value = 'url';
      setStatus('正在抓取页面…');
      try {
        const data = await invoke('clipper:clipUrl', { url });
        setStatus(`已剪藏：${data.clip?.title || data.file}`, 'success');
        urlInput.value = '';
        await refreshClips();
      } catch (err) {
        setStatus(err.message || String(err), 'error');
      } finally {
        busyAction.value = '';
      }
    }

    async function openClip(clip) {
      try {
        await invoke('clipper:openClip', clip.file);
      } catch (err) {
        setStatus(err.message || String(err), 'error');
      }
    }

    onMounted(async () => {
      refreshActiveTab();
      await Promise.all([loadSettings(), refreshClips()]);
    });

    onUnmounted(() => window.removeEventListener('focus', refreshActiveTab));
    window.addEventListener('focus', refreshActiveTab);

    return {
      outputDir,
      dispatchToMir,
      autoExtract,
      clips,
      urlInput,
      status,
      statusType,
      busy,
      busyAction,
      activeTab,
      activeTabHint,
      clipCurrent,
      clipUrl,
      openClip,
      saveSettings,
      shortTime
    };
  }
};
</script>
