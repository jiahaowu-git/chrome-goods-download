// ==========================================
// State
// ==========================================
let mainImages = [];
let detailImages = [];
let productTitle = '';
let pageTitle = '';
let activeTabId = null;
let isDownloading = false;
let requestSeq = 0;
let refreshTimer = null;
let pendingTabSync = false;
let modalOpen = false;
let modalCloseTimer = null;
let lastFocusedBeforeModal = null;
let toastTimer = null;

const IMAGE_FETCH_TIMEOUT_MS = 25000;
const IMAGE_LOAD_TIMEOUT_MS = 15000;
const DOWNLOAD_BATCH_SIZE = 4;
const JPEG_QUALITY = 0.92;

const ERROR_HINTS = {
  unsupportedPlatform: { text: '请打开淘宝或天猫的商品详情页', sub: '进入具体商品页面后点击「刷新图片」' },
  notDetailPage: { text: '当前页面不是商品详情页', sub: '请进入具体商品页面后再点击「刷新图片」' },
  notConnected: { text: '无法连接页面脚本', sub: '请刷新商品页后重试；若仍失败，可在扩展管理页重新加载扩展' },
  emptyResponse: { text: '页面没有返回图片数据', sub: '请刷新商品页后重试' },
  extractFailed: { text: '识别图片失败', sub: '请刷新商品页后重试' },
  noTab: { text: '未找到当前标签页', sub: '请切换到商品详情页所在的标签页' },
  unknown: { text: '读取页面失败', sub: '请刷新商品页或重新加载扩展后重试' }
};

const mainGrid = document.getElementById('main-grid');
const detailGrid = document.getElementById('detail-grid');
const statusBar = document.getElementById('status-bar');
const toastEl = document.getElementById('toast');
const downloadBtn = document.getElementById('download-btn');
const refreshBtn = document.getElementById('refresh-btn');
const modal = document.getElementById('modal');
const modalImage = document.getElementById('modal-image');
const modalBackdrop = document.getElementById('modal-backdrop');
const modalClose = document.getElementById('modal-close');

// ==========================================
// Status bar & toast
// ==========================================
function renderStatusBar(kind, text, subText) {
  if (!statusBar) return;
  if (!kind) {
    statusBar.hidden = true;
    statusBar.innerHTML = '';
    statusBar.className = 'status-bar';
    return;
  }
  statusBar.hidden = false;
  statusBar.className = 'status-bar' + (kind === 'error' ? ' error' : '');
  statusBar.innerHTML = '';

  const icon = document.createElement('span');
  const iconName = kind === 'error'
    ? 'material-symbols:error-outline'
    : kind === 'loading'
      ? 'material-symbols:progress-activity'
      : 'material-symbols:image-outline';
  icon.className = 'iconify' + (kind === 'loading' ? ' spin' : '');
  icon.dataset.icon = iconName;

  const wrap = document.createElement('div');
  wrap.className = 'status-text';
  const titleEl = document.createElement('div');
  titleEl.textContent = text || '';
  wrap.appendChild(titleEl);
  if (subText) {
    const subEl = document.createElement('div');
    subEl.className = 'status-sub';
    subEl.textContent = subText;
    wrap.appendChild(subEl);
  }

  statusBar.appendChild(icon);
  statusBar.appendChild(wrap);
}

function showToast(message, type) {
  if (!toastEl) return;
  toastEl.textContent = message;
  toastEl.className = 'toast visible' + (type ? ' ' + type : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastEl.className = 'toast' + (type ? ' ' + type : '');
  }, 4000);
}

// ==========================================
// Page data loading
// ==========================================
async function resolveActiveTabId() {
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tabs[0] && Number.isInteger(tabs[0].id)) return tabs[0].id;
  } catch (e) {
    // Fall through to next strategy
  }
  try {
    const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (tabs[0] && Number.isInteger(tabs[0].id)) return tabs[0].id;
  } catch (e) {
    // No tab available
  }
  return null;
}

function showLoading() {
  mainImages = [];
  detailImages = [];
  productTitle = '';
  pageTitle = '';
  renderSection('main', [], 'loading');
  renderSection('detail', [], 'loading');
  updateCounts();
  renderStatusBar('loading', '正在识别页面图片…', '正在读取主图与详情图，请稍候');
}

function showError(response) {
  mainImages = [];
  detailImages = [];
  productTitle = '';
  pageTitle = '';
  renderSection('main', [], 'error');
  renderSection('detail', [], 'error');
  updateCounts();

  const reason = response && response.reason;
  const hint = ERROR_HINTS[reason] || ERROR_HINTS.unknown;
  const title = (response && response.message) || hint.text;
  renderStatusBar('error', title, hint.sub);
}

function handlePageData(data) {
  if (!data || data.error) {
    showError({ reason: data && data.errorType, message: data && data.message });
    return;
  }

  mainImages = (data.mainImages || []).map((url, i) => ({
    id: 'main-' + i,
    url: url,
    checked: true
  }));
  detailImages = (data.detailImages || []).map((url, i) => ({
    id: 'detail-' + i,
    url: url,
    checked: true
  }));
  productTitle = data.productTitle || '';
  pageTitle = data.pageTitle || '';

  renderSection('main', mainImages);
  renderSection('detail', detailImages);
  updateCounts();
  renderStatusBar(null);

  if (mainImages.length + detailImages.length === 0) {
    showToast('没有识别到图片，可滚动商品详情后点击「刷新图片」重试', 'warn');
  }
}

async function requestPageData() {
  const seq = ++requestSeq;
  showLoading();

  if (activeTabId === null) {
    activeTabId = await resolveActiveTabId();
  }

  let response = null;
  try {
    response = await chrome.runtime.sendMessage({ type: 'getPageData', tabId: activeTabId });
  } catch (e) {
    response = { status: 'error', reason: 'notConnected', message: '扩展后台暂不可用，请稍后重试' };
  }

  if (seq !== requestSeq) return;

  if (response && response.status === 'ok' && response.data) {
    handlePageData(response.data);
    return;
  }
  showError(response);
}

function scheduleRefresh() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    if (isDownloading) return;
    requestPageData();
  }, 450);
}

// The side panel stays open across tab switches in Chrome, so always follow
// the tab that is currently active in this window.
async function syncActiveTab() {
  if (isDownloading) {
    pendingTabSync = true;
    return;
  }
  pendingTabSync = false;
  const newTabId = await resolveActiveTabId();
  if (newTabId === null || newTabId === activeTabId) return;
  activeTabId = newTabId;
  requestPageData();
}

// ==========================================
// Selection counting
// ==========================================
function updateCounts() {
  const mainChecked = mainImages.filter((img) => img.checked).length;
  const detailChecked = detailImages.filter((img) => img.checked).length;
  const totalSelected = mainChecked + detailChecked;
  const totalImages = mainImages.length + detailImages.length;

  document.getElementById('selected-count').textContent = totalSelected;
  document.getElementById('total-count').textContent = totalImages;
  document.getElementById('main-count-badge').textContent = '已选 ' + mainChecked + ' / ' + mainImages.length + ' 张';
  document.getElementById('detail-count-badge').textContent = '已选 ' + detailChecked + ' / ' + detailImages.length + ' 张';

  downloadBtn.disabled = isDownloading || totalSelected === 0;
}

function collectSelectedImages() {
  return [
    ...mainImages.filter((i) => i.checked).map((img) => ({ ...img, section: 'main' })),
    ...detailImages.filter((i) => i.checked).map((img) => ({ ...img, section: 'detail' }))
  ];
}

// ==========================================
// Collapsible sections
// ==========================================
let isMainSectionOpen = true;
let isDetailSectionOpen = true;

const mainSectionHeader = document.querySelector('[data-section="main"]');
const detailSectionHeader = document.querySelector('[data-section="detail"]');
const mainContent = document.getElementById('main-content');
const detailContent = document.getElementById('detail-content');

function toggleSection(section) {
  if (section === 'main') {
    isMainSectionOpen = !isMainSectionOpen;
    mainSectionHeader.setAttribute('aria-expanded', String(isMainSectionOpen));
    mainContent.classList.toggle('expanded', isMainSectionOpen);
    mainSectionHeader.querySelector('.chevron').classList.toggle('collapsed', !isMainSectionOpen);
  } else {
    isDetailSectionOpen = !isDetailSectionOpen;
    detailSectionHeader.setAttribute('aria-expanded', String(isDetailSectionOpen));
    detailContent.classList.toggle('expanded', isDetailSectionOpen);
    detailSectionHeader.querySelector('.chevron').classList.toggle('collapsed', !isDetailSectionOpen);
  }
}

function onSectionKeydown(section, event) {
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    toggleSection(section);
  }
}

mainSectionHeader.addEventListener('click', () => toggleSection('main'));
detailSectionHeader.addEventListener('click', () => toggleSection('detail'));
mainSectionHeader.addEventListener('keydown', (e) => onSectionKeydown('main', e));
detailSectionHeader.addEventListener('keydown', (e) => onSectionKeydown('detail', e));

// ==========================================
// Image grid rendering
// ==========================================
function createImageItem(image, section) {
  const item = document.createElement('div');
  item.className = 'image-item';
  item.dataset.id = image.id;
  item.setAttribute('role', 'button');
  item.setAttribute('tabindex', '0');
  item.setAttribute('aria-label', (section === 'main' ? '预览主图' : '预览详情图'));

  const img = document.createElement('img');
  img.src = image.url;
  img.alt = section === 'main' ? '商品主图' : '商品详情图';
  img.loading = 'lazy';
  img.onerror = function () {
    this.onerror = null;
    this.src = 'data:image/svg+xml,<svg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 100 100%22><rect fill=%22%232a2a2a%22 width=%22100%22 height=%22100%22/><text x=%2250%22 y=%2250%22 text-anchor=%22middle%22 dy=%22.3em%22 fill=%22%23666%22 font-size=%2212%22>加载失败</text></svg>';
  };

  const checkbox = document.createElement('button');
  checkbox.type = 'button';
  checkbox.className = 'checkbox' + (image.checked ? ' checked' : '');
  checkbox.dataset.id = image.id;
  checkbox.setAttribute('role', 'checkbox');
  checkbox.setAttribute('aria-checked', String(image.checked));
  checkbox.setAttribute('aria-label', '选择该图片');
  checkbox.innerHTML = '<span class="iconify iconify-check" data-icon="material-symbols:check"></span>';

  checkbox.addEventListener('click', (e) => {
    e.stopPropagation();
    image.checked = !image.checked;
    checkbox.classList.toggle('checked', image.checked);
    checkbox.setAttribute('aria-checked', String(image.checked));
    updateCounts();
  });

  item.addEventListener('click', (e) => {
    if (e.target.closest('.checkbox')) return;
    openModal(image.url);
  });

  item.addEventListener('keydown', (e) => {
    if (e.target.closest('.checkbox')) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      openModal(image.url);
    }
  });

  item.appendChild(img);
  item.appendChild(checkbox);
  return item;
}

function renderSection(section, images, state) {
  const grid = section === 'main' ? mainGrid : detailGrid;
  grid.innerHTML = '';

  if (images.length === 0) {
    const box = document.createElement('div');
    if (state === 'loading') {
      box.className = 'empty-state';
      box.innerHTML = '<span class="iconify spin" data-icon="material-symbols:progress-activity"></span><span>正在识别图片…</span>';
    } else if (state === 'error') {
      box.className = 'empty-state error';
      box.innerHTML = '<span class="iconify" data-icon="material-symbols:image-not-supported"></span><span>暂无可下载的图片</span>';
    } else {
      box.className = 'empty-state';
      box.innerHTML = '<span class="iconify" data-icon="material-symbols:image-outline"></span><span>暂无图片</span>';
    }
    grid.appendChild(box);
    return;
  }

  images.forEach((image) => {
    grid.appendChild(createImageItem(image, section));
  });
}

// ==========================================
// Modal
// ==========================================
function openModal(imageUrl) {
  clearTimeout(modalCloseTimer);
  lastFocusedBeforeModal = document.activeElement;
  modalOpen = true;
  modalImage.src = imageUrl;
  modal.style.display = 'flex';
  modal.setAttribute('aria-hidden', 'false');
  modal.offsetHeight; // Force reflow for animation
  modal.classList.remove('hidden');
  modal.classList.add('visible');
  modalClose.focus();
}

function closeModal() {
  if (!modalOpen) return;
  modalOpen = false;
  modal.classList.remove('visible');
  modal.classList.add('hidden');
  modal.setAttribute('aria-hidden', 'true');
  modalCloseTimer = setTimeout(() => {
    modal.style.display = 'none';
    modalImage.src = '';
  }, 150);
  if (lastFocusedBeforeModal && typeof lastFocusedBeforeModal.focus === 'function') {
    lastFocusedBeforeModal.focus();
  }
  lastFocusedBeforeModal = null;
}

modalClose.addEventListener('click', closeModal);
modalBackdrop.addEventListener('click', closeModal);

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && modalOpen) {
    closeModal();
  }
});

// ==========================================
// Download helpers
// ==========================================
function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const timer = setTimeout(() => {
      img.onload = null;
      img.onerror = null;
      reject(new Error('图片解码超时'));
    }, IMAGE_LOAD_TIMEOUT_MS);
    img.onload = () => {
      clearTimeout(timer);
      resolve(img);
    };
    img.onerror = () => {
      clearTimeout(timer);
      reject(new Error('图片加载失败'));
    };
    img.src = src;
  });
}

async function fetchImageAsJpgBlob(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), IMAGE_FETCH_TIMEOUT_MS);
  let arrayBuffer;
  try {
    const response = await fetch(url, {
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal: controller.signal
    });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    arrayBuffer = await response.arrayBuffer();
  } catch (e) {
    if (e && e.name === 'AbortError') throw new Error('请求超时');
    throw e;
  } finally {
    clearTimeout(timer);
  }

  const objectUrl = URL.createObjectURL(new Blob([arrayBuffer]));
  try {
    const img = await loadImage(objectUrl);
    const width = img.naturalWidth || img.width;
    const height = img.naturalHeight || img.height;
    if (!width || !height) throw new Error('图片尺寸无效');

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('无法创建画布');
    // Fill white first so transparent PNGs do not turn black in JPEG
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);

    return await new Promise((resolve, reject) => {
      canvas.toBlob((jpgBlob) => {
        if (jpgBlob) resolve(jpgBlob);
        else reject(new Error('JPG 转换失败'));
      }, 'image/jpeg', JPEG_QUALITY);
    });
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function sanitizeFilename(name) {
  let result = String(name || '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .trim()
    .slice(0, 120)
    .replace(/[.\s]+$/g, '');
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(result)) {
    result = '_' + result;
  }
  return result;
}

function setDownloadingUI(active, text) {
  const label = downloadBtn.querySelector('.btn-label');
  if (label) label.textContent = text || (active ? '处理中…' : '一键下载');
  downloadBtn.classList.toggle('is-busy', active);
  refreshBtn.disabled = active;
  if (active) downloadBtn.disabled = true;
  else updateCounts();
}

function setProgressLabel(text) {
  const label = downloadBtn.querySelector('.btn-label');
  if (label) label.textContent = text;
}

async function downloadSelectedImages() {
  if (isDownloading) return;
  const selected = collectSelectedImages();
  if (selected.length === 0) return;

  isDownloading = true;
  setDownloadingUI(true, '处理中 0/' + selected.length);

  const zip = new JSZip();
  const failed = [];
  const counters = { main: 0, detail: 0 };
  let done = 0;
  const total = selected.length;

  try {
    for (let i = 0; i < selected.length; i += DOWNLOAD_BATCH_SIZE) {
      const batch = selected.slice(i, i + DOWNLOAD_BATCH_SIZE);
      const results = await Promise.allSettled(batch.map((item) => fetchImageAsJpgBlob(item.url)));

      results.forEach((result, idx) => {
        const item = batch[idx];
        done += 1;
        if (result.status === 'fulfilled') {
          counters[item.section] += 1;
          const folder = item.section === 'main' ? '主图' : '详情图';
          const fileName = String(counters[item.section]).padStart(3, '0') + '.jpg';
          zip.folder(folder).file(fileName, result.value);
        } else {
          const reason = result.reason && result.reason.message ? result.reason.message : '下载失败';
          failed.push({ url: item.url, reason: reason });
        }
      });

      setProgressLabel('处理中 ' + done + '/' + total);
    }

    const successCount = counters.main + counters.detail;
    if (successCount === 0) {
      showToast('全部图片下载失败，请检查网络或刷新商品页后重试', 'error');
      return;
    }

    setProgressLabel('正在打包…');
    const zipBlob = await zip.generateAsync({ type: 'blob' });
    const zipName = sanitizeFilename(productTitle) || sanitizeFilename(pageTitle) || '商品图片';
    saveAs(zipBlob, zipName + '.zip');

    if (failed.length > 0) {
      showToast('已下载 ' + successCount + ' 张，失败 ' + failed.length + ' 张已跳过', 'warn');
    } else {
      showToast('已打包下载 ' + successCount + ' 张图片', 'success');
    }
  } catch (err) {
    console.warn('[sidepanel] Download failed:', err);
    showToast('打包或保存失败：' + (err && err.message ? err.message : '未知错误'), 'error');
  } finally {
    isDownloading = false;
    setDownloadingUI(false);
    if (pendingTabSync) syncActiveTab();
  }
}

// ==========================================
// Wiring
// ==========================================
downloadBtn.addEventListener('click', () => {
  if (isDownloading) return;
  downloadSelectedImages();
});

refreshBtn.addEventListener('click', () => {
  if (isDownloading) return;
  requestPageData();
});

// Auto refresh when the active tab finishes navigating/reloading
chrome.runtime.onMessage.addListener((message) => {
  if (!message) return false;
  if (message.type === 'tabActivated') {
    syncActiveTab();
    return false;
  }
  if (message.type === 'tabUpdated' && activeTabId !== null && message.tabId === activeTabId) {
    if (message.status === 'complete' || message.urlChanged) {
      scheduleRefresh();
    }
  }
  return false;
});

async function init() {
  activeTabId = await resolveActiveTabId();
  await requestPageData();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init, { once: true });
} else {
  init();
}
