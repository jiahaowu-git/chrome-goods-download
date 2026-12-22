chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch((e) => {
    console.warn('[chrome-goods-download] setPanelBehavior failed:', e);
  });
});

function detectPlatform(url) {
  try {
    const hostname = new URL(url).hostname.toLowerCase();
    if (hostname.includes('tmall')) return 'tmall';
    if (hostname.includes('taobao')) return 'taobao';
  } catch (e) {
    // Invalid URL
  }
  return null;
}

async function resolveTabId(requestedTabId) {
  if (Number.isInteger(requestedTabId)) return requestedTabId;
  let tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tabs.length) {
    tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  }
  return tabs[0] && Number.isInteger(tabs[0].id) ? tabs[0].id : null;
}

async function extractWithInjectionFallback(tabId) {
  const message = { type: 'extractPageData' };
  try {
    return await chrome.tabs.sendMessage(tabId, message);
  } catch (firstError) {
    // The content script may be missing on tabs opened before install/reload.
    try {
      await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
    } catch (injectError) {
      throw firstError;
    }
    return chrome.tabs.sendMessage(tabId, message);
  }
}

async function getPageData(requestedTabId) {
  const tabId = await resolveTabId(requestedTabId);
  if (tabId === null) {
    return { status: 'error', reason: 'noTab', message: '未找到当前标签页' };
  }

  let tab;
  try {
    tab = await chrome.tabs.get(tabId);
  } catch (e) {
    return { status: 'error', reason: 'noTab', message: '当前标签页已关闭' };
  }

  const url = tab && tab.url ? tab.url : '';
  if (url && !detectPlatform(url)) {
    return { status: 'error', reason: 'unsupportedPlatform', message: '请打开淘宝或天猫的商品详情页' };
  }

  try {
    const response = await extractWithInjectionFallback(tabId);
    if (response && (response.status === 'ok' || response.status === 'error')) {
      return response;
    }
    return {
      status: 'error',
      reason: 'emptyResponse',
      message: '页面没有返回图片数据，请刷新商品页后重试'
    };
  } catch (e) {
    if (!detectPlatform(url)) {
      return { status: 'error', reason: 'unsupportedPlatform', message: '请打开淘宝或天猫的商品详情页' };
    }
    return {
      status: 'error',
      reason: 'notConnected',
      message: '无法连接页面脚本，请刷新商品页后重试'
    };
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || message.type !== 'getPageData') return false;

  getPageData(message.tabId)
    .then((response) => sendResponse(response))
    .catch((e) => sendResponse({
      status: 'error',
      reason: 'unknown',
      message: '读取页面失败：' + (e && e.message ? e.message : '未知错误')
    }));

  return true;
});

function notifyExtensionPages(message) {
  try {
    const result = chrome.runtime.sendMessage(message);
    if (result && typeof result.catch === 'function') result.catch(() => {});
  } catch (e) {
    // No extension page is listening (side panel closed)
  }
}

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.url) {
    notifyExtensionPages({ type: 'tabUpdated', tabId, urlChanged: true, status: changeInfo.status || '' });
  } else if (changeInfo.status === 'complete') {
    notifyExtensionPages({ type: 'tabUpdated', tabId, urlChanged: false, status: 'complete' });
  }
});

chrome.tabs.onActivated.addListener((activeInfo) => {
  notifyExtensionPages({ type: 'tabActivated', tabId: activeInfo.tabId });
});
