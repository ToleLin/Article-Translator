/* PaperLens — background service worker
 * 職責：1) 注入 content script  2) 代理需要跨網域的翻譯請求  3) 內建 AI 的 worker 側入口
 */
import './shared/defaults.js';
import './shared/localai.js';
import './shared/remote-engines.js';
import './shared/update.js';

const CONTENT_JS = [
  'shared/defaults.js',
  'shared/localai.js',
  'shared/translator.js',
  'content/core.js',
  'content/direction.js',
  'content/split.js',
  'content/translate.js',
  'content/annotate.js',
  'content/overlay.js',
  'content/geminikey.js',
  'content/textstyle.js',
  'content/lookup.js',
  'content/askai.js',
  'content/export.js',
  'content/boot.js'
];

/* ════════════════════════════════════════════════════════════
   注入
   ════════════════════════════════════════════════════════════ */

async function ensureInjected(tabId) {
  let loaded = false;
  try {
    const [r] = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => !!globalThis.__PL_LOADED
    });
    loaded = !!(r && r.result);
  } catch (e) {
    throw new Error('這個分頁不能注入腳本（chrome://、擴充功能商店、PDF 檢視器等頁面受保護）。');
  }
  if (loaded) return true;

  await chrome.scripting.insertCSS({ target: { tabId }, files: ['content/pl.css'] });
  await chrome.scripting.executeScript({ target: { tabId }, files: CONTENT_JS });
  return false;
}

async function activeTabId() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) throw new Error('找不到作用中的分頁');
  return tab.id;
}

/* ════════════════════════════════════════════════════════════
   PDF：Chrome 內建的 PDF 檢視器是外掛程式，content script 進不去，
   也讀不到裡面的文字。所以 PDF 一律改用我們自己的 pdf.js 檢視器。
   ════════════════════════════════════════════════════════════ */

const VIEWER = chrome.runtime.getURL('pdf/pdfview.html');

function looksLikePdf(url) {
  if (!url) return false;
  if (url.startsWith(VIEWER)) return false;
  try {
    const u = new URL(url);
    if (!/^(https?|file):$/.test(u.protocol)) return false;
    return /\.pdf$/i.test(u.pathname);
  } catch (e) {
    return false;
  }
}

function viewerUrlFor(url) {
  return VIEWER + '?file=' + encodeURIComponent(url);
}

async function openInViewer(tabId, url, newTab) {
  const target = viewerUrlFor(url);
  if (newTab) {
    const t = await chrome.tabs.create({ url: target });
    return { tabId: t.id, pdf: true };
  }
  await chrome.tabs.update(tabId, { url: target });
  return { tabId, pdf: true };
}

/* ════════════════════════════════════════════════════════════
   遠端翻譯引擎（都在 background 呼叫，避開網頁的 CORS 限制）
   ════════════════════════════════════════════════════════════ */

/* ---- 分派 + 自動備援、AI 解釋：實作在 shared/remote-engines.js（桌面版也用同一份） ---- */

async function remoteTranslate(msg) {
  return PLRemote.translate(msg, msg.settings || await PL_loadSettings());
}

async function remoteExplain(text, context, settings) {
  return PLRemote.explain(text, context, settings || await PL_loadSettings());
}

/* ---- 圖片轉 data URL（匯出 PDF 時內嵌，避免防盜連導致列印缺圖） ---- */

async function fetchImageAsDataUrl(url) {
  const res = await fetch(url, { credentials: 'omit' });
  if (!res.ok) throw new Error('圖片 ' + res.status);
  const blob = await res.blob();
  if (blob.size > 6 * 1024 * 1024) throw new Error('圖片過大');
  return await new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(fr.result);
    fr.onerror = () => reject(new Error('圖片讀取失敗'));
    fr.readAsDataURL(blob);
  });
}

/* ════════════════════════════════════════════════════════════
   訊息路由
   ════════════════════════════════════════════════════════════ */

const handlers = {
  async 'ai.probe'(msg) {
    const s = await PL_loadSettings();
    return PLLocalAI.probe(
      msg.sourceLang && msg.sourceLang !== 'auto' ? msg.sourceLang : 'en',
      msg.targetCode || PL_mapLang('chrome', msg.targetLang || s.targetLang)
    );
  },

  async 'ai.translate'(msg) {
    const s = await PL_loadSettings();
    const src = msg.sourceLang && msg.sourceLang !== 'auto' ? PL_mapLang('chrome', msg.sourceLang) : 'en';
    const tgt = msg.targetCode || PL_mapLang('chrome', msg.targetLang || s.targetLang);
    const result = await PLLocalAI.translateMany(msg.texts, src, tgt, { concurrency: 3, chunk: 350 });
    return { engine: 'chrome', result };
  },

  async 'ai.warm'(msg) {
    const s = await PL_loadSettings();
    const src = msg.sourceLang && msg.sourceLang !== 'auto' ? PL_mapLang('chrome', msg.sourceLang) : 'en';
    const tgt = msg.targetCode || PL_mapLang('chrome', msg.targetLang || s.targetLang);
    await PLLocalAI.getTranslator(src, tgt);
    return { ready: true };
  },

  async 'ai.detect'(msg) {
    return { lang: await PLLocalAI.detect(msg.text || '') };
  },

  async 'ai.explain'(msg) {
    const s = await PL_loadSettings();

    // 有 Gemini／Claude 金鑰就直接請它用目標語言回答，品質最好
    const ai = PLRemote.aiProvider(s);
    if (ai) {
      try { return { text: await remoteExplain(msg.text, msg.context, s), via: ai }; }
      catch (e) { /* 掉到內建模型 */ }
    }

    if (PLLocalAI.hasLanguageModel()) {
      // Gemini Nano 只能輸出 de/en/es/fr/ja，所以先讓它寫英文，再交給翻譯引擎轉成目標語言
      const en = await PLLocalAI.explain(msg.text, msg.context);
      const target = msg.targetLang || s.targetLang;
      if (/^en/i.test(target)) return { text: en, via: 'chrome' };

      try {
        const lines = en.split(/\r?\n/).filter((x) => x.trim());
        const r = await remoteTranslate({ texts: lines, sourceLang: 'en', targetLang: target, settings: s });
        const zh = (r.result || []).filter(Boolean).join('\n');
        if (zh) return { text: zh, via: 'chrome+' + r.engine };
      } catch (e) { /* 翻不動就給英文原文 */ }

      return { text: en + '\n\n（Chrome 內建模型只能輸出英文，而目前所有翻譯引擎都不通，所以這裡先給英文。）', via: 'chrome' };
    }

    return { text: await remoteExplain(msg.text, msg.context, s), via: ai || 'gemini' };
  },

  async 'translate.remote'(msg) {
    return remoteTranslate(msg);
  },

  // 「✦ AI 金鑰」視窗的「測試金鑰」：金鑰還沒儲存，所以直接帶在訊息裡
  async 'gemini.test'(msg) {
    const s = await PL_loadSettings();
    if (!msg.key) throw new Error('請先貼上金鑰');
    return PLRemote.geminiTest(msg.key, msg.model, PL_mapLang('gemini', msg.targetLang || s.targetLang));
  },

  async 'claude.test'(msg) {
    const s = await PL_loadSettings();
    if (!msg.key) throw new Error('請先貼上金鑰');
    return PLRemote.claudeTest(msg.key, msg.model, PL_mapLang('claude', msg.targetLang || s.targetLang));
  },

  async 'settings.get'() {
    return PL_loadSettings();
  },

  async 'settings.set'(msg) {
    return PL_saveSettings(msg.patch || {});
  },

  async 'image.inline'(msg) {
    const out = {};
    const urls = (msg.urls || []).slice(0, 200);
    await Promise.all(urls.map(async (u) => {
      try { out[u] = await fetchImageAsDataUrl(u); }
      catch (e) { out[u] = null; }
    }));
    return out;
  },

  async 'export.open'(msg) {
    await chrome.storage.session.set({ exportPayload: msg.payload });
    const tab = await chrome.tabs.create({ url: chrome.runtime.getURL('export/export.html') });
    return { tabId: tab.id };
  },

  async 'export.take'() {
    const got = await chrome.storage.session.get('exportPayload');
    return got.exportPayload || null;
  },

  async 'toggle'(msg) {
    const tabId = msg.tabId || await activeTabId();
    const tab = await chrome.tabs.get(tabId);

    if (looksLikePdf(tab.url)) return openInViewer(tabId, tab.url);
    if (tab.url && tab.url.startsWith(VIEWER)) {
      return { pdf: true, note: '已經在 PaperLens 的 PDF 檢視器裡了' };
    }

    const already = await ensureInjected(tabId);
    if (already) return chrome.tabs.sendMessage(tabId, { type: 'pl.toggle' });
    return chrome.tabs.sendMessage(tabId, { type: 'pl.activate' });
  },

  async 'command'(msg) {
    const tabId = msg.tabId || await activeTabId();
    const tab = await chrome.tabs.get(tabId);

    // PDF 分頁：先切到我們的檢視器，其餘指令在那邊自己處理
    if (looksLikePdf(tab.url)) return openInViewer(tabId, tab.url);
    if (tab.url && tab.url.startsWith(VIEWER)) {
      return chrome.tabs.sendMessage(tabId, { type: 'pl.command', command: msg.command });
    }

    await ensureInjected(tabId);
    return chrome.tabs.sendMessage(tabId, { type: 'pl.command', command: msg.command });
  },

  async 'pdf.open'(msg) {
    const tabId = msg.tabId || await activeTabId();
    const tab = await chrome.tabs.get(tabId);
    if (looksLikePdf(tab.url)) return openInViewer(tabId, tab.url, !!msg.newTab);
    return openInViewer(tabId, '', true);       // 沒有網址就開空的檢視器讓使用者拖檔進去
  },

  async 'openOptions'() {
    await chrome.runtime.openOptionsPage();
    return true;
  },

  async 'ai.ask'(msg) {
    return PLRemote.ask(msg, await PL_loadSettings());
  },

  async 'dict.lookup'(msg) {
    const s = await PL_loadSettings();
    const tgt = PL_mapLang('google', msg.targetLang || s.targetLang);
    const src = msg.sourceLang && msg.sourceLang !== 'auto' ? PL_mapLang('google', msg.sourceLang) : 'auto';
    return PLRemote.lookup(msg.text, src, tgt);
  },

  async 'update.check'(msg) {
    return checkUpdate(!!(msg && msg.force));
  },

  async 'update.openExtensions'() {
    await chrome.tabs.create({ url: 'chrome://extensions/?id=' + chrome.runtime.id });
    return true;
  }
};

/* ════════════════════════════════════════════════════════════
   新版本提醒：每 12 小時問一次 GitHub Releases，有新版就在工具列圖示上標「新」
   （擴充功能是「載入未封裝項目」裝的，Chrome 不會自己更新，只能提醒使用者下載更新包）
   ════════════════════════════════════════════════════════════ */

const UPDATE_EVERY = 12 * 3600 * 1000;

function updateState(info) {
  const cur = chrome.runtime.getManifest().version;
  return Object.assign({}, info, {
    current: cur,
    newer: !!(info && info.latest) && PLUpdate.compare(info.latest, cur) > 0
  });
}

async function showUpdateBadge(state) {
  try {
    await chrome.action.setBadgeText({ text: state.newer ? '新' : '' });
    if (state.newer) {
      await chrome.action.setBadgeBackgroundColor({ color: '#dc2626' });
      await chrome.action.setTitle({ title: 'PaperLens 有新版本 v' + state.latest + '（目前 v' + state.current + '）' });
    } else {
      await chrome.action.setTitle({ title: 'PaperLens 對照閱讀 (Alt+Shift+T)' });
    }
  } catch (e) { /* ignore */ }
}

let updateRun = null;
async function checkUpdate(force) {
  if (updateRun) return updateRun;
  updateRun = (async () => {
    const { updateInfo } = await chrome.storage.local.get('updateInfo');
    const old = updateInfo || null;
    if (!force && old && Date.now() - old.checkedAt < UPDATE_EVERY) {
      const st = updateState(old);
      await showUpdateBadge(st);
      return st;
    }
    let info;
    try {
      const r = await PLUpdate.latest();
      info = {
        checkedAt: Date.now(), latest: r.version, url: r.url,
        highlights: PLUpdate.highlights(r.notes, 5), assets: r.assets, error: null
      };
    } catch (e) {
      // 查不到（離線、專案是私人的…）就沿用上次的結果，只記下錯誤
      info = Object.assign({}, old || {}, { checkedAt: Date.now(), error: String(e.message || e) });
    }
    await chrome.storage.local.set({ updateInfo: info });
    const st = updateState(info);
    await showUpdateBadge(st);
    return st;
  })().finally(() => { updateRun = null; });
  return updateRun;
}

// 背景程式每次被叫醒都看一下（沒到時間只讀儲存的結果、不會連網）
checkUpdate(false).catch(() => {});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const fn = handlers[msg && msg.type];
  if (!fn) return false;
  Promise.resolve(fn(msg, sender)).then(
    (data) => sendResponse({ ok: true, data }),
    (err) => sendResponse({ ok: false, error: String(err && err.message || err) })
  );
  return true;      // 保持通道開著，等待非同步回覆
});

/* ---- 快捷鍵 ---- */

chrome.commands.onCommand.addListener(async (command) => {
  try {
    const tabId = await activeTabId();
    if (command === 'toggle-split') {
      await handlers['toggle']({ tabId });
    } else {
      await handlers['command']({ tabId, command });
    }
  } catch (e) {
    console.warn('[PaperLens]', e);
  }
});

/* ---- 右鍵選單 ---- */

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: 'pl-toggle',
      title: 'PaperLens：開啟／關閉對照閱讀',
      contexts: ['page', 'selection']
    });
    chrome.contextMenus.create({
      id: 'pl-translate',
      title: 'PaperLens：翻譯選取的文字',
      contexts: ['selection']
    });
    chrome.contextMenus.create({
      id: 'pl-highlight',
      title: 'PaperLens：螢光標記這段',
      contexts: ['selection']
    });
    chrome.contextMenus.create({
      id: 'pl-explain',
      title: 'PaperLens：AI 解釋這段',
      contexts: ['selection']
    });
    chrome.contextMenus.create({
      id: 'pl-pdf',
      title: 'PaperLens：用對照模式開啟這個 PDF',
      contexts: ['link', 'page'],
      targetUrlPatterns: ['*://*/*.pdf', '*://*/*.PDF', 'file://*/*.pdf', 'file://*/*.PDF']
    });
  });
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (!tab) return;
  try {
    if (info.menuItemId === 'pl-toggle') await handlers['toggle']({ tabId: tab.id });
    if (info.menuItemId === 'pl-translate') await handlers['command']({ tabId: tab.id, command: 'translate-selection' });
    if (info.menuItemId === 'pl-highlight') await handlers['command']({ tabId: tab.id, command: 'highlight-selection' });
    if (info.menuItemId === 'pl-explain') await handlers['command']({ tabId: tab.id, command: 'explain-selection' });
    if (info.menuItemId === 'pl-pdf') {
      const url = info.linkUrl || info.pageUrl || tab.url;
      if (looksLikePdf(url)) await openInViewer(tab.id, url, !!info.linkUrl);
    }
  } catch (e) {
    console.warn('[PaperLens]', e);
  }
});

/* ---- 選項開啟時，PDF 分頁自動換成我們的檢視器 ---- */

chrome.tabs.onUpdated.addListener(async (tabId, info, tab) => {
  if (info.status !== 'complete' || !tab || !looksLikePdf(tab.url)) return;
  try {
    const s = await PL_loadSettings();
    if (!s.autoPdf) return;
    await openInViewer(tabId, tab.url);
  } catch (e) { /* ignore */ }
});
