/* Hush Media Creations — client picks page.
   Network: loads local project files; on Submit, POSTs the picks to the hush-picks Worker (saved) and FormSubmit (emailed to Hush Media Creations). */
(function () {
  'use strict';
  // ==== FORMSUBMIT SETTINGS ============================================
  // Picks are emailed to Hush Media Creations by FormSubmit (formsubmit.co).
  // FORM_TARGET starts as the inbox address; after the form is activated,
  // replace it with FormSubmit's random alias so the address isn't in the code.
  // Set FORM_TARGET to '' to disable sending (Submit then only shows thanks locally).
  var FORM_TARGET = 'aae697c61d8971216e3ef477e0b2a4cf'; // FormSubmit alias for the Hush picks inbox
  var FORM_ENDPOINT = 'https://formsubmit.co/ajax/' + FORM_TARGET;
  // Copy of every REAL (non-test) submission for Hush Media Creations' picks bot,
  // so new picks are noticed instantly. Test-mode submissions never get the copy.
  var FORM_CC = 'hushmediacreations+picks@mail.grokbot.com';
  // Every submission is first saved by the hush-picks Cloudflare Worker (durable copy the
  // picks bot reads directly). Then the email goes out (Worker relay, else straight from
  // here). If the Worker is down we still email directly, so nothing is ever lost.
  var PICKS_WORKER = 'https://hush-picks.hushgazer.workers.dev/picks';
  // =====================================================================

  var app = document.getElementById('app');
  var root = app.getAttribute('data-root') || './';
  var slug = app.getAttribute('data-slug') || new URLSearchParams(location.search).get('p') || '';
  var picks = [];      // picks[i] = sorted array of option numbers (1-based); [] = none
  var lineupOrder = []; // fixed-length pack slots: [{c,o}|null, ...] length = packSize
  var packSize = 8;    // from project.json packSize/slots (default 8); parts.peds.slots wins
  // ==== PARTS (optional, per project) ==================================
  // project.json "parts": {"peds": {"slots": 7}, "statue": {"slots": 1}}
  // Collages carry "part": "peds" | "statue" (default "peds"). With "parts" set,
  // the ped pick limit is HARD (no more than peds.slots picks). A "statue" part adds
  // Peds / Statue tabs at the top and its own statue slot(s) in the bar. Submit never
  // blocks: if something is missing, a friendly confirm offers Pick now or Send anyway
  // (empty slots go out as remake / not picked). No "parts" -> same confirm for empty pack slots.
  var parts = null;       // null = legacy project
  var statueSlots = 0;    // 0 = no statue part
  var statueOrder = [];   // [{c,o}|null] x statueSlots
  var view = 'peds';      // current tab when the project has a statue part
  function hasStatue() { return !!parts && statueSlots > 0; }
  function partOf(i) { var c = collages[i]; return hasStatue() && c && c.part === 'statue' ? 'statue' : 'peds'; }
  // ==== BATCHES (optional, per project) ================================
  // project.json "batches": [{"id": 2, "title": "Batch 2", "note": "…"},
  //                          {"id": 1, "title": "Batch 1 (earlier designs)", "collapsed": true}]
  // Collages carry "batch": <id>. Batches show in that order (one group per part), each with
  // its title + optional note; "collapsed": true hides the group behind a toggle (still openable).
  // No "batches" -> page order and look exactly as before.
  var batchDefs = [];
  function batchOf(c) {
    if (!batchDefs.length || !c || c.batch == null) return null;
    return batchDefs.filter(function (b) { return String(b.id) === String(c.batch); })[0] || null;
  }
  function statueCount() { var n = 0; collages.forEach(function (c, i) { if (partOf(i) === 'statue') n++; }); return n; }
  var collages = [];   // config
  var imgs = [];       // PNG Image() used for crop math / lineup / payload (masters)
  var project = null;
  // ==== TEST MODE (for Hush only) =====================================
  // Open any project page with ?test=1 to turn it on for this browser tab
  // (remembered in sessionStorage; ?test=0 turns it off). Test mode shows an
  // orange banner, prefixes the email subject with "[TEST] " and sets
  // "test": true in the payload so the picks-watcher skips it. Without the
  // parameter the page looks exactly like the client version.
  var TEST = false;
  try {
    var tq = new URLSearchParams(location.search).get('test');
    if (tq === '1') sessionStorage.setItem('hush-test', '1');
    else if (tq === '0') sessionStorage.removeItem('hush-test');
    TEST = sessionStorage.getItem('hush-test') === '1';
  } catch (e) { TEST = new URLSearchParams(location.search).get('test') === '1'; }
  // ==== PERSONAL CLIENT LINKS ==========================================
  // If project.json has "clients": [{"name", "keyHash"}], the page only enables
  // picking for a visitor whose link carries ?c=<token> with
  // SHA-256(token) == keyHash. The raw token is never stored in published files.
  // No "clients" array -> fallback: a required "Your name" field.
  var client = null;   // {name, tag} after a successful match
  var mode = 'name';   // 'name' (no clients list) | 'client' (matched) | 'locked' (no/bad link)
  // Hush signed in + test mode on (admin bar toggle): preview the page AS a client.
  var ADMIN = !!(window.HushAdmin && window.HushAdmin.active);
  if (ADMIN && window.HushAdmin.test) TEST = true;
  var PREVIEW = ADMIN && TEST;   // admin preview: Submit sends nothing
  var storeKey = (TEST ? 'hush-picks-test:' : 'hush-picks:') + slug;

  function sha256Hex(text) {
    return crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)).then(function (buf) {
      return Array.prototype.map.call(new Uint8Array(buf), function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
    });
  }

  function resolveClient(p) {
    if (!Array.isArray(p.clients) || !p.clients.length) return Promise.resolve('name');
    if (PREVIEW) {   // "View as" from the test banner (assets/admin.js)
      var as = window.HushAdmin.viewAs(peopleOf(p));
      var pm = p.clients.filter(function (c) { return c && typeof c.keyHash === 'string' && c.name === as; })[0];
      if (!pm) return Promise.resolve('locked');   // "Hush": admin view (view only)
      client = { name: String(pm.name), tag: pm.keyHash.toLowerCase().slice(0, 8), role: pm.role === 'decider' || pm.role === 'advisor' ? pm.role : 'client' };
      storeKey += ':' + client.tag;
      return Promise.resolve('client');
    }
    var tok = new URLSearchParams(location.search).get('c') || '';
    // Shared project link (no ?c=): the person picked in the "Who are you?" gate (assets/who.js).
    function bySession() {
      var who = (window.HushWho && window.HushWho.name) || '';
      var m = p.clients.filter(function (c) { return c && typeof c.keyHash === 'string' && c.name === who; })[0];
      if (!m) return 'locked';
      var h = m.keyHash.toLowerCase();
      client = { name: String(m.name), tag: h.slice(0, 8), role: m.role === 'decider' || m.role === 'advisor' ? m.role : 'client' };
      storeKey += ':' + client.tag;
      return 'client';
    }
    if (!/^[A-Za-z0-9_-]{6,80}$/.test(tok) || !(window.crypto && crypto.subtle)) return Promise.resolve(bySession());
    return sha256Hex(tok).then(function (h) {
      var m = p.clients.filter(function (c) { return c && typeof c.keyHash === 'string' && c.keyHash.toLowerCase() === h; })[0];
      if (!m) return bySession();
      client = { name: String(m.name || 'Client'), tag: h.slice(0, 8), role: m.role === 'decider' || m.role === 'advisor' ? m.role : 'client' };
      storeKey += ':' + client.tag;   // two clients on one device never mix
      return 'client';
    }, function () { return 'locked'; });
  }

  function peopleOf(p) {
    var lab = { decider: 'Decision maker', advisor: 'Advisor' };
    return (Array.isArray(p.clients) ? p.clients : []).filter(function (c) { return c && c.name; })
      .map(function (c) { return { name: String(c.name), role: lab[c.role] || 'Client' }; });
  }

  function el(tag, attrs, text) {
    var e = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) { e.setAttribute(k, attrs[k]); });
    if (text != null) e.textContent = text;
    return e;
  }

  // Column boundaries as fractions 0..1 (length N+1). Custom via "columns".
  function bounds(c) {
    var n = c.options;
    if (Array.isArray(c.columns) && c.columns.length === n + 1) {
      var max = c.columns[n];
      return c.columns.map(function (v) { return v / max; }); // accepts px or fractions
    }
    var b = [];
    for (var i = 0; i <= n; i++) b.push(i / n);
    return b;
  }

  // Full-quality masters of collapsed batches load only when a crop is first needed.
  function ensureMaster(i) { var img = imgs[i]; if (img && !img.getAttribute('src') && img._src) img.src = img._src; return img; }
  function cropCanvas(i, opt, maxH) {
    var img = ensureMaster(i), b = bounds(collages[i]);
    var cv = el('canvas', { role: 'img', 'aria-label': 'Collage ' + (i + 1) + ', option ' + opt });
    if (!img || !img.naturalWidth) return cv;
    var sy = cropTopOf(i), sx = b[opt - 1] * img.naturalWidth, sw = (b[opt] - b[opt - 1]) * img.naturalWidth, sh = img.naturalHeight - sy;
    var scale = Math.min(1, (maxH * (window.devicePixelRatio || 1)) / sh);
    cv.width = Math.round(sw * scale); cv.height = Math.round(sh * scale);
    var ctx = cv.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, cv.width, cv.height);
    return cv;
  }

  function save() {
    try {
      localStorage.setItem(storeKey, JSON.stringify({ picks: picks, lineup: lineupOrder, packSize: packSize, statue: hasStatue() ? statueOrder : undefined, files: collageFiles(), savedAt: new Date().toISOString() }));
      if (isAdvisor() || finalNoteOn) localStorage.setItem(storeKey + ':notes', JSON.stringify({ notes: notes, overall: document.getElementById('overall').value, files: collageFiles() }));
    } catch (e) {}
  }
  function normalizeSlot(v) {
    if (Array.isArray(v)) {
      return v.map(Number).filter(function (n) { return n >= 1 && n === (n | 0); })
        .filter(function (n, i, a) { return a.indexOf(n) === i; }).sort(function (a, b) { return a - b; });
    }
    if (typeof v === 'number' && v >= 1) return [v];
    return [];
  }
  function lineupKey(e) { return e && e.c != null ? (e.c + ':' + e.o) : ''; }
  function emptySlots(n) {
    var a = []; n = n == null ? packSize : n; for (var i = 0; i < n; i++) a.push(null); return a;
  }
  function emptyIn(order) { for (var i = 0; i < order.length; i++) if (!order[i]) return i; return -1; }
  function statueFilled() { var n = 0; statueOrder.forEach(function (e) { if (e) n++; }); return n; }
  // Statue slots: saved entries first (if still valid statue picks), then any missing statue picks.
  function normalizeStatue(raw) {
    var out = emptySlots(statueSlots);
    if (!statueSlots) return out;
    function ok(c, o) { return c >= 0 && c < collages.length && partOf(c) === 'statue' && (picks[c] || []).indexOf(o) >= 0; }
    function placed(c, o) { return out.some(function (x) { return x && x.c === c && x.o === o; }); }
    (Array.isArray(raw) ? raw : []).forEach(function (e, j) {
      if (j >= statueSlots || !e) return;
      var c = Number(e.c), o = Number(e.o);
      if (ok(c, o) && !placed(c, o)) out[j] = { c: c, o: o };
    });
    picks.forEach(function (sel, c) {
      (sel || []).forEach(function (o) {
        if (ok(c, o) && !placed(c, o)) { var k = out.indexOf(null); if (k >= 0) out[k] = { c: c, o: o }; }
      });
    });
    return out;
  }
  // Parts projects: a pick that has no slot (e.g. an old draft from a bigger pack) is dropped,
  // so the hard limit always holds.
  function prunePicks() {
    if (!parts) return;
    picks = picks.map(function (sel, c) {
      var order = partOf(c) === 'statue' ? statueOrder : lineupOrder;
      return (sel || []).filter(function (o) { return order.some(function (e) { return e && e.c === c && e.o === o; }); });
    });
  }
  function firstEmptySlot() {
    for (var i = 0; i < lineupOrder.length; i++) if (!lineupOrder[i]) return i;
    return -1;
  }
  function filledCount() {
    var n = 0; lineupOrder.forEach(function (e) { if (e) n++; }); return n;
  }
  function clearCharacterFromSlots(c, o) {
    var changed = false;
    lineupOrder = lineupOrder.map(function (e) {
      if (e && e.c === c && e.o === o) { changed = true; return null; }
      return e;
    });
    return changed;
  }
  function rebuildLineupFromPicks() {
    // Migrate dense picks → fill first pack slots in collage order; pad with nulls.
    var out = emptySlots(), i = 0;
    picks.forEach(function (sel, ci) {
      if (partOf(ci) !== 'peds') return;
      (sel || []).forEach(function (o) {
        if (i < packSize) out[i++] = { c: ci, o: o };
      });
    });
    return out;
  }
  function normalizeLineup(raw) {
    // Accept dense legacy arrays or fixed-length (with nulls). Pad / trim to packSize.
    var out = emptySlots();
    if (!Array.isArray(raw)) return rebuildLineupFromPicks();
    var dense = [], seen = {};
    raw.forEach(function (e) {
      if (e == null) { dense.push(null); return; }
      var c = Number(e.c), o = Number(e.o);
      if (!(c >= 0 && c < collages.length && o >= 1)) return;
      if ((picks[c] || []).indexOf(o) < 0 || partOf(c) !== 'peds') return;
      var k = c + ':' + o;
      if (seen[k]) return;
      seen[k] = 1; dense.push({ c: c, o: o });
    });
    // If saved array was already fixed-length with holes, keep hole positions.
    var hasNull = raw.some(function (e) { return e == null; });
    var hasLen = raw.length === packSize;
    if (hasNull || hasLen) {
      var j = 0;
      raw.forEach(function (e) {
        if (j >= packSize) return;
        if (e == null) { out[j++] = null; return; }
        var c = Number(e.c), o = Number(e.o);
        var k = c + ':' + o;
        if (seen[k] && (picks[c] || []).indexOf(o) >= 0) {
          // only place once
          if (!out.some(function (x) { return x && x.c === c && x.o === o; }))
            out[j] = { c: c, o: o };
        }
        j++;
      });
      // Append any picks missing from saved slots into first empties
      picks.forEach(function (sel, i) {
        if (partOf(i) !== 'peds') return;
        (sel || []).forEach(function (o) {
          var placed = out.some(function (e) { return e && e.c === i && e.o === o; });
          if (!placed) {
            var slot = out.indexOf(null);
            if (slot >= 0) out[slot] = { c: i, o: o };
          }
        });
      });
      return out;
    }
    // Dense legacy: place in order into first slots
    dense.forEach(function (e, i) { if (i < packSize && e) out[i] = e; });
    return out;
  }
  function flashBarHint(msg) {
    var h = document.getElementById('bar-hint');
    if (!h) return;
    var prev = h.textContent;
    h.textContent = msg;
    h.classList.add('is-flash');
    clearTimeout(flashBarHint._t);
    flashBarHint._t = setTimeout(function () {
      h.textContent = prev || 'Feel free to move things around';
      h.classList.remove('is-flash');
    }, 1800);
  }
  // Drafts are stored by page position; "files" records which collage file sat at
  // each position so a re-order/delete re-maps picks to the same image instead of
  // silently shifting them. Drafts saved before this existed use project.legacyOrder.
  function collageFiles() { return collages.map(function (c) { return c.file; }); }
  function remapIndex(savedFiles) {
    var old = Array.isArray(savedFiles) ? savedFiles : (Array.isArray(project.legacyOrder) ? project.legacyOrder : null);
    if (!old) return null;
    var cur = collageFiles();
    return old.map(function (f) { return cur.indexOf(String(f).split('/').pop()); });
  }
  function remapArray(arr, map) {
    if (!map || !Array.isArray(arr)) return arr;
    var out = collages.map(function () { return undefined; });
    arr.forEach(function (v, i) { var j = i < map.length ? map[i] : -1; if (j >= 0) out[j] = v; });
    return out.map(function (v) { return v === undefined ? [] : v; });
  }
  function remapLineup(line, map) {
    if (!map || !Array.isArray(line)) return line;
    return line.map(function (e) {
      if (e == null) return null;
      var j = Number(e.c) < map.length ? map[Number(e.c)] : -1;
      return j >= 0 ? { c: j, o: e.o } : null;
    });
  }
  function load() {
    try {
      var raw = JSON.parse(localStorage.getItem(storeKey));
      if (raw && !Array.isArray(raw) && Array.isArray(raw.picks)) {
        var map = remapIndex(raw.files);
        if (map) { raw.picks = remapArray(raw.picks, map); raw.lineup = remapLineup(raw.lineup, map); raw.statue = remapLineup(raw.statue, map); var resave = true; }
      }
      if (Array.isArray(raw) && raw.length === collages.length) {
        // legacy: picks-only array
        picks = raw.map(normalizeSlot);
        lineupOrder = rebuildLineupFromPicks();
      } else if (raw && Array.isArray(raw.picks)) {
        picks = raw.picks.map(normalizeSlot);
        while (picks.length < collages.length) picks.push([]);
        picks = picks.slice(0, collages.length);
        lineupOrder = normalizeLineup(raw.lineup);
        statueOrder = normalizeStatue(raw.statue);
      }
      if (parts) { statueOrder = normalizeStatue(statueOrder); prunePicks(); }
    } catch (e) {}
    if (isAdvisor() || finalNoteOn) {
      try {
        var nt = JSON.parse(localStorage.getItem(storeKey + ':notes'));
        if (nt && Array.isArray(nt.notes) && isAdvisor()) notes = (remapIndex(nt.files) ? remapArray(nt.notes, remapIndex(nt.files)).map(function (v) { return Array.isArray(v) ? '' : v; }) : nt.notes).slice(0, collages.length);
        if (nt && typeof nt.overall === 'string') document.getElementById('overall').value = nt.overall;
      } catch (e) {}
    }
    if (resave) save();   // re-stamp with current file order
  }

  function fmtOpts(arr) {
    return (arr || []).map(function (n) { return '#' + n; }).join(' ');
  }
  function syncCollageUI(i) {
    var sel = picks[i] || [];
    var sec = document.getElementById('collage-' + (i + 1));
    sec.querySelectorAll('.opt').forEach(function (b) {
      var on = sel.indexOf(Number(b.getAttribute('data-opt'))) >= 0;
      b.classList.toggle('sel', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    sec.querySelectorAll('.nums span').forEach(function (s, k) { s.classList.toggle('sel', sel.indexOf(k + 1) >= 0); });
    var st = sec.querySelector('.status');
    st.textContent = sel.length ? ('Picked: ' + fmtOpts(sel) + ' · tap again to unpick') : pickPrompt();
    st.classList.toggle('done', sel.length > 0);
  }
  function pickPrompt() { return parts ? 'Not picked yet · tap to pick' : 'Not picked yet · tap to pick (as many as you want)'; }
  // Tiny non-blocking toast when the client SELECTs a character (not on deselect).
  var PICK_CHEERS = [
    { t: 'Awesome!', e: '\ud83d\udd25' },
    { t: 'Good pick!', e: '\u2728' },
    { t: 'Nice one!', e: '\ud83d\udc4f' },
    { t: 'Love it!', e: '\ud83d\udcaf' },
    { t: 'Fire!', e: '\ud83d\udd25' },
    { t: 'Yes!', e: '\ud83d\udcaa' },
    { t: 'Solid!', e: '\ud83d\ude0e' }
  ];
  function flashPickToast(originEl, msg, ms) {
    var prev = document.getElementById('hush-pick-toast');
    if (prev) prev.remove();
    var cheer = msg || PICK_CHEERS[Math.floor(Math.random() * PICK_CHEERS.length)];
    var toast = el('div', {
      id: 'hush-pick-toast', class: 'pick-toast' + (msg ? ' pick-toast-msg' : ''), role: 'status', 'aria-live': 'polite'
    });
    toast.appendChild(el('span', { class: 'pick-toast-emoji', 'aria-hidden': 'true' }, cheer.e));
    toast.appendChild(el('span', { class: 'pick-toast-text' }, cheer.t));
    document.body.appendChild(toast);
    // Prefer near the tapped option; fall back to upper-center chip.
    try {
      if (originEl && originEl.getBoundingClientRect) {
        var r = originEl.getBoundingClientRect();
        var tw = msg ? Math.min(340, window.innerWidth - 16) : 160, th = 44;
        var left = Math.round(r.left + r.width / 2 - tw / 2);
        var top = Math.round(r.top - th - 8);
        if (top < 8) top = Math.round(r.bottom + 8);
        left = Math.max(8, Math.min(left, window.innerWidth - tw - 8));
        toast.style.left = left + 'px';
        toast.style.top = top + 'px';
        toast.classList.add('is-anchored');
      }
    } catch (e) {}
    // Force reflow then animate in
    void toast.offsetWidth;
    toast.classList.add('in');
    setTimeout(function () {
      toast.classList.remove('in');
      toast.classList.add('out');
      setTimeout(function () { if (toast.parentNode) toast.parentNode.removeChild(toast); }, 220);
    }, ms || 820);
  }
  // Parts projects: friendly stop when the ped (or statue) slots are all used.
  function limitToast(originEl, statue) {
    var msg = statue
      ? { t: statueSlots === 1 ? 'You picked your statue! Tap \u00d7 on it to swap' : 'All ' + statueSlots + ' statues picked! Tap \u00d7 to swap', e: '\ud83d\uddff' }
      : { t: 'That\u2019s all ' + packSize + ' peds! Tap \u00d7 on one to swap', e: '\ud83d\ude4c' };
    flashPickToast(originEl, msg, 2200);
    flashBarHint(statue ? 'Statue slot full \u2014 tap \u00d7 to swap' : 'All ' + packSize + ' ped slots full \u2014 tap \u00d7 to swap');
  }

  // Multi-select: tap to pick (fills first empty pack slot), tap again to unpick
  // (clears that character from any slot). Pack slots keep fixed length / holes.
  function togglePick(i, opt, originEl) {
    var cur = (picks[i] || []).slice();
    var idx = cur.indexOf(opt), isStatue = partOf(i) === 'statue';
    if (idx >= 0) {
      cur.splice(idx, 1);
      if (isStatue) statueOrder = statueOrder.map(function (e) { return e && e.c === i && e.o === opt ? null : e; });
      else clearCharacterFromSlots(i, opt);
    } else {
      var order = isStatue ? statueOrder : lineupOrder;
      var slot = emptyIn(order);
      if (slot < 0 && parts) { limitToast(originEl || null, isStatue); return; }   // hard limit
      cur.push(opt);
      if (slot >= 0) {
        order[slot] = { c: i, o: opt };
      } else {
        // Pack full: keep collage pick, briefly hint — don't overwrite a slot.
        flashBarHint('Pack full — clear a slot (\u00d7) or drag to swap');
      }
      flashPickToast(originEl || null);
    }
    picks[i] = cur.sort(function (a, b) { return a - b; });
    save();
    syncCollageUI(i);
    renderSummary();
  }
  function setPick(i, opts) {   // restore from storage: opts = number | number[] | null
    picks[i] = normalizeSlot(opts);
    lineupOrder = normalizeLineup(lineupOrder);
    statueOrder = normalizeStatue(statueOrder);
    save();
    syncCollageUI(i);
  }
  function clearSlot(idx) {
    // X / Delete on a pack slot = unpick that character everywhere (slot + collage).
    // The slot becomes an empty hole (remake); other slots don't shift.
    if (idx < 0 || idx >= lineupOrder.length) return;
    var e = lineupOrder[idx];
    lineupOrder[idx] = null;
    if (e && picks[e.c]) {
      var still = lineupOrder.some(function (s) { return s && s.c === e.c && s.o === e.o; });
      if (!still) picks[e.c] = picks[e.c].filter(function (o) { return o !== e.o; });
      save();
      syncCollageUI(e.c);
    } else {
      save();
    }
    renderSummary();
  }

  function clearStatueSlot(idx) {
    var e = statueOrder[idx]; if (!e) return;
    statueOrder[idx] = null;
    if (picks[e.c]) picks[e.c] = picks[e.c].filter(function (o) { return o !== e.o; });
    save(); syncCollageUI(e.c); renderSummary();
  }

  // ==== DECIDER / ADVISOR =================================================
  // clients[].role: "decider" (makes the final picks) or "advisor" (gives an
  // opinion). Advisors get a note box per collage + an overall opinion box.
  // Their submitted opinion is added to project.json "opinions" by Hush
  // (tools/publish_opinion.py) and is then shown to deciders: a small
  // "<Name>'s pick" tag on the character and a "<Name>'s opinion" section
  // below the last collage.
  var notes = [];      // advisor: notes[i] = text
  // "Final note" box near Submit for every client (advisors: their overall opinion).
  // Per project: "finalNote": false turns it off for deciders/name clients.
  var finalNoteOn = false;
  function finalNoteText() { var t = document.getElementById('overall'); return t && (finalNoteOn || isAdvisor()) ? t.value.trim() : ''; }
  function isAdvisor() { return mode === 'client' && client.role === 'advisor'; }
  function opinionsFor() {
    if (mode !== 'client' || client.role !== 'decider' || !Array.isArray(project.opinions)) return [];
    return project.opinions.filter(function (o) { return o && Array.isArray(o.picks) && o.from; });
  }
  // Collage heading shown on the page. Auto labels ("Collage 7") follow the
  // collage's CURRENT position, so they stay right after a collage is deleted
  // (files keep their old numbers; emails/opinions always count by position).
  function collageLabel(c, i) {
    var l = c && c.label;
    if (!l || /^(collage|statue)\s*\d+$/i.test(String(l).trim())) {
      if (batchDefs.length) {   // batches: count within the same part + batch (Collage 1…, Statue 1…)
        var bt = batchOf(c), pt = partOf(i), q = 0;
        for (var m = 0; m <= i; m++) if (partOf(m) === pt && batchOf(collages[m]) === bt) q++;
        return (pt === 'statue' ? 'Statue ' : 'Collage ') + q;
      }
      if (partOf(i) === 'statue') {   // statue collages count on their own: Statue 1, Statue 2…
        var k = 0; for (var j = 0; j <= i; j++) if (partOf(j) === 'statue') k++;
        return 'Statue ' + k;
      }
      return 'Collage ' + (i + 1);
    }
    return l;
  }
  // Opinion entries carry "file" (stable even if collages are deleted/re-ordered)
  // and "collage" (1-based position when submitted, fallback for old data).
  function opinionIndex(e) {
    if (!e) return -1;
    if (e.file) {
      var f = String(e.file).split('/').pop();
      for (var i = 0; i < collages.length; i++) if (collages[i].file === f) return i;
      return -1;
    }
    var n = Number(e.collage) - 1;
    return n >= 0 && n < collages.length ? n : -1;
  }
  function opinionPick(o, i) {
    return o.picks.filter(function (p) { return p && opinionIndex(p) === i; })[0] || null;
  }
  function opinionOpts(op) {
    if (!op) return [];
    var o = op.option;
    if (Array.isArray(o)) return o.map(Number).filter(function (n) { return n >= 1; });
    if (typeof o === 'number' && o >= 1) return [o];
    return [];
  }
  // Advisor's pack in their exact slot order: [{c, o} | null] x packSize.
  // Older opinions without "lineup" fall back to picks in collage order.
  function opinionLineup(o) {
    var size = Number(o.packSize) || packSize, out = [];
    if (Array.isArray(o.lineup)) {
      o.lineup.forEach(function (e) {
        var i = opinionIndex(e), opt = e ? Number(e.option) : 0;
        out.push(i >= 0 && opt >= 1 && opt <= collages[i].options ? { c: i, o: opt } : (e ? { gone: true } : null));
      });
    } else {
      collages.forEach(function (c, i) {
        opinionOpts(opinionPick(o, i)).forEach(function (opt) { out.push({ c: i, o: opt }); });
      });
    }
    size = Math.max(size, out.length);
    while (out.length < size) out.push(null);
    return out;
  }
  // Statue slots of a submitted record ([] when it has none).
  function opinionStatue(o) {
    return (Array.isArray(o.statueLineup) ? o.statueLineup : []).map(function (e) {
      var i = opinionIndex(e), opt = e ? Number(e.option) : 0;
      return i >= 0 && opt >= 1 && opt <= collages[i].options ? { c: i, o: opt } : (e ? { gone: true } : null);
    });
  }
  // ==== FINAL LINEUP =======================================================
  // The picked characters side by side, cut from the full-quality collages at
  // native resolution (canvas pixels = source pixels, no downscaling). Optional
  // "cropTop" (px, per collage or per project) trims a header text strip.
  function cropTopOf(i) {
    var c = collages[i], t = c.cropTop != null ? c.cropTop : project.cropTop;
    t = Number(t) || 0;
    var img = imgs[i]; if (img && img.naturalHeight && t >= img.naturalHeight * 0.5) t = 0;
    return Math.max(0, Math.round(t));
  }
  function nativeCrop(i, opt) {  // full-resolution canvas of one character
    var img = ensureMaster(i); if (!img || !img.naturalWidth || !opt) return null;
    var bx = cropBox(i, opt);
    var cv = document.createElement('canvas'); cv.width = bx.w; cv.height = bx.h;
    cv.getContext('2d').drawImage(img, bx.x, bx.y, bx.w, bx.h, 0, 0, bx.w, bx.h);
    return cv;
  }
  // Final lineup lives in the sticky bottom bar (#bar-thumbs). Remove any legacy
  // mid-page #lineup section from older page copies.
  function removeLegacyLineup() {
    var sec = document.getElementById('lineup');
    if (sec) sec.remove();
  }
  function ensureBarHint() {
    if (document.getElementById('bar-hint')) return;
    var count = document.getElementById('bar-count');
    if (!count) return;
    var side = count.parentElement;
    if (!side || !side.classList.contains('bar-side')) {
      side = document.createElement('div');
      side.className = 'bar-side';
      var wrap = count.parentElement;
      var btn = wrap && wrap.querySelector('a.btn');
      wrap.insertBefore(side, count);
      side.appendChild(count);
      if (btn) side.appendChild(btn);
    }
    var hint = document.createElement('span');
    hint.id = 'bar-hint'; hint.className = 'bar-hint';
    hint.textContent = 'Feel free to move things around';
    side.insertBefore(hint, side.querySelector('a.btn'));
  }

  function mqPhone() { return window.matchMedia('(max-width: 600px)').matches; }
  function syncBarPad() {
    var bar = document.querySelector('.bar');
    if (!bar || bar.classList.contains('locked-bar') || bar.hidden) {
      document.documentElement.style.setProperty('--bar-h', '0px');
      return;
    }
    document.documentElement.style.setProperty('--bar-h', bar.offsetHeight + 'px');
  }
  function setupBarCompact() {
    var bar = document.querySelector('.bar');
    if (!bar || bar._compact) return;
    bar._compact = true;
    var wrap = bar.querySelector('.wrap') || bar;
    var btn = el('button', { type: 'button', class: 'bar-toggle', id: 'bar-toggle', 'aria-expanded': 'false', 'aria-controls': 'bar-thumbs', title: 'Show or hide pack slots' });
    btn.appendChild(el('span', { class: 'bar-toggle-ico', 'aria-hidden': 'true' }));
    wrap.insertBefore(btn, wrap.firstChild);
    function setOpen(open) {
      if (!mqPhone()) {
        bar.classList.remove('is-open');
        btn.setAttribute('aria-expanded', 'false');
        btn.setAttribute('aria-label', 'Show pack slots');
        syncBarPad();
        return;
      }
      bar.classList.toggle('is-open', !!open);
      btn.setAttribute('aria-expanded', open ? 'true' : 'false');
      btn.setAttribute('aria-label', open ? 'Hide pack slots' : 'Show pack slots');
      requestAnimationFrame(syncBarPad);
    }
    btn.addEventListener('click', function (ev) { ev.stopPropagation(); setOpen(!bar.classList.contains('is-open')); });
    window.addEventListener('resize', function () { setOpen(mqPhone() && bar.classList.contains('is-open')); });
    if (window.ResizeObserver) new ResizeObserver(syncBarPad).observe(bar);
    setOpen(false);
  }

  function renderBarPreview() {
    ensureBarHint();
    var bar = document.getElementById('bar-thumbs');
    if (!bar) return;
    bar.textContent = '';
    bar.setAttribute('role', 'list');
    bar.setAttribute('aria-label', 'Pack lineup of ' + packSize + ' slots. Drag filled cards to reorder. Empty slots mean remake.');
    // Always show exactly packSize slot boxes (filled or empty "New").
    for (var idx = 0; idx < packSize; idx++) {
      var e = lineupOrder[idx];
      if (!e) {
        var empty = el('div', {
          class: 'bar-slot bar-slot-empty',
          role: 'listitem',
          'data-idx': String(idx),
          tabindex: '0',
          'aria-label': 'Pack slot ' + (idx + 1) + ', empty — remake requested. Drop a pick here.'
        });
        empty.appendChild(el('span', { class: 'preview-badge sm', 'aria-hidden': 'true' }, '#' + (idx + 1)));
        empty.appendChild(el('span', { class: 'bar-slot-new', 'aria-hidden': 'true' }, 'New'));
        empty.appendChild(el('span', { class: 'bar-slot-hint', 'aria-hidden': 'true' }, 'Remake'));
        bindEmptyDrop(empty, idx);
        bar.appendChild(empty);
        continue;
      }
      var card = el('div', {
        class: 'bar-card preview-card bar-slot',
        role: 'listitem',
        'data-idx': String(idx),
        'data-c': String(e.c),
        'data-o': String(e.o),
        tabindex: '0',
        'aria-grabbed': 'false',
        'aria-label': 'Pack slot ' + (idx + 1) + '. Drag to reorder. Press Delete to clear.'
      });
      card.appendChild(el('span', { class: 'preview-badge sm', 'aria-hidden': 'true' }, '#' + (idx + 1)));
      var cv = cropCanvas(e.c, e.o, 140);
      if (cv) { cv.setAttribute('aria-hidden', 'true'); card.appendChild(cv); }
      var x = el('button', { type: 'button', class: 'preview-x', 'aria-label': 'Remove pick ' + (idx + 1) }, '×');
      x.addEventListener('pointerdown', function (ev) { ev.stopPropagation(); });
      x.addEventListener('click', (function (slotIdx) {
        return function (ev) {
          ev.preventDefault(); ev.stopPropagation();
          clearSlot(slotIdx);
        };
      })(idx));
      card.appendChild(x);
      bindPreviewDrag(card, idx);
      bar.appendChild(card);
    }
    if (hasStatue()) renderStatueSlots(bar);
  }
  // Statue slot(s) in the sticky bar: own group after the peds (no drag; × clears;
  // tapping an empty one opens the Statue tab).
  function renderStatueSlots(bar) {
    bar.appendChild(el('div', { class: 'bar-part-sep', role: 'presentation', 'aria-hidden': 'true' }, 'Statue'));
    statueOrder.forEach(function (e, si) {
      if (!e) {
        var empty = el('button', { type: 'button', class: 'bar-slot bar-slot-empty bar-slot-statue', 'data-sidx': String(si),
          'aria-label': 'Statue slot ' + (si + 1) + ', empty. Open the Statue tab to pick one.' });
        empty.appendChild(el('span', { class: 'preview-badge sm', 'aria-hidden': 'true' }, 'S' + (si + 1)));
        empty.appendChild(el('span', { class: 'bar-slot-new', 'aria-hidden': 'true' }, '\ud83d\uddff'));
        empty.appendChild(el('span', { class: 'bar-slot-hint', 'aria-hidden': 'true' }, 'Pick statue'));
        empty.addEventListener('click', function () { switchPart('statue', true); });
        bar.appendChild(empty);
        return;
      }
      var card = el('div', { class: 'bar-card preview-card bar-slot bar-slot-statue', role: 'listitem', 'data-sidx': String(si),
        'data-c': String(e.c), 'data-o': String(e.o), tabindex: '0', 'aria-label': 'Statue slot ' + (si + 1) + '. Press Delete to clear.' });
      card.appendChild(el('span', { class: 'preview-badge sm', 'aria-hidden': 'true' }, 'S' + (si + 1)));
      var cv = cropCanvas(e.c, e.o, 140);
      if (cv) { cv.setAttribute('aria-hidden', 'true'); card.appendChild(cv); }
      var x = el('button', { type: 'button', class: 'preview-x', 'aria-label': 'Remove statue pick' }, '\u00d7');
      x.addEventListener('click', function (ev) { ev.preventDefault(); ev.stopPropagation(); clearStatueSlot(si); });
      card.appendChild(x);
      card.addEventListener('keydown', function (ev) { if (ev.key === 'Delete' || ev.key === 'Backspace') { ev.preventDefault(); clearStatueSlot(si); } });
      bar.appendChild(card);
    });
  }

  // Pointer-based drag (mouse + touch). Fixed slot count: drop on another slot
  // SWAPS; drop on empty MOVES (source becomes empty). Holes never collapse.
  var dragState = null;
  function bindEmptyDrop(fig, idx) {
    // Empty slots are drop targets only (no drag start). Keyboard: nothing to move.
    fig.addEventListener('keydown', function (ev) {
      if (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight' || ev.key === 'ArrowUp' || ev.key === 'ArrowDown') {
        // no-op on empty
      }
    });
  }
  function bindPreviewDrag(fig, idx) {
    fig.addEventListener('pointerdown', function (ev) {
      if (ev.button != null && ev.button !== 0) return;
      if (ev.target.closest && ev.target.closest('a,button')) return;
      if (dragState) return;
      ev.preventDefault();
      startPreviewDrag(fig, idx, ev);
    });
    fig.addEventListener('keydown', function (ev) {
      if (ev.key === 'ArrowLeft' || ev.key === 'ArrowUp') {
        ev.preventDefault(); movePreview(idx, idx - 1);
      } else if (ev.key === 'ArrowRight' || ev.key === 'ArrowDown') {
        ev.preventDefault(); movePreview(idx, idx + 1);
      } else if (ev.key === 'Delete' || ev.key === 'Backspace') {
        ev.preventDefault(); clearSlot(idx);
      }
    });
  }
  function startPreviewDrag(fig, fromIdx, ev) {
    var strip = document.getElementById('bar-thumbs');
    var rect = fig.getBoundingClientRect();
    var st = dragState = {
      from: fromIdx, over: fromIdx, fig: fig, started: false,
      sx: ev.clientX, sy: ev.clientY, x: ev.clientX, y: ev.clientY,
      ox: ev.clientX - rect.left, oy: ev.clientY - rect.top,
      ghost: null, ph: null, raf: 0
    };
    try { fig.setPointerCapture(ev.pointerId); } catch (e) {}
    function lift() {
      st.started = true;
      var ghost = fig.cloneNode(true);
      ghost.classList.add('preview-ghost'); ghost.removeAttribute('data-idx'); ghost.removeAttribute('tabindex');
      var gx = ghost.querySelector('.preview-x'); if (gx) gx.remove();
      ghost.style.width = rect.width + 'px';
      ghost.style.height = rect.height + 'px';
      var srcCvs = fig.querySelectorAll('canvas'), dstCvs = ghost.querySelectorAll('canvas');
      for (var i = 0; i < srcCvs.length; i++) {
        dstCvs[i].width = srcCvs[i].width; dstCvs[i].height = srcCvs[i].height;
        dstCvs[i].getContext('2d').drawImage(srcCvs[i], 0, 0);
      }
      document.body.appendChild(ghost);
      st.ghost = ghost;
      var ph = el('div', { class: 'preview-drop', 'aria-hidden': 'true' });
      ph.style.width = rect.width + 'px'; ph.style.height = rect.height + 'px';
      ph.appendChild(el('span', null, 'Drop here'));
      st.ph = ph;
      fig.classList.add('is-dragging');
      fig.setAttribute('aria-grabbed', 'true');
      document.body.classList.add('lineup-dragging');
      if (navigator.vibrate) { try { navigator.vibrate(12); } catch (e) {} }
      place();
      requestAnimationFrame(function () { if (st.ghost) st.ghost.classList.add('lifted'); });
      autoScroll();
    }
    function slotUnderPointer() {
      var slots = Array.prototype.slice.call(strip.querySelectorAll('.bar-slot[data-idx]'));
      for (var k = 0; k < slots.length; k++) {
        if (slots[k].classList.contains('is-dragging')) continue;
        var rr = slots[k].getBoundingClientRect();
        if (st.x >= rr.left && st.x <= rr.right && st.y >= rr.top && st.y <= rr.bottom) {
          return Number(slots[k].getAttribute('data-idx'));
        }
      }
      // Nearest by midpoint (wrap-safe horizontal strip)
      var best = st.from, bestDist = Infinity;
      slots.forEach(function (node) {
        if (node.classList.contains('is-dragging')) return;
        var rr = node.getBoundingClientRect();
        var cx = rr.left + rr.width / 2, cy = rr.top + rr.height / 2;
        var d = Math.abs(st.x - cx) + Math.abs(st.y - cy) * 0.25;
        if (d < bestDist) { bestDist = d; best = Number(node.getAttribute('data-idx')); }
      });
      return best;
    }
    function place() {
      st.ghost.style.transform = 'translate(' + (st.x - st.ox) + 'px,' + (st.y - st.oy) + 'px)';
      var over = slotUnderPointer();
      if (over === st.over && st.ph.parentNode) return;
      st.over = over;
      var target = strip.querySelector('.bar-slot[data-idx="' + over + '"]');
      // Clear previous drop highlight
      strip.querySelectorAll('.bar-slot.is-drop-target').forEach(function (n) { n.classList.remove('is-drop-target'); });
      if (over === st.from) {
        if (st.ph.parentNode) st.ph.remove();
        fig.classList.add('is-home');
      } else {
        fig.classList.remove('is-home');
        if (target) {
          target.classList.add('is-drop-target');
          // Show drop gap before target for visual feedback
          if (st.ph.parentNode) st.ph.remove();
          strip.insertBefore(st.ph, target);
        }
      }
    }
    function autoScroll() {
      if (!dragState || !st.started) return;
      var r = strip.getBoundingClientRect(), edge = 48, v = 0;
      if (st.x < r.left + edge) v = -Math.ceil((r.left + edge - st.x) / 4);
      else if (st.x > r.right - edge) v = Math.ceil((st.x - (r.right - edge)) / 4);
      if (v) { strip.scrollLeft += v; place(); }
      st.raf = requestAnimationFrame(autoScroll);
    }
    function onMove(e) {
      if (dragState !== st) return;
      e.preventDefault();
      st.x = e.clientX; st.y = e.clientY;
      if (!st.started) {
        if (Math.abs(st.x - st.sx) + Math.abs(st.y - st.sy) < 6) return;
        lift();
      }
      place();
    }
    function onUp(e) {
      if (dragState !== st) return;
      try { fig.releasePointerCapture(ev.pointerId); } catch (err) {}
      fig.removeEventListener('pointermove', onMove);
      fig.removeEventListener('pointerup', onUp);
      fig.removeEventListener('pointercancel', onUp);
      cancelAnimationFrame(st.raf);
      dragState = null;
      if (!st.started) return;
      var to = st.over, from = st.from, cancelled = e && e.type === 'pointercancel';
      if (st.ghost) st.ghost.remove();
      if (st.ph && st.ph.parentNode) st.ph.remove();
      fig.classList.remove('is-dragging', 'is-home');
      fig.setAttribute('aria-grabbed', 'false');
      document.body.classList.remove('lineup-dragging');
      strip.querySelectorAll('.bar-slot.is-drop-target').forEach(function (n) { n.classList.remove('is-drop-target'); });
      if (!cancelled && to != null && to !== from) {
        // Swap (filled↔filled) or move into empty (source becomes null). Fixed length.
        var tmp = lineupOrder[from];
        lineupOrder[from] = lineupOrder[to];
        lineupOrder[to] = tmp;
        save();
      }
      var keep = strip.scrollLeft;
      renderSummary();
      strip.scrollLeft = keep;
    }
    fig.addEventListener('pointermove', onMove);
    fig.addEventListener('pointerup', onUp);
    fig.addEventListener('pointercancel', onUp);
  }
  function movePreview(from, to) {
    if (from < 0 || to < 0 || from >= packSize || to >= packSize || from === to) return;
    if (!lineupOrder[from]) return;
    var tmp = lineupOrder[from];
    lineupOrder[from] = lineupOrder[to];
    lineupOrder[to] = tmp;
    save();
    renderSummary();
  }

  function downloadLineup() {
    var parts = [];
    lineupOrder.forEach(function (e, idx) {
      if (!e) {
        parts.push({ cv: null, label: '#' + (idx + 1) + ' NEW', empty: true });
        return;
      }
      var cv = nativeCrop(e.c, e.o);
      if (cv) parts.push({ cv: cv, label: '#' + (idx + 1), empty: false });
    });
    statueOrder.forEach(function (e) {
      var cv = e && nativeCrop(e.c, e.o);
      if (cv) parts.push({ cv: cv, label: 'Statue', empty: false });
    });
    if (!parts.some(function (p) { return !p.empty; })) return;
    var pad = 24, lab = 64;
    var filledH = parts.filter(function (p) { return p.cv; }).map(function (p) { return p.cv.height; });
    var maxH = filledH.length ? Math.max.apply(null, filledH) : 400;
    var slotW = parts.filter(function (p) { return p.cv; }).map(function (p) { return p.cv.width; });
    var avgW = slotW.length ? Math.round(slotW.reduce(function (a, b) { return a + b; }, 0) / slotW.length) : 280;
    var W = parts.reduce(function (s, p) { return s + (p.cv ? p.cv.width : avgW); }, 0) + pad * (parts.length + 1);
    var out = document.createElement('canvas'); out.width = W; out.height = maxH + lab + pad * 2;
    var g = out.getContext('2d');
    g.fillStyle = '#14151b'; g.fillRect(0, 0, out.width, out.height);
    g.font = 'bold 34px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'top'; g.fillStyle = '#ecebf2';
    var x = pad;
    parts.forEach(function (p) {
      var w = p.cv ? p.cv.width : avgW;
      if (p.cv) {
        g.fillStyle = '#ffffff'; g.fillRect(x, pad + (maxH - p.cv.height), p.cv.width, p.cv.height);
        g.drawImage(p.cv, x, pad + (maxH - p.cv.height));
      } else {
        g.strokeStyle = '#f2c063'; g.lineWidth = 4; g.setLineDash([10, 8]);
        g.strokeRect(x + 2, pad + 2, w - 4, maxH - 4);
        g.setLineDash([]);
        g.fillStyle = '#f2c063'; g.font = 'bold 28px system-ui, sans-serif';
        g.fillText('NEW', x + w / 2, pad + maxH / 2 - 20);
        g.font = 'bold 34px system-ui, sans-serif'; g.fillStyle = '#ecebf2';
      }
      g.fillStyle = '#ecebf2';
      g.fillText(p.label, x + w / 2, pad + maxH + 14);
      x += w + pad;
    });
    out.toBlob(function (blob) {
      if (!blob) return;
      var url = URL.createObjectURL(blob);
      var a = el('a', { href: url, download: slug + (client ? '-' + client.name.toLowerCase().replace(/[^a-z0-9]+/g, '') : '') + '-lineup.png' });
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
    }, 'image/png');
  }

  function flashCollageOpt(i, opt) {
    var sec = document.getElementById('collage-' + (i + 1)); if (!sec) return;
    if (hasStatue()) switchPart(partOf(i), false);
    expandFor(i);
    sec.scrollIntoView({ behavior: 'smooth', block: 'center' });
    var btn = sec.querySelector('.opt[data-opt="' + opt + '"]'); if (!btn) return;
    btn.classList.remove('op-flash'); void btn.offsetWidth; btn.classList.add('op-flash');
    setTimeout(function () { btn.classList.remove('op-flash'); }, 1800);
  }
  // One advisor opinion as a pack row (same look as the sticky bar slots).
  function opinionBody(o, sec, own) {
    var line = opinionLineup(o), filled = line.filter(function (e) { return e && !e.gone; }).length;
    if (o.overall && o.role && o.role !== 'advisor') sec.appendChild(el('p', { class: 'op-note-h' }, '\ud83d\udcdd Final note'));
    if (o.overall) sec.appendChild(el('blockquote', { class: 'op-quote' }, '\u201c' + o.overall + '\u201d'));
    sec.appendChild(el('p', { class: 'op-hint' }, (own ? 'Your pack, in your order' : 'Pack in the order ' + o.from + ' set it') + ' \u00b7 ' +
      filled + ' of ' + line.length + ' slots filled' + (filled < line.length ? ' (empty = remake)' : '') + ' \u00b7 tap one to jump to it.'));
    var row = el('div', { class: 'op-pack', role: 'list', 'aria-label': (own ? 'Your' : o.from + '\u2019s') + ' pack, in order' });
    var inPack = {};
    var addSlot = function (e, idx, statue) {
      var pre = statue ? 'Statue ' : '';
      if (!e) {
        var empty = el('div', { class: 'bar-slot bar-slot-empty op-slot', role: 'listitem', 'aria-label': pre + 'Slot ' + (idx + 1) + ': empty, ' + (statue ? 'no statue picked' : 'remake') });
        empty.appendChild(el('span', { class: 'preview-badge sm', 'aria-hidden': 'true' }, (statue ? 'S' : '#') + (idx + 1)));
        empty.appendChild(el('span', { class: 'bar-slot-new', 'aria-hidden': 'true' }, statue ? 'Statue' : 'New'));
        empty.appendChild(el('span', { class: 'bar-slot-hint', 'aria-hidden': 'true' }, statue ? 'not picked' : 'Remake'));
        row.appendChild(empty); return;
      }
      if (e.gone) {   // picked from a collage that has since been deleted
        var gone = el('div', { class: 'bar-slot bar-slot-empty op-slot op-gone', role: 'listitem', 'aria-label': 'Slot ' + (idx + 1) + ': picked from a deleted collage' });
        gone.appendChild(el('span', { class: 'preview-badge sm', 'aria-hidden': 'true' }, (statue ? 'S' : '#') + (idx + 1)));
        gone.appendChild(el('span', { class: 'bar-slot-new', 'aria-hidden': 'true' }, 'Deleted'));
        gone.appendChild(el('span', { class: 'bar-slot-hint', 'aria-hidden': 'true' }, 'collage removed'));
        row.appendChild(gone); return;
      }
      inPack[e.c + ':' + e.o] = true;
      var lab = collageLabel(collages[e.c], e.c);
      var a = el('a', { href: '#collage-' + (e.c + 1), class: 'bar-card preview-card bar-slot op-slot', role: 'listitem',
        'data-c': String(e.c), 'data-o': String(e.o), 'aria-label': 'Slot ' + (idx + 1) + ': ' + lab + ', option ' + e.o });
      a.appendChild(el('span', { class: 'preview-badge sm', 'aria-hidden': 'true' }, (statue ? 'S' : '#') + (idx + 1)));
      var cv = cropCanvas(e.c, e.o, 140); cv.setAttribute('aria-hidden', 'true'); a.appendChild(cv);
      var cap = el('span', { class: 'op-cap', 'aria-hidden': 'true' });
      cap.appendChild(el('b', null, lab)); cap.appendChild(el('span', null, 'option ' + e.o));
      a.appendChild(cap);
      a.addEventListener('click', (function (c, opt) { return function (ev) { ev.preventDefault(); flashCollageOpt(c, opt); }; })(e.c, e.o));
      row.appendChild(a);
    };
    line.forEach(function (e, idx) { addSlot(e, idx, false); });
    sec.appendChild(row);
    var sline = opinionStatue(o);
    if (sline.length) {   // statue part: its own small row under the ped pack
      sec.appendChild(el('p', { class: 'op-hint op-statue-h' }, '\ud83d\uddff Statue'));
      row = el('div', { class: 'op-pack op-pack-statue', role: 'list', 'aria-label': (own ? 'Your' : o.from + '\u2019s') + ' statue pick' });
      sline.forEach(function (e, idx) { addSlot(e, idx, true); });
      sec.appendChild(row);
    }
    // Picks tagged on collages that didn't make the pack, and per-collage notes.
    var extra = [], noted = [];
    collages.forEach(function (c, i) {
      var p = opinionPick(o, i);
      opinionOpts(p).forEach(function (opt) { if (!inPack[i + ':' + opt]) extra.push(collageLabel(c, i) + ' \u00b7 option ' + opt); });
      if (p && p.note) noted.push({ l: collageLabel(c, i), n: p.note });
    });
    if (extra.length) sec.appendChild(el('p', { class: 'op-extra' }, 'Also liked (not in the pack): ' + extra.join(', ')));
    if (noted.length) {
      var ul = el('ul', { class: 'op-notes' });
      noted.forEach(function (x) { var li = el('li'); li.appendChild(el('b', null, x.l + ': ')); li.appendChild(document.createTextNode(x.n)); ul.appendChild(li); });
      sec.appendChild(ul);
    }
  }
  function whenText(iso) {
    var d = new Date(iso); if (!iso || isNaN(d)) return '';
    try { return d.toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }); }
    catch (e) { return d.toLocaleString(); }
  }
  // Advisor's own last submit: published opinion (project.json) is the source of
  // truth; a just-sent local copy shows until the published one catches up.
  var sentKey = storeKey + ':sent', myOpOpen = true;
  function rememberSent(data) {
    if (!isAdvisor()) return;
    try {
      localStorage.setItem(sentKey, JSON.stringify({ from: client.name, clientTag: client.tag, submittedAt: data.submittedAt,
        overall: data.opinion || data.finalNote || '', packSize: data.packSize, lineup: data.lineup, preview: !!PREVIEW,
        statueSlots: data.statueSlots, statueLineup: data.statueLineup,
        picks: data.picks.map(function (p) { return { collage: p.collage, file: p.file, option: p.selected, note: p.note }; }) }));
    } catch (e) {}
    myOpOpen = true; renderOpinions();
  }
  function myOpinion() {
    var pub = (Array.isArray(project.opinions) ? project.opinions : []).filter(function (o) {
      return o && Array.isArray(o.picks) && ((o.clientTag && o.clientTag === client.tag) || (!o.clientTag && o.from === client.name));
    })[0] || null, local = null;
    try { local = JSON.parse(localStorage.getItem(sentKey) || 'null'); } catch (e) {}
    if (local && pub && Date.parse(pub.submittedAt) >= Date.parse(local.submittedAt)) {
      try { localStorage.removeItem(sentKey); } catch (e) {} local = null;
    }
    if (local && local.picks) return { o: local, pending: true, preview: local.preview };
    return pub ? { o: pub, pending: false } : null;
  }
  function renderMyOpinion() {
    var old = document.getElementById('my-opinion'), mine = myOpinion();
    if (!mine) { if (old) old.remove(); return; }
    var det = el('details', { id: 'my-opinion', class: 'opinion op-mine' });
    if (myOpOpen) det.open = true;
    det.addEventListener('toggle', function () { myOpOpen = det.open; });
    var sum = el('summary', { class: 'op-head' });
    sum.appendChild(el('h2', null, 'Your submitted lineup'));
    var st = mine.pending ? (mine.preview ? 'Test submit \u00b7 not sent' : 'Updating\u2026 just sent ' + whenText(mine.o.submittedAt))
      : 'Submitted ' + whenText(mine.o.submittedAt);
    sum.appendChild(el('span', { class: 'op-meta' + (mine.pending ? ' op-pending' : '') }, st));
    det.appendChild(sum);
    var body = el('div', { class: 'op-body' });
    opinionBody(mine.o, body, true);
    body.appendChild(el('p', { class: 'op-hint' }, 'Want changes? Pick again below and resubmit \u2014 your new lineup replaces this one.'));
    det.appendChild(body);
    var list = document.getElementById('collages');
    if (old) old.replaceWith(det); else list.parentNode.insertBefore(det, list);
  }
  // ==== HUSH'S CLIENT PICKS PREVIEWS (admin view only) ====================
  // Signed-in Hush (and test-mode "View as Hush") sees every client's latest
  // submitted pack at the top. Live source: signed POST /picks/admin on the
  // hush-picks Worker (auto-refresh ~30s and on tab focus). Fallback:
  // projects/<slug>/submissions.json, then project.json "opinions" for advisors.
  // Clients never load submissions.json or the admin endpoint.
  var hushSubs = null;   // null = not loaded yet; {} after load / 404
  var hushPoll = 0;
  function hushView() { return ADMIN && mode === 'locked'; }
  function applyHushSubs(clients) {
    hushSubs = clients || {};
    setGuard();
    renderHushPicks();
  }
  function loadHushSubsFile() {
    return fetch(root + 'projects/' + slug + '/submissions.json', { cache: 'no-cache' })
      .then(function (r) { if (r.status === 404) return {}; if (!r.ok) throw new Error(r.status); return r.json(); })
      .then(function (j) { return (j && typeof j.clients === 'object' && j.clients) || {}; });
  }
  function loadHushSubs() {   // admin only (also feeds the Delete guard in test-mode previews)
    if (!ADMIN) return;
    function tick() {
      if (document.hidden) return;
      var live = window.HushAdmin && typeof window.HushAdmin.readPicks === 'function'
        && window.HushAdmin.readPicks(slug);
      var p = live || loadHushSubsFile();
      p.then(applyHushSubs, function () {
        loadHushSubsFile().then(applyHushSubs, function () { applyHushSubs({}); });
      });
    }
    tick();
    if (!hushPoll) {
      hushPoll = setInterval(tick, 30000);
      document.addEventListener('visibilitychange', function () { if (!document.hidden) tick(); });
    }
  }
  function fileIndex(f) {
    f = String(f || '').split('/').pop();
    return collages.findIndex(function (c) { return c.file === f; });
  }
  function applySubmission(rec) {
    if (!rec || !Array.isArray(rec.picks)) return false;
    var next = collages.map(function () { return []; });
    rec.picks.forEach(function (p) {
      var i = fileIndex(p.file);
      if (i < 0 && p.collage >= 1) i = p.collage - 1;
      if (i < 0 || i >= collages.length) return;
      next[i] = normalizeSlot(p.selected != null ? p.selected : p.option);
      if (p.note && isAdvisor()) notes[i] = String(p.note);
    });
    picks = next;
    function slots(arr, n) {
      var out = emptySlots(n);
      (arr || []).forEach(function (e, i) {
        if (i >= n || !e) return;
        var ci = fileIndex(e.file);
        if (ci < 0 && e.collage >= 1) ci = e.collage - 1;
        var o = Number(e.option);
        if (ci >= 0 && o >= 1) out[i] = { c: ci, o: o };
      });
      return out;
    }
    lineupOrder = Array.isArray(rec.lineup) ? slots(rec.lineup, packSize) : normalizeLineup(null);
    if (hasStatue()) statueOrder = Array.isArray(rec.statueLineup) ? slots(rec.statueLineup, statueSlots) : normalizeStatue(null);
    if (rec.overall && isAdvisor()) {
      var ov = document.getElementById('overall'); if (ov) ov.value = rec.overall;
    }
    if (rec.finalNote && finalNoteOn) {
      var fn = document.getElementById('final-note'); if (fn) fn.value = rec.finalNote;
    }
    return true;
  }
  function localDraftTime() {
    try {
      var raw = JSON.parse(localStorage.getItem(storeKey) || 'null');
      if (!raw || !Array.isArray(raw.picks)) return 0;
      var has = raw.picks.some(function (s) { return normalizeSlot(s).length; })
        || (raw.lineup || []).some(Boolean) || (raw.statue || []).some(Boolean);
      if (!has) return 0;
      var t = Date.parse(raw.savedAt || '');
      return isFinite(t) ? t : Date.now();
    } catch (e) { return 0; }
  }
  function showWelcomeBack() {
    if (document.getElementById('welcome-back')) return;
    var list = document.getElementById('collages');
    if (!list || !list.parentNode) return;
    var note = el('p', { id: 'welcome-back', class: 'welcome-back', role: 'status' },
      'Welcome back, your earlier picks are loaded. Change anything you like and submit again when you are ready.');
    list.parentNode.insertBefore(note, list);
  }
  function restoreClientPicks() {
    if (mode !== 'client' || PREVIEW) return;
    var tok = (new URLSearchParams(location.search).get('c') || '');
    if (!/^[A-Za-z0-9_-]{6,80}$/.test(tok)) return;
    fetch(PICKS_WORKER.replace(/\/picks$/, '') + '/picks/mine', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ project: slug, token: tok })
    }).then(function (r) { return r.json().catch(function () { return {}; }); })
      .then(function (j) {
        var rec = j && j.ok && j.submission;
        if (!rec || !Array.isArray(rec.picks)) return;
        var remoteAt = Date.parse(rec.submittedAt || '') || 0;
        if (localDraftTime() > remoteAt) return;
        if (!applySubmission(rec)) return;
        save();
        collages.forEach(function (c, i) { syncCollageUI(i); });
        renderSummary();
        showWelcomeBack();
      }, function () { /* keep local draft if the Worker is unreachable */ });
  }
  // Delete guard: collage file -> names of clients whose published picks/opinion use it.
  // Same rule as the admin Worker and tools/admin_action.py.
  function setGuard() {
    if (!window.HushAdmin || !window.HushAdmin.setPickedBy) return;
    var map = {};
    function mark(rec, name) {
      if (!rec || !name) return;
      (Array.isArray(rec.picks) ? rec.picks : []).forEach(function (p) {
        if (p && p.file && opinionOpts(p).length) add(p.file, name);
      });
      (Array.isArray(rec.lineup) ? rec.lineup : []).concat(Array.isArray(rec.statueLineup) ? rec.statueLineup : [])
        .forEach(function (e) { if (e && e.file) add(e.file, name); });
    }
    function add(f, name) {
      f = String(f).split('/').pop(); map[f] = map[f] || [];
      if (map[f].indexOf(name) < 0) map[f].push(name);
    }
    Object.keys(hushSubs || {}).forEach(function (k) { mark(hushSubs[k], (hushSubs[k] && hushSubs[k].from) || k); });
    (Array.isArray(project.opinions) ? project.opinions : []).forEach(function (o) { mark(o, o && o.from); });
    window.HushAdmin.setPickedBy(map);
  }
  function hushRecordFor(c) {
    var r = hushSubs && hushSubs[c.name];
    var tag = c.keyHash.toLowerCase().slice(0, 8);
    var op = (Array.isArray(project.opinions) ? project.opinions : []).filter(function (o) {
      return o && Array.isArray(o.picks) && (o.clientTag ? o.clientTag === tag : o.from === c.name);
    })[0];
    if (op && (!r || !Array.isArray(r.picks) || Date.parse(op.submittedAt) > Date.parse(r.submittedAt))) r = op;
    return r && Array.isArray(r.picks) ? r : null;
  }
  var hushTimer = 0;
  function renderHushPicks() {
    if (!hushView() || hushSubs === null) return;
    clearTimeout(hushTimer);
    hushTimer = setTimeout(drawHushPicks, 60);   // images load one by one: redraw once per burst
  }
  function drawHushPicks() {
    var people = (Array.isArray(project.clients) ? project.clients : []).filter(function (c) { return c && c.name && typeof c.keyHash === 'string'; });
    var rank = { decider: 0, advisor: 1 };
    people = people.slice().sort(function (a, b) { return (rank[a.role] != null ? rank[a.role] : 2) - (rank[b.role] != null ? rank[b.role] : 2); });
    var old = document.getElementById('hush-picks');
    if (!people.length) { if (old) old.remove(); return; }
    var wrap = el('section', { id: 'hush-picks', class: 'hush-picks', 'aria-labelledby': 'hp-h' });
    var top = el('div', { class: 'hp-top' });
    top.appendChild(el('h2', { id: 'hp-h' }, 'Client picks'));
    top.appendChild(el('span', { class: 'hp-only' }, 'Only you see this'));
    wrap.appendChild(top);
    var lab = { decider: 'Decision maker', advisor: 'Advisor' };
    people.forEach(function (c, k) {
      var r = hushRecordFor(c);
      var sec = el('div', { class: 'opinion hp-client' + (r ? '' : ' hp-none'), 'aria-labelledby': 'hp-c' + k, role: 'group' });
      var head = el('div', { class: 'op-head' });
      var h = el('h3', { id: 'hp-c' + k }, c.name + ' ');
      h.appendChild(el('span', { class: 'hp-role' }, lab[c.role] || 'Client'));
      head.appendChild(h);
      head.appendChild(el('span', { class: 'op-meta' }, r ? 'Submitted ' + whenText(r.submittedAt) : 'No picks yet'));
      sec.appendChild(head);
      if (r) opinionBody(r, sec, false);
      else sec.appendChild(el('p', { class: 'op-hint' }, c.name + ' hasn\u2019t submitted picks for this project yet.'));
      wrap.appendChild(sec);
    });
    var list = document.getElementById('collages');
    if (old) old.replaceWith(wrap); else list.parentNode.insertBefore(wrap, list);
  }
  function renderOpinions() {
    renderHushPicks();
    if (isAdvisor()) { renderMyOpinion(); return; }
    var ops = opinionsFor(); if (!ops.length) return;
    var holder = document.getElementById('opinions');
    if (!holder) {
      holder = el('div', { id: 'opinions' });
      app.insertBefore(holder, document.getElementById('summary'));
    }
    holder.textContent = '';
    ops.forEach(function (o, k) {
      var sec = el('section', { class: 'opinion', 'aria-labelledby': 'op-h' + k });
      var head = el('div', { class: 'op-head' });
      head.appendChild(el('h2', { id: 'op-h' + k }, o.from + '\u2019s opinion'));
      if (o.submittedAt) head.appendChild(el('span', { class: 'op-meta' }, 'Sent ' + whenText(o.submittedAt)));
      sec.appendChild(head);
      opinionBody(o, sec, false);
      holder.appendChild(sec);
    });
  }

  function renderCollage(c, i) {
    var n = c.options, b = bounds(c), label = collageLabel(c, i);
    var sec = el('section', { class: 'collage', id: 'collage-' + (i + 1), 'aria-labelledby': 'h-c' + (i + 1), 'data-file': c.file });
    if (hasStatue()) sec.setAttribute('data-part', partOf(i));
    if (c.hidden) sec.classList.add('adm-collage-hidden');
    var head = el('div', { class: 'collage-head' });
    head.appendChild(el('h2', { id: 'h-c' + (i + 1) }, label + ' · ' + n + ' options'));
    head.appendChild(el('span', { class: 'status', 'aria-live': 'polite' }, pickPrompt()));
    if (ADMIN && window.HushAdmin.collageControls) {
      var msgEl = document.getElementById('admin-msg');
      var ctrls = window.HushAdmin.collageControls(slug, c, msgEl, function (action, meta) {
        meta = meta || {};
        if (action === 'hide-collage') {
          c.hidden = true; sec.classList.add('adm-collage-hidden');
          sec.classList.remove('adm-collage-pending-delete');
        } else if (action === 'show-collage' || action === 'revert-hide-collage') {
          c.hidden = false; sec.classList.remove('adm-collage-hidden');
          sec.classList.remove('adm-collage-pending-delete');
        } else if (action === 'revert-show-collage') {
          c.hidden = true; sec.classList.add('adm-collage-hidden');
        } else if (action === 'revert-delete-collage') {
          // FormSubmit failed — collage stays; clear pending style.
          sec.classList.remove('adm-collage-pending-delete');
        } else if (action === 'delete-collage') {
          if (meta.optimistic && !meta.confirmed) {
            // Waiting for FormSubmit: grey out only — do NOT remove yet.
            sec.classList.add('adm-collage-pending-delete');
            return;
          }
          // Confirmed sent (or local): drop from this tab.
          var idx = collages.indexOf(c);
          if (idx >= 0) {
            collages.splice(idx, 1);
            picks.splice(idx, 1);
            imgs.splice(idx, 1);
            notes.splice(idx, 1);
            var shift = function (e) {
              if (!e) return null;
              if (e.c === idx) return null;
              return { c: e.c > idx ? e.c - 1 : e.c, o: e.o };
            };
            lineupOrder = lineupOrder.map(shift);
            statueOrder = statueOrder.map(shift);
            save();
          }
          sec.remove();
          document.querySelectorAll('#collages .collage').forEach(function (s, j) {
            s.id = 'collage-' + (j + 1);
            var h = s.querySelector('h2'); if (h) h.id = 'h-c' + (j + 1);
          });
          if (hasStatue()) renderStatueSoon();
          renderSummary();
        }
      });
      head.appendChild(ctrls);
    }
    sec.appendChild(head);
    var scroller = el('div', { class: 'scroller' });
    var inner = el('div', { class: 'inner' });
    var frame = el('div', { class: 'frame', role: 'group', 'aria-label': label + ': tap characters to pick (tap again to unpick)' });
    // Display: WebP when present (smaller), PNG fallback. Crops always use full-quality PNG master.
    var pngSrc = root + 'projects/' + slug + '/' + c.file;
    var webpSrc = pngSrc.replace(/\.(png|jpe?g)$/i, '.webp');
    var picture = el('picture');
    picture.appendChild(el('source', { type: 'image/webp', srcset: webpSrc }));
    var display = el('img', {
      src: pngSrc,
      alt: label + ': ' + n + ' character options in a row, numbered 1 to ' + n,
      decoding: 'async',
      loading: i === 0 ? 'eager' : 'lazy'
    });
    picture.appendChild(display);
    frame.appendChild(picture);
    var cropImg = new Image();
    cropImg.decoding = 'async';
    if (c._lazy) cropImg._src = pngSrc; else cropImg.src = pngSrc;
    imgs[i] = cropImg;
    cropImg.addEventListener('load', renderSummary);
    display.addEventListener('load', renderSummary);
    var nums = el('div', { class: 'nums', 'aria-hidden': 'true' });
    for (var k = 1; k <= n; k++) {
      var left = (b[k - 1] * 100) + '%', width = ((b[k] - b[k - 1]) * 100) + '%';
      var btn = el('button', { type: 'button', class: 'opt', 'data-opt': String(k), 'aria-pressed': 'false', 'aria-label': label + ', option ' + k });
      btn.style.left = left; btn.style.width = width;
      var badge = el('span', { class: 'badge' }, '\u2713 ' + k);
      btn.appendChild(badge);
      opinionsFor().forEach(function (o) {
        var opts = opinionOpts(opinionPick(o, i));
        if (opts.indexOf(k) >= 0) {
          btn.appendChild(el('span', { class: 'op-tag' }, o.from + '’s pick'));
          btn.setAttribute('aria-label', btn.getAttribute('aria-label') + ' (' + o.from + '’s pick)');
        }
      });
      btn.addEventListener('click', (function (opt) { return function (ev) { togglePick(i, opt, ev && ev.currentTarget); }; })(k));
      frame.appendChild(btn);
      var s = el('span', null, String(k)); s.style.left = left; s.style.width = width;
      s.addEventListener('click', (function (opt) { return function () { togglePick(i, opt); }; })(k));
      nums.appendChild(s);
    }
    inner.appendChild(frame); inner.appendChild(nums);
    scroller.appendChild(inner); sec.appendChild(scroller);
    sec.appendChild(el('p', { class: 'swipe' }, 'Swipe sideways to see all ' + n + ' options \u2192'));
    if (isAdvisor()) {
      var nid = 'note-' + (i + 1);
      var nf = el('div', { class: 'field note-field' });
      nf.appendChild(el('label', { for: nid }, 'Your note on ' + label + ' (optional)'));
      var ta = el('textarea', { id: nid, rows: '2', maxlength: '500' });
      ta.value = notes[i] || '';
      ta.addEventListener('input', function () { notes[i] = ta.value; save(); });
      nf.appendChild(ta); sec.appendChild(nf);
    }
    return sec;
  }

  function renderSummary() {
    removeLegacyLineup();
    var list = document.getElementById('picks');
    list.textContent = '';
    var done = 0, filled = filledCount();
    collages.forEach(function (c, i) { if ((picks[i] || []).length) done++; });
    // Ensure a Download button exists in the review section (not a mid-page lineup).
    var sumH = document.getElementById('sum-h');
    if (sumH && !document.getElementById('lineup-download')) {
      var wrap = el('div', { class: 'lineup-head sum-head' });
      sumH.replaceWith(wrap);
      wrap.appendChild(sumH);
      var dl = el('button', { type: 'button', class: 'btn btn-secondary', id: 'lineup-download' }, 'Download lineup');
      dl.addEventListener('click', downloadLineup);
      wrap.appendChild(dl);
    }
    var dlBtn = document.getElementById('lineup-download');
    if (dlBtn) dlBtn.disabled = filled === 0;

    var sFilled = statueFilled();
    var anySlot = lineupOrder.some(function (e) { return !!e; }) || sFilled > 0;
    if (!anySlot) {
      var emptyLi = el('li', { class: 'lineup-hint' });
      emptyLi.appendChild(el('span', { class: 'ph soft', 'aria-hidden': 'true' }, '＋'));
      emptyLi.appendChild(document.createTextNode('Tap characters above — they fill pack slots below. Leave slots empty for remakes. Drag to reorder.'));
      list.appendChild(emptyLi);
    } else {
      lineupOrder.forEach(function (e, idx) {
        var li = el('li', { class: e ? 'preview-li' : 'preview-li slot-empty' });
        if (!e) {
          li.appendChild(el('span', { class: 'preview-badge sm', 'aria-hidden': 'true' }, '#' + (idx + 1)));
          li.appendChild(el('span', { class: 'ph soft' }, 'New'));
          li.appendChild(document.createTextNode('#' + (idx + 1) + ' remake'));
          list.appendChild(li);
          return;
        }
        var a = el('a', { href: '#collage-' + (e.c + 1), title: 'Pack slot #' + (idx + 1) });
        a.appendChild(el('span', { class: 'preview-badge sm', 'aria-hidden': 'true' }, '#' + (idx + 1)));
        a.appendChild(cropCanvas(e.c, e.o, 150));
        a.appendChild(document.createTextNode('#' + (idx + 1)));
        li.appendChild(a); list.appendChild(li);
      });
      statueOrder.forEach(function (e, si) {
        var li = el('li', { class: e ? 'preview-li li-statue' : 'preview-li slot-empty li-statue' });
        li.appendChild(el('span', { class: 'preview-badge sm', 'aria-hidden': 'true' }, 'S' + (si + 1)));
        if (!e) {
          var b = el('button', { type: 'button', class: 'ph soft statue-go' }, '\ud83d\uddff');
          b.addEventListener('click', function () { switchPart('statue', true); });
          li.appendChild(b); li.appendChild(document.createTextNode('Statue: not picked yet'));
          list.appendChild(li); return;
        }
        var a = el('a', { href: '#collage-' + (e.c + 1), title: 'Statue pick' });
        a.appendChild(cropCanvas(e.c, e.o, 150));
        a.appendChild(document.createTextNode('Statue'));
        li.appendChild(a); list.appendChild(li);
      });
    }
    renderBarPreview();
    updateTabs();
    renderOpinions();
    // Submit is pack-based: empty slots = remakes. Notes are optional and never block.
    // The button stays enabled; if something is missing, Submit opens a friendly confirm
    // (Pick now / Send anyway) instead of a blocking error.
    var ready = (filled + sFilled) >= 1 && collages.length > 0;
    var subBtn = document.getElementById('submit');
    if (subBtn && !sending && subBtn.textContent !== 'Picks sent' && subBtn.textContent !== 'Opinion sent') {
      subBtn.disabled = mode === 'locked' || !collages.length;
    }
    var need = document.getElementById('need');
    if (!parts) {
      document.getElementById('bar-count').textContent = filled + ' of ' + packSize + ' pack slots filled';
      need.textContent = ready
        ? (filled + ' of ' + packSize + ' pack slots filled' + (filled < packSize ? ' \u00b7 empty slots = remake' : '') + ' \u2014 ready to submit. Drag the bar to reorder.')
        : ('\ud83d\udc46 Pick your favourites above, then press Submit (notes are optional).');
      need.classList.toggle('need-hint', !ready);
      return;
    }
    var pedTxt = filled + ' of ' + packSize + ' peds';
    document.getElementById('bar-count').textContent = pedTxt + (hasStatue() ? ' \u00b7 ' + sFilled + ' of ' + statueSlots + ' statue' : '') + ' picked';
    var waitStatue = hasStatue() && sFilled < 1;
    if (!ready) need.textContent = '\ud83d\udc46 Pick your peds' + (hasStatue() ? ' and statue/prop' : '') + ', then press Submit (notes are optional).';
    else if (waitStatue && !statueCount()) need.textContent = pedTxt + ' picked \u2014 statue options are coming soon. Press Submit to pick later or send anyway; your ped picks are saved.';
    else if (waitStatue) need.textContent = pedTxt + ' picked \u2014 you can pick a statue/prop next, or press Submit to send anyway.';
    else need.textContent = pedTxt + (filled < packSize ? ' (empty slots = remake)' : '') + (hasStatue() ? ' + statue' : '') + ' \u2014 ready to submit. Drag the bar to reorder.';
    need.classList.toggle('need-hint', !ready || waitStatue);
  }

  function cropBox(i, opt) {
    var img = imgs[i], b = bounds(collages[i]);
    var W = img.naturalWidth, H = img.naturalHeight;
    var x = Math.round(b[opt - 1] * W), x2 = Math.round(b[opt] * W), top = cropTopOf(i);
    return { x: x, y: top, w: x2 - x, h: H - top };
  }

  // Machine-readable payload for the bot (tools/make_picks_sheet.py).
  // hush-picks/v2: each collage may have multiple selected characters.
  // picks[].option is number|number[] (single number when only one pick for easier
  // back-compat with older sheet tools; always also mirrored in picks[].selected).
  function payload() {
    var f = document.getElementById('picks-form');
    var d = {
      schema: 'hush-picks/v2',
      project: slug,
      projectTitle: project.title,
      clientName: client ? client.name : f.elements.name.value.trim(),
      clientTag: client ? client.tag : null,
      clientRole: client ? client.role : null,
      opinion: isAdvisor() ? document.getElementById('overall').value.trim() : undefined,
      finalNote: finalNoteText() || undefined,
      test: TEST,
      previewAs: PREVIEW && client ? client.name : undefined,
      submittedAt: new Date().toISOString(),
      picks: collages.map(function (c, i) {
        var sel = picks[i] || [];
        return {
          collage: i + 1,
          file: 'projects/' + slug + '/' + c.file,
          option: sel.length === 1 ? sel[0] : sel.slice(),
          selected: sel.slice(),
          options: c.options,
          imageSize: { w: imgs[i].naturalWidth || 0, h: imgs[i].naturalHeight || 0 },
          crop: sel.length === 1 ? cropBox(i, sel[0]) : undefined,
          crops: sel.map(function (opt) {
            var box = cropBox(i, opt);
            return { option: opt, x: box.x, y: box.y, w: box.w, h: box.h };
          }),
          note: isAdvisor() && notes[i] && notes[i].trim() ? notes[i].trim() : undefined,
          part: parts ? partOf(i) : undefined
        };
      }),
      packSize: packSize,
      // Fixed-length pack lineup (null = empty slot → NEW / remake requested).
      lineup: lineupOrder.map(function (e, idx) {
        if (!e) return null;
        return { collage: e.c + 1, file: collages[e.c].file, option: e.o, previewIndex: idx + 1, part: parts ? 'peds' : undefined };
      }),
      summary: lineupOrder.map(function (e, idx) {
        if (!e) return '#' + (idx + 1) + ' NEW / remake requested';
        return '#' + (idx + 1) + ' Collage ' + (e.c + 1) + ' option ' + e.o;
      }).join('; ')
    };
    if (parts) {
      // Parts projects: "lineup"/"packSize" stay the PED pack (old tools keep working);
      // statue picks go in their own "statueLineup" (picks[].part also says which is which).
      d.parts = { peds: packSize, statue: statueSlots };
      if (hasStatue()) {
        d.statueSlots = statueSlots;
        d.statueLineup = statueOrder.map(function (e, idx) {
          if (!e) return null;
          return { collage: e.c + 1, file: collages[e.c].file, option: e.o, previewIndex: idx + 1, part: 'statue' };
        });
        d.summary += '; ' + statueOrder.map(function (e, idx) {
          return 'Statue #' + (idx + 1) + (e ? ' Collage ' + (e.c + 1) + ' option ' + e.o : ' not picked');
        }).join('; ');
      }
    }
    if (d.finalNote) d.summary += ' | Final note: ' + d.finalNote;
    return d;
  }

  function dismissCelebrate() {
    var ov = document.getElementById('hush-celebrate');
    if (ov) ov.remove();
    document.documentElement.classList.remove('celebrate-lock');
    if (window._hushCelebrateEsc) {
      document.removeEventListener('keydown', window._hushCelebrateEsc);
      window._hushCelebrateEsc = null;
    }
  }

  // Lightweight CSP-safe confetti (no CDN). ~2.5s burst, then calm.
  function burstConfetti(canvas, ms) {
    if (!canvas || !canvas.getContext) return;
    var reduce = false;
    try { reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) {}
    if (reduce) { canvas.hidden = true; return; }
    var ctx = canvas.getContext('2d');
    var W = 0, H = 0, parts = [], start = performance.now(), running = true;
    var colors = ['#f2c063', '#3cf2a6', '#ff8c1a', '#ecebf2', '#9b7bff', '#ff5d62'];
    function resize() {
      W = canvas.width = canvas.clientWidth * (window.devicePixelRatio || 1);
      H = canvas.height = canvas.clientHeight * (window.devicePixelRatio || 1);
    }
    resize();
    var n = Math.min(140, Math.floor((canvas.clientWidth || 400) / 6));
    for (var i = 0; i < n; i++) {
      parts.push({
        x: Math.random() * W, y: -Math.random() * H * 0.35,
        w: 6 + Math.random() * 8, h: 8 + Math.random() * 10,
        vx: (Math.random() - 0.5) * 6, vy: 2 + Math.random() * 7,
        rot: Math.random() * Math.PI * 2, vr: (Math.random() - 0.5) * 0.25,
        color: colors[i % colors.length], life: 1
      });
    }
    function frame(t) {
      if (!running || !canvas.isConnected) return;
      var elapsed = t - start;
      ctx.clearRect(0, 0, W, H);
      var burst = elapsed < (ms || 2500);
      parts.forEach(function (p) {
        if (burst) { p.vy += 0.12; p.x += p.vx; p.y += p.vy; p.rot += p.vr; }
        else { p.vy *= 0.92; p.vx *= 0.92; p.x += p.vx; p.y += p.vy + 0.4; p.life *= 0.97; }
        if (p.y > H + 40) { if (burst) { p.y = -20; p.x = Math.random() * W; } else return; }
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.globalAlpha = Math.max(0, Math.min(1, p.life));
        ctx.fillStyle = p.color;
        ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
        ctx.restore();
      });
      if (elapsed < (ms || 2500) + 1200) requestAnimationFrame(frame);
      else { ctx.clearRect(0, 0, W, H); running = false; }
    }
    requestAnimationFrame(frame);
  }

  function showThanks(data) {
    dismissCelebrate();
    var advisor = isAdvisor() || (data && data.clientRole === 'advisor');
    var headline = (TEST ? '[TEST] ' : '') + (advisor ? 'Opinion sent! \ud83c\udf89' : 'Pack locked in! \ud83c\udf89');
    var sub;
    if (PREVIEW) {
      headline = (TEST ? '[TEST] ' : '') + (advisor ? 'Opinion preview \u2728' : 'You\'re all set! \u2728');
      sub = 'Test preview: this is what ' + (client ? client.name : 'the client') + ' sees after Submit. Nothing was emailed.';
    } else if (advisor) {
      sub = 'Hush got your opinion \u2014 thanks! \u2728';
    } else {
      sub = 'You\'re all set! Hush Media Creations got your picks. \ud83d\udd25';
    }

    var ov = el('div', {
      id: 'hush-celebrate', class: 'celebrate-overlay',
      role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'celebrate-title'
    });
    var confetti = el('canvas', { class: 'celebrate-confetti', 'aria-hidden': 'true' });
    var card = el('div', { class: 'celebrate-card' });
    card.appendChild(el('p', { class: 'celebrate-emoji', 'aria-hidden': 'true' }, '\ud83c\udf89 \u2728 \ud83d\udd25'));
    card.appendChild(el('h2', { id: 'celebrate-title' }, headline));
    card.appendChild(el('p', { class: 'celebrate-lead' }, sub));

    var strip = el('ul', { class: 'celebrate-lineup picks', 'aria-label': 'Your pack lineup' });
    var thanksLine = Array.isArray(data.lineup) && data.lineup.length
      ? data.lineup
      : data.picks.reduce(function (acc, p) {
          var sel = Array.isArray(p.selected) ? p.selected : (Array.isArray(p.option) ? p.option : (p.option != null ? [p.option] : []));
          sel.forEach(function (opt) { acc.push({ collage: p.collage, option: opt }); });
          return acc;
        }, []);
    thanksLine.forEach(function (e, idx) {
      var li = el('li', { class: e ? 'preview-li' : 'preview-li slot-empty' });
      li.appendChild(el('span', { class: 'preview-badge sm', 'aria-hidden': 'true' }, '#' + (idx + 1)));
      if (!e) {
        li.appendChild(el('span', { class: 'ph soft' }, 'New'));
        li.appendChild(document.createTextNode('Remake'));
      } else {
        li.appendChild(cropCanvas(e.collage - 1, e.option, 150));
        li.appendChild(document.createTextNode('#' + (idx + 1)));
      }
      strip.appendChild(li);
    });
    card.appendChild(strip);
    if (Array.isArray(data.statueLineup) && data.statueLineup.length) {
      card.appendChild(el('p', { class: 'celebrate-part' }, '\ud83d\uddff Statue'));
      var sstrip = el('ul', { class: 'celebrate-lineup picks', 'aria-label': 'Your statue pick' });
      data.statueLineup.forEach(function (e, idx) {
        var li = el('li', { class: e ? 'preview-li' : 'preview-li slot-empty' });
        li.appendChild(el('span', { class: 'preview-badge sm', 'aria-hidden': 'true' }, 'S' + (idx + 1)));
        if (e) { li.appendChild(cropCanvas(e.collage - 1, e.option, 150)); li.appendChild(document.createTextNode('Statue')); }
        else { li.appendChild(el('span', { class: 'ph soft' }, '\u2014')); li.appendChild(document.createTextNode('Not picked')); }
        sstrip.appendChild(li);
      });
      card.appendChild(sstrip);
    }

    if (data.finalNote && !advisor) card.appendChild(el('p', { class: 'celebrate-note' }, '\ud83d\udcdd Your note: \u201c' + data.finalNote + '\u201d'));
    var done = el('button', { type: 'button', class: 'btn celebrate-done' }, 'Done');
    done.addEventListener('click', dismissCelebrate);
    card.appendChild(done);

    ov.appendChild(confetti);
    ov.appendChild(card);
    document.body.appendChild(ov);
    document.documentElement.classList.add('celebrate-lock');
    burstConfetti(confetti, 2600);
    done.focus();

    window._hushCelebrateEsc = function (ev) {
      if (ev.key === 'Escape') { dismissCelebrate(); }
    };
    document.addEventListener('keydown', window._hushCelebrateEsc);

    // Keep #confirm as a quiet fallback (hidden); overlay is the celebration.
    var box = document.getElementById('confirm');
    if (box) { box.hidden = true; box.textContent = ''; }
    var btn = document.getElementById('submit');
    // Admin test preview: nothing was sent, so keep the picks and leave Submit usable for another try.
    if (PREVIEW) return;
    if (btn) { btn.disabled = true; btn.textContent = advisor ? 'Opinion sent' : 'Picks sent'; }
    try { localStorage.removeItem(storeKey); } catch (e) {}
  }

  function showError(msg, body) {
    var err = document.getElementById('send-error');
    err.hidden = false; err.textContent = '';
    err.appendChild(el('strong', null, 'Your picks didn\u2019t go through yet \u2014 but they\u2019re saved on this device. '));
    err.appendChild(document.createTextNode('We\u2019ll also try again automatically next time you open this page. '));
    var again = el('button', { type: 'button', class: 'btn send-retry' }, 'Try again');
    again.addEventListener('click', function () { document.getElementById('picks-form').requestSubmit ? document.getElementById('picks-form').requestSubmit() : document.getElementById('submit').click(); });
    var p = el('p', { class: 'send-actions' }); p.appendChild(again);
    if (body) {
      var m = el('a', { href: mailtoFor(body), class: 'send-mail' }, 'Or email your picks to Hush');
      p.appendChild(m);
    }
    err.appendChild(p);
    if (msg) err.appendChild(el('small', { class: 'send-why' }, '(' + msg + ')'));
  }

  function dismissSubmitAsk() {
    var ov = document.getElementById('hush-submit-ask');
    if (ov) ov.remove();
    document.documentElement.classList.remove('submit-ask-lock');
    if (window._hushSubmitAskEsc) {
      document.removeEventListener('keydown', window._hushSubmitAskEsc);
      window._hushSubmitAskEsc = null;
    }
  }
  function goToMissing(go) {
    if (go === 'name') {
      var nameIn = document.getElementById('client-name') || (document.getElementById('picks-form') && document.getElementById('picks-form').elements.name);
      if (nameIn) {
        var field = document.getElementById('name-field') || nameIn;
        try { field.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (e) { field.scrollIntoView(true); }
        nameIn.focus();
      }
      return;
    }
    if (go === 'statue') {
      if (hasStatue()) switchPart('statue', true);
      return;
    }
    if (hasStatue()) switchPart('peds', true);
    var anchor = document.getElementById('part-anchor') || document.getElementById('collages') || document.getElementById('collage-1');
    if (anchor) {
      var y = anchor.getBoundingClientRect().top + window.pageYOffset - stickyTop();
      window.scrollTo({ top: Math.max(0, y), behavior: 'smooth' });
    }
  }
  // What's still empty when the client presses Submit. Send anyway leaves those
  // slots as remake / "not picked" (same payload shape as a normal incomplete pack).
  function submitGaps() {
    var filled = filledCount(), sFilled = statueFilled();
    var missing = [];
    var go = 'peds';
    if (filled + sFilled < 1) {
      missing.push('No characters picked yet');
      return { missing: missing, go: 'peds', allowSend: !!finalNoteText(), zero: true };
    }
    if (hasStatue() && sFilled < 1) {
      missing.push('No statue/prop selected');
      go = 'statue';
    }
    if (filled < packSize) {
      var empty = packSize - filled;
      missing.push(empty === 1 ? '1 ped slot is still empty' : (empty + ' ped slots are still empty'));
      if (go !== 'statue') go = 'peds';
    }
    if (!missing.length) return null;
    return { missing: missing, go: go, allowSend: true, zero: false };
  }
  function showSubmitConfirm(gaps) {
    dismissSubmitAsk();
    var ov = el('div', {
      id: 'hush-submit-ask', class: 'submit-ask-overlay',
      role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'submit-ask-title'
    });
    var card = el('div', { class: 'submit-ask-card' });
    var title = gaps.missing.length === 1 ? gaps.missing[0] : 'A few things aren\u2019t picked yet';
    card.appendChild(el('h2', { id: 'submit-ask-title' }, title));
    var lead;
    if (gaps.zero && !gaps.allowSend) {
      lead = 'Pick at least one character, then press Submit.';
    } else if (gaps.zero) {
      lead = 'You can go pick now, or send just your note \u2014 empty slots will be marked as remake.';
    } else if (gaps.go === 'name') {
      lead = gaps.lead || 'Add your name so Hush knows who this is.';
    } else if (gaps.missing.length === 1 && gaps.missing[0] === 'No statue/prop selected') {
      lead = 'You can pick it now, or send anyway \u2014 it will be marked as not picked.';
    } else {
      lead = 'You can pick them now, or send anyway \u2014 empty slots will be marked as remake.';
    }
    card.appendChild(el('p', { class: 'submit-ask-lead' }, lead));
    if (gaps.missing.length > 1) {
      var ul = el('ul', { class: 'submit-ask-list' });
      gaps.missing.forEach(function (m) { ul.appendChild(el('li', null, m)); });
      card.appendChild(ul);
    }
    var acts = el('div', { class: 'submit-ask-actions' });
    var pick = el('button', { type: 'button', class: 'btn', id: 'submit-ask-pick' }, gaps.pickLabel || 'Pick now');
    pick.addEventListener('click', function () { dismissSubmitAsk(); goToMissing(gaps.go); });
    acts.appendChild(pick);
    if (gaps.allowSend) {
      var send = el('button', { type: 'button', class: 'btn btn-secondary', id: 'submit-ask-send' }, 'Send anyway');
      send.addEventListener('click', function () { dismissSubmitAsk(); proceedSubmit(true); });
      acts.appendChild(send);
    }
    card.appendChild(acts);
    ov.appendChild(card);
    ov.addEventListener('click', function (ev) { if (ev.target === ov) dismissSubmitAsk(); });
    document.body.appendChild(ov);
    document.documentElement.classList.add('submit-ask-lock');
    window._hushSubmitAskEsc = function (ev) {
      if (ev.key === 'Escape') { ev.preventDefault(); dismissSubmitAsk(); }
    };
    document.addEventListener('keydown', window._hushSubmitAskEsc);
    pick.focus();
  }

  var sending = false;
  function onSubmit(e) {
    e.preventDefault();
    proceedSubmit(false);
  }
  function proceedSubmit(anyway) {
    if (sending) return;
    var f = document.getElementById('picks-form');
    if (mode === 'locked') return;
    var nameIn = f.elements.name, nameErr = document.getElementById('name-error');
    if (mode === 'name' && !nameIn.value.trim()) {
      nameErr.hidden = false; nameIn.setAttribute('aria-invalid', 'true');
      showSubmitConfirm({
        missing: ['Your name is missing'],
        go: 'name',
        allowSend: false,
        pickLabel: 'Add name',
        lead: 'Add your name so Hush knows who this is.'
      });
      return;
    }
    nameErr.hidden = true; nameIn.removeAttribute('aria-invalid');
    if (!anyway) {
      var gaps = submitGaps();
      if (gaps) { showSubmitConfirm(gaps); return; }
    }
    var data = payload();
    document.getElementById('send-error').hidden = true;
    // Honeypot: real people never see or tick this box; bots that fill every field do.
    var bot = !!(f.elements._honey && f.elements._honey.value);
    if (!FORM_TARGET || bot || PREVIEW) { if (!bot) rememberSent(data); showThanks(data); return; } // nothing is sent (admin test preview never emails)
    var btn = document.getElementById('submit');
    sending = true; btn.disabled = true; btn.textContent = 'Sending\u2026';
    var body = {
        _subject: (TEST ? '[TEST] ' : '') + 'Hush picks: ' + data.projectTitle + ' - ' + data.clientName +
          (data.clientTag ? ' #' + data.clientTag : '') + ' (' + data.project + ')',
        _template: 'box',
        _captcha: 'false',
        _honey: '',
        project: data.project,
        client_name: data.clientName,
        client_tag: data.clientTag || '(no personal link)',
        client_role: data.clientRole || '(none)',
        opinion: data.opinion || '',
        final_note: data.finalNote || '',
        notes: data.picks.filter(function (p) { return p.note; }).map(function (p) { return 'Collage ' + p.collage + ': ' + p.note; }).join(' | '),
        test: TEST ? 'yes (test submission, ignore)' : 'no',
        summary: data.summary,
        payload: 'HUSHPICKS_JSON_BEGIN ' + JSON.stringify(data) + ' HUSHPICKS_JSON_END'
    };
    lastBody = body;
    deliver(body)
      .then(function (res) { sending = false; clearOutbox(); rememberSent(data); showThanks(data); })
      .catch(function (err) {
        sending = false; btn.disabled = false; btn.textContent = 'Submit picks';
        saveOutbox(body);
        showError(err && err.message, body);
      });
  }

  // ==== DELIVERY ===========================================================
  // 1) hush-picks Worker (stores every submission; retried once on a network error, and once
  //    with only the core fields if it answers 4xx), then 2) FormSubmit email straight from the
  //    browser (retried once). Success if EITHER the Worker stored it OR the email went out.
  // On total failure the picks stay saved, the exact submission waits in a local outbox and is
  // re-sent automatically when the page is opened again / the connection comes back.
  var lastBody = null;
  var CORE_FIELDS = ['_subject', '_template', '_captcha', '_honey', 'project', 'client_name', 'client_tag', 'client_role', 'opinion', 'notes', 'test', 'summary', 'payload'];
  function withTimeout(ms) {
    if (typeof AbortController === 'undefined') return {};
    var c = new AbortController(); setTimeout(function () { c.abort(); }, ms); return { signal: c.signal };
  }
  function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function postWorker(b) {
    return fetch(PICKS_WORKER, Object.assign({
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b)
    }, withTimeout(12000))).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) { return { status: r.status, ok: r.ok && !!j.ok, j: j }; });
    }, function (e) { return { status: 0, ok: false, j: { error: (e && e.message) || 'network error' } }; });
  }
  function viaWorker(body) {
    if (!PICKS_WORKER) return Promise.resolve(null);
    return postWorker(body).then(function (r) {
      if (r.ok) return r.j;
      if (r.status === 0) return wait(1500).then(function () { return postWorker(body); }).then(function (r2) { return r2.ok ? r2.j : null; });
      if (r.status >= 400 && r.status < 500 && r.status !== 429) {   // validation: resend the core fields only
        var core = {}; CORE_FIELDS.forEach(function (k) { if (body[k] != null) core[k] = body[k]; });
        if (body.final_note) core.summary = String(core.summary || '') + ' | Final note: ' + body.final_note;
        return postWorker(core).then(function (r2) { return r2.ok ? r2.j : null; });
      }
      return null;
    });
  }
  function postFormSubmit(body) {
    var direct = Object.assign({}, body);
    if (!TEST && FORM_CC) direct._cc = FORM_CC;
    return fetch(FORM_ENDPOINT, Object.assign({
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify(direct)
    }, withTimeout(20000))).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok || !(j.success === true || j.success === 'true')) throw new Error(j.message || ('HTTP ' + r.status));
      });
    });
  }
  function viaFormSubmit(body) {
    return postFormSubmit(body).catch(function () { return wait(2000).then(function () { return postFormSubmit(body); }); });
  }
  function deliver(body) {
    return viaWorker(body).then(function (w) {
      if (w && w.relayed) return { stored: true, emailed: true };
      return viaFormSubmit(body).then(function () { return { stored: !!(w && w.stored), emailed: true }; }, function (err) {
        if (w && w.stored) return { stored: true, emailed: false };   // saved by the Worker: counts as sent
        throw err;
      });
    });
  }
  var outboxKey = function () { return storeKey + ':outbox'; };
  function saveOutbox(body) { try { localStorage.setItem(outboxKey(), JSON.stringify({ at: new Date().toISOString(), body: body })); } catch (e) {} }
  function clearOutbox() { try { localStorage.removeItem(outboxKey()); } catch (e) {} }
  var outboxBusy = false;
  function retryOutbox() {
    if (outboxBusy || PREVIEW || !FORM_TARGET) return;
    var ob = null; try { ob = JSON.parse(localStorage.getItem(outboxKey()) || 'null'); } catch (e) {}
    if (!ob || !ob.body) return;
    outboxBusy = true;
    deliver(ob.body).then(function () {
      outboxBusy = false; clearOutbox();
      var err = document.getElementById('send-error'); if (err) err.hidden = true;
      flashPickToast(null, { t: 'Your picks were sent to Hush \u2014 all good!', e: '\u2705' }, 3200);
    }, function () { outboxBusy = false; });
  }
  function mailtoFor(body) {
    var txt = (body.summary || '') + (body.final_note ? '\n\nFinal note: ' + body.final_note : '') +
      '\n\n(' + (body.client_name || '') + ' #' + (body.client_tag || '') + ', ' + (body.project || '') + ')';
    return 'mailto:hushgazer@gmail.com?subject=' + encodeURIComponent(body._subject || 'Hush picks') + '&body=' + encodeURIComponent(txt.slice(0, 1600));
  }

  function resetAll() {
    collages.forEach(function (c, i) { picks[i] = []; syncCollageUI(i); });
    lineupOrder = emptySlots();
    statueOrder = emptySlots(statueSlots);
    save();
    try { localStorage.removeItem(storeKey); localStorage.removeItem(storeKey + ':notes'); } catch (e) {}
    notes = []; document.querySelectorAll('.note-field textarea').forEach(function (t) { t.value = ''; });
    document.getElementById('overall').value = '';
    dismissCelebrate();
    dismissSubmitAsk();
    document.getElementById('confirm').hidden = true;
    document.getElementById('send-error').hidden = true;
    document.getElementById('name-error').hidden = true;
    var sb = document.getElementById('submit'); sb.textContent = 'Submit picks';
    renderSummary();
  }

  function clearTest() {
    resetAll();
    var f = document.getElementById('picks-form'); if (mode === 'name') f.elements.name.value = '';
    var sb = document.getElementById('submit'); sb.disabled = true;
    window.scrollTo(0, 0);
  }
  function testBanner() {
    if (ADMIN) { window.HushAdmin.testBanner(peopleOf(project || {}), { onClear: clearTest }); return; }
    document.body.classList.add('test-mode');
    var bar = el('div', { class: 'test-banner', role: 'status', id: 'test-banner' });
    var w = el('div', { class: 'wrap' });
    w.appendChild(el('strong', null, 'TEST MODE \u00b7 submissions are marked as tests'));
    var acts = el('span', { class: 'tb-actions' });
    var clr = el('button', { type: 'button', id: 'test-clear' }, 'Clear my picks');
    clr.addEventListener('click', function () {
      resetAll();
      var f = document.getElementById('picks-form'); if (mode === 'name') f.elements.name.value = ''; // (form.reset is shadowed by the #reset button)
      window.scrollTo(0, 0);
    });
    acts.appendChild(clr);
    var q = new URLSearchParams(location.search); q.set('test', '0');
    acts.appendChild(el('a', { href: '?' + q.toString(), id: 'test-exit' }, 'Exit test mode'));
    w.appendChild(acts); bar.appendChild(w);
    document.body.insertBefore(bar, document.body.firstChild);
  }

  // ==== PEDS / STATUE TABS =================================================
  function statueNudge() {
    switchPart('statue', true);
    var soon = !statueCount();
    flashPickToast(null, { t: soon ? 'Almost done! Statue options are coming soon' : 'Almost done! Pick your statue next', e: '\ud83d\uddff' }, 2600);
    var need = document.getElementById('need');
    if (need) {
      need.textContent = soon ? 'Your ' + filledCount() + ' ped picks are saved. Statue options are coming soon \u2014 you can submit once you\u2019ve picked a statue.'
        : 'Almost done! Pick your statue on the Statue tab, then press Submit.';
      need.classList.add('need-hint');
    }
  }
  function stickyTop() {
    var t = 0;
    ['admin-bar', 'test-banner'].forEach(function (id) {
      var e = document.getElementById(id); if (!e) return;
      var r = e.getBoundingClientRect(); if (r.height && r.top <= 1) t = Math.max(t, r.bottom);
    });
    return Math.max(0, Math.round(t));
  }
  function placeTabs() {
    var tabs = document.getElementById('part-tabs'); if (tabs) tabs.style.top = stickyTop() + 'px';
  }
  function switchPart(p, scroll) {
    if (!hasStatue()) return;
    view = p === 'statue' ? 'statue' : 'peds';
    app.setAttribute('data-view', view);
    document.querySelectorAll('#part-tabs .part-tab').forEach(function (b) {
      var on = b.getAttribute('data-part') === view;
      b.classList.toggle('is-on', on); b.setAttribute('aria-selected', on ? 'true' : 'false'); b.tabIndex = on ? 0 : -1;
    });
    if (scroll) {
      var anchor = document.getElementById('part-anchor');
      if (anchor) {
        var y = anchor.getBoundingClientRect().top + window.pageYOffset - stickyTop();
        if (window.pageYOffset > y + 2 || window.pageYOffset < y - window.innerHeight * 0.5) window.scrollTo({ top: Math.max(0, y), behavior: 'smooth' });
      }
    }
  }
  function updateTabs() {
    if (!hasStatue()) return;
    var pc = document.getElementById('pt-peds-n'), sc = document.getElementById('pt-statue-n');
    if (pc) pc.textContent = filledCount() + ' of ' + packSize + ' picked';
    if (sc) sc.textContent = statueFilled() + ' of ' + statueSlots + ' picked';
    var sb = document.querySelector('#part-tabs .part-tab[data-part="statue"]');
    if (sb) sb.classList.toggle('is-done', statueFilled() >= 1);
    var pb = document.querySelector('#part-tabs .part-tab[data-part="peds"]');
    if (pb) pb.classList.toggle('is-done', filledCount() >= packSize);
  }
  function buildTabs() {
    var anchor = el('div', { id: 'part-anchor', 'aria-hidden': 'true' });
    var tabs = el('div', { class: 'part-tabs', id: 'part-tabs', role: 'tablist', 'aria-label': 'What you are picking' });
    [['peds', 'Peds', 'pt-peds-n'], ['statue', 'Statue', 'pt-statue-n']].forEach(function (t) {
      var b = el('button', { type: 'button', role: 'tab', class: 'part-tab', id: 'tab-' + t[0], 'data-part': t[0], 'aria-controls': 'collages' });
      b.appendChild(el('span', { class: 'pt-name' }, t[1]));
      b.appendChild(el('span', { class: 'pt-n', id: t[2] }, ''));
      b.addEventListener('click', function () { switchPart(t[0], true); });
      b.addEventListener('keydown', function (ev) {
        if (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') {
          ev.preventDefault(); var to = t[0] === 'peds' ? 'statue' : 'peds'; switchPart(to, false);
          document.getElementById('tab-' + to).focus();
        }
      });
      tabs.appendChild(b);
    });
    tabs.appendChild(el('span', { class: 'pt-hint' }, 'Pick ' + packSize + ' peds, then ' + statueSlots + ' statue'));
    app.insertBefore(tabs, app.firstChild);
    app.insertBefore(anchor, tabs);
    var raf = 0;
    function onScroll() { if (!raf) raf = requestAnimationFrame(function () { raf = 0; placeTabs(); }); }
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    setTimeout(placeTabs, 0); setTimeout(placeTabs, 600);
    // Links to a collage on the other tab (summary, opinions) switch tabs first.
    document.addEventListener('click', function (ev) {
      var a = ev.target.closest && ev.target.closest('a[href^="#collage-"]'); if (!a) return;
      var n = Number(a.getAttribute('href').slice(9)) - 1;
      if (n >= 0 && n < collages.length && partOf(n) !== view) switchPart(partOf(n), false);
    }, true);
    switchPart('peds', false);
  }
  // Statue part with no statue collages (yet): friendly placeholder on the Statue tab.
  function renderStatueSoon() {
    var list = document.getElementById('collages'), old = document.getElementById('statue-soon');
    if (statueCount()) { if (old) old.remove(); return; }
    if (old) return;
    var box = el('div', { class: 'statue-soon', id: 'statue-soon', 'data-part': 'statue', role: 'status' });
    box.appendChild(el('p', { class: 'statue-soon-emoji', 'aria-hidden': 'true' }, '\ud83d\uddff\u2728'));
    box.appendChild(el('h2', null, 'Statue prop options coming soon'));
    box.appendChild(el('p', null, 'Hush is still finishing the statue prop designs. Your ped picks are saved on this device \u2014 come back here to pick ' +
      (statueSlots === 1 ? '1 statue' : statueSlots + ' statues') + ', then press Submit.'));
    var back = el('button', { type: 'button', class: 'btn btn-secondary' }, '\u2190 Back to peds');
    back.addEventListener('click', function () { switchPart('peds', true); });
    box.appendChild(back);
    list.appendChild(box);
  }

  function setupFinalNote() {
    var f = document.getElementById('opinion-field'), ta = document.getElementById('overall');
    if (!f || !ta || (!finalNoteOn && !isAdvisor())) return;
    f.hidden = false; f.classList.add('final-note-field');
    var lab = f.querySelector('label');
    if (lab) lab.textContent = isAdvisor() ? 'Your overall opinion \u2014 anything else for Hush? (optional)' : 'Anything else? Leave a final note for Hush (optional)';
    ta.setAttribute('placeholder', 'Changes you\u2019d like, what you loved, anything else\u2026');
    if (!f.querySelector('.final-note-hint')) f.appendChild(el('p', { class: 'final-note-hint' }, 'Hush reads every note before the next round.'));
    if (!isAdvisor()) ta.addEventListener('input', save);
  }

  // ==== BATCH GROUPS ========================================================
  function setGroupOpen(g, open) {
    var body = g.querySelector('.batch-body'), t = g.querySelector('.batch-toggle');
    if (!body || !t) return;
    body.hidden = !open; g.classList.toggle('is-collapsed', !open);
    t.setAttribute('aria-expanded', open ? 'true' : 'false');
    var tx = t.querySelector('.batch-toggle-tx'); if (tx) tx.textContent = open ? 'Hide' : 'Show';
  }
  function expandFor(i) {
    var sec = document.getElementById('collage-' + (i + 1)); if (!sec) return;
    var g = sec.closest && sec.closest('.batch-group'); if (g && g.classList.contains('is-collapsed')) setGroupOpen(g, true);
  }
  var groupN = 0;
  function batchGroup(b, part, count) {
    var g = el('div', { class: 'batch-group', 'data-batch': b ? String(b.id) : '' });
    if (hasStatue()) g.setAttribute('data-part', part);
    var bodyId = 'batch-body-' + (++groupN);
    var body = el('div', { class: 'batch-body', id: bodyId });
    if (b) {
      var head = el('div', { class: 'batch-head' });
      var title = (typeof b.title === 'string' && b.title.trim()) ? b.title.trim() : 'Batch ' + b.id;
      var what = count + ' ' + (part === 'statue' ? (count === 1 ? 'statue collage' : 'statue collages') : (count === 1 ? 'collage' : 'collages'));
      if (b.collapsed) {
        var t = el('button', { type: 'button', class: 'batch-toggle', 'aria-expanded': 'true', 'aria-controls': bodyId });
        t.appendChild(el('span', { class: 'batch-chev', 'aria-hidden': 'true' }, '\u25b8'));
        t.appendChild(el('span', { class: 'batch-title' }, title));
        t.appendChild(el('span', { class: 'batch-count' }, what));
        t.appendChild(el('span', { class: 'batch-toggle-tx' }, 'Hide'));
        t.addEventListener('click', function () { setGroupOpen(g, g.classList.contains('is-collapsed')); });
        head.appendChild(t);
      } else {
        head.appendChild(el('h2', { class: 'batch-title' }, title));
        head.appendChild(el('span', { class: 'batch-count' }, what));
      }
      g.appendChild(head);
      if (typeof b.note === 'string' && b.note.trim()) {
        var nb = el('p', { class: 'batch-note' + (b.collapsed ? ' batch-note-quiet' : '') });
        if (!b.collapsed) nb.appendChild(el('span', { class: 'batch-note-ico', 'aria-hidden': 'true' }, '\u2728'));
        nb.appendChild(document.createTextNode(b.note.trim()));
        (b.collapsed ? body : g).appendChild(nb);
      }
    }
    g.appendChild(body);
    return g;
  }

  function fail(msg) { app.textContent = ''; app.appendChild(el('p', { class: 'error' }, msg)); }

  // ==== HIDDEN PROJECTS ================================================
  // "hidden": true in projects/projects.json (or not listed there) -> clients get a
  // polite "not available" page. Hush (signed in on /admin/, see assets/admin.js)
  // still sees the project, with the admin bar on top.
  function unavailable() {
    var main = document.querySelector('main'); main.textContent = '';
    main.appendChild(el('h1', { id: 'title' }, 'This project isn\u2019t available right now'));
    main.appendChild(el('p', { class: 'lead', id: 'unavailable' }, 'The collages for this project have been taken down or aren\u2019t ready yet. If you were expecting to make your picks here, please contact Hush Media Creations for an up-to-date link.'));
    var p = el('p'); p.appendChild(el('a', { href: root }, 'Go to the Hush Media Creations home page')); main.appendChild(p);
    var bar = document.querySelector('.bar'); if (bar) bar.remove();
    document.title = 'Not available \u00b7 Hush Media Creations';
  }
  function listing() {
    return fetch(root + 'projects/projects.json', { cache: 'no-cache' })
      .then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
      .then(function (d) { return { entry: (d.projects || []).filter(function (x) { return x && x.slug === slug; })[0] || null }; },
            function () { return null; });   // listing unavailable: don't block the page
  }

  if (!slug || !/^[a-z0-9-]+$/i.test(slug)) { fail('Project not found. Check the link you were sent.'); return; }
  var listed = null;
  listing().then(function (l) {
    listed = l;
    if (l && (!l.entry || l.entry.hidden) && !ADMIN) { unavailable(); return; }
    return fetch(root + 'projects/' + slug + '/project.json', { cache: 'no-cache' })
    .then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
    .then(function (p) { return resolveClient(p).then(function (m) { mode = m; return p; }); })
    .then(function (p) {
      if (ADMIN) window.HushAdmin.projectBar(slug, p.title || slug, listed ? listed.entry : { slug: slug });
      project = p;
      var ps = Number(p.packSize != null ? p.packSize : p.slots);
      packSize = (ps >= 1 && ps === (ps | 0) && ps <= 40) ? ps : 8;
      // Optional "parts": {"peds": {"slots": 7}, "statue": {"slots": 1}} (number shorthand ok).
      if (p.parts && typeof p.parts === 'object') {
        var slotsOf = function (x) {
          var n = Number(x && typeof x === 'object' ? x.slots : x);
          return n >= 0 && n === (n | 0) && n <= 40 ? n : null;
        };
        parts = p.parts;
        var pn = slotsOf(p.parts.peds); if (pn) packSize = pn;
        var sn = p.parts.statue ? slotsOf(p.parts.statue) : 0;
        statueSlots = sn == null ? 1 : sn;
      }
      // Clients never see collages marked hidden in project.json; admin still does (greyed).
      var raw = p.collages || [];
      // Optional batch/section dividers: a collage with "section": "Heading" (and optional
      // "sectionNote") starts a new section; later collages inherit it until the next one.
      // Resolved before hiding so a hidden first collage never drops its section's heading.
      var curSec = null;
      raw.forEach(function (c) {
        if (!c) return;
        if (typeof c.section === 'string' && c.section.trim()) {
          curSec = { title: c.section.trim(), note: typeof c.sectionNote === 'string' ? c.sectionNote.trim() : '' };
        }
        Object.defineProperty(c, '_section', { value: curSec, enumerable: false, configurable: true, writable: true });
      });
      collages = ADMIN ? raw.slice() : raw.filter(function (c) { return c && !c.hidden; });
      batchDefs = (Array.isArray(p.batches) ? p.batches : []).filter(function (b) { return b && b.id != null; });
      if (batchDefs.length) {   // batch order first, then project.json order (drafts re-map by file name)
        var rank = function (c) { var b = batchOf(c); return b ? batchDefs.indexOf(b) : batchDefs.length; };
        collages = collages.map(function (c, k) { return { c: c, k: k }; })
          .sort(function (a, b) { return rank(a.c) - rank(b.c) || a.k - b.k; }).map(function (x) { return x.c; });
        collages.forEach(function (c) {
          var b = batchOf(c);
          Object.defineProperty(c, '_lazy', { value: !!(b && b.collapsed), enumerable: false, configurable: true, writable: true });
        });
      }
      finalNoteOn = p.finalNote !== false;
      loadHushSubs();   // Hush: client picks previews (top of page) + Delete guard
      picks = collages.map(function () { return []; });
      lineupOrder = emptySlots();
      statueOrder = emptySlots(statueSlots);
      if (mode !== 'locked') load();
      document.title = p.title + ' — Pick your characters · Hush Media Creations';
      document.getElementById('title').textContent = p.title;
      if (p.description) document.getElementById('desc').textContent = p.description;
      // Optional per-project info callout ("note" in project.json), shown as plain text near the top.
      if (typeof p.note === 'string' && p.note.trim()) {
        var nt = document.createElement('aside');
        nt.className = 'project-note'; nt.id = 'project-note'; nt.setAttribute('role', 'note');
        var ni = document.createElement('span'); ni.className = 'project-note-ico'; ni.setAttribute('aria-hidden', 'true'); ni.textContent = '\u2139\ufe0f';
        var nx = document.createElement('p'); nx.textContent = p.note.trim();
        nt.appendChild(ni); nt.appendChild(nx);
        var dsc = document.getElementById('desc'); dsc.parentNode.insertBefore(nt, dsc.nextSibling);
      }
      if (parts) {   // "How it works" for parts projects (hard limit, maybe a statue)
        var how = document.querySelector('.howto');
        if (how) {
          how.textContent = '';
          how.appendChild(el('strong', null, 'How it works: '));
          how.appendChild(document.createTextNode('tap up to ' + packSize + ' peds you like (tap again to unpick)' +
            (hasStatue() ? ', then open the Statue tab and pick ' + (statueSlots === 1 ? '1 statue' : statueSlots + ' statues') : '') +
            '. Your picks fill the pack slots at the bottom; leave a ped slot empty for a remake. Then press '));
          how.appendChild(el('strong', null, 'Submit picks'));
          how.appendChild(document.createTextNode('.'));
        }
      }
      if (hasStatue()) buildTabs();
      var list = document.getElementById('collages');
      var lastSec = null, secN = 0, target = list, lastKey = null, groups = [];
      collages.forEach(function (c, i) {
        if (batchDefs.length) {   // one group per (batch, part) run
          var bk = batchOf(c), key = (bk ? String(bk.id) : '') + '|' + partOf(i);
          if (key !== lastKey) {
            lastKey = key; lastSec = null; secN = 0;
            var cnt = 0; collages.forEach(function (x, j) { if (batchOf(x) === bk && partOf(j) === partOf(i)) cnt++; });
            var g = batchGroup(bk, partOf(i), cnt); list.appendChild(g); groups.push({ g: g, b: bk });
            target = g.querySelector('.batch-body');
          }
        }
        if (c._section && c._section !== lastSec) {
          lastSec = c._section; secN++;
          var dv = document.createElement('div');
          dv.className = 'section-divider'; dv.setAttribute('role', 'separator');
          if (hasStatue()) dv.setAttribute('data-part', partOf(i));
          if (secN > 1) dv.classList.add('section-divider-next');
          var dh = document.createElement('h2'); dh.className = 'section-title'; dh.textContent = c._section.title;
          dv.appendChild(dh);
          if (c._section.note) { var dn = document.createElement('p'); dn.className = 'section-note'; dn.textContent = c._section.note; dv.appendChild(dn); }
          target.appendChild(dv);
        }
        target.appendChild(renderCollage(c, i));
      });
      groups.forEach(function (x) { if (x.b && x.b.collapsed) setGroupOpen(x.g, false); });
      if (batchDefs.length) document.addEventListener('click', function (ev) {   // links into a collapsed batch open it
        var a = ev.target.closest && ev.target.closest('a[href^="#collage-"]'); if (!a) return;
        var n = Number(a.getAttribute('href').slice(9)) - 1; if (n >= 0 && n < collages.length) expandFor(n);
      }, true);
      if (hasStatue()) renderStatueSoon();
      if (mode === 'locked') {
        app.classList.add('locked');
        document.querySelector('.bar').classList.add('locked-bar');
        syncBarPad();
        document.querySelector('.howto').hidden = true;
        document.getElementById('gate').hidden = ADMIN;   // Hush's admin view: no "personal link" notice
        list.querySelectorAll('.opt').forEach(function (b) { b.disabled = true; });
        list.querySelectorAll('.status').forEach(function (s) { s.textContent = 'View only'; });
        if (PREVIEW) {   // test mode "View as Hush": say why there is no Submit here
          var hn = el('p', { class: 'preview-hush-note', id: 'preview-hush-note', role: 'status' },
            'Admin view is view-only: no picking or Submit here. Switch to a client in the orange Test mode bar to try picking and Submit (nothing is sent).');
          list.parentNode.insertBefore(hn, list);
        }
        if (TEST) testBanner();
        return;
      }
      if (mode === 'client') {
        var badge = document.getElementById('client-badge');
        badge.textContent = (PREVIEW ? 'Previewing as ' : 'Picking as ') + client.name + (client.role === 'advisor' ? ' \u00b7 your opinion goes to the decision maker' : ''); badge.hidden = false;
        if (window.HushWho && !PREVIEW && !new URLSearchParams(location.search).get('c')) {
          var sw = el('button', { type: 'button', class: 'who-switch', id: 'who-switch' }, 'Not you?');
          sw.addEventListener('click', function () { window.HushWho.reset(); });
          badge.appendChild(sw);
        }
        if (isAdvisor()) {
          document.getElementById('opinion-field').hidden = false;
          document.getElementById('overall').addEventListener('input', save);
        }
      } else {
        document.getElementById('name-field').hidden = false;
      }
      setupFinalNote();
      collages.forEach(function (c, i) { if (picks[i] && picks[i].length) { syncCollageUI(i); } });
      renderSummary();
      setupBarCompact();
      restoreClientPicks();
      document.getElementById('picks-form').addEventListener('submit', onSubmit);
      setTimeout(retryOutbox, 1500); window.addEventListener('online', retryOutbox);
      document.getElementById('reset').addEventListener('click', resetAll);
      var nm = document.getElementById('picks-form').elements.name;
      nm.addEventListener('input', function () {
        if (nm.value.trim()) { document.getElementById('name-error').hidden = true; nm.removeAttribute('aria-invalid'); }
      });
      if (TEST) testBanner();
    })
    .catch(function () { fail('Could not load this project. Check the link you were sent.'); });
  });
})();
