/* ============================================================
   America250 CFC — Admin dashboard
   Fetches /.netlify/functions/admin-list every 10s, renders the
   stats + filterable table + detail drawer + status overrides.
   ============================================================ */

(function () {
  'use strict';

  var POLL_INTERVAL_MS = 10000;
  var LIST_ENDPOINT = '/.netlify/functions/admin-list';
  var UPDATE_ENDPOINT = '/.netlify/functions/admin-update';
  var DRAFTS_ENDPOINT = '/.netlify/functions/admin-list-drafts';

  // ---------- DOM ----------
  var statusDot = document.getElementById('status-dot');
  var statusText = document.getElementById('status-text');
  var updatedAt = document.getElementById('updated-at');
  var btnRefresh = document.getElementById('btn-refresh');
  var tbody = document.getElementById('admin-tbody');
  var emptyMsg = document.getElementById('admin-empty');
  var pillsEl = document.getElementById('filter-pills');
  var searchInput = document.getElementById('search-input');
  var statsSummary = document.getElementById('stats-summary');
  var pagerEl = document.getElementById('pager');
  var pagerRange = document.getElementById('pager-range');
  var pagerPage = document.getElementById('pager-page');
  var pagerPrev = document.getElementById('pager-prev');
  var pagerNext = document.getElementById('pager-next');
  var pagerSize = document.getElementById('pager-size');
  var drawer = document.getElementById('drawer');
  var drawerScrim = document.getElementById('drawer-scrim');
  var drawerClose = document.getElementById('drawer-close');
  var drawerId = document.getElementById('drawer-id');
  var drawerTitle = document.getElementById('drawer-title');
  var drawerSub = document.getElementById('drawer-sub');
  var drawerBody = document.getElementById('drawer-body');
  var drawerFoot = document.getElementById('drawer-foot');

  // ---------- State ----------
  var state = {
    rows: [],
    stats: null,
    filter: 'all',
    search: '',
    activeRow: null,
    fetchInFlight: false,
    pollTimer: null,
    judgesProgress: [],
    judging: null,        // { ready, judges, assignments, score_status } from admin-list
    inbox: [],
    inboxAlias: 'all',
    inboxStatus: 'all',
    inboxPage: 1,
    inboxPageSize: '25', // string mirrors <select> value; 'all' disables paging
    inboxActive: null,    // current open inbox message
    audit: [],
    page: 1,
    pageSize: '50', // string mirrors <select> value; 'all' disables paging
    drafts: [],
    draftsLoaded: false,
    draftFilter: 'all',
    draftSearch: '',
    activeDraft: null,
    messageTarget: null, // { endpoint, idKey, idValue, context, subjectDefault } for the shared compose modal
  };
  var selectedIds = new Set(); // #10 bulk-selection of application ids
  var selectedDraftTokens = new Set(); // bulk-selection of draft tokens (separate set — different id shape/table)
  var selectedInboxIds = new Set(); // bulk-selection of inbox message ids

  // ---------- Helpers ----------
  function fmtMoney(v) {
    if (v == null || v === '') return '—';
    var n = parseInt(v, 10);
    if (isNaN(n)) return v;
    return '$' + n.toLocaleString('en-US');
  }
  function fmtDate(v) {
    if (!v) return '—';
    var d = new Date(v);
    if (isNaN(d)) return v;
    var now = new Date();
    var sameDay = d.toDateString() === now.toDateString();
    if (sameDay) {
      return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
    }
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) +
      ' · ' + d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  }
  function fmtDateLong(v) {
    if (!v) return '—';
    var d = new Date(v);
    if (isNaN(d)) return v;
    return d.toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' });
  }
  function escHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function setStatusPill(state) {
    statusDot.className = 'admin-bar__dot';
    if (state === 'live')    { statusDot.classList.add('is-live');    statusText.textContent = 'Live'; }
    if (state === 'loading') { statusDot.classList.add('is-loading'); statusText.textContent = 'Refreshing…'; }
    if (state === 'error')   { statusDot.classList.add('is-error');   statusText.textContent = 'Connection error'; }
  }

  function statusBadge(s) {
    return '<span class="badge badge--' + escHtml(s || 'submitted') + '">' + escHtml(s || 'submitted') + '</span>';
  }
  function aiBadge(s) {
    if (!s) return '<span class="badge badge--pending">pending</span>';
    return '<span class="badge badge--' + escHtml(s) + '">' + escHtml(s) + '</span>';
  }

  // ---------- Filtering ----------
  function applyFilters() {
    var q = state.search.trim().toLowerCase();
    var f = state.filter;
    return state.rows.filter(function (r) {
      if (f !== 'all' && r.status !== f) return false;
      if (!q) return true;
      var hay = [
        r.id, r.lead_name, r.lead_email, r.org_name, r.proj_title,
        r.proj_summary, r.proj_city, r.proj_state, r.proj_category,
      ].filter(Boolean).join(' ').toLowerCase();
      return hay.indexOf(q) !== -1;
    });
  }

  // ---------- Render: judging (progress + assignments) ----------
  var FINAL_POOL_TARGET = 25;                       // planned number of finalists
  var POOL_STATUSES = ['in_judging', 'finalist', 'winner'];
  function inPool(r) { return POOL_STATUSES.indexOf(r.status) !== -1; }
  function poolRows() {
    return (state.rows || []).filter(inPool).sort(function (a, b) {
      return String(a.proj_title || '').localeCompare(String(b.proj_title || ''));
    });
  }
  function plural(n, word) { return n + ' ' + word + (n === 1 ? '' : 's'); }

  function renderJudgesProgress(judgesProgress) {
    judgesProgress = judgesProgress || [];
    var pool = poolRows().length;
    var fullySubmitted = judgesProgress.filter(function (j) { return j.submitted >= j.total && j.total > 0; }).length;
    document.getElementById('judging-sub').textContent =
      plural(judgesProgress.length, 'active judge') +
      ' · ' + pool + ' of ' + FINAL_POOL_TARGET + ' finalists in the judging pool' +
      (fullySubmitted ? ' · ' + plural(fullySubmitted, 'judge') + ' complete' : '');

    var html = judgesProgress.map(function (j) {
      var pct = j.total ? Math.round(100 * j.submitted / j.total) : 0;
      var complete = j.total > 0 && j.submitted >= j.total;
      return [
        '<div class="judge-progress', complete ? ' is-complete' : '', '">',
          '<button type="button" class="judge-progress__remove" data-remove-judge="', escHtml(j.judge_id), '" aria-label="Remove ', escHtml(j.name), '">Remove</button>',
          '<div class="judge-progress__name">', escHtml(j.name), '</div>',
          '<div class="judge-progress__email">', escHtml(j.email || ''), '</div>',
          '<div class="judge-progress__bar"><div class="judge-progress__fill" style="width:', String(pct), '%"></div></div>',
          '<div class="judge-progress__meta">',
            (j.total
              ? '<span><strong>' + String(j.submitted) + '</strong> of ' + String(j.total) + ' assigned scored</span>'
              : '<span>Nothing assigned yet</span>'),
            '<span>', String(pct), '%</span>',
          '</div>',
          (j.draft || j.recused
            ? '<div class="judge-progress__meta" style="margin-top:4px;">' +
              (j.draft ? '<span>' + j.draft + ' in progress</span>' : '<span></span>') +
              (j.recused ? '<span>' + j.recused + ' recused</span>' : '<span></span>') +
              '</div>'
            : ''),
        '</div>',
      ].join('');
    }).join('');
    document.getElementById('judging-grid').innerHTML = html;
  }

  // ----- Assignments grid: one row per finalist, one column per judge -----
  // `assignDraft` holds unsaved ticks as "judgeId|appId" keys; null means the
  // grid mirrors the server. Polling refreshes never overwrite a draft.
  var assignDraft = null;
  var assignSaving = false;
  var assignSig = '';
  var assignMsgEl = document.getElementById('assign-msg');
  function aKey(judgeId, appId) { return judgeId + '|' + appId; }
  function setAssignMsg(text, cls) {
    assignMsgEl.textContent = text || '';
    assignMsgEl.className = 'assign__msg' + (cls ? ' ' + cls : '');
  }
  // Server-side assignments, limited to cells that are actually in the grid.
  function serverAssignSet() {
    var j = state.judging || {};
    var judgeOk = {}, appOk = {};
    (j.judges || []).forEach(function (x) { judgeOk[x.id] = true; });
    poolRows().forEach(function (r) { appOk[r.id] = true; });
    var set = new Set();
    (j.assignments || []).forEach(function (p) {
      if (judgeOk[p[0]] && appOk[p[1]]) set.add(aKey(p[0], p[1]));
    });
    return set;
  }
  function assignDiff() {
    var server = serverAssignSet();
    var draft = assignDraft || server;
    var assign = [], unassign = [];
    draft.forEach(function (k) { if (!server.has(k)) assign.push(k.split('|')); });
    server.forEach(function (k) { if (!draft.has(k)) unassign.push(k.split('|')); });
    return { assign: assign, unassign: unassign, server: server, draft: draft };
  }

  function renderAssignments(force) {
    var j = state.judging;
    var judges = (j && j.judges) || [];
    var pool = poolRows();
    var subEl = document.getElementById('assign-sub');
    var noteEl = document.getElementById('assign-note');
    var scrollEl = document.getElementById('assign-scroll');
    var actionsEl = document.getElementById('assign-actions');
    var legendEl = document.getElementById('assign-legend');
    function showNote(html) {
      noteEl.innerHTML = html; noteEl.hidden = false;
      scrollEl.hidden = true; actionsEl.hidden = true; legendEl.hidden = true;
      assignDraft = null; assignSig = '';
    }

    subEl.textContent = 'Choose which judges score which finalists. ' +
      pool.length + ' of ' + FINAL_POOL_TARGET + ' finalists are in the judging pool' +
      (pool.length > FINAL_POOL_TARGET ? ' (more than planned).' : '.');

    if (!j) return showNote('Loading…');
    if (!j.ready) return showNote('<strong>One-time database update needed.</strong> Assignments are stored in a new table that has not been created yet. Run <code>db/migrations/2026-11-21-judge-assignments.sql</code> in Supabase, then refresh.');
    if (!pool.length) return showNote('<strong>No finalists in the judging pool yet.</strong> In the applications table below, tick your ' + FINAL_POOL_TARGET + ' finalists and choose <em>Send to judging</em>. They will then appear here to assign.');
    if (!judges.length) return showNote('<strong>No judges yet.</strong> Use <em>Invite judge</em> at the top of the page. Each judge gets an email with a sign-in link, and appears here as a column.');

    // Drop draft keys for judges/applications that left the grid.
    var valid = {};
    judges.forEach(function (jd) { pool.forEach(function (r) { valid[aKey(jd.id, r.id)] = true; }); });
    if (assignDraft) assignDraft.forEach(function (k) { if (!valid[k]) assignDraft.delete(k); });

    var d = assignDiff();
    var dirty = d.assign.length + d.unassign.length > 0;
    if (!dirty) assignDraft = null;

    var scoreBy = {}, totalBy = {};
    (j.score_status || []).forEach(function (t) { scoreBy[aKey(t[0], t[1])] = t[2]; totalBy[aKey(t[0], t[1])] = t[3]; });

    // Skip the DOM rebuild when nothing changed, so a polling refresh doesn't
    // steal focus or flicker while the admin is working in the grid.
    var sig = JSON.stringify([
      judges.map(function (x) { return [x.id, x.name]; }),
      pool.map(function (r) { return [r.id, r.proj_title, r.org_name, r.status]; }),
      Array.from(d.server).sort(), Array.from(d.draft).sort(), j.score_status || [], assignSaving,
    ]);
    noteEl.hidden = true; scrollEl.hidden = false; actionsEl.hidden = false; legendEl.hidden = false;
    document.getElementById('assign-save').disabled = !dirty || assignSaving;
    document.getElementById('assign-discard').hidden = !dirty;
    if (dirty && !assignSaving) {
      var bits = [];
      if (d.assign.length) bits.push(d.assign.length + ' to add');
      if (d.unassign.length) bits.push(d.unassign.length + ' to remove');
      setAssignMsg('Unsaved changes: ' + bits.join(', ') + '. Judges see nothing new until you save.', 'is-dirty');
    } else if (!dirty && assignMsgEl.classList.contains('is-dirty')) {
      setAssignMsg('');
    }
    if (!force && sig === assignSig) return;
    assignSig = sig;

    var active = document.activeElement;
    var focusKey = active && active.getAttribute ? active.getAttribute('data-akey') : null;

    var head = ['<thead><tr><th class="assign-app" scope="col">Finalist</th>'];
    judges.forEach(function (jd) {
      var n = pool.filter(function (r) { return d.draft.has(aKey(jd.id, r.id)); }).length;
      head.push(
        '<th scope="col" title="', escHtml(jd.email || ''), '">',
          '<span class="assign-judge__name">', escHtml(jd.name), '</span>',
          '<span class="assign-judge__count">', String(n), ' of ', String(pool.length), '</span>',
          '<button type="button" class="assign-link" data-acol="', escHtml(jd.id), '" data-aset="1" aria-label="Assign all finalists to ', escHtml(jd.name), '">All</button>',
          '<button type="button" class="assign-link" data-acol="', escHtml(jd.id), '" data-aset="0" aria-label="Remove all finalists from ', escHtml(jd.name), '">None</button>',
        '</th>');
    });
    head.push('</tr></thead>');

    // Label for the score link beside an assigned tick.
    function scoreLabel(k) {
      var st = scoreBy[k];
      if (st === 'submitted') return totalBy[k] != null ? String(Number(totalBy[k])) : 'final';
      if (st === 'draft') return 'draft';
      if (st === 'recused') return 'recused';
      return 'enter';
    }
    var body = ['<tbody>'];
    pool.forEach(function (r) {
      var n = judges.filter(function (jd) { return d.draft.has(aKey(jd.id, r.id)); }).length;
      body.push('<tr><td class="assign-app">',
        '<span class="assign-app__title">', escHtml(r.proj_title || '(untitled)'), '</span>',
        '<span class="assign-app__org">', escHtml(r.org_name || ''), '</span>',
        '<span class="assign-app__n">', plural(n, 'judge'), '</span> ',
        '<button type="button" class="assign-link" data-arow="', escHtml(r.id), '" data-aset="1">All</button>',
        '<button type="button" class="assign-link" data-arow="', escHtml(r.id), '" data-aset="0">None</button>',
        '</td>');
      judges.forEach(function (jd) {
        var k = aKey(jd.id, r.id);
        var on = d.draft.has(k);
        var changed = on !== d.server.has(k);
        // The score editor is offered only for assignments that are saved.
        var saved = d.server.has(k);
        body.push('<td', changed ? ' class="is-changed"' : '', '>',
          '<input type="checkbox" data-akey="', escHtml(k), '"', on ? ' checked' : '', assignSaving ? ' disabled' : '',
          ' aria-label="', escHtml(jd.name), ' scores ', escHtml(r.proj_title || 'this application'), '" />',
          saved
            ? '<button type="button" class="assign-score' + (scoreBy[k] ? ' assign-score--' + scoreBy[k] : '') +
              '" data-score-judge="' + escHtml(jd.id) + '" data-score-app="' + escHtml(r.id) +
              '" title="Enter or edit ' + escHtml(jd.name) + '\'s scores for this application">' + escHtml(scoreLabel(k)) + '</button>'
            : (scoreBy[k] ? '<span class="assign-score assign-score--' + scoreBy[k] + '" title="Score kept; not currently assigned">' + escHtml(scoreLabel(k)) + '</span>' : ''),
          '</td>');
      });
      body.push('</tr>');
    });
    body.push('</tbody>');
    var table = document.getElementById('assign-table');
    table.innerHTML = head.join('') + body.join('');
    if (focusKey) {
      var again = table.querySelector('input[data-akey="' + focusKey + '"]');
      if (again) again.focus();
    }
  }

  // Edit helpers: every edit starts from the current draft (or the server set).
  function editAssignments(fn) {
    if (assignSaving) return;
    if (!assignDraft) assignDraft = new Set(serverAssignSet());
    fn(assignDraft);
    renderAssignments(true);
  }
  function setCells(judgeIds, appIds, on) {
    editAssignments(function (set) {
      judgeIds.forEach(function (jid) {
        appIds.forEach(function (aid) { if (on) set.add(aKey(jid, aid)); else set.delete(aKey(jid, aid)); });
      });
    });
  }
  function gridJudgeIds() { return ((state.judging && state.judging.judges) || []).map(function (x) { return x.id; }); }
  function gridAppIds() { return poolRows().map(function (r) { return r.id; }); }

  (function wireAssignments() {
    var table = document.getElementById('assign-table');
    table.addEventListener('change', function (e) {
      var k = e.target.getAttribute && e.target.getAttribute('data-akey');
      if (!k) return;
      var on = e.target.checked;
      editAssignments(function (set) { if (on) set.add(k); else set.delete(k); });
    });
    table.addEventListener('click', function (e) {
      var sb = e.target.closest('button.assign-score');
      if (sb) { openScoreEditor(sb.getAttribute('data-score-judge'), sb.getAttribute('data-score-app')); return; }
      var btn = e.target.closest('.assign-link');
      if (!btn) return;
      var on = btn.getAttribute('data-aset') === '1';
      if (btn.hasAttribute('data-acol')) setCells([btn.getAttribute('data-acol')], gridAppIds(), on);
      else setCells(gridJudgeIds(), [btn.getAttribute('data-arow')], on);
    });
    document.getElementById('assign-all').addEventListener('click', function () { setCells(gridJudgeIds(), gridAppIds(), true); });
    document.getElementById('assign-none').addEventListener('click', function () { setCells(gridJudgeIds(), gridAppIds(), false); });
    document.getElementById('assign-discard').addEventListener('click', function () {
      assignDraft = null; setAssignMsg(''); renderAssignments(true);
    });
    document.getElementById('assign-save').addEventListener('click', saveAssignments);
    window.addEventListener('beforeunload', function (e) {
      if (!assignDraft) return;
      e.preventDefault(); e.returnValue = ''; return '';
    });
  })();

  // ----- Remove a judge -----
  var removeModal = document.getElementById('remove-judge-modal');
  var removeMsg = document.getElementById('remove-judge-msg');
  var removeGo = document.getElementById('remove-judge-go');
  var removeTarget = null;
  function setRemoveMsg(t, cls) { removeMsg.textContent = t || ''; removeMsg.className = 'invite-msg' + (cls ? ' ' + cls : ''); }
  function closeRemoveJudge() { removeModal.setAttribute('aria-hidden', 'true'); removeTarget = null; }
  function openRemoveJudge(judgeId) {
    var j = (state.judgesProgress || []).find(function (x) { return x.judge_id === judgeId; });
    if (!j) return;
    removeTarget = judgeId;
    var counts = { submitted: 0, draft: 0, recused: 0 };
    ((state.judging && state.judging.score_status) || []).forEach(function (t) {
      if (t[0] === judgeId) counts[t[2]] = (counts[t[2]] || 0) + 1;
    });
    var nScores = counts.submitted + counts.draft + counts.recused;
    var nAssigned = ((state.judging && state.judging.assignments) || []).filter(function (p) { return p[0] === judgeId; }).length;
    document.getElementById('remove-judge-title').textContent = 'Remove ' + j.name + '?';
    document.getElementById('remove-judge-sub').textContent =
      (j.email ? j.email + '. ' : '') + 'They will lose access to the judge portal straight away, and their ' +
      plural(nAssigned, 'assignment') + ' will be removed.';
    var wrap = document.getElementById('remove-judge-scores-wrap');
    var box = document.getElementById('remove-judge-delete-scores');
    box.checked = false;
    wrap.hidden = nScores === 0;
    document.getElementById('remove-judge-scores-text').textContent =
      'Also permanently delete their ' + plural(nScores, 'score') + ' (' + counts.submitted + ' final, ' + counts.draft +
      ' draft, ' + counts.recused + ' recused). If left unticked, the scores are kept and final scores still count in the results.';
    setRemoveMsg('');
    removeGo.disabled = false;
    removeModal.setAttribute('aria-hidden', 'false');
  }
  document.getElementById('judging-grid').addEventListener('click', function (e) {
    var b = e.target.closest('[data-remove-judge]');
    if (b) openRemoveJudge(b.getAttribute('data-remove-judge'));
  });
  document.querySelectorAll('[data-remove-close]').forEach(function (el) { el.addEventListener('click', closeRemoveJudge); });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && removeModal.getAttribute('aria-hidden') === 'false') closeRemoveJudge();
  });
  removeGo.addEventListener('click', async function () {
    if (!removeTarget) return;
    var deleteScores = document.getElementById('remove-judge-delete-scores').checked;
    if (deleteScores && !window.confirm('Permanently delete this judge\'s scores? This cannot be undone.')) return;
    if (assignDraft && !window.confirm('You have unsaved assignment changes. Unsaved ticks for this judge will be dropped. Continue?')) return;
    removeGo.disabled = true;
    setRemoveMsg('Removing…');
    try {
      var res = await fetch('/.netlify/functions/admin-remove-judge', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'include',
        body: JSON.stringify({ judge_id: removeTarget, delete_scores: deleteScores }),
      });
      var data = await res.json().catch(function () { return {}; });
      if (!res.ok && !data.removed) throw new Error(data.error === 'judge_not_found' ? 'That judge no longer exists.' : 'Could not remove the judge (' + (data.error || 'HTTP ' + res.status) + ').');
      // Drop them from the local view straight away, then refresh.
      var gone = removeTarget;
      state.judgesProgress = (state.judgesProgress || []).filter(function (x) { return x.judge_id !== gone; });
      if (state.judging) {
        state.judging.judges = (state.judging.judges || []).filter(function (x) { return x.id !== gone; });
        state.judging.assignments = (state.judging.assignments || []).filter(function (p) { return p[0] !== gone; });
      }
      renderJudgesProgress(state.judgesProgress);
      renderAssignments(true);
      if (data.removed && !res.ok) {
        setRemoveMsg('Access removed, but some clean-up did not finish. Refresh and check the Assignments grid.', 'is-err');
        removeGo.disabled = true;
      } else {
        setRemoveMsg('Removed.', 'is-ok');
        setTimeout(closeRemoveJudge, 700);
      }
      fetchData();
    } catch (err) {
      setRemoveMsg(err.message || 'Could not remove the judge.', 'is-err');
      removeGo.disabled = false;
    }
  });

  // ----- Admin score editor: enter / edit scores on a judge's behalf -----
  // Same five criteria and weights as the judge portal and the database.
  var SCORE_DIMS = [
    { key: 'community',      col: 'dim_community',      name: 'Community impact', weight: 25 },
    { key: 'feasibility',    col: 'dim_feasibility',    name: 'Feasibility',      weight: 20 },
    { key: 'innovation',     col: 'dim_innovation',     name: 'Innovation',       weight: 20 },
    { key: 'sustainability', col: 'dim_sustainability', name: 'Sustainability',   weight: 20 },
    { key: 'founder_team',   col: 'dim_founder_team',   name: 'Founder & team',   weight: 15 },
  ];
  var scoreModal = document.getElementById('score-modal');
  var scoreForm = document.getElementById('score-form');
  var scoreMsg = document.getElementById('score-edit-msg');
  var scoreSaveBtn = document.getElementById('score-edit-save');
  var scoreTarget = null;  // { judgeId, appId }
  function setScoreMsg(t, cls) { scoreMsg.textContent = t || ''; scoreMsg.className = 'invite-msg' + (cls ? ' ' + cls : ''); }

  function readScoreForm() {
    var dims = {}, comments = {}, bad = null;
    SCORE_DIMS.forEach(function (d) {
      var raw = scoreForm.querySelector('[data-edit-num="' + d.key + '"]').value.trim();
      if (raw === '') dims[d.col] = null;
      else if (/^\d{1,2}$/.test(raw) && Number(raw) <= 10) dims[d.col] = Number(raw);
      else { dims[d.col] = null; bad = bad || d.name; }
      var c = scoreForm.querySelector('[data-edit-note="' + d.key + '"]').value.trim();
      if (c) comments[d.key] = c.slice(0, 1000);
    });
    return { dims: dims, comments: comments, bad: bad };
  }
  function updateScoreEditTotal() {
    var v = readScoreForm(), sum = 0, n = 0;
    SCORE_DIMS.forEach(function (d) { if (v.dims[d.col] != null) { sum += v.dims[d.col] * d.weight; n++; } });
    document.getElementById('score-edit-total').textContent =
      n === 0 ? '—' : (sum / 10) + ' / 100' + (n < SCORE_DIMS.length ? '  (so far, ' + n + ' of 5)' : '');
  }
  function closeScoreEditor() { scoreModal.setAttribute('aria-hidden', 'true'); scoreTarget = null; }

  async function openScoreEditor(judgeId, appId) {
    var judge = ((state.judging && state.judging.judges) || []).find(function (x) { return x.id === judgeId; });
    var app = (state.rows || []).find(function (r) { return r.id === appId; });
    if (!judge || !app) return;
    scoreTarget = { judgeId: judgeId, appId: appId };
    document.getElementById('score-modal-title').textContent = 'Scores from ' + judge.name;
    document.getElementById('score-modal-sub').textContent =
      (app.proj_title || '(untitled)') + (app.org_name ? ' · ' + app.org_name : '') +
      '. Use this for a judge who cannot use the judge portal, or to correct or reopen a score.';
    document.getElementById('score-edit-rows').innerHTML = SCORE_DIMS.map(function (d) {
      return '<div class="score-edit__row">' +
        '<label class="score-edit__name" for="edit-num-' + d.key + '">' + escHtml(d.name) + '<small>' + d.weight + '% · 0–10</small></label>' +
        '<input type="number" id="edit-num-' + d.key + '" data-edit-num="' + d.key + '" min="0" max="10" step="1" inputmode="numeric" />' +
        '<textarea data-edit-note="' + d.key + '" maxlength="1000" placeholder="Judge\'s comment (optional)" aria-label="' + escHtml(d.name) + ' comment"></textarea>' +
        '</div>';
    }).join('');
    document.getElementById('score-edit-status').value = 'submitted';
    updateScoreEditTotal();
    scoreSaveBtn.disabled = true;
    setScoreMsg('Loading current scores…');
    scoreModal.setAttribute('aria-hidden', 'false');
    try {
      var res = await fetch('/.netlify/functions/admin-score?judge_id=' + encodeURIComponent(judgeId) +
        '&application_id=' + encodeURIComponent(appId), { credentials: 'include' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      var data = await res.json();
      // Ignore the answer if the editor was closed or reopened for another cell meanwhile.
      if (!scoreTarget || scoreTarget.judgeId !== judgeId || scoreTarget.appId !== appId) return;
      var sc = data.score;
      if (sc) {
        SCORE_DIMS.forEach(function (d) {
          scoreForm.querySelector('[data-edit-num="' + d.key + '"]').value = sc[d.col] == null ? '' : sc[d.col];
          scoreForm.querySelector('[data-edit-note="' + d.key + '"]').value = (sc.comments && sc.comments[d.key]) || '';
        });
        document.getElementById('score-edit-status').value = sc.status;
      }
      updateScoreEditTotal();
      setScoreMsg(sc ? 'Current status: ' + ({ submitted: 'final', draft: 'draft', recused: 'recused' }[sc.status] || sc.status) + '.' : 'No scores recorded yet.');
      scoreSaveBtn.disabled = false;
      var first = scoreForm.querySelector('input[type="number"]');
      if (first) first.focus();
    } catch (err) {
      setScoreMsg('Could not load the current scores. Close and try again.', 'is-err');
    }
  }

  scoreForm.addEventListener('input', function () {
    updateScoreEditTotal();
    if (scoreMsg.classList.contains('is-err')) setScoreMsg('');   // clear a stale validation message
  });
  document.getElementById('score-edit-status').addEventListener('change', function () {
    if (scoreMsg.classList.contains('is-err')) setScoreMsg('');
  });
  document.querySelectorAll('[data-score-close]').forEach(function (el) { el.addEventListener('click', closeScoreEditor); });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && scoreModal.getAttribute('aria-hidden') === 'false') closeScoreEditor();
  });
  scoreForm.addEventListener('submit', async function (e) {
    e.preventDefault();
    if (!scoreTarget) return;
    var v = readScoreForm();
    var status = document.getElementById('score-edit-status').value;
    if (v.bad) { setScoreMsg(v.bad + ' must be a whole number from 0 to 10.', 'is-err'); return; }
    var missing = SCORE_DIMS.filter(function (d) { return v.dims[d.col] == null; }).length;
    if (status === 'submitted' && missing) { setScoreMsg('Final needs all five scores (' + missing + ' missing). Save as Draft instead, or fill them in.', 'is-err'); return; }
    if (status === 'recused' && missing < SCORE_DIMS.length &&
        !window.confirm('Recused records no score. The numbers entered here will be cleared. Continue?')) return;
    var ERR = {
      not_assigned: 'This application is not assigned to that judge. Save the assignment first.',
      unknown_or_inactive_judge: 'That judge is no longer active.',
      incomplete_scores: 'Final needs all five scores.',
    };
    scoreSaveBtn.disabled = true;
    setScoreMsg('Saving…');
    try {
      var res = await fetch('/.netlify/functions/admin-score', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'include',
        body: JSON.stringify({ judge_id: scoreTarget.judgeId, application_id: scoreTarget.appId, dims: v.dims, comments: v.comments, status: status }),
      });
      var data = await res.json().catch(function () { return {}; });
      if (!res.ok) throw new Error(ERR[data.error] || ('Save failed (' + (data.error || 'HTTP ' + res.status) + ').'));
      // Reflect it in the grid straight away, then refresh everything.
      var list = (state.judging.score_status || []).filter(function (t) {
        return !(t[0] === scoreTarget.judgeId && t[1] === scoreTarget.appId);
      });
      list.push([scoreTarget.judgeId, scoreTarget.appId, data.score.status, data.score.total]);
      state.judging.score_status = list;
      renderAssignments(true);
      setScoreMsg('Saved.', 'is-ok');
      setTimeout(closeScoreEditor, 700);
      fetchData();
    } catch (err) {
      setScoreMsg(err.message || 'Save failed.', 'is-err');
    } finally {
      scoreSaveBtn.disabled = false;
    }
  });

  async function saveAssignments() {
    var d = assignDiff();
    if (assignSaving || d.assign.length + d.unassign.length === 0) return;
    var scoreBy = {};
    ((state.judging && state.judging.score_status) || []).forEach(function (t) { scoreBy[aKey(t[0], t[1])] = t[2]; });
    var withScores = d.unassign.filter(function (p) { return scoreBy[aKey(p[0], p[1])]; }).length;
    if (withScores && !window.confirm(
      withScores + ' of the assignment(s) you are removing already have scoring started or submitted.\n\n' +
      'Those scores are kept and still count in the results, but the judge will no longer see the application. Continue?')) return;
    assignSaving = true;
    setAssignMsg('Saving…');
    renderAssignments(true);
    var ERR = {
      migration_not_applied: 'The assignments table has not been created in Supabase yet.',
      application_not_in_judging_pool: 'One of those applications is no longer in the judging pool. Refresh and try again.',
      unknown_or_inactive_judge: 'One of those judges is no longer active. Refresh and try again.',
    };
    try {
      var res = await fetch('/.netlify/functions/admin-assignments', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'include',
        body: JSON.stringify({ assign: d.assign, unassign: d.unassign }),
      });
      var data = await res.json().catch(function () { return {}; });
      if (!res.ok) throw new Error(ERR[data.error] || ('Save failed (' + (data.error || 'HTTP ' + res.status) + ').'));
      // Fold the saved changes into local state so the grid is right
      // immediately, then refresh from the server.
      var saved = new Set(d.draft);
      var kept = ((state.judging && state.judging.assignments) || []).filter(function (p) {
        return !d.server.has(aKey(p[0], p[1]));
      });
      saved.forEach(function (k) { kept.push(k.split('|')); });
      state.judging.assignments = kept;
      assignDraft = null;
      assignSaving = false;
      setAssignMsg('Saved. ' + plural(d.assign.length, 'assignment') + ' added, ' + d.unassign.length + ' removed.', 'is-ok');
      renderAssignments(true);
      fetchData();
    } catch (err) {
      assignSaving = false;
      setAssignMsg(err.message || 'Save failed.', 'is-err');
      renderAssignments(true);
    }
  }

  // ---------- Render ----------
  function render() {
    // Drop any selected ids that are no longer in the dataset (e.g. after a
    // polling refresh) so a stale selection can't target vanished rows.
    if (selectedIds.size) {
      var present = {};
      (state.rows || []).forEach(function (r) { present[r.id] = true; });
      Array.from(selectedIds).forEach(function (id) { if (!present[id]) selectedIds.delete(id); });
    }
    if (state.stats) {
      var stats = state.stats;
      // Top cards
      var setStat = function (k, v) {
        var el = document.querySelector('[data-stat="' + k + '"]');
        if (el) el.textContent = String(v == null ? 0 : v);
      };
      setStat('total', stats.total);
      setStat('screened', stats.by_status.screened || stats.by_status.approved || 0);
      setStat('flagged',  stats.by_status.flagged  || 0);
      setStat('rejected', stats.by_status.rejected || 0);
      setStat('pending',  (stats.by_status.submitted || 0));

      // Pill counts
      var counts = stats.by_status;
      Object.keys(counts).forEach(function (k) {
        var el = document.querySelector('[data-count="' + k + '"]');
        if (el) el.textContent = String(counts[k]);
      });
      var allEl = document.querySelector('[data-count="all"]');
      if (allEl) allEl.textContent = String(stats.total);

      // Summary line
      var passed = stats.by_status.screened || 0;
      var flagged = stats.by_status.flagged || 0;
      var rejected = stats.by_status.rejected || 0;
      var pending = stats.by_status.submitted || 0;
      var summary = stats.total + ' total · ' + passed + ' screened · ' + flagged + ' flagged · ' +
                    rejected + ' rejected' + (pending ? ' · ' + pending + ' awaiting AI' : '');
      statsSummary.textContent = summary;
    }

    // Table
    var filtered = applyFilters();
    if (filtered.length === 0) {
      tbody.innerHTML = '';
      emptyMsg.hidden = false;
      if (pagerEl) pagerEl.hidden = true;
      return;
    }
    emptyMsg.hidden = true;

    // Pagination over the filtered set. 'all' page size shows everything —
    // otherwise clamp the current page into range (filtering/searching can
    // shrink the result set out from under a page the admin was already on).
    var size = state.pageSize === 'all' ? filtered.length : parseInt(state.pageSize, 10) || 50;
    var pageCount = Math.max(1, Math.ceil(filtered.length / size));
    if (state.page > pageCount) state.page = pageCount;
    if (state.page < 1) state.page = 1;
    var start = (state.page - 1) * size;
    var rows = filtered.slice(start, start + size);

    if (pagerEl) {
      pagerEl.hidden = false;
      if (pagerRange) {
        pagerRange.textContent = state.pageSize === 'all'
          ? ('Showing all ' + filtered.length)
          : ('Showing ' + (start + 1) + '–' + Math.min(start + size, filtered.length) + ' of ' + filtered.length);
      }
      if (pagerPage) pagerPage.textContent = 'Page ' + state.page + ' of ' + pageCount;
      if (pagerPrev) pagerPrev.disabled = state.page <= 1;
      if (pagerNext) pagerNext.disabled = state.page >= pageCount;
    }

    var html = rows.map(function (r) {
      var loc = (r.proj_city || '—') + (r.proj_state ? ', ' + r.proj_state : '');
      return [
        '<tr data-id="', escHtml(r.id), '">',
        '<td class="col-check"><input type="checkbox" class="row-cb" data-cb-id="', escHtml(r.id), '" aria-label="Select"', (selectedIds.has(r.id) ? ' checked' : ''), ' /></td>',
        '<td><span class="cell-when">', escHtml(fmtDate(r.created_at)), '</span></td>',
        '<td>',
          '<span class="cell-lead">', escHtml(r.lead_name || '—'),
            (r.dup_email || r.dup_org ? ' <span class="dup-badge" title="Possible duplicate — shares an email or organization with another submission">DUP</span>' : ''),
          '</span>',
          '<span class="cell-lead-org">', escHtml(r.org_name || ''), '</span>',
        '</td>',
        '<td>',
          '<span class="cell-proj">', escHtml(r.proj_title || '—'), '</span>',
          '<span class="cell-proj-cat">', escHtml(r.proj_category || ''), ' · ', escHtml(r.proj_phase || ''), '</span>',
        '</td>',
        '<td><span class="cell-where">', escHtml(loc), '</span></td>',
        '<td><span class="cell-budget">', escHtml(fmtMoney(r.proj_budget_total)), '</span></td>',
        '<td>', aiBadge(r.ai_screening_result), '</td>',
        '<td>', statusBadge(r.status), '</td>',
        '<td>›</td>',
        '</tr>',
      ].join('');
    }).join('');
    tbody.innerHTML = html;

    // Re-attach row click handlers (ignore clicks on the select checkbox cell)
    Array.prototype.forEach.call(tbody.querySelectorAll('tr[data-id]'), function (tr) {
      tr.addEventListener('click', function (e) {
        if (e.target.closest('.col-check')) return;
        openDrawer(tr.getAttribute('data-id'));
      });
    });
    syncSelectAll();
  }

  // ---------- Drawer ----------
  function openDrawer(id) {
    var row = state.rows.find(function (r) { return r.id === id; });
    if (!row) return;
    state.activeRow = row;

    drawerId.textContent = row.id;
    drawerTitle.textContent = row.proj_title || '—';
    drawerSub.textContent = (row.lead_name || '—') + ' · ' + (row.org_name || '—') + ' · ' +
                            (row.proj_city || '') + (row.proj_state ? ', ' + row.proj_state : '') +
                            ' · submitted ' + fmtDateLong(row.created_at);

    // Render the body
    drawerBody.innerHTML = renderDrawerBody(row);
    var moreActions = document.getElementById('drawer-more');
    if (moreActions) moreActions.open = false;
    loadAttachments(row.id);

    // Highlight current status in the override row
    drawerFoot.querySelectorAll('.btn-mini').forEach(function (b) {
      b.classList.toggle('is-current', b.getAttribute('data-set-status') === row.status);
    });

    drawer.setAttribute('aria-hidden', 'false');
    document.body.style.overflow = 'hidden';
  }
  // Files the applicant uploaded with the application. Staff only: the links
  // come from admin-attachments, are signed, and stop working after 15 minutes
  // (re-open the application for fresh ones).
  function fmtFileSize(n) {
    n = Number(n);
    if (!n || isNaN(n)) return '';
    if (n < 1024 * 1024) return Math.max(1, Math.round(n / 1024)) + ' KB';
    return (Math.round(n / (1024 * 1024) * 10) / 10) + ' MB';
  }
  var ATTACH_KIND = { 'application/pdf': 'PDF', 'image/png': 'Image', 'image/jpeg': 'Image', 'video/mp4': 'Video' };
  async function loadAttachments(id) {
    var statusEl = document.getElementById('attach-status');
    var listEl = document.getElementById('attach-list');
    if (!statusEl || !listEl) return;
    function current() { return state.activeRow && state.activeRow.id === id && document.getElementById('attach-status') === statusEl; }
    try {
      var res = await fetch('/.netlify/functions/admin-attachments?id=' + encodeURIComponent(id), { credentials: 'include' });
      if (!current()) return;
      if (res.status === 401) { window.location.href = '/admin/'; return; }
      if (!res.ok) throw new Error('status ' + res.status);
      var data = await res.json();
      if (!current()) return;
      var files = data.attachments || [];
      if (!files.length) { statusEl.textContent = 'No attachments were uploaded with this application.'; return; }
      statusEl.textContent = files.length + (files.length === 1 ? ' file' : ' files') +
        '. Staff only; judges do not see attachments. Links work for 15 minutes.';
      listEl.innerHTML = files.map(function (f) {
        var meta = [ATTACH_KIND[f.mime_type] || 'File', fmtFileSize(f.size_bytes)].filter(Boolean).join(' · ');
        var actions = !f.download_url
          ? '<span class="attach__missing">File not found in storage</span>'
          : (f.view_url ? '<a class="attach__btn" href="' + escHtml(f.view_url) + '" target="_blank" rel="noopener noreferrer">Open</a>' : '') +
            '<a class="attach__btn" href="' + escHtml(f.download_url) + '" rel="noopener noreferrer">Download</a>';
        return '<li class="attach__item"><span class="attach__name"><strong>' + escHtml(f.filename || 'untitled') + '</strong>' +
          '<span class="attach__meta">' + escHtml(meta) + '</span></span><span class="attach__actions">' + actions + '</span></li>';
      }).join('');
    } catch (err) {
      console.error('Attachments load failed:', err);
      if (current()) statusEl.textContent = 'Could not load attachments. Close and re-open the application to try again.';
    }
  }
  function closeDrawer() {
    drawer.setAttribute('aria-hidden', 'true');
    document.body.style.overflow = '';
    state.activeRow = null;
  }
  drawerScrim.addEventListener('click', closeDrawer);
  drawerClose.addEventListener('click', closeDrawer);
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && drawer.getAttribute('aria-hidden') === 'false') closeDrawer();
  });

  // Only http(s) and mailto: are rendered as live links; anything else
  // (javascript:, data:, file:, vbscript:, jar:, etc.) is rendered as
  // plain text. Defense-in-depth — CSP also blocks `javascript:` URIs
  // because `script-src` doesn't include `'unsafe-inline'`, but we
  // belt-and-suspenders this here.
  function safeUrl(s) {
    if (typeof s !== 'string') return null;
    try {
      var u = new URL(s, window.location.href);
      var proto = (u.protocol || '').toLowerCase();
      if (proto === 'http:' || proto === 'https:' || proto === 'mailto:') return u.href;
    } catch (_) { /* fall through */ }
    return null;
  }
  function row(label, value, opts) {
    opts = opts || {};
    var dispVal = (value == null || value === '') ? '—' : String(value);
    var emptyClass = (value == null || value === '') ? ' empty' : '';
    if (opts.link && value) {
      var url = safeUrl(value);
      dispVal = url
        ? '<a href="' + escHtml(url) + '" target="_blank" rel="noopener noreferrer">' + escHtml(value) + '</a>'
        : escHtml(value);
    } else if (opts.mailto && value) {
      dispVal = '<a href="mailto:' + escHtml(value) + '">' + escHtml(value) + '</a>';
    } else {
      dispVal = escHtml(dispVal);
    }
    return '<div class="drawer__row"><dt>' + escHtml(label) + '</dt>' +
           '<dd class="' + emptyClass + '">' + dispVal + '</dd></div>';
  }
  function renderDrawerBody(r) {
    var ai = r.ai_screening_reasons || {};
    var aiCard = '';
    if (r.ai_screening_result) {
      var elig = ai.eligibility_reasons && ai.eligibility_reasons.length
        ? '<div class="group"><dt>Reasons</dt><dd><ul>' +
            ai.eligibility_reasons.map(function (x) { return '<li>' + escHtml(x) + '</li>'; }).join('') +
          '</ul></dd></div>'
        : '';
      var qNotes = ai.quality_notes && ai.quality_notes.length
        ? '<div class="group"><dt>Notes</dt><dd><ul>' +
            ai.quality_notes.map(function (x) { return '<li>' + escHtml(x) + '</li>'; }).join('') +
          '</ul></dd></div>'
        : '';
      aiCard = [
        '<div class="ai-card">',
          '<div class="ai-card__head">',
            '<h4>AI screening verdict</h4>',
            aiBadge(r.ai_screening_result),
          '</div>',
          ai.summary ? '<div class="ai-card__summary">"' + escHtml(ai.summary) + '"</div>' : '',
          '<div class="group"><dt>Eligibility</dt><dd>' + escHtml(ai.eligibility || '—') + '</dd></div>',
          '<div class="group"><dt>Quality</dt><dd>' + escHtml(ai.quality || '—') + '</dd></div>',
          elig,
          qNotes,
          r.ai_screening_at ? '<div class="ai-card__head" style="margin-top:14px;margin-bottom:0;border-top:1px solid var(--line);padding-top:12px;"><span class="ai-time">Screened ' + escHtml(fmtDateLong(r.ai_screening_at)) + '</span></div>' : '',
        '</div>',
      ].join('');
    } else {
      aiCard = '<div class="ai-card">' +
                 '<div class="ai-card__head"><h4>AI screening verdict</h4>' + aiBadge(null) + '</div>' +
                 '<p style="font-size:13.5px;color:var(--fg-65);margin:0;">' +
                   'Awaiting AI screening — usually completes within a few seconds of submission.' +
                 '</p>' +
               '</div>';
    }

    // Two blocks so a wide screen can show them side by side (see
    // .drawer__side / .drawer__main in styles.css): the review tools, and the
    // application itself. On a narrow screen they stack in this order.
    return [
      '<div class="drawer__side">',
      aiCard,
      renderPrescreenCard(r),
      renderScoringSummary(r),
      '</div>',

      '<div class="drawer__main">',
      '<section class="drawer__section">',
        '<h3>Lead applicant</h3>',
        '<dl>',
          row('Name', r.lead_name),
          row('Role', r.lead_role),
          row('Email', r.lead_email, { mailto: true }),
        '</dl>',
      '</section>',

      '<section class="drawer__section admin-edit">',
        '<h3>Admin edits</h3>',
        '<label class="admin-edit__field"><span>Lead applicant email</span>',
          '<input type="email" id="edit-lead-email" maxlength="254" value="', escHtml(r.lead_email || ''), '" />',
        '</label>',
        '<label class="admin-edit__field"><span>Note for judges <em>(judges see this beside the application)</em></span>',
          '<textarea id="edit-judge-notes" rows="3" maxlength="4000">', escHtml(r.judge_notes || ''), '</textarea>',
        '</label>',
        '<div class="admin-edit__actions">',
          '<button type="button" class="btn-mini" id="btn-save-details">Save changes</button>',
          '<span class="rescreen-msg" id="save-details-msg" aria-live="polite"></span>',
        '</div>',
      '</section>',

      '<section class="drawer__section">',
        '<h3>Organization</h3>',
        '<dl>',
          row('Name', r.org_name),
          row('Website', r.org_url, { link: true }),
          row('Type', r.org_type),
          row('EIN', r.org_ein),
          row('Team', r.team_desc),
        '</dl>',
      '</section>',

      '<section class="drawer__section">',
        '<h3>Project</h3>',
        '<dl>',
          row('Title', r.proj_title),
          row('Summary', r.proj_summary),
          row('Category', r.proj_category),
          row('Phase', r.proj_phase),
          row('Location', (r.proj_city || '') + (r.proj_state ? ', ' + r.proj_state : '')),
          row('Communities', r.proj_communities),
          row('Budget total', fmtMoney(r.proj_budget_total)),
          row('Already raised', fmtMoney(r.proj_budget_raised)),
          row('Use of $50K', r.proj_use_of_funds),
          row('Video', r.proj_video_url, { link: true }),
        '</dl>',
      '</section>',

      '<section class="drawer__section">',
        '<h3>Impact &amp; approach</h3>',
        '<dl>',
          row('Community impact (25%)', r.impact_community),
          row('Feasibility (20%)',      r.impact_feasibility),
          row('Innovation (20%)',       r.impact_innovation),
          row('Sustainability (20%)',   r.impact_sustainability),
          row('Founder & team (15%)',   r.impact_founder_team),
        '</dl>',
      '</section>',

      '<section class="drawer__section" id="drawer-attachments">',
        '<h3>Attachments</h3>',
        '<p class="attach__note" id="attach-status">Loading…</p>',
        '<ul class="attach__list" id="attach-list"></ul>',
      '</section>',

      '<section class="drawer__section">',
        '<h3>Eligibility self-attest</h3>',
        '<dl>',
          row('Lead 21+', r.elig_age),
          row('Serves U.S. adults 21+', r.elig_audience),
          row('Phase OK', r.elig_phase),
          row('Not lobbying / partisan / cash aid', r.elig_scope),
          row('No COI with partners', r.elig_coi),
          row('Registered 501(c)(3) nonprofit', r.elig_nonprofit),
        '</dl>',
      '</section>',

      '<section class="drawer__section">',
        '<h3>Audit</h3>',
        '<dl>',
          row('Application ID', r.id),
          row('Submitted at', fmtDateLong(r.created_at)),
          row('Last updated', fmtDateLong(r.updated_at)),
          row('Submission source', r.submission_source),
          row('User agent', r.user_agent),
          row('Legal terms accepted', r.legal_terms ? 'yes' : 'no'),
          row('Attribution accepted', r.legal_attribution ? 'yes' : 'no'),
        '</dl>',
      '</section>',
      '</div>',
    ].join('');
  }

  function renderScoringSummary(r) {
    var sc = r.scoring;
    if (!sc) return '';
    var inScoringPhase = ['approved','in_judging','finalist','winner'].indexOf(r.status) !== -1;
    if (!inScoringPhase && sc.n_submitted === 0) return '';

    var DIM_LABELS = {
      dim_community: 'Community',
      dim_feasibility: 'Feasibility',
      dim_innovation: 'Innovation',
      dim_sustainability: 'Sustainability',
      dim_founder_team: 'Founder/Team',
    };
    var DIM_MAXES = { dim_community: 10, dim_innovation: 10, dim_feasibility: 10, dim_sustainability: 10, dim_founder_team: 10 };
    var DIM_WEIGHTS = { dim_community: 25, dim_feasibility: 20, dim_innovation: 20, dim_sustainability: 20, dim_founder_team: 15 };

    var inner = '';
    if (sc.n_submitted === 0) {
      inner = '<p class="scoring-summary__empty">No scores submitted yet — ' +
              sc.n_in_progress + ' in progress' +
              (sc.n_recused ? ', ' + sc.n_recused + ' recused' : '') + '.</p>';
    } else {
      var perDim = '';
      Object.keys(DIM_LABELS).forEach(function (k) {
        var stats = sc.per_dim && sc.per_dim[k];
        if (stats) {
          perDim += '<span class="lab">' + DIM_LABELS[k] + '</span>' +
                    '<span class="val">' + stats.mean + ' / ' + DIM_MAXES[k] + '</span>';
        }
      });
      var perJudge = (sc.per_judge || []).map(function (pj) {
        return '<div class="scoring-summary__judges-row">' +
                 '<span class="judge-name">judge ' + escHtml(String(pj.judge_id).slice(0, 8)) + '…</span>' +
                 '<span class="judge-total">' + pj.total + ' / 100</span>' +
               '</div>';
      }).join('');

      inner = [
        '<div class="scoring-summary__stats">',
          '<div class="scoring-stat"><div class="scoring-stat__lab">Mean</div><div class="scoring-stat__num">', sc.mean, '</div></div>',
          '<div class="scoring-stat"><div class="scoring-stat__lab">Median</div><div class="scoring-stat__num">', sc.median, '</div></div>',
          '<div class="scoring-stat"><div class="scoring-stat__lab">σ (sd)</div><div class="scoring-stat__num">', sc.stddev, '</div></div>',
        '</div>',
        '<div class="scoring-summary__dims">', perDim, '</div>',
        '<div class="scoring-summary__judges">',
          '<h4 class="scoring-summary__judges-h">Per-judge totals</h4>',
          perJudge,
        '</div>',
      ].join('');
    }

    return [
      '<div class="scoring-summary" id="drawer-scoring-summary">',
        '<div class="scoring-summary__head">',
          '<h3 class="scoring-summary__h">Scoring</h3>',
          '<span class="scoring-summary__meta">',
            sc.n_submitted, ' submitted',
            (sc.n_in_progress ? ' · ' + sc.n_in_progress + ' draft' : ''),
            (sc.n_recused ? ' · ' + sc.n_recused + ' recused' : ''),
          '</span>',
        '</div>',
        inner,
      '</div>',
    ].join('');
  }

  // Judging-progress collapse toggle
  var judgingToggle = document.getElementById('btn-toggle-judging');
  if (judgingToggle) {
    judgingToggle.addEventListener('click', function () {
      var grid = document.getElementById('judging-body');
      var collapsed = grid.classList.toggle('is-collapsed');
      judgingToggle.textContent = collapsed ? 'Show' : 'Hide';
      judgingToggle.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    });
  }

  // ---------- Inbox ----------
  function fmtInboxDate(v) {
    if (!v) return '—';
    var d = new Date(v);
    if (isNaN(d)) return v;
    var now = new Date();
    var sameDay = d.toDateString() === now.toDateString();
    var thisYear = d.getFullYear() === now.getFullYear();
    if (sameDay) return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
    if (thisYear) return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    return d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
  }

  function inboxStatusBadge(s) {
    if (s === 'unread')   return '<span class="badge badge--flagged">Unread</span>';
    if (s === 'read')     return '<span class="badge badge--pending">Read</span>';
    if (s === 'replied')  return '<span class="badge badge--screened">Replied</span>';
    if (s === 'spam')     return '<span class="badge badge--rejected">Spam</span>';
    if (s === 'archived') return '<span class="badge badge--archived">Archived</span>';
    return '<span class="badge badge--pending">' + escHtml(s) + '</span>';
  }

  function applyInboxFilters() {
    var alias = state.inboxAlias;
    var status = state.inboxStatus;
    return state.inbox.filter(function (m) {
      if (alias !== 'all' && m.to_alias !== alias) return false;
      // Archived mail only shows under its own filter; "All" is the live inbox.
      if (status === 'all' ? m.status === 'archived' : m.status !== status) return false;
      return true;
    });
  }

  function renderInbox() {
    var sec = document.getElementById('admin-inbox');
    if (!sec) return;
    sec.hidden = false;

    var unread = 0, replied = 0, total = 0;
    var byAlias = {};
    state.inbox.forEach(function (m) {
      if (m.status === 'archived') return;
      total++;
      if (m.status === 'unread')  unread++;
      if (m.status === 'replied') replied++;
      byAlias[m.to_alias] = (byAlias[m.to_alias] || 0) + 1;
    });
    document.getElementById('inbox-sub').textContent =
      total + ' message' + (total === 1 ? '' : 's') +
      (unread ? ' · ' + unread + ' unread' : '') +
      (replied ? ' · ' + replied + ' replied' : '');

    // Per-alias counts
    document.querySelectorAll('[data-inbox-count-alias]').forEach(function (el) {
      var a = el.getAttribute('data-inbox-count-alias');
      el.textContent = a === 'all' ? String(total) : String(byAlias[a] || 0);
    });

    var list = document.getElementById('inbox-list');
    var inboxPager = document.getElementById('inbox-pager');
    var filtered = applyInboxFilters();
    var collapsed = list.classList.contains('is-collapsed');

    // Keep the selection to messages the current filter shows, so a bulk
    // action never touches mail the admin can't see.
    if (selectedInboxIds.size) {
      var shown = {};
      filtered.forEach(function (m) { shown[m.id] = true; });
      Array.from(selectedInboxIds).forEach(function (id) { if (!shown[id]) selectedInboxIds.delete(id); });
    }
    document.getElementById('inbox-select').hidden = collapsed || filtered.length === 0;
    document.querySelectorAll('[data-inbox-bulk="unarchive"]').forEach(function (b) { b.hidden = state.inboxStatus !== 'archived'; });
    document.querySelectorAll('[data-inbox-bulk="archive"]').forEach(function (b) { b.hidden = state.inboxStatus === 'archived'; });

    if (filtered.length === 0) {
      list.innerHTML = '';
      document.getElementById('inbox-empty').hidden = collapsed;
      if (inboxPager) inboxPager.hidden = true;
      syncInboxSelectAll();
      return;
    }
    document.getElementById('inbox-empty').hidden = true;

    // Pagination over the filtered set, same behaviour as the applications
    // table: 'all' shows everything, otherwise clamp the page into range
    // (a filter change or a poll can shrink the set under the current page).
    var size = state.inboxPageSize === 'all' ? filtered.length : parseInt(state.inboxPageSize, 10) || 25;
    var pageCount = Math.max(1, Math.ceil(filtered.length / size));
    if (state.inboxPage > pageCount) state.inboxPage = pageCount;
    if (state.inboxPage < 1) state.inboxPage = 1;
    var start = (state.inboxPage - 1) * size;
    var rows = filtered.slice(start, start + size);

    if (inboxPager) {
      inboxPager.hidden = collapsed;
      document.getElementById('inbox-pager-range').textContent = state.inboxPageSize === 'all'
        ? ('Showing all ' + filtered.length)
        : ('Showing ' + (start + 1) + '–' + Math.min(start + size, filtered.length) + ' of ' + filtered.length);
      document.getElementById('inbox-pager-page').textContent = 'Page ' + state.inboxPage + ' of ' + pageCount;
      document.getElementById('inbox-pager-prev').disabled = state.inboxPage <= 1;
      document.getElementById('inbox-pager-next').disabled = state.inboxPage >= pageCount;
    }

    var html = rows.map(function (m) {
      var fromDisp = m.from_name ? m.from_name : (m.from_address || '—');
      var subj = m.subject || '(no subject)';
      var snip = m.snippet || '';
      var cls = 'inbox-row is-' + escHtml(m.status);
      return [
        '<li class="inbox-item">',
        '<input type="checkbox" class="inbox-cb" data-inbox-cb="', escHtml(m.id), '" aria-label="Select message from ', escHtml(fromDisp), '"', (selectedInboxIds.has(m.id) ? ' checked' : ''), ' />',
        '<button type="button" class="' + cls + '" data-inbox-id="' + escHtml(m.id) + '">',
          '<span class="inbox-row__alias">', escHtml(m.to_alias), '@</span>',
          '<span class="inbox-row__from">',
            escHtml(fromDisp),
            (m.from_name ? '<span class="from-email">' + escHtml(m.from_address) + '</span>' : ''),
          '</span>',
          '<span class="inbox-row__subject">',
            escHtml(subj),
            '<span class="snippet">', escHtml(snip), '</span>',
          '</span>',
          '<span class="inbox-row__when">', escHtml(fmtInboxDate(m.received_at)), '</span>',
          '<span class="inbox-row__badge">', inboxStatusBadge(m.status), '</span>',
        '</button></li>',
      ].join('');
    }).join('');
    list.innerHTML = html;

    list.querySelectorAll('[data-inbox-id]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        openInboxDrawer(btn.getAttribute('data-inbox-id'));
      });
    });
    syncInboxSelectAll();
  }

  // ---------- Inbox bulk selection ----------
  // Same pattern as the applications and drafts bulk bars: a selection set,
  // a select-all for the visible page, and actions applied in one request.
  var inboxListEl = document.getElementById('inbox-list');
  var inboxSelectAllEl = document.getElementById('inbox-select-all');
  var inboxBulkBar = document.getElementById('inbox-bulk-bar');
  var inboxBulkMsg = document.getElementById('inbox-bulk-msg');
  function syncInboxSelectAll() {
    var cbs = inboxListEl ? inboxListEl.querySelectorAll('.inbox-cb') : [];
    var checked = 0;
    cbs.forEach(function (cb) { if (cb.checked) checked++; });
    if (inboxSelectAllEl) {
      inboxSelectAllEl.checked = cbs.length > 0 && checked === cbs.length;
      inboxSelectAllEl.indeterminate = checked > 0 && checked < cbs.length;
    }
    var n = selectedInboxIds.size;
    if (inboxBulkBar) inboxBulkBar.hidden = n === 0;
    var countEl = document.getElementById('inbox-bulk-count');
    if (countEl) countEl.textContent = n + ' selected';
  }
  if (inboxListEl) inboxListEl.addEventListener('change', function (e) {
    var cb = e.target.closest('.inbox-cb');
    if (!cb) return;
    var id = cb.getAttribute('data-inbox-cb');
    if (cb.checked) selectedInboxIds.add(id); else selectedInboxIds.delete(id);
    syncInboxSelectAll();
  });
  if (inboxSelectAllEl) inboxSelectAllEl.addEventListener('change', function () {
    inboxListEl.querySelectorAll('.inbox-cb').forEach(function (cb) {
      cb.checked = inboxSelectAllEl.checked;
      var id = cb.getAttribute('data-inbox-cb');
      if (inboxSelectAllEl.checked) selectedInboxIds.add(id); else selectedInboxIds.delete(id);
    });
    syncInboxSelectAll();
  });
  var inboxBulkClear = document.getElementById('inbox-bulk-clear');
  if (inboxBulkClear) inboxBulkClear.addEventListener('click', function () {
    selectedInboxIds.clear();
    if (inboxBulkMsg) inboxBulkMsg.textContent = '';
    renderInbox();
  });
  var INBOX_BULK_STATUS = { mark_read: 'read', mark_unread: 'unread', archive: 'archived', unarchive: 'unread', mark_spam: 'spam' };
  var INBOX_BULK_DONE = { mark_read: 'Marked read', mark_unread: 'Marked unread', archive: 'Archived', unarchive: 'Restored', mark_spam: 'Marked spam' };
  document.querySelectorAll('[data-inbox-bulk]').forEach(function (btn) {
    btn.addEventListener('click', async function () {
      var action = btn.getAttribute('data-inbox-bulk');
      var ids = Array.from(selectedInboxIds);
      if (!ids.length) return;
      var btns = inboxBulkBar.querySelectorAll('button');
      btns.forEach(function (b) { b.disabled = true; });
      if (inboxBulkMsg) { inboxBulkMsg.textContent = 'Updating ' + ids.length + '…'; inboxBulkMsg.className = 'rescreen-msg'; }
      try {
        var res = await fetch('/.netlify/functions/admin-inbox-update', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'include',
          body: JSON.stringify({ ids: ids, action: action })
        });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        // Reflect the change right away; the refresh below confirms it.
        var newStatus = INBOX_BULK_STATUS[action];
        state.inbox.forEach(function (m) {
          if (!selectedInboxIds.has(m.id)) return;
          if (action === 'mark_read' && m.status === 'replied') return;
          m.status = newStatus;
        });
        selectedInboxIds.clear();
        renderInbox();
        if (inboxBulkMsg) { inboxBulkMsg.textContent = INBOX_BULK_DONE[action] + ': ' + ids.length + '.'; inboxBulkMsg.className = 'rescreen-msg is-ok'; }
        fetchData();
      } catch (err) {
        if (inboxBulkMsg) { inboxBulkMsg.textContent = 'Update failed. Nothing was changed; try again.'; inboxBulkMsg.className = 'rescreen-msg is-err'; }
      } finally {
        btns.forEach(function (b) { b.disabled = false; });
      }
    });
  });

  // Filter pills
  document.querySelectorAll('[data-inbox-alias]').forEach(function (b) {
    b.addEventListener('click', function () {
      document.querySelectorAll('[data-inbox-alias]').forEach(function (x) { x.classList.remove('is-active'); });
      b.classList.add('is-active');
      state.inboxAlias = b.getAttribute('data-inbox-alias');
      state.inboxPage = 1;
      renderInbox();
    });
  });
  document.querySelectorAll('[data-inbox-status]').forEach(function (b) {
    b.addEventListener('click', function () {
      document.querySelectorAll('[data-inbox-status]').forEach(function (x) { x.classList.remove('is-active'); });
      b.classList.add('is-active');
      state.inboxStatus = b.getAttribute('data-inbox-status');
      state.inboxPage = 1;
      renderInbox();
    });
  });

  // Inbox section collapse toggle
  var inboxToggle = document.getElementById('btn-toggle-inbox');
  if (inboxToggle) {
    inboxToggle.addEventListener('click', function () {
      var controls = document.getElementById('inbox-controls');
      var listEl = document.getElementById('inbox-list');
      var emptyEl = document.getElementById('inbox-empty');
      var collapsed = controls.classList.toggle('is-collapsed');
      listEl.classList.toggle('is-collapsed', collapsed);
      emptyEl.hidden = collapsed || emptyEl.hidden;
      inboxToggle.textContent = collapsed ? 'Show' : 'Hide';
      inboxToggle.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
      renderInbox();
    });
  }

  // Inbox pagination
  var inboxPagerPrev = document.getElementById('inbox-pager-prev');
  var inboxPagerNext = document.getElementById('inbox-pager-next');
  var inboxPagerSize = document.getElementById('inbox-pager-size');
  function scrollInboxIntoView() {
    var sec = document.getElementById('admin-inbox');
    if (sec) sec.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }
  if (inboxPagerPrev) inboxPagerPrev.addEventListener('click', function () {
    state.inboxPage -= 1;
    renderInbox();
    scrollInboxIntoView();
  });
  if (inboxPagerNext) inboxPagerNext.addEventListener('click', function () {
    state.inboxPage += 1;
    renderInbox();
    scrollInboxIntoView();
  });
  if (inboxPagerSize) inboxPagerSize.addEventListener('change', function () {
    state.inboxPageSize = inboxPagerSize.value;
    state.inboxPage = 1;
    renderInbox();
  });

  // ---------- Inbox drawer + reply ----------
  var inboxDrawer = document.getElementById('inbox-drawer');
  var inboxDrawerScrim = document.getElementById('inbox-drawer-scrim');
  var inboxDrawerClose = document.getElementById('inbox-drawer-close');
  var inboxDrawerBody = document.getElementById('inbox-drawer-body');

  async function openInboxDrawer(id) {
    state.inboxActive = state.inbox.find(function (m) { return m.id === id; }) || { id: id };
    document.getElementById('inbox-drawer-alias').textContent = state.inboxActive.to_alias ? state.inboxActive.to_alias + '@america250cfc.org' : '—';
    document.getElementById('inbox-drawer-title').textContent = state.inboxActive.subject || '(no subject)';
    document.getElementById('inbox-drawer-sub').textContent =
      (state.inboxActive.from_name ? state.inboxActive.from_name + ' · ' : '') +
      (state.inboxActive.from_address || '—') + ' · received ' + fmtDateLong(state.inboxActive.received_at);
    inboxDrawerBody.innerHTML = '<p style="color:var(--fg-65); font-family:var(--font); font-size:13px">Loading…</p>';
    inboxDrawer.setAttribute('aria-hidden', 'false');
    document.body.style.overflow = 'hidden';

    // Auto-mark-read on first open
    if (state.inboxActive.status === 'unread') {
      try {
        await fetch('/.netlify/functions/admin-inbox-update', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({ id: id, action: 'mark_read' }),
        });
        state.inboxActive.status = 'read';
        var idx = state.inbox.findIndex(function (m) { return m.id === id; });
        if (idx > -1) state.inbox[idx].status = 'read';
        renderInbox();
      } catch (_) { /* best effort */ }
    }

    // Fetch full body + replies
    try {
      var res = await fetch('/.netlify/functions/admin-inbox-get?id=' + encodeURIComponent(id), { credentials: 'include' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      var data = await res.json();
      state.inboxActive = Object.assign({}, state.inbox.find(function (m) { return m.id === id; }), data.email);
      renderInboxBody(state.inboxActive, data.replies || []);
    } catch (err) {
      inboxDrawerBody.innerHTML = '<p style="color:var(--c-red); font-family:var(--font); font-size:13px">Couldn\'t load message: ' + escHtml(err.message) + '</p>';
    }
  }

  function renderInboxBody(email, replies) {
    var attachHtml = '';
    if (Array.isArray(email.attachments) && email.attachments.length) {
      attachHtml = '<div class="inbox-msg__attachments">' +
        '<div class="drawer__foot-label" style="color:var(--fg-65)">Attachments</div>' +
        email.attachments.map(function (a) {
          var size = a.size_bytes ? ' · ' + Math.round(a.size_bytes / 1024) + ' KB' : '';
          return '<span class="inbox-msg__attach">📎 ' + escHtml(a.filename || 'untitled') + ' (' + escHtml(a.mime_type || 'unknown') + ')' + size + '</span>';
        }).join('') + '</div>';
    }

    // Prefer text body if present; otherwise sandbox the HTML in a srcdoc iframe.
    var bodyHtml = '';
    if (email.text_body && email.text_body.trim()) {
      bodyHtml = '<div class="inbox-msg__body">' + escHtml(email.text_body) + '</div>';
    } else if (email.html_body) {
      // Sandbox: no scripts, no top navigation, isolated origin.
      var srcdoc = email.html_body
        .replace(/&/g, '&amp;')
        .replace(/"/g, '&quot;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
      bodyHtml = '<iframe sandbox="" referrerpolicy="no-referrer" srcdoc="' + srcdoc + '"></iframe>';
    } else {
      bodyHtml = '<div class="inbox-msg__body" style="color:var(--fg-65);font-style:italic">(empty message)</div>';
    }

    var repliesHtml = '';
    if (replies.length) {
      repliesHtml = '<div class="inbox-replies"><h3 class="inbox-replies__h">Your replies</h3>' +
        replies.map(function (r) {
          return '<div class="inbox-reply">' +
            '<div class="inbox-reply__meta">' +
              escHtml(r.from_alias) + '@america250cfc.org → ' + escHtml(r.to_address) +
              ' · ' + escHtml(fmtDateLong(r.sent_at || r.created_at)) +
              ' · ' + escHtml(r.status) +
            '</div>' +
            '<div class="inbox-reply__body">' + escHtml(r.text_body || '(no text body)') + '</div>' +
          '</div>';
        }).join('') + '</div>';
    }

    inboxDrawerBody.innerHTML = '<article class="inbox-msg">' +
      '<div class="inbox-msg__meta">' +
        'To <strong style="color:var(--c-blue)">' + escHtml(email.to_address) + '</strong> · ' +
        'From <strong style="color:var(--c-black)">' + escHtml(email.from_address) + '</strong>' +
      '</div>' +
      bodyHtml +
      attachHtml +
    '</article>' +
    repliesHtml;
  }

  function closeInboxDrawer() {
    inboxDrawer.setAttribute('aria-hidden', 'true');
    document.body.style.overflow = '';
    state.inboxActive = null;
  }
  inboxDrawerScrim.addEventListener('click', closeInboxDrawer);
  inboxDrawerClose.addEventListener('click', closeInboxDrawer);
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && inboxDrawer.getAttribute('aria-hidden') === 'false') closeInboxDrawer();
  });

  // Inbox action buttons (mark read/unread/spam/archive)
  document.querySelectorAll('[data-inbox-action]').forEach(function (btn) {
    btn.addEventListener('click', async function () {
      if (!state.inboxActive) return;
      var action = btn.getAttribute('data-inbox-action');
      var id = state.inboxActive.id;
      var prev = btn.textContent;
      btn.disabled = true;
      btn.textContent = '…';
      try {
        var res = await fetch('/.netlify/functions/admin-inbox-update', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({ id: id, action: action }),
        });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        // Trigger fresh fetch so the row reflects new state
        fetchData();
        if (action === 'archive' || action === 'mark_spam') closeInboxDrawer();
      } catch (err) {
        alert('Action failed: ' + err.message);
      } finally {
        btn.disabled = false;
        btn.textContent = prev;
      }
    });
  });

  // Reply composer
  var replyModal = document.getElementById('reply-modal');
  var replyForm = document.getElementById('reply-form');
  var replySubmit = document.getElementById('reply-submit');
  var replyMsg = document.getElementById('reply-msg');

  function openReply() {
    if (!state.inboxActive) return;
    var msg = state.inboxActive;
    document.getElementById('reply-context').textContent =
      'Replying to ' + (msg.from_name || msg.from_address) + ' from ' + msg.to_alias + '@america250cfc.org';
    document.getElementById('reply-to').value = msg.from_address || '';
    var subj = msg.subject || '';
    document.getElementById('reply-subject').value = /^re:/i.test(subj) ? subj : ('Re: ' + subj);
    document.getElementById('reply-text').value = '';
    replyMsg.textContent = '';
    replyMsg.className = 'invite-msg';
    replyModal.setAttribute('aria-hidden', 'false');
    setTimeout(function () { document.getElementById('reply-text').focus(); }, 30);
  }
  function closeReply() {
    replyModal.setAttribute('aria-hidden', 'true');
    replyForm.reset();
  }
  document.getElementById('btn-inbox-reply').addEventListener('click', openReply);
  document.querySelectorAll('[data-reply-close]').forEach(function (el) {
    el.addEventListener('click', closeReply);
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && replyModal.getAttribute('aria-hidden') === 'false') closeReply();
  });
  replyForm.addEventListener('submit', async function (e) {
    e.preventDefault();
    if (!state.inboxActive) return;
    var fd = new FormData(replyForm);
    var payload = {
      in_reply_to_id: state.inboxActive.id,
      subject: String(fd.get('subject') || '').trim(),
      text: String(fd.get('text') || '').trim(),
      to_override: String(fd.get('to') || '').trim().toLowerCase(),
    };
    if (!payload.subject || !payload.text || !payload.to_override) {
      replyMsg.textContent = 'To, subject and message are required.';
      replyMsg.className = 'invite-msg is-err';
      return;
    }
    // CC: send-reply drops addresses it can't parse, so check them here and
    // say which ones are wrong rather than sending without them.
    var ccList = String(fd.get('cc') || '').split(/[;,\s]+/).map(function (s) { return s.trim().toLowerCase(); }).filter(Boolean);
    var badCc = ccList.filter(function (s) { return !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s); });
    if (badCc.length) {
      replyMsg.textContent = 'Check the CC address' + (badCc.length > 1 ? 'es' : '') + ': ' + badCc.join(', ');
      replyMsg.className = 'invite-msg is-err';
      return;
    }
    if (ccList.length > 10) {
      replyMsg.textContent = 'CC can have up to 10 addresses.';
      replyMsg.className = 'invite-msg is-err';
      return;
    }
    if (ccList.length) payload.cc = ccList;
    replySubmit.disabled = true;
    replyMsg.textContent = 'Sending…';
    replyMsg.className = 'invite-msg';
    try {
      var res = await fetch('/.netlify/functions/send-reply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(payload),
      });
      var data = await res.json().catch(function () { return {}; });
      if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
      replyMsg.textContent = 'Sent.';
      replyMsg.className = 'invite-msg is-ok';
      setTimeout(function () {
        closeReply();
        closeInboxDrawer();
        fetchData();
      }, 800);
    } catch (err) {
      replyMsg.textContent = 'Failed: ' + err.message;
      replyMsg.className = 'invite-msg is-err';
    } finally {
      replySubmit.disabled = false;
    }
  });

  // Admin edits (lead email, note for judges) — saved through admin-update,
  // which records each change in the audit log.
  drawerBody.addEventListener('click', async function (e) {
    var btn = e.target.closest('#btn-save-details');
    if (!btn || !state.activeRow) return;
    var r = state.activeRow;
    var msg = document.getElementById('save-details-msg');
    var email = document.getElementById('edit-lead-email').value.trim();
    var notes = document.getElementById('edit-judge-notes').value.trim();
    var body = { id: r.id };
    if (email !== (r.lead_email || '')) body.lead_email = email;
    if (notes !== (r.judge_notes || '')) body.judge_notes = notes;
    if (!('lead_email' in body) && !('judge_notes' in body)) { msg.textContent = 'No changes to save.'; msg.className = 'rescreen-msg'; return; }
    btn.disabled = true;
    msg.textContent = 'Saving…'; msg.className = 'rescreen-msg';
    try {
      var res = await fetch(UPDATE_ENDPOINT, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'include',
        body: JSON.stringify(body),
      });
      var data = await res.json().catch(function () { return {}; });
      if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
      if ('lead_email' in body) r.lead_email = email;
      if ('judge_notes' in body) r.judge_notes = notes || null;
      msg.textContent = 'Saved.'; msg.className = 'rescreen-msg is-ok';
      render();
    } catch (err) {
      msg.textContent = err.message === 'invalid email' ? 'That email address doesn\'t look right.' : 'Save failed. Try again.';
      msg.className = 'rescreen-msg is-err';
    } finally {
      btn.disabled = false;
    }
  });

  // Status override
  drawerFoot.addEventListener('click', async function (e) {
    var btn = e.target.closest('[data-set-status]');
    if (!btn || !state.activeRow) return;
    var newStatus = btn.getAttribute('data-set-status');
    if (newStatus === state.activeRow.status) return;
    var prevLabel = btn.textContent;
    btn.disabled = true;
    btn.textContent = '…';
    try {
      var res = await fetch(UPDATE_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ id: state.activeRow.id, status: newStatus }),
      });
      if (!res.ok) throw new Error('Update failed: ' + res.status);
      state.activeRow.status = newStatus;
      // Update locally and re-render
      var idx = state.rows.findIndex(function (r) { return r.id === state.activeRow.id; });
      if (idx > -1) state.rows[idx].status = newStatus;
      drawerFoot.querySelectorAll('.btn-mini').forEach(function (b) {
        b.classList.toggle('is-current', b.getAttribute('data-set-status') === newStatus);
      });
      render();
      setStatusPill('live');
    } catch (err) {
      alert('Status update failed. Please try again. (' + err.message + ')');
      setStatusPill('error');
    } finally {
      btn.disabled = false;
      btn.textContent = prevLabel;
    }
  });

  // Re-run AI screening (#5). Only valid for early-state apps; the function
  // returns 409 "already_advanced" otherwise (so a manual decision is safe).
  var btnRescreen = document.getElementById('btn-rescreen');
  var rescreenMsg = document.getElementById('rescreen-msg');
  if (btnRescreen) {
    btnRescreen.addEventListener('click', async function () {
      if (!state.activeRow) return;
      btnRescreen.disabled = true;
      var orig = btnRescreen.textContent;
      btnRescreen.textContent = 'Screening…';
      if (rescreenMsg) { rescreenMsg.textContent = ''; rescreenMsg.className = 'rescreen-msg'; }
      try {
        var res = await fetch('/.netlify/functions/admin-rescreen', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({ id: state.activeRow.id })
        });
        if (res.status === 409) {
          if (rescreenMsg) { rescreenMsg.textContent = 'Status already advanced — re-screen unavailable.'; rescreenMsg.className = 'rescreen-msg is-warn'; }
        } else if (!res.ok) {
          throw new Error('HTTP ' + res.status);
        } else {
          if (rescreenMsg) { rescreenMsg.textContent = 'Re-screened. Refreshing…'; rescreenMsg.className = 'rescreen-msg is-ok'; }
          setTimeout(fetchData, 1200);
        }
      } catch (err) {
        if (rescreenMsg) { rescreenMsg.textContent = 'Re-screen failed. Try again.'; rescreenMsg.className = 'rescreen-msg is-err'; }
      } finally {
        btnRescreen.disabled = false;
        btnRescreen.textContent = orig;
      }
    });
  }

  // Resend the original submission-confirmation email. Doesn't touch
  // ai_screening_* or status — just re-sends the same recap the applicant
  // got at submission time. Useful when they say they never received it.
  var btnResendConfirmation = document.getElementById('btn-resend-confirmation');
  var resendConfirmationMsg = document.getElementById('resend-confirmation-msg');
  if (btnResendConfirmation) {
    btnResendConfirmation.addEventListener('click', async function () {
      if (!state.activeRow) return;
      btnResendConfirmation.disabled = true;
      var orig = btnResendConfirmation.textContent;
      btnResendConfirmation.textContent = 'Sending…';
      if (resendConfirmationMsg) { resendConfirmationMsg.textContent = ''; resendConfirmationMsg.className = 'rescreen-msg'; }
      try {
        var res = await fetch('/.netlify/functions/admin-resend-confirmation', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({ id: state.activeRow.id })
        });
        var data = await res.json().catch(function () { return {}; });
        if (res.status === 422) {
          if (resendConfirmationMsg) { resendConfirmationMsg.textContent = 'No valid applicant email on file.'; resendConfirmationMsg.className = 'rescreen-msg is-warn'; }
        } else if (!res.ok) {
          throw new Error(data.error || ('HTTP ' + res.status));
        } else if (resendConfirmationMsg) {
          resendConfirmationMsg.textContent = 'Sent to ' + (data.sent_to || 'applicant') + '.'; resendConfirmationMsg.className = 'rescreen-msg is-ok';
        }
      } catch (err) {
        if (resendConfirmationMsg) { resendConfirmationMsg.textContent = 'Send failed. Try again.'; resendConfirmationMsg.className = 'rescreen-msg is-err'; }
      } finally {
        btnResendConfirmation.disabled = false;
        btnResendConfirmation.textContent = orig;
      }
    });
  }

  // Message applicant directly. Sends a fresh email (not tied to any inbound
  // thread) to the applicant's lead_email from hello@, Reply-To apply@ — a
  // reply lands in the existing inbox under the "apply" alias like any other
  // inbound thread.
  var messageModal = document.getElementById('message-modal');
  var messageForm = document.getElementById('message-form');
  var messageSubmit = document.getElementById('message-submit');
  var messageMsg = document.getElementById('message-msg');

  function openMessageModal(target) {
    state.messageTarget = target;
    document.getElementById('message-context').textContent = target.context;
    document.getElementById('message-subject').value = target.subjectDefault;
    document.getElementById('message-text').value = target.bodyDefault || '';
    messageMsg.textContent = '';
    messageMsg.className = 'invite-msg';
    messageModal.setAttribute('aria-hidden', 'false');
    setTimeout(function () { document.getElementById('message-text').focus(); }, 30);
  }
  function closeMessageModal() {
    messageModal.setAttribute('aria-hidden', 'true');
    messageForm.reset();
    state.messageTarget = null;
  }
  var btnMessageApplicant = document.getElementById('btn-message-applicant');
  if (btnMessageApplicant) btnMessageApplicant.addEventListener('click', function () {
    if (!state.activeRow) return;
    var row = state.activeRow;
    openMessageModal({
      endpoint: '/.netlify/functions/admin-message-applicant',
      idKey: 'id',
      idValue: row.id,
      context: 'To ' + (row.lead_name || 'applicant') + ' <' + (row.lead_email || '—') + '>',
      subjectDefault: 'Your America250 CFC application' + (row.proj_title ? ' — ' + row.proj_title : ''),
    });
  });
  document.querySelectorAll('[data-message-close]').forEach(function (el) {
    el.addEventListener('click', closeMessageModal);
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && messageModal.getAttribute('aria-hidden') === 'false') closeMessageModal();
  });
  messageForm.addEventListener('submit', async function (e) {
    e.preventDefault();
    if (!state.messageTarget) return;
    var target = state.messageTarget;
    var fd = new FormData(messageForm);
    var payload = {};
    payload[target.idKey] = target.idValue;
    payload.subject = String(fd.get('subject') || '').trim();
    payload.text = String(fd.get('text') || '').trim();
    if (!payload.subject || !payload.text) {
      messageMsg.textContent = 'Subject and message required.';
      messageMsg.className = 'invite-msg is-err';
      return;
    }
    messageSubmit.disabled = true;
    messageMsg.textContent = 'Sending…';
    messageMsg.className = 'invite-msg';
    try {
      var res = await fetch(target.endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(payload),
      });
      var data = await res.json().catch(function () { return {}; });
      if (res.status === 422) {
        messageMsg.textContent = 'No valid email on file.';
        messageMsg.className = 'invite-msg is-err';
        return;
      }
      if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
      messageMsg.textContent = 'Sent.';
      messageMsg.className = 'invite-msg is-ok';
      setTimeout(closeMessageModal, 800);
    } catch (err) {
      messageMsg.textContent = 'Failed: ' + err.message;
      messageMsg.className = 'invite-msg is-err';
    } finally {
      messageSubmit.disabled = false;
    }
  });

  // Finalist / winner notification emails (#7). The function only sends when
  // the application's status already matches (mark status first), so this
  // can't email a "winner" notice to someone who isn't one.
  var notifyMsg = document.getElementById('notify-msg');
  ['btn-notify-finalist', 'btn-notify-winner'].forEach(function (bid) {
    var b = document.getElementById(bid);
    if (!b) return;
    b.addEventListener('click', async function () {
      if (!state.activeRow) return;
      var kind = b.getAttribute('data-kind');
      b.disabled = true;
      var orig = b.textContent; b.textContent = 'Sending…';
      if (notifyMsg) { notifyMsg.textContent = ''; notifyMsg.className = 'rescreen-msg'; }
      try {
        var res = await fetch('/.netlify/functions/admin-notify', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'include',
          body: JSON.stringify({ id: state.activeRow.id, kind: kind })
        });
        var data = await res.json().catch(function () { return {}; });
        if (res.status === 409) {
          if (notifyMsg) { notifyMsg.textContent = 'Mark the application as ' + kind + ' first.'; notifyMsg.className = 'rescreen-msg is-warn'; }
        } else if (res.status === 422) {
          if (notifyMsg) { notifyMsg.textContent = 'No valid applicant email on file.'; notifyMsg.className = 'rescreen-msg is-warn'; }
        } else if (!res.ok) {
          throw new Error('HTTP ' + res.status);
        } else if (notifyMsg) {
          notifyMsg.textContent = 'Sent to ' + (data.sent_to || 'applicant') + '.'; notifyMsg.className = 'rescreen-msg is-ok';
        }
      } catch (err) {
        if (notifyMsg) { notifyMsg.textContent = 'Send failed. Try again.'; notifyMsg.className = 'rescreen-msg is-err'; }
      } finally {
        b.disabled = false; b.textContent = orig;
      }
    });
  });

  // Permanent single-application delete. Irreversible — scores and
  // attachments cascade-delete with it. Meant for clearing out test/spam
  // submissions from the drawer without having to use bulk-select.
  var btnDeleteApplication = document.getElementById('btn-delete-application');
  var deleteApplicationMsg = document.getElementById('delete-application-msg');
  if (btnDeleteApplication) {
    btnDeleteApplication.addEventListener('click', async function () {
      if (!state.activeRow) return;
      var row = state.activeRow;
      var label = row.proj_title || row.lead_name || row.id;
      if (!window.confirm('Permanently delete "' + label + '"? This cannot be undone.')) return;
      btnDeleteApplication.disabled = true;
      var orig = btnDeleteApplication.textContent;
      btnDeleteApplication.textContent = 'Deleting…';
      if (deleteApplicationMsg) { deleteApplicationMsg.textContent = ''; deleteApplicationMsg.className = 'rescreen-msg'; }
      try {
        var res = await fetch('/.netlify/functions/admin-delete-applications', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({ ids: [row.id] })
        });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        selectedIds.delete(row.id);
        closeDrawer();
        fetchData();
      } catch (err) {
        if (deleteApplicationMsg) { deleteApplicationMsg.textContent = 'Delete failed. Try again.'; deleteApplicationMsg.className = 'rescreen-msg is-err'; }
        btnDeleteApplication.disabled = false;
        btnDeleteApplication.textContent = orig;
      }
    });
  }

  // ---------- Pre-screening: AI pre-score + staff verification ----------
  // Narrows the pool to the finalists. Every application still in the running
  // gets a pre-score on the judges' rubric (Claude suggests one, staff can
  // replace it) and a verification checklist that staff fill in. The panel
  // ranks the pool by pre-score and marks the cut line at FINAL_POOL_TARGET.
  var PRESCORE_ENDPOINT = '/.netlify/functions/admin-prescore';
  var PRESCREEN_ENDPOINT = '/.netlify/functions/admin-prescreen';
  var PRESCORE_WORKERS = 4;
  // Applications that are out of the running are not ranked.
  var PRESCREEN_EXCLUDED = ['rejected', 'archived', 'submitted'];
  var VERIFY_CHECKS = [
    { key: 'nonprofit',    label: '501(c)(3) status confirmed', hint: 'The EIN belongs to this organization and the IRS lists it as a 501(c)(3), or a fiscal sponsor is confirmed.' },
    { key: 'organization', label: 'Organization is real and matches', hint: 'Website, name and location match what the application says.' },
    { key: 'eligibility',  label: 'Eligibility holds up', hint: 'Serves U.S. adults 21+, early-stage / pilot / scaling, no lobbying, partisan work or cash assistance.' },
    { key: 'coi',          label: 'No conflict of interest', hint: 'Nobody on the team works for, or is immediate family of, PMI U.S., ASU or a program partner.' },
    { key: 'content',      label: 'Claims and budget check out', hint: 'Named partners, reported results and budget figures are believable; the video link works.' },
    { key: 'duplicate',    label: 'Not a duplicate', hint: 'No other submission from the same organization or for the same project.' },
  ];
  var GUIDESTAR_OPTIONS = [['', 'Not checked'], ['platinum', 'Platinum seal'], ['gold', 'Gold seal'], ['silver', 'Silver seal'],
    ['bronze', 'Bronze seal'], ['no_seal', 'Profile, no seal'], ['no_profile', 'No profile found']];
  var VERIFY_LABEL = { unverified: 'not verified', in_progress: 'in progress', verified: 'verified', issue: 'issue' };

  var prescreenSection = document.getElementById('admin-prescreen');
  var prescreenBody = document.getElementById('prescreen-body');
  var prescreenSub = document.getElementById('prescreen-sub');
  var prescreenNote = document.getElementById('prescreen-note');
  var prescreenTools = document.getElementById('prescreen-tools');
  var prescreenPills = document.getElementById('prescreen-pills');
  var prescreenMsg = document.getElementById('prescreen-msg');
  var prescreenRun = document.getElementById('prescreen-run');
  var prescreenStop = document.getElementById('prescreen-stop');
  var prescreenSelectTop = document.getElementById('prescreen-select-top');
  var prescreenShow = document.getElementById('prescreen-show');
  var prescreenBulk = document.getElementById('prescreen-bulk');
  var prescreenBulkCount = document.getElementById('prescreen-bulk-count');
  var prescreenBulkMsg = document.getElementById('prescreen-bulk-msg');
  var prescreenScroll = document.getElementById('prescreen-scroll');
  var prescreenTbody = document.getElementById('prescreen-tbody');
  var prescreenEmpty = document.getElementById('prescreen-empty');
  var prescreenLegend = document.getElementById('prescreen-legend');
  var prescreenToggle = document.getElementById('btn-toggle-prescreen');
  var prescreenSelected = new Set();
  var prescreenState = { ready: true, filter: 'all', show: '50', running: false, stop: false, rubric: 1 };
  // No AI score yet, or one made under older scoring instructions.
  function needsPrescore(r) { return !r.prescore_ai || (r.prescore_ai.rubric || 1) !== prescreenState.rubric; }

  function setPrescreenMsg(text, cls) {
    prescreenMsg.textContent = text || '';
    prescreenMsg.className = 'assign__msg' + (cls ? ' ' + cls : '');
  }
  function fmtScore(n) {
    if (n == null || n === '' || isNaN(Number(n))) return '—';
    return String(Math.round(Number(n) * 100) / 100);
  }
  function inPrescreenPool(r) { return PRESCREEN_EXCLUDED.indexOf(r.status) === -1; }
  function prescoreSource(r) { return r.prescore_admin ? 'staff' : (r.prescore_ai ? 'ai' : ''); }
  function prescoreDims(r) {
    var p = r.prescore_admin || r.prescore_ai;
    return (p && p.dims) || null;
  }
  function verifyState(r) { return r.verification_status || 'unverified'; }
  function verifyBadge(r) {
    var s = verifyState(r);
    return '<span class="badge badge--v-' + escHtml(s) + '">' + escHtml(VERIFY_LABEL[s] || s) + '</span>';
  }

  // IRS check of the EIN (applications.ein_check, loaded offline from the
  // IRS's public lists). { level: 'ok' | 'warn' | 'bad' | 'none', short, text }
  var IRS_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function fmtRuling(v) {
    var m = /^(\d{4})(\d{2})$/.exec(String(v || ''));
    return m && IRS_MONTHS[Number(m[2]) - 1] ? IRS_MONTHS[Number(m[2]) - 1] + ' ' + m[1] : '';
  }
  function irsCheck(r) {
    var c = r.ein_check;
    if (!c || !c.result) return { level: 'none', short: 'not checked', text: 'EIN has not been checked against the IRS lists' };
    // The stored result is for the EIN as it was when checked.
    var now = String(r.org_ein || '').replace(/\D/g, '');
    if (c.ein && c.ein !== now) return { level: 'none', short: 'not checked', text: 'EIN changed since the IRS check (' + c.checked_at + '); not re-checked' };
    var as = ' (IRS lists as of ' + (c.checked_at || '?') + ')';
    if (c.result === 'invalid') return { level: 'bad', short: 'invalid EIN', text: 'EIN is a placeholder or not 9 digits' };
    if (c.result === 'revoked') return { level: 'bad', short: 'revoked', text: 'IRS: tax-exempt status REVOKED' + (c.revoked_on ? ' on ' + c.revoked_on : '') + ', no reinstatement listed' + as };
    if (c.result === 'not_found') return { level: 'bad', short: 'not found', text: 'IRS: EIN not on the exempt-organization, Pub 78 or revocation lists' + as + '. Could be a typo, a church under its denomination, or not a 501(c)(3)' };
    if (c.result === 'active_other') return { level: 'bad', short: 'not 501(c)(3)', text: 'IRS: tax-exempt, but not under 501(c)(3)' + as };
    if (c.result === 'pub78_only') return { level: 'warn', short: 'Pub 78 only', text: 'IRS: listed in Publication 78 but not on the exempt-organization master list' + as };
    var where = [c.irs_city, c.irs_state].filter(Boolean).join(', ');
    var since = fmtRuling(c.ruling);
    var base = 'IRS: active 501(c)(3)' + (since ? ' since ' + since : '') + (where ? ', ' + where : '');
    if (c.name_match === 'different') return { level: 'warn', short: 'other name', text: base + ', but registered as "' + (c.irs_name || '?') + '". Check for a fiscal sponsor or trading name' + as };
    if (c.name_match === 'partial') return { level: 'warn', short: 'name differs', text: base + ', registered as "' + (c.irs_name || '?') + '"' + as };
    return { level: 'ok', short: 'active', text: base + ', name matches' + as };
  }
  function irsBadge(r) {
    var k = irsCheck(r);
    return '<span class="badge badge--irs-' + k.level + '" title="' + escHtml(k.text) + '">' + escHtml(k.short) + '</span>';
  }

  // The pool ranked by pre-score, best first. Unscored applications go last.
  // Ties: community impact (the heaviest criterion), then earliest submission.
  function rankedPool() {
    var pool = (state.rows || []).filter(inPrescreenPool);
    pool.sort(function (a, b) {
      var at = a.prescore_total == null ? -1 : Number(a.prescore_total);
      var bt = b.prescore_total == null ? -1 : Number(b.prescore_total);
      if (bt !== at) return bt - at;
      var ad = prescoreDims(a), bd = prescoreDims(b);
      var ac = ad ? ad.community : -1, bc = bd ? bd.community : -1;
      if (bc !== ac) return bc - ac;
      return String(a.created_at).localeCompare(String(b.created_at));
    });
    return pool;
  }

  function updatePrescreenBulk() {
    var n = prescreenSelected.size;
    prescreenBulk.hidden = n === 0;
    prescreenBulkCount.textContent = n + ' selected';
  }

  function renderPrescreen() {
    if (!prescreenSection) return;
    if (!prescreenState.ready) {
      prescreenSub.textContent = 'Not set up yet.';
      prescreenNote.hidden = false;
      prescreenNote.textContent = 'The pre-screening columns are missing from the database. Apply ' +
        'db/migrations/2026-12-02-prescreening.sql in Supabase, then refresh this page.';
      prescreenTools.hidden = true;
      prescreenScroll.hidden = true;
      prescreenLegend.hidden = true;
      prescreenBulk.hidden = true;
      prescreenEmpty.hidden = true;
      return;
    }
    prescreenNote.hidden = true;
    prescreenTools.hidden = false;
    prescreenLegend.hidden = false;

    var pool = rankedPool();
    var present = {};
    pool.forEach(function (r) { present[r.id] = true; });
    Array.from(prescreenSelected).forEach(function (id) { if (!present[id]) prescreenSelected.delete(id); });

    var scored = pool.filter(function (r) { return r.prescore_total != null; });
    var unscored = pool.filter(needsPrescore);
    var outdated = unscored.filter(function (r) { return !!r.prescore_ai; }).length;
    var counts = { all: pool.length, top: Math.min(FINAL_POOL_TARGET, scored.length), verified: 0, unverified: 0, issue: 0, unscored: pool.length - scored.length,
      irs: pool.filter(function (r) { var l = irsCheck(r).level; return l === 'bad' || l === 'warn'; }).length };
    pool.forEach(function (r) {
      var v = verifyState(r);
      if (v === 'verified') counts.verified++;
      else if (v === 'issue') counts.issue++;
      else counts.unverified++;
    });
    Object.keys(counts).forEach(function (k) {
      var el = prescreenPills.querySelector('[data-prescreen-count="' + k + '"]');
      if (el) el.textContent = String(counts[k]);
    });

    var cut = scored.length >= FINAL_POOL_TARGET ? scored[FINAL_POOL_TARGET - 1] : null;
    var topVerified = scored.slice(0, FINAL_POOL_TARGET).filter(function (r) { return verifyState(r) === 'verified'; }).length;
    prescreenSub.textContent = plural(pool.length, 'application') + ' in the running · ' + scored.length + ' pre-scored · ' +
      counts.verified + ' verified' + (counts.issue ? ' · ' + plural(counts.issue, 'issue') : '') +
      (outdated ? ' · ' + outdated + ' scored under the old criteria' : '') +
      (cut ? ' · top ' + FINAL_POOL_TARGET + ' cut line at ' + fmtScore(cut.prescore_total) + ' (' + topVerified + ' of them verified)' : '');

    if (!prescreenState.running) {
      prescreenRun.disabled = unscored.length === 0;
      prescreenRun.textContent = !unscored.length ? 'All pre-scored'
        : outdated === unscored.length ? 'Re-score ' + plural(outdated, 'application') + ' (criteria updated)'
        : 'Pre-score ' + plural(unscored.length, 'application') + (outdated ? ' (' + outdated + ' to re-score)' : '');
    }
    prescreenSelectTop.disabled = scored.length === 0;

    // Rank is the position in the whole pool, whatever the filter shows.
    var rankOf = {};
    scored.forEach(function (r, i) { rankOf[r.id] = i + 1; });
    var f = prescreenState.filter;
    var view = pool.filter(function (r) {
      if (f === 'top') return rankOf[r.id] && rankOf[r.id] <= FINAL_POOL_TARGET;
      if (f === 'verified') return verifyState(r) === 'verified';
      if (f === 'issue') return verifyState(r) === 'issue';
      if (f === 'unverified') return verifyState(r) !== 'verified' && verifyState(r) !== 'issue';
      if (f === 'unscored') return r.prescore_total == null;
      if (f === 'irs') { var lv = irsCheck(r).level; return lv === 'bad' || lv === 'warn'; }
      return true;
    });
    var limit = prescreenState.show === 'all' ? view.length : parseInt(prescreenState.show, 10) || 50;
    var shown = view.slice(0, limit);

    prescreenEmpty.hidden = shown.length !== 0;
    prescreenScroll.hidden = shown.length === 0;
    var showCut = f === 'all' && scored.length > FINAL_POOL_TARGET;
    prescreenTbody.innerHTML = shown.map(function (r) {
      var rank = rankOf[r.id];
      var dims = prescoreDims(r);
      var src = prescoreSource(r);
      var loc = [r.proj_city, r.proj_state].filter(Boolean).join(', ');
      var cells = SCORE_DIMS.map(function (d) {
        return '<td class="prescreen-dim">' + (dims && dims[d.key] != null ? escHtml(fmtScore(dims[d.key])) : '—') + '</td>';
      }).join('');
      var rowHtml = [
        '<tr data-prescreen-id="', escHtml(r.id), '"', (rank && rank <= FINAL_POOL_TARGET ? ' class="is-top"' : ''), '>',
        '<td class="col-check"><input type="checkbox" class="prescreen-cb" data-prescreen-cb="', escHtml(r.id), '" aria-label="Select"', (prescreenSelected.has(r.id) ? ' checked' : ''), ' /></td>',
        '<td class="prescreen-rank">', (rank ? rank : '—'), '</td>',
        '<td class="prescreen-app">',
          '<span class="assign-app__title">', escHtml(r.proj_title || '—'), '</span>',
          '<span class="assign-app__org">', escHtml([r.org_name, r.proj_category, loc].filter(Boolean).join(' · ')), '</span>',
        '</td>',
        '<td class="prescreen-total">', escHtml(fmtScore(r.prescore_total)),
          (src ? ' <span class="prescreen-src prescreen-src--' + src + '">' + (src === 'staff' ? 'Staff' : 'AI') + '</span>' : ''),
        '</td>',
        cells,
        '<td>', irsBadge(r), '</td>',
        '<td>', verifyBadge(r), '</td>',
        '<td>', statusBadge(r.status), '</td>',
        '<td class="prescreen-open">›</td>',
        '</tr>',
      ].join('');
      if (showCut && rank === FINAL_POOL_TARGET) {
        rowHtml += '<tr class="prescreen-cut"><td colspan="' + (9 + SCORE_DIMS.length) + '">Top ' + FINAL_POOL_TARGET + ' cut line</td></tr>';
      }
      return rowHtml;
    }).join('');
    if (view.length > shown.length) {
      prescreenTbody.innerHTML += '<tr class="prescreen-more"><td colspan="' + (9 + SCORE_DIMS.length) + '">Showing ' +
        shown.length + ' of ' + view.length + '. Use "Show" above to see more.</td></tr>';
    }
    updatePrescreenBulk();
  }

  if (prescreenSection) {
    prescreenToggle.addEventListener('click', function () {
      var open = prescreenBody.hidden;
      prescreenBody.hidden = !open;
      prescreenToggle.textContent = open ? 'Hide' : 'Show';
      prescreenToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    prescreenPills.addEventListener('click', function (e) {
      var b = e.target.closest('[data-prescreen-filter]');
      if (!b) return;
      prescreenPills.querySelectorAll('.filter-pill').forEach(function (x) { x.classList.remove('is-active'); });
      b.classList.add('is-active');
      prescreenState.filter = b.getAttribute('data-prescreen-filter');
      renderPrescreen();
    });
    prescreenShow.addEventListener('change', function () {
      prescreenState.show = prescreenShow.value;
      renderPrescreen();
    });
    prescreenTbody.addEventListener('change', function (e) {
      var cb = e.target.closest('.prescreen-cb');
      if (!cb) return;
      var id = cb.getAttribute('data-prescreen-cb');
      if (cb.checked) prescreenSelected.add(id); else prescreenSelected.delete(id);
      updatePrescreenBulk();
    });
    prescreenTbody.addEventListener('click', function (e) {
      if (e.target.closest('.col-check')) return;
      var tr = e.target.closest('tr[data-prescreen-id]');
      if (tr) openDrawer(tr.getAttribute('data-prescreen-id'));
    });

    // Tick the highest-ranked applications, skipping any with a verification
    // issue, so they can be approved or sent to judging in one step.
    prescreenSelectTop.addEventListener('click', function () {
      var scored = rankedPool().filter(function (r) { return r.prescore_total != null; });
      var picked = [], skipped = 0;
      for (var i = 0; i < scored.length && picked.length < FINAL_POOL_TARGET; i++) {
        if (verifyState(scored[i]) === 'issue') { skipped++; continue; }
        picked.push(scored[i]);
      }
      prescreenSelected.clear();
      picked.forEach(function (r) { prescreenSelected.add(r.id); });
      var unverified = picked.filter(function (r) { return verifyState(r) !== 'verified'; }).length;
      renderPrescreen();
      prescreenBulkMsg.textContent = 'Top ' + picked.length + ' by pre-score' +
        (skipped ? ', skipping ' + skipped + ' with a verification issue' : '') +
        (unverified ? '. ' + unverified + ' of them not verified yet.' : '. All verified.');
      prescreenBulkMsg.className = 'rescreen-msg';
    });
    document.getElementById('prescreen-bulk-clear').addEventListener('click', function () {
      prescreenSelected.clear();
      prescreenBulkMsg.textContent = '';
      renderPrescreen();
    });
    prescreenBulk.addEventListener('click', async function (e) {
      var btn = e.target.closest('[data-prescreen-status]');
      if (!btn) return;
      var status = btn.getAttribute('data-prescreen-status');
      var ids = Array.from(prescreenSelected);
      if (!ids.length) return;
      var sel = {};
      ids.forEach(function (id) { sel[id] = true; });
      var chosen = (state.rows || []).filter(function (r) { return sel[r.id]; });
      var notVerified = chosen.filter(function (r) { return verifyState(r) !== 'verified'; }).length;
      var warn = notVerified ? '\n\nNote: ' + notVerified + ' of these are not verified yet.' : '';
      var question;
      if (status === 'in_judging') {
        var poolAfter = (state.rows || []).filter(function (r) { return sel[r.id] || inPool(r); }).length;
        question = 'Send ' + ids.length + ' application(s) to judging?\n\nThe judging pool will then hold ' + poolAfter +
          ' application(s)' + (poolAfter > FINAL_POOL_TARGET ? ', which is MORE than the ' + FINAL_POOL_TARGET + ' finalists planned.' : ' (' + FINAL_POOL_TARGET + ' finalists planned).') +
          warn + '\n\nJudges will not see them until you assign them under Judging > Assignments.';
      } else {
        question = 'Mark ' + ids.length + ' application(s) as approved?' + warn +
          '\n\nApproved is a shortlist: nothing is sent to the judges or to applicants.';
      }
      if (!window.confirm(question)) return;
      var btns = prescreenBulk.querySelectorAll('button');
      btns.forEach(function (b) { b.disabled = true; });
      prescreenBulkMsg.textContent = 'Updating ' + ids.length + '…';
      prescreenBulkMsg.className = 'rescreen-msg';
      try {
        var res = await fetch('/.netlify/functions/admin-bulk-update', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'include',
          body: JSON.stringify({ ids: ids, status: status })
        });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        prescreenSelected.clear();
        prescreenBulkMsg.textContent = '';
        setPrescreenMsg('Updated ' + ids.length + '. Refreshing…', 'is-ok');
        setTimeout(fetchData, 800);
      } catch (err) {
        prescreenBulkMsg.textContent = 'Update failed.';
        prescreenBulkMsg.className = 'rescreen-msg is-err';
      } finally {
        btns.forEach(function (b) { b.disabled = false; });
      }
    });

    prescreenStop.addEventListener('click', function () {
      prescreenState.stop = true;
      prescreenStop.disabled = true;
      setPrescreenMsg('Stopping after the ones in progress…');
    });
    prescreenRun.addEventListener('click', runPrescoreBatch);
  }

  // Copies the pre-screening fields a function returned onto the row in memory.
  function applyPrescreenFields(id, data) {
    var targets = (state.rows || []).filter(function (r) { return r.id === id; });
    if (state.activeRow && state.activeRow.id === id && targets.indexOf(state.activeRow) === -1) targets.push(state.activeRow);
    ['prescore_ai', 'prescore_admin', 'prescore_total', 'prescore_at', 'verification', 'verification_status', 'verified_at'].forEach(function (k) {
      if (k in data) targets.forEach(function (r) { r[k] = data[k]; });
    });
  }

  // One AI pre-score. Resolves to 'ok' | 'skipped' | 'limited' | 'timeout' |
  // 'missing' | 'failed'. A rate limit is retried after a pause.
  async function prescoreOne(id, force) {
    for (var attempt = 0; attempt < 3; attempt++) {
      var res;
      try {
        res = await fetch(PRESCORE_ENDPOINT, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'include',
          body: JSON.stringify({ id: id, force: !!force })
        });
      } catch (err) { return 'failed'; }
      if (res.ok) {
        var data = await res.json().catch(function () { return {}; });
        applyPrescreenFields(id, data);
        return data.skipped ? 'skipped' : 'ok';
      }
      if (res.status === 401) { window.location.href = '/admin/'; return 'failed'; }
      if (res.status === 409) return 'missing';
      if (res.status === 504) return 'timeout';
      if (res.status !== 429) return 'failed';
      if (prescreenState.stop) return 'limited';
      await new Promise(function (resolve) { setTimeout(resolve, 20000); });
    }
    return 'limited';
  }

  // Pre-scores every application in the running that has no AI score yet,
  // a few at a time. Runs in this page, so the tab has to stay open; stopping
  // or closing it loses nothing, and the next run picks up where this one left off.
  async function runPrescoreBatch() {
    if (prescreenState.running) return;
    var ids = rankedPool().filter(needsPrescore).map(function (r) { return r.id; });
    if (!ids.length) return;
    if (!window.confirm('Pre-score ' + ids.length + ' application(s) with AI?\n\n' +
      'Each one is read and scored on the five judging criteria. This takes a while (roughly ' +
      Math.max(1, Math.round(ids.length * 20 / PRESCORE_WORKERS / 60)) + ' minutes) and uses the Anthropic API.\n\n' +
      'Applicants are not contacted and no status changes. Keep this tab open until it finishes. ' +
      'You can stop at any time and continue later.')) return;
    prescreenState.running = true;
    prescreenState.stop = false;
    prescreenRun.disabled = true;
    prescreenStop.hidden = false;
    prescreenStop.disabled = false;
    function warnLeave(e) { e.preventDefault(); e.returnValue = ''; return ''; }
    window.addEventListener('beforeunload', warnLeave);
    var tally = { ok: 0, skipped: 0, limited: 0, timeout: 0, failed: 0 };
    var done = 0, next = 0, missing = false;
    function show() {
      setPrescreenMsg('Pre-scoring… ' + done + ' of ' + ids.length + ' (keep this tab open)');
    }
    show();
    async function worker() {
      while (next < ids.length && !prescreenState.stop && !missing) {
        var outcome = await prescoreOne(ids[next++], false);
        if (outcome === 'missing') { missing = true; break; }
        tally[outcome]++;
        done++;
        if (!prescreenState.stop) show();
        renderPrescreen();
      }
    }
    var workers = [];
    for (var w = 0; w < PRESCORE_WORKERS; w++) workers.push(worker());
    await Promise.all(workers);
    window.removeEventListener('beforeunload', warnLeave);
    prescreenState.running = false;
    prescreenStop.hidden = true;
    if (missing) {
      setPrescreenMsg('The pre-screening columns are missing from the database. Apply the 2026-12-02 migration first.', 'is-err');
    } else {
      var parts = ['Pre-scored ' + tally.ok];
      if (tally.skipped) parts.push(tally.skipped + ' already scored');
      if (tally.timeout) parts.push(tally.timeout + ' timed out');
      if (tally.limited) parts.push(tally.limited + ' hit the API rate limit');
      if (tally.failed) parts.push(tally.failed + ' failed');
      var left = ids.length - done;
      if (left > 0) parts.push(left + ' not started');
      var bad = tally.timeout || tally.limited || tally.failed;
      setPrescreenMsg(parts.join(', ') + '.' + (bad || left > 0 ? ' Press the button again to run the rest.' : ''), bad ? 'is-err' : 'is-ok');
    }
    fetchData();
    renderPrescreen();
  }

  // ----- Pre-screening card in the application drawer -----
  function einDigits(r) { return String(r.org_ein || '').replace(/\D/g, ''); }
  // safeUrl resolves an empty string to this page, so blank fields are no link.
  function fieldUrl(v) { return v && String(v).trim() ? safeUrl(String(v).trim()) : null; }
  // Checks the page can do on its own. They inform the staff checklist; they
  // do not tick anything.
  function autoChecks(r) {
    var out = [];
    var ein = einDigits(r);
    var einOk = ein.length === 9 && !/^(\d)\1{8}$/.test(ein) && ein !== '123456789';
    out.push([einOk, einOk ? 'EIN has the right format (' + ein.slice(0, 2) + '-' + ein.slice(2) + ')' : (ein ? 'EIN does not look valid: ' + r.org_ein : 'No EIN provided')]);
    var irs = irsCheck(r);
    out.push([irs.level === 'ok', irs.text, irs.level === 'warn' || irs.level === 'none' ? 'is-note' : null]);
    var no = ['elig_age', 'elig_audience', 'elig_phase', 'elig_scope', 'elig_coi', 'elig_nonprofit'].filter(function (k) {
      return String(r[k] || '').toLowerCase() !== 'yes';
    });
    out.push([no.length === 0, no.length === 0 ? 'All six eligibility questions answered yes' : no.length + ' eligibility question(s) not answered yes']);
    var ai = r.ai_screening_result;
    out.push([ai === 'pass', ai ? 'AI eligibility screen: ' + ai : 'AI eligibility screen has not run']);
    var dup = r.dup_email || r.dup_org;
    out.push([!dup, dup ? 'Shares ' + (r.dup_org ? 'an organization name' : 'an email') + ' with another submission' : 'No other submission with the same email or organization name']);
    var total = Number(r.proj_budget_total), raised = Number(r.proj_budget_raised);
    var budgetOk = total > 0 && !(raised > total);
    out.push([budgetOk, budgetOk ? 'Budget figures are consistent' : (total > 0 ? 'Amount raised is more than the total budget' : 'No total budget given')]);
    out.push([!!fieldUrl(r.org_url), fieldUrl(r.org_url) ? 'Organization website provided' : 'No usable organization website']);
    out.push([true, fieldUrl(r.proj_video_url) ? 'Video link provided' : 'No video link (the video is optional)']);
    return out;
  }

  function renderPrescreenCard(r) {
    if (!prescreenState.ready) return '';
    var ai = r.prescore_ai, adm = r.prescore_admin;
    var src = prescoreSource(r);
    var dimRows = SCORE_DIMS.map(function (d) {
      var aiVal = ai && ai.dims ? ai.dims[d.key] : null;
      var admVal = adm && adm.dims ? adm.dims[d.key] : null;
      var why = ai && ai.rationale ? ai.rationale[d.key] : '';
      return '<tr>' +
        '<th scope="row">' + escHtml(d.name) + ' <span class="prescreen-card__w">' + d.weight + '%</span>' +
          (why ? '<span class="prescreen-card__why">' + escHtml(why) + '</span>' : '') + '</th>' +
        '<td class="prescreen-card__ai">' + (aiVal != null ? escHtml(fmtScore(aiVal)) : '—') + '</td>' +
        '<td><input type="number" class="prescreen-card__num" data-prescore-dim="' + d.key + '" min="0" max="10" step="0.5" inputmode="decimal" ' +
          'value="' + (admVal != null ? escHtml(String(admVal)) : '') + '" aria-label="Staff score for ' + escHtml(d.name) + '" /></td>' +
      '</tr>';
    }).join('');
    function list(title, items) {
      if (!items || !items.length) return '';
      return '<div class="group"><dt>' + title + '</dt><dd><ul>' +
        items.map(function (x) { return '<li>' + escHtml(x) + '</li>'; }).join('') + '</ul></dd></div>';
    }
    var checks = (r.verification && r.verification.checks) || {};
    var ein = einDigits(r);
    var links = [];
    if (ein.length === 9) links.push('<a href="https://projects.propublica.org/nonprofits/organizations/' + ein + '" target="_blank" rel="noopener noreferrer">Look up EIN ' + escHtml(ein.slice(0, 2) + '-' + ein.slice(2)) + ' on ProPublica</a>');
    if (ein.length === 9) links.push('<a href="https://www.guidestar.org/profile/' + ein.slice(0, 2) + '-' + ein.slice(2) + '" target="_blank" rel="noopener noreferrer">GuideStar profile</a>');
    links.push('<a href="https://apps.irs.gov/app/eos/" target="_blank" rel="noopener noreferrer">IRS Tax Exempt Organization Search</a>');
    if (fieldUrl(r.org_url)) links.push('<a href="' + escHtml(fieldUrl(r.org_url)) + '" target="_blank" rel="noopener noreferrer">Organization website</a>');
    if (fieldUrl(r.proj_video_url)) links.push('<a href="' + escHtml(fieldUrl(r.proj_video_url)) + '" target="_blank" rel="noopener noreferrer">Video</a>');

    return [
      '<div class="ai-card prescreen-card" id="drawer-prescreen">',
        '<div class="ai-card__head">',
          '<h4>Pre-score</h4>',
          '<span class="prescreen-card__total">', escHtml(fmtScore(r.prescore_total)), r.prescore_total != null ? ' / 100' : '',
            (src ? ' <span class="prescreen-src prescreen-src--' + src + '">' + (src === 'staff' ? 'Staff' : 'AI') + '</span>' : ''),
          '</span>',
        '</div>',
        '<table class="prescreen-card__table">',
          '<thead><tr><th scope="col">Criterion</th><th scope="col">AI</th><th scope="col">Staff</th></tr></thead>',
          '<tbody>', dimRows, '</tbody>',
          '<tfoot><tr><th scope="row">Weighted total</th><td class="prescreen-card__ai">', (ai ? escHtml(fmtScore(ai.total)) : '—'), '</td>',
            '<td id="prescore-staff-total">', (adm ? escHtml(fmtScore(adm.total)) : '—'), '</td></tr></tfoot>',
        '</table>',
        list('Strengths', ai && ai.strengths),
        list('Concerns', ai && ai.concerns),
        list('Claims to check', ai && ai.verify),
        '<label class="admin-edit__field"><span>Staff note on the score <em>(optional; not shown to judges)</em></span>',
          '<textarea id="prescore-note" rows="2" maxlength="4000">', escHtml((adm && adm.note) || ''), '</textarea></label>',
        '<div class="admin-edit__actions">',
          '<button type="button" class="assign__save" id="btn-save-prescore">Save staff scores</button>',
          '<button type="button" class="admin-judging__toggle" id="btn-run-prescore">', (ai ? 'Re-run AI pre-score' : 'Run AI pre-score'), '</button>',
          '<span class="rescreen-msg" id="prescore-msg" aria-live="polite"></span>',
        '</div>',
        '<p class="prescreen-card__hint">The ranking uses the staff scores when all five are filled in, otherwise the AI scores. ',
          'Clear all five staff scores and save to go back to the AI score.',
          (ai && needsPrescore(r) ? ' This AI score was made under the earlier scoring criteria and will be replaced on the next batch run.' : '') +
          (ai && ai.scored_at ? ' AI scored ' + escHtml(fmtDateLong(ai.scored_at)) + ', without seeing the applicant or organization name.' : ''), '</p>',

        '<div class="ai-card__head prescreen-card__vhead">',
          '<h4>Verification</h4>', verifyBadge(r),
        '</div>',
        '<ul class="prescreen-auto">',
          autoChecks(r).map(function (c) {
            return '<li class="' + (c[2] || (c[0] ? 'is-ok' : 'is-warn')) + '">' + escHtml(c[1]) + '</li>';
          }).join(''),
        '</ul>',
        '<p class="prescreen-card__links">', links.join(' · '), '</p>',
        '<div class="prescreen-checks">',
          VERIFY_CHECKS.map(function (c) {
            var v = checks[c.key] || '';
            return '<label class="prescreen-check">' +
              '<span class="prescreen-check__text"><strong>' + escHtml(c.label) + '</strong><span>' + escHtml(c.hint) + '</span></span>' +
              '<select data-verify-check="' + c.key + '">' +
                '<option value=""' + (v === '' ? ' selected' : '') + '>Not checked</option>' +
                '<option value="ok"' + (v === 'ok' ? ' selected' : '') + '>Confirmed</option>' +
                '<option value="issue"' + (v === 'issue' ? ' selected' : '') + '>Issue</option>' +
              '</select></label>';
          }).join(''),
        '</div>',
        '<label class="prescreen-check prescreen-check--extra">',
          '<span class="prescreen-check__text"><strong>GuideStar profile</strong><span>What the organization\'s GuideStar (Candid) profile shows. Use the link above. A record only: it does not change the verification status.</span></span>',
          '<select id="verify-guidestar">',
            GUIDESTAR_OPTIONS.map(function (o) {
              return '<option value="' + o[0] + '"' + (((r.verification && r.verification.guidestar) || '') === o[0] ? ' selected' : '') + '>' + o[1] + '</option>';
            }).join(''),
          '</select></label>',
        '<label class="admin-edit__field"><span>Verification notes <em>(what was checked, and any problem found)</em></span>',
          '<textarea id="verify-notes" rows="3" maxlength="4000">', escHtml((r.verification && r.verification.notes) || ''), '</textarea></label>',
        '<div class="admin-edit__actions">',
          '<button type="button" class="assign__save" id="btn-save-verification">Save verification</button>',
          '<span class="rescreen-msg" id="verify-msg" aria-live="polite"></span>',
        '</div>',
      '</div>',
    ].join('');
  }

  // Reads the five staff score boxes. { dims } when all five are valid,
  // { empty: true } when all are blank, otherwise { error }.
  function readStaffScores() {
    var dims = {}, filled = 0, bad = null;
    SCORE_DIMS.forEach(function (d) {
      var raw = drawerBody.querySelector('[data-prescore-dim="' + d.key + '"]').value.trim();
      if (raw === '') return;
      var n = Number(raw);
      if (isNaN(n) || n < 0 || n > 10 || Math.round(n * 2) !== n * 2) { bad = bad || d.name; return; }
      dims[d.key] = n;
      filled++;
    });
    if (bad) return { error: bad + ': enter a score from 0 to 10, in half points.' };
    if (filled === 0) return { empty: true };
    if (filled < SCORE_DIMS.length) return { error: 'Fill in all five staff scores, or clear all five.' };
    return { dims: dims };
  }
  function refreshPrescreenCard(msgId, text, cls) {
    var el = document.getElementById('drawer-prescreen');
    if (el && state.activeRow) el.outerHTML = renderPrescreenCard(state.activeRow);
    var msg = document.getElementById(msgId);
    if (msg) { msg.textContent = text || ''; msg.className = 'rescreen-msg' + (cls ? ' ' + cls : ''); }
    renderPrescreen();
  }
  async function savePrescreen(payload, msgId, btn) {
    var r = state.activeRow;
    if (!r) return;
    var msg = document.getElementById(msgId);
    btn.disabled = true;
    msg.textContent = 'Saving…'; msg.className = 'rescreen-msg';
    try {
      payload.id = r.id;
      var res = await fetch(PRESCREEN_ENDPOINT, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'include',
        body: JSON.stringify(payload)
      });
      var data = await res.json().catch(function () { return {}; });
      if (!res.ok) throw new Error(data.error === 'migration_missing' ? 'Apply the 2026-12-02 migration first.' : 'Save failed.');
      applyPrescreenFields(r.id, data);
      refreshPrescreenCard(msgId, 'Saved.', 'is-ok');
    } catch (err) {
      msg.textContent = err.message || 'Save failed.'; msg.className = 'rescreen-msg is-err';
      btn.disabled = false;
    }
  }
  drawerBody.addEventListener('input', function (e) {
    if (!e.target.closest('[data-prescore-dim]')) return;
    var v = readStaffScores(), out = document.getElementById('prescore-staff-total');
    if (!out) return;
    if (!v.dims) { out.textContent = '—'; return; }
    var sum = 0;
    SCORE_DIMS.forEach(function (d) { sum += v.dims[d.key] * d.weight; });
    out.textContent = fmtScore(sum / 10);
  });
  drawerBody.addEventListener('click', async function (e) {
    var r = state.activeRow;
    if (!r) return;
    if (e.target.closest('#btn-save-prescore')) {
      var v = readStaffScores();
      var msg = document.getElementById('prescore-msg');
      if (v.error) { msg.textContent = v.error; msg.className = 'rescreen-msg is-err'; return; }
      var note = document.getElementById('prescore-note').value;
      savePrescreen({ admin_scores: v.empty ? null : { dims: v.dims, note: note } }, 'prescore-msg', e.target.closest('button'));
    } else if (e.target.closest('#btn-save-verification')) {
      var checks = {};
      VERIFY_CHECKS.forEach(function (c) {
        checks[c.key] = drawerBody.querySelector('[data-verify-check="' + c.key + '"]').value || null;
      });
      savePrescreen({ verification: { checks: checks, notes: document.getElementById('verify-notes').value,
        guidestar: document.getElementById('verify-guidestar').value || null } }, 'verify-msg', e.target.closest('button'));
    } else if (e.target.closest('#btn-run-prescore')) {
      var btn = e.target.closest('button');
      var pmsg = document.getElementById('prescore-msg');
      if (r.prescore_ai && !window.confirm('Re-run the AI pre-score for this application? The current AI scores are replaced. Staff scores are kept.')) return;
      btn.disabled = true;
      pmsg.textContent = 'Scoring… this can take up to a minute.'; pmsg.className = 'rescreen-msg';
      var id = r.id;
      var outcome = await prescoreOne(id, true);
      if (!state.activeRow || state.activeRow.id !== id) { renderPrescreen(); return; }
      if (outcome === 'ok') { refreshPrescreenCard('prescore-msg', 'Pre-scored.', 'is-ok'); return; }
      var words = { limited: 'The API is rate limited. Try again in a minute.', timeout: 'Timed out. Try again.',
        missing: 'Apply the 2026-12-02 migration first.' };
      pmsg.textContent = words[outcome] || 'Pre-score failed.'; pmsg.className = 'rescreen-msg is-err';
      btn.disabled = false;
    }
  });

  // ---------- Export applications as PDF (see /admin/pdf.js) ----------
  var pdfModal = document.getElementById('pdf-modal');
  var pdfSub = document.getElementById('pdf-modal-sub');
  var pdfMsg = document.getElementById('pdf-msg');
  var pdfGo = document.getElementById('pdf-go');
  var pdfRows = [];
  var pdfBusy = false;
  function setPdfMsg(t, cls) { pdfMsg.textContent = t || ''; pdfMsg.className = 'invite-msg' + (cls ? ' ' + cls : ''); }
  function closePdfExport() { if (!pdfBusy) pdfModal.setAttribute('aria-hidden', 'true'); }
  // rows: application rows, in the order they should appear in the file.
  function openPdfExport(rows) {
    if (!rows || !rows.length) return;
    pdfRows = rows.slice();
    pdfSub.textContent = rows.length === 1
      ? (rows[0].proj_title || 'Untitled application')
      : rows.length + ' applications' + (rows.length > 100 ? '. A file this large can take a minute to build.' : '');
    setPdfMsg('');
    pdfGo.disabled = false;
    pdfModal.setAttribute('aria-hidden', 'false');
  }
  if (pdfModal) {
    pdfModal.addEventListener('click', function (e) { if (e.target.closest('[data-pdf-close]')) closePdfExport(); });
    // Attachments name the organization, so a blind copy cannot carry them.
    var pdfOptIdentity = document.getElementById('pdf-opt-identity'), pdfOptAttach = document.getElementById('pdf-opt-attachments');
    function syncPdfAttachOption() { pdfOptAttach.disabled = !pdfOptIdentity.checked; }
    pdfOptIdentity.addEventListener('change', syncPdfAttachOption);
    syncPdfAttachOption();
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && pdfModal.getAttribute('aria-hidden') === 'false') closePdfExport();
    });
    pdfGo.addEventListener('click', async function () {
      if (pdfBusy || !pdfRows.length) return;
      pdfBusy = true;
      pdfGo.disabled = true;
      setPdfMsg('Building PDF…');
      try {
        await window.CFCAdminPdf.download(pdfRows, {
          identity: document.getElementById('pdf-opt-identity').checked,
          review: document.getElementById('pdf-opt-review').checked,
          attachments: document.getElementById('pdf-opt-attachments').checked && document.getElementById('pdf-opt-identity').checked,
        }, function (done, total) {
          if (total > 1) setPdfMsg('Building PDF… ' + done + ' of ' + total);
        });
        pdfBusy = false;
        setPdfMsg('Downloaded.', 'is-ok');
        setTimeout(closePdfExport, 900);
      } catch (err) {
        console.error('PDF export failed:', err);
        setPdfMsg((err && err.message) || 'Could not build the PDF.', 'is-err');
      } finally {
        pdfBusy = false;
        pdfGo.disabled = false;
      }
    });
    // Judge copies: blind application + score sheet + the applicant's files,
    // one PDF each (zipped when there is more than one).
    var pdfJudgeGo = document.getElementById('pdf-judge-go');
    pdfJudgeGo.addEventListener('click', async function () {
      if (pdfBusy || !pdfRows.length) return;
      pdfBusy = true;
      pdfGo.disabled = true; pdfJudgeGo.disabled = true;
      setPdfMsg('Building judge copies…');
      try {
        await window.CFCAdminPdf.downloadJudgeCopies(pdfRows, function (done, total) {
          setPdfMsg('Building judge copies… ' + done + ' of ' + total);
        });
        pdfBusy = false;
        setPdfMsg('Downloaded.', 'is-ok');
        setTimeout(closePdfExport, 900);
      } catch (err) {
        console.error('Judge copies failed:', err);
        setPdfMsg((err && err.message) || 'Could not build the judge copies.', 'is-err');
      } finally {
        pdfBusy = false;
        pdfGo.disabled = false; pdfJudgeGo.disabled = false;
      }
    });
    document.getElementById('btn-pdf-application').addEventListener('click', function () {
      if (state.activeRow) openPdfExport([state.activeRow]);
    });
    // Main table selection: in the table's current order (newest first).
    document.getElementById('bulk-pdf').addEventListener('click', function () {
      openPdfExport((state.rows || []).filter(function (r) { return selectedIds.has(r.id); }));
    });
    // Pre-screening selection: in rank order, best pre-score first.
    document.getElementById('prescreen-bulk-pdf').addEventListener('click', function () {
      openPdfExport(rankedPool().filter(function (r) { return prescreenSelected.has(r.id); }));
    });
  }

  // ---------- Bulk selection + status actions (#10) ----------
  var bulkBar = document.getElementById('bulk-bar');
  var bulkCount = document.getElementById('bulk-count');
  var bulkMsg = document.getElementById('bulk-msg');
  var selectAllEl = document.getElementById('select-all');
  function updateBulkBar() {
    var n = selectedIds.size;
    if (bulkBar) bulkBar.hidden = n === 0;
    if (bulkCount) bulkCount.textContent = n + ' selected';
  }
  function syncSelectAll() {
    if (!selectAllEl) return;
    var cbs = tbody.querySelectorAll('.row-cb');
    var checked = 0;
    cbs.forEach(function (cb) { if (cb.checked) checked++; });
    selectAllEl.checked = cbs.length > 0 && checked === cbs.length;
    selectAllEl.indeterminate = checked > 0 && checked < cbs.length;
    updateBulkBar();
  }
  tbody.addEventListener('change', function (e) {
    var cb = e.target.closest('.row-cb');
    if (!cb) return;
    var id = cb.getAttribute('data-cb-id');
    if (cb.checked) selectedIds.add(id); else selectedIds.delete(id);
    syncSelectAll();
  });
  if (selectAllEl) selectAllEl.addEventListener('change', function () {
    tbody.querySelectorAll('.row-cb').forEach(function (cb) {
      cb.checked = selectAllEl.checked;
      var id = cb.getAttribute('data-cb-id');
      if (selectAllEl.checked) selectedIds.add(id); else selectedIds.delete(id);
    });
    updateBulkBar();
  });
  var bulkClear = document.getElementById('bulk-clear');
  if (bulkClear) bulkClear.addEventListener('click', function () {
    selectedIds.clear();
    tbody.querySelectorAll('.row-cb').forEach(function (cb) { cb.checked = false; });
    syncSelectAll();
    if (bulkMsg) bulkMsg.textContent = '';
  });
  if (bulkBar) bulkBar.addEventListener('click', async function (e) {
    var btn = e.target.closest('[data-bulk-status]');
    if (!btn) return;
    var status = btn.getAttribute('data-bulk-status');
    var ids = Array.from(selectedIds);
    if (!ids.length) return;
    var question = 'Set ' + ids.length + ' application(s) to "' + status + '"?';
    if (status === 'in_judging') {
      // Spell out the resulting size of the judging pool against the planned
      // number of finalists, and that judges still need to be assigned.
      var sel = {};
      ids.forEach(function (id) { sel[id] = true; });
      var poolAfter = (state.rows || []).filter(function (r) { return sel[r.id] || inPool(r); }).length;
      question = 'Send ' + ids.length + ' application(s) to judging?\n\nThe judging pool will then hold ' + poolAfter +
        ' application(s)' + (poolAfter > FINAL_POOL_TARGET ? ', which is MORE than the ' + FINAL_POOL_TARGET + ' finalists planned.' : ' (' + FINAL_POOL_TARGET + ' finalists planned).') +
        '\n\nJudges will not see them until you assign them under Judging > Assignments.';
    }
    if (!window.confirm(question)) return;
    var btns = bulkBar.querySelectorAll('button');
    btns.forEach(function (b) { b.disabled = true; });
    if (bulkMsg) { bulkMsg.textContent = 'Updating ' + ids.length + '…'; bulkMsg.className = 'rescreen-msg'; }
    try {
      var res = await fetch('/.netlify/functions/admin-bulk-update', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'include',
        body: JSON.stringify({ ids: ids, status: status })
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      selectedIds.clear();
      if (bulkMsg) { bulkMsg.textContent = 'Updated. Refreshing…'; bulkMsg.className = 'rescreen-msg is-ok'; }
      setTimeout(fetchData, 800);
    } catch (err) {
      if (bulkMsg) { bulkMsg.textContent = 'Bulk update failed.'; bulkMsg.className = 'rescreen-msg is-err'; }
    } finally {
      btns.forEach(function (b) { b.disabled = false; });
    }
  });

  // Bulk re-screen: runs admin-rescreen (which never emails the applicant)
  // for each selected application, three at a time. Each one takes a model
  // call, so this reports progress and a per-outcome tally at the end.
  var bulkRescreen = document.getElementById('bulk-rescreen');
  if (bulkRescreen) bulkRescreen.addEventListener('click', async function () {
    var ids = Array.from(selectedIds);
    if (!ids.length) return;
    // Spell out what is selected, so a selection made in the wrong view
    // (e.g. "All" instead of "Flagged") is obvious before anything runs.
    var STATUS_WORD = { screened: 'passed', flagged: 'flagged', rejected: 'rejected', submitted: 'awaiting AI',
      approved: 'approved', in_judging: 'in judging', finalist: 'finalist', winner: 'winner', archived: 'archived' };
    var byStatus = {};
    ids.forEach(function (id) {
      var r = (state.rows || []).find(function (x) { return x.id === id; });
      var k = r ? (STATUS_WORD[r.status] || r.status) : 'unknown';
      byStatus[k] = (byStatus[k] || 0) + 1;
    });
    var breakdown = Object.keys(byStatus).map(function (k) { return byStatus[k] + ' ' + k; }).join(', ');
    var passedNote = byStatus.passed
      ? '\n\nNote: ' + byStatus.passed + ' of these already passed screening. Re-running them could change them to flagged or rejected.'
      : '';
    if (!window.confirm('Re-run AI screening on ' + ids.length + ' application(s)?\n\nSelected: ' + breakdown + '.' + passedNote +
      '\n\nEach status will be updated to the new verdict (passed, flagged or rejected). Applicants are not emailed. ' +
      'Applications already sent to judging or beyond are skipped.\n\nKeep this tab open until it finishes: ' +
      'closing or refreshing the page stops the run.')) return;
    var btns = bulkBar.querySelectorAll('button');
    btns.forEach(function (b) { b.disabled = true; });
    // Warn before leaving or refreshing mid-run: the batch runs in this page.
    function warnLeave(e) { e.preventDefault(); e.returnValue = ''; return ''; }
    window.addEventListener('beforeunload', warnLeave);
    var done = 0, ok = 0, skipped = 0, limited = 0, failed = 0, next = 0;
    function show() {
      if (bulkMsg) { bulkMsg.textContent = 'Re-screening… ' + done + ' of ' + ids.length + ' (keep this tab open)'; bulkMsg.className = 'rescreen-msg'; }
    }
    show();
    async function worker() {
      while (next < ids.length) {
        var id = ids[next++];
        try {
          var res = await fetch('/.netlify/functions/admin-rescreen', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'include',
            body: JSON.stringify({ id: id })
          });
          if (res.ok) ok++;
          else if (res.status === 409) skipped++;
          else if (res.status === 429) limited++;
          else failed++;
        } catch (err) { failed++; }
        done++; show();
      }
    }
    await Promise.all([worker(), worker(), worker()]);
    window.removeEventListener('beforeunload', warnLeave);
    btns.forEach(function (b) { b.disabled = false; });
    var parts = ['Re-screened ' + ok];
    if (skipped) parts.push(skipped + ' skipped (already in judging or later)');
    if (limited) parts.push(limited + ' not run (hourly screening limit; try again in an hour)');
    if (failed) parts.push(failed + ' failed');
    if (bulkMsg) { bulkMsg.textContent = parts.join(', ') + '. Refreshing…'; bulkMsg.className = (failed || limited) ? 'rescreen-msg is-err' : 'rescreen-msg is-ok'; }
    selectedIds.clear();
    fetchData();
  });

  // Permanent bulk delete. Separate from the status-change handler above
  // (different endpoint, much stronger confirmation) since this can't be
  // undone — scores and attachments cascade-delete with the application.
  var bulkDelete = document.getElementById('bulk-delete');
  if (bulkDelete) bulkDelete.addEventListener('click', async function () {
    var ids = Array.from(selectedIds);
    if (!ids.length) return;
    var confirmMsg = 'Permanently delete ' + ids.length + ' application(s)? This cannot be undone — ' +
      'their scores and attachments will be deleted too.';
    if (!window.confirm(confirmMsg)) return;
    var btns = bulkBar.querySelectorAll('button');
    btns.forEach(function (b) { b.disabled = true; });
    if (bulkMsg) { bulkMsg.textContent = 'Deleting ' + ids.length + '…'; bulkMsg.className = 'rescreen-msg'; }
    try {
      var res = await fetch('/.netlify/functions/admin-delete-applications', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'include',
        body: JSON.stringify({ ids: ids })
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      selectedIds.clear();
      if (bulkMsg) { bulkMsg.textContent = 'Deleted. Refreshing…'; bulkMsg.className = 'rescreen-msg is-ok'; }
      setTimeout(fetchData, 800);
    } catch (err) {
      if (bulkMsg) { bulkMsg.textContent = 'Delete failed.'; bulkMsg.className = 'rescreen-msg is-err'; }
    } finally {
      btns.forEach(function (b) { b.disabled = false; });
    }
  });

  // ---------- Activity log (#10) ----------
  var activitySection = document.getElementById('admin-activity');
  var activityList = document.getElementById('activity-list');
  var activityToggle = document.getElementById('btn-toggle-activity');
  var activitySub = document.getElementById('activity-sub');
  function auditLine(a) {
    var when = a.at ? new Date(a.at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
    var detail = '';
    if (a.before_data && a.before_data.status != null && a.after_data && a.after_data.status != null) {
      detail = escHtml(a.before_data.status) + ' → ' + escHtml(a.after_data.status);
    } else if (a.after_data && a.after_data.status != null) {
      detail = '→ ' + escHtml(a.after_data.status);
    } else if (a.notes) {
      detail = escHtml(a.notes);
    }
    var tgt = a.target_id ? (String(a.target_id).slice(0, 8) + '…') : '';
    return '<li class="activity-item">' +
      '<span class="activity-when">' + escHtml(when) + '</span>' +
      '<span class="activity-action">' + escHtml(String(a.action || '').replace(/_/g, ' ')) + '</span>' +
      '<span class="activity-detail">' + detail + '</span>' +
      '<span class="activity-target">' + escHtml(tgt) + '</span>' +
      '</li>';
  }
  function renderAudit() {
    if (!activitySection || !activityList) return;
    var items = state.audit || [];
    if (!items.length) { activitySection.hidden = true; return; }
    activitySection.hidden = false;
    if (activitySub) activitySub.textContent = items.length + ' recent events';
    activityList.innerHTML = items.map(auditLine).join('');
  }
  if (activityToggle) activityToggle.addEventListener('click', function () {
    var open = activityList.hidden;
    activityList.hidden = !open;
    activityToggle.textContent = open ? 'Hide' : 'Show';
    activityToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
  });

  // ---------- Filters ----------
  pillsEl.addEventListener('click', function (e) {
    var b = e.target.closest('[data-filter]');
    if (!b) return;
    pillsEl.querySelectorAll('.filter-pill').forEach(function (x) { x.classList.remove('is-active'); });
    b.classList.add('is-active');
    state.filter = b.getAttribute('data-filter');
    state.page = 1;
    render();
  });
  searchInput.addEventListener('input', function () {
    state.search = searchInput.value || '';
    state.page = 1;
    render();
  });

  // ---------- Pagination ----------
  if (pagerPrev) pagerPrev.addEventListener('click', function () {
    state.page -= 1;
    render();
  });
  if (pagerNext) pagerNext.addEventListener('click', function () {
    state.page += 1;
    render();
  });
  if (pagerSize) pagerSize.addEventListener('change', function () {
    state.pageSize = pagerSize.value;
    state.page = 1;
    render();
  });


  // ---------- Polling ----------
  async function fetchData() {
    if (state.fetchInFlight) return;
    state.fetchInFlight = true;
    setStatusPill('loading');
    try {
      // The full list is too large for one Netlify function response, so it
      // is requested gzipped (?gz=1) and unpacked here. See admin-list.mjs.
      var canUnpack = typeof DecompressionStream === 'function';
      var res = await fetch(LIST_ENDPOINT + (canUnpack ? '?gz=1' : ''), { credentials: 'include' });
      if (res.status === 401) {
        // Session expired — redirect to admin gate.
        window.location.href = '/admin/';
        return;
      }
      if (!res.ok) throw new Error('Fetch failed: ' + res.status);
      var data = await res.json();
      if (data && typeof data.gz === 'string') {
        var bin = atob(data.gz);
        var bytes = new Uint8Array(bin.length);
        for (var bi = 0; bi < bin.length; bi++) bytes[bi] = bin.charCodeAt(bi);
        data = await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).json();
      }
      state.rows = data.rows || [];
      state.stats = data.stats || null;
      state.judgesProgress = data.judges_progress || [];
      state.judging = data.judging || { ready: false, judges: [], assignments: [], score_status: [] };
      prescreenState.ready = !data.prescreen || data.prescreen.ready !== false;
      prescreenState.rubric = (data.prescreen && data.prescreen.rubric) || 1;
      state.inbox = data.inbox || [];
      state.inboxStats = data.inbox_stats || null;
      state.outboundReplies = data.outbound_replies || [];
      state.audit = data.audit || [];
      updatedAt.textContent = 'Updated ' + new Date(data.fetched_at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', second: '2-digit' });
      renderJudgesProgress(state.judgesProgress);
      renderAssignments();
      renderPrescreen();
      renderInbox();
      renderAudit();
      render();
      // If the drawer is open and the active row got new scoring data, refresh its summary in-place.
      if (state.activeRow) {
        var updated = state.rows.find(function (r) { return r.id === state.activeRow.id; });
        if (updated) {
          state.activeRow.scoring = updated.scoring;
          var sumEl = document.getElementById('drawer-scoring-summary');
          if (sumEl) sumEl.outerHTML = renderScoringSummary(state.activeRow);
        }
      }
      setStatusPill('live');
    } catch (err) {
      console.error('Admin fetch error:', err);
      setStatusPill('error');
    } finally {
      state.fetchInFlight = false;
    }
  }

  function startPolling() {
    if (state.pollTimer) clearInterval(state.pollTimer);
    state.pollTimer = setInterval(function () {
      if (document.visibilityState === 'visible') fetchData();
    }, POLL_INTERVAL_MS);
  }

  btnRefresh.addEventListener('click', fetchData);
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible') fetchData();
  });

  // ---------- Invite-judge modal ----------
  var inviteBtn = document.getElementById('btn-invite-judge');
  var inviteModal = document.getElementById('invite-modal');
  var inviteForm = document.getElementById('invite-form');
  var inviteSubmit = document.getElementById('invite-submit');
  var inviteMsg = document.getElementById('invite-msg');

  function openInvite() {
    inviteModal.setAttribute('aria-hidden', 'false');
    inviteMsg.textContent = '';
    inviteMsg.className = 'invite-msg';
    var nameInput = inviteForm.querySelector('input[name="name"]');
    if (nameInput) setTimeout(function () { nameInput.focus(); }, 30);
  }
  function closeInvite() {
    inviteModal.setAttribute('aria-hidden', 'true');
    inviteForm.reset();
  }
  if (inviteBtn) inviteBtn.addEventListener('click', openInvite);
  document.querySelectorAll('[data-invite-close]').forEach(function (el) {
    el.addEventListener('click', closeInvite);
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && inviteModal.getAttribute('aria-hidden') === 'false') closeInvite();
  });
  if (inviteForm) {
    inviteForm.addEventListener('submit', async function (e) {
      e.preventDefault();
      var fd = new FormData(inviteForm);
      var payload = {
        name: String(fd.get('name') || '').trim(),
        email: String(fd.get('email') || '').trim().toLowerCase(),
        affiliation: String(fd.get('affiliation') || '').trim() || null,
      };
      if (!payload.name || !payload.email) {
        inviteMsg.textContent = 'Name and email are required.';
        inviteMsg.className = 'invite-msg is-err';
        return;
      }
      inviteSubmit.disabled = true;
      inviteMsg.textContent = 'Sending…';
      inviteMsg.className = 'invite-msg';
      try {
        var res = await fetch('/.netlify/functions/invite-judge', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify(payload),
        });
        var data = await res.json().catch(function () { return {}; });
        if (!res.ok) {
          throw new Error(data.error || ('HTTP ' + res.status));
        }
        inviteMsg.textContent = 'Invite sent to ' + payload.email + '.';
        inviteMsg.className = 'invite-msg is-ok';
        inviteForm.reset();
        setTimeout(closeInvite, 1500);
      } catch (err) {
        inviteMsg.textContent = 'Failed: ' + err.message;
        inviteMsg.className = 'invite-msg is-err';
      } finally {
        inviteSubmit.disabled = false;
      }
    });
  }

  fetchData();
  startPolling();

  // ---------- Drafts (unsubmitted applications) ----------
  // Fetched once on load (not on the main poll cycle — it's a secondary,
  // occasional-use view and the table can run to hundreds of rows).
  var TOTAL_APPLY_STEPS = 6;
  var draftsSub = document.getElementById('drafts-sub');
  var draftsTbody = document.getElementById('drafts-tbody');
  var draftsTableWrap = document.getElementById('drafts-table-wrap');
  var btnToggleDrafts = document.getElementById('btn-toggle-drafts');
  var draftsFilterPills = document.getElementById('drafts-filter-pills');
  var draftsSearchInput = document.getElementById('drafts-search-input');

  function draftFields(d) { return (d && d.data && d.data.fields) || {}; }
  function draftProgress(d) {
    var step = d.data && typeof d.data.farthest === 'number' ? d.data.farthest : (d.data && d.data.step);
    if (typeof step !== 'number') return '—';
    return 'Step ' + Math.min(Math.max(step, 1), TOTAL_APPLY_STEPS) + ' of ' + TOTAL_APPLY_STEPS;
  }
  // "Actively applying": got past contact details into the project (step 3+),
  // filled in at least 15 answers, and named the organization. (No project-title
  // check: some real drafts have a title clipped to one letter.) Keeps one draft per email and per organization (the furthest
  // along), so nobody gets two reminders for parallel drafts.
  var REMIND_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
  function draftEmail(d) { return String(d.email || draftFields(d).lead_email || '').trim().toLowerCase(); }
  function draftOrgKey(d) {
    return String(draftFields(d).org_name || '').toLowerCase()
      .replace(/\b(the|inc|incorporated|llc|corp|corporation|co|ltd)\b/g, '').replace(/[^a-z0-9]/g, '');
  }
  function draftFarthest(d) {
    var v = d.data && (typeof d.data.farthest === 'number' ? d.data.farthest : d.data.step);
    return typeof v === 'number' ? v : 0;
  }
  function draftFilled(d) {
    var f = draftFields(d), n = 0;
    Object.keys(f).forEach(function (k) { if (typeof f[k] === 'string' && f[k].trim()) n++; });
    return n;
  }
  function isActiveDraft(d) {
    return REMIND_EMAIL_RE.test(draftEmail(d)) && draftFarthest(d) >= 3 && draftFilled(d) >= 15 &&
      draftOrgKey(d).length >= 3;
  }
  function activeReminderTargets() {
    var best = function (a, b) {
      return (draftFarthest(b) - draftFarthest(a)) || (draftFilled(b) - draftFilled(a)) ||
        (String(b.updated_at || '') > String(a.updated_at || '') ? 1 : -1);
    };
    var list = (state.drafts || []).filter(isActiveDraft).sort(best);
    var seenEmail = {}, seenOrg = {};
    return list.filter(function (d) {
      var e = draftEmail(d), o = draftOrgKey(d);
      if (seenEmail[e] || seenOrg[o]) return false;
      seenEmail[e] = seenOrg[o] = true;
      return true;
    });
  }
  function applyDraftFilters() {
    var q = state.draftSearch.trim().toLowerCase();
    var activeSet = null;
    if (state.draftFilter === 'active') {
      activeSet = {};
      activeReminderTargets().forEach(function (d) { activeSet[d.token] = true; });
    }
    return state.drafts.filter(function (d) {
      if (state.draftFilter === 'email' && !(d.email && d.email.trim())) return false;
      if (activeSet && !activeSet[d.token]) return false;
      if (!q) return true;
      var f = draftFields(d);
      var hay = [
        d.token, d.email, f.lead_name, f.lead_email, f.org_name, f.proj_title,
        f.proj_summary, f.proj_city, f.proj_state, f.proj_category,
      ].filter(Boolean).join(' ').toLowerCase();
      return hay.indexOf(q) !== -1;
    });
  }
  function renderDrafts() {
    // Drop any selected tokens that are no longer in the dataset (e.g. after
    // a refresh) so a stale selection can't target vanished drafts.
    if (selectedDraftTokens.size) {
      var present = {};
      (state.drafts || []).forEach(function (d) { present[d.token] = true; });
      Array.from(selectedDraftTokens).forEach(function (t) { if (!present[t]) selectedDraftTokens.delete(t); });
    }
    var filtered = applyDraftFilters();
    if (draftsSub) {
      var draftsSubText = state.drafts.length + ' unsubmitted draft' + (state.drafts.length === 1 ? '' : 's');
      if (state.draftsHiddenSubmitted) draftsSubText += ' · ' + state.draftsHiddenSubmitted + ' hidden (already submitted)';
      if (state.draftFilter === 'email') draftsSubText += ' · ' + filtered.length + ' with an email on file';
      if (state.draftFilter === 'active') draftsSubText += ' · ' + filtered.length + ' actively applying (these get "Remind active")';
      if (state.draftSearch.trim()) draftsSubText += ' · ' + filtered.length + ' matching search';
      draftsSub.textContent = draftsSubText;
    }
    if (!draftsTbody) return;
    if (filtered.length === 0) {
      draftsTbody.innerHTML = '<tr><td colspan="7" style="color:var(--fg-65);padding:16px 14px;">No drafts match.</td></tr>';
      syncDraftsSelectAll();
      return;
    }
    draftsTbody.innerHTML = filtered.map(function (d) {
      var f = draftFields(d);
      var lead = f.lead_name || '—';
      var org = f.org_name || '';
      return [
        '<tr data-token="', escHtml(d.token), '">',
        '<td class="col-check"><input type="checkbox" class="row-cb draft-row-cb" data-cb-token="', escHtml(d.token), '" aria-label="Select"', (selectedDraftTokens.has(d.token) ? ' checked' : ''), ' /></td>',
        '<td><span class="cell-when">', escHtml(fmtDate(d.updated_at)), '</span></td>',
        '<td>', d.email ? escHtml(d.email) : '<span style="color:var(--fg-65)">no email</span>', '</td>',
        '<td>',
          '<span class="cell-lead">', escHtml(lead), '</span>',
          '<span class="cell-lead-org">', escHtml(org), '</span>',
        '</td>',
        '<td><span class="cell-proj">', escHtml(f.proj_title || '—'), '</span></td>',
        '<td><span class="cell-when">', escHtml(draftProgress(d)), '</span></td>',
        '<td>›</td>',
        '</tr>',
      ].join('');
    }).join('');
    Array.prototype.forEach.call(draftsTbody.querySelectorAll('tr[data-token]'), function (tr) {
      tr.addEventListener('click', function (e) {
        if (e.target.closest('.col-check')) return;
        openDraftDrawer(tr.getAttribute('data-token'));
      });
    });
    syncDraftsSelectAll();
  }
  async function fetchDrafts() {
    try {
      var res = await fetch(DRAFTS_ENDPOINT, { credentials: 'include' });
      if (res.status === 401) { window.location.href = '/admin/'; return; }
      if (!res.ok) throw new Error('Fetch failed: ' + res.status);
      var data = await res.json();
      state.drafts = data.drafts || [];
      state.draftsHiddenSubmitted = data.hidden_submitted || 0;
      state.draftsLoaded = true;
      renderDrafts();
    } catch (err) {
      console.error('Drafts fetch error:', err);
      if (draftsSub) draftsSub.textContent = 'Couldn\'t load drafts.';
    }
  }
  if (btnToggleDrafts) btnToggleDrafts.addEventListener('click', function () {
    var open = draftsTableWrap.hidden;
    draftsTableWrap.hidden = !open;
    btnToggleDrafts.textContent = open ? 'Hide' : 'Show';
    btnToggleDrafts.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open && !state.draftsLoaded) fetchDrafts();
  });
  if (draftsFilterPills) draftsFilterPills.addEventListener('click', function (e) {
    var b = e.target.closest('[data-draft-filter]');
    if (!b) return;
    draftsFilterPills.querySelectorAll('.filter-pill').forEach(function (x) { x.classList.remove('is-active'); });
    b.classList.add('is-active');
    state.draftFilter = b.getAttribute('data-draft-filter');
    renderDrafts();
  });
  if (draftsSearchInput) draftsSearchInput.addEventListener('input', function () {
    state.draftSearch = draftsSearchInput.value || '';
    renderDrafts();
  });

  // ---------- Drafts bulk selection + permanent delete ----------
  // Mirrors the applications bulk-select/delete pattern above, with its own
  // selection set (selectedDraftTokens) since drafts are a different table
  // keyed by token, not id.
  var draftsBulkBar = document.getElementById('drafts-bulk-bar');
  var draftsBulkCount = document.getElementById('drafts-bulk-count');
  var draftsBulkMsg = document.getElementById('drafts-bulk-msg');
  var draftsSelectAllEl = document.getElementById('drafts-select-all');
  function updateDraftsBulkBar() {
    var n = selectedDraftTokens.size;
    if (draftsBulkBar) draftsBulkBar.hidden = n === 0;
    if (draftsBulkCount) draftsBulkCount.textContent = n + ' selected';
  }
  function syncDraftsSelectAll() {
    if (!draftsSelectAllEl || !draftsTbody) return;
    var cbs = draftsTbody.querySelectorAll('.draft-row-cb');
    var checked = 0;
    cbs.forEach(function (cb) { if (cb.checked) checked++; });
    draftsSelectAllEl.checked = cbs.length > 0 && checked === cbs.length;
    draftsSelectAllEl.indeterminate = checked > 0 && checked < cbs.length;
    updateDraftsBulkBar();
  }
  if (draftsTbody) draftsTbody.addEventListener('change', function (e) {
    var cb = e.target.closest('.draft-row-cb');
    if (!cb) return;
    var token = cb.getAttribute('data-cb-token');
    if (cb.checked) selectedDraftTokens.add(token); else selectedDraftTokens.delete(token);
    syncDraftsSelectAll();
  });
  if (draftsSelectAllEl) draftsSelectAllEl.addEventListener('change', function () {
    draftsTbody.querySelectorAll('.draft-row-cb').forEach(function (cb) {
      cb.checked = draftsSelectAllEl.checked;
      var token = cb.getAttribute('data-cb-token');
      if (draftsSelectAllEl.checked) selectedDraftTokens.add(token); else selectedDraftTokens.delete(token);
    });
    updateDraftsBulkBar();
  });
  var draftsBulkClear = document.getElementById('drafts-bulk-clear');
  if (draftsBulkClear) draftsBulkClear.addEventListener('click', function () {
    selectedDraftTokens.clear();
    draftsTbody.querySelectorAll('.draft-row-cb').forEach(function (cb) { cb.checked = false; });
    syncDraftsSelectAll();
    if (draftsBulkMsg) draftsBulkMsg.textContent = '';
  });
  var draftsBulkDelete = document.getElementById('drafts-bulk-delete');
  if (draftsBulkDelete) draftsBulkDelete.addEventListener('click', async function () {
    var tokens = Array.from(selectedDraftTokens);
    if (!tokens.length) return;
    var confirmMsg = 'Permanently delete ' + tokens.length + ' draft' + (tokens.length === 1 ? '' : 's') + '? This cannot be undone.';
    if (!window.confirm(confirmMsg)) return;
    var btns = draftsBulkBar.querySelectorAll('button');
    btns.forEach(function (b) { b.disabled = true; });
    if (draftsBulkMsg) { draftsBulkMsg.textContent = 'Deleting ' + tokens.length + '…'; draftsBulkMsg.className = 'rescreen-msg'; }
    try {
      var res = await fetch('/.netlify/functions/admin-delete-drafts', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'include',
        body: JSON.stringify({ tokens: tokens })
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      selectedDraftTokens.clear();
      if (draftsBulkMsg) { draftsBulkMsg.textContent = 'Deleted. Refreshing…'; draftsBulkMsg.className = 'rescreen-msg is-ok'; }
      setTimeout(fetchDrafts, 800);
    } catch (err) {
      if (draftsBulkMsg) { draftsBulkMsg.textContent = 'Delete failed.'; draftsBulkMsg.className = 'rescreen-msg is-err'; }
    } finally {
      btns.forEach(function (b) { b.disabled = false; });
    }
  });

  // ---------- Remind active drafts (see isActiveDraft) ----------
  // Sends the same default reminder used by "Message about this draft" to
  // every draft with an email, one at a time via the existing single-draft
  // endpoint — no new backend needed, and each send still gets its own
  // resume link and audit-log row from admin-message-draft.mjs.
  var btnRemindAllDrafts = document.getElementById('btn-remind-all-drafts');
  var remindAllMsg = document.getElementById('remind-all-msg');
  function draftReminderDefaults(d) {
    var f = draftFields(d);
    var firstName = (f.lead_name || '').trim().split(/\s+/)[0] || 'there';
    return {
      subject: 'Finish your America250 CFC application' + (f.proj_title ? ' — ' + f.proj_title : ''),
      text: 'Hi ' + firstName + ',\n\n' +
        'We noticed you started an application to the America250 Community Futures Challenge but didn\'t get a chance to finish. ' +
        'Your progress has been saved — click the secure link below to pick up right where you left off.\n\n' +
        'If you have any questions, just reply to this email.\n\n' +
        '— The America250 CFC team',
    };
  }
  if (btnRemindAllDrafts) btnRemindAllDrafts.addEventListener('click', async function () {
    if (!state.draftsLoaded) await fetchDrafts();
    var targets = activeReminderTargets();
    if (!targets.length) {
      if (remindAllMsg) { remindAllMsg.textContent = 'No drafts look actively in progress.'; remindAllMsg.className = 'rescreen-msg'; }
      return;
    }
    var confirmMsg = 'Send a reminder email to ' + targets.length + ' applicant' + (targets.length === 1 ? '' : 's') +
      ' who are actively working on a draft (step 3 or later, one per person and organization)? ' +
      'Anyone who has already submitted is skipped. Use the "Active" filter to review the list first. This cannot be undone.';
    if (!window.confirm(confirmMsg)) return;
    btnRemindAllDrafts.disabled = true;
    var sent = 0, failed = 0, skipped = 0;
    for (var i = 0; i < targets.length; i++) {
      var d = targets[i];
      if (remindAllMsg) { remindAllMsg.textContent = 'Sending ' + (i + 1) + ' of ' + targets.length + '…'; remindAllMsg.className = 'rescreen-msg'; }
      var defaults = draftReminderDefaults(d);
      try {
        var res = await fetch('/.netlify/functions/admin-message-draft', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'include',
          body: JSON.stringify({ token: d.token, subject: defaults.subject, text: defaults.text })
        });
        // 409 = applicant has since submitted; the server refused to nudge them.
        if (res.ok) sent++; else if (res.status === 409) skipped++; else failed++;
      } catch (err) {
        failed++;
      }
    }
    btnRemindAllDrafts.disabled = false;
    if (remindAllMsg) {
      remindAllMsg.textContent = 'Sent ' + sent + (skipped ? ', ' + skipped + ' skipped (already submitted)' : '') + (failed ? ', ' + failed + ' failed' : '') + '.';
      remindAllMsg.className = failed ? 'rescreen-msg is-err' : 'rescreen-msg is-ok';
    }
  });

  // ---------- Draft detail drawer ----------
  var draftDrawer = document.getElementById('draft-drawer');
  var draftDrawerScrim = document.getElementById('draft-drawer-scrim');
  var draftDrawerClose = document.getElementById('draft-drawer-close');
  var draftDrawerId = document.getElementById('draft-drawer-id');
  var draftDrawerTitle = document.getElementById('draft-drawer-title');
  var draftDrawerSub = document.getElementById('draft-drawer-sub');
  var draftDrawerBody = document.getElementById('draft-drawer-body');
  var btnMessageDraft = document.getElementById('btn-message-draft');

  function renderDraftDrawerBody(d) {
    var f = draftFields(d);
    return [
      '<section class="drawer__section">',
        '<h3>Progress</h3>',
        '<dl>',
          row('Furthest step reached', draftProgress(d)),
          row('Started', fmtDateLong(d.created_at)),
          row('Last saved', fmtDateLong(d.updated_at)),
        '</dl>',
      '</section>',

      '<section class="drawer__section">',
        '<h3>Lead applicant</h3>',
        '<dl>',
          row('Name', f.lead_name),
          row('Role', f.lead_role),
          row('Email', f.lead_email),
        '</dl>',
      '</section>',

      '<section class="drawer__section">',
        '<h3>Organization</h3>',
        '<dl>',
          row('Name', f.org_name),
          row('Website', f.org_url, { link: true }),
          row('EIN', f.org_ein),
        '</dl>',
      '</section>',

      '<section class="drawer__section">',
        '<h3>Project</h3>',
        '<dl>',
          row('Title', f.proj_title),
          row('Summary', f.proj_summary),
          row('Category', f.proj_category),
          row('Phase', f.proj_phase),
          row('Location', (f.proj_city || '') + (f.proj_state ? ', ' + f.proj_state : '')),
          row('Budget total', fmtMoney(f.proj_budget_total)),
        '</dl>',
      '</section>',
    ].join('');
  }
  function openDraftDrawer(token) {
    var d = state.drafts.find(function (x) { return x.token === token; });
    if (!d) return;
    state.activeDraft = d;
    var f = draftFields(d);
    draftDrawerId.textContent = d.token.slice(0, 8) + '…';
    draftDrawerTitle.textContent = f.proj_title || f.lead_name || 'Untitled draft';
    draftDrawerSub.textContent = draftProgress(d) + ' · last saved ' + fmtDateLong(d.updated_at);
    draftDrawerBody.innerHTML = renderDraftDrawerBody(d);
    if (btnMessageDraft) btnMessageDraft.disabled = !(d.email && d.email.trim());
    draftDrawer.setAttribute('aria-hidden', 'false');
    document.body.style.overflow = 'hidden';
  }
  function closeDraftDrawer() {
    draftDrawer.setAttribute('aria-hidden', 'true');
    document.body.style.overflow = '';
    state.activeDraft = null;
  }
  if (draftDrawerScrim) draftDrawerScrim.addEventListener('click', closeDraftDrawer);
  if (draftDrawerClose) draftDrawerClose.addEventListener('click', closeDraftDrawer);
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && draftDrawer && draftDrawer.getAttribute('aria-hidden') === 'false') closeDraftDrawer();
  });
  if (btnMessageDraft) btnMessageDraft.addEventListener('click', function () {
    if (!state.activeDraft || !state.activeDraft.email) return;
    var d = state.activeDraft;
    var f = draftFields(d);
    var firstName = (f.lead_name || '').trim().split(/\s+/)[0] || 'there';
    openMessageModal({
      endpoint: '/.netlify/functions/admin-message-draft',
      idKey: 'token',
      idValue: d.token,
      context: 'To ' + (f.lead_name || 'applicant') + ' <' + d.email + '>',
      subjectDefault: 'Finish your America250 CFC application' + (f.proj_title ? ' — ' + f.proj_title : ''),
      bodyDefault: 'Hi ' + firstName + ',\n\n' +
        'We noticed you started an application to the America250 Community Futures Challenge but didn\'t get a chance to finish. ' +
        'Your progress has been saved — click the secure link below to pick up right where you left off.\n\n' +
        'If you have any questions, just reply to this email.\n\n' +
        '— The America250 CFC team',
    });
  });

  // Permanent single-draft delete. Irreversible — nothing cascades (no FK
  // references application_drafts), but there's no undo either way.
  var btnDeleteDraft = document.getElementById('btn-delete-draft');
  var deleteDraftMsg = document.getElementById('delete-draft-msg');
  if (btnDeleteDraft) btnDeleteDraft.addEventListener('click', async function () {
    if (!state.activeDraft) return;
    var d = state.activeDraft;
    var f = draftFields(d);
    var label = f.proj_title || f.lead_name || d.token;
    if (!window.confirm('Permanently delete "' + label + '"? This cannot be undone.')) return;
    btnDeleteDraft.disabled = true;
    var orig = btnDeleteDraft.textContent;
    btnDeleteDraft.textContent = 'Deleting…';
    if (deleteDraftMsg) { deleteDraftMsg.textContent = ''; deleteDraftMsg.className = 'rescreen-msg'; }
    try {
      var res = await fetch('/.netlify/functions/admin-delete-drafts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ tokens: [d.token] })
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      selectedDraftTokens.delete(d.token);
      closeDraftDrawer();
      fetchDrafts();
    } catch (err) {
      if (deleteDraftMsg) { deleteDraftMsg.textContent = 'Delete failed. Try again.'; deleteDraftMsg.className = 'rescreen-msg is-err'; }
      btnDeleteDraft.disabled = false;
      btnDeleteDraft.textContent = orig;
    }
  });
})();
