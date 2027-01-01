/* Yearly anchors: the directions that give daily goals their shape. */

import {
  api,
  toast,
  confirmDialog,
  openModal,
  esc,
  icon,
  formatMedium,
  formatTimestamp,
  pct,
  plural,
  categoryColor,
  exportUrl,
  isTypingTarget,
  hasOpenModal,
} from '../util.js';
import { meter } from '../charts.js';

const FILTERS = [
  { key: 'current', label: 'Current' },
  { key: 'active', label: 'Active' },
  { key: 'completed', label: 'Completed' },
  { key: 'archived', label: 'Archived' },
];

const STATUS_ORDER = { active: 0, completed: 1, archived: 2 };
const STATUS_LABELS = { active: 'Active', completed: 'Completed', archived: 'Archived' };
const SUGGESTED_CATEGORIES = [
  'Health',
  'Craft',
  'Learning',
  'Relationships',
  'Career',
  'Finance',
  'Creativity',
  'Home',
  'Community',
  'General',
];

export async function renderAnchors(root, ctx, { year }) {
  let goals = [];

  let loaded = await api(`/api/yearly?year=${encodeURIComponent(year)}`);
  goals = loaded.goals || [];

  let filter = 'current';
  let tagFilter = '';
  let search = '';
  let actionBusy = false;

  const yearNumber = Number(year);
  const todayYear = ctx.today.slice(0, 4);

  ctx.setTitle(`Yearly Anchors · ${year}`);

  const countByStatus = (status) => goals.filter((goal) => goal.status === status).length;
  const allTags = () => {
    const seen = new Map();
    for (const goal of goals) {
      for (const tag of goal.tags || []) {
        const key = tag.toLocaleLowerCase();
        if (!seen.has(key)) seen.set(key, tag);
      }
    }
    return Array.from(seen.values()).sort((a, b) => a.localeCompare(b));
  };

  function ensureTagFilter() {
    const available = allTags().map((tag) => tag.toLocaleLowerCase());
    if (tagFilter && !available.includes(tagFilter.toLocaleLowerCase())) tagFilter = '';
  }

  function filteredGoals() {
    const query = search.trim().toLocaleLowerCase();
    const tagKey = tagFilter.toLocaleLowerCase();
    return goals
      .filter((goal) => {
        if (filter === 'current') {
          if (goal.status === 'archived') return false;
        } else if (goal.status !== filter) {
          return false;
        }
        if (tagKey && !(goal.tags || []).some((tag) => tag.toLocaleLowerCase() === tagKey)) return false;
        if (query) {
          const haystack = [
            goal.title,
            goal.description,
            goal.target_metric,
            goal.category,
            ...(goal.tags || []),
          ]
            .join(' ')
            .toLocaleLowerCase();
          if (!haystack.includes(query)) return false;
        }
        return true;
      })
      .sort(
        (a, b) =>
          (STATUS_ORDER[a.status] ?? 9) - (STATUS_ORDER[b.status] ?? 9) ||
          a.category.localeCompare(b.category) ||
          a.title.localeCompare(b.title),
      );
  }

  function summaryHtml() {
    const active = countByStatus('active');
    const completed = countByStatus('completed');
    const archived = countByStatus('archived');
    const linked = goals.reduce((total, goal) => total + (goal.stats?.total_goals || 0), 0);
    const completedLinked = goals.reduce((total, goal) => total + (goal.stats?.completed_goals || 0), 0);
    const openLinked = goals.reduce((total, goal) => total + (goal.stats?.active_goals || 0), 0);
    const carried = goals.reduce((total, goal) => total + (goal.stats?.carried_goals || 0), 0);
    const dropped = goals.reduce((total, goal) => total + (goal.stats?.dropped_goals || 0), 0);
    const linkedRate = linked ? completedLinked / linked : null;

    return `
      <article class="summary-card">
        <span class="summary-icon summary-icon-green">${icon('anchor')}</span>
        <div>
          <p class="summary-label">Active anchors</p>
          <p class="summary-value">${active}</p>
          <p class="summary-sub">${completed} completed · ${archived} archived</p>
        </div>
      </article>
      <article class="summary-card">
        <span class="summary-icon summary-icon-coral">${icon('link')}</span>
        <div>
          <p class="summary-label">Linked daily goals</p>
          <p class="summary-value">${linked}</p>
          <p class="summary-sub">${linked ? `${openLinked} open · ${completedLinked} completed` : 'No daily links yet'}</p>
        </div>
      </article>
      <article class="summary-card">
        <span class="summary-icon summary-icon-amber">${icon('check')}</span>
        <div>
          <p class="summary-label">Linked completion</p>
          <p class="summary-value">${linked ? pct(linkedRate) : '—'}</p>
          <p class="summary-sub">${linked ? `${completedLinked} of ${linked} linked ${plural(linked, 'goal')}` : 'Link goals to see movement'}</p>
        </div>
      </article>
      <article class="summary-card">
        <span class="summary-icon summary-icon-ink">${icon('flame')}</span>
        <div>
          <p class="summary-label">Rolled over</p>
          <p class="summary-value">${carried}</p>
          <p class="summary-sub">${dropped} dropped · carried forward</p>
        </div>
      </article>
    `;
  }

  function tabsHtml() {
    const counts = {
      current: countByStatus('active') + countByStatus('completed'),
      active: countByStatus('active'),
      completed: countByStatus('completed'),
      archived: countByStatus('archived'),
    };
    return FILTERS.map(
      (item) => `
        <button type="button" class="filter-tab${filter === item.key ? ' is-active' : ''}" data-anchor-filter="${item.key}"
          aria-pressed="${filter === item.key ? 'true' : 'false'}">
          ${esc(item.label)} <span class="filter-tab-count">${counts[item.key]}</span>
        </button>`,
    ).join('');
  }

  function renderTabs() {
    const tabs = root.querySelector('#anchor-filter-tabs');
    if (tabs) tabs.innerHTML = tabsHtml();
  }

  function renderTagOptions() {
    ensureTagFilter();
    const select = root.querySelector('#anchor-tag-filter');
    if (!select) return;
    const tags = allTags();
    select.innerHTML = [
      `<option value="">All tags</option>`,
      ...tags.map((tag) => `<option value="${esc(tag)}">${esc(tag)}</option>`),
    ].join('');
    select.value = tags.find((tag) => tag.toLocaleLowerCase() === tagFilter.toLocaleLowerCase()) || '';
    select.disabled = tags.length === 0;
  }

  function updateClearButton() {
    const button = root.querySelector('#anchor-clear-filters');
    if (!button) return;
    button.hidden = filter === 'current' && !tagFilter && !search.trim();
  }

  function statusPillHtml(status) {
    if (status === 'completed') return `<span class="status-pill is-done">${icon('check')} Completed</span>`;
    if (status === 'archived') return `<span class="status-pill is-muted">${icon('archive')} Archived</span>`;
    return `<span class="status-pill is-open">${icon('clock')} Active</span>`;
  }

  function badgeBreakdownHtml(stats) {
    const badges = [];
    if (stats?.active_goals) badges.push(`<span class="badge badge-gray">${stats.active_goals} open</span>`);
    if (stats?.carried_goals) badges.push(`<span class="badge badge-amber">${icon('flame')} ${stats.carried_goals} carried</span>`);
    if (stats?.dropped_goals) badges.push(`<span class="badge badge-gray">${stats.dropped_goals} dropped</span>`);
    return badges.length ? `<div class="anchor-goal-badges">${badges.join('')}</div>` : '';
  }

  function anchorCardHtml(goal) {
    const stats = goal.stats || {};
    const linked = stats.total_goals || 0;
    const rate = stats.completion_rate;
    const color = categoryColor(goal.category);
    const filterLabel = STATUS_LABELS[goal.status] || goal.status;
    const actionButtons = [
      `<button type="button" class="btn btn-ghost btn-sm" data-anchor-action="edit" data-id="${esc(goal.id)}">${icon('edit')} Edit</button>`,
    ];
    if (goal.status === 'active') {
      actionButtons.push(
        `<button type="button" class="btn btn-soft btn-sm" data-anchor-action="complete" data-id="${esc(goal.id)}">${icon('check')} Mark complete</button>`,
        `<button type="button" class="btn btn-ghost btn-sm" data-anchor-action="archive" data-id="${esc(goal.id)}">${icon('archive')} Archive</button>`,
      );
    } else if (goal.status === 'completed') {
      actionButtons.push(
        `<button type="button" class="btn btn-ghost btn-sm" data-anchor-action="reopen" data-id="${esc(goal.id)}">${icon('undo')} Reopen</button>`,
        `<button type="button" class="btn btn-ghost btn-sm" data-anchor-action="archive" data-id="${esc(goal.id)}">${icon('archive')} Archive</button>`,
      );
    } else {
      actionButtons.push(
        `<button type="button" class="btn btn-soft btn-sm" data-anchor-action="restore" data-id="${esc(goal.id)}">${icon('undo')} Restore</button>`,
      );
    }

    const dashboardDate = ctx.today.startsWith(`${year}-`) ? ctx.today : `${year}-01-01`;
    const tagHtml = (goal.tags || []).length
      ? `<div class="anchor-tags">${goal.tags.map((tag) => `<span class="tag-chip">#${esc(tag)}</span>`).join('')}</div>`
      : '';

    return `
      <article class="anchor-card anchor-status-${esc(goal.status)}" data-anchor-id="${esc(goal.id)}" aria-label="${esc(goal.title)} — ${esc(filterLabel)} anchor">
        <div class="anchor-card-top">
          <span class="anchor-theme">
            <span class="anchor-theme-dot" style="background:${color}"></span>
            <span>${esc(goal.category || 'General')}</span>
          </span>
          ${statusPillHtml(goal.status)}
        </div>
        <h3 class="anchor-title">${esc(goal.title)}</h3>
        ${goal.target_metric ? `<p class="anchor-target"><span class="anchor-target-label">Target</span><span>${esc(goal.target_metric)}</span></p>` : ''}
        ${goal.description ? `<p class="anchor-desc">${esc(goal.description)}</p>` : ''}
        ${tagHtml}
        <div class="anchor-progress">
          <div class="anchor-progress-head">
            <span>${linked ? `${pct(rate)} linked-goal completion` : 'No linked daily goals yet'}</span>
            <span class="anchor-progress-fraction">${linked ? `${stats.completed_goals || 0} / ${linked}` : '—'}</span>
          </div>
          ${meter(rate, { tone: 'green', label: linked ? `${pct(rate)} of linked daily goals completed` : 'No linked daily goals' })}
        </div>
        <div class="anchor-meta-row">
          <span class="anchor-meta">${icon('link')} ${linked} linked ${plural(linked, 'goal')}</span>
          <span class="anchor-meta">${icon('calendar')} ${stats.linked_days || 0} ${plural(stats.linked_days || 0, 'day')}</span>
          ${stats.last_linked_date ? `<span class="anchor-meta">Last linked ${esc(formatMedium(stats.last_linked_date))}</span>` : ''}
          ${goal.updated_at ? `<span class="anchor-meta anchor-updated" title="Last edited ${esc(formatTimestamp(goal.updated_at))}">${icon('clock')} ${esc(formatTimestamp(goal.updated_at))}</span>` : ''}
        </div>
        ${badgeBreakdownHtml(stats)}
        <div class="anchor-card-foot">
          <div class="anchor-card-actions">${actionButtons.join('')}</div>
          <a class="text-link small anchor-dash-link" href="#/dashboard/year/${esc(dashboardDate)}">${icon('dashboard')} Dashboard</a>
        </div>
      </article>`;
  }

  function emptyListHtml() {
    const noneAtAll = goals.length === 0;
    const filtered = filter !== 'current' || Boolean(tagFilter) || Boolean(search.trim());
    if (noneAtAll) {
      return `
        <div class="empty-state anchor-empty">
          <span class="empty-mark">${icon('anchor')}</span>
          <h3>No yearly anchors for ${esc(year)} yet</h3>
          <p>Anchors are the handful of directions you want the year to point toward. Add one or two, then link daily goals to them as you go.</p>
          <button type="button" class="btn btn-primary" data-add-anchor>${icon('plus')} Create an anchor</button>
        </div>`;
    }
    if (filtered) {
      return `
        <div class="empty-state anchor-empty is-compact">
          <span class="empty-mark">${icon('search')}</span>
          <h3>No anchors match this view</h3>
          <p>Try a different status, tag or search term.</p>
          <button type="button" class="btn btn-soft btn-sm" data-clear-anchor-filters>${icon('undo')} Clear filters</button>
        </div>`;
    }
    return `
      <div class="empty-state anchor-empty is-compact">
        <span class="empty-mark">${icon('plus')}</span>
        <h3>Nothing here yet</h3>
        <p>Create an anchor for this year to get started.</p>
        <button type="button" class="btn btn-primary btn-sm" data-add-anchor>${icon('plus')} Create an anchor</button>
      </div>`;
  }

  function renderList() {
    const list = root.querySelector('#anchor-list');
    const count = root.querySelector('#anchor-result-count');
    if (!list) return;
    const visible = filteredGoals();
    if (count) {
      const total = goals.length;
      const filtered = filter !== 'current' || Boolean(tagFilter) || Boolean(search.trim());
      count.textContent = total
        ? `${visible.length} of ${total} ${plural(total, 'anchor')}${filtered ? ' shown' : ''}`
        : 'No anchors yet';
    }
    list.innerHTML = visible.length ? `<div class="anchor-grid">${visible.map(anchorCardHtml).join('')}</div>` : emptyListHtml();
    updateClearButton();
  }

  function renderDynamic() {
    ensureTagFilter();
    const summary = root.querySelector('#anchor-summary');
    if (summary) summary.innerHTML = summaryHtml();
    renderTabs();
    renderTagOptions();
    renderList();
  }

  async function reload({ silent = false } = {}) {
    try {
      const fresh = await api(`/api/yearly?year=${encodeURIComponent(year)}`);
      goals = fresh.goals || [];
      renderDynamic();
      return true;
    } catch (error) {
      if (silent) toast(error.message, 'error');
      else throw error;
      return false;
    }
  }

  /* ------------------------------------------------------------------ modal */

  function anchorModalHtml(goal, isEdit) {
    const value = {
      title: goal?.title || '',
      category: goal?.category || '',
      year: goal?.year ?? yearNumber,
      target_metric: goal?.target_metric || '',
      tags: (goal?.tags || []).join(', '),
      description: goal?.description || '',
    };
    return `
      <form id="anchor-form" class="form-grid" autocomplete="off" novalidate>
        <div class="field field-wide">
          <label class="field-label" for="anchor-title">Anchor title <span class="req" aria-hidden="true">*</span></label>
          <input class="input" id="anchor-title" name="title" type="text" maxlength="300" required
            value="${esc(value.title)}" placeholder="e.g. Move my body five times a week" data-autofocus>
          <p class="field-hint">A direction, not a to-do. Keep it memorable and human.</p>
        </div>
        <div class="field">
          <label class="field-label" for="anchor-category">Theme / category</label>
          <input class="input" id="anchor-category" name="category" type="text" maxlength="60" list="anchor-category-suggestions"
            value="${esc(value.category)}" placeholder="General">
          <datalist id="anchor-category-suggestions">
            ${SUGGESTED_CATEGORIES.map((name) => `<option value="${esc(name)}"></option>`).join('')}
          </datalist>
        </div>
        <div class="field">
          <label class="field-label" for="anchor-year">Year</label>
          <input class="input" id="anchor-year" name="year" type="number" min="1900" max="2200" step="1" value="${esc(value.year)}">
        </div>
        <div class="field field-wide">
          <label class="field-label" for="anchor-target">Target metric <span class="muted">(optional)</span></label>
          <input class="input" id="anchor-target" name="target_metric" type="text" maxlength="160"
            value="${esc(value.target_metric)}" placeholder="e.g. 200 active days, 24 books, 1 launch">
          <p class="field-hint">A simple way to know how the year is going. Words or numbers both work.</p>
        </div>
        <div class="field field-wide">
          <label class="field-label" for="anchor-tags">Tags <span class="muted">(optional, comma separated)</span></label>
          <input class="input" id="anchor-tags" name="tags" type="text" maxlength="260"
            value="${esc(value.tags)}" placeholder="health, energy, morning">
        </div>
        <div class="field field-wide">
          <label class="field-label" for="anchor-description">Why it matters <span class="muted">(optional)</span></label>
          <textarea class="textarea" id="anchor-description" name="description" rows="4" maxlength="2000"
            placeholder="A line or two for your future self about why this anchor belongs in your year.">${esc(value.description)}</textarea>
        </div>
        <div class="form-error field-wide" id="anchor-form-error" role="alert" hidden></div>
        ${isEdit ? `<p class="field-hint field-wide">Status changes are handled with the buttons on the card — archive, complete, reopen or restore anytime.</p>` : ''}
      </form>`;
  }

  function openAnchorModal(goal = null) {
    const isEdit = Boolean(goal);
    let closeModal = null;
    openModal({
      title: isEdit ? 'Edit anchor' : 'New yearly anchor',
      eyebrow: isEdit ? `${year} · ${STATUS_LABELS[goal.status] || goal.status}` : `${year} · Set a direction`,
      size: 'lg',
      body: anchorModalHtml(goal, isEdit),
      footer: `
        <button type="button" class="btn btn-ghost" data-modal-close>Cancel</button>
        <button type="submit" class="btn btn-primary" form="anchor-form" id="anchor-submit">${icon('check')} ${isEdit ? 'Save changes' : 'Create anchor'}</button>
      `,
      onMount({ el, close }) {
        closeModal = close;
        const form = el.querySelector('#anchor-form');
        const errorBox = el.querySelector('#anchor-form-error');
        const submit = el.querySelector('#anchor-submit');
        const defaultSubmit = submit.innerHTML;

        const showError = (message) => {
          errorBox.textContent = message;
          errorBox.hidden = !message;
        };

        form.addEventListener('submit', async (event) => {
          event.preventDefault();
          if (submit.disabled) return;
          showError('');
          const elements = form.elements;
          const payload = {
            title: (elements.title.value || '').trim(),
            category: (elements.category.value || '').trim(),
            target_metric: (elements.target_metric.value || '').trim(),
            tags: (elements.tags.value || '').trim(),
            description: (elements.description.value || '').trim(),
          };
          const yearValue = Number(elements.year.value);
          if (!payload.title) {
            showError('Give the anchor a title first.');
            elements.title.focus();
            return;
          }
          if (!Number.isInteger(yearValue) || yearValue < 1900 || yearValue > 2200) {
            showError('Year must be a whole number between 1900 and 2200.');
            elements.year.focus();
            return;
          }
          payload.year = yearValue;

          submit.disabled = true;
          submit.innerHTML = 'Saving…';
          try {
            const result = await api(isEdit ? `/api/yearly/${encodeURIComponent(goal.id)}` : '/api/yearly', {
              method: isEdit ? 'PATCH' : 'POST',
              body: payload,
            });
            const saved = result.goal;
            closeModal?.('saved');
            toast(isEdit ? 'Anchor updated.' : 'Anchor created — a direction for the year.', 'success');
            if (String(saved.year) !== String(year)) {
              ctx.go(`/anchors/${saved.year}`);
            } else {
              await reload({ silent: true });
            }
          } catch (error) {
            showError(error.message || 'Could not save this anchor.');
            submit.disabled = false;
            submit.innerHTML = defaultSubmit;
          }
        });
      },
      onClose() {
        closeModal = null;
      },
    });
  }

  /* ------------------------------------------------------------------ actions */

  async function setStatus(goal, status) {
    if (actionBusy) return;
    actionBusy = true;
    try {
      await api(`/api/yearly/${encodeURIComponent(goal.id)}`, { method: 'PATCH', body: { status } });
      const messages = {
        completed: 'Anchor marked complete.',
        active: goal.status === 'archived' ? 'Anchor restored.' : 'Anchor reopened.',
        archived: 'Anchor archived — still here if you need it.',
      };
      toast(messages[status] || 'Anchor updated.', status === 'archived' ? 'info' : 'success');
      await reload({ silent: true });
    } catch (error) {
      toast(error.message, 'error');
      if (error.status === 404 || error.status === 409) await reload({ silent: true });
    } finally {
      actionBusy = false;
    }
  }

  async function handleAnchorAction(action, goalId) {
    const goal = goals.find((item) => item.id === goalId);
    if (!goal) return;
    if (action === 'edit') {
      openAnchorModal(goal);
      return;
    }
    if (action === 'archive') {
      const confirmed = await confirmDialog({
        title: 'Archive this anchor?',
        message: `“${goal.title}” will move to Archived for ${year}. You can restore it anytime, and its history stays intact.`,
        confirmText: 'Archive anchor',
        danger: false,
      });
      if (!confirmed) return;
      await setStatus(goal, 'archived');
      return;
    }
    if (action === 'complete') {
      const confirmed = await confirmDialog({
        title: 'Mark this anchor complete?',
        message: `“${goal.title}” will be marked complete for ${year}. Daily goals linked to it stay linked, and you can reopen it later.`,
        confirmText: 'Mark complete',
        danger: false,
      });
      if (!confirmed) return;
      await setStatus(goal, 'completed');
      return;
    }
    if (action === 'reopen') {
      await setStatus(goal, 'active');
      return;
    }
    if (action === 'restore') {
      await setStatus(goal, 'active');
    }
  }

  function resetFilters() {
    filter = 'current';
    tagFilter = '';
    search = '';
    const searchInput = root.querySelector('#anchor-search');
    if (searchInput) searchInput.value = '';
    renderTabs();
    renderTagOptions();
    renderList();
  }

  /* ------------------------------------------------------------------ shell */

  root.innerHTML = `
    <div class="page-head anchors-head">
      <div class="page-head-copy">
        <p class="eyebrow">Yearly anchors</p>
        <h1>What matters in <span class="year-accent">${esc(year)}</span></h1>
        <p class="lede">The handful of directions that make daily goals feel like part of something larger. Link daily steps to these and let the year take shape — slowly, honestly.</p>
      </div>
      <div class="head-actions">
        <div class="date-nav year-nav" role="group" aria-label="Choose a year">
          <button type="button" class="icon-btn" data-year-step="-1" aria-label="Previous year" title="Previous year">${icon('chevron-left')}</button>
          <input type="number" id="anchors-year-input" value="${esc(year)}" min="1900" max="2200" step="1" aria-label="Year">
          <button type="button" class="icon-btn" data-year-step="1" aria-label="Next year" title="Next year">${icon('chevron-right')}</button>
          ${year === todayYear ? '' : `<button type="button" class="date-nav-today" data-year-today>This year</button>`}
        </div>
        <a class="btn btn-ghost btn-sm" href="${exportUrl('year', year)}" download title="Download the ${esc(year)} anchors and activity digest">${icon('download')} ${esc(year)} digest</a>
        <button type="button" class="btn btn-primary" data-add-anchor>${icon('plus')} New anchor</button>
      </div>
    </div>

    <div class="anchor-summary-grid" id="anchor-summary" aria-label="Anchor summary"></div>

    <section class="card anchor-catalog" aria-labelledby="anchor-catalog-title">
      <div class="card-head">
        <div>
          <p class="card-kicker">The year’s commitments</p>
          <h2 id="anchor-catalog-title">Anchor catalog</h2>
        </div>
      </div>
      <div class="anchor-toolbar">
        <div class="filter-tabs" id="anchor-filter-tabs" role="group" aria-label="Filter anchors by status"></div>
        <div class="toolbar-controls">
          <div class="select-wrap">
            <label class="sr-only" for="anchor-tag-filter">Filter by tag</label>
            <select class="select" id="anchor-tag-filter"></select>
          </div>
          <div class="search-wrap">
            <span class="search-icon" aria-hidden="true">${icon('search')}</span>
            <label class="sr-only" for="anchor-search">Search anchors</label>
            <input class="input search-input" id="anchor-search" type="search" placeholder="Search anchors…" autocomplete="off">
          </div>
          <button type="button" class="btn btn-ghost btn-sm" id="anchor-clear-filters" hidden>${icon('x')} Clear</button>
        </div>
      </div>
      <p class="anchor-result-count" id="anchor-result-count" aria-live="polite"></p>
      <div id="anchor-list"></div>
    </section>

    <p class="anchors-footnote muted small">${icon('sparkle')} Anchors guide attention — they are not a scorecard. Archive what no longer fits and keep the list short enough to remember.</p>
  `;

  renderDynamic();

  /* ------------------------------------------------------------------ events */

  root.addEventListener('click', async (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;

    if (target.closest('[data-add-anchor]')) {
      openAnchorModal(null);
      return;
    }
    const actionButton = target.closest('[data-anchor-action]');
    if (actionButton) {
      await handleAnchorAction(
        actionButton.getAttribute('data-anchor-action'),
        actionButton.getAttribute('data-id'),
      );
      return;
    }
    const filterButton = target.closest('[data-anchor-filter]');
    if (filterButton) {
      filter = filterButton.getAttribute('data-anchor-filter') || 'current';
      renderTabs();
      renderList();
      return;
    }
    if (target.closest('[data-clear-anchor-filters]') || target.closest('#anchor-clear-filters')) {
      resetFilters();
      return;
    }
    const yearStep = target.closest('[data-year-step]');
    if (yearStep) {
      const nextYear = yearNumber + (Number(yearStep.getAttribute('data-year-step')) || 0);
      if (nextYear >= 1900 && nextYear <= 2200) ctx.go(`/anchors/${nextYear}`);
      return;
    }
    if (target.closest('[data-year-today]')) {
      ctx.go(`/anchors/${todayYear}`);
    }
  });

  root.addEventListener('input', (event) => {
    const target = event.target;
    if (target instanceof HTMLInputElement && target.id === 'anchor-search') {
      search = target.value;
      renderList();
    }
  });

  root.addEventListener('change', (event) => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    if (target.id === 'anchor-tag-filter' && target instanceof HTMLSelectElement) {
      tagFilter = target.value;
      renderList();
      return;
    }
    if (target.id === 'anchors-year-input' && target instanceof HTMLInputElement) {
      const value = Number(target.value);
      if (Number.isInteger(value) && value >= 1900 && value <= 2200) ctx.go(`/anchors/${value}`);
      else target.value = year;
    }
  });

  function handleGlobalKeydown(event) {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
    if (hasOpenModal() || isTypingTarget(event.target)) return;
    if (event.key === 'n' || event.key === 'N') {
      event.preventDefault();
      openAnchorModal(null);
    }
  }
  document.addEventListener('keydown', handleGlobalKeydown);

  return () => {
    document.removeEventListener('keydown', handleGlobalKeydown);
  };
}
