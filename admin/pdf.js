/* ============================================================
   America250 CFC — Admin: export applications as PDF

   Builds a PDF in the browser for one application or many, each
   starting on its own page: the full application, and optionally
   the internal review (AI screening, pre-score, verification and
   the judges' scores). Applicant and organization details can be
   left out to make a blind copy. Files the applicant uploaded can be
   added after each application: PDFs page for page, images one to a
   page. They are left out of a blind copy, since they usually name the
   organization.

   Uses pdf-lib (MIT, vendored at /judge/vendor/pdf-lib.min.js),
   loaded on first use. No data leaves the page: the rows are the
   ones the dashboard already holds and the file is made locally.

   Separate from /judge/pdf.js on purpose: that one is the judges'
   blind score sheet with fillable boxes; this one is a staff record.
   ============================================================ */

(function () {
  'use strict';

  var LIB_URL = '/judge/vendor/pdf-lib.min.js?v=1.17.1';
  var DIMS = [
    { key: 'community',      col: 'dim_community',      name: 'Community impact', weight: 25 },
    { key: 'feasibility',    col: 'dim_feasibility',    name: 'Feasibility',      weight: 20 },
    { key: 'innovation',     col: 'dim_innovation',     name: 'Innovation',       weight: 20 },
    { key: 'sustainability', col: 'dim_sustainability', name: 'Sustainability',   weight: 20 },
    { key: 'founder_team',   col: 'dim_founder_team',   name: 'Founder & team',   weight: 15 },
  ];
  var VERIFY_CHECKS = [
    ['nonprofit', '501(c)(3) status'],
    ['organization', 'Organization is real'],
    ['eligibility', 'Eligibility holds up'],
    ['coi', 'No conflict of interest'],
    ['content', 'Claims and budget'],
    ['duplicate', 'Not a duplicate'],
  ];
  var STATUS_WORD = { submitted: 'Awaiting AI screening', screened: 'Screened (passed AI)', flagged: 'Flagged for review',
    rejected: 'Rejected', approved: 'Approved', in_judging: 'In judging', finalist: 'Finalist', winner: 'Winner', archived: 'Archived' };
  var VERIFY_WORD = { unverified: 'Not verified', in_progress: 'In progress', verified: 'Verified', issue: 'Issue found' };
  var CHECK_WORD = { ok: 'Confirmed', issue: 'Issue' };
  var GUIDESTAR_WORD = { platinum: 'Platinum Seal of Transparency', gold: 'Gold Seal of Transparency', silver: 'Silver Seal of Transparency',
    bronze: 'Bronze Seal of Transparency', no_seal: 'Profile found, no seal', no_profile: 'No profile found' };
  var IRS_WORD = { active_501c3: 'Active 501(c)(3)', active_other: 'Tax-exempt, not 501(c)(3)', revoked: 'REVOKED',
    pub78_only: 'In Publication 78 only', not_found: 'Not found on the IRS lists', invalid: 'Invalid EIN' };

  var libPromise = null;
  function loadLib() {
    if (window.PDFLib) return Promise.resolve(window.PDFLib);
    if (!libPromise) {
      libPromise = new Promise(function (resolve, reject) {
        var s = document.createElement('script');
        s.src = LIB_URL;
        s.onload = function () { window.PDFLib ? resolve(window.PDFLib) : reject(new Error('PDF library did not load.')); };
        s.onerror = function () { libPromise = null; reject(new Error('Could not load the PDF library.')); };
        document.head.appendChild(s);
      });
    }
    return libPromise;
  }

  function fmtMoney(v) {
    if (v == null || v === '') return '';
    var n = parseInt(v, 10);
    return isNaN(n) ? String(v) : '$' + n.toLocaleString('en-US');
  }
  function fmtDate(v, withTime) {
    if (!v) return '';
    var d = new Date(v);
    if (isNaN(d)) return String(v);
    return withTime
      ? d.toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })
      : d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
  }
  function num(v) { return v == null || v === '' || isNaN(Number(v)) ? '' : String(Math.round(Number(v) * 100) / 100); }
  function slug(s) {
    return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'application';
  }

  // US Letter, points.
  var PAGE_W = 612, PAGE_H = 792, M = 54;
  var CONTENT_W = PAGE_W - 2 * M;
  var BOTTOM = M + 22;

  // The built-in PDF fonts only cover the WinAnsi character set, and drawing
  // a character the font lacks throws. Swap common typography for plain
  // equivalents and replace anything else that can't be encoded.
  var SWAPS = {
    '→': '->', '←': '<-', '✓': 'v', '✔': 'v', '✗': 'x',
    ' ': ' ', ' ': ' ', ' ': ' ', ' ': ' ', ' ': ' ', '　': ' ',
    '​': '', '‌': '', '‍': '', '﻿': '', '️': '', '\t': '    ',
    '‑': '-', '−': '-', '≤': '<=', '≥': '>=', '≠': '!=', '×': 'x',
    // Hawaiian okina and similar modifier letters -> curly quotes the font has
    'ʻ': '‘', 'ʼ': '’', 'ʹ': "'", '′': "'", '″': '"',
    // bullets and boxes -> the one bullet the font has
    '●': '•', '○': '•', '◦': '•', '▪': '•', '■': '•',
    '‣': '•', '⁃': '-', '➢': '•', '➔': '->', '⇒': '=>',
    '✅': 'v', '☐': '[ ]', '☑': '[x]', '≈': '~', '⁄': '/', '‐': '-',
  };
  // Anything still unsupported after the swaps: try the character's Unicode
  // decomposition (ligatures such as "ff", letters with accents the font lacks
  // such as "a" with a macron), then fall back by kind.
  function makeSanitizer(font) {
    var cache = {};
    function ok(ch) {
      if (cache[ch] === undefined) {
        try { font.encodeText(ch); cache[ch] = true; } catch (_) { cache[ch] = false; }
      }
      return cache[ch];
    }
    function swap(ch) { return Object.prototype.hasOwnProperty.call(SWAPS, ch) ? SWAPS[ch] : null; }
    var fallbacks = {};
    function fallback(ch) {
      if (fallbacks[ch] !== undefined) return fallbacks[ch];
      var out = null;
      var parts = Array.from(ch.normalize('NFKD'));
      if (parts.length > 1 || parts[0] !== ch) {
        out = parts.map(function (p) {
          var s = swap(p);
          return s != null ? s : (ok(p) ? p : '');
        }).join('');
        if (!out) out = null;
      }
      if (out == null) {
        var cp = ch.codePointAt(0);
        if (/\p{M}/u.test(ch)) out = '';                    // stray combining marks (e.g. emoji keycaps)
        else if (cp >= 0xE000 && cp <= 0xF8FF) out = '•'; // private use: symbol-font bullets pasted from Word
        else out = ch.length > 1 ? '' : '?';                // emoji dropped, anything else marked
      }
      fallbacks[ch] = out;
      return out;
    }
    return function (text) {
      var out = '';
      var chars = Array.from(String(text == null ? '' : text).replace(/\r\n?|[\u2028\u2029]/g, '\n'));
      for (var i = 0; i < chars.length; i++) {
        var ch = chars[i];
        if (ch === '\n') { out += ch; continue; }
        var s = swap(ch);
        if (s != null) { out += s; continue; }
        if (ch < ' ') continue;                       // other control characters
        out += ok(ch) ? ch : fallback(ch);
      }
      return out;
    };
  }

  // Greedy word wrap; words wider than the line are broken by character.
  function wrap(text, font, size, maxW) {
    var lines = [];
    String(text).split('\n').forEach(function (para) {
      var line = '';
      para.split(/ +/).forEach(function (word) {
        var trial = line ? line + ' ' + word : word;
        if (font.widthOfTextAtSize(trial, size) <= maxW) { line = trial; return; }
        if (line) { lines.push(line); line = ''; }
        while (font.widthOfTextAtSize(word, size) > maxW) {
          var cut = word.length - 1;
          while (cut > 1 && font.widthOfTextAtSize(word.slice(0, cut), size) > maxW) cut--;
          lines.push(word.slice(0, cut));
          word = word.slice(cut);
        }
        line = word;
      });
      lines.push(line);
    });
    return lines;
  }

  // apps: application rows as the admin dashboard holds them.
  // opts: { identity: bool, review: bool, attachments: bool }
  //   attachments: append each application's uploaded files (PDFs and images),
  //   fetched through the admin-attachments function. Ignored for a blind copy.
  // onProgress(done, total): called as each application is laid out.
  async function build(apps, opts, onProgress) {
    opts = opts || {};
    var identity = opts.identity !== false, review = opts.review !== false;
    var withFiles = opts.attachments === true && identity;
    var L = await loadLib();
    var rgb = L.rgb;
    var doc = await L.PDFDocument.create();
    var font = await doc.embedFont(L.StandardFonts.Helvetica);
    var bold = await doc.embedFont(L.StandardFonts.HelveticaBold);
    var italic = await doc.embedFont(L.StandardFonts.HelveticaOblique);
    var clean = makeSanitizer(font);

    var BLUE = rgb(0.106, 0.271, 0.608), MAROON = rgb(0.549, 0.114, 0.251);
    var INK = rgb(0, 0, 0), MUTED = rgb(0.38, 0.38, 0.38), RULE = rgb(0.82, 0.82, 0.82);
    var generated = fmtDate(new Date().toISOString(), true);

    doc.setTitle(apps.length === 1
      ? 'Application - ' + clean(apps[0].proj_title || 'Untitled')
      : apps.length + ' applications');
    doc.setAuthor('America250 Community Futures Challenge');
    doc.setSubject('Confidential application record');

    var appendAttachments = attacher(L, doc, font, bold, italic, clean, false);

    for (var appIndex = 0; appIndex < apps.length; appIndex++) {
      layout(apps[appIndex], appIndex);
      if (withFiles) await appendAttachments(apps[appIndex]);
      if (onProgress) onProgress(appIndex + 1, apps.length);
      // Let the page repaint (progress text) during a long export.
      if (appIndex % 5 === 4) await new Promise(function (r) { setTimeout(r, 0); });
    }
    return await doc.save();

    function layout(a, index) {
      var pages = [];
      var page, y;
      function newPage() {
        page = doc.addPage([PAGE_W, PAGE_H]);
        pages.push(page);
        y = PAGE_H - M;
      }
      function need(h) { if (y - h < BOTTOM) newPage(); }
      function text(str, o) {
        o = o || {};
        var f = o.font || font, size = o.size || 10, lead = o.lead || size * 1.38;
        var x = o.x == null ? M : o.x, maxW = o.maxW || (PAGE_W - M - x);
        wrap(clean(str), f, size, maxW).forEach(function (line) {
          need(lead);
          y -= lead;
          if (line) page.drawText(line, { x: x, y: y + lead * 0.26, size: size, font: f, color: o.color || INK });
        });
      }
      function gap(h) { y -= h; }
      function section(title) {
        need(46);
        gap(16);
        page.drawRectangle({ x: M, y: y - 9, width: 14, height: 1.6, color: MAROON });
        page.drawText(clean(title).toUpperCase(), { x: M + 22, y: y - 12, size: 8.5, font: bold, color: MUTED });
        gap(18);
        need(8);
        page.drawLine({ start: { x: M, y: y }, end: { x: PAGE_W - M, y: y }, thickness: 0.6, color: RULE });
        gap(4);
      }
      var LABEL_W = 132;
      function row(label, value) {
        var has = !(value == null || String(value).trim() === '');
        var lines = wrap(clean(has ? value : '-'), font, 10, CONTENT_W - LABEL_W);
        var lead = 13.8;
        need(lead + 4);
        page.drawText(clean(label), { x: M, y: y - lead + 3.6, size: 9, font: bold, color: MUTED });
        lines.forEach(function (line, i) {
          if (i > 0) need(lead);
          y -= lead;
          if (line) page.drawText(line, { x: M + LABEL_W, y: y + 3.6, size: 10, font: font, color: has ? INK : MUTED });
        });
        gap(4);
      }
      function bullets(label, items) {
        if (!items || !items.length) return;
        row(label, items.map(function (x) { return '- ' + x; }).join('\n'));
      }
      function subhead(title, right) {
        need(40);
        gap(6);
        page.drawText(clean(title), { x: M, y: y - 11, size: 11, font: bold, color: BLUE });
        if (right) page.drawText(clean(right), { x: PAGE_W - M - font.widthOfTextAtSize(clean(right), 8.5), y: y - 11, size: 8.5, font: font, color: MUTED });
        gap(16);
      }

      // ----- Header -----
      newPage();
      page.drawRectangle({ x: 0, y: PAGE_H - 30, width: PAGE_W, height: 30, color: BLUE });
      page.drawText('AMERICA250 COMMUNITY FUTURES CHALLENGE', { x: M, y: PAGE_H - 19.5, size: 8.5, font: bold, color: rgb(1, 1, 1) });
      var tag = identity ? 'APPLICATION' : 'APPLICATION - BLIND COPY';
      page.drawText(tag, { x: PAGE_W - M - bold.widthOfTextAtSize(tag, 8.5), y: PAGE_H - 19.5, size: 8.5, font: bold, color: rgb(0.949, 0.831, 0.169) });
      y = PAGE_H - 30 - 22;

      if (apps.length > 1) text('Application ' + (index + 1) + ' of ' + apps.length, { size: 9, font: bold, color: MUTED });
      text(a.proj_title || 'Untitled application', { size: 20, font: bold, lead: 25 });
      gap(2);
      var loc = [a.proj_city, a.proj_state].filter(Boolean).join(', ');
      var category = String(a.proj_category || '').replace(/-/g, ' ');
      if (identity && a.org_name) text(a.org_name, { size: 12, font: bold, color: BLUE, lead: 16 });
      text([category, loc, a.created_at ? 'submitted ' + fmtDate(a.created_at) : ''].filter(Boolean).join('  |  '), { size: 10, color: MUTED });
      text('Application ID ' + a.id, { size: 8, color: MUTED });
      if (!identity) {
        gap(6);
        text('Applicant and organization names are left out of this copy. A narrative may still mention specific people or organizations.',
          { size: 9, font: italic, color: MUTED });
      }

      if (identity) {
        section('Lead applicant & organization');
        row('Lead applicant', a.lead_name);
        row('Role', a.lead_role);
        row('Email', a.lead_email);
        row('Organization', a.org_name);
        row('Website', a.org_url);
        row('EIN', a.org_ein);
        row('Tax status', a.org_type);
        row('Team', a.team_desc);
      } else {
        section('Team');
        row('Lead role', a.lead_role);
        row('Tax status', a.org_type);
        row('Team', a.team_desc);
      }

      section('Project');
      row('Summary', a.proj_summary);
      row('Category', category);
      row('Phase', a.proj_phase);
      row('Location', loc);
      row('Communities served', a.proj_communities);
      row('Total budget', fmtMoney(a.proj_budget_total));
      row('Already raised', fmtMoney(a.proj_budget_raised));
      row('Use of $50K', a.proj_use_of_funds);
      row('Video', a.proj_video_url);

      section('Impact & approach');
      DIMS.forEach(function (d) {
        subhead(d.name, d.weight + '% of score');
        var resp = a['impact_' + d.key];
        if (resp && String(resp).trim()) text(resp, { size: 10 });
        else text('(no response)', { size: 10, font: italic, color: MUTED });
        gap(4);
      });

      section('Eligibility self-attest');
      row('Lead applicant 21+', a.elig_age);
      row('Serves U.S. adults 21+', a.elig_audience);
      row('Early / pilot / scaling', a.elig_phase);
      row('Not lobbying / partisan', a.elig_scope);
      row('No COI with partners', a.elig_coi);
      row('Registered 501(c)(3)', a.elig_nonprofit);

      if (review) {
        section('Internal review - status');
        row('Status', STATUS_WORD[a.status] || a.status);
        if (a.judge_notes) row('Note for judges', a.judge_notes);

        var ai = a.ai_screening_reasons || {};
        section('Internal review - AI eligibility screening');
        if (a.ai_screening_result) {
          row('Verdict', a.ai_screening_result);
          row('Summary', ai.summary);
          row('Eligibility', ai.eligibility);
          row('Quality', ai.quality);
          bullets('Reasons', ai.eligibility_reasons);
          bullets('Notes', ai.quality_notes);
          row('Screened', fmtDate(a.ai_screening_at, true));
        } else {
          text('Not screened yet.', { size: 10, font: italic, color: MUTED });
        }

        var pa = a.prescore_ai, ps = a.prescore_admin;
        if (pa || ps) {
          section('Internal review - pre-score');
          row('Pre-score', num(a.prescore_total) + ' / 100 (' + (ps ? 'staff scores' : 'AI suggestion') + ')');
          DIMS.forEach(function (d) {
            var parts = [];
            if (pa && pa.dims && pa.dims[d.key] != null) parts.push('AI ' + num(pa.dims[d.key]));
            if (ps && ps.dims && ps.dims[d.key] != null) parts.push('Staff ' + num(ps.dims[d.key]));
            var why = pa && pa.rationale && pa.rationale[d.key];
            row(d.name + ' (' + d.weight + '%)', parts.join('   ') + (why ? '\n' + why : ''));
          });
          if (pa && ps) row('AI total', num(pa.total) + ' / 100');
          bullets('Strengths', pa && pa.strengths);
          bullets('Concerns', pa && pa.concerns);
          bullets('Claims to check', pa && pa.verify);
          if (ps && ps.note) row('Staff note', ps.note);
        }

        var ec = a.ein_check;
        if (ec && ec.result) {
          section('Internal review - IRS check of the EIN');
          row('IRS result', (IRS_WORD[ec.result] || ec.result) + (ec.checked_at ? ' (IRS lists as of ' + ec.checked_at + ')' : ''));
          if (ec.irs_name) row('IRS name', ec.irs_name + (ec.name_match && ec.name_match !== 'match' ? '  (' + (ec.name_match === 'different' ? 'different from' : 'close to') + ' the name on the application)' : ''));
          if (ec.irs_city || ec.irs_state) row('IRS location', [ec.irs_city, ec.irs_state].filter(Boolean).join(', '));
          if (ec.ruling) row('Ruling date', String(ec.ruling).slice(4) + '/' + String(ec.ruling).slice(0, 4));
          if (ec.revoked_on) row(ec.result === 'revoked' ? 'Revoked on' : 'Earlier revocation', ec.revoked_on);
        }

        var ver = a.verification;
        if (ver || (a.verification_status && a.verification_status !== 'unverified')) {
          section('Internal review - verification');
          row('Verification', (VERIFY_WORD[a.verification_status] || a.verification_status) +
            (a.verified_at ? ' on ' + fmtDate(a.verified_at) : ''));
          VERIFY_CHECKS.forEach(function (c) {
            var v = ver && ver.checks ? ver.checks[c[0]] : null;
            row(c[1], CHECK_WORD[v] || 'Not checked');
          });
          if (ver && ver.guidestar) row('GuideStar profile', GUIDESTAR_WORD[ver.guidestar] || ver.guidestar);
          if (ver && ver.notes) row('Notes', ver.notes);
        }

        var sc = a.scoring;
        if (sc && (sc.n_submitted || sc.n_in_progress || sc.n_recused)) {
          section('Internal review - judges\' scores');
          row('Scores', sc.n_submitted + ' submitted' + (sc.n_in_progress ? ', ' + sc.n_in_progress + ' in progress' : '') +
            (sc.n_recused ? ', ' + sc.n_recused + ' recused' : ''));
          if (sc.n_submitted) {
            row('Mean total', num(sc.mean) + ' / 100');
            row('Median total', num(sc.median) + ' / 100');
            if (sc.n_submitted > 1) row('Spread (std dev)', num(sc.stddev));
            DIMS.forEach(function (d) {
              var st = sc.per_dim && sc.per_dim[d.col];
              if (st) row(d.name, num(st.mean) + ' / 10');
            });
          }
        }
      }

      // ----- Footer on every page of this application -----
      var full = clean(a.proj_title || 'Untitled application'), footTitle = full;
      while (footTitle.length > 4 && font.widthOfTextAtSize(footTitle, 8) > CONTENT_W - 230) footTitle = footTitle.slice(0, -2);
      if (footTitle !== full) footTitle += '...';
      pages.forEach(function (p, i) {
        p.drawLine({ start: { x: M, y: M + 6 }, end: { x: PAGE_W - M, y: M + 6 }, thickness: 0.5, color: RULE });
        p.drawText(footTitle, { x: M, y: M - 6, size: 8, font: font, color: MUTED });
        var right = clean('Confidential  |  ' + generated + '  |  Page ' + (i + 1) + ' of ' + pages.length);
        p.drawText(right, { x: PAGE_W - M - font.widthOfTextAtSize(right, 8), y: M - 6, size: 8, font: font, color: MUTED });
      });
    }
  }

  // ----- Uploaded files, appended to a PDF -----
  // Returns appendAttachments(app) for one pdf-lib document. It adds an index
  // page listing every file and what happened to it, then the files
  // themselves: PDFs page for page, images one to a page. One unreadable file
  // never stops the export. forJudge: the copy is for a judge, so the index
  // leaves out the organization name and the staff-only wording.
  function attacher(L, doc, font, bold, italic, clean, forJudge) {
    var rgb = L.rgb;
    var BLUE = rgb(0.106, 0.271, 0.608), MAROON = rgb(0.549, 0.114, 0.251);
    var INK = rgb(0, 0, 0), MUTED = rgb(0.38, 0.38, 0.38), RULE = rgb(0.82, 0.82, 0.82);
    var TAIL = forJudge ? '' : ' Download it from the dashboard.';
    return appendAttachments;

    async function appendAttachments(a) {
      var files;
      try {
        var res = await fetch('/.netlify/functions/admin-attachments?id=' + encodeURIComponent(a.id), { credentials: 'include' });
        if (!res.ok) throw new Error('status ' + res.status);
        files = (await res.json()).attachments || [];
      } catch (err) {
        console.error('PDF export: attachment list failed for', a.id, err);
        indexPage(a, [{ name: 'The list of attachments could not be loaded.', note: forJudge ? 'They could not be added to this copy.' : 'Open the application in the dashboard to see its files.', bad: true }]);
        return;
      }
      if (!files.length) return;

      var index = doc.addPage([PAGE_W, PAGE_H]);
      var lines = [];
      for (var i = 0; i < files.length; i++) {
        var f = files[i], name = f.filename || 'untitled', entry = { name: name };
        lines.push(entry);
        if (!f.download_url) { entry.note = 'Not included: the file is missing from storage.'; entry.bad = true; continue; }
        if (Number(f.size_bytes) > MAX_ATTACH_BYTES) { entry.note = 'Not included: larger than 25 MB.' + TAIL; entry.bad = true; continue; }
        try {
          var r = await fetch(f.view_url || f.download_url);
          if (!r.ok) throw new Error('status ' + r.status);
          var bytes = new Uint8Array(await r.arrayBuffer());
          var kind = sniff(bytes);
          if (kind === 'pdf') {
            var src = await L.PDFDocument.load(bytes);
            var copied = await doc.copyPages(src, src.getPageIndices());
            copied.forEach(function (pg) { doc.addPage(pg); });
            entry.note = 'Included: ' + copied.length + (copied.length === 1 ? ' page' : ' pages') + '.';
          } else if (kind === 'png' || kind === 'jpg') {
            var img = kind === 'png' ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
            imagePage(img, name);
            entry.note = 'Included: image, 1 page.';
          } else {
            entry.note = 'Not included: ' + (/^video\//.test(f.mime_type || '') ? 'video' : 'this file type') + ' cannot go in a PDF.' + TAIL;
            entry.bad = true;
          }
        } catch (err) {
          console.error('PDF export: attachment failed', name, err);
          entry.note = /encrypt/i.test(String(err && err.message))
            ? 'Not included: the PDF is password-protected.' + TAIL
            : 'Not included: the file could not be read.' + TAIL;
          entry.bad = true;
        }
      }
      indexPage(a, lines, index);
    }
    function sniff(b) {
      if (b.length > 4 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46) return 'pdf';
      if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4E && b[3] === 0x47) return 'png';
      if (b.length > 3 && b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF) return 'jpg';
      return '';
    }
    function fitText(str, f, size, maxW) {
      var t = clean(str);
      if (f.widthOfTextAtSize(t, size) <= maxW) return t;
      while (t.length > 4 && f.widthOfTextAtSize(t + '...', size) > maxW) t = t.slice(0, -2);
      return t + '...';
    }
    function imagePage(img, name) {
      var pg = doc.addPage([PAGE_W, PAGE_H]);
      pg.drawText(fitText('Attachment: ' + name, bold, 9, CONTENT_W), { x: M, y: PAGE_H - M - 4, size: 9, font: bold, color: MUTED });
      var boxW = CONTENT_W, boxH = PAGE_H - 2 * M - 24;
      var scale = Math.min(boxW / img.width, boxH / img.height, 1);
      var w = img.width * scale, h = img.height * scale;
      pg.drawImage(img, { x: M + (boxW - w) / 2, y: M + (boxH - h), width: w, height: h });
    }
    function indexPage(a, lines, pg) {
      pg = pg || doc.addPage([PAGE_W, PAGE_H]);
      pg.drawRectangle({ x: 0, y: PAGE_H - 30, width: PAGE_W, height: 30, color: BLUE });
      pg.drawText('AMERICA250 COMMUNITY FUTURES CHALLENGE', { x: M, y: PAGE_H - 19.5, size: 8.5, font: bold, color: rgb(1, 1, 1) });
      var tag = forJudge ? 'APPLICANT HANDOUTS' : 'ATTACHMENTS';
      pg.drawText(tag, { x: PAGE_W - M - bold.widthOfTextAtSize(tag, 8.5), y: PAGE_H - 19.5, size: 8.5, font: bold, color: rgb(0.949, 0.831, 0.169) });
      var y = PAGE_H - 30 - 34;
      wrap(clean(a.proj_title || 'Untitled application'), bold, 15, CONTENT_W).slice(0, 3).forEach(function (line) {
        pg.drawText(line, { x: M, y: y, size: 15, font: bold, color: BLUE }); y -= 20;
      });
      if (a.org_name && !forJudge) { pg.drawText(fitText(a.org_name, font, 10, CONTENT_W), { x: M, y: y, size: 10, font: font, color: MUTED }); y -= 14; }
      y -= 6;
      wrap(clean((forJudge ? 'Supporting files the applicant uploaded with this application. They are provided as background and may name the applicant. ' : 'Files the applicant uploaded with this application. ') + 'Those marked as included follow this page, in this order.'), font, 9.5, CONTENT_W).forEach(function (line) {
        pg.drawText(line, { x: M, y: y, size: 9.5, font: font, color: INK }); y -= 13;
      });
      y -= 8;
      for (var i = 0; i < lines.length; i++) {
        if (y < M + 40) {
          pg.drawText(clean('... and ' + (lines.length - i) + ' more.' + (forJudge ? '' : ' See the dashboard for the full list.')), { x: M, y: y, size: 9, font: italic, color: MUTED });
          break;
        }
        pg.drawLine({ start: { x: M, y: y + 6 }, end: { x: PAGE_W - M, y: y + 6 }, thickness: 0.5, color: RULE });
        y -= 10;
        pg.drawText(fitText((i + 1) + '.  ' + lines[i].name, bold, 10, CONTENT_W), { x: M, y: y, size: 10, font: bold, color: INK });
        y -= 13;
        pg.drawText(fitText(lines[i].note || '', font, 9, CONTENT_W - 16), { x: M + 16, y: y, size: 9, font: font, color: lines[i].bad ? MAROON : MUTED });
        y -= 14;
      }
    }
  }

  // ----- Judge copies: one PDF per application, zipped -----
  // Each file is the judge portal's own score sheet (the application without
  // applicant or organization details, then the fillable score sheet, built by
  // /judge/pdf.js) followed by the applicant's uploaded files. The uploads
  // usually name the organization, so these copies are not blind.
  var judgeLibPromise = null;
  function loadJudgePdf() {
    if (window.CFCJudgePdf) return Promise.resolve(window.CFCJudgePdf);
    if (!judgeLibPromise) {
      judgeLibPromise = new Promise(function (resolve, reject) {
        var s = document.createElement('script');
        s.src = '/judge/pdf.js?v=4';
        s.onload = function () { window.CFCJudgePdf ? resolve(window.CFCJudgePdf) : reject(new Error('The score sheet builder did not load.')); };
        s.onerror = function () { judgeLibPromise = null; reject(new Error('Could not load the score sheet builder.')); };
        document.head.appendChild(s);
      });
    }
    return judgeLibPromise;
  }
  function fileSafe(s) {
    return String(s || 'Application').replace(/[^A-Za-z0-9 &'-]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 70) || 'Application';
  }
  // Returns [{ name, bytes }], oldest application first (the judges' queue order).
  async function buildJudgeCopies(apps, onProgress) {
    var L = await loadLib();
    var J = await loadJudgePdf();
    var list = apps.slice().sort(function (x, y) {
      return String(x.created_at || '').localeCompare(String(y.created_at || '')) || String(x.id).localeCompare(String(y.id));
    });
    var files = [];
    for (var i = 0; i < list.length; i++) {
      var a = list[i];
      var sheet = await J.build([a], {}, '');
      var doc = await L.PDFDocument.load(sheet);
      var font = await doc.embedFont(L.StandardFonts.Helvetica);
      var bold = await doc.embedFont(L.StandardFonts.HelveticaBold);
      var italic = await doc.embedFont(L.StandardFonts.HelveticaOblique);
      await attacher(L, doc, font, bold, italic, makeSanitizer(font), true)(a);
      // Keep the score boxes exactly as the judge portal made them.
      var bytes = await doc.save({ updateFieldAppearances: false });
      files.push({ name: String(i + 1).padStart(2, '0') + ' - ' + fileSafe(a.proj_title) + '.pdf', bytes: bytes });
      if (onProgress) onProgress(i + 1, list.length);
      await new Promise(function (r) { setTimeout(r, 0); });
    }
    return files;
  }

  // Minimal ZIP writer (stored, no compression: PDFs are already compressed).
  var CRC_TABLE = null;
  function crc32(bytes) {
    if (!CRC_TABLE) {
      CRC_TABLE = new Uint32Array(256);
      for (var n = 0; n < 256; n++) {
        var c = n;
        for (var k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
        CRC_TABLE[n] = c >>> 0;
      }
    }
    var crc = 0xFFFFFFFF;
    for (var i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }
  function zipStore(files) {
    var enc = new TextEncoder(), parts = [], central = [], offset = 0;
    var now = new Date();
    var dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
    var dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
    files.forEach(function (f) {
      var name = enc.encode(f.name), crc = crc32(f.bytes), size = f.bytes.length;
      var local = new DataView(new ArrayBuffer(30));
      local.setUint32(0, 0x04034b50, true); local.setUint16(4, 20, true); local.setUint16(6, 0x0800, true);
      local.setUint16(8, 0, true); local.setUint16(10, dosTime, true); local.setUint16(12, dosDate, true);
      local.setUint32(14, crc, true); local.setUint32(18, size, true); local.setUint32(22, size, true);
      local.setUint16(26, name.length, true); local.setUint16(28, 0, true);
      parts.push(new Uint8Array(local.buffer), name, f.bytes);
      var cen = new DataView(new ArrayBuffer(46));
      cen.setUint32(0, 0x02014b50, true); cen.setUint16(4, 20, true); cen.setUint16(6, 20, true); cen.setUint16(8, 0x0800, true);
      cen.setUint16(10, 0, true); cen.setUint16(12, dosTime, true); cen.setUint16(14, dosDate, true);
      cen.setUint32(16, crc, true); cen.setUint32(20, size, true); cen.setUint32(24, size, true);
      cen.setUint16(28, name.length, true); cen.setUint32(42, offset, true);
      central.push(new Uint8Array(cen.buffer), name);
      offset += 30 + name.length + size;
    });
    var centralSize = central.reduce(function (n, p) { return n + p.length; }, 0);
    var end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
    end.setUint32(12, centralSize, true); end.setUint32(16, offset, true);
    return new Blob(parts.concat(central, [new Uint8Array(end.buffer)]), { type: 'application/zip' });
  }

  var MAX_ATTACH_BYTES = 25 * 1024 * 1024;

  function saveFile(bytes, filename) {
    var blob = bytes instanceof Blob ? bytes : new Blob([bytes], { type: 'application/pdf' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 30000);
  }

  window.CFCAdminPdf = {
    build: build,
    // Resolves once the download has been handed to the browser.
    download: async function (apps, opts, onProgress) {
      var bytes = await build(apps, opts, onProgress);
      var blind = opts && opts.identity === false ? '-blind' : '';
      var stamp = new Date().toISOString().slice(0, 10);
      saveFile(bytes, apps.length === 1
        ? 'CFC-application-' + slug(apps[0].proj_title) + blind + '.pdf'
        : 'CFC-applications-' + apps.length + blind + '-' + stamp + '.pdf');
    },
    buildJudgeCopies: buildJudgeCopies,
    // One file for a single application, otherwise a zip of one PDF each.
    downloadJudgeCopies: async function (apps, onProgress) {
      var files = await buildJudgeCopies(apps, onProgress);
      if (files.length === 1) { saveFile(files[0].bytes, 'CFC-judge-copy-' + slug(apps[0].proj_title) + '.pdf'); return; }
      saveFile(zipStore(files), 'CFC-judge-copies-' + files.length + '-' + new Date().toISOString().slice(0, 10) + '.zip');
    },
  };
})();
