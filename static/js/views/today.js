/* Today view: plan the day, quick-add goals, inline edit, complete, delete. */

import {
  api,
  toast,
  confirmDialog,
  esc,
  icon,
  formatLong,
  formatMedium,
  formatShort,
  formatTimestamp,
  addDays,
  relativeDayLabel,
  pct,
  plural,
  scoreWord,
  categoryColor,
  exportUrl,
  truncate,
  isTypingTarget,
  hasOpenModal,
} from '../util.js';
import { progressRing } from '../charts.js';

export async function renderToday(root, ctx, { date }) {
  const year = date.slice(0, 4);
  const [dayRes, yearlyRes] = await Promise.all([
    api(`/api/day/${encodeURIComponent(date)}`),
    api(`/api/yearly?year=${encodeURIComponent(year)}`),
  ]);

  let day = dayRes;
  let tomorrow = dayRes.tomorrow;
  const yearlyGoals = yearlyRes.goals || [];
  const yearlyById = new Map(yearlyGoals.map((goal) => [goal.id, goal]));
  const selectedLinks = new Set();
  let editingId = null;
  let editLinks = new Set();
  let quickBusy = false;
  let mutationBusy = false;

  ctx.setTitle(`Today · ${formatMedium(date)}`);

  const activeAnchors = () => yearlyGoals.filter((goal) => goal.status === 'active');
  const pendingGoals = () => day.goals.filter((goal) => goal.status === 'active');
  const completedGoals = () => day.goals.filter((goal) => goal.status === 'completed');

  function adoptDay(newDay, existsOverride) {
    const existsValue = existsOverride !== undefined ? existsOverride : true;
    day = { ...newDay, exists: existsValue, tomorrow: newDay.tomorrow || tomorrow };
  }

  function anchorChipHtml(anchor, selected, mode) {
    const attr = mode === 'edit' ? 'data-edit-link' : 'data-link-id';
    return `
      <button type="button" class="chip chip-btn anchor-chip${selected ? ' is-selected' : ''}" ${attr}="${esc(anchor.id)}"
        aria-pressed="${selected ? 'true' : 'false'}" title="${esc(anchor.category)} · ${esc(anchor.title)}">
        <span class="chip-dot" style="background:${categoryColor(anchor.category)}"></span>${esc(truncate(anchor.title, 28))}
      </button>`;
  }

  function quickAnchorChipsHtml() {
    const anchors = activeAnchors();
    if (!anchors.length) {
      return `<span class="muted small">No active anchors for ${esc(year)}. <a class="text-link" href="#/anchors/${esc(year)}">Create one</a> to link goals to.</span>`;
    }
    const sorted = [...anchors].sort((a, b) => a.category.localeCompare(b.category) || a.title.localeCompare(b.title));
    return sorted.map((anchor) => anchorChipHtml(anchor, selectedLinks.has(anchor.id), 'quick')).join('');
  }

  function editAnchorChipsHtml(goal) {
    const active = activeAnchors();
    const extras = (goal.linked_yearly_ids || [])
      .map((id) => yearlyById.get(id))
      .filter((anchor) => anchor && anchor.status !== 'active');
    const anchors = [...active, ...extras];
    if (!anchors.length) return '<span class="muted small">No anchors exist yet.</span>';
    return anchors
      .map((anchor) => anchorChipHtml(anchor, editLinks.has(anchor.id), 'edit'))
      .join('');
  }

  function anchorTagsHtml(goal) {
    const anchors = (goal.linked_yearly_ids || [])
      .map((id) => yearlyById.get(id))
      .filter(Boolean);
    if (!anchors.length) return '';
    return anchors
      .map(
        (anchor) => `
          <span class="anchor-tag" title="${esc(anchor.category)} · ${esc(anchor.title)}${anchor.status !== 'active' ? ` (${esc(anchor.status)})` : ''}">
            <span class="anchor-tag-dot" style="background:${categoryColor(anchor.category)}"></span>${esc(truncate(anchor.title, 32))}
          </span>`,
      )
      .join('');
  }

  function goalItemHtml(goal) {
    const status = goal.status;
    const classes = ['goal-item', `goal-${status}`];
    if (status === 'completed') classes.push('is-completed');
    if (status === 'carried') classes.push('is-carried');
    if (status === 'dropped') classes.push('is-dropped');
    const titleEsc = esc(goal.title);

    let checkHtml;
    if (status === 'active') {
      checkHtml = `<button type="button" class="goal-check" data-action="toggle" data-id="${esc(goal.id)}" role="checkbox" aria-checked="false" aria-label="Mark ${titleEsc} complete" title="Mark complete">${icon('check')}</button>`;
    } else if (status === 'completed') {
      checkHtml = `<button type="button" class="goal-check" data-action="toggle" data-id="${esc(goal.id)}" role="checkbox" aria-checked="true" aria-label="Move ${titleEsc} back to in progress" title="Move back to in progress">${icon('check')}</button>`;
    } else if (status === 'carried') {
      checkHtml = `<span class="goal-check goal-check-static" aria-hidden="true">${icon('arrow-right')}</span>`;
    } else {
      checkHtml = `<span class="goal-check goal-check-static" aria-hidden="true">${icon('x')}</span>`;
    }

    const meta = [];
    if (goal.carry_count > 0) {
      meta.push(`<span class="badge badge-amber" title="This goal has been rolled over ${goal.carry_count} time${goal.carry_count === 1 ? '' : 's'}">${icon('flame')} Carried ${goal.carry_count}×</span>`);
    }
    if (goal.carried_from) {
      meta.push(`<span class="badge badge-gray">From ${esc(formatShort(goal.carried_from))}</span>`);
    }
    if (status === 'carried') {
      meta.push(`<span class="badge badge-amber">${icon('arrow-right')} To ${esc(formatShort(goal.carried_to || tomorrow))}</span>`);
    }
    if (status === 'dropped') {
      meta.push('<span class="badge badge-gray">Dropped</span>');
    }
    const tags = anchorTagsHtml(goal);
    const reason = status === 'dropped' && goal.dropped_reason
      ? `<p class="goal-reason">${esc(goal.dropped_reason)}</p>`
      : '';

    const canEdit = status === 'active' || status === 'completed';
    const canDelete = status === 'active';
    const actions = canEdit || canDelete
      ? `<div class="goal-actions">
          ${canEdit ? `<button type="button" class="icon-btn" data-action="edit" data-id="${esc(goal.id)}" aria-label="Edit ${titleEsc}" title="Edit goal">${icon('edit')}</button>` : ''}
          ${canDelete ? `<button type="button" class="icon-btn danger" data-action="delete" data-id="${esc(goal.id)}" aria-label="Delete ${titleEsc}" title="Delete goal">${icon('trash')}</button>` : ''}
        </div>`
      : '';

    return `
      <li class="${classes.join(' ')}" data-goal-id="${esc(goal.id)}">
        ${checkHtml}
        <div class="goal-body">
          <p class="goal-title">${titleEsc}</p>
          ${meta.length || tags ? `<div class="goal-meta">${meta.join('')}${tags}</div>` : ''}
          ${reason}
        </div>
        ${actions}
      </li>`;
  }

  function inlineEditHtml(goal) {
    return `
      <li class="goal-item goal-item-editing" data-goal-id="${esc(goal.id)}">
        <form class="inline-edit" data-edit-form="${esc(goal.id)}" novalidate>
          <label class="sr-only" for="edit-title-${esc(goal.id)}">Goal title</label>
          <input class="input" id="edit-title-${esc(goal.id)}" name="edit-title" type="text" maxlength="280" value="${esc(goal.title)}" autocomplete="off" required>
          <div class="inline-edit-links">
            <span class="quick-links-label">Link to</span>
            <div class="chip-row">${editAnchorChipsHtml(goal)}</div>
          </div>
          <div class="inline-actions">
            <button type="button" class="btn btn-ghost btn-sm" data-action="cancel-edit">Cancel</button>
            <button type="submit" class="btn btn-primary btn-sm">Save changes</button>
          </div>
        </form>
      </li>`;
  }

  function goalsHtml() {
    const goals = day.goals;
    if (!goals.length) {
      return `
        <div class="empty-goals">
          <span class="empty-mark">${icon('sparkle')}</span>
          <h3>No goals yet for this day</h3>
          <p>Start with one small thing worth finishing. You can add more in a moment.</p>
          <button type="button" class="btn btn-soft btn-sm" data-focus-quick>${icon('plus')} Add your first goal</button>
        </div>`;
    }
    const active = goals.filter((goal) => goal.status === 'active');
    const closed = goals.filter((goal) => goal.status !== 'active');
    const closedOrder = { completed: 0, carried: 1, dropped: 2 };

    const activeHtml = active.length
      ? `<ul class="goal-list">${active
          .map((goal) => (editingId === goal.id ? inlineEditHtml(goal) : goalItemHtml(goal)))
          .join('')}</ul>`
      : `<div class="empty-goals compact">
          <p>${closed.length ? 'Nothing is in progress — everything here is closed or moved forward.' : 'Nothing in progress.'}</p>
        </div>`;

    const closedHtml = closed.length
      ? `<div class="goal-group closed-group">
          <div class="goal-group-head">
            <h3 class="goal-section-title">Closed &amp; moved</h3>
            <span class="goal-group-count">${closed.length}</span>
          </div>
          <ul class="goal-list">${closed
            .slice()
            .sort((a, b) => (closedOrder[a.status] ?? 9) - (closedOrder[b.status] ?? 9))
            .map((goal) => (editingId === goal.id ? inlineEditHtml(goal) : goalItemHtml(goal)))
            .join('')}</ul>
        </div>`
      : '';

    return `
      <div class="goal-group">
        <div class="goal-group-head">
          <h3 class="goal-section-title">In progress</h3>
          <span class="goal-group-count">${active.length}</span>
        </div>
        ${activeHtml}
      </div>
      ${closedHtml}`;
  }

  function renderGoalGroups() {
    const container = root.querySelector('#goal-groups');
    if (container) container.innerHTML = goalsHtml();
    const counts = root.querySelector('#goal-counts');
    if (counts) {
      const done = completedGoals().length;
      const total = day.goals.length;
      counts.innerHTML = total
        ? `<span class="count-pill">${done} of ${total} done</span><span class="count-pill is-open">${pendingGoals().length} open</span>`
        : '<span class="count-pill">Fresh page</span>';
    }
    const reviewCard = root.querySelector('#review-card');
    if (reviewCard) reviewCard.outerHTML = reviewCardHtml();
    updateReviewCta();
    if (editingId) {
      window.requestAnimationFrame(() => {
        const input = root.querySelector('.inline-edit input[name="edit-title"]');
        if (input) {
          input.focus();
          input.setSelectionRange(input.value.length, input.value.length);
        }
      });
    }
  }

  function renderQuickAnchors() {
    const container = root.querySelector('#quick-anchors');
    if (container) container.innerHTML = quickAnchorChipsHtml();
  }

  function pulseHtml() {
    const goals = day.goals;
    const total = goals.length;
    const done = goals.filter((goal) => goal.status === 'completed').length;
    const open = goals.filter((goal) => goal.status === 'active').length;
    const carried = goals.filter((goal) => goal.status === 'carried').length;
    const dropped = goals.filter((goal) => goal.status === 'dropped').length;
    const activeCarried = goals.filter((goal) => goal.status === 'active' && goal.carry_count > 0).length;
    const ratio = total ? done / total : null;
    const ring = progressRing({
      value: ratio ?? 0,
      size: 118,
      centerText: total ? pct(ratio) : '—',
      sub: total ? `${done} of ${total} done` : 'no goals yet',
      ariaLabel: total ? `${pct(ratio)} of goals complete` : 'No goals yet',
    });
    let note = '';
    if (total && open === 0 && carried === 0) note = 'Everything is closed. A clean finish.';
    else if (carried) note = `${carried} ${plural(carried, 'goal')} rolled to tomorrow.`;
    else if (activeCarried) note = 'Something here is on its second (or later) attempt. Keep it small.';
    else if (total) note = 'Small, finishable steps beat heroic lists.';
    return `
      <div class="card-head">
        <div>
          <p class="card-kicker">Day pulse</p>
          <h2>Progress</h2>
        </div>
      </div>
      <div class="pulse-top">
        ${ring}
        <div class="pulse-stats">
          <div class="pulse-stat"><span class="pulse-dot dot-green"></span><span class="pulse-stat-label">Done</span><strong>${done}</strong></div>
          <div class="pulse-stat"><span class="pulse-dot dot-open"></span><span class="pulse-stat-label">Open</span><strong>${open}</strong></div>
          <div class="pulse-stat"><span class="pulse-dot dot-amber"></span><span class="pulse-stat-label">Carried</span><strong>${carried}</strong></div>
          <div class="pulse-stat"><span class="pulse-dot dot-gray"></span><span class="pulse-stat-label">Dropped</span><strong>${dropped}</strong></div>
        </div>
      </div>
      ${note ? `<p class="pulse-note">${esc(note)}</p>` : ''}
    `;
  }

  function reviewCardHtml() {
    const review = day.review || {};
    const score = review.score;
    const hasDraft = Boolean(
      score !== null || (review.wins || '').trim() || (review.blockers || '').trim() || (review.notes || '').trim(),
    );
    const reviewHref = `#/review/${date}`;

    if (day.rollover_completed) {
      const scoreBlock = score
        ? `<div class="review-score-row">
            <span class="score-orb">${score}</span>
            <div><strong>${esc(scoreWord(score))}</strong><span>${score} out of 5</span></div>
          </div>`
        : '';
      const quote = review.wins
        ? `<blockquote class="review-quote">“${esc(truncate(review.wins, 150))}”</blockquote>`
        : review.notes
          ? `<blockquote class="review-quote">“${esc(truncate(review.notes, 150))}”</blockquote>`
          : '';
      return `
        <section class="review-card is-done" id="review-card" aria-labelledby="review-card-title">
          <p class="card-kicker">Evening review</p>
          <div class="review-done-head">
            <span class="review-check">${icon('check')}</span>
            <div>
              <h3 id="review-card-title">Day closed</h3>
              <p>Completed ${esc(formatTimestamp(day.finalized_at) || 'today')}</p>
            </div>
          </div>
          ${scoreBlock}
          ${quote}
          <div class="review-card-actions">
            <button type="button" class="btn btn-soft btn-sm" data-open-review>${icon('edit')} Open review</button>
            <span class="review-tomorrow-note">${icon('arrow-right')} Next: ${esc(formatShort(tomorrow))}</span>
          </div>
        </section>`;
    }

    if (hasDraft) {
      return `
        <section class="review-card is-draft" id="review-card" aria-labelledby="review-card-title">
          <p class="card-kicker">Evening review</p>
          <h3 id="review-card-title">Review in progress</h3>
          <p>You’ve started reflecting. Wrap up the rollover and close the day when it feels settled.</p>
          ${score ? `<div class="review-mini-score"><span>Score so far</span><strong>${score}/5 · ${esc(scoreWord(score))}</strong></div>` : ''}
          <button type="button" class="btn btn-primary" data-open-review>${icon('moon')} Continue review</button>
        </section>`;
    }

    return `
      <section class="review-card" id="review-card" aria-labelledby="review-card-title">
        <p class="card-kicker">Evening review</p>
        <h3 id="review-card-title">Close the day honestly.</h3>
        <p>Score the day, notice what worked, and decide what happens to anything unfinished. Tomorrow gets seeded in the same sitting.</p>
        <div class="review-steps-mini" aria-hidden="true">
          <span><b>1</b> Reflect</span><span><b>2</b> Roll over</span><span><b>3</b> Seed tomorrow</span>
        </div>
        <button type="button" class="btn btn-primary" data-open-review>${icon('moon')} Start end-of-day review</button>
      </section>`;
  }

  function anchorsMiniHtml() {
    const current = activeAnchors();
    if (!current.length) {
      return `
        <div class="card-head">
          <div><p class="card-kicker">Alignment</p><h2>Yearly anchors</h2></div>
        </div>
        <p class="side-empty">No active anchors for ${esc(year)} yet. Anchor your days to something larger.</p>
        <a class="btn btn-soft btn-sm btn-block" href="#/anchors/${esc(year)}">${icon('plus')} Add a yearly anchor</a>`;
    }
    const sorted = [...current].sort((a, b) => a.category.localeCompare(b.category) || a.title.localeCompare(b.title));
    const visible = sorted.slice(0, 5);
    const rows = visible
      .map((anchor) => {
        const linked = day.goals.filter((goal) => (goal.linked_yearly_ids || []).includes(anchor.id));
        const open = linked.filter((goal) => goal.status === 'active').length;
        const countLabel = linked.length ? `${linked.length} today` : '—';
        return `
          <li class="anchor-mini">
            <span class="anchor-mini-dot" style="background:${categoryColor(anchor.category)}"></span>
            <span class="anchor-mini-title" title="${esc(anchor.title)}">${esc(anchor.title)}</span>
            <span class="anchor-mini-count${open ? ' is-open' : ''}" title="${linked.length} goal${linked.length === 1 ? '' : 's'} linked today, ${open} still open">${countLabel}</span>
          </li>`;
      })
      .join('');
    const more = sorted.length > visible.length ? `<p class="side-more">+ ${sorted.length - visible.length} more active anchor${sorted.length - visible.length === 1 ? '' : 's'}</p>` : '';
    return `
      <div class="card-head">
        <div><p class="card-kicker">Alignment</p><h2>This year’s anchors</h2></div>
        <a class="text-link small" href="#/anchors/${esc(year)}">Manage</a>
      </div>
      <ul class="anchor-mini-list">${rows}</ul>
      ${more}`;
  }

  function updateLede() {
    const lede = root.querySelector('#today-lede');
    if (!lede) return;
    const pending = pendingGoals().length;
    const total = day.goals.length;
    const hasCarried = day.goals.some((goal) => goal.status === 'active' && goal.carry_count > 0);
    let text;
    if (day.rollover_completed) text = 'Closed with intention. Tomorrow has been seeded — rest well.';
    else if (!total) text = 'A blank page. What is one small step worth taking today?';
    else if (!pending) text = 'Everything on the list is closed. Finish the evening review whenever you’re ready.';
    else if (hasCarried) text = `${pending} open, including something carried over. Keep it small enough to finish today.`;
    else text = `${pending} open ${plural(pending, 'step')} left. Keep them small enough to finish before bed.`;
    lede.textContent = text;
  }

  function updateReviewCta() {
    const button = root.querySelector('#review-cta-top');
    if (!button) return;
    const pending = pendingGoals().length;
    if (day.rollover_completed) {
      button.className = 'btn btn-soft';
      button.innerHTML = `${icon('check')} Review completed`;
    } else {
      button.className = 'btn btn-primary';
      button.innerHTML = `${icon('moon')} End-of-day review${pending ? ` · ${pending} open` : ''}`;
    }
  }

  function renderSide() {
    const pulse = root.querySelector('#pulse-card');
    if (pulse) pulse.innerHTML = pulseHtml();
    const reviewCard = root.querySelector('#review-card');
    if (reviewCard) reviewCard.outerHTML = reviewCardHtml();
    const anchorsMini = root.querySelector('#anchors-mini');
    if (anchorsMini) anchorsMini.innerHTML = anchorsMiniHtml();
    updateReviewCta();
  }

  function renderAll() {
    updateLede();
    renderQuickAnchors();
    renderGoalGroups();
    renderSide();
  }

  async function reloadDay() {
    try {
      const fresh = await api(`/api/day/${encodeURIComponent(date)}`);
      adoptDay(fresh, fresh.exists);
      editingId = null;
      renderAll();
      return true;
    } catch {
      return false;
    }
  }

  function showQuickError(message) {
    const box = root.querySelector('#quick-error');
    if (!box) return;
    box.textContent = message;
    box.hidden = !message;
  }

  async function handleQuickSubmit(event) {
    event.preventDefault();
    if (quickBusy) return;
    const input = root.querySelector('#quick-title');
    const button = root.querySelector('#quick-submit');
    const title = (input.value || '').trim();
    if (!title) {
      showQuickError('Give your goal a short, clear title first.');
      input.focus();
      return;
    }
    showQuickError('');
    quickBusy = true;
    const originalLabel = button.innerHTML;
    button.disabled = true;
    button.innerHTML = 'Adding…';
    const wasComplete = day.rollover_completed;
    try {
      const result = await api(`/api/day/${encodeURIComponent(date)}/goals`, {
        method: 'POST',
        body: { title, linked_yearly_ids: Array.from(selectedLinks) },
      });
      adoptDay(result.day);
      input.value = '';
      selectedLinks.clear();
      if (result.reopened_review || (wasComplete && !day.rollover_completed)) {
        toast('Goal added. The completed review was reopened to include it.', 'info', { duration: 4200 });
      } else {
        toast('Goal added — one small step on the list.', 'success');
      }
      renderAll();
    } catch (error) {
      showQuickError(error.message);
      toast(error.message, 'error');
      if (error.status === 409 || error.status === 404) await reloadDay();
    } finally {
      quickBusy = false;
      button.disabled = false;
      button.innerHTML = originalLabel;
      input.focus();
    }
  }

  async function handleToggle(goalId) {
    if (mutationBusy) return;
    const goal = day.goals.find((item) => item.id === goalId);
    if (!goal || (goal.status !== 'active' && goal.status !== 'completed')) return;
    const wantCompleted = goal.status === 'active';
    mutationBusy = true;
    try {
      const result = await api(`/api/day/${encodeURIComponent(date)}/goals/${encodeURIComponent(goalId)}`, {
        method: 'PUT',
        body: { completed: wantCompleted },
      });
      adoptDay(result.day);
      if (result.reopened_review) {
        toast('Moved back to in progress. The completed review was reopened.', 'info', { duration: 4200 });
      } else if (wantCompleted) {
        const remaining = pendingGoals().length;
        toast(remaining ? 'Done — one step taken.' : 'Done — every goal on the list is closed.', 'success');
      } else {
        toast('Moved back to in progress.', 'info');
      }
      renderAll();
    } catch (error) {
      toast(error.message, 'error');
      if (error.status === 409 || error.status === 404) await reloadDay();
    } finally {
      mutationBusy = false;
    }
  }

  async function handleDelete(goalId) {
    const goal = day.goals.find((item) => item.id === goalId);
    if (!goal) return;
    const confirmed = await confirmDialog({
      title: 'Delete this goal?',
      message: `“${goal.title}” will be removed from ${formatMedium(date)}. This can’t be undone.`,
      confirmText: 'Delete goal',
      danger: true,
    });
    if (!confirmed) return;
    try {
      const result = await api(`/api/day/${encodeURIComponent(date)}/goals/${encodeURIComponent(goalId)}`, { method: 'DELETE' });
      adoptDay(result.day, result.exists);
      if (editingId === goalId) editingId = null;
      toast('Goal removed.', 'info');
      renderAll();
    } catch (error) {
      toast(error.message, 'error');
      if (error.status === 409 || error.status === 404) await reloadDay();
    }
  }

  async function handleEditSubmit(form) {
    const goalId = form.getAttribute('data-edit-form');
    const input = form.querySelector('input[name="edit-title"]');
    const title = (input.value || '').trim();
    if (!title) {
      toast('A goal needs a title.', 'error');
      input.focus();
      return;
    }
    const submit = form.querySelector('button[type="submit"]');
    if (submit) {
      submit.disabled = true;
      submit.textContent = 'Saving…';
    }
    try {
      const result = await api(`/api/day/${encodeURIComponent(date)}/goals/${encodeURIComponent(goalId)}`, {
        method: 'PUT',
        body: { title, linked_yearly_ids: Array.from(editLinks) },
      });
      adoptDay(result.day);
      editingId = null;
      editLinks = new Set();
      toast('Goal updated.');
      renderAll();
    } catch (error) {
      toast(error.message, 'error');
      if (submit) {
        submit.disabled = false;
        submit.textContent = 'Save changes';
      }
      if (error.status === 409 || error.status === 404) await reloadDay();
    }
  }

  /* ------------------------------------------------------------------ HTML shell */

  const relative = relativeDayLabel(date, ctx.today);
  const eyebrow = relative === 'Today' ? 'Today' : relative;
  const isToday = date === ctx.today;

  root.innerHTML = `
    <div class="page-head today-head">
      <div class="page-head-copy">
        <p class="eyebrow">${esc(eyebrow)}</p>
        <h1>${esc(formatLong(date))}</h1>
        <p class="lede" id="today-lede"></p>
      </div>
      <div class="head-actions">
        <div class="date-nav" role="group" aria-label="Choose a day">
          <button type="button" class="icon-btn" data-nav-date="-1" aria-label="Previous day" title="Previous day">${icon('chevron-left')}</button>
          <input type="date" id="today-date-input" value="${esc(date)}" aria-label="Jump to date">
          <button type="button" class="icon-btn" data-nav-date="1" aria-label="Next day" title="Next day">${icon('chevron-right')}</button>
          ${isToday ? '' : `<button type="button" class="date-nav-today" data-go-today>Today</button>`}
        </div>
        <a class="btn btn-ghost btn-sm digest-btn" href="${exportUrl('day', date)}" download title="Download this day as a Markdown digest">${icon('download')} Day digest</a>
        <button type="button" class="btn btn-primary" id="review-cta-top" data-open-review></button>
      </div>
    </div>

    <div class="today-grid">
      <div class="stack">
        <section class="card quick-add-card" aria-label="Quick add a goal">
          <form id="quick-add-form" class="quick-add-form" autocomplete="off" novalidate>
            <div class="quick-row">
              <div class="quick-input-wrap">
                <span class="quick-plus" aria-hidden="true">${icon('plus')}</span>
                <label class="sr-only" for="quick-title">Add a daily goal</label>
                <input id="quick-title" class="input quick-input" type="text" maxlength="280" placeholder="Add a small, finishable goal for this day…" aria-describedby="quick-hint">
              </div>
              <button type="submit" class="btn btn-primary quick-submit" id="quick-submit">${icon('plus')} Add goal</button>
            </div>
            <div class="quick-links">
              <span class="quick-links-label">Link to anchor</span>
              <div class="chip-row" id="quick-anchors" role="group" aria-label="Link this goal to yearly anchors"></div>
              <span class="kbd-hint" id="quick-hint"><kbd>N</kbd> to focus · <kbd>Enter</kbd> to add</span>
            </div>
          </form>
          <div class="field-error quick-error" id="quick-error" role="alert" hidden></div>
        </section>

        <section class="card goals-card" aria-labelledby="goals-title">
          <div class="card-head">
            <div>
              <p class="card-kicker">The day’s steps</p>
              <h2 id="goals-title">Daily goals</h2>
            </div>
            <div class="goal-counts" id="goal-counts"></div>
          </div>
          <div id="goal-groups"></div>
        </section>
      </div>

      <aside class="today-side stack" aria-label="Day summary">
        <section class="card pulse-card" id="pulse-card" aria-label="Day progress"></section>
        <div id="review-card-slot"></div>
        <section class="card anchors-mini-card" id="anchors-mini" aria-label="Yearly anchors linked today"></section>
      </aside>
    </div>
  `;

  // The review card is replaced via outerHTML, so keep a stable placeholder parent.
  const reviewSlot = root.querySelector('#review-card-slot');
  reviewSlot.innerHTML = reviewCardHtml();

  renderAll();

  /* ------------------------------------------------------------------ events */

  root.addEventListener('click', async (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;

    const openReview = target.closest('[data-open-review]');
    if (openReview) {
      ctx.go(`/review/${date}`);
      return;
    }
    const navDate = target.closest('[data-nav-date]');
    if (navDate) {
      ctx.go(`/today/${addDays(date, Number(navDate.getAttribute('data-nav-date')) || 0)}`);
      return;
    }
    if (target.closest('[data-go-today]')) {
      ctx.go(`/today/${ctx.today}`);
      return;
    }
    if (target.closest('[data-focus-quick]')) {
      root.querySelector('#quick-title')?.focus();
      return;
    }
    const quickChip = target.closest('[data-link-id]');
    if (quickChip) {
      const id = quickChip.getAttribute('data-link-id');
      if (selectedLinks.has(id)) selectedLinks.delete(id);
      else selectedLinks.add(id);
      const selected = selectedLinks.has(id);
      quickChip.classList.toggle('is-selected', selected);
      quickChip.setAttribute('aria-pressed', selected ? 'true' : 'false');
      return;
    }
    const editChip = target.closest('[data-edit-link]');
    if (editChip) {
      const id = editChip.getAttribute('data-edit-link');
      if (editLinks.has(id)) editLinks.delete(id);
      else editLinks.add(id);
      const selected = editLinks.has(id);
      editChip.classList.toggle('is-selected', selected);
      editChip.setAttribute('aria-pressed', selected ? 'true' : 'false');
      return;
    }
    const actionButton = target.closest('[data-action]');
    if (actionButton) {
      const action = actionButton.getAttribute('data-action');
      const id = actionButton.getAttribute('data-id');
      if (action === 'toggle') {
        await handleToggle(id);
      } else if (action === 'delete') {
        await handleDelete(id);
      } else if (action === 'edit') {
        const goal = day.goals.find((item) => item.id === id);
        if (!goal) return;
        editingId = id;
        editLinks = new Set(goal.linked_yearly_ids || []);
        renderGoalGroups();
      } else if (action === 'cancel-edit') {
        editingId = null;
        editLinks = new Set();
        renderGoalGroups();
      }
    }
  });

  root.addEventListener('submit', async (event) => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) return;
    if (form.id === 'quick-add-form') {
      await handleQuickSubmit(event);
    } else if (form.matches('[data-edit-form]')) {
      event.preventDefault();
      await handleEditSubmit(form);
    }
  });

  root.addEventListener('change', (event) => {
    const target = event.target;
    if (target instanceof HTMLInputElement && target.id === 'today-date-input') {
      const value = target.value;
      if (/^\d{4}-\d{2}-\d{2}$/.test(value)) ctx.go(`/today/${value}`);
      else target.value = date;
    }
  });

  root.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && event.target instanceof Element && event.target.closest('.inline-edit')) {
      event.preventDefault();
      editingId = null;
      editLinks = new Set();
      renderGoalGroups();
    }
  });

  function handleGlobalKeydown(event) {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
    if (hasOpenModal() || isTypingTarget(event.target)) return;
    if (event.key === 'n' || event.key === 'N') {
      const input = root.querySelector('#quick-title');
      if (input) {
        event.preventDefault();
        input.focus();
        input.select();
      }
    }
  }
  document.addEventListener('keydown', handleGlobalKeydown);

  return () => {
    document.removeEventListener('keydown', handleGlobalKeydown);
  };
}
