/* Hand-rolled SVG charts. No external chart library, works fully offline. */

import { esc, pct, fmt } from './util.js';

export function progressRing({
  value = null,
  size = 148,
  centerText,
  sub = 'complete',
  tone = 'green',
  ariaLabel = '',
} = {}) {
  const ratio = value === null || value === undefined ? 0 : Math.max(0, Math.min(1, Number(value) || 0));
  const radius = 52;
  const circumference = 2 * Math.PI * radius;
  const dash = ratio * circumference;
  const shownCenter = centerText ?? (value === null || value === undefined ? '—' : pct(value));
  const color = tone === 'amber' ? 'var(--amber-500)' : tone === 'coral' ? 'var(--coral-500)' : 'var(--green-600)';
  return `
    <div class="ring ring-${tone}" style="--ring-size:${size}px" role="img" aria-label="${esc(ariaLabel || `${shownCenter} ${sub}`)}">
      <svg viewBox="0 0 120 120" aria-hidden="true" focusable="false">
        <circle cx="60" cy="60" r="${radius}" fill="none" stroke="var(--line-soft)" stroke-width="10"></circle>
        <circle class="ring-progress" cx="60" cy="60" r="${radius}" fill="none" stroke="${color}" stroke-width="10"
          stroke-linecap="round" stroke-dasharray="${dash.toFixed(2)} ${(circumference - dash).toFixed(2)}"
          transform="rotate(-90 60 60)"></circle>
      </svg>
      <div class="ring-center">
        <strong>${esc(shownCenter)}</strong>
        <span>${esc(sub)}</span>
      </div>
    </div>
  `;
}

function safeNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/**
 * Combination chart: 0–100% bars on the left axis, optional score line on the right.
 * items: [{ label, fullLabel, bar, line, barText, lineText }]
 */
export function comboChart({
  items = [],
  height = 290,
  barName = 'Completion rate',
  lineName = 'Avg score',
  lineMin = 1,
  lineMax = 5,
  ariaLabel = 'Completion and score trend',
  emptyText = 'Nothing to chart yet.',
} = {}) {
  if (!Array.isArray(items) || items.length === 0) {
    return `<div class="chart-empty">${esc(emptyText)}</div>`;
  }
  const width = 760;
  const margin = { top: 18, right: 38, bottom: 38, left: 44 };
  const plotW = width - margin.left - margin.right;
  const plotH = height - margin.top - margin.bottom;
  const top = margin.top;
  const left = margin.left;
  const bottom = top + plotH;
  const n = items.length;
  const band = plotW / n;
  const barW = Math.max(3, Math.min(28, band * 0.56));

  const hasBars = items.some((item) => safeNumber(item.bar) !== null);
  const hasLine = items.some((item) => safeNumber(item.line) !== null);
  const tickEvery = Math.max(1, Math.ceil(n / 10));

  const parts = [];
  const defs = `
    <defs>
      <linearGradient id="bar-gradient" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#8bb8a7"></stop>
        <stop offset="100%" stop-color="#5c917e"></stop>
      </linearGradient>
      <filter id="line-glow" x="-20%" y="-20%" width="140%" height="140%">
        <feDropShadow dx="0" dy="1.5" stdDeviation="1.6" flood-color="#b9552f" flood-opacity="0.22"></feDropShadow>
      </filter>
    </defs>
  `;

  // Horizontal grid + axes
  for (let i = 0; i <= 4; i += 1) {
    const y = bottom - plotH * (i / 4);
    parts.push(
      `<line x1="${left}" y1="${y.toFixed(1)}" x2="${left + plotW}" y2="${y.toFixed(1)}" class="chart-grid${i === 0 ? ' is-base' : ''}"></line>`,
    );
    parts.push(
      `<text x="${left - 10}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" class="chart-tick">${Math.round(i * 25)}%</text>`,
    );
    if (hasLine) {
      const scoreTick = lineMin + ((lineMax - lineMin) * i) / 4;
      parts.push(
        `<text x="${left + plotW + 10}" y="${(y + 3.5).toFixed(1)}" text-anchor="start" class="chart-tick chart-tick-score">${fmt(scoreTick, 1)}</text>`,
      );
    }
  }

  // X labels + hit areas
  items.forEach((item, index) => {
    const center = left + band * (index + 0.5);
    if (index % tickEvery === 0) {
      parts.push(
        `<text x="${center.toFixed(1)}" y="${bottom + 23}" text-anchor="middle" class="chart-tick">${esc(item.label ?? '')}</text>`,
      );
    }
    const bar = safeNumber(item.bar);
    const lineValue = safeNumber(item.line);
    const tipTitle = esc(item.fullLabel || item.label || '');
    const tipLines = [];
    if (item.barText || bar !== null) {
      tipLines.push(`<span class="tip-row"><span class="tip-swatch tip-swatch-bar"></span>${esc(barName)}: <strong>${esc(item.barText ?? pct(bar))}</strong></span>`);
    }
    if (item.lineText || lineValue !== null) {
      tipLines.push(`<span class="tip-row"><span class="tip-swatch tip-swatch-line"></span>${esc(lineName)}: <strong>${esc(item.lineText ?? fmt(lineValue))}</strong></span>`);
    }
    const tip = `<strong>${tipTitle}</strong>${tipLines.join('')}`;
    parts.push(
      `<rect x="${(left + band * index).toFixed(2)}" y="${top}" width="${band.toFixed(2)}" height="${plotH}" fill="transparent" class="chart-hit" data-chart-hit data-tip="${esc(tip)}"></rect>`,
    );
  });

  // Bars
  if (hasBars) {
    items.forEach((item, index) => {
      const bar = safeNumber(item.bar);
      if (bar === null) return;
      const clamped = Math.max(0, Math.min(1, bar));
      if (clamped <= 0) return;
      const barH = clamped * plotH;
      const center = left + band * (index + 0.5);
      const x = center - barW / 2;
      const y = bottom - barH;
      const radius = Math.min(4, barW / 2, barH);
      parts.push(
        `<rect x="${x.toFixed(2)}" y="${y.toFixed(2)}" width="${barW.toFixed(2)}" height="${barH.toFixed(2)}" rx="${radius.toFixed(2)}" fill="url(#bar-gradient)" class="chart-bar"></rect>`,
      );
    });
  }

  // Line (break at missing values so gaps stay honest)
  if (hasLine) {
    const points = items.map((item, index) => {
      const value = safeNumber(item.line);
      if (value === null) return null;
      const clamped = Math.max(lineMin, Math.min(lineMax, value));
      const ratio = (clamped - lineMin) / (lineMax - lineMin || 1);
      return {
        x: left + band * (index + 0.5),
        y: bottom - ratio * plotH,
        value,
      };
    });
    let segment = [];
    const flush = () => {
      if (segment.length >= 2) {
        const d = segment.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(2)} ${p.y.toFixed(2)}`).join(' ');
        parts.push(`<path d="${d}" fill="none" stroke="var(--coral-500)" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" filter="url(#line-glow)" class="chart-line"></path>`);
      }
      segment = [];
    };
    points.forEach((point) => {
      if (point === null) flush();
      else segment.push(point);
    });
    flush();
    points.forEach((point) => {
      if (point === null) return;
      parts.push(
        `<circle cx="${point.x.toFixed(2)}" cy="${point.y.toFixed(2)}" r="3.7" fill="var(--paper-card)" stroke="var(--coral-500)" stroke-width="2.2" class="chart-dot"></circle>`,
      );
    });
  }

  const legend = `
    <div class="chart-legend">
      ${hasBars ? `<span class="legend-item"><span class="legend-swatch legend-bar"></span>${esc(barName)}</span>` : ''}
      ${hasLine ? `<span class="legend-item"><span class="legend-swatch legend-line"></span>${esc(lineName)}</span>` : ''}
    </div>
  `;

  return `
    <div class="chart-shell">
      ${legend}
      <div class="chart-wrap" data-chart-wrap>
        <svg class="chart-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(ariaLabel)}" preserveAspectRatio="xMidYMid meet">
          ${defs}
          ${parts.join('')}
        </svg>
        <div class="chart-tip" data-chart-tip hidden></div>
      </div>
    </div>
  `;
}

/** Attach hover/tap tooltips to every chart inside root. Safe to call repeatedly. */
export function wireCharts(root) {
  if (!root) return;
  root.querySelectorAll('[data-chart-wrap]').forEach((wrap) => {
    if (wrap.dataset.chartWired === '1') return;
    wrap.dataset.chartWired = '1';
    const tip = wrap.querySelector('[data-chart-tip]');
    if (!tip) return;

    const show = (hit, event) => {
      const html = hit.getAttribute('data-tip') || '';
      tip.innerHTML = html;
      tip.hidden = false;
      const wrapRect = wrap.getBoundingClientRect();
      const clientX = event && Number.isFinite(event.clientX) ? event.clientX : wrapRect.left + wrapRect.width / 2;
      const clientY = event && Number.isFinite(event.clientY) ? event.clientY : wrapRect.top + 30;
      const tipWidth = tip.offsetWidth || 170;
      let x = clientX - wrapRect.left;
      x = Math.max(tipWidth / 2 + 6, Math.min(wrapRect.width - tipWidth / 2 - 6, x));
      const y = Math.max(46, clientY - wrapRect.top - 8);
      tip.style.left = `${x}px`;
      tip.style.top = `${y}px`;
    };
    const hide = () => {
      tip.hidden = true;
    };

    const handleMove = (event) => {
      const target = event.target instanceof Element ? event.target.closest('[data-chart-hit]') : null;
      if (target && wrap.contains(target)) show(target, event);
      else hide();
    };
    wrap.addEventListener('pointermove', handleMove);
    wrap.addEventListener('pointerdown', handleMove);
    wrap.addEventListener('pointerleave', hide);
    wrap.addEventListener('pointercancel', hide);
  });
}

/** Tiny inline completion bar used in lists and cards. */
export function meter(value, { tone = 'green', label = '' } = {}) {
  const ratio = value === null || value === undefined ? 0 : Math.max(0, Math.min(1, Number(value) || 0));
  return `<div class="meter meter-${tone}" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(ratio * 100)}"${label ? ` aria-label="${esc(label)}"` : ''}><span style="width:${(ratio * 100).toFixed(1)}%"></span></div>`;
}
