/* Shared browser helpers: API, dates, formatting, toasts, modals. */

let warningSink = () => {};

export function setWarningHandler(fn) {
  warningSink = typeof fn === 'function' ? fn : () => {};
}

export async function api(path, { method = 'GET', body, signal } = {}) {
  const options = { method, headers: { Accept: 'application/json' }, signal };
  if (body !== undefined) {
    options.headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(body);
  }
  let response;
  try {
    response = await fetch(path, options);
  } catch (err) {
    if (err && err.name === 'AbortError') throw err;
    const networkError = new Error("Can't reach the local Khatwa server. Is app.py still running?");
    networkError.network = true;
    throw networkError;
  }
  let payload = null;
  try {
    payload = await response.json();
  } catch {
    throw new Error(`Unexpected response from the local server (HTTP ${response.status}).`);
  }
  if (payload && Array.isArray(payload.warnings) && payload.warnings.length) {
    warningSink(payload.warnings);
  }
  if (!response.ok || payload.ok === false) {
    const error = new Error((payload && payload.error) || `Request failed (HTTP ${response.status}).`);
    error.status = response.status;
    error.code = payload && payload.code;
    error.details = payload && payload.details;
    throw error;
  }
  return payload.data;
}

export function exportUrl(scope, key) {
  return `/api/export?scope=${encodeURIComponent(scope)}&key=${encodeURIComponent(key)}`;
}

/* ------------------------------------------------------------------ dates (all keys are local calendar days) */

export const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];
export const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const WEEKDAYS_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const WEEKDAYS_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function pad2(value) {
  return String(value).padStart(2, '0');
}

export function isValidDateKey(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(y, m - 1, d, 12);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}

export function dateObj(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d, 12);
}

export function toKey(dt) {
  return `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`;
}

export function todayKeyLocal() {
  return toKey(new Date());
}

export function addDays(key, amount) {
  const dt = dateObj(key);
  dt.setDate(dt.getDate() + amount);
  return toKey(dt);
}

export function shiftPeriod(anchor, horizon, delta) {
  const dt = dateObj(anchor);
  if (horizon === 'day') return addDays(anchor, delta);
  if (horizon === 'week') return addDays(anchor, 7 * delta);
  if (horizon === 'month') {
    const target = new Date(dt.getFullYear(), dt.getMonth() + delta, 1, 12);
    return toKey(target);
  }
  return `${dt.getFullYear() + delta}-01-01`;
}

export function formatLong(key) {
  const dt = dateObj(key);
  return `${WEEKDAYS_LONG[dt.getDay()]}, ${dt.getDate()} ${MONTHS[dt.getMonth()]} ${dt.getFullYear()}`;
}

export function formatMedium(key) {
  const dt = dateObj(key);
  return `${dt.getDate()} ${MONTHS_SHORT[dt.getMonth()]} ${dt.getFullYear()}`;
}

export function formatShort(key) {
  const dt = dateObj(key);
  return `${dt.getDate()} ${MONTHS_SHORT[dt.getMonth()]}`;
}

export function formatMonthYear(key) {
  const dt = dateObj(key);
  return `${MONTHS[dt.getMonth()]} ${dt.getFullYear()}`;
}

export function formatMonthShort(monthKey) {
  const [y, m] = monthKey.split('-').map(Number);
  return `${MONTHS_SHORT[m - 1]} ${y}`;
}

export function formatTimestamp(iso) {
  if (!iso) return '';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '';
  return `${dt.getDate()} ${MONTHS_SHORT[dt.getMonth()]} ${dt.getFullYear()}, ${pad2(dt.getHours())}:${pad2(dt.getMinutes())}`;
}

export function dayDiff(fromKey, toKeyValue) {
  const a = dateObj(fromKey);
  const b = dateObj(toKeyValue);
  return Math.round((Date.UTC(b.getFullYear(), b.getMonth(), b.getDate()) - Date.UTC(a.getFullYear(), a.getMonth(), a.getDate())) / 86400000);
}

export function relativeDayLabel(key, today) {
  const diff = dayDiff(today, key);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Tomorrow';
  if (diff === -1) return 'Yesterday';
  if (diff > 1) return `In ${diff} days`;
  return `${Math.abs(diff)} days ago`;
}

/* ------------------------------------------------------------------ formatting */

export function esc(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function pct(value, digits = 0) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return '—';
  return `${(Number(value) * 100).toFixed(digits)}%`;
}

export function fmt(value, digits = 2) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return '—';
  const n = Number(value);
  if (Number.isInteger(n)) return String(n);
  return n.toFixed(digits).replace(/\.?0+$/, '');
}

export function fmtScore(value) {
  if (value === null || value === undefined) return '—';
  return `${value}/5`;
}

export function plural(count, singular, pluralForm) {
  return count === 1 ? singular : (pluralForm || `${singular}s`);
}

export function scoreWord(score) {
  return { 1: 'Rough', 2: 'Shaky', 3: 'Okay', 4: 'Good', 5: 'Great' }[score] || '';
}

export const SCORE_WORDS = { 1: 'Rough', 2: 'Shaky', 3: 'Okay', 4: 'Good', 5: 'Great' };

export function icon(name, className = '') {
  return `<svg class="icon${className ? ` ${className}` : ''}" aria-hidden="true" focusable="false"><use href="#i-${name}"></use></svg>`;
}

export function capitalize(text) {
  const value = String(text || '');
  return value ? value.charAt(0).toUpperCase() + value.slice(1) : value;
}

export function truncate(text, max = 120) {
  const value = String(text || '').replace(/\s+/g, ' ').trim();
  return value.length > max ? `${value.slice(0, max - 1).trimEnd()}…` : value;
}

/* ------------------------------------------------------------------ colours for themes */

export const CATEGORY_COLORS = ['#2f7d68', '#c96a45', '#b58a2f', '#5276a3', '#8a5f9e', '#478899', '#8d6b4f', '#6d8a4e'];

export function categoryColor(category) {
  const value = String(category || 'General');
  let hash = 0;
  for (let i = 0; i < value.length; i += 1) hash = (hash * 31 + value.charCodeAt(i)) >>> 0;
  return CATEGORY_COLORS[hash % CATEGORY_COLORS.length];
}

/* ------------------------------------------------------------------ toasts */

let toastRegion = null;

function ensureToastRegion() {
  if (!toastRegion) toastRegion = document.getElementById('toast-region');
  return toastRegion;
}

export function toast(message, type = 'success', { duration = 3400 } = {}) {
  const region = ensureToastRegion();
  if (!region) return;
  const node = document.createElement('div');
  node.className = `toast toast-${type}`;
  node.setAttribute('role', type === 'error' ? 'alert' : 'status');
  const iconName = type === 'error' ? 'alert' : type === 'info' ? 'sparkle' : 'check';
  node.innerHTML = `<span class="toast-icon">${icon(iconName)}</span><span class="toast-text">${esc(message)}</span>`;
  region.appendChild(node);
  requestAnimationFrame(() => node.classList.add('is-visible'));
  const remove = () => {
    node.classList.remove('is-visible');
    window.setTimeout(() => node.remove(), 260);
  };
  const timer = window.setTimeout(remove, duration);
  node.addEventListener('click', () => {
    window.clearTimeout(timer);
    remove();
  });
}

/* ------------------------------------------------------------------ modal + confirm */

let modalRoot = null;
let activeModal = null;
let modalSequence = 0;

function focusableElements(container) {
  return Array.from(
    container.querySelectorAll(
      'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  ).filter((el) => el.offsetParent !== null || el === document.activeElement);
}

export function openModal({
  title,
  eyebrow = '',
  body = '',
  footer = '',
  size = 'md',
  dismissible = true,
  onMount,
  onClose,
} = {}) {
  if (!modalRoot) modalRoot = document.getElementById('modal-root');
  if (activeModal) activeModal.close('replaced');
  modalSequence += 1;
  const titleId = `modal-title-${modalSequence}`;
  const previousFocus = document.activeElement;
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.innerHTML = `
    <section class="modal modal-${size}" role="dialog" aria-modal="true" aria-labelledby="${titleId}" tabindex="-1">
      <header class="modal-head">
        <div>
          ${eyebrow ? `<p class="modal-eyebrow">${esc(eyebrow)}</p>` : ''}
          <h2 id="${titleId}">${esc(title || '')}</h2>
        </div>
        ${dismissible ? `<button type="button" class="icon-btn modal-x" data-modal-close aria-label="Close dialog">${icon('x')}</button>` : ''}
      </header>
      <div class="modal-body">${body}</div>
      ${footer ? `<footer class="modal-foot">${footer}</footer>` : ''}
    </section>
  `;
  modalRoot.appendChild(backdrop);
  document.body.classList.add('modal-open');
  requestAnimationFrame(() => backdrop.classList.add('is-open'));
  const dialog = backdrop.querySelector('.modal');

  let closed = false;
  const close = (reason = 'dismiss') => {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKeydown, true);
    if (activeModal && activeModal.backdrop === backdrop) activeModal = null;
    backdrop.classList.remove('is-open');
    window.setTimeout(() => {
      backdrop.remove();
      if (!document.querySelector('.modal-backdrop')) document.body.classList.remove('modal-open');
    }, 190);
    if (typeof onClose === 'function') onClose(reason);
    if (previousFocus && typeof previousFocus.focus === 'function' && document.contains(previousFocus)) {
      window.setTimeout(() => previousFocus.focus({ preventScroll: true }), 0);
    }
  };

  const onKeydown = (event) => {
    if (event.key === 'Escape' && dismissible) {
      event.preventDefault();
      close('escape');
      return;
    }
    if (event.key === 'Tab') {
      const focusables = focusableElements(dialog);
      if (!focusables.length) {
        event.preventDefault();
        dialog.focus();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
  };
  document.addEventListener('keydown', onKeydown, true);

  backdrop.addEventListener('mousedown', (event) => {
    if (event.target === backdrop && dismissible) close('backdrop');
  });
  backdrop.querySelectorAll('[data-modal-close]').forEach((btn) => {
    btn.addEventListener('click', () => close('button'));
  });

  activeModal = { backdrop, close };
  const handle = { el: dialog, backdrop, close };
  if (typeof onMount === 'function') onMount(handle);

  window.requestAnimationFrame(() => {
    const preferred = dialog.querySelector('[data-autofocus]');
    const firstField = dialog.querySelector('.modal-body input:not([type="hidden"]), .modal-body textarea, .modal-body select');
    const fallback = dialog.querySelector('.modal-close') || dialog;
    (preferred || firstField || fallback).focus({ preventScroll: true });
  });

  return handle;
}

export function confirmDialog({
  title = 'Are you sure?',
  message = '',
  confirmText = 'Confirm',
  cancelText = 'Cancel',
  danger = false,
} = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    openModal({
      title,
      size: 'sm',
      body: `<p class="confirm-message">${esc(message)}</p>`,
      footer: `
        <button type="button" class="btn btn-ghost" data-cancel>${esc(cancelText)}</button>
        <button type="button" class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-confirm>${esc(confirmText)}</button>
      `,
      onMount({ el, close }) {
        const cancelBtn = el.querySelector('[data-cancel]');
        const confirmBtn = el.querySelector('[data-confirm]');
        cancelBtn.addEventListener('click', () => {
          finish(false);
          close('cancel');
        });
        confirmBtn.addEventListener('click', () => {
          finish(true);
          close('confirm');
        });
        window.requestAnimationFrame(() => (danger ? cancelBtn : confirmBtn).focus({ preventScroll: true }));
      },
      onClose() {
        finish(false);
      },
    });
  });
}

export function debounce(fn, wait = 250) {
  let timer = null;
  return (...args) => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => fn(...args), wait);
  };
}

export function isTypingTarget(target) {
  if (!(target instanceof Element)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

export function hasOpenModal() {
  return Boolean(document.querySelector('.modal-backdrop'));
}

export function scrollToTop() {
  window.scrollTo({ top: 0, behavior: 'auto' });
}
