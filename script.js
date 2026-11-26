'use strict';

const API = 'https://api.coinpaprika.com/v1';
const STORAGE_KEY = 'mr_ragnar_terminal_v1';
const REFRESH_INTERVAL = 60_000;
const SPARKLINE_INTERVAL = 5 * 60_000;
const DEFAULT_COINS = ['btc-bitcoin', 'eth-ethereum', 'sol-solana', 'usdt-tether'];
const FALLBACK_NAMES = {
  'btc-bitcoin': {name: 'Bitcoin', symbol: 'BTC'},
  'eth-ethereum': {name: 'Ethereum', symbol: 'ETH'},
  'sol-solana': {name: 'Solana', symbol: 'SOL'},
  'usdt-tether': {name: 'Tether', symbol: 'USDT'}
};

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

function loadState() {
  const initial = {selectedCoins: DEFAULT_COINS, quantities: {}, avgPrices: {}, activePage: 'home', snapshots: []};
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    if (!saved || typeof saved !== 'object') return initial;
    return {
      selectedCoins: Array.isArray(saved.selectedCoins) ? [...new Set(saved.selectedCoins)].slice(0, 30) : initial.selectedCoins,
      quantities: saved.quantities && typeof saved.quantities === 'object' ? saved.quantities : {},
      avgPrices: saved.avgPrices && typeof saved.avgPrices === 'object' ? saved.avgPrices : {},
      activePage: ['home','wallet','analytics','transactions','staking','settings','profile'].includes(saved.activePage) ? saved.activePage : 'home',
      snapshots: Array.isArray(saved.snapshots) ? saved.snapshots.filter(x => Number.isFinite(x.value) && typeof x.date === 'string').slice(-100) : []
    };
  } catch (error) {
    console.warn('Не удалось прочитать локальные настройки', error);
    return initial;
  }
}

const state = {
  ...loadState(),
  catalog: [],
  catalogMap: new Map(),
  market: new Map(),
  sparklines: new Map(),
  loadingCatalog: false,
  catalogError: false,
  lastUpdated: null,
  refreshBusy: false,
  sparkBusy: false,
  pageInitialized: false,
  toastTimer: null
};

const STATIC_PAGES = {
  staking: {title: 'Стейкинг', subtitle: 'Раздел подготовлен под будущий учёт стейкинга. Сейчас сайт не подключён к кошелькам и не размещает средства.'},
  transactions: {title: 'Транзакции', subtitle: 'Здесь будет история покупок и продаж. Пока в этой версии список активов и их количество можно настраивать вручную; это не история реальных биржевых операций.'},
  profile: {title: 'Профиль', subtitle: 'Локальный профиль терминала MR Ragnar. Настройки на этом этапе сохраняются только в текущем браузере.'}
};

function persist() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      selectedCoins: state.selectedCoins,
      quantities: state.quantities,
      avgPrices: state.avgPrices,
      activePage: state.activePage,
      snapshots: state.snapshots.slice(-100)
    }));
  } catch (error) {
    showToast('Браузер не разрешил сохранить настройки. Проверьте настройки приватности.');
    console.error('Ошибка сохранения', error);
  }
}

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
}
function num(value) { const n = Number(value); return Number.isFinite(n) ? n : null; }
function marketItem(id) { return state.market.get(id) || state.catalogMap.get(id) || {id, ...(FALLBACK_NAMES[id] || {name: id, symbol: id.split('-')[0]})}; }
function quote(item) { return item?.quotes?.USD || item?.quotes?.usd || {}; }
function priceOf(item) { return num(quote(item).price); }
function changeOf(item) { return num(quote(item).percent_change_24h); }
function quantityOf(id) { const q = num(state.quantities[id]); return q !== null && q >= 0 ? q : 0; }
function averagePriceOf(id) { const p = num(state.avgPrices[id]); return p !== null && p > 0 ? p : null; }
function assetValue(id) { const p = priceOf(marketItem(id)); return p === null ? 0 : p * quantityOf(id); }
function portfolioTotal() { return state.selectedCoins.reduce((sum, id) => sum + assetValue(id), 0); }
function totalCount() { return state.selectedCoins.length; }
function fmtMoney(value, maxFraction = 2) {
  if (!Number.isFinite(value)) return '—';
  return new Intl.NumberFormat('en-US', {style:'currency', currency:'USD', maximumFractionDigits:maxFraction, minimumFractionDigits:2}).format(value);
}
function fmtPrice(value) {
  if (value === null || !Number.isFinite(value)) return '—';
  const maximumFractionDigits = value >= 1000 ? 2 : value >= 1 ? 4 : value >= 0.01 ? 5 : 8;
  return new Intl.NumberFormat('en-US', {style:'currency',currency:'USD',maximumFractionDigits,minimumFractionDigits:2}).format(value);
}
function fmtQuantity(value) {
  if (!Number.isFinite(value)) return '';
  return new Intl.NumberFormat('en-US',{maximumFractionDigits:8}).format(value);
}
function fmtPercent(value) {
  if (value === null || !Number.isFinite(value)) return '—';
  return `${value > 0 ? '+' : ''}${value.toFixed(2)}%`;
}
function shortDate(iso) { try { return new Date(iso).toLocaleString('ru-RU',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'}); } catch { return iso; } }

function showToast(message) {
  const toast = $('#toast');
  if (!toast) return;
  toast.textContent = message;
  toast.classList.add('show');
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => toast.classList.remove('show'), 3200);
}

function setConnection(connected, message) {
  $('#connectionDot')?.classList.toggle('good', connected);
  $('#connectionDot')?.classList.toggle('warn', !connected);
  $('#topStatusDot')?.classList.toggle('good', connected);
  $('#topStatusDot')?.classList.toggle('warn', !connected);
  if ($('#connectionText')) $('#connectionText').textContent = message;
  if ($('#lastUpdated')) $('#lastUpdated').textContent = state.lastUpdated ? `Обновлено ${shortDate(state.lastUpdated)}` : (connected ? 'Данные подключены' : 'Нет соединения');
}

async function getJSON(url, timeoutMs = 16000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {signal: controller.signal, cache:'no-store', headers:{'Accept':'application/json'}});
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

async function loadCatalog(force = false) {
  if (state.loadingCatalog) return;
  if (state.catalog.length && !force) return;
  state.loadingCatalog = true;
  state.catalogError = false;
  try {
    const rows = await getJSON(`${API}/tickers?quotes=USD`);
    if (!Array.isArray(rows)) throw new Error('Неверный формат каталога');
    state.catalog = rows.filter(item => item && typeof item.id === 'string' && typeof item.name === 'string' && typeof item.symbol === 'string');
    state.catalogMap = new Map(state.catalog.map(item => [item.id,item]));
    for (const item of state.catalog) state.market.set(item.id, item);
    state.catalogError = false;
    state.selectedCoins = state.selectedCoins.filter(id => id.length <= 100);
    state.pageInitialized = true;
    renderActivePage();
  } catch (error) {
    console.warn('Каталог CoinPaprika недоступен', error);
    state.catalogError = true;
    setConnection(false, 'Ошибка API');
    renderActivePage();
    showToast('Не удалось загрузить каталог криптовалют. Проверь интернет и попробуй обновить страницу.');
  } finally {
    state.loadingCatalog = false;
  }
}

async function refreshMarketData({silent = true} = {}) {
  if (state.refreshBusy) return;
  state.refreshBusy = true;
  try {
    const ids = [...state.selectedCoins];
    if (!ids.length) {
      state.lastUpdated = new Date().toISOString();
      setConnection(true, 'Нет выбранных монет');
      renderActivePage();
      return;
    }
    const results = await Promise.allSettled(ids.map(id => getJSON(`${API}/tickers/${encodeURIComponent(id)}?quotes=USD`, 12000)));
    let successCount = 0;
    results.forEach((result, index) => {
      if (result.status === 'fulfilled' && result.value && result.value.id) {
        state.market.set(ids[index], result.value);
        state.catalogMap.set(ids[index], result.value);
        successCount++;
      }
    });
    if (successCount > 0) {
      state.lastUpdated = new Date().toISOString();
      setConnection(true, 'Котировки подключены');
      if (state.activePage === 'settings') updateSettingsPriceLabels();
      else if (['home','wallet','analytics','profile'].includes(state.activePage)) renderActivePage();
      if (!silent && successCount < ids.length) showToast('Обновились не все монеты. Остальные данные будут повторно запрошены автоматически.');
    } else {
      setConnection(false, 'Ошибка обновления');
      if (!silent) showToast('Не удалось обновить котировки. Сохранились последние загруженные значения.');
    }
  } catch (error) {
    console.error('Ошибка обновления рынка', error);
    setConnection(false, 'Нет соединения');
    if (!silent) showToast('Не удалось получить котировки. Попробуй позже.');
  } finally {
    state.refreshBusy = false;
  }
}

async function loadSparkline(id, force = false) {
  const cached = state.sparklines.get(id);
  if (!force && cached && Date.now() - cached.loadedAt < SPARKLINE_INTERVAL) return;
  try {
    const start = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const url = `${API}/tickers/${encodeURIComponent(id)}/historical?start=${encodeURIComponent(start)}&interval=1h&quote=usd`;
    const rows = await getJSON(url, 16000);
    if (Array.isArray(rows)) {
      const values = rows.map(row => num(row.price)).filter(value => value !== null && value > 0);
      if (values.length >= 2) state.sparklines.set(id, {values, loadedAt:Date.now()});
      else state.sparklines.set(id, {values:[], loadedAt:Date.now()});
      if (state.activePage === 'home' || state.activePage === 'wallet') renderActivePage();
    } else {
      state.sparklines.set(id, {values:[],loadedAt:Date.now()});
    }
  } catch (error) {
    console.warn(`Мини-график недоступен для ${id}`, error);
    state.sparklines.set(id, {values:[],loadedAt:Date.now()});
  }
}

async function refreshSparklines(force = false) {
  if (state.sparkBusy) return;
  state.sparkBusy = true;
  try {
    // Small batches keep the free public API requests modest.
    const ids = [...state.selectedCoins];
    for (let i = 0; i < ids.length; i += 4) {
      await Promise.all(ids.slice(i, i + 4).map(id => loadSparkline(id, force)));
    }
  } finally {
    state.sparkBusy = false;
  }
}

function sparklineSVG(id, width = 100, height = 30) {
  const values = state.sparklines.get(id)?.values || [];
  if (values.length < 2) return `<span class="muted-copy">—</span>`;
  const min = Math.min(...values), max = Math.max(...values), range = max - min || 1;
  const pad = 2;
  const points = values.map((v, i) => {
    const x = pad + (i / (values.length - 1)) * (width - pad * 2);
    const y = height - pad - ((v - min) / range) * (height - pad * 2);
    return `${x.toFixed(2)},${y.toFixed(2)}`;
  }).join(' ');
  const rising = values[values.length - 1] >= values[0];
  const color = rising ? '#00d79b' : '#ff4c62';
  const gradientId = `fill-${id.replace(/[^a-zA-Z0-9_-]/g,'')}`;
  const firstPoint = points.split(' ')[0].split(',');
  const lastPoint = points.split(' ').at(-1).split(',');
  const polygonPoints = `${firstPoint[0]},${height} ${points} ${lastPoint[0]},${height}`;
  return `<svg class="sparkline" viewBox="0 0 ${width} ${height}" role="img" aria-label="Динамика за 24 часа"><defs><linearGradient id="${gradientId}" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${color}" stop-opacity=".28"/><stop offset="100%" stop-color="${color}" stop-opacity="0"/></linearGradient></defs><polygon points="${polygonPoints}" fill="url(#${gradientId})"/><polyline points="${points}" fill="none" stroke="${color}" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"/></svg>`;
}

function renderCoinRow(id, total = portfolioTotal()) {
  const item = marketItem(id);
  const price = priceOf(item);
  const change = changeOf(item);
  const qty = quantityOf(id);
  const value = price === null ? null : qty * price;
  const share = total > 0 && value !== null ? value / total * 100 : 0;
  const changeClass = change === null ? 'neutral' : change > 0 ? 'positive' : change < 0 ? 'negative' : 'neutral';
  const symbol = String(item.symbol || FALLBACK_NAMES[id]?.symbol || id.split('-')[0]).toUpperCase();
  const name = item.name || FALLBACK_NAMES[id]?.name || id;
  const initial = [...name][0]?.toUpperCase() || '₿';
  const icon = item.logo ? `<img src="${esc(item.logo)}" alt="" loading="lazy" onerror="this.remove()">` : esc(initial);
  return `<div class="coin-row" data-coin-id="${esc(id)}">
    <div class="coin-identity"><span class="coin-icon">${icon}</span><div class="coin-name-block"><div class="coin-name">${esc(name)}</div><div class="coin-symbol">${esc(symbol)}</div></div></div>
    <div class="coin-price">${price === null ? 'Загрузка…' : esc(fmtPrice(price))}</div>
    <label class="coin-quantity-wrap"><span>Кол-во</span><input class="coin-quantity" type="number" min="0" step="any" inputmode="decimal" autocomplete="off" aria-label="Количество ${esc(symbol)}" data-quantity="${esc(id)}" value="${qty ? esc(String(state.quantities[id])) : ''}" placeholder="0"></label>
    <div class="coin-value-wrap"><span>Стоимость</span><strong class="coin-value">${value === null ? '—' : esc(fmtMoney(value))}</strong></div>
    <div class="coin-share">${share.toFixed(1)}%</div>
    <div class="coin-spark-wrap">${sparklineSVG(id,100,28)}<span class="change-pill ${changeClass}">${esc(fmtPercent(change))}</span></div>
  </div>`;
}

function renderDashboard() {
  const total = portfolioTotal();
  $('#totalBalance').textContent = fmtMoney(total);
  $('#assetCount').textContent = `${totalCount()} актив${totalCount() % 10 === 1 && totalCount() % 100 !== 11 ? 'ен' : 'ов'} в списке · количество задаётся вручную`;
  const withQty = state.selectedCoins.filter(id => quantityOf(id) > 0);
  const withAvg = withQty.filter(id => averagePriceOf(id) !== null && priceOf(marketItem(id)) !== null);
  const costBasis = withAvg.reduce((sum, id) => sum + quantityOf(id) * averagePriceOf(id), 0);
  const pnl = withAvg.reduce((sum, id) => sum + quantityOf(id) * (priceOf(marketItem(id)) - averagePriceOf(id)), 0);
  const costLabel = $('#costBasisSummary');
  if (costLabel) {
    if (!withQty.length || !withAvg.length) {
      costLabel.textContent = 'Укажи среднюю цену покупки в настройках — тогда появятся вложенная сумма и прибыль/убыток.';
    } else {
      const sign = pnl > 0 ? '+' : '';
      const coverage = withAvg.length < withQty.length ? ` · учтено ${withAvg.length} из ${withQty.length} монет` : '';
      costLabel.innerHTML = `Вложено: <strong>${esc(fmtMoney(costBasis))}</strong> · результат: <strong class="${pnl > 0 ? 'positive' : pnl < 0 ? 'negative' : 'neutral'}">${esc(sign + fmtMoney(pnl))}</strong>${esc(coverage)}`;
    }
  }
  $('#chartCurrentValue').textContent = `Текущая стоимость: ${fmtMoney(total)}`;
  $('#coinList').innerHTML = state.selectedCoins.length
    ? state.selectedCoins.map(id => renderCoinRow(id,total)).join('')
    : `<div class="empty-list">Список пуст. Открой настройки и добавь монеты.</div>`;
  renderPortfolioChart();
  if (state.lastUpdated) $('#lastUpdated').textContent = `Обновлено ${shortDate(state.lastUpdated)}`;
}

function renderPortfolioChart() {
  const holder = $('#portfolioChart');
  if (!holder) return;
  const entries = state.snapshots.slice(-35);
  if (entries.length < 2) {
    const message = entries.length === 1 ? `Сохранена одна запись: ${fmtMoney(entries[0].value)}. Добавь ещё одну позже, чтобы увидеть линию роста.` : 'Зафиксируй стоимость портфеля, чтобы начать историю роста.';
    holder.innerHTML = `<div class="chart-empty"><span>⌁</span><p>${esc(message)}</p></div>`;
    return;
  }
  const values = entries.map(entry => entry.value);
  let min = Math.min(...values), max = Math.max(...values);
  if (min === max) { min *= .98; max *= 1.02; }
  const width = 700, height = 140, padX = 8, padY = 10;
  const points = values.map((value,index) => {
    const x = padX + index / (values.length - 1) * (width - padX * 2);
    const y = height - padY - ((value - min) / (max - min)) * (height - padY * 2);
    return `${x.toFixed(2)},${y.toFixed(2)}`;
  }).join(' ');
  const startPoint = points.split(' ')[0].split(',');
  const endPoint = points.split(' ').at(-1).split(',');
  const rising = values.at(-1) >= values[0];
  const color = rising ? '#e8b94f' : '#ff4c62';
  const polygon = `${startPoint[0]},${height} ${points} ${endPoint[0]},${height}`;
  holder.innerHTML = `<svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" role="img" aria-label="История записанной стоимости портфеля"><defs><linearGradient id="portfolioFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${color}" stop-opacity=".3"/><stop offset="100%" stop-color="${color}" stop-opacity="0"/></linearGradient></defs><polygon points="${polygon}" fill="url(#portfolioFill)"/><polyline points="${points}" fill="none" stroke="${color}" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/><circle cx="${endPoint[0]}" cy="${endPoint[1]}" r="4" fill="${color}"/></svg>`;
}

function updateSettingsPriceLabels() {
  for (const id of state.selectedCoins) {
    const item = marketItem(id);
    const meta = document.querySelector(`[data-managed-meta="${CSS.escape(id)}"]`);
    if (meta) meta.textContent = `${String(item.symbol || id.split('-')[0]).toUpperCase()} · ${priceOf(item) === null ? 'цена загружается' : fmtPrice(priceOf(item))}`;
  }
}

function renderSettings() {
  const current = $('#managedCoinList');
  if (!current) return;
  current.innerHTML = state.selectedCoins.length ? state.selectedCoins.map(id => {
    const item = marketItem(id);
    return `<div class="managed-coin"><div class="managed-left"><span class="coin-icon">${esc([...(item.name || id)][0]?.toUpperCase() || '₿')}</span><div><div class="managed-coin-name">${esc(item.name || id)}</div><div class="managed-coin-meta" data-managed-meta="${esc(id)}">${esc(String(item.symbol || id.split('-')[0]).toUpperCase())} · ${priceOf(item) === null ? 'цена загружается' : esc(fmtPrice(priceOf(item)))}</div></div></div><div class="managed-controls"><label class="avg-input-wrap">Средняя покупка, $ <input class="avg-price-input" type="number" min="0" step="any" inputmode="decimal" aria-label="Средняя цена покупки ${esc(String(item.symbol || id))}" data-average="${esc(id)}" value="${averagePriceOf(id) === null ? '' : esc(String(state.avgPrices[id]))}" placeholder="не задана"></label><button class="remove-coin-button" data-remove-coin="${esc(id)}">Убрать</button></div></div>`;
  }).join('') : '<div class="empty-list">Пока не добавлено ни одной монеты.</div>';
  renderCatalogResults($('#coinSearch')?.value || '');
}

function renderCatalogResults(query = '') {
  const results = $('#catalogResults');
  if (!results) return;
  const normalized = query.trim().toLowerCase();
  if (state.loadingCatalog) {
    results.innerHTML = '<div class="loading-state">Загружаем каталог монет…</div>';
    return;
  }
  if (!state.catalog.length) {
    results.innerHTML = `<div class="loading-state">${state.catalogError ? 'Каталог не загрузился. Нажми «Повторить загрузку» или обнови страницу.' : 'Введите название монеты для поиска.'}</div>`;
    return;
  }
  if (normalized.length < 1) {
    results.innerHTML = '<div class="loading-state">Начни вводить название или тикер: Bitcoin, BTC, Ethereum…</div>';
    return;
  }
  const matches = state.catalog.filter(item => `${item.name} ${item.symbol} ${item.id}`.toLowerCase().includes(normalized)).slice(0,12);
  if (!matches.length) {
    results.innerHTML = '<div class="loading-state">Ничего не найдено. Попробуй другое название или тикер.</div>';
    return;
  }
  results.innerHTML = matches.map(item => {
    const added = state.selectedCoins.includes(item.id);
    return `<div class="catalog-row"><div><div class="catalog-name">${esc(item.name)}</div><div class="catalog-code">${esc(String(item.symbol).toUpperCase())} · ${esc(item.id)}</div></div><div class="catalog-price">${priceOf(item) === null ? '—' : esc(fmtPrice(priceOf(item)))}</div><button class="add-coin-button" data-add-coin="${esc(item.id)}" ${added || state.selectedCoins.length >= 30 ? 'disabled' : ''}>${added ? 'Добавлена' : 'Добавить'}</button></div>`;
  }).join('');
}

function pageShell(title, subtitle, content) {
  return `<section class="subpage"><div class="subpage-heading"><div><div class="page-kicker">MR RAGNAR / TERMINAL</div><h2>${esc(title)}</h2><p>${esc(subtitle)}</p></div></div>${content}</section>`;
}

function renderAllocationPage() {
  const total = portfolioTotal();
  const rows = state.selectedCoins.map(id => {
    const item = marketItem(id); const value = assetValue(id); const pct = total > 0 ? value / total * 100 : 0;
    return {id, name:item.name || id, symbol:String(item.symbol || id.split('-')[0]).toUpperCase(), value,pct};
  }).sort((a,b)=>b.value-a.value);
  const body = `<div class="stats-grid"><div class="stat-card"><span>Общая стоимость</span><strong>${esc(fmtMoney(total))}</strong></div><div class="stat-card"><span>Монет в списке</span><strong>${rows.length}</strong></div><div class="stat-card"><span>Источник котировок</span><strong class="provider-stat">CoinPaprika</strong></div></div><div class="page-panel"><h3>Распределение портфеля</h3><p class="muted-copy">Доля рассчитывается по указанному количеству каждой монеты и её текущей цене.</p><div class="allocation-list">${rows.map(row=>`<div class="allocation-item"><span>${esc(row.name)} <small>(${esc(row.symbol)})</small></span><div class="allocation-bar"><div class="allocation-fill" style="width:${Math.max(0,Math.min(100,row.pct))}%"></div></div><strong>${row.pct.toFixed(1)}%</strong></div>`).join('') || '<p class="muted-copy">Добавь монеты в настройках.</p>'}</div></div>`;
  return pageShell('Аналитика','Структура активов на основе введённых количеств и актуальных котировок.',body);
}

function renderWalletPage() {
  const body = `<div class="page-panel"><h3>Мой кошелёк</h3><p class="muted-copy">Добавляй монеты через настройки, а количество каждой монеты вводи прямо в списке. Количество и выбранный список сохраняются в текущем браузере.</p><div class="coins-grid-head"><span>Монета</span><span>Цена</span><span>Количество</span><span>Стоимость</span><span>Доля</span><span>24 ч</span></div><div class="coin-list">${state.selectedCoins.map(id=>renderCoinRow(id,portfolioTotal())).join('') || '<div class="empty-list">Список пуст. Открой настройки и добавь монеты.</div>'}</div><div style="margin-top:14px"><button class="secondary-button" data-page="settings">Настроить список монет</button></div></div>`;
  return pageShell('Кошелёк','Текущие активы и количество, которое ты указал вручную.',body);
}

function renderStaticPage(page) {
  const data = STATIC_PAGES[page] || {title:'Раздел', subtitle:'Этот раздел находится в начальной версии терминала.'};
  const body = `<div class="page-panel"><h3>${esc(data.title)}</h3><p class="muted-copy">${esc(data.subtitle)}</p>${page==='transactions' ? '<div class="transaction-empty"><div class="empty-symbol">⇄</div><h3>Записей о сделках нет</h3><p>В этой версии сайт не подключается к биржам и не получает историю ордеров. Здесь можно будет добавить ручную регистрацию покупок и продаж отдельным обновлением.</p></div>' : ''}${page==='staking' ? '<div class="settings-note">Не подключай сюда seed-фразу или приватные ключи. Для просмотра портфеля они не нужны.</div>' : ''}</div>`;
  return pageShell(data.title,data.subtitle,body);
}

function renderSettingsPage() {
  const body = `<div class="settings-grid">
    <section class="panel settings-panel"><h3>Добавить криптомонету</h3><p class="muted-copy">Поиск по названию, тикеру или ID. В каталоге доступно до 2 000 монет от поставщика данных; для каждой доступность котировок может отличаться.</p><div class="search-box"><input id="coinSearch" class="search-input" type="search" placeholder="Например: Bitcoin, BTC, Ethereum…" autocomplete="off" aria-label="Поиск криптовалюты"><button id="retryCatalog" class="secondary-button" type="button" title="Перезагрузить каталог">↻</button></div><div id="catalogResults" class="catalog-results"><div class="loading-state">Каталог готовится…</div></div><p class="settings-note">Можно выбрать до 30 монет. Список и количества сохраняются после закрытия сайта в этом же браузере.</p></section>
    <section class="panel settings-panel"><h3>Ваш список монет</h3><p class="muted-copy">Убери ненужные монеты. Это изменит только отображение в терминале — реальных активов или средств это не меняет.</p><div id="managedCoinList" class="managed-coin-list"></div><div class="settings-note">Котировки автоматически обновляются примерно раз в минуту. Мини-график показывает доступную часовую историю за последние 24 часа.</div><button id="restoreDefaultCoins" class="secondary-button" type="button" style="margin-top:14px">Вернуть стартовый список</button></section>
  </div>`;
  return pageShell('Настройки','Настрой отображение своего портфеля без изменения данных на биржах.',body);
}

function renderProfilePage() {
  const body = `<div class="page-panel"><h3>Параметры терминала</h3><div class="profile-list"><div class="profile-row"><strong>Пользователь</strong><span>MR Ragnar</span></div><div class="profile-row"><strong>Источник котировок</strong><span>CoinPaprika API</span></div><div class="profile-row"><strong>Обновление цен</strong><span>Примерно раз в 60 секунд</span></div><div class="profile-row"><strong>Хранение настроек</strong><span>LocalStorage браузера</span></div></div><p class="muted-copy" style="margin-top:16px">Персональные настройки доступны в том же браузере на том же устройстве. Для синхронизации компьютера и телефона потребуется подключить облачную базу данных.</p></div>`;
  return pageShell('Профиль','Информация о текущей конфигурации сайта.',body);
}

function renderActivePage() {
  $$('.nav-item').forEach(button => button.classList.toggle('active', button.dataset.page === state.activePage));
  $('#brandHeader').classList.toggle('hidden', state.activePage !== 'home');
  const view = $('#pageView');
  if (!view) return;
  if (state.activePage === 'home') {
    view.innerHTML = $('#dashboardTemplate')?.innerHTML || dashboardMarkupFallback();
    renderDashboard();
  } else if (state.activePage === 'settings') {
    view.innerHTML = renderSettingsPage();
    renderSettings();
    if (!state.catalog.length && !state.loadingCatalog) loadCatalog();
  } else if (state.activePage === 'wallet') {
    view.innerHTML = renderWalletPage();
  } else if (state.activePage === 'analytics') {
    view.innerHTML = renderAllocationPage();
  } else if (state.activePage === 'profile') {
    view.innerHTML = renderProfilePage();
  } else {
    view.innerHTML = renderStaticPage(state.activePage);
  }
}

// The dashboard markup is retained in a template so navigation can rebuild the active section.
function dashboardMarkupFallback() {
  return `<section class="dashboard-layout"><div class="left-column"><article class="panel balance-panel"><div class="panel-heading"><span class="heading-icon">◈</span><div><p class="eyebrow">ТЕКУЩАЯ СТОИМОСТЬ</p><h2>Общий баланс</h2></div><span class="live-pill"><i></i> LIVE</span></div><div class="balance-number" id="totalBalance">—</div><div class="balance-footer"><span class="balance-subtitle" id="assetCount"></span><button class="text-button" data-page="settings">Управлять активами ↗</button></div></article><article class="panel transactions-panel"><div class="panel-heading panel-heading-row"><div class="heading-title"><span class="heading-icon">⇄</span><div><p class="eyebrow">АКТИВНОСТЬ</p><h2>Последние транзакции</h2></div></div></div><div class="transaction-empty" id="transactionEmpty"><div class="empty-symbol">⇄</div><h3>История пока пустая</h3><p>Этот сайт пока не подключён к биржевому аккаунту.</p></div><div class="panel-footnote">Список активов не размещает ордера.</div></article></div><div class="right-column"><article class="panel growth-panel"><div class="panel-heading panel-heading-row"><div class="heading-title"><span class="heading-icon">⌁</span><div><p class="eyebrow">ИСТОРИЯ ВАШИХ ЗАПИСЕЙ</p><h2>График роста портфеля</h2></div></div><button class="secondary-button compact" id="snapshotButton">+ Зафиксировать баланс</button></div><div class="chart-summary"><span id="chartCurrentValue"></span></div><div class="portfolio-chart" id="portfolioChart"></div><div class="chart-axis"><span>Старые записи</span><span>Новые записи</span></div></article><article class="panel coins-panel"><div class="panel-heading panel-heading-row"><div class="heading-title"><span class="heading-icon">◉</span><div><p class="eyebrow">РЫНОЧНЫЕ ДАННЫЕ</p><h2>Ваши монеты</h2></div></div><button class="text-button" data-page="settings">Изменить список ↗</button></div><div class="coins-grid-head"><span>Монета</span><span>Цена</span><span>Количество</span><span>Стоимость</span><span>Доля</span><span>24 ч</span></div><div id="coinList" class="coin-list"></div><div class="coins-footer"><span>Источник данных: CoinPaprika</span><span>Цены отображаются в USD</span></div></article></div></section>`;
}

function goToPage(page) {
  if (!['home','wallet','analytics','transactions','staking','settings','profile'].includes(page)) return;
  state.activePage = page;
  persist();
  $('#sidebar')?.classList.remove('open');
  renderActivePage();
  window.scrollTo({top:0,behavior:'smooth'});
}

function handleQuantityChange(input) {
  const id = input.dataset.quantity;
  if (!id) return;
  const raw = input.value.trim();
  if (raw === '') delete state.quantities[id];
  else {
    const value = Number(raw);
    if (!Number.isFinite(value) || value < 0) {
      showToast('Количество должно быть числом от нуля и выше.');
      input.value = state.quantities[id] ?? '';
      return;
    }
    state.quantities[id] = value;
  }
  persist();
  renderActivePage();
}

function handleAveragePriceChange(input) {
  const id = input.dataset.average;
  if (!id) return;
  const raw = input.value.trim();
  if (raw === '') delete state.avgPrices[id];
  else {
    const value = Number(raw);
    if (!Number.isFinite(value) || value < 0) { showToast('Средняя цена покупки должна быть числом от нуля и выше.'); input.value = state.avgPrices[id] ?? ''; return; }
    if (value === 0) delete state.avgPrices[id]; else state.avgPrices[id] = value;
  }
  persist();
  renderActivePage();
}

function addCoin(id) {
  if (!id || state.selectedCoins.includes(id)) return;
  if (state.selectedCoins.length >= 30) { showToast('Можно добавить максимум 30 монет.'); return; }
  state.selectedCoins.push(id);
  if (!state.market.has(id) && state.catalogMap.has(id)) state.market.set(id,state.catalogMap.get(id));
  persist();
  renderActivePage();
  showToast(`${marketItem(id).name || id} добавлена в список.`);
  refreshMarketData({silent:true});
  loadSparkline(id,true);
}

function removeCoin(id) {
  const item = marketItem(id);
  state.selectedCoins = state.selectedCoins.filter(coinId => coinId !== id);
  persist();
  renderActivePage();
  showToast(`${item.name || id} убрана из списка.`);
}

function recordSnapshot() {
  const total = portfolioTotal();
  if (!state.selectedCoins.some(id => quantityOf(id) > 0)) {
    showToast('Сначала укажи количество хотя бы одной монеты.');
    return;
  }
  state.snapshots.push({date:new Date().toISOString(), value:total});
  state.snapshots = state.snapshots.slice(-100);
  persist();
  renderActivePage();
  showToast('Стоимость портфеля сохранена в истории.');
}

function attachGlobalEvents() {
  document.addEventListener('click', event => {
    const nav = event.target.closest('[data-page]');
    if (nav) { goToPage(nav.dataset.page); return; }
    const add = event.target.closest('[data-add-coin]');
    if (add && !add.disabled) { addCoin(add.dataset.addCoin); return; }
    const remove = event.target.closest('[data-remove-coin]');
    if (remove) { removeCoin(remove.dataset.removeCoin); return; }
    if (event.target.closest('#snapshotButton')) { recordSnapshot(); return; }
    if (event.target.closest('#refreshButton')) { refreshMarketData({silent:false}); refreshSparklines(true); return; }
    if (event.target.closest('#mobileMenuButton')) { $('#sidebar')?.classList.toggle('open'); return; }
    if (event.target.closest('#retryCatalog')) { state.catalog = []; loadCatalog(true); return; }
    if (event.target.closest('#restoreDefaultCoins')) {
      state.selectedCoins = [...DEFAULT_COINS];
      persist(); renderActivePage(); refreshMarketData({silent:true}); refreshSparklines(true);
      showToast('Стартовый список восстановлен. Количества сохранены для каждой монеты.');
      return;
    }
  });
  document.addEventListener('change', event => {
    const quantityInput = event.target.closest('[data-quantity]');
    if (quantityInput) { handleQuantityChange(quantityInput); return; }
    const averageInput = event.target.closest('[data-average]');
    if (averageInput) handleAveragePriceChange(averageInput);
  });
  document.addEventListener('input', event => {
    if (event.target.id === 'coinSearch') renderCatalogResults(event.target.value);
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') $('#sidebar')?.classList.remove('open');
  });
}

async function initialize() {
  attachGlobalEvents();
  renderActivePage();
  await loadCatalog();
  await refreshMarketData({silent:true});
  refreshSparklines(false);
  setInterval(() => refreshMarketData({silent:true}), REFRESH_INTERVAL);
  setInterval(() => refreshSparklines(false), SPARKLINE_INTERVAL);
}

document.addEventListener('DOMContentLoaded', initialize);
