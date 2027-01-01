/* End-of-day review: reflect, resolve unfinished goals one by one, seed tomorrow. */

import {
  api,
  toast,
  confirmDialog,
  esc,
  icon,
  formatLong,
  formatShort,
  formatMedium,
  formatTimestamp,
  addDays,
  relativeDayLabel,
  plural,
  scoreWord,
  categoryColor,
  exportUrl,
  truncate,
  isTypingTarget,
  hasOpenModal,
} from '../util.js';

const AUTOSAVE_MS = 900;

export async function renderReview(root, ctx, { date }) {
  const nextKeyGuess = addDays(date, 1);
  const [dayRes, tomorrowRes, yearlyRes] = await Promise.all([
    api(`/api/day/${encodeURIComponent(date)}`),
    api(`/api/day/${encodeURIComponent(nextKeyGuess)}`),
    api('/api/yearly'),
  ]);

  let day = dayRes;
  let tomorrowKey = dayRes.tomorrow || nextKeyGuess;
  let tomorrow = tomorrowRes;
  let yearlyGoals = yearlyRes.goals || [];
  let yearlyById = new Map(yearlyGoals.map((goal) => [goal.id, goal]));

  let draft = {
    score: day.review.score ?? null,
    wins: day.review.wins || '',
    blockers: day.review.blockers || '',
    notes: day.review.notes || '',
  };

  let revision = 0;
  let savedRevision = 0;
  let saveTimer = null;
  let activeSave = null;
  let lastSaveFailed = false;
  let finishing = false;
  let pendingBusy = false;
  let tomorrowBusy = false;
  let dropOpenId = null;
  let dropReason = '';
  const selectedTomorrowLinks = new Set();
  const newTomorrowIds = new Set();

  ctx.setTitle(`End-of-Day Review · ${formatMedium(date)}`);

  /* ------------------------------------------------------------------ small helpers */

  const pendingGoals = () => day.goals.filter((goal) => goal.status === 'active');

  function isDirty() {
    return revision !== savedRevision;
  }

  function snapshotReview() {
    return { score: draft.score, wins: draft.wins, blockers: draft.blockers, notes: draft.notes };
  }

  function adoptDay(newDay) {
    day = { ...newDay, exists: true, tomorrow: newDay.tomorrow || day.tomorrow || tomorrowKey };
  }

  function adoptTomorrow(newDay, existsOverride) {
    const existsValue = existsOverride !== undefined ? existsOverride : true;
    tomorrow = { ...newDay, exists: existsValue, tomorrow: newDay.tomorrow || tomorrow.tomorrow };
  }

  function activeTomorrowAnchors() {
    const year = tomorrowKey.slice(0, 4);
    return yearlyGoals.filter((goal) => goal.year === Number(year) && goal.status === 'active');
  }

  function anchorTagHtml(anchor) {
    return `
      <span class="anchor-tag" title="${esc(anchor.category)} · ${esc(anchor.title)}${anchor.status !== 'active' ? ` (${esc(anchor.status)})` : ''}">
        <span class="anchor-tag-dot" style="background:${categoryColor(anchor.category)}"></span>${esc(truncate(anchor.title, 32))}
      </span>`;
  }

  function goalAnchorTags(goal) {
    return (goal.linked_yearly_ids || [])
      .map((id) => yearlyById.get(id))
      .filter(Boolean)
      .map(anchorTagHtml)
      .join('');
  }

  /* ------------------------------------------------------------------ score + reflection fields */

  function scorePickerHtml() {
    return [1, 2, 3, 4, 5]
      .map((score) => {
        const selected = draft.score === score;
        return `
          <button type="button" class="score-btn${selected ? ' is-selected' : ''}" data-score="${score}"
            aria-pressed="${selected ? 'true' : 'false'}" title="${score} — ${scoreWord(score)}">
            <span class="score-num">${score}</span>
            <span class="score-word">${esc(scoreWord(score))}</span>
          </button>`;
      })
      .join('');
  }

  function renderScorePicker() {
    const picker = root.querySelector('#score-picker');
    if (picker) picker.innerHTML = scorePickerHtml();
    const clearButton = root.querySelector('#clear-score-btn');
    if (clearButton) {
      clearButton.hidden = draft.score === null || day.rollover_completed;
    }
  }

  function syncFieldsFromDraft() {
    root.querySelectorAll('[data-review-field]').forEach((field) => {
      const key = field.getAttribute('data-review-field');
      const value = draft[key] ?? '';
      if (field.value !== value) field.value = value;
    });
  }

  function setFormDisabled(disabled) {
    const fieldset = root.querySelector('#reflection-fields');
    if (fieldset) fieldset.disabled = disabled;
    root.querySelectorAll('.score-btn, #clear-score-btn').forEach((button) => {
      button.disabled = disabled;
    });
  }

  function updateStatusPill() {
    const pill = root.querySelector('#review-status-pill');
    if (!pill) return;
    const completed = day.rollover_completed;
    pill.className = `status-pill ${completed ? 'is-done' : 'is-open'}`;
    pill.innerHTML = completed ? `${icon('check')} Review completed` : `${icon('clock')} In progress`;
  }

  function setScore(value) {
    if (finishing) return;
    if (value === null) {
      if (day.rollover_completed) return;
      draft.score = null;
    } else if (draft.score === value) {
      if (day.rollover_completed) return;
      draft.score = null;
    } else {
      draft.score = value;
    }
    markDirty();
    renderScorePicker();
    renderSteps();
  }

  /* ------------------------------------------------------------------ autosave */

  function updateSaveIndicator() {
    const el = root.querySelector('#save-state');
    if (!el) return;
    el.classList.remove('is-dirty', 'is-saving', 'is-saved', 'is-error');
    if (finishing) {
      el.classList.add('is-saving');
      el.innerHTML = `<span class="spinner spinner-xs" aria-hidden="true"></span> Finishing and saving…`;
      return;
    }
    if (activeSave) {
      el.classList.add('is-saving');
      el.innerHTML = `<span class="spinner spinner-xs" aria-hidden="true"></span> Saving…`;
      return;
    }
    if (isDirty()) {
      if (lastSaveFailed) {
        el.classList.add('is-error');
        el.innerHTML = `${icon('alert')} Couldn’t save. Use “Save draft” to retry.`;
      } else {
        el.classList.add('is-dirty');
        el.innerHTML = `${icon('clock')} Unsaved changes — saving shortly`;
      }
      return;
    }
    el.classList.add('is-saved');
    if (day.rollover_completed) el.innerHTML = `${icon('check')} Saved · review complete`;
    else if (revision > 0) el.innerHTML = `${icon('check')} Draft saved`;
    else el.innerHTML = 'Changes save automatically';
  }

  function markDirty() {
    revision += 1;
    window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => {
      saveTimer = null;
      persistDraft({ silent: true });
    }, AUTOSAVE_MS);
    renderFinishCard();
  }

  function persistDraft({ silent = true } = {}) {
    window.clearTimeout(saveTimer);
    saveTimer = null;

    if (activeSave) {
      return activeSave.then(() => {
        if (isDirty()) return persistDraft({ silent });
        renderFinishCard();
        return true;
      });
    }
    if (!isDirty()) {
      renderFinishCard();
      return Promise.resolve(true);
    }

    const task = (async () => {
      let ok = true;
      while (isDirty()) {
        const revAtSend = revision;
        const payload = snapshotReview();
        const wasFailed = lastSaveFailed;
        try {
          const result = await api(`/api/day/${encodeURIComponent(date)}/review`, {
            method: 'PUT',
            body: payload,
          });
          day = { ...day, ...result.day, exists: true, tomorrow: day.tomorrow };
          savedRevision = Math.max(savedRevision, revAtSend);
          lastSaveFailed = false;
        } catch (error) {
          ok = false;
          lastSaveFailed = true;
          if (!silent || !wasFailed) toast(error.message, 'error', { duration: 5000 });
          break;
        }
      }
      return ok;
    })();

    const tracked = task.finally(() => {
      if (activeSave === tracked) activeSave = null;
      renderFinishCard();
    });
    activeSave = tracked;
    renderFinishCard();
    return tracked;
  }

  /* ------------------------------------------------------------------ steps + finish card */

  function stepsHtml() {
    const pending = pendingGoals().length;
    const seeded = tomorrow.goals.length;
    const steps = [
      { label: 'Reflect', done: draft.score !== null, optional: false },
      { label: 'Roll over', done: pending === 0, optional: false },
      { label: 'Seed tomorrow', done: seeded > 0, optional: true },
    ];
    return steps
      .map(
        (step, index) => `
        <li class="ritual-step${step.done ? ' is-done' : ''}">
          <span class="ritual-step-mark">${step.done ? icon('check') : index + 1}</span>
          <span class="ritual-step-label">${esc(step.label)}${step.optional ? '<em>optional</em>' : ''}</span>
        </li>`,
      )
      .join('');
  }

  function renderSteps() {
    const container = root.querySelector('#ritual-steps');
    if (container) container.innerHTML = stepsHtml();
  }

  function finishCardHtml() {
    const pending = pendingGoals().length;
    const hasScore = draft.score !== null;
    const completed = day.rollover_completed;
    const seeded = tomorrow.goals.length;
    const canFinish = hasScore && pending === 0 && !finishing && !activeSave && (!completed || isDirty());
    const finishLabel = finishing
      ? `${icon('moon')} Finishing…`
      : completed
        ? isDirty() || activeSave
          ? `${icon('check')} Save changes`
          : `${icon('check')} Saved`
        : `${icon('moon')} Finish review`;

    return `
      <section class="card finish-card${completed ? ' is-complete' : ''}" aria-labelledby="finish-title">
        <p class="card-kicker">${completed ? 'Review completed' : 'Finish the ritual'}</p>
        <h2 id="finish-title">${completed ? 'This day is closed.' : 'Ready to close the day?'}</h2>
        <p class="finish-date">${icon('calendar')} ${esc(formatLong(date))}</p>
        <p class="finish-copy">${
          completed
            ? 'Reflections can still be edited. Saving changes keeps the review marked complete.'
            : 'Finishing saves your reflection and marks the review complete. You can still edit it later.'
        }</p>
        <ul class="checklist">
          <li class="${hasScore ? 'is-done' : ''}">
            <span class="checklist-mark">${icon(hasScore ? 'check' : 'clock')}</span>
            <div><strong>Reflection</strong><span>${hasScore ? `Score ${draft.score}/5 · ${esc(scoreWord(draft.score))}` : 'Choose a score from 1 to 5'}</span></div>
          </li>
          <li class="${pending === 0 ? 'is-done' : ''}">
            <span class="checklist-mark">${icon(pending === 0 ? 'check' : 'clock')}</span>
            <div><strong>Unfinished goals</strong><span>${
              pending === 0
                ? day.goals.length
                  ? 'All decisions made'
                  : 'No goals to roll over'
                : `${pending} still ${pending === 1 ? 'needs' : 'need'} a decision`
            }</span></div>
          </li>
          <li class="${seeded > 0 ? 'is-done' : 'is-optional'}">
            <span class="checklist-mark">${icon(seeded > 0 ? 'check' : 'plus')}</span>
            <div><strong>Tomorrow’s list <em>optional</em></strong><span>${seeded > 0 ? `${seeded} ${plural(seeded, 'goal')} seeded` : 'Draft a goal or two if you like'}</span></div>
          </li>
        </ul>
        <div class="finish-actions">
          <button type="button" class="btn btn-accent btn-lg btn-block" id="finish-btn" ${canFinish ? '' : 'disabled'}>${finishLabel}</button>
          ${completed ? '' : `<button type="button" class="btn btn-ghost btn-block" id="save-draft-btn" ${finishing ? 'disabled' : ''}>Save draft</button>`}
        </div>
        <div class="save-state" id="save-state" aria-live="polite"></div>
        <div class="finish-footer">
          <a class="btn btn-ghost btn-sm btn-block" href="${exportUrl('day', date)}" download>${icon('download')} Export day digest</a>
          <a class="btn btn-ghost btn-sm btn-block" href="#/today/${date}">${icon('arrow-right')} Open today’s plan</a>
          ${tomorrow.goals.length ? `<a class="btn btn-ghost btn-sm btn-block" href="#/today/${tomorrowKey}">${icon('calendar')} Preview tomorrow</a>` : ''}
        </div>
      </section>`;
  }

  function renderFinishCard() {
    const slot = root.querySelector('#finish-card');
    if (!slot) return;
    slot.innerHTML = finishCardHtml();
    updateSaveIndicator();
  }

  /* ------------------------------------------------------------------ pending rollover */

  function pendingCardHtml(goal, pending) {
    const badges = [];
    if (goal.carry_count > 0) {
      badges.push(`<span class="badge badge-amber">${icon('flame')} Carried ${goal.carry_count}× already</span>`);
    }
    if (goal.carried_from) {
      badges.push(`<span class="badge badge-gray">From ${esc(formatShort(goal.carried_from))}</span>`);
    }
    const tags = goalAnchorTags(goal);
    const dropOpen = dropOpenId === goal.id;
    return `
      <div class="pending-card${dropOpen ? ' is-dropping' : ''}" data-pending-id="${esc(goal.id)}">
        <div class="pending-top">
          <span class="pending-pos">Goal 1 of ${pending.length}</span>
          <span class="pending-queue" aria-hidden="true">${pending
            .slice(0, 6)
            .map((_, index) => `<span class="queue-dot${index === 0 ? ' is-current' : ''}"></span>`)
            .join('')}${pending.length > 6 ? `<span class="queue-more">+${pending.length - 6}</span>` : ''}</span>
        </div>
        <h3 class="pending-title">${esc(goal.title)}</h3>
        ${badges.length || tags ? `<div class="pending-meta">${badges.join('')}${tags}</div>` : ''}
        <div class="pending-actions">
          <button type="button" class="btn btn-primary" data-pending-action="complete">${icon('check')} Complete now</button>
          <button type="button" class="btn btn-amber" data-pending-action="carry">${icon('arrow-right')} Carry to tomorrow <span class="carry-bump">+1</span></button>
          <button type="button" class="btn btn-ghost${dropOpen ? ' is-active' : ''}" data-pending-action="drop-open">${icon('archive')} Drop / archive</button>
        </div>
        ${
          dropOpen
            ? `<div class="drop-panel">
                <label class="field-label" for="drop-reason">Why are you letting it go? <span class="muted">(optional)</span></label>
                <div class="drop-row">
                  <input class="input" id="drop-reason" type="text" maxlength="480" placeholder="e.g. Not important this week, or no longer relevant" value="${esc(dropReason)}" autocomplete="off">
                  <button type="button" class="btn btn-danger btn-sm" data-pending-action="drop-confirm">Drop goal</button>
                  <button type="button" class="btn btn-ghost btn-sm" data-pending-action="drop-cancel">Cancel</button>
                </div>
              </div>`
            : ''
        }
        <p class="pending-hint">Resolve this one to see the next. Carrying it forward adds 1 to its carry count.</p>
      </div>`;
  }

  function renderPending() {
    const area = root.querySelector('#pending-area');
    const count = root.querySelector('#pending-count');
    if (!area) return;
    const pending = pendingGoals();
    if (dropOpenId && !pending.some((goal) => goal.id === dropOpenId)) {
      dropOpenId = null;
      dropReason = '';
    }
    if (count) {
      count.textContent = pending.length ? `${pending.length} ${plural(pending.length, 'goal')} to decide` : 'All decided';
      count.classList.toggle('is-done', pending.length === 0);
    }
    if (!pending.length) {
      const hadGoals = day.goals.length > 0;
      area.innerHTML = `
        <div class="pending-done">
          <span class="done-orb">${icon('check')}</span>
          <div>
            <h3>${hadGoals ? 'Nothing left unfinished' : 'No goals on this day’s list'}</h3>
            <p>${
              hadGoals
                ? 'Every goal has been completed, carried or dropped. Decide what tomorrow needs, then close the review.'
                : 'There were no daily goals for this day. You can still reflect, score the day and seed tomorrow.'
            }</p>
          </div>
        </div>`;
    } else {
      area.innerHTML = pendingCardHtml(pending[0], pending);
    }
    if (dropOpenId) {
      window.requestAnimationFrame(() => root.querySelector('#drop-reason')?.focus());
    }
  }

  function setPendingBusy(busy) {
    const area = root.querySelector('#pending-area');
    if (area) area.classList.toggle('is-busy', busy);
  }

  /* ------------------------------------------------------------------ tomorrow drafts */

  function tomorrowChipsHtml() {
    const anchors = activeTomorrowAnchors();
    if (!anchors.length) {
      const nextYear = tomorrowKey.slice(0, 4);
      return `<span class="muted small">No active anchors for ${esc(nextYear)}. <a class="text-link" href="#/anchors/${esc(nextYear)}">Create one</a> to link tomorrow’s goals.</span>`;
    }
    const sorted = [...anchors].sort((a, b) => a.category.localeCompare(b.category) || a.title.localeCompare(b.title));
    return sorted
      .map((anchor) => {
        const selected = selectedTomorrowLinks.has(anchor.id);
        return `
          <button type="button" class="chip chip-btn anchor-chip${selected ? ' is-selected' : ''}" data-tomorrow-link="${esc(anchor.id)}"
            aria-pressed="${selected ? 'true' : 'false'}" title="${esc(anchor.category)} · ${esc(anchor.title)}">
            <span class="chip-dot" style="background:${categoryColor(anchor.category)}"></span>${esc(truncate(anchor.title, 28))}
          </button>`;
      })
      .join('');
  }

  function renderTomorrowAnchors() {
    const container = root.querySelector('#tomorrow-anchors');
    if (container) container.innerHTML = tomorrowChipsHtml();
  }

  function tomorrowRowHtml(goal) {
    const isNew = newTomorrowIds.has(goal.id);
    const badges = [];
    if (isNew) badges.push('<span class="badge badge-green">Just added</span>');
    if (goal.carried_from) {
      badges.push(
        `<span class="badge badge-amber">${icon('flame')} Carried${goal.carry_count ? ` ${goal.carry_count}×` : ''} from ${esc(formatShort(goal.carried_from))}</span>`,
      );
    }
    if (goal.status === 'completed') badges.push('<span class="badge badge-green">Completed</span>');
    if (goal.status === 'dropped') badges.push('<span class="badge badge-gray">Dropped</span>');
    if (goal.status === 'carried') badges.push('<span class="badge badge-amber">Carried onward</span>');
    const tags = goalAnchorTags(goal);
    const canRemove = goal.status === 'active' && !goal.carried_from;
    const markClass = goal.status === 'completed' ? 'is-done' : goal.status === 'dropped' ? 'is-dropped' : goal.status === 'carried' ? 'is-carried' : '';
    return `
      <li class="tomorrow-row${isNew ? ' is-new' : ''}">
        <span class="tomorrow-mark ${markClass}" aria-hidden="true">${goal.status === 'completed' ? icon('check') : goal.status === 'dropped' ? icon('x') : goal.status === 'carried' ? icon('arrow-right') : ''}</span>
        <div class="tomorrow-body">
          <p class="tomorrow-title">${esc(goal.title)}</p>
          ${badges.length || tags ? `<div class="tomorrow-meta">${badges.join('')}${tags}</div>` : ''}
        </div>
        ${canRemove ? `<button type="button" class="icon-btn danger" data-remove-tomorrow="${esc(goal.id)}" aria-label="Remove ${esc(goal.title)} from tomorrow" title="Remove from tomorrow">${icon('x')}</button>` : ''}
      </li>`;
  }

  function renderTomorrow() {
    const list = root.querySelector('#tomorrow-list');
    const count = root.querySelector('#tomorrow-count');
    if (count) count.textContent = tomorrow.goals.length ? `${tomorrow.goals.length} ${plural(tomorrow.goals.length, 'goal')} seeded` : 'Empty for now';
    if (!list) return;
    if (!tomorrow.goals.length) {
      list.innerHTML = `<p class="tomorrow-empty">Nothing seeded for tomorrow yet — that’s okay. Add a head start below if you want one.</p>`;
      return;
    }
    list.innerHTML = `<ul class="tomorrow-list">${tomorrow.goals.map(tomorrowRowHtml).join('')}</ul>`;
  }

  /* ------------------------------------------------------------------ actions */

  async function refreshFromServer({ preserveDraft = false } = {}) {
    const [freshDay, freshTomorrow, freshYearly] = await Promise.all([
      api(`/api/day/${encodeURIComponent(date)}`),
      api(`/api/day/${encodeURIComponent(tomorrowKey)}`),
      api('/api/yearly'),
    ]);
    day = freshDay;
    adoptTomorrow(freshTomorrow, freshTomorrow.exists);
    yearlyGoals = freshYearly.goals || [];
    yearlyById = new Map(yearlyGoals.map((goal) => [goal.id, goal]));
    if (!preserveDraft) {
      draft = {
        score: day.review.score ?? null,
        wins: day.review.wins || '',
        blockers: day.review.blockers || '',
        notes: day.review.notes || '',
      };
      revision = 0;
      savedRevision = 0;
      lastSaveFailed = false;
      window.clearTimeout(saveTimer);
      syncFieldsFromDraft();
    } else {
      lastSaveFailed = false;
      revision += 1;
      savedRevision = revision - 1;
    }
    pendingBusy = false;
    tomorrowBusy = false;
    dropOpenId = null;
    dropReason = '';
  }

  async function handlePendingAction(action, goal) {
    if (!goal || pendingBusy || finishing) return;

    if (action === 'drop-open') {
      dropOpenId = goal.id;
      dropReason = '';
      renderPending();
      return;
    }
    if (action === 'drop-cancel') {
      dropOpenId = null;
      dropReason = '';
      renderPending();
      root.querySelector('#pending-area')?.focus({ preventScroll: true });
      return;
    }

    let body;
    if (action === 'complete') body = { goal_id: goal.id, action: 'complete' };
    else if (action === 'carry') body = { goal_id: goal.id, action: 'carry' };
    else if (action === 'drop-confirm') body = { goal_id: goal.id, action: 'drop', reason: dropReason.trim() };
    else return;

    pendingBusy = true;
    setPendingBusy(true);
    try {
      const result = await api(`/api/day/${encodeURIComponent(date)}/rollover`, { method: 'POST', body });
      day = { ...day, ...result.day, exists: true, tomorrow: day.tomorrow };
      let message;
      let type = 'success';

      if (action === 'complete') {
        message = `Completed “${truncate(goal.title, 48)}”.`;
      } else if (action === 'carry') {
        adoptTomorrow(result.next_day, true);
        if (!result.already_existed) newTomorrowIds.add(result.created_goal.id);
        message = `Carried to ${formatShort(tomorrowKey)} — carry count ${result.created_goal.carry_count}.`;
        if (result.reopened_target) {
          message += ' Tomorrow’s completed review was reopened.';
          type = 'info';
        }
      } else {
        message = `Dropped “${truncate(goal.title, 48)}”${dropReason.trim() ? ' with a note' : ''}.`;
        type = 'info';
      }

      dropOpenId = null;
      dropReason = '';
      toast(message, type, { duration: result.reopened_target ? 4600 : 3400 });
      renderPending();
      renderTomorrow();
      renderTomorrowAnchors();
      renderSteps();
      renderFinishCard();
      window.requestAnimationFrame(() => root.querySelector('#pending-area')?.focus({ preventScroll: true }));
    } catch (error) {
      toast(error.message, 'error', { duration: 5000 });
      if (error.status === 409 || error.status === 404) {
        try {
          await refreshFromServer({ preserveDraft: true });
          markDirty();
        } catch {
          /* keep current UI; the next action will surface the problem */
        }
        renderAll();
      }
    } finally {
      pendingBusy = false;
      setPendingBusy(false);
    }
  }

  async function handleAddTomorrow(event) {
    event.preventDefault();
    if (tomorrowBusy || finishing) return;
    const input = root.querySelector('#tomorrow-title-input');
    const button = root.querySelector('#tomorrow-submit');
    const title = (input.value || '').trim();
    if (!title) {
      input.focus();
      toast('Give tomorrow’s goal a short title first.', 'info');
      return;
    }
    tomorrowBusy = true;
    const originalLabel = button.innerHTML;
    button.disabled = true;
    button.innerHTML = 'Adding…';
    try {
      const result = await api(`/api/day/${encodeURIComponent(tomorrowKey)}/goals`, {
        method: 'POST',
        body: { title, linked_yearly_ids: Array.from(selectedTomorrowLinks) },
      });
      const wasCompleted = tomorrow.rollover_completed;
      adoptTomorrow(result.day, true);
      newTomorrowIds.add(result.goal.id);
      selectedTomorrowLinks.clear();
      input.value = '';
      if (result.reopened_review || (wasCompleted && !tomorrow.rollover_completed)) {
        toast('Added to tomorrow. Tomorrow’s completed review was reopened.', 'info', { duration: 4600 });
      } else {
        toast('Added to tomorrow’s list.', 'success');
      }
      renderTomorrowAnchors();
      renderTomorrow();
      renderSteps();
      renderFinishCard();
    } catch (error) {
      toast(error.message, 'error', { duration: 5000 });
      if (error.status === 409 || error.status === 404) {
        try {
          await refreshFromServer({ preserveDraft: true });
          markDirty();
        } catch {
          /* ignore */
        }
        renderAll();
      }
    } finally {
      tomorrowBusy = false;
      button.disabled = false;
      button.innerHTML = originalLabel;
      input.focus();
    }
  }

  async function handleRemoveTomorrow(goalId) {
    if (tomorrowBusy || finishing) return;
    const goal = tomorrow.goals.find((item) => item.id === goalId);
    if (!goal) return;
    if (!newTomorrowIds.has(goalId)) {
      const confirmed = await confirmDialog({
        title: 'Remove from tomorrow?',
        message: `“${goal.title}” will be removed from ${formatMedium(tomorrowKey)}. `,
        confirmText: 'Remove goal',
        danger: true,
      });
      if (!confirmed) return;
    }
    tomorrowBusy = true;
    try {
      const result = await api(`/api/day/${encodeURIComponent(tomorrowKey)}/goals/${encodeURIComponent(goalId)}`, {
        method: 'DELETE',
      });
      adoptTomorrow(result.day, result.exists);
      newTomorrowIds.delete(goalId);
      toast('Removed from tomorrow’s list.', 'info');
      renderTomorrow();
      renderSteps();
      renderFinishCard();
    } catch (error) {
      toast(error.message, 'error');
      if (error.status === 409 || error.status === 404) {
        try {
          await refreshFromServer({ preserveDraft: true });
          markDirty();
        } catch {
          /* ignore */
        }
        renderAll();
      }
    } finally {
      tomorrowBusy = false;
    }
  }

  async function saveDraftClick() {
    if (finishing) return;
    const hadChanges = isDirty() || Boolean(activeSave);
    const ok = await persistDraft({ silent: false });
    if (ok) {
      toast(
        hadChanges ? (day.rollover_completed ? 'Changes saved.' : 'Draft saved.') : 'Everything is already saved.',
        hadChanges ? 'success' : 'info',
      );
    }
  }

  async function finishReview() {
    if (finishing) return;
    if (pendingGoals().length) {
      toast('Decide what happens to each unfinished goal first.', 'info');
      return;
    }
    if (draft.score === null) {
      toast('Choose an end-of-day score from 1 to 5 before finishing.', 'error');
      root.querySelector('.score-btn')?.focus();
      return;
    }

    const wasCompleted = day.rollover_completed;
    finishing = true;
    window.clearTimeout(saveTimer);
    saveTimer = null;
    setFormDisabled(true);
    renderFinishCard();
    let success = false;
    try {
      if (activeSave) {
        try {
          await activeSave;
        } catch {
          /* finalize below still sends the latest draft snapshot */
        }
      }
      let result;
      if (wasCompleted) {
        result = await api(`/api/day/${encodeURIComponent(date)}/review`, {
          method: 'PUT',
          body: snapshotReview(),
        });
      } else {
        result = await api(`/api/day/${encodeURIComponent(date)}/finalize`, {
          method: 'POST',
          body: { review: snapshotReview() },
        });
      }
      day = { ...day, ...result.day, exists: true, tomorrow: day.tomorrow };
      draft = {
        score: day.review.score ?? null,
        wins: day.review.wins || '',
        blockers: day.review.blockers || '',
        notes: day.review.notes || '',
      };
      revision = 0;
      savedRevision = 0;
      lastSaveFailed = false;
      dropOpenId = null;
      dropReason = '';
      syncFieldsFromDraft();
      success = true;
      toast(
        wasCompleted
          ? 'Review saved. The day is closed — rest well.'
          : 'Review completed. The day is closed — rest well.',
        'success',
        { duration: 4400 },
      );
    } catch (error) {
      toast(error.message, 'error', { duration: 5600 });
      if (error.status === 409 || error.status === 404) {
        try {
          await refreshFromServer({ preserveDraft: true });
          markDirty();
        } catch {
          /* keep local state */
        }
      }
    } finally {
      finishing = false;
      setFormDisabled(false);
      if (success) {
        renderAll();
      } else {
        renderScorePicker();
        renderSteps();
        renderPending();
        renderTomorrow();
        renderTomorrowAnchors();
        renderFinishCard();
        updateStatusPill();
      }
    }
  }

  function renderAll() {
    updateStatusPill();
    renderScorePicker();
    renderSteps();
    renderPending();
    renderTomorrow();
    renderTomorrowAnchors();
    renderFinishCard();
  }

  /* ------------------------------------------------------------------ shell */

  const relative = relativeDayLabel(date, ctx.today);
  const isToday = date === ctx.today;

  root.innerHTML = `
    <div class="page-head review-head">
      <div class="page-head-copy">
        <p class="eyebrow">Evening ritual${relative === 'Today' ? '' : ` · ${esc(relative)}`}</p>
        <h1>End-of-Day Review</h1>
        <p class="lede"><strong class="lede-date">${esc(formatLong(date))}</strong> — gather the day, decide what happens to what’s unfinished, then set up tomorrow.</p>
      </div>
      <div class="head-actions">
        <div class="date-nav" role="group" aria-label="Choose a day to review">
          <button type="button" class="icon-btn" data-nav-date="-1" aria-label="Previous day" title="Previous day">${icon('chevron-left')}</button>
          <input type="date" id="review-date-input" value="${esc(date)}" aria-label="Jump to date">
          <button type="button" class="icon-btn" data-nav-date="1" aria-label="Next day" title="Next day">${icon('chevron-right')}</button>
          ${isToday ? '' : `<button type="button" class="date-nav-today" data-go-today>Today</button>`}
        </div>
      </div>
    </div>

    <div class="review-layout">
      <div class="stack">
        <ol class="ritual-steps" id="ritual-steps" aria-label="Review progress"></ol>

        <section class="card reflection-card" aria-labelledby="reflection-title">
          <div class="card-head">
            <div>
              <p class="card-kicker">Step 1 · Reflect</p>
              <h2 id="reflection-title">How did today feel?</h2>
            </div>
            <span class="status-pill is-open" id="review-status-pill"></span>
          </div>

          <div class="score-head">
            <span class="field-label">End-of-day score</span>
            <span class="score-hint">Press <kbd>1</kbd>–<kbd>5</kbd> anywhere on this page · <kbd>0</kbd> clears</span>
          </div>
          <div class="score-picker" id="score-picker" role="group" aria-label="End-of-day score, 1 rough to 5 great"></div>
          <div class="score-clear-row"><button type="button" class="text-btn" id="clear-score-btn" hidden>Clear score</button></div>

          <fieldset class="plain-fieldset" id="reflection-fields">
            <div class="review-text-grid">
              <div class="field">
                <label class="field-label" for="review-wins">Wins <span class="muted">— what went right?</span></label>
                <textarea class="textarea" id="review-wins" data-review-field="wins" rows="3" maxlength="5000" placeholder="Even the small ones count: a walk taken, a hard email sent, a kind word.">${esc(draft.wins)}</textarea>
              </div>
              <div class="field">
                <label class="field-label" for="review-blockers">Blockers <span class="muted">— what got in the way?</span></label>
                <textarea class="textarea" id="review-blockers" data-review-field="blockers" rows="3" maxlength="5000" placeholder="Interruptions, low energy, unclear next step, too many goals…">${esc(draft.blockers)}</textarea>
              </div>
              <div class="field field-wide">
                <label class="field-label" for="review-notes">Notes <span class="muted">— anything else worth remembering?</span></label>
                <textarea class="textarea" id="review-notes" data-review-field="notes" rows="2" maxlength="5000" placeholder="A sentence for your future self is enough.">${esc(draft.notes)}</textarea>
              </div>
            </div>
          </fieldset>
        </section>

        <section class="card rollover-card" aria-labelledby="rollover-title">
          <div class="card-head">
            <div>
              <p class="card-kicker">Step 2 · Roll over</p>
              <h2 id="rollover-title">Unfinished goals</h2>
            </div>
            <span class="count-pill" id="pending-count"></span>
          </div>
          <p class="section-copy">Decide each open goal one at a time. Nothing rolls forward by accident.</p>
          <div id="pending-area" tabindex="-1"></div>
        </section>

        <section class="card tomorrow-card" aria-labelledby="tomorrow-title">
          <div class="card-head">
            <div>
              <p class="card-kicker">Step 3 · Seed tomorrow</p>
              <h2 id="tomorrow-title">A head start for ${esc(formatShort(tomorrowKey))}</h2>
            </div>
            <span class="count-pill" id="tomorrow-count"></span>
          </div>
          <p class="section-copy">Draft a goal or two right here. They are saved straight into tomorrow’s record, ready when you wake up.</p>
          <div id="tomorrow-list"></div>
          <form id="tomorrow-form" class="tomorrow-form" autocomplete="off" novalidate>
            <div class="quick-row">
              <div class="quick-input-wrap">
                <span class="quick-plus" aria-hidden="true">${icon('plus')}</span>
                <label class="sr-only" for="tomorrow-title-input">Draft a goal for tomorrow</label>
                <input class="input quick-input" id="tomorrow-title-input" type="text" maxlength="280" placeholder="Draft a goal for tomorrow…" aria-label="Draft a goal for tomorrow">
              </div>
              <button type="submit" class="btn btn-soft quick-submit" id="tomorrow-submit">${icon('plus')} Add to tomorrow</button>
            </div>
            <div class="quick-links">
              <span class="quick-links-label">Link to anchor</span>
              <div class="chip-row" id="tomorrow-anchors" role="group" aria-label="Link tomorrow’s goal to yearly anchors"></div>
            </div>
          </form>
        </section>
      </div>

      <aside class="review-side" aria-label="Finish review">
        <div id="finish-card"></div>
      </aside>
    </div>
  `;

  renderAll();

  /* ------------------------------------------------------------------ events */

  root.addEventListener('click', async (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;

    const scoreButton = target.closest('[data-score]');
    if (scoreButton) {
      setScore(Number(scoreButton.getAttribute('data-score')));
      return;
    }
    if (target.closest('#clear-score-btn')) {
      setScore(null);
      return;
    }
    if (target.closest('#finish-btn')) {
      await finishReview();
      return;
    }
    if (target.closest('#save-draft-btn')) {
      await saveDraftClick();
      return;
    }
    const navDate = target.closest('[data-nav-date]');
    if (navDate) {
      ctx.go(`/review/${addDays(date, Number(navDate.getAttribute('data-nav-date')) || 0)}`);
      return;
    }
    if (target.closest('[data-go-today]')) {
      ctx.go(`/review/${ctx.today}`);
      return;
    }
    const tomorrowChip = target.closest('[data-tomorrow-link]');
    if (tomorrowChip) {
      const id = tomorrowChip.getAttribute('data-tomorrow-link');
      if (selectedTomorrowLinks.has(id)) selectedTomorrowLinks.delete(id);
      else selectedTomorrowLinks.add(id);
      const selected = selectedTomorrowLinks.has(id);
      tomorrowChip.classList.toggle('is-selected', selected);
      tomorrowChip.setAttribute('aria-pressed', selected ? 'true' : 'false');
      return;
    }
    const removeButton = target.closest('[data-remove-tomorrow]');
    if (removeButton) {
      await handleRemoveTomorrow(removeButton.getAttribute('data-remove-tomorrow'));
      return;
    }
    const pendingButton = target.closest('[data-pending-action]');
    if (pendingButton) {
      const action = pendingButton.getAttribute('data-pending-action');
      const goal = pendingGoals()[0];
      await handlePendingAction(action, goal);
    }
  });

  root.addEventListener('submit', async (event) => {
    const form = event.target;
    if (form instanceof HTMLFormElement && form.id === 'tomorrow-form') {
      await handleAddTomorrow(event);
    }
  });

  root.addEventListener('input', (event) => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    if (target.id === 'drop-reason') {
      dropReason = target.value;
      return;
    }
    const fieldName = target.getAttribute('data-review-field');
    if (fieldName && fieldName in draft) {
      if (finishing) return;
      draft[fieldName] = target.value;
      markDirty();
    }
  });

  root.addEventListener('change', (event) => {
    const target = event.target;
    if (target instanceof HTMLInputElement && target.id === 'review-date-input') {
      const value = target.value;
      if (/^\d{4}-\d{2}-\d{2}$/.test(value)) ctx.go(`/review/${value}`);
      else target.value = date;
    }
  });

  root.addEventListener('keydown', (event) => {
    const target = event.target;
    if (target instanceof HTMLElement && target.id === 'drop-reason') {
      if (event.key === 'Enter') {
        event.preventDefault();
        if (!pendingBusy) handlePendingAction('drop-confirm', pendingGoals()[0]);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        dropOpenId = null;
        dropReason = '';
        renderPending();
        root.querySelector('#pending-area')?.focus({ preventScroll: true });
      }
    }
  });

  function handleGlobalKeydown(event) {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
    if (hasOpenModal() || isTypingTarget(event.target)) return;
    if (finishing) return;
    if (/^[1-5]$/.test(event.key)) {
      event.preventDefault();
      setScore(Number(event.key));
    } else if (event.key === '0') {
      if (draft.score !== null && !day.rollover_completed) {
        event.preventDefault();
        setScore(null);
      }
    }
  }
  document.addEventListener('keydown', handleGlobalKeydown);

  return () => {
    window.clearTimeout(saveTimer);
    document.removeEventListener('keydown', handleGlobalKeydown);
  };
}
