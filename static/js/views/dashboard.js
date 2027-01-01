/* Dashboard: multi-horizon analytics, charts, yearly heatmap and reflections. */

import {
  api,
  esc,
  icon,
  formatLong,
  formatMedium,
  formatShort,
  formatTimestamp,
  shiftPeriod,
  pct,
  fmt,
  plural,
  scoreWord,
  categoryColor,
  exportUrl,
  dateObj,
  pad2,
  MONTHS,
  MONTHS_SHORT,
} from '../util.js';
import { progressRing, comboChart, wireCharts, meter } from '../charts.js';

const HORIZON_LABELS = { day: 'Day', week: 'Week', month: 'Month', year: 'Year' };
const HORIZON_TABS = ['year', 'month', 'week', 'day'];
const HEATMAP_MODE_ORDER = ['activity', 'completion', 'score'];

const YEARLY_STATUS_LABELS = { active: 'Active', completed: 'Completed', archived: 'Archived' };
const GOAL_STATUS_LABELS = { active: 'In progress', completed: 'Completed', carried: 'Carried on', dropped: 'Dropped' };

function joinRange(start, end) {
  if (start === end) return formatMedium(start);
  return `${formatMedium(start)} – ${formatMedium(end)}`;
}

function rateText(numerator, denominator) {
  return denominator ? numerator / denominator : null;
}

export async function renderDashboard(root, ctx, { horizon, date }) {
  const data = await api(`/api/analytics?date=${encodeURIComponent(date)}&horizon=${encodeURIComponent(horizon)}`);
  const summary = data.summary;
  const streaks = data.streaks;
  const scores = data.scores;
  const friction = data.friction;
  const alignment = data.alignment;

  let heatmapMode = 'activity';
  let reflectionQuery = '';
  let reflectionScore = 'all';

  const horizonLabel = HORIZON_LABELS[horizon] || 'Year';
  ctx.setTitle(`${horizonLabel} dashboard · ${data.range.label}`);

  /* ------------------------------------------------------------------ KPI cards */

  function kpiHtml() {
    const completionRing = progressRing({
      value: summary.completion_rate ?? 0,
      size: 94,
      centerText: summary.completion_rate === null ? '—' : pct(summary.completion_rate),
      sub: 'complete',
      tone: 'green',
      ariaLabel: summary.total_goals
        ? `${pct(summary.completion_rate)} of goals completed`
        : 'No goals in this range',
    });

    const avgScore = summary.avg_score === null || summary.avg_score === undefined
      ? '—'
      : `${fmt(summary.avg_score)}<span class="kpi-value-soft"> / 5</span>`;
    const scoreSub = scores.scored_days
      ? `${scores.scored_days} scored ${plural(scores.scored_days, 'day')} · low ${scores.min ?? '—'} · high ${scores.max ?? '—'}`
      : 'No end-of-day scores in this view yet';

    const avgCarry = summary.carry_instances
      ? ` · avg ${fmt(summary.avg_carry_count)}× carry`
      : '';

    return `
      <section class="dash-kpis" aria-label="Summary metrics">
        <article class="card kpi-card kpi-completion">
          ${completionRing}
          <div class="kpi-copy">
            <p class="kpi-label">Completion</p>
            <p class="kpi-value">${summary.completed_goals}<span class="kpi-value-soft"> / ${summary.total_goals}</span></p>
            <p class="kpi-sub">${
              summary.total_goals
                ? `goals completed · ${summary.reviewed_days} of ${summary.days_in_range} ${plural(summary.days_in_range, 'day')} reviewed`
                : `no goals logged in these ${summary.days_in_range} ${plural(summary.days_in_range, 'day')} yet`
            }</p>
          </div>
        </article>

        <article class="card kpi-card">
          <span class="kpi-icon kpi-icon-coral" aria-hidden="true">${icon('sparkle')}</span>
          <div class="kpi-copy">
            <p class="kpi-label">Average score</p>
            <p class="kpi-value">${avgScore}</p>
            <p class="kpi-sub">${esc(scoreSub)}</p>
          </div>
        </article>

        <article class="card kpi-card">
          <span class="kpi-icon kpi-icon-amber" aria-hidden="true">${icon('flame')}</span>
          <div class="kpi-copy">
            <p class="kpi-label">Review streak</p>
            <p class="kpi-value">${streaks.current_review_streak}<span class="kpi-value-soft"> ${plural(streaks.current_review_streak, 'day')}</span></p>
            <p class="kpi-sub">current · longest ${streaks.longest_review_streak} ${plural(streaks.longest_review_streak, 'day')} · ${streaks.reviewed_days_all_time} all-time</p>
          </div>
        </article>

        <article class="card kpi-card">
          <span class="kpi-icon kpi-icon-ink" aria-hidden="true">${icon('arrow-right')}</span>
          <div class="kpi-copy">
            <p class="kpi-label">Rollover rate</p>
            <p class="kpi-value">${summary.rollover_rate === null ? '—' : pct(summary.rollover_rate)}</p>
            <p class="kpi-sub">${summary.carried_goals} carried · ${summary.dropped_goals} dropped${avgCarry}</p>
          </div>
        </article>
      </section>`;
  }

  /* ------------------------------------------------------------------ horizon + rhythm */

  function horizonCardHtml() {
    const rows = ['day', 'week', 'month', 'year']
      .map((key) => {
        const item = data.rates_by_horizon?.[key];
        if (!item) return '';
        const total = item.total_goals;
        const current = key === horizon;
        return `
          <div class="horizon-row${current ? ' is-current' : ''}">
            <div class="horizon-label">
              <strong>${HORIZON_LABELS[key]}</strong>
              <span>${esc(joinRange(item.start, item.end))}</span>
            </div>
            <div class="horizon-bar">
              ${meter(total ? item.completion_rate : null, {
                tone: 'green',
                label: `${HORIZON_LABELS[key]} completion rate`,
              })}
            </div>
            <div class="horizon-numbers">
              <strong>${total ? pct(item.completion_rate) : '—'}</strong>
              <span>${total ? `${item.completed_goals}/${total} goals` : 'no goals'} · ${item.reviewed_days} ${plural(item.reviewed_days, 'review')}</span>
            </div>
          </div>`;
      })
      .join('');

    return `
      <section class="card horizon-card" aria-labelledby="horizon-title">
        <div class="card-head">
          <div>
            <p class="card-kicker">Consistency</p>
            <h2 id="horizon-title">Completion at every horizon</h2>
          </div>
          <span class="card-head-icon" aria-hidden="true">${icon('dashboard')}</span>
        </div>
        <p class="section-copy">The same goals, seen through four windows — each one anchored on ${esc(formatMedium(date))}.</p>
        <div class="horizon-list">${rows}</div>
      </section>`;
  }

  function rhythmCardHtml() {
    const reviewedRate = summary.reviewed_rate === null ? '—' : pct(summary.reviewed_rate);
    return `
      <section class="card rhythm-card" aria-labelledby="rhythm-title">
        <div class="card-head">
          <div>
            <p class="card-kicker">Practice</p>
            <h2 id="rhythm-title">Logging rhythm</h2>
          </div>
          <span class="card-head-icon card-head-icon-amber" aria-hidden="true">${icon('flame')}</span>
        </div>
        <div class="streak-duo">
          <div class="streak-box">
            <span class="streak-icon" aria-hidden="true">${icon('flame')}</span>
            <strong>${streaks.current_review_streak}</strong>
            <span>Current review streak</span>
          </div>
          <div class="streak-box">
            <span class="streak-icon" aria-hidden="true">${icon('calendar')}</span>
            <strong>${streaks.longest_review_streak}</strong>
            <span>Longest review streak</span>
          </div>
        </div>
        <dl class="rhythm-list">
          <div>
            <dt>Reviews closed in view</dt>
            <dd>${summary.reviewed_days} of ${summary.days_in_range} ${plural(summary.days_in_range, 'day')} <span class="soft">· ${reviewedRate}</span></dd>
          </div>
          <div>
            <dt>Reviews closed all-time</dt>
            <dd>${streaks.reviewed_days_all_time} ${plural(streaks.reviewed_days_all_time, 'day')} <span class="soft">· ${streaks.active_logging_days_all_time} active ${plural(streaks.active_logging_days_all_time, 'day')}</span></dd>
          </div>
          <div>
            <dt>Active logging days in view</dt>
            <dd>${summary.active_days} ${plural(summary.active_days, 'day')} <span class="soft">· ${summary.days_with_goals} with goals</span></dd>
          </div>
          <div>
            <dt>Goals per active day</dt>
            <dd>${summary.avg_goals_per_active_day === null ? '—' : fmt(summary.avg_goals_per_active_day)} <span class="soft">· ${summary.avg_goals_per_day === null ? '—' : fmt(summary.avg_goals_per_day)} per calendar day</span></dd>
          </div>
        </dl>
        <p class="rhythm-note">A review counts once you finish the evening ritual and close the day. Streaks are forgiving: today or yesterday keeps the current run alive.</p>
      </section>`;
  }

  /* ------------------------------------------------------------------ trend chart */

  function dailyChartItem(day) {
    const hasGoals = day.goals_total > 0;
    const hasScore = typeof day.score === 'number';
    return {
      label: formatShort(day.date),
      fullLabel: `${formatLong(day.date)}${day.reviewed ? ' · review closed' : ''}`,
      bar: hasGoals ? day.completion_rate : null,
      line: hasScore ? day.score : null,
      barText: hasGoals ? `${pct(day.completion_rate)} · ${day.completed}/${day.goals_total} done` : 'No goals',
      lineText: hasScore ? `${day.score}/5 ${scoreWord(day.score)}` : 'Not scored',
    };
  }

  function monthlyChartItem(month) {
    const hasGoals = month.goals_total > 0;
    const hasScore = typeof month.avg_score === 'number';
    return {
      label: month.label,
      fullLabel: `${month.label} ${data.year} · ${month.goals_total} ${plural(month.goals_total, 'goal')} · ${month.reviewed_days} ${plural(month.reviewed_days, 'review')}`,
      bar: hasGoals ? month.completion_rate : null,
      line: hasScore ? month.avg_score : null,
      barText: hasGoals ? `${pct(month.completion_rate)} · ${month.completed}/${month.goals_total} done` : 'No goals',
      lineText: hasScore ? `${fmt(month.avg_score)}/5 avg` : 'No scores',
    };
  }

  function chartCardHtml() {
    let items;
    let title;
    let subtitle;
    if (horizon === 'year') {
      items = (data.series.monthly || []).map(monthlyChartItem);
      title = 'Twelve months at a glance';
      subtitle = `${data.year} · bars show completion, the line shows how the days felt.`;
    } else if (horizon === 'week' || horizon === 'month') {
      items = (data.series.daily || []).map(dailyChartItem);
      title = horizon === 'week' ? 'The week, day by day' : 'The month, day by day';
      subtitle = `${joinRange(data.range.start, data.range.end)} · bars show completion, the line shows the end-of-day score.`;
    } else {
      const upTo = (data.heatmap || []).filter((day) => day.date <= date);
      const recent = upTo.slice(-14);
      items = recent.map(dailyChartItem);
      title = recent.length > 1 ? 'The last 14 days' : 'The selected day';
      subtitle = recent.length > 1
        ? `Up to ${formatMedium(date)} in ${data.year} · a short run-up to the day you are viewing.`
        : `Only ${formatMedium(date)} is available in ${data.year} before this date.`;
    }

    const chart = comboChart({
      items,
      height: 310,
      barName: 'Completion rate',
      lineName: 'Average score',
      ariaLabel: `${title} — completion rate and average score`,
      emptyText: 'Nothing to chart in this view yet.',
    });

    return `
      <section class="card chart-card" aria-labelledby="chart-title">
        <div class="card-head">
          <div>
            <p class="card-kicker">Trajectory</p>
            <h2 id="chart-title">${esc(title)}</h2>
          </div>
          <span class="chart-note">${icon('sparkle')} Hover or tap for details</span>
        </div>
        <p class="section-copy">${esc(subtitle)}</p>
        <div class="chart-box">${chart}</div>
      </section>`;
  }

  /* ------------------------------------------------------------------ scores + friction */

  function correlationNote() {
    const n = scores.correlation_n || 0;
    if (!scores.scored_days) return 'Score a few days in this view to see how completion and how you felt relate.';
    if (n < 3) return `At least three days with both goals and a score are needed to estimate a correlation (${n} so far).`;
    if (scores.correlation === null) return `No correlation could be estimated from ${n} paired ${plural(n, 'day')} — completion or scores did not vary enough.`;
    const r = scores.correlation;
    const strength = Math.abs(r) >= 0.7 ? 'strong' : Math.abs(r) >= 0.4 ? 'moderate' : Math.abs(r) >= 0.2 ? 'mild' : 'very weak';
    if (Math.abs(r) < 0.1) {
      return `No clear linear link between completion and score in this view (r = ${fmt(r, 2)}, n = ${n}).`;
    }
    const direction = r > 0 ? 'higher completion tended to come with higher scores' : 'higher completion tended to come with lower scores';
    return `A ${strength} ${r > 0 ? 'positive' : 'negative'} link (r = ${fmt(r, 2)}, n = ${n}): ${direction}. That is a pattern, not proof of cause.`;
  }

  function scoreCardHtml() {
    const distribution = scores.distribution || [0, 0, 0, 0, 0];
    const maxCount = Math.max(1, ...distribution);
    const rows = [5, 4, 3, 2, 1]
      .map((score) => {
        const count = distribution[score - 1] || 0;
        const width = count ? Math.max(4, (count / maxCount) * 100) : 0;
        return `
          <div class="score-dist-row">
            <span class="score-dist-num">${score}</span>
            <span class="score-dist-word">${esc(scoreWord(score))}</span>
            <div class="score-dist-track"><span style="width:${width.toFixed(1)}%"></span></div>
            <span class="score-dist-count">${count}</span>
          </div>`;
      })
      .join('');

    const avg = scores.avg === null || scores.avg === undefined
      ? '—'
      : `${fmt(scores.avg)}<span class="score-big-den"> / 5</span>`;

    return `
      <section class="card score-card" aria-labelledby="score-title">
        <div class="card-head">
          <div>
            <p class="card-kicker">How the days felt</p>
            <h2 id="score-title">Scores &amp; correlation</h2>
          </div>
          <span class="card-head-icon card-head-icon-coral" aria-hidden="true">${icon('sparkle')}</span>
        </div>
        <div class="score-summary">
          <p class="score-big">${avg}</p>
          <p class="score-summary-copy">${
            scores.scored_days
              ? `${scores.scored_days} scored ${plural(scores.scored_days, 'day')} in this view${scores.min !== null ? ` · low ${scores.min}, high ${scores.max}` : ''}`
              : 'No end-of-day scores yet in this view'
          }</p>
        </div>
        <div class="score-dist" aria-label="Distribution of end-of-day scores">
          ${scores.scored_days ? rows : '<p class="empty-inline">Score a day in the evening review and its mark will appear here.</p>'}
        </div>
        <div class="corr-note">
          <span class="corr-icon" aria-hidden="true">${icon('link')}</span>
          <p>${esc(correlationNote())}</p>
        </div>
      </section>`;
  }

  function frictionCardHtml() {
    const breakdown = friction.breakdown || {};
    const segments = [
      { key: 'completed', label: 'Completed', value: breakdown.completed || 0 },
      { key: 'carried', label: 'Carried forward', value: breakdown.carried || 0 },
      { key: 'dropped', label: 'Dropped', value: breakdown.dropped || 0 },
      { key: 'active', label: 'Still open', value: breakdown.active || 0 },
    ];
    const total = segments.reduce((sum, segment) => sum + segment.value, 0);
    const stack = total
      ? segments
          .filter((segment) => segment.value > 0)
          .map(
            (segment) =>
              `<span class="friction-seg friction-${segment.key}" style="width:${((segment.value / total) * 100).toFixed(2)}%" title="${esc(segment.label)}: ${segment.value}"></span>`,
          )
          .join('')
      : '<span class="friction-seg friction-empty"></span>';

    const legend = segments
      .map(
        (segment) => `
          <div class="friction-legend-row">
            <span class="friction-dot friction-${segment.key}" aria-hidden="true"></span>
            <span class="friction-legend-label">${esc(segment.label)}</span>
            <strong>${segment.value}</strong>
          </div>`,
      )
      .join('');

    const mostCarried = Array.isArray(friction.most_carried) ? friction.most_carried : [];
    const chronic = mostCarried.length
      ? `<ol class="chronic-list">${mostCarried
          .slice(0, 5)
          .map(
            (entry) => `
              <li class="chronic-item">
                <span class="chronic-rank" title="Highest carry count">${entry.max_carry_count}×</span>
                <div class="chronic-copy">
                  <p class="chronic-title">${esc(entry.title)}</p>
                  <p class="chronic-meta">${entry.carried_events} ${plural(entry.carried_events, 'rollover')} · last ${esc(formatMedium(entry.last_date))} · ${esc(GOAL_STATUS_LABELS[entry.last_status] || entry.last_status)}</p>
                </div>
                ${
                  entry.stalled
                    ? `<span class="badge badge-amber" title="Still active or carried and has been rolled over at least twice">${icon('flame')} Stalled</span>`
                    : `<span class="badge badge-gray">${esc(GOAL_STATUS_LABELS[entry.last_status] || entry.last_status)}</span>`
                }
              </li>`,
          )
          .join('')}</ol>`
      : '<p class="empty-inline">No carries recorded yet. When you roll an unfinished goal forward, it will appear here.</p>';

    return `
      <section class="card friction-card" aria-labelledby="friction-title">
        <div class="card-head">
          <div>
            <p class="card-kicker">Friction</p>
            <h2 id="friction-title">What rolls forward</h2>
          </div>
          <span class="card-head-icon card-head-icon-amber" aria-hidden="true">${icon('arrow-right')}</span>
        </div>
        <div class="friction-stats">
          <div>
            <span>Rollover rate</span>
            <strong>${friction.rollover_rate === null ? '—' : pct(friction.rollover_rate)}</strong>
          </div>
          <div>
            <span>Avg carry count</span>
            <strong>${friction.carry_instances ? `${fmt(friction.avg_carry_count)}×` : '—'}</strong>
          </div>
          <div>
            <span>Carried forward</span>
            <strong>${breakdown.carried || 0}</strong>
          </div>
        </div>
        <div class="friction-stack" role="img" aria-label="Completed, carried, dropped and open goal breakdown">
          ${stack}
        </div>
        <div class="friction-legend">${legend}</div>
        <div class="chronic-block">
          <h3 class="subhead">Most carried <span class="muted">· all time</span></h3>
          <p class="mini-copy">Across your whole notebook, not just this view.</p>
          ${chronic}
        </div>
      </section>`;
  }

  /* ------------------------------------------------------------------ alignment */

  function alignmentRowHtml({ name, subtitle, total, completed, rate, color, badge, emptyText }) {
    const rateValue = rate ?? rateText(completed, total);
    return `
      <li class="align-row">
        <span class="align-dot" style="background:${color}" aria-hidden="true"></span>
        <div class="align-copy">
          <div class="align-head">
            <strong>${esc(name)}</strong>
            ${badge ? `<span class="badge badge-gray">${esc(badge)}</span>` : ''}
          </div>
          ${subtitle ? `<p class="align-sub">${esc(subtitle)}</p>` : ''}
          ${total ? meter(rateValue, { label: `${name} completion` }) : `<p class="align-empty">${esc(emptyText || 'No linked goals in this view')}</p>`}
        </div>
        <div class="align-nums">
          <strong>${total ? pct(rateValue) : '—'}</strong>
          <span>${completed}/${total}</span>
        </div>
      </li>`;
  }

  function alignmentCardHtml() {
    const byYearly = alignment.by_yearly || [];
    const byCategory = (alignment.by_category || []).filter((item) => item.total_goals > 0);
    const unlinkedTotal = alignment.unlinked_instances || 0;
    const unlinkedCompleted = alignment.unlinked_completed || 0;
    const linkedRate = alignment.linked_goal_rate;
    const linkedCompletion = alignment.linked_completion_rate;

    const yearlyRows = byYearly.length
      ? byYearly
          .map((item) =>
            alignmentRowHtml({
              name: item.title,
              subtitle: `${item.category || 'General'} · ${YEARLY_STATUS_LABELS[item.status] || item.status}${item.total_goals ? '' : ' · no linked goals in this view'}`,
              total: item.total_goals,
              completed: item.completed_goals,
              rate: item.completion_rate,
              color: categoryColor(item.category),
              badge: item.status && item.status !== 'active' ? YEARLY_STATUS_LABELS[item.status] || item.status : '',
            }),
          )
          .join('')
      : `<li class="align-empty-row">No yearly anchors exist for ${data.year} yet. <a class="text-link" href="#/anchors/${data.year}">Create one</a> to connect your days to the bigger picture.</li>`;

    const categoryRows = byCategory
      .map((item) =>
        alignmentRowHtml({
          name: item.category || 'General',
          subtitle: '',
          total: item.total_goals,
          completed: item.completed_goals,
          rate: item.completion_rate,
          color: categoryColor(item.category),
        }),
      )
      .join('');

    const unlinkedRow = unlinkedTotal
      ? alignmentRowHtml({
          name: 'Unlinked daily goals',
          subtitle: 'Not attached to any yearly anchor',
          total: unlinkedTotal,
          completed: unlinkedCompleted,
          rate: rateText(unlinkedCompleted, unlinkedTotal),
          color: '#b4a99a',
        })
      : '';

    const categoryContent = categoryRows || unlinkedRow
      ? `${categoryRows}${unlinkedRow}`
      : '<li class="align-empty-row">No linked or unlinked goal instances in this view yet.</li>';

    return `
      <section class="card alignment-card" aria-labelledby="alignment-title">
        <div class="card-head">
          <div>
            <p class="card-kicker">Alignment</p>
            <h2 id="alignment-title">Do your days point at your year?</h2>
          </div>
          <span class="card-head-icon" aria-hidden="true">${icon('anchor')}</span>
        </div>
        <p class="section-copy">Linking is how a daily list becomes a direction. Here is how much of this view connects to a yearly anchor, and what that connection looks like.</p>
        <div class="align-stats">
          <div class="align-stat">
            <span class="align-stat-label">Linked-goal rate</span>
            <strong>${linkedRate === null ? '—' : pct(linkedRate)}</strong>
            <span class="align-stat-sub">${alignment.linked_instances} of ${alignment.total_instances} goal ${plural(alignment.total_instances, 'instance')} linked</span>
          </div>
          <div class="align-stat">
            <span class="align-stat-label">Linked completion</span>
            <strong>${linkedCompletion === null ? '—' : pct(linkedCompletion)}</strong>
            <span class="align-stat-sub">completion among linked goals</span>
          </div>
          <div class="align-stat">
            <span class="align-stat-label">Unlinked</span>
            <strong>${unlinkedTotal}</strong>
            <span class="align-stat-sub">${unlinkedCompleted} completed without an anchor</span>
          </div>
        </div>
        <div class="align-columns">
          <div class="align-column">
            <h3 class="subhead">By yearly anchor</h3>
            <ul class="align-list">${yearlyRows}</ul>
          </div>
          <div class="align-column">
            <h3 class="subhead">By theme</h3>
            <ul class="align-list">${categoryContent}</ul>
          </div>
        </div>
      </section>`;
  }

  /* ------------------------------------------------------------------ heatmap */

  const heatByMonth = new Map();
  for (const day of data.heatmap || []) {
    const month = Number(day.date.slice(5, 7));
    if (!heatByMonth.has(month)) heatByMonth.set(month, []);
    heatByMonth.get(month).push(day);
  }

  const completionLevel = (day) => {
    if (!day.goals_total) return 0;
    const rate = Number(day.completion_rate) || 0;
    if (rate <= 0) return 0;
    return Math.max(1, Math.min(5, Math.ceil(rate * 5)));
  };

  const heatModes = {
    activity: {
      label: 'Activity',
      caption: 'Goals logged each day',
      legend: [
        { level: 0, label: '0' },
        { level: 1, label: '1' },
        { level: 2, label: '2' },
        { level: 3, label: '3' },
        { level: 4, label: '4' },
        { level: 5, label: '5+' },
      ],
      level: (day) => Math.min(5, day.goals_total || 0),
      tip: (day) =>
        `${formatMedium(day.date)} — ${day.goals_total} ${plural(day.goals_total, 'goal')} logged${day.reviewed ? ' · review closed' : ''}. Click to open the day.`,
    },
    completion: {
      label: 'Completion',
      caption: 'Share of the day’s goals completed',
      legend: [
        { level: 0, label: '0%' },
        { level: 1, label: '1–20%' },
        { level: 2, label: '21–40%' },
        { level: 3, label: '41–60%' },
        { level: 4, label: '61–80%' },
        { level: 5, label: '81–100%' },
      ],
      level: completionLevel,
      tip: (day) =>
        day.goals_total
          ? `${formatMedium(day.date)} — ${pct(day.completion_rate)} complete (${day.completed}/${day.goals_total} goals). Click to open the day.`
          : `${formatMedium(day.date)} — no goals logged. Click to open the day.`,
    },
    score: {
      label: 'Score',
      caption: 'End-of-day score, 1 Rough to 5 Great',
      legend: [
        { level: 0, label: '—' },
        { level: 1, label: '1' },
        { level: 2, label: '2' },
        { level: 3, label: '3' },
        { level: 4, label: '4' },
        { level: 5, label: '5' },
      ],
      level: (day) =>
        typeof day.score === 'number' && day.score >= 1 && day.score <= 5 ? Math.round(day.score) : 0,
      tip: (day) =>
        typeof day.score === 'number'
          ? `${formatMedium(day.date)} — ${day.score}/5 ${scoreWord(day.score)}${day.reviewed ? ' · review closed' : ''}. Click to open the day.`
          : `${formatMedium(day.date)} — not scored. Click to open the day.`,
    },
  };

  function heatmapHtml() {
    const mode = heatModes[heatmapMode];
    const legend = `
      <div class="heat-legend" aria-label="Heatmap legend">
        <span class="heat-legend-title">${esc(mode.caption)}</span>
        ${mode.legend
          .map(
            (item) =>
              `<span class="heat-legend-item"><span class="heat-swatch heat-${item.level}" aria-hidden="true"></span>${esc(item.label)}</span>`,
          )
          .join('')}
      </div>`;

    const months = MONTHS.map((monthName, index) => {
      const month = index + 1;
      const firstKey = `${data.year}-${pad2(month)}-01`;
      const offset = (dateObj(firstKey).getDay() + 6) % 7;
      const placeholders = '<span class="heat-placeholder" aria-hidden="true"></span>'.repeat(offset);
      const cells = (heatByMonth.get(month) || [])
        .map((day) => {
          const level = mode.level(day);
          const tip = mode.tip(day);
          const classes = ['heat-cell', `heat-${level}`];
          if (day.date > data.today) classes.push('is-future');
          return `<button type="button" class="${classes.join(' ')}" data-heat-date="${esc(day.date)}" title="${esc(tip)}" aria-label="${esc(tip)}"><span aria-hidden="true">${Number(day.date.slice(8, 10))}</span></button>`;
        })
        .join('');
      return `
        <div class="heat-month">
          <h3 class="heat-month-title">${esc(MONTHS_SHORT[index])}</h3>
          <div class="heat-weekdays" aria-hidden="true">
            <span>M</span><span>T</span><span>W</span><span>T</span><span>F</span><span>S</span><span>S</span>
          </div>
          <div class="heat-grid" role="group" aria-label="${esc(monthName)} ${data.year}">
            ${placeholders}${cells}
          </div>
        </div>`;
    }).join('');

    return `${legend}<div class="heatmap-months">${months}</div>`;
  }

  function renderHeatmap() {
    const area = root.querySelector('#heatmap-area');
    if (area) area.innerHTML = heatmapHtml();
    root.querySelectorAll('[data-heatmap-mode]').forEach((button) => {
      const active = button.getAttribute('data-heatmap-mode') === heatmapMode;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }

  function heatmapCardHtml() {
    return `
      <section class="card heatmap-card" aria-labelledby="heatmap-title">
        <div class="card-head heatmap-head">
          <div>
            <p class="card-kicker">Year at a glance</p>
            <h2 id="heatmap-title">${data.year} in days</h2>
          </div>
          <div class="segmented" role="group" aria-label="Heatmap colour mode">
            ${HEATMAP_MODE_ORDER.map(
              (key) => `
                <button type="button" class="segmented-btn${key === heatmapMode ? ' is-active' : ''}" data-heatmap-mode="${key}"
                  aria-pressed="${key === heatmapMode ? 'true' : 'false'}">${esc(heatModes[key].label)}</button>`,
            ).join('')}
          </div>
        </div>
        <p class="section-copy">Every day of ${data.year}, coloured by what you choose to look at. Click any day to open or plan it. Future days stay lightly drawn until they arrive.</p>
        <div id="heatmap-area">${heatmapHtml()}</div>
      </section>`;
  }

  /* ------------------------------------------------------------------ reflections */

  function reflectionCardHtml(entry) {
    const hasScore = typeof entry.score === 'number';
    const blocks = [];
    if (entry.wins) blocks.push(`<div class="reflection-block"><span class="reflection-label">Wins</span><p>${esc(entry.wins)}</p></div>`);
    if (entry.blockers) blocks.push(`<div class="reflection-block"><span class="reflection-label">Blockers</span><p>${esc(entry.blockers)}</p></div>`);
    if (entry.notes) blocks.push(`<div class="reflection-block"><span class="reflection-label">Notes</span><p>${esc(entry.notes)}</p></div>`);

    return `
      <article class="reflection-card">
        <header class="reflection-head">
          <div class="reflection-date-wrap">
            <a class="reflection-date" href="#/review/${esc(entry.date)}" title="Open this day’s review">${esc(formatLong(entry.date))}</a>
            <span class="reflection-meta">${entry.completed}/${entry.goals_total} ${plural(entry.goals_total, 'goal')} done · ${entry.rollover_completed ? 'review closed' : 'in progress'}</span>
          </div>
          <div class="reflection-badges">
            ${
              hasScore
                ? `<span class="score-chip score-${entry.score}"><strong>${entry.score}</strong><span>/5 ${esc(scoreWord(entry.score))}</span></span>`
                : '<span class="badge badge-gray">Unscored</span>'
            }
            ${
              entry.rollover_completed
                ? `<span class="status-pill is-done">${icon('check')} Closed</span>`
                : `<span class="status-pill is-open">${icon('clock')} In progress</span>`
            }
          </div>
        </header>
        <div class="reflection-body">
          ${blocks.length ? blocks.join('') : '<p class="empty-inline">No written reflection — just the score.</p>'}
        </div>
        <footer class="reflection-foot">
          <a class="text-link small" href="#/today/${esc(entry.date)}">Open that day’s plan ${icon('arrow-up-right')}</a>
          <a class="text-link small" href="#/review/${esc(entry.date)}">Revisit review ${icon('arrow-right')}</a>
        </footer>
      </article>`;
  }

  function renderReflections() {
    const list = root.querySelector('#reflections-list');
    const count = root.querySelector('#reflection-count');
    const clear = root.querySelector('#reflection-clear');
    if (!list) return;

    const query = reflectionQuery.trim().toLocaleLowerCase();
    const all = data.reflections || [];
    const filtered = all.filter((entry) => {
      if (reflectionScore === 'none') {
        if (typeof entry.score === 'number') return false;
      } else if (reflectionScore !== 'all') {
        if (String(entry.score) !== reflectionScore) return false;
      }
      if (query) {
        const haystack = [
          entry.wins,
          entry.blockers,
          entry.notes,
          entry.date,
          formatLong(entry.date),
        ]
          .join(' ')
          .toLocaleLowerCase();
        if (!haystack.includes(query)) return false;
      }
      return true;
    });

    if (count) {
      const filtering = Boolean(query) || reflectionScore !== 'all';
      count.textContent = all.length
        ? filtering
          ? `${filtered.length} of ${all.length} shown`
          : `${all.length} ${plural(all.length, 'reflection')}`
        : 'None yet';
    }
    if (clear) clear.hidden = !(query || reflectionScore !== 'all');

    if (!filtered.length) {
      if (!all.length) {
        list.innerHTML = `
          <div class="empty-state is-compact">
            <span class="empty-mark">${icon('moon')}</span>
            <h3>No reflections for ${data.year} yet</h3>
            <p>The evening review takes a minute or two. Score the day, notice what worked, and leave a line for your future self.</p>
            <a class="btn btn-soft btn-sm" href="#/review/${esc(ctx.today)}">${icon('moon')} Start today’s review</a>
          </div>`;
      } else {
        list.innerHTML = `
          <div class="empty-state is-compact">
            <span class="empty-mark">${icon('search')}</span>
            <h3>No reflections match these filters</h3>
            <p>Try a different score or a shorter search phrase.</p>
            <button type="button" class="btn btn-soft btn-sm" data-clear-reflection-filters>${icon('undo')} Clear filters</button>
          </div>`;
      }
      return;
    }
    list.innerHTML = `<div class="reflection-list">${filtered.map(reflectionCardHtml).join('')}</div>`;
  }

  function resetReflectionFilters() {
    reflectionQuery = '';
    reflectionScore = 'all';
    const search = root.querySelector('#reflection-search');
    const score = root.querySelector('#reflection-score');
    if (search) search.value = '';
    if (score) score.value = 'all';
    renderReflections();
  }

  function reflectionsCardHtml() {
    return `
      <section class="card reflections-card" aria-labelledby="reflections-title">
        <div class="card-head">
          <div>
            <p class="card-kicker">In your words</p>
            <h2 id="reflections-title">Reflections from ${data.year}</h2>
          </div>
          <span class="count-pill" id="reflection-count" aria-live="polite"></span>
        </div>
        <div class="reflection-tools">
          <div class="search-wrap reflection-search">
            <span class="search-icon" aria-hidden="true">${icon('search')}</span>
            <label class="sr-only" for="reflection-search">Search reflections</label>
            <input class="input search-input" id="reflection-search" type="search" placeholder="Search wins, blockers, notes…" autocomplete="off">
          </div>
          <div class="select-wrap">
            <label class="sr-only" for="reflection-score">Filter reflections by score</label>
            <select class="select" id="reflection-score">
              <option value="all">All scores</option>
              ${[5, 4, 3, 2, 1].map((score) => `<option value="${score}">${score} · ${scoreWord(score)}</option>`).join('')}
              <option value="none">Unscored</option>
            </select>
          </div>
          <button type="button" class="btn btn-ghost btn-sm" id="reflection-clear" hidden>${icon('x')} Clear</button>
          <div class="export-group" aria-label="Export digests">
            <span class="export-label">Export</span>
            <a class="export-link" href="${exportUrl('day', date)}" download title="Download ${esc(formatMedium(date))} as Markdown">Day</a>
            <a class="export-link" href="${exportUrl('month', date.slice(0, 7))}" download title="Download ${esc(date.slice(0, 7))} as Markdown">Month</a>
            <a class="export-link" href="${exportUrl('year', String(data.year))}" download title="Download ${data.year} as Markdown">Year</a>
          </div>
        </div>
        <div id="reflections-list"></div>
      </section>`;
  }

  /* ------------------------------------------------------------------ shell */

  const exportScope = horizon === 'month' ? 'month' : horizon === 'day' ? 'day' : 'year';
  const exportKey = exportScope === 'day' ? date : exportScope === 'month' ? date.slice(0, 7) : String(data.year);
  const exportLabel = `${HORIZON_LABELS[exportScope]} digest`;
  const isEmptyRange = summary.total_goals === 0 && summary.reviewed_days === 0 && summary.active_days === 0;
  const rangeLine = joinRange(data.range.start, data.range.end);
  const tabs = HORIZON_TABS.map(
    (key) => `
      <a class="horizon-tab${key === horizon ? ' is-active' : ''}" href="#/dashboard/${key}/${esc(date)}"
        ${key === horizon ? 'aria-current="page"' : ''}>${HORIZON_LABELS[key]}</a>`,
  ).join('');

  root.innerHTML = `
    <div class="page-head dashboard-head">
      <div class="page-head-copy">
        <p class="eyebrow">Dashboard · ${esc(horizonLabel)} view</p>
        <h1>${esc(data.range.label)} <span class="h1-soft">in review</span></h1>
        <p class="lede">The honest picture of ${esc(rangeLine)}: what got done, what rolled forward, and how the days felt.</p>
      </div>
      <div class="head-actions">
        <div class="date-nav" role="group" aria-label="Choose a date to anchor the dashboard">
          <button type="button" class="icon-btn" data-nav-date="-1" aria-label="Previous ${esc(horizonLabel.toLowerCase())}" title="Previous ${esc(horizonLabel.toLowerCase())}">${icon('chevron-left')}</button>
          <input type="date" id="dashboard-date-input" value="${esc(date)}" aria-label="Anchor date">
          <button type="button" class="icon-btn" data-nav-date="1" aria-label="Next ${esc(horizonLabel.toLowerCase())}" title="Next ${esc(horizonLabel.toLowerCase())}">${icon('chevron-right')}</button>
          ${date === ctx.today ? '' : `<button type="button" class="date-nav-today" data-go-today>Today</button>`}
        </div>
        <a class="btn btn-ghost btn-sm" href="${exportUrl(exportScope, exportKey)}" download title="Download the ${esc(exportLabel.toLowerCase())} as Markdown">${icon('download')} ${esc(exportLabel)}</a>
      </div>
    </div>

    <nav class="horizon-tabs" aria-label="Dashboard horizon">${tabs}</nav>

    <div class="dash-content">
      ${
        isEmptyRange
          ? `<div class="dash-empty-note">
              <span class="dash-empty-icon" aria-hidden="true">${icon('sparkle')}</span>
              <div>
                <h2>A blank page, for now</h2>
                <p>Nothing has been logged in ${esc(rangeLine)} yet. Add one small goal for today, or start the evening review when you are ready.</p>
              </div>
              <div class="dash-empty-actions">
                <a class="btn btn-primary btn-sm" href="#/today/${esc(ctx.today)}">${icon('plus')} Open Today</a>
                <a class="btn btn-ghost btn-sm" href="#/review/${esc(date)}">${icon('moon')} Start a review</a>
              </div>
            </div>`
          : ''
      }

      ${kpiHtml()}

      <div class="dash-split">
        ${horizonCardHtml()}
        ${rhythmCardHtml()}
      </div>

      ${chartCardHtml()}

      <div class="dash-split">
        ${scoreCardHtml()}
        ${frictionCardHtml()}
      </div>

      ${alignmentCardHtml()}
      ${heatmapCardHtml()}
      ${reflectionsCardHtml()}

      <p class="dash-footnote">${icon('clock')} Calculated ${esc(formatTimestamp(data.generated_at))} from this computer’s local notebook. Correlation is not causation; the numbers are here to notice patterns, not to judge the days.</p>
    </div>
  `;

  renderReflections();
  wireCharts(root);

  /* ------------------------------------------------------------------ events */

  root.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;

    const modeButton = target.closest('[data-heatmap-mode]');
    if (modeButton) {
      const nextMode = modeButton.getAttribute('data-heatmap-mode');
      if (nextMode && heatModes[nextMode]) {
        heatmapMode = nextMode;
        renderHeatmap();
      }
      return;
    }
    const heatDay = target.closest('[data-heat-date]');
    if (heatDay) {
      ctx.go(`/today/${heatDay.getAttribute('data-heat-date')}`);
      return;
    }
    if (target.closest('[data-clear-reflection-filters]') || target.closest('#reflection-clear')) {
      resetReflectionFilters();
      return;
    }
    const navDate = target.closest('[data-nav-date]');
    if (navDate) {
      const delta = Number(navDate.getAttribute('data-nav-date')) || 0;
      ctx.go(`/dashboard/${horizon}/${shiftPeriod(date, horizon, delta)}`);
      return;
    }
    if (target.closest('[data-go-today]')) {
      ctx.go(`/dashboard/${horizon}/${ctx.today}`);
    }
  });

  root.addEventListener('input', (event) => {
    const target = event.target;
    if (target instanceof HTMLInputElement && target.id === 'reflection-search') {
      reflectionQuery = target.value;
      renderReflections();
    }
  });

  root.addEventListener('change', (event) => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    if (target.id === 'reflection-score' && target instanceof HTMLSelectElement) {
      reflectionScore = target.value;
      renderReflections();
      return;
    }
    if (target.id === 'dashboard-date-input' && target instanceof HTMLInputElement) {
      const value = target.value;
      if (/^\d{4}-\d{2}-\d{2}$/.test(value)) ctx.go(`/dashboard/${horizon}/${value}`);
      else target.value = date;
    }
  });
}
