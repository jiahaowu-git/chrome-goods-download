(() => {
  if (window.__chromeGoodsDownloadInjected) return;
  window.__chromeGoodsDownloadInjected = true;

  const MESSAGE_TYPES = {
    EXTRACT_PAGE_DATA: 'extractPageData'
  };

  const IMAGE_ATTRS = [
    'data-src',
    'data-lazyload-src',
    'data-ks-lazyload',
    'data-original',
    'data-original-src',
    'data-url',
    'src'
  ];

  const BLOCKED_URL_PARTS = [
    'g.alicdn.com/s.gif',
    'amos.aliyun',
    'log.aliyun',
    'blank.gif',
    'pixel'
  ];

  function detectPlatform() {
    const hostname = window.location.hostname.toLowerCase();
    if (hostname.includes('tmall')) return 'tmall';
    if (hostname.includes('taobao')) return 'taobao';
    return null;
  }

  function isDetailPage(platform) {
    const pathname = window.location.pathname;
    const search = window.location.search;
    const hostname = window.location.hostname.toLowerCase();
    const hasId = /[?&]id=\d+/.test(search);
    const isItemPath =
      pathname.includes('item.htm') ||
      pathname.includes('detail.htm') ||
      pathname.startsWith('/i/');

    if (platform === 'tmall') {
      return isItemPath || (hostname === 'detail.tmall.com' && hasId);
    }
    if (platform === 'taobao') {
      return isItemPath;
    }
    return false;
  }

  /**
   * Normalize image URL: add https: for protocol-less URLs and upgrade
   * Alibaba CDN links to https.
   */
  function normalizeImageUrl(url) {
    if (!url) return '';
    let out = String(url).trim();
    if (out.startsWith('//')) out = 'https:' + out;
    if (out.startsWith('http://') && /alicdn\.com|tbcdn\.cn|taobaocdn\.com/i.test(out)) {
      out = 'https://' + out.slice(7);
    }
    return out;
  }

  /**
   * Strip Taobao/Tmall thumbnail size suffixes so we download the original:
   * xxx.jpg_430x430q90.jpg -> xxx.jpg, xxx.jpg_.webp -> xxx.jpg
   */
  function upgradeImageUrl(url) {
    if (!url) return '';
    return String(url).replace(/(\.(?:jpe?g|png|webp|gif))_[^/?#]+(?=[?#]|$)/i, '$1');
  }

  function isValidImageUrl(url) {
    if (!url || typeof url !== 'string') return false;
    const lower = url.trim().toLowerCase();
    if (!/^(https?:)?\/\//.test(lower)) return false;
    if (lower.includes('data:image')) return false;
    if (/\.svg(\?|#|$)/.test(lower)) return false;
    if (lower.includes('/s.gif') || /\/1\.gif(\?|#|$)/.test(lower)) return false;
    for (const part of BLOCKED_URL_PARTS) {
      if (lower.includes(part)) return false;
    }
    return true;
  }

  /**
   * Pick the best (preferably non-placeholder, original-size) URL from an img.
   */
  function pickImageUrl(img) {
    if (!img || typeof img.getAttribute !== 'function') return '';
    for (const attr of IMAGE_ATTRS) {
      const raw = img.getAttribute(attr);
      if (!raw || !isValidImageUrl(raw)) continue;
      const url = normalizeImageUrl(upgradeImageUrl(raw.trim()));
      if (isValidImageUrl(url)) return url;
    }
    return '';
  }

  function getAccessibleDocuments() {
    const docs = [document];
    const iframes = document.querySelectorAll('iframe');
    for (const iframe of iframes) {
      try {
        const doc = iframe.contentDocument || (iframe.contentWindow && iframe.contentWindow.document);
        if (doc && doc !== document) docs.push(doc);
      } catch (e) {
        // Cross-origin iframe, cannot access
      }
    }
    return docs;
  }

  /**
   * Extract main product images (主图) from the page DOM.
   */
  function extractMainImages() {
    const images = [];

    document.querySelectorAll('img[class*="thumbnailPic"]').forEach((img) => {
      const url = pickImageUrl(img);
      if (url) images.push(url);
    });

    // Fallback: inline auctionImages data used by some Taobao page versions
    if (images.length === 0) {
      const scripts = document.scripts || [];
      for (const script of scripts) {
        const text = script.textContent || '';
        if (!text.includes('auctionImages')) continue;
        const match = text.match(/["']?auctionImages["']?\s*[:=]\s*(\[[^\]]*\])/);
        if (!match) continue;
        try {
          const list = JSON.parse(match[1]);
          if (Array.isArray(list)) {
            list.forEach((raw) => {
              if (isValidImageUrl(String(raw))) {
                images.push(normalizeImageUrl(upgradeImageUrl(String(raw))));
              }
            });
          }
        } catch (e) {
          // Ignore malformed inline data
        }
        if (images.length > 0) break;
      }
    }

    // Fallback: og:image meta tag
    if (images.length === 0) {
      const og = document.querySelector('meta[property="og:image"]');
      if (og && og.content && isValidImageUrl(og.content)) {
        images.push(normalizeImageUrl(upgradeImageUrl(og.content)));
      }
    }

    return [...new Set(images)];
  }

  /**
   * Extract detail/description images (详情图) from the main document and
   * all accessible iframes.
   */
  function extractDetailImages() {
    const images = [];
    const selector = 'img[class*="descV8-singleImage-image"], img[data-name="singleImage"]';
    const docs = getAccessibleDocuments();

    for (const doc of docs) {
      let nodes;
      try {
        nodes = doc.querySelectorAll(selector);
      } catch (e) {
        continue;
      }
      nodes.forEach((img) => {
        const url = pickImageUrl(img);
        if (url) images.push(url);
      });
    }

    return [...new Set(images)];
  }

  function cleanTitle(raw) {
    let title = String(raw || '').replace(/\s+/g, ' ').trim();
    const suffix = /\s*[-_|–—]\s*(?:淘宝网|天猫(?:Tmall(?:\.com)?)?|Tmall(?:\.com)?|Taobao(?:\.com)?|淘！我喜欢)\s*$/i;
    for (let i = 0; i < 3 && suffix.test(title); i++) {
      title = title.replace(suffix, '').trim();
    }
    return title;
  }

  function extractProductTitle() {
    const selectors = [
      '[class*="mainTitle"]',
      '[class*="ItemTitle"]'
    ];
    for (const selector of selectors) {
      const el = document.querySelector(selector);
      if (!el) continue;
      const title = cleanTitle(el.textContent || el.getAttribute('title') || '');
      if (title) return title;
    }

    const ogTitle = document.querySelector('meta[property="og:title"]');
    if (ogTitle && ogTitle.content) {
      const title = cleanTitle(ogTitle.content);
      if (title) return title;
    }

    const h1 = document.querySelector('h1');
    if (h1) {
      const title = cleanTitle(h1.textContent || '');
      if (title) return title;
    }

    return cleanTitle(document.title);
  }

  function waitForDomReady() {
    if (document.readyState !== 'loading') return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, 4000);
      document.addEventListener('DOMContentLoaded', () => {
        clearTimeout(timer);
        resolve();
      }, { once: true });
    });
  }

  async function extractPageData() {
    await waitForDomReady();
    await new Promise((resolve) => setTimeout(resolve, 120));

    return {
      platform: detectPlatform(),
      mainImages: extractMainImages(),
      detailImages: extractDetailImages(),
      productTitle: extractProductTitle(),
      pageTitle: cleanTitle(document.title),
      url: window.location.href,
      error: false
    };
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || message.type !== MESSAGE_TYPES.EXTRACT_PAGE_DATA) return false;

    const platform = detectPlatform();
    if (!platform) {
      sendResponse({
        status: 'error',
        reason: 'unsupportedPlatform',
        message: '请打开淘宝或天猫的商品详情页'
      });
      return false;
    }

    if (!isDetailPage(platform)) {
      sendResponse({
        status: 'error',
        reason: 'notDetailPage',
        message: '当前页面不是商品详情页，请进入具体商品后再试'
      });
      return false;
    }

    extractPageData()
      .then((data) => sendResponse({ status: 'ok', data }))
      .catch((err) => sendResponse({
        status: 'error',
        reason: 'extractFailed',
        message: '识别图片失败：' + (err && err.message ? err.message : '未知错误')
      }));

    return true;
  });
})();
