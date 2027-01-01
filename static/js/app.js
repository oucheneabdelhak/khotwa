/* Khatwa single-page app shell: boot, hash routing, warnings, navigation. */

import { api, setWarningHandler, isValidDateKey, formatLong, esc, icon, scrollToTop } from './util.js';
import { renderToday } from './views/today.js';
import { renderDashboard } from './views/dashboard.js';
import { renderAnchors } from './views/anchors.js';
import { renderReview } from './views/review.js';

const HORIZONS = new Set(['day', 'week', 'month', 'year']);

const state = {
  meta: null,
  routeToken: 0,
  cleanup: null,
  warnings: new Set(),
  currentRoute: null,
};

const viewEl = document.getElementById('view');
const warningArea = document.getElementById('warning-area');

const ctx = {
  get today() {
    return state.meta.today;
  },
  get meta() {
    return state.meta;
  },
  go(path, { replace = false } = {}) {
    const target = path.startsWith('#') ? path : `#${path.startsWith('/') ? path : `/${path}`}`;
    if (location.hash === target) {
      route();
    } else if (replace) {
      history.replaceState(null, '', target);
      route();
    } else {
      location.hash = target;
    }
  },
  setTitle(title) {
    document.title = title ? `${title} · خطوة Khatwa` : 'خطوة · Khatwa';
  },
};

/* ------------------------------------------------------------------ warnings */

function addWarnings(warnings) {
  let changed = false;
  for (const warning of warnings || []) {
    if (typeof warning === 'string' && warning && !state.warnings.has(warning)) {
      state.warnings.add(warning);
      changed = true;
    }
  }
  if (changed) renderWarnings();
}

function renderWarnings() {
  if (!warningArea) return;
  if (!state.warnings.size) {
    warningArea.hidden = true;
    warningArea.innerHTML = '';
    return;
  }
  warningArea.hidden = false;
  warningArea.innerHTML = `
    <div class="warning-banner" role="alert">
      <span class="warning-icon">${icon('alert')}</span>
      <div class="warning-copy">
        <strong>Storage notice</strong>
        ${Array.from(state.warnings).map((warning) => `<p>${esc(warning)}</p>`).join('')}
      </div>
      <button type="button" class="icon-btn warning-dismiss" data-dismiss-warnings aria-label="Dismiss storage notices">${icon('x')}</button>
    </div>
  `;
}

function handleWarningClick(event) {
  const button = event.target instanceof Element ? event.target.closest('[data-dismiss-warnings]') : null;
  if (!button) return;
  state.warnings.clear();
  renderWarnings();
}

/* ------------------------------------------------------------------ routing */

function defaultPath() {
  return `/today/${state.meta.today}`;
}

function resolveRoute() {
  const today = state.meta.today;
  const raw = location.hash.replace(/^#\/?/, '');
  const parts = raw
    .split('/')
    .filter(Boolean)
    .map((part) => {
      try {
        return decodeURIComponent(part);
      } catch {
        return part;
      }
    });
  const name = parts[0] || 'today';
  let path;
  let route;

  if (name === 'today' || name === 'review') {
    const date = isValidDateKey(parts[1]) ? parts[1] : today;
    route = { name, date };
    path = `/${name}/${date}`;
  } else if (name === 'dashboard') {
    const horizon = HORIZONS.has(parts[1]) ? parts[1] : 'year';
    const date = isValidDateKey(parts[2]) ? parts[2] : today;
    route = { name: 'dashboard', horizon, date };
    path = `/dashboard/${horizon}/${date}`;
  } else if (name === 'anchors') {
    const year = /^\d{4}$/.test(parts[1] || '') && Number(parts[1]) >= 1900 && Number(parts[1]) <= 2200
      ? parts[1]
      : today.slice(0, 4);
    route = { name: 'anchors', year };
    path = `/anchors/${year}`;
  } else {
    route = { name: 'today', date: today };
    path = defaultPath();
  }
  route.path = path;
  return route;
}

function loadingHtml(label = 'Loading…') {
  return `
    <div class="loading-state" role="status" aria-live="polite">
      <span class="spinner" aria-hidden="true"></span>
      <p>${esc(label)}</p>
    </div>
  `;
}

function errorHtml(message) {
  return `
    <div class="error-state card">
      <span class="error-mark">${icon('alert')}</span>
      <h1>That didn’t load</h1>
      <p>${esc(message || 'Something unexpected happened.')}</p>
      <button type="button" class="btn btn-primary" data-retry>${icon('undo')} Try again</button>
    </div>
  `;
}

function setActiveNav(name) {
  document.querySelectorAll('.nav-link').forEach((link) => {
    const active = link.dataset.nav === name;
    link.classList.toggle('is-active', active);
    if (active) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
}

function configureChrome() {
  const today = state.meta.today;
  const year = today.slice(0, 4);
  const links = {
    today: `/today/${today}`,
    dashboard: `/dashboard/year/${today}`,
    anchors: `/anchors/${year}`,
    review: `/review/${today}`,
  };
  document.querySelectorAll('.nav-link').forEach((link) => {
    const target = links[link.dataset.nav];
    if (target) link.setAttribute('href', `#${target}`);
  });
  const brand = document.getElementById('brand-link');
  if (brand) brand.setAttribute('href', `#/today/${today}`);
  const sideDate = document.getElementById('sidebar-date');
  if (sideDate) sideDate.textContent = formatLong(today);
  const footerData = document.getElementById('footer-data');
  if (footerData) footerData.textContent = `Data folder: ${state.meta.data_dir}`;
}

function handleChromeClick(event) {
  const link = event.target instanceof Element ? event.target.closest('#brand-link, .nav-link') : null;
  if (!link) return;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
  event.preventDefault();
  ctx.go(link.getAttribute('href') || '#/today');
}

async function route() {
  if (!state.meta) return;
  if (typeof state.cleanup === 'function') {
    try {
      state.cleanup();
    } catch {
      /* view cleanup must never block navigation */
    }
    state.cleanup = null;
  }

  const info = resolveRoute();
  const canonicalHash = `#${info.path}`;
  if (location.hash !== canonicalHash) {
    history.replaceState(null, '', canonicalHash);
  }

  state.routeToken += 1;
  const token = state.routeToken;
  state.currentRoute = info;
  setActiveNav(info.name);
  viewEl.setAttribute('aria-busy', 'true');
  viewEl.innerHTML = loadingHtml();
  setActiveNav(info.name);

  const mount = document.createElement('div');
  mount.className = 'view-inner';

  const scopedCtx = {
    ...ctx,
    setTitle(title) {
      if (token === state.routeToken) ctx.setTitle(title);
    },
  };

  let cleanup = null;
  try {
    if (info.name === 'today') cleanup = await renderToday(mount, scopedCtx, { date: info.date });
    else if (info.name === 'dashboard') cleanup = await renderDashboard(mount, scopedCtx, { horizon: info.horizon, date: info.date });
    else if (info.name === 'anchors') cleanup = await renderAnchors(mount, scopedCtx, { year: info.year });
    else if (info.name === 'review') cleanup = await renderReview(mount, scopedCtx, { date: info.date });
  } catch (error) {
    if (token !== state.routeToken) return;
    if (error && error.name === 'AbortError') return;
    viewEl.removeAttribute('aria-busy');
    viewEl.innerHTML = errorHtml(error && error.message ? error.message : 'Unknown error');
    const retry = viewEl.querySelector('[data-retry]');
    if (retry) retry.addEventListener('click', () => route());
    if (error) console.error('[Khatwa] view failed:', error);
    return;
  }

  if (token !== state.routeToken) {
    if (typeof cleanup === 'function') {
      try {
        cleanup();
      } catch {
        /* ignore stale cleanup */
      }
    }
    return;
  }

  viewEl.removeAttribute('aria-busy');
  viewEl.replaceChildren(mount);
  state.cleanup = typeof cleanup === 'function' ? cleanup : null;
  scrollToTop();
}

/* ------------------------------------------------------------------ boot */

async function boot() {
  setWarningHandler(addWarnings);
  viewEl.innerHTML = loadingHtml('Opening your local notebook…');
  try {
    state.meta = await api('/api/meta');
  } catch (error) {
    viewEl.innerHTML = errorHtml(error && error.message ? error.message : 'Could not reach the local server.');
    const retry = viewEl.querySelector('[data-retry]');
    if (retry) retry.addEventListener('click', () => boot());
    return;
  }
  configureChrome();
  document.querySelectorAll('#brand-link, .nav-link').forEach((link) => {
    link.addEventListener('click', handleChromeClick);
  });
  window.addEventListener('hashchange', route);
  warningArea?.addEventListener('click', handleWarningClick);
  await route();
}

boot();

export { ctx, state };
