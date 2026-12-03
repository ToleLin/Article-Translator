/* PaperLens — AI 金鑰入口（Gemini／Claude）
 *
 * 工具列上獨立的「✦ AI 金鑰」按鈕：選 Gemini 或 Claude → 貼上 API 金鑰 → 選模型 → 測試 → 儲存，
 * 之後翻譯就優先用它（失敗時自動改用其他引擎），「問 AI」「AI 解釋」也用它。不用再去翻設定頁。
 * PDF 檢視器、網頁對照、桌面版共用這一支。
 * （檔名還叫 geminikey.js 是因為一開始只有 Gemini。）
 */
(function () {
  'use strict';
  const PL = globalThis.PL;
  if (!PL) return;

  const PROVIDERS = {
    gemini: {
      name: 'Gemini',
      keyField: 'geminiApiKey', modelField: 'geminiModel', test: 'gemini.test',
      // 2026 年仍在服務的模型（見 Google 的 Gemini deprecations 頁面）
      models: [
        ['gemini-3.6-flash', 'gemini-3.6-flash（建議）'],
        ['gemini-3.8-flash', 'gemini-3.8-flash（最新）'],
        ['gemini-3.5-flash-lite', 'gemini-3.5-flash-lite（最快、最省額度）'],
        ['gemini-2.5-flash', 'gemini-2.5-flash（以前用過的帳號才能用）']
      ],
      keyRe: /^AIza[0-9A-Za-z_-]{30,}$/,
      keyHint: '通常是 AIza 開頭、約 39 個字',
      placeholder: '貼上 AIza 開頭的一長串字',
      customHint: '例如 gemini-3.6-flash',
      intro: '有 Google Gemini 的 API 金鑰的話，貼在下面就能改用 Gemini 翻譯 —— 學術名詞、長句都比免費引擎準確。'
        + '金鑰只存在這台電腦，不會傳給其他人。',
      how: '還沒有金鑰？到 <a href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">aistudio.google.com/apikey</a>'
        + ' 用 Google 帳號登入 →「Create API key」→ 複製，免費。'
    },
    claude: {
      name: 'Claude',
      keyField: 'claudeApiKey', modelField: 'claudeModel', test: 'claude.test',
      models: [
        ['claude-opus-5-5', 'Claude Opus 5.5（最準確）'],
        ['claude-sonnet-5-5', 'Claude Sonnet 5.5（較快，費用約一半）'],
        ['claude-haiku-5-5', 'Claude Haiku 5.5（最快、最便宜）']
      ],
      keyRe: /^sk-ant-[0-9A-Za-z_-]{20,}$/,
      keyHint: 'sk-ant- 開頭的一長串',
      placeholder: '貼上 sk-ant- 開頭的一長串字',
      customHint: '例如 claude-opus-5-5',
      intro: '有 Anthropic 的 Claude API 金鑰的話，貼在下面就能改用 Claude 翻譯、問 AI。'
        + '金鑰只存在這台電腦，翻譯時直接送到 Anthropic，不經過其他人。',
      how: '<b>Claude API 是付費的</b>（依用量計費，跟 Claude 的月費訂閱是分開的）：到 '
        + '<a href="https://platform.claude.com/settings/keys" target="_blank" rel="noreferrer">platform.claude.com/settings/keys</a>'
        + ' 註冊、儲值後按「Create Key」→ 複製。翻一整篇論文大約：Opus 十幾到三十元台幣、Sonnet 約一半、Haiku 不到一元（估計值，依篇幅而定）。'
    }
  };

  let dlg = null;
  let forceSave = false;
  let cur = 'gemini';

  const $ = (sel) => dlg.querySelector(sel);
  const P = () => PROVIDERS[cur];
  const hasKey = (id) => !!((PL.settings || {})[PROVIDERS[id].keyField]);

  /** 目前翻譯優先用哪一家 AI：'gemini'／'claude'／''（都不是） */
  PL.aiActive = function () {
    const s = PL.settings || {};
    const first = s.forceEngine
      || (s.engineOrder || []).filter((e) => !(globalThis.PLDesktop && e === 'chrome'))[0];
    return PROVIDERS[first] && hasKey(first) ? first : '';
  };
  PL.geminiActive = () => PL.aiActive() === 'gemini';
  /** 有沒有任何一家的金鑰（「問 AI」能不能用） */
  PL.hasAiKey = () => hasKey('gemini') || hasKey('claude');
  /** 「問 AI」「AI 解釋」實際會用哪一家（跟 shared/remote-engines.js 的 aiProvider 同一套規則） */
  PL.aiProviderName = function () {
    const s = PL.settings || {};
    const id = (s.aiProvider && hasKey(s.aiProvider)) ? s.aiProvider : hasKey('gemini') ? 'gemini' : hasKey('claude') ? 'claude' : '';
    return id ? PROVIDERS[id].name : '';
  };

  PL.refreshGeminiButton = function () {
    if (PL.AskAI) PL.AskAI.refreshKey();          // 金鑰存好／移除後，「問 AI」的提示跟著更新
    const on = PL.aiActive();
    document.querySelectorAll('[data-pl-gemini-btn]').forEach((b) => {
      b.classList.toggle('pl-on', !!on);
      b.textContent = on ? '✦ ' + PROVIDERS[on].name + ' 翻譯中' : '✦ AI 金鑰';
      b.title = on ? '目前優先用 ' + PROVIDERS[on].name + ' 翻譯（點一下可以換金鑰、換模型、換成另一家或關掉）'
        : '有 Gemini 或 Claude 的 API 金鑰嗎？點這裡貼上，就能改用 AI 翻譯、問 AI';
    });
  };
  PL.refreshAiButton = PL.refreshGeminiButton;

  /** 網頁對照的工具列用：做一顆按鈕 */
  PL.makeGeminiButton = function () {
    const b = PL.el('button', { 'data-pl-gemini-btn': '1', text: '✦ AI 金鑰' });
    b.addEventListener('click', () => PL.openAiDialog());
    setTimeout(PL.refreshGeminiButton, 0);
    return b;
  };

  /** which：'gemini'／'claude'；不給就開目前在用的那一家（都沒有 → Gemini，免費的） */
  PL.openAiDialog = function (which) {
    if (!dlg) build();
    cur = PROVIDERS[which] ? which : (PL.aiActive() || (hasKey('claude') && !hasKey('gemini') ? 'claude' : 'gemini'));
    fill();
    dlg.classList.add('pl-show');
    setTimeout(() => { const k = $('#pl-gem-key'); if (!k.value) k.focus(); }, 30);
  };
  PL.openGeminiDialog = () => PL.openAiDialog();

  function close() {
    if (dlg) dlg.classList.remove('pl-show');
  }

  function msg(text, kind) {
    const m = $('#pl-gem-msg');
    m.textContent = text || '';
    m.className = kind ? 'pl-gem-' + kind : '';
  }

  function currentModel() {
    const v = $('#pl-gem-model').value;
    if (v !== 'custom') return v;
    return $('#pl-gem-custom').value.trim() || P().models[0][0];
  }

  function build() {
    dlg = PL.el('div', { id: 'pl-gem', 'data-pl-ui': '1', role: 'dialog', 'aria-modal': 'true', 'aria-label': '使用 AI 翻譯' });
    const card = PL.el('div', { class: 'pl-gem-card' });
    card.innerHTML = ''
      + '<header><b>✦ 使用 AI 翻譯</b><span class="pl-spacer"></span>'
      + '<button class="pl-x" data-act="close" type="button" title="關閉（Esc）">✕</button></header>'
      + '<div class="pl-gem-tabs" role="tablist">'
      + '<button type="button" role="tab" data-prov="gemini">Gemini<small>免費</small></button>'
      + '<button type="button" role="tab" data-prov="claude">Claude<small>付費</small></button></div>'
      + '<p class="pl-gem-intro"></p>'
      + '<p class="pl-gem-how"></p>'
      + '<div class="pl-gem-row"><span>API 金鑰</span>'
      + '<input id="pl-gem-key" type="password" autocomplete="off" spellcheck="false">'
      + '<button data-act="show" type="button">顯示</button></div>'
      + '<div class="pl-gem-row"><span>模型</span><select id="pl-gem-model"></select></div>'
      + '<div class="pl-gem-row pl-gem-customrow" hidden><span>模型名稱</span>'
      + '<input id="pl-gem-custom" type="text" spellcheck="false"></div>'
      + '<label class="pl-gem-chk"><input id="pl-gem-use" type="checkbox"> <span id="pl-gem-uselabel"></span></label>'
      + '<label class="pl-gem-chk"><input id="pl-gem-ai" type="checkbox"> <span id="pl-gem-ailabel"></span></label>'
      + '<div class="pl-gem-testrow"><button data-act="test" type="button">測試金鑰</button><span id="pl-gem-msg"></span></div>'
      + '<footer><button data-act="remove" class="pl-danger" type="button">移除金鑰</button><span class="pl-spacer"></span>'
      + '<button data-act="close" type="button">取消</button>'
      + '<button data-act="save" class="pl-primary" type="button">儲存並使用</button></footer>'
      + '<div class="pl-gem-after" hidden><p></p>'
      + '<div class="pl-gem-row2"><button data-act="redo" class="pl-primary" type="button"></button>'
      + '<button data-act="keep" type="button"></button></div></div>';
    dlg.appendChild(card);
    document.documentElement.appendChild(dlg);

    const sel = $('#pl-gem-model');
    sel.addEventListener('change', () => { $('.pl-gem-customrow').hidden = sel.value !== 'custom'; });

    $('#pl-gem-key').addEventListener('input', () => { forceSave = false; $('[data-act="save"]').textContent = '儲存並使用'; msg(''); });

    dlg.addEventListener('click', (e) => {
      if (e.target === dlg) { close(); return; }        // 點外面的灰色區域
      const tab = e.target.closest && e.target.closest('[data-prov]');
      if (tab) { cur = tab.getAttribute('data-prov'); fill(); return; }
      const act = e.target.closest && e.target.closest('[data-act]');
      if (!act) return;
      const a = act.getAttribute('data-act');
      const name = P().name;
      if (a === 'close') close();
      else if (a === 'show') {
        const k = $('#pl-gem-key');
        k.type = k.type === 'password' ? 'text' : 'password';
        act.textContent = k.type === 'password' ? '顯示' : '隱藏';
      }
      else if (a === 'test') test();
      else if (a === 'save') save();
      else if (a === 'remove') remove();
      else if (a === 'redo') { close(); if (PL.retranslateAll) PL.retranslateAll({ noCache: true }); PL.toast('正在用 ' + name + ' 重新翻譯整份…', 3000); }
      else if (a === 'keep') { close(); PL.toast('已改用 ' + name + '；接下來翻的段落都會用 ' + name, 3000); }
    });
    dlg.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); close(); }
      if (e.key === 'Enter' && e.target.id === 'pl-gem-key') save();
    });
  }

  function fill() {
    const s = PL.settings || {};
    const p = P(), other = PROVIDERS[cur === 'gemini' ? 'claude' : 'gemini'];
    const key = s[p.keyField] || '';
    forceSave = false;

    dlg.querySelectorAll('[data-prov]').forEach((b) => {
      const id = b.getAttribute('data-prov');
      b.classList.toggle('pl-on', id === cur);
      b.setAttribute('aria-selected', id === cur ? 'true' : 'false');
      b.classList.toggle('pl-has', hasKey(id));
    });
    $('.pl-gem-intro').textContent = p.intro;
    $('.pl-gem-how').innerHTML = p.how;                 // 固定的說明文字（上面 PROVIDERS 裡寫死的），不含使用者輸入

    $('#pl-gem-key').value = key;
    $('#pl-gem-key').type = 'password';
    $('#pl-gem-key').placeholder = p.placeholder;
    $('[data-act="show"]').textContent = '顯示';

    const sel = $('#pl-gem-model');
    sel.textContent = '';
    p.models.forEach(([v, t]) => sel.appendChild(PL.el('option', { value: v, text: t })));
    sel.appendChild(PL.el('option', { value: 'custom', text: '自訂…' }));
    const model = s[p.modelField] || p.models[0][0];
    const known = p.models.some(([v]) => v === model);
    sel.value = known ? model : 'custom';
    $('#pl-gem-custom').value = known ? '' : model;
    $('#pl-gem-custom').placeholder = p.customHint;
    $('.pl-gem-customrow').hidden = known;

    $('#pl-gem-uselabel').textContent = '翻譯優先用 ' + p.name + '（' + p.name + ' 失敗時自動改用其他引擎）';
    $('#pl-gem-use').checked = key ? PL.aiActive() === cur : true;
    // 「問 AI」用哪一家：只有兩家都有金鑰時才需要選
    $('#pl-gem-ailabel').textContent = '「問 AI」「AI 解釋」也用 ' + p.name + '（不勾就用 ' + other.name + '）';
    $('#pl-gem-ai').closest('label').hidden = !s[other.keyField];
    $('#pl-gem-ai').checked = key ? PL.aiProviderName() === p.name : true;

    $('[data-act="remove"]').hidden = !key;
    $('[data-act="save"]').textContent = '儲存並使用';
    $('.pl-gem-after').hidden = true;
    $('.pl-gem-after p').textContent = '已經改用 ' + p.name + '。已經翻好的段落，要不要也用 ' + p.name + ' 重新翻一次？';
    $('[data-act="redo"]').textContent = '用 ' + p.name + ' 重新翻譯整份';
    $('[data-act="keep"]').textContent = '保留現有譯文，之後的段落再用 ' + p.name;
    $('footer').hidden = false;
    msg(key ? '已經有儲存的金鑰（模型 ' + model + '）' : '');
  }

  async function test() {
    const p = P();
    const key = $('#pl-gem-key').value.trim();
    if (!key) { msg('請先貼上金鑰', 'bad'); return false; }
    const btn = $('[data-act="test"]');
    btn.disabled = true;
    msg('測試中…（會用 ' + p.name + ' 翻一句範例）');
    try {
      const r = await PL.send({ type: p.test, key, model: currentModel(), targetLang: (PL.settings || {}).targetLang });
      msg('✓ 可以用（' + (r.ms / 1000).toFixed(1) + ' 秒）：「' + String(r.sample || '').slice(0, 60) + '」', 'ok');
      return true;
    } catch (e) {
      msg('✗ ' + (e.message || e), 'bad');
      return false;
    } finally {
      btn.disabled = false;
    }
  }

  async function save() {
    const p = P(), id = cur;
    const key = $('#pl-gem-key').value.trim();
    if (!key) { msg('請先貼上金鑰；不想用 ' + p.name + ' 的話可以按「取消」', 'bad'); return; }
    if (!forceSave) {
      if (!p.keyRe.test(key)) {
        msg('這看起來不像 ' + p.name + ' 金鑰（' + p.keyHint + '）。確定沒貼錯的話，再按一次「仍要儲存」', 'bad');
        forceSave = true;
        $('[data-act="save"]').textContent = '仍要儲存';
        return;
      }
      const ok = await test();
      if (!ok) {
        forceSave = true;
        $('[data-act="save"]').textContent = '仍要儲存';
        return;
      }
    }

    const use = $('#pl-gem-use').checked;
    const model = currentModel();
    const otherId = id === 'gemini' ? 'claude' : 'gemini';
    const base = ((PL.settings && PL.settings.engineOrder) || globalThis.PL_DEFAULTS.engineOrder).filter((e) => e !== id);
    const order = use ? [id].concat(base) : base.concat([id]);
    const patch = { engineOrder: order };
    patch[p.keyField] = key;
    patch[p.modelField] = model;
    // 兩家都有金鑰：照勾選的；只有這一家：就是它
    if (hasKey(otherId)) patch.aiProvider = $('#pl-gem-ai').checked ? id : otherId;
    else patch.aiProvider = id;
    Object.assign(PL.settings, patch);
    if (use) PL.settings.forceEngine = null;        // 改回「自動」，這一家排第一、失敗時換下一個
    else if (PL.settings.forceEngine === id) PL.settings.forceEngine = null;
    try { await globalThis.PL_saveSettings(patch); }
    catch (e) { msg('儲存失敗：' + (e.message || e), 'bad'); return; }

    const sel = document.getElementById('pl-engine');
    if (sel && !PL.settings.forceEngine) sel.value = 'auto';
    PL.refreshGeminiButton();
    $('[data-act="remove"]').hidden = false;

    const translated = (PL.blocks || []).some((b) => b.state === 'done');
    if (use && translated && PL.retranslateAll) {
      $('footer').hidden = true;
      $('.pl-gem-after').hidden = false;
      msg('✓ 已儲存', 'ok');
    } else {
      close();
      PL.toast(use ? '已改用 ' + p.name + ' 翻譯（' + model + '）' : '已儲存 ' + p.name + ' 金鑰', 3000);
    }
  }

  async function remove() {
    const p = P(), id = cur;
    if (!confirm('要移除 ' + p.name + ' 金鑰嗎？之後翻譯會改回其他引擎。')) return;
    const order = ((PL.settings && PL.settings.engineOrder) || []).filter((e) => e !== id);
    const patch = { engineOrder: order.length ? order : globalThis.PL_DEFAULTS.engineOrder.slice() };
    patch[p.keyField] = '';
    if ((PL.settings || {}).aiProvider === id) patch.aiProvider = '';
    Object.assign(PL.settings, patch);
    if (PL.settings.forceEngine === id) PL.settings.forceEngine = null;
    await globalThis.PL_saveSettings(patch);
    const sel = document.getElementById('pl-engine');
    if (sel && !PL.settings.forceEngine) sel.value = 'auto';
    PL.refreshGeminiButton();
    fill();
    msg('已移除金鑰，翻譯改回其他引擎', 'ok');
  }
})();
