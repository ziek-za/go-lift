import {
  BAR, PLATES, PLATE_COLOUR, MAINS, WAVE, ACCESSORIES, PREP,
  CORE_TRACKS, CORE_LEVEL_UP, CORE_ROTATION, CORE_START,
  DAYS, ADHOC_FOCUS, REST, REST_FLOOR, SHORT_REST_PATTERNS, RECOVERY_WINDOW_H, CLUBS,
  GLOSSARY, CUES, howToUrl, PHRASES, MISS_PHRASES, RPE_SCALE, slotsFor,
  VOLUME_TARGET, MUSCLE_OF, SEED_RECORDS, BUILD, FINISH_LINES, REHAB, CARDIO
} from './data.js';

/* ═══ storage ═══════════════════════════════════════════════ */

const DB_NAME = 'lift', STORE = 'kv';
let db, S, fileHandle = null;

const open = () => new Promise((res, rej) => {
  const r = indexedDB.open(DB_NAME, 1);
  r.onupgradeneeded = () => r.result.createObjectStore(STORE);
  r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
});
const get = k => new Promise((res, rej) => {
  const t = db.transaction(STORE, 'readonly').objectStore(STORE).get(k);
  t.onsuccess = () => res(t.result); t.onerror = () => rej(t.error);
});
const put = (k, v) => new Promise((res, rej) => {
  const t = db.transaction(STORE, 'readwrite').objectStore(STORE).put(v, k);
  t.onsuccess = () => res(); t.onerror = () => rej(t.error);
});
const save = () => put('state', S);

/* ═══ helpers ═══════════════════════════════════════════════ */

const $ = (s, r = document) => r.querySelector(s);
/* Dates are handled entirely in local time. toISOString() converts to UTC,
   which in SAST (UTC+2) rolls midnight back to the previous day and quietly
   shifts the whole cycle by a week. */
const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const parseDay = ds => new Date(ds + 'T12:00');
const today = () => iso(new Date());
const round = (w, step = 2.5) => Math.max(step, Math.round(w / step) * step);
/* Barbell loads land on multiples of 5. Anything ending in 2.5 or 7.5 means
   fishing for the small plates between every set, which is not worth the
   precision it buys. Dumbbells, cables and machines keep their own steps. */
const BAR_STEP = 5;
const barRound = w => round(w, BAR_STEP);
const e1rm = (w, r) => w * (1 + Math.min(r, 12) / 30);
const mmss = s => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
/* Past an hour the minutes need padding, or the session clock reads 1:5:00
   at sixty-five minutes. mmss cannot do it — a rest timer wants 5:00, not
   05:00 — so the clock gets its own formatter. */
const hms = s => {
  const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60;
  return (h ? `${h}:${String(m).padStart(2, '0')}` : String(m)) + ':' + String(s % 60).padStart(2, '0');
};

function mondayOf(d) { const x = new Date(d); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); x.setHours(0, 0, 0, 0); return x; }
const calendarWeeksApart = ds =>
  Math.round((mondayOf(parseDay(ds)) - mondayOf(parseDay(S.cycleStart))) / 6048e5);

/* The wave advances on weeks you trained, not on weeks that merely passed.
   Counted off the calendar it marched on through a ten-day layoff and put the
   heaviest week of the block on the first day back — which is what happened
   on 26 October, and why the easy toggle had to be reached for by hand.

   A week counts once however many sessions are in it, unplanned sessions do
   not count (they are not the programme), and weeks before the cycle started
   are ignored. Someone who never misses a week sees no difference at all. */
function trainedWeeksBefore(ds) {
  const here = mondayOf(parseDay(ds)).getTime();
  const from = mondayOf(parseDay(S.cycleStart)).getTime();
  const weeks = new Set();
  for (const s of S.sessions || []) {
    if (!s.done || s.adhoc) continue;
    const m = mondayOf(parseDay(s.date)).getTime();
    if (m >= from && m < here) weeks.add(m);
  }
  return weeks.size;
}

/* Never ahead of the calendar — a week cannot have been trained before it
   arrived — so this only ever holds the wave back, never pushes it on. */
const weeksApart = ds => Math.min(calendarWeeksApart(ds), trainedWeeksBefore(ds));

function weekIndex(ds) { const w = weeksApart(ds); return ((w % 4) + 4) % 4; }
function cycleNo(ds) { return Math.floor(weeksApart(ds) / 4) + 1; }

/* How many weeks the wave is behind the calendar, i.e. how much was missed. */
const weeksHeldBack = ds => Math.max(0, calendarWeeksApart(ds) - weeksApart(ds));

function toast(m) {
  const t = $('#toast'); t.textContent = m; t.classList.add('on');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('on'), 2400);
}

function plateSplit(total) {
  let side = (total - BAR) / 2;
  if (side < 0) return { over: true };
  const out = [];
  for (const p of PLATES) while (side >= p - 1e-9) { out.push(p); side = +(side - p).toFixed(3); }
  return { side: out, rem: side };
}

/* ═══ seed ══════════════════════════════════════════════════ */

function seed() {
  const st = {
    v: 2, created: today(), cycleStart: iso(mondayOf(new Date())),
    club: 'Foreshore', clubW: {}, clubOut: {}, records: {}, mains: {}, acc: {}, runs: [],
    coreSeen: [], mobSeen: [], sessions: [], lastSync: null,
    settings: { swaps: {}, coreStart: 'advanced' }
  };
  for (const [k, m] of Object.entries(MAINS)) st.mains[k] = { tm: m.tm, misses: 0, hist: [] };
  for (const [k, r] of Object.entries(SEED_RECORDS)) st.records[k] = JSON.parse(JSON.stringify(r));
  st.coreLevel = {};
  for (const t of CORE_TRACKS) st.coreLevel[t.id] = Math.min(CORE_START.advanced.rung, t.levels.length - 1);
  for (const [k, a] of Object.entries(ACCESSORIES))
    st.acc[k] = { w: a.w, reps: a.reps, misses: 0, hist: [], lastDone: null };
  return st;
}

/* ═══ rest ══════════════════════════════════════════════════ */

function restFor(item, set) {
  /* Straight into the drop set: the pause is only the time it takes to
     move the pin or pick up the lighter dumbbells. */
  const nextSet = item.sets && item.sets[item.sets.indexOf(set) + 1];
  if (nextSet && nextSet.drop && !set.warm) return REST.dropGap;
  let r;
  if (item.kind === 'rehab') return REST.rehab;
  if (item.kind === 'core') r = REST.core;
  else if (item.kind === 'main') {
    const pct = set.w / (S.mains[item.ref]?.tm || set.w);
    r = set.warm ? REST.warm : set.backoff ? REST.backoff
      : pct >= 0.85 ? REST.mainHeavy : REST.mainMid;
  } else {
    const a = ACCESSORIES[item.ref] || {};
    /* Pattern alone says a leg extension is a squat and a pec deck is a press,
       which handed single-joint isolations two minutes of compound rest. The
       `iso` flag on those exercises puts them back where they belong. */
    const compound = !a.iso && ['squat', 'hinge', 'hpush', 'vpush', 'hpull', 'vpull'].includes(a.pattern);
    r = SHORT_REST_PATTERNS.includes(a.pattern) ? REST.smallMuscle
      : set.target > 12 ? REST.highRep : compound ? REST.compound : REST.isolation;
  }
  if (set.warm) r = REST.warm;
  if (set.reps != null && set.reps < set.target) r += 30;
  if (set.rpe >= 9.5) r += 60;
  return Math.max(REST_FLOOR, r);
}

/* Rough clock for a session: work plus prescribed rest, so the estimate
   moves when the app trims sets rather than staying a decorative number. */
/* Items that are a checklist rather than sets: warm-up prep, mobility, and
   since v51 the stair stepper. */
const isList = it => it.kind === 'mobility' || it.kind === 'prep' || it.kind === 'cardio';
const workSecs = (it, set) => it.unit === 'secs' ? set.target : Math.max(25, set.target * 4);
const SETUP_SECS = 45;   // finding the thing, loading it, waiting for someone to finish

function estimateMinutes(sess) {
  let s = 0;
  for (const it of sess.items) {
    if (isList(it)) { s += it.list.reduce((t, m) => t + m.secs, 0); continue; }
    for (const set of it.sets) s += workSecs(it, set) + restFor(it, set);
    s += SETUP_SECS;
  }
  return Math.round(s / 60);
}

/* ═══ finish estimate ═══════════════════════════════════════
   v50. How long the rest of a session will take, from how long you actually
   take. Two sources, best first:

   · per exercise — the gap between one logged set and the next is that set's
     real cost: the rest before it, setting up, doing it. Averaged per set over
     your last five sessions with that exercise. Sets started this from v50 on.
   · until an exercise has that, the book estimate (work + prescribed rest +
     setup) scaled by how your whole sessions have run against the book — per
     training day where there are a few to go on (Wednesdays run long against
     the book, Fridays short), otherwise across the last ten.

   Live: the time since your last logged set comes off the next set's cost, so
   the finish time holds steady while you rest and pulls in when you are
   quicker than usual. */
const paceKey = it => `${it.kind}:${it.ref}`;
const MAX_GAP = 8 * 60e3;   // a phone call is not part of the next set
let paceCache = null;

function paceTable() {
  const done = S.sessions.filter(x => x.done && !x.adhoc);
  const key = done.length + ':' + (done.at(-1)?.completedAt || '') + ':' + (done.at(-1)?.duration || '');
  if (paceCache?.key === key) return paceCache;
  const samples = {}, ratios = [], byDay = {};
  for (const ss of done.slice(-40)) {
    const logged = [];
    for (const it of ss.items) for (const x of it.sets || []) if (x.reps != null && x.at) logged.push({ it, at: x.at });
    logged.sort((a, b) => a.at - b.at);
    const per = new Map();
    for (let i = 1; i < logged.length; i++) {
      const gap = logged[i].at - logged[i - 1].at;
      if (gap <= 0 || gap > MAX_GAP) continue;
      const p = per.get(logged[i].it) || { ms: 0, n: 0 };
      p.ms += gap; p.n++; per.set(logged[i].it, p);
    }
    for (const [it, p] of per) (samples[paceKey(it)] ||= []).push(p.ms / 1000 / p.n);
    /* The whole session against the book, counting only what was done. */
    if (ss.duration >= 30 * 60) {
      let est = 0;
      for (const it of ss.items) {
        if (isList(it)) { est += (it.list || []).filter(m => (it.doneIds || []).includes(m.id)).reduce((t, m) => t + m.secs, 0); continue; }
        const did = (it.sets || []).filter(x => x.reps != null);
        if (!did.length) continue;
        est += SETUP_SECS + did.reduce((t, x) => t + workSecs(it, x) + restFor(it, x), 0);
      }
      if (est > 600) { ratios.push(ss.duration / est); (byDay[ss.dayKey] ||= []).push(ss.duration / est); }
    }
  }
  const median = a => { const b = [...a].sort((x, y) => x - y); return b.length ? b[b.length >> 1] : null; };
  const pace = {};
  for (const [k, v] of Object.entries(samples)) pace[k] = median(v.slice(-5));
  const clampR = r => Math.min(2, Math.max(0.7, r || 1));
  const ratio = clampR(median(ratios.slice(-10)));
  const dayRatio = {};
  for (const [d, v] of Object.entries(byDay)) if (v.length >= 2) dayRatio[d] = clampR(median(v.slice(-4)));
  paceCache = { key, pace, ratio, dayRatio };
  return paceCache;
}

function remainingSecs(sess, now = Date.now()) {
  const { pace, ratio: all, dayRatio } = paceTable();
  const ratio = dayRatio[sess.dayKey] || all;
  let s = 0, lastAt = 0, nextCost = null;
  for (const it of sess.items) for (const x of it.sets || []) if (x.reps != null && x.at > lastAt) lastAt = x.at;
  for (const it of sess.items) {
    if (isList(it)) {
      s += it.list.filter(m => !(it.doneIds || []).includes(m.id)).reduce((t, m) => t + m.secs, 0); continue;
    }
    const left = it.sets.filter(x => x.reps == null);
    if (!left.length) continue;
    const p = pace[paceKey(it)], started = left.length < it.sets.length;
    for (const set of left) {
      const c = p || (workSecs(it, set) + restFor(it, set)) * ratio;
      if (nextCost == null) nextCost = c;
      s += c;
    }
    if (!p && !started) s += SETUP_SECS * ratio;
  }
  /* You are already some way into the next set's cost. */
  if (lastAt && nextCost != null) s -= Math.min((now - lastAt) / 1000, nextCost);
  return Math.max(0, Math.round(s));
}

const clockTime = ms => new Date(ms).toLocaleTimeString('en-ZA', { hour: '2-digit', minute: '2-digit', hour12: false });

function etaText(sess) {
  if (sess.duration) return 'took ' + Math.round(sess.duration / 60) + ' min';
  const left = remainingSecs(sess);
  if (!(S.active && S.active.id === sess.id)) return 'about ' + Math.round(left / 60) + ' min';
  if (!left) return 'all sets logged';
  const end = Date.now() + left * 1000;
  let t = `done ≈ ${clockTime(end)} · ${Math.round(left / 60)} min left`;
  if (S.active.plan) {
    const d = Math.round((S.active.plan - end) / 60e3);
    if (Math.abs(d) >= 3) t += ` · ${Math.abs(d)} min ${d > 0 ? 'ahead' : 'behind'}`;
  }
  return t;
}

function paintEta() {
  const el = $('#eta'), sess = $('#v-today')?._sess;
  if (!el || !sess || VIEW !== 'today') return;
  el.textContent = etaText(sess);
}

/* Every clock stores an absolute deadline rather than counting a variable
   down. Android throttles or suspends setInterval when the screen locks, so
   anything decrementing per tick loses time; recomputing from Date.now()
   survives a locked phone, a backgrounded app, even a killed process. */

let timer = null;

function startRest(secs, label, next) {
  clearInterval(timer?.h);
  timer = { endAt: Date.now() + secs * 1000, label, fired: false, next: next || null };
  S.restEnd = timer.endAt; S.restLabel = label; S.restNext = timer.next; save();
  timer.h = setInterval(paintRest, 250);
  paintRest();
}

function paintRest() {
  const bar = $('#timerbar');
  if (!timer) { bar.classList.remove('on'); return; }
  const left = Math.round((timer.endAt - Date.now()) / 1000);
  if (left <= 0) {
    if (!timer.fired) {
      timer.fired = true;
      if (navigator.vibrate) navigator.vibrate([120, 80, 120]);
      notify('Rest done', timer.label);
      toast('Rest done');
    }
    const { next, endAt } = timer;
    stopRest();
    autoStartNext(next, endAt);
    return;
  }
  bar.classList.add('on');
  bar.innerHTML = `<span class="mono">${mmss(left)}</span>
    <span class="lb">${timer.label}</span><button class="skip">Skip</button>`;
}

function stopRest() {
  clearInterval(timer?.h);
  timer = null;
  S.restEnd = null; S.restLabel = null; S.restNext = null; save();
  $('#timerbar').classList.remove('on');
}

/* A rest interval that ends while the screen is off is useless unless the
   phone says something. Opt-in; degrades to vibration alone. */
function notify(title, body) {
  try {
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    if (document.visibilityState === 'visible') return;
    new Notification(title, { body, icon: './icon-192.png', tag: 'load-rest' });
  } catch (e) { /* unsupported */ }
}

function resumeRest() {
  /* A rest that ran out while the app was closed still starts the next set,
     timed from when the rest ended. */
  if (S.restEnd && S.restEnd <= Date.now()) { const n = S.restNext, at = S.restEnd;
    S.restEnd = null; S.restNext = null; if (Date.now() - at < 10 * 60e3) autoStartNext(n, at); return; }
  if (!S.restEnd) return;
  timer = { endAt: S.restEnd, label: S.restLabel || 'Rest', fired: false, next: S.restNext || null };
  timer.h = setInterval(paintRest, 250);
  paintRest();
}

/* ═══ session clock ═════════════════════════════════════════ */

/* `elapsed` picks the clock up where it stopped — a session reopened after a
   mis-tapped finish carries on from the time it had, rather than from zero. */
function startSession(sess, elapsed = 0) {
  /* `plan` is the finish time as it looked at the start, so the live estimate
     can say whether you are running ahead of it or behind. */
  S.active = { id: sess.id, t0: Date.now() - elapsed * 1000, plan: Date.now() + remainingSecs(sess) * 1000 };
  save(); paintSession();
}
function endSession() { S.active = null; save(); paintSession(); }

function paintSession() {
  const el = $('#sessionclock');
  if (!el) return;
  if (!S.active) { el.classList.remove('on'); el.textContent = ''; return; }
  el.classList.add('on');
  /* The finish time rides along in the header, so it is in view wherever you
     have scrolled to. Worked out every 15 seconds, not every tick. */
  const sess = S.sessions.find(x => x.id === S.active.id) || $('#v-today')?._sess;
  if (sess && (!paintSession.at || Date.now() - paintSession.at > 15000 || paintSession.id !== sess.id)) {
    const left = remainingSecs(sess);
    paintSession.end = left ? clockTime(Date.now() + left * 1000) : null; paintSession.at = Date.now(); paintSession.id = sess.id;
  }
  el.innerHTML = hms(Math.round((Date.now() - S.active.t0) / 1000))
    + (paintSession.end ? `<span class="end"> → ${paintSession.end}</span>` : '');
}

/* A clock that cannot be corrected records whatever it was doing when you
   forgot about it — a session is logged at 3 minutes and the number is stuck
   there for good. Either end of it can be set: the time you started, or how
   long you have been going. */
function showClockEdit(sess) {
  const running = S.active && sess && S.active.id === sess.id;
  const elapsed = running ? Math.round((Date.now() - S.active.t0) / 1000)
                 : (sess && sess.duration) || 0;
  const startedAt = new Date(Date.now() - elapsed * 1000);
  const hhmm = `${String(startedAt.getHours()).padStart(2, '0')}:${String(startedAt.getMinutes()).padStart(2, '0')}`;
  $('#sheet').innerHTML = `<div class="summary">
    <h3>Session time</h3>
    <p class="hint">${running ? 'The clock is running.' : 'This session is finished — correcting it updates the record.'}
      Right now it reads <b>${hms(elapsed)}</b>.</p>
    <label class="f">Minutes so far</label>
    <div class="step" style="margin-bottom:14px">
      <button data-clockadj="-5">−5</button>
      <input type="number" inputmode="numeric" id="clockmins" value="${Math.round(elapsed / 60)}" style="width:86px">
      <button data-clockadj="5">+5</button>
    </div>
    <label class="f">or the time you started</label>
    <input type="time" id="clockstart" value="${hhmm}" style="margin-bottom:14px">
    <button class="btn-go" data-clocksave="${sess ? sess.id : ''}">Save</button>
    <button id="sheetclose" style="margin-top:8px">Cancel</button>
  </div>`;
  $('#sheet').classList.add('on');
}

setInterval(() => { paintSession(); if (timer) paintRest(); if (S.active && Date.now() % 15000 < 1000) paintEta(); }, 1000);


/* ═══ club weights ══════════════════════════════════════════
   Cable stacks and plate-loaded machines do not read the same
   across clubs. Free weights do, so only machines are swapped. */

function switchClub(to) {
  const from = S.club;
  S.clubW[from] = S.clubW[from] || {};
  for (const [id, a] of Object.entries(ACCESSORIES))
    if (a.machine) S.clubW[from][id] = S.acc[id].w;
  const saved = S.clubW[to];
  if (saved) for (const [id, w] of Object.entries(saved)) if (S.acc[id]) S.acc[id].w = w;
  S.club = to;
  toast(saved ? `Machine weights restored for ${to}` : `Now logging at ${to} — adjust machines as you go`);
}


function setCoreStart(key) {
  const rung = CORE_START[key]?.rung ?? 1;
  S.coreLevel = S.coreLevel || {};
  for (const t of CORE_TRACKS) S.coreLevel[t.id] = Math.min(rung, t.levels.length - 1);
  S.coreClean = {};
  S.settings.coreStart = key;
}

/* ═══ core ══════════════════════════════════════════════════
   Each quality is a ladder. You enter at the bottom rung whatever your
   training age, and two clean sessions moves you up one. Levels change the
   leverage, not just the number — which is how core work actually progresses,
   since adding minutes to a plank stops doing anything fairly quickly. */

const coreLevel = id => Math.min((S.coreLevel?.[id] ?? 0), trackOf(id).levels.length - 1);
const trackOf = id => CORE_TRACKS.find(t => t.id === id);
const coreRung = id => trackOf(id).levels[coreLevel(id)];

function coreW(trackId) {
  const key = `${trackId}:${coreLevel(trackId)}`;
  return (S.coreW && S.coreW[key] != null) ? S.coreW[key] : coreRung(trackId).w;
}

/* Pick n tracks from n different qualities, rotating both which qualities
   come up and which track represents each one. */
function pickCore(n, homeOnly, wanted, skip = () => false) {
  /* Least recently used wins. Never-used sorts ahead of everything, then
     oldest first — an index of 0 means it was the last thing you did, so it
     must sort last, which the obvious version of this gets backwards. */
  const rank = (list, id) => { const i = list.indexOf(id); return i === -1 ? Infinity : i; };
  const seen = S.coreSeen || [], qSeen = S.coreQ || [];
  /* The day supplies a pool of qualities, not a fixed order. Picking the
     least recently trained n from that pool is what stops the same three
     movements turning up every week. */
  const pool0 = (wanted && wanted.length) ? [...new Set(wanted)] : [...CORE_ROTATION];
  const order = pool0.sort((a, b) => rank(qSeen, b) - rank(qSeen, a)).slice(0, n);

  const chosen = [], used = new Set();
  for (const q of order) {
    const pool = CORE_TRACKS.filter(t => t.quality === q && !used.has(t.id) && (!homeOnly || t.home) && !skip(t));
    if (!pool.length) continue;
    pool.sort((a, b) => rank(seen, b.id) - rank(seen, a.id));
    chosen.push(pool[0]); used.add(pool[0].id);
  }
  /* If a requested quality had nothing left, top up from anywhere. */
  if (chosen.length < n) {
    const rest = CORE_TRACKS.filter(t => !used.has(t.id) && (!homeOnly || t.home) && !skip(t))
      .sort((a, b) => rank(seen, b.id) - rank(seen, a.id));
    for (const t of rest) { if (chosen.length >= n) break; chosen.push(t); used.add(t.id); }
  }
  return chosen;
}

function coreItem(track) {
  const rung = coreRung(track.id), lv = coreLevel(track.id);
  const next = track.levels[lv + 1];
  return {
    kind: 'core', ref: track.id, name: rung.name, note: rung.note, cue: rung.cue,
    unit: rung.unit, quality: track.quality, level: lv + 1, levels: track.levels.length,
    nextName: next ? next.name : null,
    sets: Array.from({ length: rung.sets }, () => ({ w: coreW(track.id), target: rung.target, reps: null }))
  };
}

/* Free text going into innerHTML. Escaping only `<` stopped tags but made
   `&` round-trip wrong — a note saying "R&D" would come back as itself, and
   one saying "&lt;" would come back as "<". */
const esc = t => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;')
  .replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/* ═══ right-arm rehab ═══════════════════════════════════════
   Graded loading for the right elbow, run on the pain-monitoring model: a
   0–10 rating after each rehab session, and a check the next session that
   the arm was back to normal the morning after. Clean sessions move it up;
   a bad one moves it back. All of it lives in S.rehab and never touches the
   lifting progression. */
const rehabOn = () => !!(S.rehab && S.rehab.active);
const rehabStage = () => REHAB.stages[Math.min(S.rehab.stage || 0, REHAB.stages.length - 1)];

function rehabItem() {
  const stage = rehabStage(), r = S.rehab;
  const last = (r.log || []).at(-1);
  return {
    kind: 'rehab', ref: 'rehab', stage: r.stage,
    name: `Right arm rehab · ${stage.name}`, unit: stage.unit, cue: stage.cue,
    sets: Array.from({ length: stage.sets }, () => ({ w: r.w, target: stage.target, reps: null })),
    pain: null,
    /* The morning-after question belongs to the previous rehab session, and
       is asked once — here, the next time the arm is trained. */
    askMorning: last && last.morning == null ? last.d : null
  };
}

/* The pain-monitoring rules. Returns a ledger note. */
function applyRehab(it, sess) {
  const r = S.rehab, st = rehabStage();
  const logged = it.sets.filter(x => x.reps != null);
  if (!logged.length) return null;
  const from = { stage: r.stage, w: r.w };
  const pain = it.pain;
  const allHit = logged.length >= it.sets.length && logged.every(x => x.reps >= x.target);
  r.log = [...(r.log || []), { d: sess.date, stage: r.stage, w: r.w, pain, morning: null }].slice(-60);
  let verdict;
  if (pain == null) verdict = 'hold';                       /* unrated: change nothing */
  else if (pain > REHAB.setback) verdict = 'back';
  else if (pain > REHAB.clean || !allHit) verdict = 'hold';
  else verdict = 'clean';

  if (verdict === 'back') {
    r.clean = 0;
    if (r.stage > 0) { r.stage--; r.w = Math.max(REHAB.stages[r.stage].startW, round(r.w * 0.7, 2)); }
    else r.w = Math.max(2, round(r.w - st.inc, 2));
  } else if (verdict === 'clean') {
    r.clean = (r.clean || 0) + 1;
    if (r.clean >= REHAB.levelUp && r.stage < REHAB.stages.length - 1) {
      r.stage++; r.clean = 0;
      r.w = Math.max(REHAB.stages[r.stage].startW, round(r.w * 0.7, 2));
    } else if (r.clean >= REHAB.levelUp) {
      r.done = sess.date;                                   /* top stage, clean twice */
    } else r.w = round(r.w + st.inc, 2);
  } else r.clean = 0;
  return { type: 'rehab', ref: 'rehab', label: 'Right arm rehab', verdict, pain,
    from: from.stage, to: r.stage, fromW: from.w, toW: r.w };
}

/* A morning worse than usual counts as a setback, applied the moment it is
   reported. Before v50 the first stage had nowhere lower to go, so a bad
   morning only reset the count and the hold kept climbing; it now comes down
   a step, the same as a session rated over 5. */
function rehabMorning(d, ok) {
  const r = S.rehab, e = (r.log || []).find(x => x.d === d);
  if (!e || e.morning != null) return null;
  e.morning = !!ok;
  if (ok) return null;
  r.clean = 0;
  if (r.stage > 0) {
    r.stage--; r.w = Math.max(REHAB.stages[r.stage].startW, round(r.w * 0.7, 2));
    return `Stepped back to ${rehabStage().name} — the tendon needed longer`;
  }
  r.w = Math.max(2, round(r.w - rehabStage().inc, 2));
  return `Down to ${r.w}kg next time — the tendon needed longer`;
}

/* ═══ exercise notes ════════════════════════════════════════
   A note belongs to the exercise, not the session, so it is there every time
   that exercise is — on any day, in any cycle, or when it is substituted in.
   Core is keyed to the rung as well as the track: what you note about a
   kneeling rollout should not follow you up to a standing one. */
function noteKey(it) {
  if (!it || !it.ref) return null;
  if (it.kind === 'core') return `core:${it.ref}:${it.level}`;
  if (it.kind === 'rehab') return `rehab:${it.stage}`;
  if (it.kind === 'main' || it.kind === 'acc') return `${it.kind}:${it.ref}`;
  return null;
}
const exNote = it => { const k = noteKey(it); return k ? (S.exNotes || {})[k] : null; };

function showNoteEdit(it, idx) {
  const n = exNote(it);
  $('#sheet').innerHTML = `<div class="summary">
    <h3>${it.name}</h3>
    <p class="hint">${it.kind === 'core'
      ? 'Saved against this rung of the ladder. It shows here every time you do this one.'
      : 'Saved against the exercise, so it shows every time it comes up — whichever day it is on.'}</p>
    <textarea id="exnote" rows="5" maxlength="600"
      placeholder="Seat on 4, handles one notch out. Left shoulder pinches if the elbow flares."
      style="width:100%;margin-bottom:12px">${n ? esc(n.text) : ''}</textarea>
    <button class="btn-go" data-notesave="${idx}">Save note</button>
    ${n ? `<button data-noteclear="${idx}" style="margin-top:8px">Remove note</button>` : ''}
    <button id="sheetclose" style="margin-top:8px">Cancel</button>
  </div>`;
  $('#sheet').classList.add('on');
  setTimeout(() => { const t = $('#exnote'); t && t.focus && t.focus(); }, 60);
}

/* Set counts belong to the programme, not to your saved progress. Storing
   them alongside weight and reps froze them at whatever they were when an
   exercise was first seeded, so every later change to the programme never
   reached the device. Progress keeps weight, reps and history; the
   programme decides how many sets. */
const setsOf = id => (ACCESSORIES[id] && ACCESSORIES[id].sets) || 3;

/* ═══ weight adjustment ═════════════════════════════════════
   Seeded numbers are a starting guess, most of all on machines where the
   stack is unknown. Changing a weight here changes it everywhere — the
   remaining sets today, and every session after. */


function nudgeWeight(kind, ref, dir) {
  if (kind === 'rehab') { S.rehab.w = Math.max(1, round(S.rehab.w + dir * 1, 1)); return S.rehab.w; }
  if (kind === 'core') {
    if (!trackOf(ref)) return null;
    const cur = coreW(ref), step = cur >= 40 ? 2.5 : cur >= 10 ? 1 : 0.5;
    const key = `${ref}:${coreLevel(ref)}`;
    S.coreW = S.coreW || {};
    S.coreW[key] = Math.max(0, round(cur + dir * step, step));
    return S.coreW[key];
  }
  const a = ACCESSORIES[ref], st = S.acc[ref];
  if (!a || !st) return null;
  st.w = Math.max(a.inc, round(st.w + dir * a.inc, a.inc));
  return st.w;
}

/* Rounded to the increment the exercise actually moves in. Stored raw, a
   back-derived number drifts: the farmer's hold ended up at 44.7kg, which is
   38 divided by 0.85 — a reduced weight turned back into a full one and saved
   with the division still showing. Nothing loads 44.7kg. */
function setWeight(kind, ref, value) {
  const raw = Math.max(0, parseFloat(value) || 0);
  if (kind === 'rehab') { S.rehab.w = round(raw, 1); return S.rehab.w; }
  if (kind === 'core') {
    const step = raw >= 40 ? 2.5 : raw >= 10 ? 1 : 0.5;
    const v = round(raw, step);
    S.coreW = S.coreW || {}; S.coreW[`${ref}:${coreLevel(ref)}`] = v; return v;
  }
  const a = ACCESSORIES[ref];
  const v = a ? round(raw, a.bar ? BAR_STEP : a.inc || 1.25) : raw;
  if (S.acc[ref]) S.acc[ref].w = v;
  return v;
}

/* ═══ session construction ══════════════════════════════════ */

function pickRotating(pool, seen, n, filter) {
  const usable = filter ? pool.filter(filter) : pool;
  const fresh = usable.filter(p => !seen.includes(p.id));
  const src = fresh.length >= n ? fresh : [...fresh, ...usable.filter(p => !fresh.includes(p))];
  return src.slice(0, n);
}

/* Two ramp sets, not three. The prep block does the general warming;
   these groove the pattern under load.

   Derived from the FIRST working set, not the top one. Taken off the top set
   the ramp outgrew the work whenever the two were far apart: on a deload the
   top set is 75% of the training max while the first working set is 55%, so
   the second ramp landed at 56% — heavier than the set it was warming up for.
   The working sets ascend on their own, so the first one is what a ramp has
   to reach, and the filter keeps that true however the rounding falls. */
/* Measured against the first working set, so the old floor of 60 — which was
   measured against the top set — would have cost the press its ramp entirely.
   A ramp lighter than the empty bar cannot be loaded, so those drop out too,
   which is what leaves one ramp instead of two on the lightest days. */
const warmupRamp = first => first < BAR * 1.25 ? []
  : [0.5, 0.75].map(p => ({ w: barRound(first * p), target: p < 0.6 ? 5 : 3, warm: true, reps: null }))
      .filter(s => s.w < first && s.w >= BAR);

const RAMP_PATTERNS = ['squat', 'hinge', 'hpush', 'vpush', 'hpull', 'vpull'];

/* Front squats at 90kg were arriving with no ramp because the main lift that
   day was a deadlift — a different pattern entirely. Any heavy compound now
   warms itself up, with two ramp sets if the pattern is cold and one if
   something earlier in the session already loaded it. */
function accessoryRamp(a, working, patternsLoaded) {
  if (!RAMP_PATTERNS.includes(a.pattern)) return [];
  const cold = !patternsLoaded.has(a.pattern);

  /* Dips and pull-ups carry your bodyweight before any plate goes on, so
     half the added weight is not half the load. A bodyweight set is. */
  if (a.addedWeight) {
    const sets = [{ w: 0, target: 5, warm: true, reps: null, bodyweight: true }];
    if (cold && working >= 20) sets.push({ w: round(working * 0.5, a.inc), target: 3, warm: true, reps: null });
    return sets;
  }

  const effective = a.dbl ? working * 2 : working;
  if (effective < 20) return [];
  const step = w => (a.bar ? barRound(w) : round(w, a.inc));
  /* Two ramps only when the pattern is cold and the load is genuinely heavy;
     a 45kg leg curl does not need a staircase. */
  const pcts = effective >= 60 ? (cold ? [0.5, 0.75] : [0.6]) : (cold ? [0.6] : []);
  return pcts.map(p => ({ w: step(working * p), target: p < 0.7 ? 5 : 3, warm: true, reps: null }));
}

function buildPlanned(dateStr, dayKey) {
  const D = DAYS[dayKey], wk = weekIndex(dateStr), wave = WAVE[wk];
  const atHome = D.venue === 'home';
  const isLower = D.key.startsWith('lower');
  const items = [];

  if (D.prepKey && PREP[D.prepKey]) {
    const P = PREP[D.prepKey];
    const rank = id => { const i = (S.mobSeen || []).indexOf(id); return i === -1 ? Infinity : i; };
    /* The activator and the posture drill are not part of the rotation — they
       run every time, and the rotating slots are counted after them. */
    const fixed = [P.opener, P.posture, P.activator].filter(Boolean);
    const rest = [...P.pool].sort((a, b) => rank(b.id) - rank(a.id)).slice(0, Math.max(0, D.prep - fixed.length));
    const list = [...fixed, ...rest];
    items.push({ kind: 'prep', ref: D.prepKey,
      name: `${P.label} · ${Math.round(list.reduce((t, m) => t + m.secs, 0) / 60)} min`,
      list, sets: [] });
  }

  /* Two grip-dominant exercises in one session means the second is limited by
     forearms that are already done, not by the muscle it is meant to train.
     Both stay in the programme; a carry just lands on a day without a hold. */
  const slots = resolveSlots(slotsFor(D, cycleNo(dateStr)), atHome);
  /* While the arm settles, the exercises that hurt are stood in for — and a
     stand-in already in the session is not doubled up; that slot just drops. */
  if (rehabOn()) {
    for (const r of slots) {
      const sub = REHAB.swaps[r.id];
      if (sub && ACCESSORIES[sub]) { r.rehabFor = r.id; r.id = sub; }
    }
    const seen = new Set();
    for (let k = slots.length - 1; k >= 0; k--) {
      if (seen.has(slots[k].id) && slots[k].rehabFor) slots.splice(k, 1);
      else seen.add(slots[k].id);
    }
    if (REHAB.days.includes(D.key)) items.push(rehabItem());
  }
  const dayWork = slots.map(r => r.id);
  const drops = dropSlots(D);
  const gripTaken = dayWork.some(id => ACCESSORIES[id]?.grip);
  if (D.core) for (const t of pickCore(D.core, atHome, D.coreQ, tr => gripTaken && tr.grip)) items.push(coreItem(t));

  if (D.main) {
    const M = MAINS[D.main], tm = S.mains[D.main].tm;
    const sets = warmupRamp(barRound(tm * wave.sets[0][0]));
    for (const [pct, reps, isOpen] of wave.sets)
      sets.push({ w: barRound(tm * pct), target: reps, open: isOpen, reps: null, rpe: null });
    for (let i = 0; i < D.backoff.sets; i++)
      sets.push({ w: barRound(tm * D.backoff.pct), target: D.backoff.reps, backoff: true, reps: null });
    items.push({ kind: 'main', ref: D.main, name: M.name, wave: wave.name, sets });
  }

  const loaded = new Set();
  if (D.main) loaded.add(MAINS[D.main].pattern);
  for (const { id, slot, rehabFor } of slots) {
    const a = ACCESSORIES[id], s = S.acc[id];
    const n = setsOf(id);
    const sets = [
      ...accessoryRamp(a, s.w, loaded),
      ...Array.from({ length: n }, () => ({ w: s.w, target: s.reps, reps: null }))
    ];
    if (drops.has(slot) && !(rehabOn() && REHAB.noDrop.includes(a.pattern))) {
      const last = sets.filter(x => !x.warm).at(-1);
      const d = last && dropSet(last.w, last.target, a);
      if (d) sets.push(d);
    }
    items.push({ kind: 'acc', ref: id, name: a.name, note: a.note, dbl: a.dbl, bar: a.bar, sets,
      ...(rehabFor ? { rehabFor } : {}) });
    loaded.add(a.pattern);
  }

  /* Cardio goes last, after every lift. */
  if (D.cardio) {
    const m = D.cardio.mins;
    items.push({ kind: 'cardio', ref: CARDIO.id, name: `${CARDIO.name} · ${m} min`,
      list: [{ id: CARDIO.id, name: CARDIO.name, secs: m * 60, detail: `${m} min`, cue: CARDIO.cue }], sets: [] });
  }

  return { id: `${dateStr}·${dayKey}`, date: dateStr, dayKey, week: wk, wave: wave.name,
    label: D.label, note: D.note, venue: D.venue, club: D.venue === 'home' ? 'Home' : S.club, adhoc: false, easy: false,
    items, done: false };
}

function recentPatterns(h = RECOVERY_WINDOW_H) {
  const cut = Date.now() - h * 36e5, hot = new Set();
  for (const s of S.sessions) {
    if (!s.done || (s.completedAt ? new Date(s.completedAt) : parseDay(s.date)) < cut) continue;
    for (const it of s.items) {
      if (it.kind === 'main') hot.add(MAINS[it.ref].pattern);
      if (it.kind === 'acc') hot.add(ACCESSORIES[it.ref]?.pattern);
    }
  }
  return hot;
}

function buildAdhoc(dateStr, focusKey, minutes, atHome, ignoreRecovery) {
  const F = ADHOC_FOCUS[focusKey];
  const n = minutes <= 20 ? 3 : minutes <= 35 ? 5 : 7;
  const hot = ignoreRecovery ? new Set() : recentPatterns();
  const items = [];

  if (F.patterns.includes('core')) {
    for (const t of pickCore(focusKey === 'core' ? Math.min(n, 4) : 2, atHome)) items.push(coreItem(t));
  }
  if (focusKey !== 'core') {
    const want = n - items.length, perPattern = {};
    const cand = Object.entries(ACCESSORIES)
      .filter(([, a]) => F.patterns.includes(a.pattern))
      .filter(([, a]) => atHome ? a.home : !(a.band || a.bodyweight))
      .filter(([, a]) => !hot.has(a.pattern))
      .sort((a, b) => (S.acc[a[0]].lastDone || '').localeCompare(S.acc[b[0]].lastDone || ''));
    for (const [id, a] of cand) {
      if (items.filter(i => i.kind === 'acc').length >= want) break;
      if ((perPattern[a.pattern] = (perPattern[a.pattern] || 0) + 1) > 2) continue;
      const s = S.acc[id];
      items.push({ kind: 'acc', ref: id, name: a.name, note: a.note, dbl: a.dbl, bar: a.bar,
        sets: Array.from({ length: setsOf(id) }, () => ({ w: s.w, target: s.reps, reps: null })) });
    }
  }
  return { id: `${dateStr}·extra·${Date.now().toString(36)}`, date: dateStr, dayKey: 'adhoc',
    week: weekIndex(dateStr), label: `Extra · ${F.label}${atHome ? ' at home' : ''}`,
    venue: atHome ? 'home' : 'gym', club: atHome ? 'Home' : S.club, adhoc: true, easy: false, items, done: false };
}

/* Same movements, less load. Does not count towards progression. */
function makeEasy(sess, on) {
  sess.easy = on;
  for (const it of sess.items) {
    if (it.kind === 'mobility') continue;
    for (const s of it.sets) {
      if (on) {
        s.full = s.full ?? s.w;
        const step = (it.kind === 'main' || it.bar) ? BAR_STEP : 1.25;
        s.w = s.w ? round(s.full * 0.85, step) : s.w;
      }
      else if (s.full != null) { s.w = s.full; delete s.full; }
    }
  }
}


/* ═══ progression ═══════════════════════════════════════════ */

/* Finishing a session is destructive. It pushes history, moves training maxes,
   advances double progression, climbs core ladders and sets records, so a
   mis-tapped Finish cannot be undone by flipping `done` back to false: the
   progression has already happened, and the real finish would apply it a
   second time. The exact slice of state the session is about to touch is
   therefore photographed first, and reopening puts that slice back.

   Only the most recently finished session keeps its photograph. An older one
   is not the one you are about to un-finish, and keeping every photograph
   would roughly double the size of every backup. */

const clone = v => v === undefined ? undefined : JSON.parse(JSON.stringify(v));

function progressionSnapshot(sess) {
  const snap = { mains: {}, acc: {}, records: {}, coreHist: {}, coreClean: {}, coreLevel: {},
                 ...((sess.items || []).some(i => i.kind === 'rehab') ? { rehab: clone(S.rehab) } : {}),
                 coreRefs: [], coreSeen: clone(S.coreSeen || []), coreQ: clone(S.coreQ || []) };
  for (const it of sess.items || []) {
    if (it.kind === 'main') {
      snap.mains[it.ref] = clone(S.mains[it.ref]);
      snap.records[it.ref] = clone((S.records || {})[it.ref]);
    }
    if (it.kind === 'acc') snap.acc[it.ref] = clone(S.acc[it.ref]);
    if (it.kind === 'core') {
      snap.coreRefs.push(it.ref);
      /* A level-up writes history under a *new* key, so every key for this
         movement is captured and the restore prunes by prefix. */
      for (const k of Object.keys(S.coreHist || {}))
        if (k.startsWith(it.ref + ':')) snap.coreHist[k] = clone(S.coreHist[k]);
      snap.coreClean[it.ref] = clone((S.coreClean || {})[it.ref]);
      snap.coreLevel[it.ref] = clone((S.coreLevel || {})[it.ref]);
    }
  }
  return snap;
}

function restoreProgression(snap) {
  if (!snap) return false;
  /* A key absent from the photograph did not exist before the finish, so it
     is removed rather than set to undefined — `acc[id] = undefined` would
     survive a save and read back as a broken entry. */
  const put = (obj, k, v) => { if (v === undefined || v === null) delete obj[k]; else obj[k] = v; };
  for (const [k, v] of Object.entries(snap.mains || {})) put(S.mains, k, v);
  for (const [k, v] of Object.entries(snap.acc || {})) put(S.acc, k, v);
  S.records = S.records || {};
  for (const [k, v] of Object.entries(snap.records || {})) put(S.records, k, v);

  S.coreHist = S.coreHist || {}; S.coreClean = S.coreClean || {}; S.coreLevel = S.coreLevel || {};
  for (const ref of snap.coreRefs || []) {
    for (const k of Object.keys(S.coreHist)) if (k.startsWith(ref + ':')) delete S.coreHist[k];
    put(S.coreClean, ref, (snap.coreClean || {})[ref]);
    put(S.coreLevel, ref, (snap.coreLevel || {})[ref]);
  }
  for (const [k, v] of Object.entries(snap.coreHist || {})) put(S.coreHist, k, v);

  S.coreSeen = snap.coreSeen || []; S.coreQ = snap.coreQ || [];
  if (snap.rehab) S.rehab = snap.rehab;
  return true;
}

/* The photograph is kept only on the newest finished session. */
function pruneSnapshots(keepId) {
  for (const s of S.sessions) if (s.id !== keepId) delete s.undoProg;
}

/* Sessions finished before snapshots existed have no photograph, so the
   rollback is reconstructed instead: the ledger records a `from` for every
   change it made, and history rows carry the date they were written. What
   cannot be recovered that way is reported rather than guessed at — records
   only ever move up, so leaving one alone costs nothing, and a reset clean
   count costs at most one extra clean session before the next rung. */
/* A session is under way if its clock is running or it has sets logged and
   has not been finished. Reopening a different one while that is true would
   put two half-done sessions in play and leave Today showing only one. */
function sessionInProgress(exceptId) {
  if (S.active && S.active.id !== exceptId) {
    const s = S.sessions.find(x => x.id === S.active.id) || $('#v-today')?._sess;
    if (!s || !s.done) return s || { label: 'the session you have running' };
  }
  const live = [...S.sessions, $('#v-today')?._sess].filter(Boolean).find(s =>
    s.id !== exceptId && !s.done &&
    (s.items || []).some(i => (i.sets || []).some(x => x.reps != null && !x.warm)));
  return live || null;
}

function legacyRollback(sess) {
  const did = [], cannot = [];
  /* Notes carry their ref from v42 on. Older ones carry only the display name,
     so those are matched by name against the session's own exercises — current
     names first, then any former name the library remembers, because a note
     written before an exercise was renamed still names the old one. */
  const refOf = n => {
    if (n.ref) return n.ref;
    const mine = (sess.items || []).map(it => it.ref);
    const named = r => {
      const a = ACCESSORIES[r] || MAINS[r];
      return a && (a.name === n.label || (a.was || []).includes(n.label));
    };
    return mine.find(named);
  };

  for (const n of sess.notes || []) {
    if (n.type === 'rehab' && S.rehab) {
      S.rehab.stage = n.from; S.rehab.w = n.fromW;
      S.rehab.log = (S.rehab.log || []).filter(e => e.d !== sess.date);
      did.push('Rehab back to ' + REHAB.stages[n.from].name + ' at ' + n.fromW + 'kg');
      continue;
    }
    if (n.from === undefined || n.from === null) continue;
    const ref = refOf(n);
    if (n.type === 'tm' || n.type === 'reset') {
      if (ref && S.mains[ref]) { S.mains[ref].tm = n.from; did.push(`${n.label} training max back to ${n.from}kg`); }
      else cannot.push(n.label + ' training max');
    } else if (n.type === 'reps') {
      if (ref && S.acc[ref]) { S.acc[ref].reps = n.from; did.push(`${n.label} back to ${n.from} reps`); }
      else cannot.push(n.label);
    } else if (n.type === 'load') {
      if (ref && S.acc[ref]) { S.acc[ref].w = n.from; S.acc[ref].reps = ACCESSORIES[ref].repMax; did.push(`${n.label} back to ${n.from}kg`); }
      else cannot.push(n.label);
    } else if (n.type === 'core') {
      const t = CORE_TRACKS.find(x => x.quality === n.label);
      const lv = t && t.levels.findIndex(l => l.name === n.from);
      if (t && lv >= 0) { S.coreLevel = S.coreLevel || {}; S.coreLevel[t.id] = lv; did.push(`${n.label} ladder back to ${n.from}`); }
      else cannot.push(n.label + ' ladder');
    }
  }

  /* History rows written by this session, identified by its date. */
  let rows = 0;
  for (const it of sess.items || []) {
    const st = it.kind === 'main' ? S.mains[it.ref] : it.kind === 'acc' ? S.acc[it.ref] : null;
    if (st && st.hist) {
      const n = st.hist.length;
      st.hist = st.hist.filter(h => h.d !== sess.date);
      rows += n - st.hist.length;
      if (st.lastDone === sess.date) delete st.lastDone;
    }
    if (it.kind === 'core') for (const k of Object.keys(S.coreHist || {})) {
      if (!k.startsWith(it.ref + ':')) continue;
      const n = S.coreHist[k].length;
      S.coreHist[k] = S.coreHist[k].filter(h => h.d !== sess.date);
      rows += n - S.coreHist[k].length;
      if (!S.coreHist[k].length) delete S.coreHist[k];
    }
  }
  if (rows) did.push(`${rows} history row${rows > 1 ? 's' : ''} from this session removed`);
  if ((sess.notes || []).some(n => n.type === 'hold')) cannot.push('miss counts');
  return { did, cannot };
}

function applyProgression(sess) {
  const notes = [];
  if (sess.easy) { notes.push({ type: 'easy', label: 'Easy day', text: 'Nothing moved — that is what an easy day is for.' }); return notes; }

  for (const it of sess.items) {
    if (it.kind === 'main') {
      const st = S.mains[it.ref], M = MAINS[it.ref];
      const logged = it.sets.filter(s => s.reps != null && !s.warm);
      if (logged.length) {
        st.hist.push({ d: sess.date, e1rm: Math.round(Math.max(...logged.map(s => e1rm(s.w, s.reps)))), tm: st.tm,
          label: sess.label, club: sess.club,
          sets: logged.map(x => ({ w: x.w, reps: x.reps, target: x.target, rpe: x.rpe || null, open: !!x.open })) });
        st.hist = st.hist.slice(-12);
        for (const l of logged) noteRecord(it.ref, l.w, l.reps, sess.date);
      }
      const openSet = it.sets.find(s => s.open);
      if (sess.week === 2 && openSet?.reps != null) {
        const floor = WAVE[2].floor, rpe = openSet.rpe;
        let bump = 0;
        if (openSet.reps >= floor + 4) bump = 2;
        else if (openSet.reps >= floor + 1) bump = 1;
        else if (openSet.reps === floor) bump = 0;
        else bump = -1;
        /* Effort breaks the tie: a hard-won set does not earn a double bump,
           and an easy one at the minimum still earns a small one. */
        if (bump === 2 && rpe >= 9.5) bump = 1;
        if (bump === 0 && rpe != null && rpe <= 7.5) bump = 1;
        if (bump > 0) { const from = st.tm; st.tm = barRound(st.tm + M.inc * bump); st.misses = 0; notes.push({ type: 'tm', ref: it.ref, label: M.name, from, to: st.tm, unit: 'kg' }); }
        else if (bump === 0) { st.misses = 0; notes.push({ type: 'hold', ref: it.ref, label: M.name, to: st.tm, unit: 'kg' }); }
        else {
          st.misses++;
          if (st.misses >= 2) { const from = st.tm; st.tm = barRound(st.tm * 0.9); st.misses = 0; notes.push({ type: 'reset', ref: it.ref, label: M.name, from, to: st.tm, unit: 'kg' }); }
          else notes.push({ type: 'hold', ref: it.ref, label: M.name, to: st.tm, unit: 'kg' });
        }
      }
    }
    if (it.kind === 'rehab' && S.rehab) {
      const n = applyRehab(it, sess);
      if (n) notes.push(n);
      continue;
    }
    if (it.kind === 'acc') {
      const a = ACCESSORIES[it.ref], st = S.acc[it.ref];
      /* Drop sets are kept apart: as-many-as-you-can at a lighter weight is
         extra work, and a short one must never hold the exercise back. */
      const logged = it.sets.filter(s => s.reps != null && !s.warm && !s.drop);
      const dropDone = it.sets.find(s => s.drop && s.reps != null);
      if (!logged.length) continue;
      st.lastDone = sess.date;
      st.hist.push({ d: sess.date, w: st.w, target: st.reps, label: sess.label, club: sess.club,
        reps: logged.map(x => x.reps),
        sets: logged.map(x => ({ w: x.w, reps: x.reps, target: x.target, rpe: x.rpe || null })),
        ...(dropDone ? { drop: { w: dropDone.w, reps: dropDone.reps } } : {}) });
      st.hist = st.hist.slice(-12);
      const working = it.sets.filter(s => !s.warm && !s.drop).length;  /* what was actually prescribed today */
      if (logged.length >= working && logged.every(s => s.reps >= s.target)) {
        st.misses = 0;
        if (st.reps < a.repMax) { const from = st.reps; st.reps = Math.min(a.repMax, st.reps + (a.repStep || 1)); notes.push({ type: 'reps', ref: it.ref, label: a.name, from, to: st.reps, unit: 'reps', w: st.w }); }
        else { const from = st.w; st.w = round(st.w + a.inc, a.inc); st.reps = a.repMin; notes.push({ type: 'load', ref: it.ref, label: a.name, from, to: st.w, unit: 'kg', reps: st.reps }); }
      } else {
        st.misses++;
        const short = logged.filter(x => x.reps < x.target).length;
        notes.push({ type: 'hold', ref: it.ref, label: a.name, to: st.w, unit: 'kg', reps: st.reps,
          why: logged.length < working
            ? `only ${logged.length} of ${working} sets logged`
            : `${short} set${short > 1 ? 's' : ''} short of ${st.reps}` });
      }
    }
    if (it.kind === 'core') {
      S.coreSeen = [it.ref, ...(S.coreSeen || []).filter(x => x !== it.ref)].slice(0, 12);
      S.coreQ = [it.quality, ...(S.coreQ || []).filter(x => x !== it.quality)].slice(0, 4);
      const logged = it.sets.filter(x => x.reps != null);
      if (!logged.length) continue;
      /* Levels and clean-session counts were stored but never the work itself,
         which is why core had no previous attempt to show. */
      S.coreHist = S.coreHist || {};
      const hk = `${it.ref}:${coreLevel(it.ref)}`;
      S.coreHist[hk] = [...(S.coreHist[hk] || []), {
        d: sess.date, label: sess.label, club: sess.club, unit: it.unit,
        sets: logged.map(x => ({ w: x.w, reps: x.reps, target: x.target }))
      }].slice(-8);

      S.coreClean = S.coreClean || {};
      const clean = logged.length >= it.sets.length && logged.every(x => x.reps >= x.target);
      if (!clean) { S.coreClean[it.ref] = 0; continue; }
      S.coreClean[it.ref] = (S.coreClean[it.ref] || 0) + 1;
      const t = trackOf(it.ref), lv = coreLevel(it.ref);
      if (S.coreClean[it.ref] >= CORE_LEVEL_UP && lv < t.levels.length - 1) {
        S.coreLevel = S.coreLevel || {};
        S.coreLevel[it.ref] = lv + 1;
        S.coreClean[it.ref] = 0;
        notes.push({ type: 'core', ref: it.ref, label: t.quality, from: t.levels[lv].name, to: t.levels[lv + 1].name });
      }
    }
    if (it.kind === 'mobility' || it.kind === 'prep') for (const m of it.list) S.mobSeen = [m.id, ...S.mobSeen.filter(x => x !== m.id)].slice(0, 8);
  }
  return notes;
}

/* ═══ plateau ═══════════════════════════════════════════════ */

function plateauFor(id) {
  const st = S.acc[id], a = ACCESSORIES[id];
  if (!st || st.misses < 2) return null;
  const opts = [];
  const v = (a.variants || []).filter(x => ACCESSORIES[x]);
  if (v.length) opts.push({ k: 'swap', to: v[0], label: `Swap to ${ACCESSORIES[v[0]].name}`,
    why: 'Same pattern, different leverage. Come back to this in a few weeks.' });
  opts.push({ k: 'backoff', label: `Drop to ${round(st.w * 0.9, a.inc)}kg and rebuild`,
    why: 'Ten percent off, then climb. You usually come through the old sticking point.' });
  opts.push({ k: 'reps', label: `Lighter for ${st.reps + 3} reps`,
    why: 'More reps at less load. Different stimulus, same tissue.' });
  return { misses: st.misses, opts };
}

function applyPlateau(id, c) {
  const st = S.acc[id], a = ACCESSORIES[id];
  if (c.k === 'swap') {
    S.settings.swaps[id] = c.to; rehydrateSwaps();
    toast(`Swapped in ${ACCESSORIES[c.to].name}`);
  } else if (c.k === 'backoff') { st.w = round(st.w * 0.9, a.inc); st.reps = a.repMin; toast(`${a.name} → ${st.w}kg`); }
  else { st.w = round(st.w * 0.85, a.inc); st.reps += 3; toast(`${a.name} → ${st.reps} reps`); }
  st.misses = 0; save(); render();
}

function rehydrateSwaps() {
  for (const [from, to] of Object.entries(S.settings.swaps || {}))
    if (ACCESSORIES[to]) for (const d of Object.values(DAYS))
      d.work = d.work.map(x => Array.isArray(x) ? x.map(y => (y === from ? to : y)) : (x === from ? to : x));
}

/* Renders one progression change. Sessions logged before this existed stored
   plain sentences, so those pass straight through. */
function changeRow(n) {
  if (typeof n === 'string') return `<li>${n}</li>`;
  const delta = (n.to != null && n.from != null && typeof n.to === 'number')
    ? (n.to - n.from > 0 ? '+' : '') + +(n.to - n.from).toFixed(2) + (n.unit === 'kg' ? 'kg' : '') : '';
  const cls = ['tm', 'load', 'reps', 'core'].includes(n.type) ? 'up' : n.type === 'reset' ? 'down' : '';
  const detail = {
    tm:    () => `training max ${n.from} → <b>${n.to}kg</b>`,
    load:  () => `${n.from} → <b>${n.to}kg</b> · back to ${n.reps} reps`,
    reps:  () => `${n.from} → <b>${n.to} reps</b> at ${n.w}kg`,
    core:  () => `${n.from} → <b>${n.to}</b>`,
    hold:  () => `held at ${n.to}kg${n.reps ? ' × ' + n.reps : ''}${n.why ? ' · ' + n.why : ''}`,
    reset: () => `training max ${n.from} → <b>${n.to}kg</b>, two short cycles`,
    easy:  () => n.text
  }[n.type] || (() => '');
  return `<li class="${cls}">
    <span class="cl">${n.label}</span>
    <span class="cd">${detail()}</span>
    ${delta && cls ? `<span class="cx mono">${delta}</span>` : ''}
  </li>`;
}

const isGain = n => typeof n === 'string' ? /→/.test(n) : ['tm', 'load', 'reps', 'core'].includes(n.type);

/* Everything that moved, not just the first thing. A session usually
   progresses half a dozen lifts at once and a toast showed one of them. */
function showSummary(sess, notes) {
  const e = effortOf(sess);
  const gains = notes.filter(isGain).length;
  const pool = sess.easy ? FINISH_LINES.easy
    : e >= 4 ? FINISH_LINES.hard : e === 3 ? FINISH_LINES.solid : FINISH_LINES.light;
  const line = pool[Math.floor(Math.random() * pool.length)];
  const mins = sess.duration ? Math.round(sess.duration / 60) : null;

  const box = $('#sheet');
  box.innerHTML = `<div class="summary">
    <div class="finishline">${line}</div>
    <div class="sumstats mono">
      <span><b style="color:${EFFORT_COLOUR[e]}">${e}/5</b> session</span>
      <span><b>${(sessionTonnage(sess) / 1000).toFixed(1)}</b>t moved</span>
      ${mins ? `<span><b>${mins}</b> min</span>` : ''}
    </div>
    ${gains ? `<p class="hint">${gains} lift${gains > 1 ? 's' : ''} moved up. The detail is in History.</p>` : ''}
    <button class="btn-go" id="sheetclose">Done</button>
    ${sess.undoProg ? `<button id="reopen" data-reopen="${sess.id}" style="margin-top:8px">Finished by mistake — reopen</button>` : ''}
  </div>`;
  box.classList.add('on');
}

function showRollback({ did, cannot }, elapsed) {
  $('#sheet').innerHTML = `<div class="summary">
    <h3>Reopened</h3>
    ${elapsed ? `<p class="hint">Clock picked up at ${Math.round(elapsed / 60)} min.</p>` : ''}
    ${did.length ? `<p>Rolled back:</p><ul class="rbk">${did.map(x => `<li>${x}</li>`).join('')}</ul>`
      : '<p>The ledger recorded no changes, so there was nothing to roll back.</p>'}
    ${cannot.length ? `<p class="hint">Left as they are, because the old value was not recorded:
      ${cannot.join(', ')}. Records only ever move up, so that costs nothing.</p>` : ''}
    <button class="btn-go" id="sheetclose">Got it</button>
  </div>`;
  $('#sheet').classList.add('on');
}

/* A destructive action deserves a sentence about what it destroys, not a
   native dialog people dismiss by reflex. */
function askConfirm({ title, body, label, act, danger }) {
  const box = $('#sheet');
  box.innerHTML = `<div class="summary">
    <h3>${title}</h3>
    <p>${body}</p>
    <button class="btn-go ${danger ? 'danger' : ''}" data-confirm="${act}">${label}</button>
    <button id="sheetclose" style="margin-top:8px">Cancel</button>
  </div>`;
  box.classList.add('on');
}

/* ═══ feedback ══════════════════════════════════════════════
   Notes against a build, carried in the backup so they travel with your data.
   A note belongs to the version it was written on: once the app is newer,
   the note has been acted on (or deliberately not) and becomes read-only. */

const verNum = v => {
  const m = String(v || '').match(/^v(\d+)(?:\.(\d+))?/);
  return m ? (+m[1]) * 1000 + (+(m[2] || 0)) : 0;
};
const fbLive = f => verNum(f.version) >= verNum(APP_BUILD);

function feedbackSection() {
  const all = S.feedback || [];
  const live = all.filter(fbLive);
  const old = all.filter(f => !fbLive(f));
  const byVer = {};
  for (const f of old) (byVer[f.version] = byVer[f.version] || []).push(f);
  const vers = Object.keys(byVer).sort((a, b) => verNum(b) - verNum(a));
  const when = iso => new Date(iso).toLocaleDateString('en-ZA', { day: 'numeric', month: 'short' });

  return `<p class="eyebrow">Feedback for ${APP_BUILD}</p>
    <div class="card" style="padding:14px">
      <textarea id="fbnew" rows="3" placeholder="What should change? It is saved with your backup."></textarea>
      <div class="btn-row"><button class="btn-go" id="fbadd">Add note</button></div>
      ${live.length ? `<div class="fblist">${live.map(f => fbEdit === f.id
        ? `<div class="fbitem editing">
            <textarea id="fbedit" rows="3">${esc(f.text)}</textarea>
            <div class="btn-row">
              <button class="btn-sm btn-go" data-fbsave="${f.id}">Save</button>
              <button class="btn-sm" data-fbcancel="1">Cancel</button>
            </div></div>`
        : `<div class="fbitem">
            <p>${esc(f.text).replace(/\n/g, '<br>')}</p>
            <div class="fbmeta mono">${when(f.created)}${f.updated ? ' · edited' : ''}</div>
            <div class="fbacts">
              <button class="btn-sm" data-fbedit="${f.id}">Edit</button>
              <button class="btn-sm btn-quiet" data-fbdel="${f.id}">Remove</button>
            </div></div>`).join('')}</div>`
        : '<p class="hint" style="margin-top:10px">Nothing noted against this build yet.</p>'}
      <p class="hint">Export a copy and send the file over — I will read the notes from it.</p>
    </div>
    ${old.length ? `<details class="fbold" ${fbOld ? 'open' : ''}>
      <summary data-fbold="1">Earlier builds · ${old.length} note${old.length > 1 ? 's' : ''}</summary>
      ${vers.map(v => `<div class="fbver mono">${v}</div>
        ${byVer[v].map(f => `<div class="fbitem readonly"><p>${esc(f.text).replace(/\n/g, '<br>')}</p>
          <div class="fbmeta mono">${when(f.created)}</div></div>`).join('')}`).join('')}
    </details>` : ''}`;
}

/* ═══ history ═══════════════════════════════════════════════ */

/* Effort out of five. RPE on the main lift is the honest signal when it is
   there; otherwise how much of what was prescribed actually landed. */
/* Session score out of five, where five is a good session. Completion is the
   backbone — did you do what was asked — and effort only sharpens it, so a
   session where everything landed comfortably still scores well rather than
   being punished for not hurting. */
function effortOf(sess) {
  const working = sess.items.flatMap(i => i.sets).filter(s => !s.warm && s.target != null);
  const logged = working.filter(s => s.reps != null);
  if (!logged.length) return 1;

  const hit = logged.filter(s => s.reps >= s.target).length;
  const completion = hit / Math.max(1, working.length);
  let score = 1 + completion * 4;

  const rpes = sess.items.filter(i => i.kind === 'main')
    .flatMap(i => i.sets).filter(s => s.rpe).map(s => s.rpe);
  if (rpes.length) {
    const mean = rpes.reduce((a, b) => a + b, 0) / rpes.length;
    if (mean >= 9 && completion >= 0.95) score = 5;
    else if (mean <= 6.5) score = Math.min(score, 3.5);
  }
  if (sess.easy) score = Math.min(score, 3);
  return Math.max(1, Math.min(5, Math.round(score)));
}

const EFFORT_COLOUR = ['#5C6470', '#C8202D', '#E07B1F', '#E8B305', '#5D9E3A', '#1E7A46'];

function sessionTonnage(sess) {
  return sess.items.reduce((t, it) => t + it.sets.reduce((u, s) =>
    u + (s.reps != null && s.w ? s.w * s.reps : 0), 0), 0);
}

/* Monday-keyed buckets, newest week first */
function sessionsByWeek() {
  const weeks = new Map();
  for (const s of S.sessions.filter(x => x.done)) {
    const k = iso(mondayOf(parseDay(s.date)));
    if (!weeks.has(k)) weeks.set(k, []);
    weeks.get(k).push(s);
  }
  /* Newest week at the top, but the week itself reads Monday to Sunday —
     a week reversed inside is harder to recognise than one in order. */
  for (const list of weeks.values())
    list.sort((a, b) => a.date.localeCompare(b.date) || (a.completedAt || '').localeCompare(b.completedAt || ''));
  return [...weeks.entries()].sort((a, b) => b[0].localeCompare(a[0]));
}

/* ═══ views ═════════════════════════════════════════════════ */

let VIEW = 'today', draft = null, openWeek = null;
let addQuery = '', addOpen = false, progressTab = 'status', openSession = null, libQuery = '';
let openHist = null, fbEdit = null, fbOld = false;

/* Was this day's session completed in the current Monday-to-Sunday week? */
function doneThisWeek(dayKey) {
  const start = mondayOf(new Date());
  return S.sessions.some(x => x.done && x.dayKey === dayKey && parseDay(x.date) >= start);
}

function sessionFor(ds) {
  const found = S.sessions.find(s => s.date === ds && !s.adhoc);
  if (found) return found;
  /* A day with a start date (Saturday arms) is a rest day until then. */
  const key = Object.values(DAYS).find(d => d.weekday === parseDay(ds).getDay() && (!d.since || ds >= d.since))?.key;
  return key ? buildPlanned(ds, key) : null;
}

function barDiagram(w) {
  const sp = plateSplit(w);
  if (sp.over) return `<div class="bar"><span class="lbl mono">${w}kg</span></div>`;
  const pl = p => `<span class="pl" style="height:${16 + p * 1.05}px;background:${PLATE_COLOUR[p]}"></span>`;
  return `<div class="bar">${sp.side.slice().reverse().map(pl).join('')}<span class="sleeve"></span>
    <span class="lbl mono">${w}kg${sp.rem > 0.01 ? '≈' : ''}</span>
    <span class="sleeve"></span>${sp.side.map(pl).join('')}</div>`;
}


/* ═══ equipment ═════════════════════════════════════════════
   Kit varies by club. Marking something unavailable removes it from that
   club only, and pulls in the nearest same-pattern replacement. */

const outAt = (club = S.club) => (S.clubOut && S.clubOut[club]) || [];

/* Equipment class, so a substitute resembles what it replaces. */
const kitOf = a => a.band ? 'band' : a.bodyweight ? 'bodyweight' : a.machine ? 'machine'
  : a.bar ? 'bar' : a.dbl ? 'dumbbell' : 'free';

function substituteFor(id, taken = new Set(), homeOnly = false) {
  const out = outAt(), a = ACCESSORIES[id];
  if (!a) return null;
  const usable = c => {
    const x = ACCESSORIES[c];
    if (!x || c === id || out.includes(c) || taken.has(c)) return false;
    if (homeOnly) return !!x.home;
    /* At a gym, bands and bodyweight work are a step down in load, not a
       substitute. The library lists them first alphabetically-ish, which is
       exactly how a band row turned up in place of a machine row. */
    return !x.band && !x.bodyweight;
  };
  /* Declared variants first, then the same pattern ranked by how closely the
     equipment matches — a machine wants a cable or a machine, a barbell wants
     a barbell — then anything else that trains the pattern. */
  const want = kitOf(a);
  const closeness = c => {
    const k = kitOf(ACCESSORIES[c]);
    if (k === want) return 0;
    if ((want === 'machine' && k === 'free') || (want === 'bar' && k === 'dumbbell')
        || (want === 'dumbbell' && k === 'bar')) return 1;
    return 2;
  };
  const variants = (a.variants || []).filter(usable);
  if (variants.length) return variants[0];
  const same = Object.keys(ACCESSORIES)
    .filter(c => ACCESSORIES[c].pattern === a.pattern && usable(c))
    .sort((p, q) => closeness(p) - closeness(q));
  return same[0] || null;
}

/* Each resolved exercise keeps the index of the slot it came from. A slot can
   be dropped when nothing at this club substitutes for it, which shifts every
   later position — so anything keyed to a slot (a superset) has to follow the
   slot, not the position in the resolved list. */
function resolveSlots(ids, homeOnly) {
  const out = outAt(), taken = new Set(), resolved = [];
  ids.forEach((id, slot) => {
    if (!out.includes(id)) { taken.add(id); resolved.push({ id, slot }); return; }
    const sub = substituteFor(id, taken, homeOnly);
    if (sub) { taken.add(sub); resolved.push({ id: sub, slot }); }
  });
  return resolved;
}
const resolveWork = (ids, homeOnly) => resolveSlots(ids, homeOnly).map(r => r.id);

/* Which work slots end in a drop set. A member names any exercise in its
   slot, so a rotating slot carries the drop set whichever exercise it
   resolves to that cycle, and a substitution keeps it too. */
function dropSlots(D) {
  const on = new Set();
  for (const member of D.dropsets || []) {
    const slot = D.work.findIndex(w => [].concat(w).includes(member));
    if (slot >= 0) on.add(slot);
  }
  return on;
}

/* About a quarter lighter, rounded DOWN to something loadable, and always
   lighter than the set before it — a drop that rounds back to the working
   weight is not a drop. Bodyweight work has nothing to drop. */
function dropWeight(w, a) {
  if (!w) return null;
  const step = (a && (a.bar ? BAR_STEP : a.inc)) || 1.25;
  const d = Math.floor((w * 0.75) / step) * step;
  return d > 0 && d < w ? d : null;
}

/* As many as you can, so the target is only the line for colouring it: half
   the working reps. It never decides progression. */
const dropSet = (w, reps, a) => {
  const dw = dropWeight(w, a);
  return dw ? { w: dw, target: Math.max(4, Math.round(reps / 2)), drop: true, reps: null } : null;
};

/* ═══ records ═══════════════════════════════════════════════ */

function noteRecord(lift, w, reps, date) {
  const r = S.records[lift] = S.records[lift] || {};
  if (!r.w || e1rm(w, reps) > e1rm(r.w, r.reps)) { r.w = w; r.reps = reps; r.date = date; }
}

/* What the lift is worth NOW. A tested single from seven months ago is not
   evidence of today's capacity, so recent logged work wins when there is any;
   the seeded record is the fallback for a lift with no history yet. */
const CEILING_WINDOW_DAYS = 84;

function currentCeiling(lift) {
  const st = S.mains[lift];
  const cut = iso(new Date(Date.now() - CEILING_WINDOW_DAYS * 864e5));
  const recent = (st?.hist || []).filter(h => h.d >= cut).map(h => h.e1rm).filter(Boolean);
  if (recent.length) return Math.max(...recent);
  const r = bestEstimate(lift);
  return r ? Math.max(r.est || 0, r.tested ? r.tested.w : 0) : 0;
}

/* Rounded DOWN to the bar's increment. Rounding to nearest keeps the drift:
   90% of a 137kg bench is 123.3, which rounds up to the 125 you already had. */
const tmTarget = ceiling => Math.floor(ceiling * 0.9 / BAR_STEP) * BAR_STEP;

const bestEstimate = lift => {
  const r = S.records[lift];
  if (!r) return null;
  const est = r.w ? Math.round(e1rm(r.w, r.reps)) : null;
  return { est, tested: r.tested || null, best: r.w ? r : null };
};

/* ═══ on track ══════════════════════════════════════════════ */

/* A drop set is a few reps tacked onto the end of a set, not a set of its
   own, so it counts as half. Counted whole, three drop sets a week made chest
   and triceps look a set and a half better than they were. Rehab sets do not
   count at all: they are loading a tendon, not training a muscle. */
const setWeight$ = x => x.drop ? 0.5 : 1;

function setsLast7ByMuscle() {
  const cut = Date.now() - 7 * 864e5, m = {};
  for (const s of S.sessions) {
    if (!s.done || parseDay(s.date) < cut) continue;
    for (const it of s.items) {
      if (it.kind === 'rehab') continue;
      const logged = it.sets.filter(x => x.reps != null && !x.warm).reduce((n, x) => n + setWeight$(x), 0);
      if (!logged) continue;
      if (it.kind === 'core') { m.core = (m.core || 0) + logged; continue; }
      const pat = it.kind === 'main' ? MAINS[it.ref]?.pattern : ACCESSORIES[it.ref]?.pattern;
      const mus = MUSCLE_OF[pat];
      if (mus) m[mus] = (m[mus] || 0) + logged;
    }
  }
  return m;
}

/* How many programmed sessions fell between two moments, inclusive of today */
function scheduledBetween(fromMs, toMs) {
  let n = 0;
  const d = new Date(fromMs); d.setHours(12, 0, 0, 0);
  const end = new Date(toMs); end.setHours(12, 0, 0, 0);
  /* A day added later (Saturday arms, v52) is only due from when it existed,
     or every week before it would read as a missed session. */
  while (d <= end) {
    const ds = iso(d);
    if (Object.values(DAYS).some(D => D.weekday === d.getDay() && (!D.since || ds >= D.since))) n++;
    d.setDate(d.getDate() + 1);
  }
  return n;
}

function trackStatus() {
  const done = S.sessions.filter(s => s.done && !s.adhoc);
  const cut = Date.now() - 28 * 864e5;
  const recent = done.filter(s => parseDay(s.date) >= cut).length;
  /* Counting a whole week's sessions as due on Tuesday reads as "behind"
     when you are in fact bang on schedule. Only days that have already
     arrived count. */
  let expected = scheduledBetween(
    Math.max(parseDay(S.created).getTime(), cut), Date.now());
  /* The day you installed the app is only fairly counted as due if you
     actually trained it — otherwise a Friday install reports a missed Friday
     before the thing was even on your phone. */
  const born = parseDay(S.created);
  const scheduledDays = Object.values(DAYS).map(d => d.weekday);
  if (scheduledDays.includes(born.getDay())
      && born.getTime() >= cut
      && !S.sessions.some(x => x.done && x.date === S.created)) expected--;
  expected = Math.max(0, expected);
  const adherence = expected ? Math.min(1, recent / expected) : 1;

  const cycles = Math.max(0, cycleNo(today()) - 1);
  let gained = 0, due = 0;
  for (const [k, m] of Object.entries(MAINS)) {
    gained += S.mains[k].tm - m.tm;
    due += cycles * m.inc;
  }
  const strength = due > 0 ? gained / due : null;

  const vol = setsLast7ByMuscle();
  const short = Object.entries(VOLUME_TARGET)
    .filter(([k, t]) => (vol[k] || 0) < t * 0.7)
    .map(([k]) => k);
  const stalls = Object.keys(S.acc).filter(id => S.acc[id].misses >= 2).length;

  let verdict, tone;
  if (expected < 3) { verdict = 'Just started — nothing to judge yet'; tone = 'flat'; }
  else if (done.length < 3) { verdict = 'Too early to tell — log a couple more sessions'; tone = 'flat'; }
  else if (adherence < 0.7) { verdict = 'Behind on sessions. Consistency outranks everything else here'; tone = 'down'; }
  else if (strength !== null && strength < 0.5 && cycles >= 1) { verdict = 'Showing up, but the main lifts are not moving'; tone = 'down'; }
  else if (short.length > 3) { verdict = 'On the lifts, light on volume this week'; tone = 'warn'; }
  else { verdict = 'On track'; tone = 'up'; }

  return { verdict, tone, adherence, recent, expected, strength, gained, due, short, stalls, vol, cycles };
}

/* ═══ previous attempts ═════════════════════════════════════
   The useful question mid-set is not "what does the plan say" but "what did
   I do last time". Older history entries stored only a reps array, so those
   are read back as best they can be. */

function lastAttempt(kind, ref) {
  if (kind === 'core') {
    const h = (S.coreHist || {})[`${ref}:${coreLevel(ref)}`];
    const last = h && h.length ? h[h.length - 1] : null;
    return last ? { date: last.d, label: last.label || null, club: last.club || null, sets: last.sets } : null;
  }
  const st = kind === 'main' ? S.mains[ref] : S.acc[ref];
  const h = st && st.hist && st.hist.length ? st.hist[st.hist.length - 1] : null;
  if (!h) return null;
  const sets = h.sets || (h.reps || []).map(r => ({ w: h.w, reps: r, target: h.target ?? null, rpe: null }));
  return { date: h.d, label: h.label || null, club: h.club || null, sets };
}

/* History holds working sets only. `i` indexes it.sets, which counts ramps too,
   so comparing by raw index shifts every dot by the number of ramp sets — the
   moment a ramp appears where there was none, finished work reads as missing. */
function workingIndex(it, i) {
  return it.sets.slice(0, i).filter(x => !x.warm).length;
}

/* green hit, amber short, grey when the prescription has changed since */
function setStatus(it, s, i) {
  const prev = lastAttempt(it.kind, it.ref);
  if (s.warm) return { k: 'new', prev, p: null, warm: true };
  const p = prev && prev.sets[workingIndex(it, i)];
  if (!p || p.reps == null) return { k: 'new', prev, p: null };
  /* History written before targets were stored cannot be judged — comparing
     it against today's target marks work you actually completed as a miss,
     because the target went up precisely because you hit it. */
  if (p.target == null) return { k: 'new', prev, p, unknown: true };
  if (p.w !== s.w || p.target !== s.target) return { k: 'new', prev, p };
  return { k: p.reps >= p.target ? 'hit' : 'miss', prev, p };
}

/* ═══ set completion ════════════════════════════════════════ */

let setClock = null;   // one running set at a time

function startSetClock(itemIdx, setIdx, label) {
  stopSetClock();
  setClock = { itemIdx, setIdx, t0: Date.now(), label };
  setClock.h = setInterval(() => {
    /* Off screen — another tab, a collapsed card — the clock keeps time and
       just has nothing to paint. Logging the set is what stops it. */
    const el = $(`[data-item="${setClock?.itemIdx}"] [data-set="${setClock?.setIdx}"] .live`);
    if (el && setClock) el.textContent = mmss(Math.max(0, Math.round((Date.now() - setClock.t0) / 1000)));
  }, 500);
}

/* v50 — when a rest runs out (or is skipped) and the exercise has a set still
   to do, that set's clock starts by itself, from the moment the rest ended.
   Logging the reps stops it, as the Start button always did. Holds measured
   in seconds keep their own timer, and nothing starts over a clock you have
   already started yourself. */
function autoStartNext(next, t0) {
  if (!next || setClock) return;
  const sess = $('#v-today')?._sess;
  if (!sess || sess.id !== next.sessId || sess.done) return;
  const idx = sess.items.findIndex(i => i.kind === next.kind && i.ref === next.ref);
  const it = sess.items[idx];
  if (!it || it.unit === 'secs') return;
  const si = it.sets.findIndex((x, j) => j > next.setIdx && x.reps == null);
  if (si < 0) return;
  startSetClock(idx, si, it.name);
  setClock.t0 = Math.min(Date.now(), t0 || Date.now());
  redrawItem(sess, idx);
}
function stopSetClock() {
  if (setClock?.h) clearInterval(setClock.h);
  const el = setClock;
  setClock = null;
  return el ? Math.round((Date.now() - el.t0) / 1000) : null;
}

function pop(text, miss) {
  const el = $('#pop');
  el.textContent = text;
  el.className = 'pop' + (miss ? ' miss' : '');
  void el.offsetWidth;               // restart the animation
  el.classList.add('go');
  if (!miss && navigator.vibrate) navigator.vibrate(35);
  clearTimeout(pop._t);
  pop._t = setTimeout(() => el.classList.remove('go'), 1300);
}

function phraseFor(hit) {
  if (!hit) return MISS_PHRASES[Math.floor(Math.random() * MISS_PHRASES.length)];
  const pool = S.settings.language === 'clean'
    ? PHRASES.clean : [...PHRASES.clean, ...PHRASES.salty];
  return pool[Math.floor(Math.random() * pool.length)];
}

/* Where an exercise started out of order belongs: straight after the last one
   you have started, and never above the warm-up block. Only ever up the list —
   going back to one you skipped leaves it where it is. */
function orderTarget(sess, idx) {
  const started = x => (x.sets || []).some(y => y.reps != null) || (x.doneIds || []).length > 0;
  let last = -1, floor = 0;
  sess.items.forEach((x, j) => { if (j !== idx && started(x)) last = j; });
  while (floor < sess.items.length && ['prep', 'mobility'].includes(sess.items[floor].kind)) floor++;
  const to = Math.max(last + 1, floor);
  return to < idx ? to : idx;
}

/* Moves the card and scrolls by exactly the distance it moved, so the set you
   just logged stays under your thumb instead of the page jumping. */
function moveItem(sess, from, to) {
  const before = $(`[data-item="${from}"]`);
  const top0 = before && typeof before.getBoundingClientRect === 'function' ? before.getBoundingClientRect().top : null;
  const clockOn = setClock ? sess.items[setClock.itemIdx] : null;
  const [it] = sess.items.splice(from, 1);
  sess.items.splice(to, 0, it);
  openHist = null;
  renderToday();
  const card = $(`[data-item="${to}"]`);
  if (card) {
    card.classList.add('open'); card.classList.add('moved');
    if (top0 != null && typeof card.getBoundingClientRect === 'function' && typeof window.scrollBy === 'function')
      window.scrollBy(0, card.getBoundingClientRect().top - top0);
  }
  /* A set clock running on another exercise follows that exercise. */
  if (clockOn) {
    const ni = sess.items.indexOf(clockOn);
    if (ni !== -1 && ni !== setClock.itemIdx) { const { setIdx, t0, label } = setClock; startSetClock(ni, setIdx, label); setClock.t0 = t0; }
  }
}

async function completeSet(sess, itemIdx, setIdx, reps) {
  const it = sess.items[itemIdx], s = it.sets[setIdx];
  const first = !it.sets.some(x => x.reps != null);
  const dur = (setClock && setClock.itemIdx === itemIdx && setClock.setIdx === setIdx)
    ? stopSetClock() : null;
  s.reps = reps;
  if (dur) s.dur = dur;
  /* When it was logged. The gaps between these are what the finish estimate
     learns your pace from, exercise by exercise. */
  s.at = Date.now();
  const hit = reps >= s.target;
  if (!s.warm) pop(phraseFor(hit), !hit);
  if (!S.sessions.find(x => x.id === sess.id)) S.sessions.push(sess);
  const to = first && !sess.done ? orderTarget(sess, itemIdx) : itemIdx;
  if (to !== itemIdx) moveItem(sess, itemIdx, to);
  await save();
  if (to === itemIdx) redrawItem(sess, itemIdx);
  /* Before a drop set the timer is a countdown to it, and says so. */
  const nxt = it.sets[setIdx + 1];
  startRest(restFor(it, s), nxt && nxt.drop && !s.warm
    ? `Drop to ${nxt.w}kg — as many as you can`
    : `${it.name} · set ${setIdx + 1} done`,
    { sessId: sess.id, kind: it.kind, ref: it.ref, setIdx });
  paintSession.at = 0; paintEta(); paintSession();
}

/* Changing a working weight has to rebuild the ramp underneath it. Leaving
   the old ramp in place is how you end up warming up with more than you are
   about to lift — and re-deriving the ramp from the stale weight is how an
   edit appears to snap back to the number you just replaced. */
function applyWeightToSession(sess, idx, w) {
  const it = sess?.items?.[idx];
  if (!it) return;

  for (const set of it.sets) if (set.reps == null && !set.warm && !set.drop) { set.w = w; delete set.full; }
  /* The drop set is re-derived from the new weight, not set to it. */
  for (const set of it.sets) if (set.drop && set.reps == null) {
    const dw = dropWeight(w, ACCESSORIES[it.ref]);
    if (dw) set.w = dw;
  }

  if (it.kind === 'acc' && ACCESSORIES[it.ref]) {
    const rampsLogged = it.sets.some(x => x.warm && x.reps != null);
    if (!rampsLogged) {
      const loaded = new Set();
      const before = sess.items.slice(0, idx);
      if (sess.dayKey && DAYS[sess.dayKey]?.main) loaded.add(MAINS[DAYS[sess.dayKey].main].pattern);
      for (const other of before) {
        const p = other.kind === 'acc' ? ACCESSORIES[other.ref]?.pattern
                : other.kind === 'main' ? MAINS[other.ref]?.pattern : null;
        if (p) loaded.add(p);
      }
      const fresh = accessoryRamp(ACCESSORIES[it.ref], w, loaded);
      it.sets = [...fresh, ...it.sets.filter(x => !x.warm)];
    }
  }

  /* A weight typed while the day is marked easy IS the weight being lifted.
     Re-applying the discount to it treated the typed number as the full
     working weight, so 20kg saved itself as 17.5kg. The full weight is
     back-derived instead, so turning easy off still restores something
     sensible rather than today's reduced number. */
  if (sess.easy) for (const set of it.sets)
    if (set.reps == null && set.w) {
      const step = (it.kind === 'main' || it.bar) ? BAR_STEP : 1.25;
      set.full = round(set.w / 0.85, step);
    }

  /* The ramp beneath a hand-set weight still has to stay below it. */
  for (let i = it.sets.length - 1; i >= 0; i--) {
    const s = it.sets[i];
    if (s.warm && s.reps == null && s.w && !s.bodyweight) {
      const firstWork = it.sets.find(x => !x.warm);
      if (firstWork && s.w >= firstWork.w) it.sets.splice(i, 1);
    }
  }
}

function redrawItem(sess, idx) {
  const card = $(`[data-item="${idx}"]`);
  if (!card) return;
  const open = card.classList.contains('open');
  card.outerHTML = itemCard(sess.items[idx], idx);
  if (open) $(`[data-item="${idx}"]`).classList.add('open');
}

/* ═══ set rendering ═════════════════════════════════════════ */

function setKind(s) {
  return s.warm ? 'warm' : s.drop ? 'drop' : s.open ? 'open' : s.backoff ? 'backoff' : 'work';
}

function setRow(it, s, i) {
  const kind = setKind(s);
  const u = it.unit === 'secs' ? 's' : '';
  const done = s.reps != null;
  const hit = done && s.reps >= s.target;
  const running = setClock?.itemIdx === it._idx && setClock?.setIdx === i;

  const label = {
    warm: 'Warm-up', open: 'Open set — the number is a minimum',
    backoff: 'Back-off — lighter, more reps',
    drop: 'Drop set — straight after the last set, as many as you can', work: null
  }[kind];

  const actions = done
    ? `<button class="result ${hit ? 'hit' : 'miss'}" data-undo="${i}">
         <b>${s.reps}${u}</b>${s.dur ? `<span class="mono dur"> ${mmss(s.dur)}</span>` : ''}
         <span class="undo">tap to undo</span></button>`
    : `<button class="go ${running ? 'live-on' : ''}" data-do="start" data-set="${i}">
         ${running ? '<span class="live mono">0:00</span>' : (it.unit === 'secs' ? 'Time it' : 'Start')}</button>
       <button class="ok" data-do="done" data-set="${i}">Done</button>
       <button class="alt" data-do="edit" data-set="${i}">Other<span>±</span></button>`;

  const editor = `<div class="editor" data-editor="${i}" hidden>
      <button data-adj="-1">−</button>
      <input type="number" inputmode="numeric" value="${s.target}" aria-label="Reps completed">
      <button data-adj="1">+</button>
      <button class="btn-go" data-save="${i}">Log it</button>
    </div>`;

  /* RPE shows on the set that is up next as well as on finished ones — the
     first working set, or one whose previous working set is logged. Shown
     only after logging, a custom rep count meant two passes through the same
     set: log the reps, then come back for the rating. Now it can be picked
     first, and logging keeps it. */
  const prevWork = (() => {
    for (let j = i - 1; j >= 0; j--) if (!it.sets[j].warm) return it.sets[j];
    return null;
  })();
  const upNext = !done && !s.warm && (!prevWork || prevWork.reps != null);
  const rpe = it.kind === 'main' && !s.warm && (done || upNext)
    ? `<div class="rpe ${done ? '' : 'pre'}" data-set="${i}">
         <span class="q">${done ? 'How hard was that?' : 'How hard? Rate it now or after logging'}<button class="what" data-what="rpe" aria-label="What RPE means">?</button></span>
         <span class="nums">${Object.entries(RPE_SCALE).map(([v, r]) =>
           `<button data-rpe="${v}" aria-pressed="${s.rpe === +v}" style="--rc:${r.colour}">${v}</button>`).join('')}</span>
         ${s.rpe ? `<span class="rdesc" style="--rc:${RPE_SCALE[s.rpe].colour}">
             <b>${RPE_SCALE[s.rpe].label}</b> · ${RPE_SCALE[s.rpe].rir}
             <span>${RPE_SCALE[s.rpe].body}</span></span>` : ''}
       </div>` : '';

  return `<div class="set ${done ? (hit ? 'hit' : 'miss') : ''} k-${kind}" data-set="${i}">
      <div class="line">
        <span class="n mono">${s.warm ? '·' : s.drop ? '↓' : workingIndex(it, i) + 1}</span>
        ${s.warm || s.drop ? '' : (() => {
          const st = setStatus(it, s, i);
          const open = openHist === `${it._idx}:${i}`;
          const title = { hit: 'Hit it last time', miss: 'Fell short last time', new: 'First go at this' }[st.k];
          return `<button class="hdot ${st.k} ${open ? 'on' : ''}" data-hist="${it._idx}|${i}"
                    aria-label="${title}" title="${title}"></button>`;
        })()}
        <span class="presc">
          <span class="w mono">${s.bodyweight ? 'bodyweight' : s.w ? s.w + 'kg' : 'bodyweight'}</span>
          <span class="x">×</span>
          <span class="r">${s.drop ? 'AMRAP' : s.open ? s.target + '+' : s.target + u}</span>
          <button class="what" data-what="${kind === 'work' ? 'work' : kind}" aria-label="What this means">?</button>
        </span>
        ${label ? `<span class="kindlabel mono">${label}</span>` : ''}
      </div>
      <div class="acts">${actions}</div>
      ${openHist === `${it._idx}:${i}` && !s.warm ? (() => {
        const st = setStatus(it, s, i);
        if (!st.prev) return `<div class="hprev"><span class="hp-none">No record of this one yet — this is your first logged attempt.</span></div>`;
        const p = st.p;
        const when = parseDay(st.prev.date).toLocaleDateString('en-ZA', { weekday: 'short', day: 'numeric', month: 'short' });
        return `<div class="hprev ${st.k}">
          <div class="hp-when mono">${when}${st.prev.label ? ' · ' + st.prev.label : ''}${st.prev.club ? ' · ' + st.prev.club : ''}</div>
          ${!p ? '' : p.target == null ? '' : ''}
          ${p ? `<div class="hp-row">
            <span class="hp-w mono">${p.w ? p.w + 'kg' : 'bodyweight'}</span>
            <span class="hp-r"><b>${p.reps}${it.unit === 'secs' ? 's' : ''}</b>${p.target != null ? ` of ${p.target}${it.unit === 'secs' ? 's' : ''}` : ''}</span>
            ${p.rpe ? `<span class="hp-rpe mono" style="--rc:${RPE_SCALE[p.rpe] ? RPE_SCALE[p.rpe].colour : 'var(--dust)'}">RPE ${p.rpe}</span>` : ''}
            <span class="hp-v">${st.k === 'hit' ? 'hit' : st.k === 'miss' ? 'short'
              : st.unknown ? 'target not recorded then' : 'prescription has changed since'}</span>
          </div>` : '<div class="hp-row"><span class="hp-none">Set not logged last time.</span></div>'}
          ${st.prev.sets.length > 1 ? `<div class="hp-all mono">whole exercise: ${st.prev.sets.map(x =>
            (x.reps == null ? '—' : x.reps) + (x.target != null && x.reps != null && x.reps < x.target ? '*' : '')).join(' · ')}</div>` : ''}
        </div>`;
      })() : ''}
      ${editor}${rpe}
    </div>`;
}

function itemCard(it, idx) {
  it._idx = idx;

  if (isList(it)) {
    const ticked = it.doneIds || [];
    const allDone = ticked.length >= it.list.length;
    return `<div class="card ${it.kind === 'prep' ? 'prep' : it.kind === 'cardio' ? 'cardio' : ''} ${allDone ? 'done' : ''}" data-item="${idx}">
      <div class="head"><span class="idx mono">${String(idx + 1).padStart(2, '0')}</span>
        <span class="nm"><span class="t">${it.name}</span>
        <span class="s mono">${allDone ? 'done' : it.kind === 'cardio' ? 'after the weights · easy, conversational pace' : ticked.length + '/' + it.list.length + ' · before you touch anything heavy'}</span></span>
        <span class="tick">✓</span></div>
      <div class="body">${it.list.map(m => {
        const on = ticked.includes(m.id);
        return `<div class="movement ${on ? 'ticked' : ''}">
          <div class="prepline">
            <span class="presc mono">${m.name}</span>
            <span class="mono dur">${m.detail || m.sets || m.secs + 's'}</span>
          </div>
          ${m.cue ? `<p class="mcue">${m.cue}</p>` : ''}
          <div class="mrow">
            <a class="watch" href="${howToUrl(m.name)}" target="_blank" rel="noopener">Watch it →</a>
            <button class="mtick ${on ? 'on' : ''}" data-tick="${idx}|${m.id}">${on ? '✓ done' : 'Done'}</button>
          </div>
        </div>`;
      }).join('')}
      ${it.list.length > 1 ? `<div class="btn-row"><button class="btn-sm" data-tickall="${idx}">${allDone ? 'Clear all' : 'Mark the whole block done'}</button></div>` : ''}
      </div></div>`;
  }

  const done = it.sets.length && it.sets.every(s => s.reps != null);
  const logged = it.sets.filter(s => s.reps != null).length;
  const pl = it.kind === 'acc' ? plateauFor(it.ref) : null;
  const cue = CUES[it.ref];
  const sub = it.kind === 'rehab' ? `Stage ${it.stage + 1} of ${REHAB.stages.length} · ${it.sets.length} × ${it.sets[0].target}${it.unit === 'secs' ? 's' : ''} · ${it.sets[0].w}kg · right arm`
    : it.kind === 'main' ? `${it.wave} · TM ${S.mains[it.ref].tm}kg`
    : it.kind === 'core' ? `${it.quality} · level ${it.level}/${it.levels} · ${it.sets.length} × ${it.sets[0].target}${it.unit === 'secs' ? 's' : ''}${it.sets[0].w ? ' · ' + it.sets[0].w + 'kg' : ''}`
    : (() => { const w = it.sets.filter(x => !x.warm);
        const r = it.sets.length - w.length;
        return `${w.length} × ${w[0].target} · ${w[0].w}kg${it.dbl ? ' each hand' : ''}${r ? ' · ' + r + ' ramp' : ''}`; })();

  /* A1/A2 in place of the running number, and a line saying how to run it. */
  const myNote = exNote(it);
  return `<div class="card ${done ? 'done' : ''} ${pl ? 'stalled' : ''} ${it.kind === 'rehab' ? 'rehab' : ''}" data-item="${idx}">
    <div class="head"><span class="idx mono">${String(idx + 1).padStart(2, '0')}</span>
      <span class="nm"><span class="t">${it.name}${myNote ? '<span class="hasnote" aria-label="Has a note">✎</span>' : ''}</span>
        <span class="s mono">${sub}${logged && !done ? ` · ${logged}/${it.sets.length}` : ''}</span></span>
      <span class="tick">✓</span></div>
    <div class="body">
      ${myNote
        ? `<div class="exnote"><p>${esc(myNote.text).replace(/\n/g, '<br>')}</p>
            <button class="btn-sm btn-quiet" data-noteedit="${idx}">Edit note</button></div>`
        : `<button class="addnote" data-noteedit="${idx}">+ Add a note to this exercise</button>`}
      ${it.rehabFor ? `<p class="rehabfor mono">Standing in for ${ACCESSORIES[it.rehabFor]?.name || it.rehabFor} while the right arm settles. ${ACCESSORIES[it.ref]?.dbl
        ? 'Left arm at the programmed weight; right arm at whatever keeps it at 3/10 or under.'
        : 'Both arms share this one, so if the right elbow goes past 3/10, lighten the whole thing rather than grinding through.'}${it.ref === 'latpull' ? ' Shoulder-width or neutral grip, not wide.' : ''}</p>` : ''}
      ${it.kind === 'rehab' && it.askMorning ? `<div class="rehabq">
        <p>The morning after ${parseDay(it.askMorning).toLocaleDateString('en-ZA', { weekday: 'long' })}'s session, was the arm worse than it usually is?</p>
        <p class="hint" style="margin:0 0 8px">Compare with your normal mornings, not with no pain at all — a niggle that is always there is not a setback.</p>
        <div class="btn-row" style="margin:0">
          <button class="btn-sm" data-morning="${idx}|1">No worse than usual</button>
          <button class="btn-sm" data-morning="${idx}|0">Worse than usual</button></div></div>` : ''}
      ${it.kind === 'main' || it.bar ? barDiagram((it.sets.find(s => s.open) || it.sets.filter(s => !s.warm).at(-1) || it.sets.at(-1)).w) : ''}
      <div class="howto">
        <p class="cue">${it.cue || cue || it.note || 'Control the weight through the whole range. If form breaks, the set is over.'}</p>
        ${it.kind === 'core' && it.nextName ? `<p class="nextrung mono">Two clean sessions unlocks: ${it.nextName}</p>` : ''}
        ${it.kind === 'core' && !it.nextName ? `<p class="nextrung mono">Top of this ladder</p>` : ''}
        <a class="watch" href="${howToUrl(it.name)}" target="_blank" rel="noopener">Watch how it is done →</a>
      </div>
      ${it.note && cue ? `<p class="hint">${it.note}</p>` : ''}
      ${it.kind !== 'main' ? `<div class="wadj">
        <span class="wl">Working weight${it.dbl ? ' · each hand' : ''}</span>
        <span class="step">
          <button data-wn="-1" data-wk="${it.kind}" data-wr="${it.ref}" data-wi="${idx}" aria-label="Less">−</button>
          <input type="number" inputmode="decimal" value="${(it.sets.find(x => !x.warm) || it.sets[0]).w}"
                 data-wv="${it.ref}" data-wk="${it.kind}" data-wi="${idx}" aria-label="Working weight">
          <button data-wn="1" data-wk="${it.kind}" data-wr="${it.ref}" data-wi="${idx}" aria-label="More">+</button>
        </span></div>` : ''}
      ${it.sets.map((s, i) => setRow(it, s, i)).join('')}
      ${it.kind === 'rehab' ? `<div class="rpe pain" data-set="pain">
        <span class="q">How much did it hurt during, 0–10?</span>
        <span class="rbtns">${Array.from({ length: 11 }, (_, n) =>
          `<button data-pain="${idx}|${n}" aria-pressed="${it.pain === n}" class="${n <= REHAB.clean ? 'ok' : n <= REHAB.setback ? 'mid' : 'hi'}">${n}</button>`).join('')}</span>
        <p class="hint" style="margin:6px 0 0">3 or under moves you on. 4–5 holds where you are. Over 5 — or a morning after that is worse than usual — steps back.</p>
      </div>` : ''}
      <div class="btn-row">
        ${it.kind === 'acc' ? `<button class="btn-sm btn-quiet" data-unavailable="${idx}">Not available here</button>` : ''}
        ${it.added ? `<button class="btn-sm btn-quiet" data-remove="${idx}">Remove</button>` : ''}
      </div>
      ${pl ? `<div class="plateau" data-plateau="${it.ref}">
        <div class="why mono">Stalled ${pl.misses} sessions at this load</div>
        Two sessions short of target. Holding here rarely fixes it — change one variable.
        <div class="opts">${pl.opts.map((o, i) => `<button data-opt="${i}"><b>${o.label}</b><br>
          <span style="color:var(--dust);font-size:12px">${o.why}</span></button>`).join('')}</div></div>` : ''}
    </div></div>`;
}

/* ═══ adding to a session in progress ═══════════════════════ */

function suggestionsFor(sess) {
  const D = DAYS[sess.dayKey];
  const already = new Set(sess.items.map(i => i.ref));
  const atHome = sess.venue === 'home';
  let pats;
  if (D) pats = D.key.startsWith('lower') ? ['squat', 'hinge', 'calf']
    : D.key === 'home' ? ['biceps', 'rear', 'lat', 'triceps']
    : D.key === 'upperA' ? ['hpush', 'hpull', 'vpull', 'biceps', 'triceps', 'rear', 'lat']
    : ['vpush', 'lat', 'rear', 'hpush', 'vpull', 'biceps', 'triceps'];
  else pats = Object.keys(ADHOC_FOCUS).flatMap(k => ADHOC_FOCUS[k].patterns);

  return Object.entries(ACCESSORIES)
    .filter(([id, a]) => pats.includes(a.pattern) && !already.has(id))
    .filter(([, a]) => atHome ? a.home : !(a.band || a.bodyweight))
    .sort((a, b) => (S.acc[a[0]].lastDone || '').localeCompare(S.acc[b[0]].lastDone || ''))
    .slice(0, 8);
}

function addPanel(sess) {
  const q = (addQuery || '').trim().toLowerCase();
  const rec = new Set(suggestionsFor(sess).map(([id]) => id));
  const already = new Set(sess.items.map(i => i.ref));
  const atHome = sess.venue === 'home';

  let list = Object.entries(ACCESSORIES)
    .filter(([id]) => !already.has(id))
    .filter(([id, a]) => !q || (a.name + ' ' + a.pattern + ' ' + (CUES[id] || '')).toLowerCase().includes(q));

  /* Recommended for this session float to the top; a keyword search still
     reaches anything in the library, home kit or not. */
  list.sort((a, b) => {
    const ra = rec.has(a[0]) ? 0 : 1, rb = rec.has(b[0]) ? 0 : 1;
    if (ra !== rb) return ra - rb;
    return (S.acc[a[0]].lastDone || '').localeCompare(S.acc[b[0]].lastDone || '');
  });
  const shown = q ? list.slice(0, 20) : list.slice(0, 10);

  return `<details class="addex" ${addOpen ? 'open' : ''}>
    <summary data-addtoggle>Add an exercise</summary>
    <input type="text" class="exsearch" id="addsearch" placeholder="Search all ${Object.keys(ACCESSORIES).length} exercises"
           value="${addQuery || ''}" autocomplete="off">
    <p class="hint" style="margin:8px 0 10px">${q
      ? shown.length + ' match' + (shown.length === 1 ? '' : 'es')
      : 'Suggested for this session first. Search to reach anything else.'}</p>
    ${shown.map(([id, a]) => `<button class="addrow ${rec.has(id) ? 'rec' : ''}" data-add="${id}">
        <span class="an">${a.name}${rec.has(id) ? '<i>suggested</i>' : ''}${atHome && !a.home ? '<i class="warnflag">needs a gym</i>' : ''}</span>
        <span class="aw mono">${S.acc[id].w}kg × ${S.acc[id].reps} · ${setsOf(id)} sets · ${a.pattern}</span>
      </button>`).join('')}
    ${!shown.length ? '<p class="hint">Nothing matches that.</p>' : ''}
  </details>`;
}

function renderToday() {
  const d = today(), el = $('#v-today');
  const sess = draft || sessionFor(d);
  /* Date off the session, not the clock: a session reopened the next morning
     is still Friday's session and should not be labelled Saturday. */
  const dayName = parseDay(sess?.date || d).toLocaleDateString('en-ZA', { weekday: 'long', day: 'numeric', month: 'short' });

  if (!sess) {
    el.innerHTML = `<p class="eyebrow">${dayName}</p>
      <div class="empty">No session scheduled.<br>Rest, run, or build something.</div>
      ${adhocForm()}`;
    el._sess = null; return;
  }

  el.innerHTML = `
    <p class="eyebrow">${dayName}${sess.venue === 'home' ? ' · at home' : ` · ${S.club}`}</p>
    <h2 style="font-size:22px;margin-bottom:2px">${sess.label}</h2>
    <p class="hint" style="margin:0 0 12px">${sess.adhoc ? 'Unplanned — it still counts.'
      : sess.note || `Week ${sess.week + 1} of 4 · ${sess.wave} · cycle ${cycleNo(d)}`}
      <span class="mono" style="color:var(--dust-2)"> · <span id="eta">${etaText(sess)}</span></span></p>

    ${sess.easy ? `<div class="flag amber"><div class="why mono">Easy day</div>
      Everything at 85%. This session will not move any weights up or down.</div>` : ''}
    ${!sess.done && !sess.adhoc && weeksHeldBack(sess.date) ? (() => {
      const n = weeksHeldBack(sess.date);
      return `<div class="flag" style="border-left-color:var(--go);background:rgba(59,130,246,.07)">
        <div class="why mono" style="color:var(--go)">Wave held back ${n} week${n > 1 ? 's' : ''}</div>
        You missed ${n === 1 ? 'a week' : n + ' weeks'}, so the wave waited rather than running on
        without you — this is the week you did not get to, not the one the calendar says.
        It picks up from here.</div>`;
    })() : ''}
    ${S.reopened === sess.id ? `<div class="flag" style="border-left-color:var(--go);background:rgba(59,130,246,.07)">
      <div class="why mono" style="color:var(--go)">Reopened</div>
      Logged sets are untouched and the progressions it had applied are rolled back
      — they get worked out again when you finish it.${sess.date !== today()
        ? ' This is not today\'s session; "Back to today" leaves it as it is.' : ''}</div>` : ''}

    ${sess.done ? '' : `<div class="btn-row" style="margin:0 0 14px">
      ${S.active?.id === sess.id
        ? `<button class="btn-sm" id="endsession">Stop clock</button>`
        : `<button class="btn-go" id="startsession">Start session</button>`}
      <button class="btn-sm ${sess.easy ? 'btn-go' : ''}" id="easy">${sess.easy ? 'Back to full' : 'Not feeling great'}</button>
    </div>`}
    ${sess.done ? `<div class="btn-row" style="margin:0 0 14px">
      <button class="btn-sm" data-reopen="${sess.id}">Reopen this session</button>
    </div>` : ''}

    ${sess.items.map(itemCard).join('')}
    ${sess.undo && !sess.done ? `<div class="flag" style="border-left-color:var(--go);background:rgba(59,130,246,.07)">
      <div class="why mono" style="color:var(--go)">Removed from this gym</div>
      ${sess.undo.item.name} was marked unavailable at ${sess.undo.club}.
      <div class="btn-row" style="margin-top:9px"><button class="btn-sm btn-go" id="undoremove">Undo, put it back</button></div>
    </div>` : ''}
    ${sess.done ? '' : addPanel(sess)}

    <div class="btn-row">
      <button class="btn-go" id="finish">${sess.done ? 'Saved' : 'Finish session'}</button>
      ${sess.adhoc ? '<button id="discard" class="btn-quiet">Discard</button>'
        : S.reopened === sess.id ? '<button id="discard" class="btn-quiet">Back to today</button>' : ''}
    </div>
    ${!sess.adhoc ? `<hr class="rule"><p class="eyebrow">Something extra</p>${adhocForm()}` : ''}`;
  el._sess = sess;
}

function adhocForm() {
  return `<div class="card" style="padding:14px">
    <label class="f">Focus</label>
    <select id="af">${Object.entries(ADHOC_FOCUS).map(([k, v]) => `<option value="${k}">${v.label}</option>`).join('')}</select>
    <label class="f">Time</label>
    <div class="chips" id="amin">
      <button data-m="20" aria-pressed="false">20 min</button>
      <button data-m="35" aria-pressed="true">35 min</button>
      <button data-m="50" aria-pressed="false">50 min</button></div>
    <label class="f">Where</label>
    <div class="chips" id="awhere">
      <button data-h="0" aria-pressed="true">Gym</button>
      <button data-h="1" aria-pressed="false">Home</button></div>
    <div class="btn-row"><button class="btn-go" id="abuild">Build session</button></div>
    <p class="hint">Uses your current weights and skips anything loaded hard in the last two days.</p></div>`;
}

function renderPlan() {
  const wk = weekIndex(today());
  $('#v-plan').innerHTML = `
    <p class="eyebrow">Cycle ${cycleNo(today())} · week ${wk + 1} of 4</p>
    <p class="hint" style="margin:0 0 10px">Percentages are of your training max, for the three prescribed sets. Tap a week to see the actual weights.</p>
    ${WAVE.map((w, i) => `<div class="card wavecard ${i === wk ? 'now' : ''} ${openWeek === i ? 'open' : ''}" data-week="${i}">
      <div class="wavehead">
        <span class="mono wk">W${i + 1}</span>
        <span class="display wname">${w.name}</span>
        ${i === wk ? '<span class="mono badge">this week</span>' : ''}
        <span class="mono pcts">${w.sets.map(s => Math.round(s[0] * 100) + '%').join(' · ')}</span>
      </div>
      ${openWeek === i ? `<div class="wavebody">
        ${Object.entries(MAINS).map(([k, m]) => `<div class="wlift">
          <span class="wln">${m.name}</span>
          <span class="mono wls">${w.sets.map(([pct, reps, open]) =>
            `${barRound(S.mains[k].tm * pct)}×${reps}${open ? '+' : ''}`).join('   ')}</span>
        </div>`).join('')}
        <p class="hint" style="margin:8px 0 0">${w.name === 'Deload'
          ? 'Everything light. Nothing is measured and nothing moves — the point is to arrive at the next cycle fresh.'
          : `Last set is open-ended: at least ${w.floor} reps, as many more as stay clean.`}</p>
      </div>` : ''}
    </div>`).join('')}

    <p class="eyebrow">The week</p>
    ${Object.values(DAYS).map(d => {
      const hit = doneThisWeek(d.key);
      return `<div class="card dayrow ${hit ? 'done' : ''}" style="padding:12px 14px">
      <div style="display:flex;align-items:baseline;gap:8px">
        <span class="display" style="font-size:17px">${['Sun','Mon','Tue','Wed','Thu','Fri','Sat'][d.weekday]} — ${d.label}</span>
        ${d.venue === 'home' ? '<span class="mono" style="font-size:10px;color:var(--warn);margin-left:auto">HOME</span>' : ''}
        ${d.since && today() < d.since ? `<span class="mono" style="font-size:10px;color:var(--go);margin-left:auto;white-space:nowrap">FROM ${parseDay(d.since).toLocaleDateString('en-ZA', { day: 'numeric', month: 'short' }).toUpperCase()}</span>` : ''}
        <span class="daytick ${hit ? 'on' : ''}" title="${hit ? 'done this week' : 'not yet'}">${hit ? '✓' : ''}</span>
      </div>
      <div class="mono" style="font-size:11.5px;color:var(--dust);margin-top:4px">
        ${d.main ? MAINS[d.main].name + ' · ' : ''}${slotsFor(d, cycleNo(today())).map((w, i) => (ACCESSORIES[w]?.name || '') + (Array.isArray(d.work[i]) ? ' ↻' : '')).filter(Boolean).join(' · ')}${d.core ? ` · ${d.core} core` : ''}${d.prepKey ? ' · warm-up' : ''}${d.cardio ? ` · stepper ${d.cardio.mins} min` : ''}
      </div></div>`;
    }).join('')}

    <p class="hint">↻ marks a slot that rotates to a different exercise each cycle — each one gets a full four weeks to progress before it hands over. Sunday is yours.</p>

    <p class="eyebrow">Core starting level</p>
    <div class="card" style="padding:14px">
      <div class="chips">${Object.entries(CORE_START).map(([k, v]) =>
        `<button data-cstart="${k}" aria-pressed="${(S.settings.coreStart || 'advanced') === k}">${v.label}</button>`).join('')}</div>
      <p class="hint">${CORE_START[S.settings.coreStart || 'advanced'].blurb} Resets every ladder — tune individual ones below afterwards.</p>
    </div>

    <p class="eyebrow">Core ladders</p>
    <p class="hint" style="margin:0 0 10px">Four qualities, ten ladders. Each session takes one from three different qualities, so nothing gets neglected. Two clean sessions moves a ladder up a rung.</p>
    ${CORE_ROTATION.map(q => `<div class="card" style="padding:12px 14px">
      <div class="mono" style="font-size:10px;letter-spacing:.1em;color:var(--dust-2);margin-bottom:6px">${q.toUpperCase()}</div>
      ${CORE_TRACKS.filter(t => t.quality === q).map(t => {
        const lv = coreLevel(t.id), pct = Math.round(((lv + 1) / t.levels.length) * 100);
        return `<div class="ladder">
          <div class="lrow"><span class="ln">${t.levels[lv].name}</span>
            <span class="step lstep">
              <button data-clv="-1" data-ct="${t.id}" aria-label="Easier">−</button>
              <span class="mono lv">${lv + 1}/${t.levels.length}</span>
              <button data-clv="1" data-ct="${t.id}" aria-label="Harder">+</button>
            </span></div>
          <div class="track"><i style="width:${pct}%"></i></div>
        </div>`;
      }).join('')}
    </div>`).join('')}

    <p class="eyebrow">Every exercise</p>
    <div class="card" style="padding:13px 14px">
      <input type="text" class="exsearch" id="libsearch" placeholder="Search ${Object.keys(ACCESSORIES).length} exercises for your working weight"
             value="${libQuery || ''}" autocomplete="off">
      ${libQuery.trim() ? (() => {
        const q = libQuery.trim().toLowerCase();
        const hits = Object.entries(ACCESSORIES).filter(([id, a]) =>
          (a.name + ' ' + a.pattern).toLowerCase().includes(q)).slice(0, 25);
        if (!hits.length) return '<p class="hint" style="margin-top:10px">Nothing matches that.</p>';
        return '<div style="margin-top:10px">' + hits.map(([id, a]) => {
          const st = S.acc[id];
          return `<div class="librow">
            <span class="ln2">${a.name}${a.dbl ? ' <em>each hand</em>' : ''}
              <span class="lp mono">${a.pattern}${a.machine ? ' · machine' : a.bar ? ' · barbell' : ''}</span></span>
            <span class="lw mono">${st.w}kg<em> × ${st.reps}</em>
              <span class="lr">range ${a.repMin}–${a.repMax}${st.lastDone ? ' · last ' + st.lastDone : ' · never done'}</span></span>
          </div>`;
        }).join('') + '</div>';
      })() : '<p class="hint" style="margin-top:8px">Type a name or a pattern — biceps, hinge, lat — to see where a lift currently sits.</p>'}
    </div>

    <p class="eyebrow">Working weights</p>
    <p class="hint" style="margin:0 0 10px">Seeded from your log. Machine numbers especially are guesses — correct them here or on the exercise itself, and it sticks.</p>
    ${Object.values(DAYS).map(d => `<div class="card" style="padding:12px 14px">
      <div class="mono" style="font-size:10px;letter-spacing:.1em;color:var(--dust-2);margin-bottom:4px">${d.label.toUpperCase()}</div>
      ${slotsFor(d, cycleNo(today())).filter(id => ACCESSORIES[id] && S.acc[id]).map(id => `<div class="wrow">
        <span class="wn">${ACCESSORIES[id].name}${ACCESSORIES[id].dbl ? ' <em>each hand</em>' : ''}</span>
        <span class="step">
          <button data-wn="-1" data-wk="acc" data-wr="${id}">−</button>
          <input type="number" inputmode="decimal" value="${S.acc[id].w}" data-wv="${id}" data-wk="acc">
          <button data-wn="1" data-wk="acc" data-wr="${id}">+</button>
        </span></div>`).join('')}
    </div>`).join('')}

    <p class="eyebrow">Training maxes</p>
    ${(() => {
      const hot = Object.entries(MAINS).map(([k, m]) => {
        const top = currentCeiling(k);
        if (!top) return null;
        const pct = Math.round(S.mains[k].tm / top * 100);
        /* 92, not 95. A training max belongs at 90% of what you can lift; a
           warning that waits for 95 lets five points of drift go unmentioned,
           and by then every top set is an RPE 9. */
        return pct >= 92 ? { name: m.name, key: k, pct, tm: S.mains[k].tm, want: tmTarget(top) } : null;
      }).filter(Boolean).filter(h => h.want !== h.tm);
      /* The warning fires at 92%, but once it has fired the reset puts every
         lift on 90% — leaving one at 91 because it sat under the threshold
         would be a strange place to stop. */
      const wouldMove = Object.keys(MAINS).filter(k => {
        const top = currentCeiling(k);
        return top && tmTarget(top) !== S.mains[k].tm;
      }).length;
      return hot.length ? `<div class="flag" style="border-left-color:var(--stall);background:rgba(200,32,45,.07)">
        <div class="why mono" style="color:var(--stall)">Training max has drifted</div>
        A training max is meant to sit near 90% of what you can actually lift, so the prescribed
        work stays repeatable. ${hot.map(h => `<b>${h.name}</b> is at ${h.pct}% of your best —
        ${h.tm}kg against a suggested ${h.want}kg`).join('; ')}.
        <div class="btn-row" style="margin-top:9px">
          ${wouldMove > 1 ? `<button class="btn-sm btn-go" data-tmfix="*">Reset all ${wouldMove} to 90%</button>` : ''}
          ${hot.map(h => `<button class="btn-sm" data-tmfix="${h.name}|${h.want}">Set ${h.name.split(' ')[0].toLowerCase()} to ${h.want}kg</button>`).join('')}
        </div>
      </div>` : '';
    })()}
    ${Object.entries(MAINS).map(([k, m]) => `<div class="card" style="padding:12px 14px;display:flex;align-items:center;gap:10px">
      <span style="flex:1"><span class="display" style="font-size:17px">${m.name}</span>
        <span class="mono" style="display:block;font-size:11px;color:var(--dust)">top set ${barRound(S.mains[k].tm * 0.95)}kg this cycle</span></span>
      <span class="step"><button data-tm="${k}" data-d="-1">−</button>
        <input type="number" value="${S.mains[k].tm}" data-tmv="${k}" style="width:66px">
        <button data-tm="${k}" data-d="1">+</button></span></div>`).join('')}`;
}

/* ═══ progress, in sections ═════════════════════════════════ */


const PROGRESS_TABS = [
  ['status',  'Status'],
  ['lifts',   'Lifts'],
  ['volume',  'Volume'],
  ['history', 'History']
];

function renderProgress() {
  const el = $('#v-progress');
  const done = S.sessions.filter(s => s.done);
  const tabs = `<div class="subtabs">${PROGRESS_TABS.map(([k, label]) =>
    `<button data-ptab="${k}" aria-pressed="${progressTab === k}">${label}</button>`).join('')}</div>`;

  if (!done.length && progressTab !== 'status') progressTab = 'status';
  el.innerHTML = tabs + ({
    status:  progressStatus,
    lifts:   progressLifts,
    volume:  progressVolume,
    history: progressHistory
  }[progressTab] || progressStatus)(done);
}

function progressStatus(done) {
  if (!done.length) return `<div class="empty">No finished sessions yet.<br>Log one and this fills in.</div>`;
  const tr = trackStatus();
  const durs = done.filter(s => s.duration).map(s => s.duration);
  const avg = durs.length ? Math.round(durs.reduce((a, b) => a + b, 0) / durs.length / 60) : null;
  const week = done.filter(s => parseDay(s.date) >= mondayOf(new Date()));
  const tonnage = week.reduce((t, s) => t + sessionTonnage(s), 0);

  return `
    <div class="status ${tr.tone}">
      <div class="verdict">${tr.verdict}</div>
      <div class="bars">
        ${statusBar('Sessions', tr.recent + ' of ' + tr.expected + ' due', tr.adherence)}
        ${statusBar('Main lifts', tr.due ? (tr.gained >= 0 ? '+' : '') + tr.gained + 'kg of ' + tr.due + 'kg due' : 'first cycle', tr.strength ?? 1)}
        ${statusBar('Volume this week', tr.short.length ? tr.short.length + ' below target' : 'all groups met', tr.short.length ? 0.45 : 1)}
      </div>
      ${tr.short.length ? `<div class="shortlist mono">light on: ${tr.short.join(', ')}</div>` : ''}
      ${tr.stalls ? `<div class="shortlist mono">${tr.stalls} lift${tr.stalls > 1 ? 's' : ''} stalled — see Today</div>` : ''}
    </div>
    <div class="stats">
      <div class="stat"><div class="k">This week</div><div class="v">${week.length}<small> sessions</small></div>
        <div class="d flat mono">${(tonnage / 1000).toFixed(1)}t moved</div></div>
      <div class="stat"><div class="k">Cycle</div><div class="v">${cycleNo(today())}<small> · wk ${weekIndex(today()) + 1}</small></div>
        <div class="d flat mono">${WAVE[weekIndex(today())].name}</div></div>
      <div class="stat"><div class="k">Typical session</div><div class="v">${avg ?? '—'}<small>${avg ? ' min' : ''}</small></div>
        <div class="d flat mono">${durs.length} timed</div></div>
      <div class="stat"><div class="k">Total sessions</div><div class="v">${done.length}</div>
        <div class="d flat mono">since ${S.created}</div></div>
      <div class="stat"><div class="k">Core ladders</div><div class="v">${CORE_TRACKS.reduce((t, x) => t + coreLevel(x.id) + 1, 0)}<small>/${CORE_TRACKS.reduce((t, x) => t + x.levels.length, 0)}</small></div>
        <div class="d flat mono">rungs climbed</div></div>
    </div>`;
}

function progressLifts(done) {
  return `
    <p class="eyebrow">Records</p>
    ${Object.entries(MAINS).map(([k, m]) => recordCard(k, m)).join('')}
    <div class="card" style="padding:14px">
      <label class="f">Log a tested single</label>
      <div style="display:flex;gap:6px">
        <select id="prlift" style="flex:1">${Object.entries(MAINS).map(([k, m]) =>
          `<option value="${k}">${m.name}</option>`).join('')}</select>
        <input type="number" id="prw" placeholder="kg" inputmode="decimal" style="width:88px">
        <button class="btn-go" id="prsave" style="flex:0 0 auto">Save</button>
      </div>
      <p class="hint">A real single you actually performed. Kept separate from the estimate.</p>
    </div>
    <p class="eyebrow">Estimated one-rep max</p>
    ${Object.entries(MAINS).map(([k, m]) => chartFor(k, m)).join('')}`;
}

function progressVolume(done) {
  const vol = setsLast7ByMuscle();
  const last8 = done.slice(-8).map(s => ({ d: s.date, t: sessionTonnage(s) }));
  const max = Math.max(1, ...last8.map(x => x.t));
  return `
    <p class="eyebrow">Sets in the last seven days</p>
    <div class="card" style="padding:13px 14px">
      ${Object.entries(VOLUME_TARGET).map(([k, target]) => {
        const n = vol[k] || 0, pct = Math.min(100, Math.round((n / target) * 100));
        return `<div class="vrow">
          <span class="vn">${k}</span>
          <span class="mono vv ${n >= target ? 'up' : n >= target * 0.7 ? 'flat' : 'down'}">${+n.toFixed(1)}<em>/${target}</em></span>
          <span class="vtrack"><i style="width:${pct}%;background:${n >= target ? 'var(--good)' : n >= target * 0.7 ? 'var(--warn)' : 'var(--stall)'}"></i></span>
        </div>`;
      }).join('')}
    </div>
    <p class="eyebrow">Tonnage, last eight sessions</p>
    <div class="card" style="padding:14px">
      ${last8.length ? `<div class="tbars">${last8.map(x => `<span class="tbar" title="${x.d}">
        <i style="height:${Math.max(4, Math.round((x.t / max) * 90))}px"></i>
        <em class="mono">${(x.t / 1000).toFixed(1)}</em></span>`).join('')}</div>
        <p class="hint" style="margin-top:8px">Tonnes lifted per session, oldest on the left.</p>`
        : '<p class="hint">Nothing logged yet.</p>'}
    </div>`;
}

function progressHistory(done) {
  if (openSession) {
    const s = S.sessions.find(x => x.id === openSession);
    if (s) return sessionDetail(s);
    openSession = null;
  }
  const weeks = sessionsByWeek();
  if (!weeks.length) return `<div class="empty">No finished sessions yet.</div>`;
  return weeks.map(([wk, list]) => {
    const tot = list.reduce((t, s) => t + sessionTonnage(s), 0);
    return `<p class="eyebrow">Week of ${parseDay(wk).toLocaleDateString('en-ZA', { day: 'numeric', month: 'short' })}
      · ${list.length} session${list.length > 1 ? 's' : ''} · ${(tot / 1000).toFixed(1)}t</p>
    ${list.map(s => {
      const e = effortOf(s);
      return `<button class="card histrow" data-open="${s.id}">
        <span class="hbadge" style="--ec:${EFFORT_COLOUR[e]}">${e}</span>
        <span class="hmain">
          <span class="hl">${s.label}</span>
          <span class="hm mono">${parseDay(s.date).toLocaleDateString('en-ZA', { weekday: 'short', day: 'numeric', month: 'short' })}
            · ${s.club || (s.venue === 'home' ? 'Home' : '—')}${s.duration ? ' · ' + Math.round(s.duration / 60) + ' min' : ''}${s.easy ? ' · easy' : ''}</span>
        </span>
        <span class="hton mono">${(() => { const g = (s.notes || []).filter(isGain).length;
          return (g ? `<i class="gain">+${g}</i>` : '') + (sessionTonnage(s) / 1000).toFixed(1) + 't'; })()}</span>
      </button>`;
    }).join('')}`;
  }).join('');
}

const logiCount = s =>
  (s.items || []).reduce((n, i) => n + (i.sets || []).filter(x => x.reps != null && !x.warm).length, 0);

function sessionDetail(s) {
  const e = effortOf(s);
  return `<button class="btn-sm btn-quiet" id="histback">← All sessions</button>
    <h2 style="font-size:21px;margin:12px 0 2px">${s.label}</h2>
    <p class="hint" style="margin:0 0 12px">${parseDay(s.date).toLocaleDateString('en-ZA', { weekday: 'long', day: 'numeric', month: 'long' })}
      · <button class="inlineedit" data-clockfix="${s.id}">${s.duration ? Math.round(s.duration / 60) + ' min' : 'no time recorded'}</button>
      · session score <b style="color:${EFFORT_COLOUR[e]}">${e}/5</b>
      · ${(sessionTonnage(s) / 1000).toFixed(1)}t</p>
    ${s.duration && s.duration < 20 * 60 && logiCount(s) > 15 ? `<div class="flag amber">
      <div class="why mono">That time looks wrong</div>
      ${logiCount(s)} sets logged in ${Math.round(s.duration / 60)} minutes. Tap the time to correct it.</div>` : ''}

    <div class="card" style="padding:13px 14px">
      <label class="f">Logged at</label>
      <div class="chips">${[...CLUBS, 'Home'].map(c =>
        `<button data-setclub="${s.id}|${c}" aria-pressed="${(s.club || '') === c}">${c}</button>`).join('')}</div>
      <p class="hint">Correcting this updates the session record and every later session that inherited the same gym.</p>
    </div>

    ${s.done ? `<div class="card" style="padding:13px 14px">
      <label class="f">Finished too early?</label>
      <p class="hint" style="margin:0 0 9px">Reopening puts this session back in Today with its logged
      sets intact, so you can carry on where you stopped.</p>
      <div class="btn-row" style="margin:0"><button class="btn-sm" data-reopen="${s.id}">Reopen it</button></div>
    </div>` : ''}

    ${!s.notes ? `<div class="card" style="padding:13px 14px">
      <p class="hint" style="margin:0">Finished before the app started recording changes, so there is no
      breakdown for it. Your weights and rep targets did move — the record just was not kept.</p>
    </div>` : ''}
    ${s.notes && !s.notes.length ? (() => {
        /* An empty ledger is not the same as a missing one. Work out why it
           is empty rather than showing a blank space. */
        const acc = s.items.filter(i => i.kind === 'acc');
        const partial = acc.filter(i => {
          const w = i.sets.filter(x => !x.warm);
          return w.some(x => x.reps == null);
        }).length;
        const missed = acc.filter(i => i.sets.some(x => x.reps != null && !x.warm && x.reps < x.target)).length;
        return `<div class="card" style="padding:13px 14px">
          <div class="mono" style="font-size:10px;letter-spacing:.1em;color:var(--dust-2);margin-bottom:6px">NOTHING MOVED</div>
          <p class="hint" style="margin:0">${
            partial ? `${partial} exercise${partial > 1 ? 's had' : ' had'} sets left unlogged — a lift only progresses when every working set is marked done.`
            : missed ? `${missed} exercise${missed > 1 ? 's fell' : ' fell'} short of target, so ${missed > 1 ? 'they held' : 'it held'} at the same weight.`
            : 'No exercise met its target across every set. The main lifts only move on the 5/3/1 week, so a week 1 or 2 session will not shift them.'}</p>
        </div>`;
      })() : ''}
    ${s.notes && s.notes.length ? `<div class="card" style="padding:13px 14px">
      <div class="mono" style="font-size:10px;letter-spacing:.1em;color:var(--dust-2);margin-bottom:8px">WHAT THIS SESSION CHANGED</div>
      <ul class="changes">${s.notes.map(changeRow).join('')}</ul>
    </div>` : ''}

    ${s.items.filter(it => !isList(it)).map(it => `
      <div class="card readonly" style="padding:12px 14px">
        <div class="display" style="font-size:16px">${it.name}</div>
        <div class="rosets">${it.sets.map(x => `<span class="roset ${x.reps == null ? 'skipped' : x.reps >= x.target ? 'hit' : 'miss'}">
          <b class="mono">${x.w ? x.w + 'kg' : 'bw'}</b>
          <em class="mono">${x.reps == null ? '—' : x.reps}${it.unit === 'secs' ? 's' : ''}</em>
          ${x.warm ? '<i>ramp</i>' : x.rpe ? `<i>RPE ${x.rpe}</i>` : ''}
        </span>`).join('')}</div>
      </div>`).join('')}`;
}

function statusBar(label, detail, ratio) {
  const pct = Math.max(3, Math.min(100, Math.round((ratio || 0) * 100)));
  return `<div class="sbar">
    <div class="srow"><span>${label}</span><span class="mono">${detail}</span></div>
    <div class="track"><i style="width:${pct}%"></i></div>
  </div>`;
}

function recordCard(k, m) {
  const r = bestEstimate(k), st = S.mains[k];
  if (!r) return '';
  return `<div class="card rec" style="padding:13px 14px">
    <div style="display:flex;align-items:baseline;gap:8px">
      <span class="display" style="font-size:17px">${m.name}</span>
      <span class="mono" style="margin-left:auto;font-size:11px;color:var(--dust)">TM ${st.tm}kg</span>
    </div>
    <div class="recgrid">
      <div><span class="k mono">Best set</span><span class="v">${r.best ? r.best.w + '×' + r.best.reps : '—'}</span>
        <span class="d mono">${r.best ? r.best.date : ''}</span></div>
      <div><span class="k mono">Estimated</span><span class="v">${r.est ? r.est + '<small>kg</small>' : '—'}</span>
        <span class="d mono">calculated</span></div>
      <div><span class="k mono">Tested</span><span class="v ${r.tested ? 'real' : ''}">${r.tested ? r.tested.w + '<small>kg</small>' : '—'}</span>
        <span class="d mono">${r.tested ? r.tested.date : 'never tested'}</span></div>
    </div></div>`;
}

function chartFor(k, m) {
  const st = S.mains[k], h = st.hist.slice(-14);
  const W = 320, H = 150, pad = { l: 30, r: 8, t: 10, b: 16 };
  const proj = Array.from({ length: 6 }, (_, i) => Math.round((st.tm + i * m.inc) / 0.9));
  const all = [...h.map(p => p.e1rm), ...proj];
  const lo = Math.floor(Math.min(...all) * 0.96 / 5) * 5, hi = Math.ceil(Math.max(...all) * 1.04 / 5) * 5;
  const span = Math.max(1, h.length + proj.length - 2);
  const x = i => pad.l + (i / span) * (W - pad.l - pad.r);
  const y = v => pad.t + (1 - (v - lo) / Math.max(1, hi - lo)) * (H - pad.t - pad.b);
  const path = (pts, off) => pts.map((v, i) => `${i ? 'L' : 'M'}${x(i + off).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const c = { squat: 'var(--p25)', dead: 'var(--p20)', bench: 'var(--p15)', ohp: 'var(--p10)' }[k];

  return `<div class="card" style="padding:12px 12px 10px">
    <div style="display:flex;align-items:baseline;gap:8px">
      <span class="display" style="font-size:17px">${m.name}</span>
      <span class="mono" style="margin-left:auto;font-size:12px;color:var(--dust)">TM ${st.tm}kg</span></div>
    <svg class="chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="${m.name} over time">
      ${[lo, (lo + hi) / 2, hi].map(v => `<line class="grid" x1="${pad.l}" x2="${W - pad.r}" y1="${y(v)}" y2="${y(v)}"/><text x="2" y="${y(v) + 3}">${Math.round(v)}</text>`).join('')}
      ${h.length ? `<path d="${path(h.map(p => p.e1rm), 0)}" fill="none" stroke="${c}" stroke-width="2"/>` : ''}
      ${h.map((p, i) => `<circle cx="${x(i)}" cy="${y(p.e1rm)}" r="2.5" fill="${c}"/>`).join('')}
      <path class="proj" d="${path(proj, Math.max(0, h.length - 1))}" fill="none" stroke="${c}" stroke-width="2"/>
    </svg>
    <div class="legend"><span><i style="background:${c}"></i>logged</span><span><i style="background:${c};opacity:.5"></i>projected</span></div></div>`;
}

function renderData() {
  const last = S.lastSync ? new Date(S.lastSync) : null;
  const ok = 'showSaveFilePicker' in window;
  $('#v-data').innerHTML = `
    ${lastError ? `<p class="eyebrow">Last error</p>
    <div class="card crash" style="margin-bottom:12px">
      <div class="ch" style="font-size:16px">${lastError.where}</div>
      <pre>${lastError.message.replace(/[<>]/g, '')}
${lastError.stack.replace(/[<>]/g, '')}</pre>
      <div class="btn-row">
        <button class="btn-sm" id="copyerr">Copy</button>
        <button class="btn-sm" id="clearerr">Clear</button>
      </div>
    </div>` : ''}

    <p class="eyebrow">Version</p>
    <div class="card build">
      <div class="brow">
        <span class="bv">${APP_BUILD === BUILD.version ? APP_BUILD : APP_BUILD + ' / ' + BUILD.version}</span>
        <span class="bd mono">deployed ${BUILD.date}</span>
      </div>
      ${APP_BUILD !== BUILD.version ? `<div class="bnew" style="border-left-color:var(--stall);background:rgba(200,32,45,.07)">
        <b style="color:var(--stall)">Mismatched files</b>
        <span>app.js is ${APP_BUILD}, data.js is ${BUILD.version}. The cache has handed back one new file and
        one old one, so the app is running code that does not match what it reports. Reload to fix it.</span>
        <button class="btn-go" id="applyupdate">Force reload</button>
      </div>` : ''}
      ${updateState.latest && updateState.latest.version !== BUILD.version
        ? `<div class="bnew">
             <b>${updateState.latest.version} is live on the server</b>
             <span>You are running a cached copy. Reloading clears it.</span>
             <button class="btn-go" id="applyupdate">Update and reload</button>
           </div>`
        : `<p class="hint" style="margin:6px 0 0">${
             updateState.checking ? 'Checking…'
             : updateState.checked ? 'Up to date as of ' + new Date(updateState.checked).toLocaleTimeString('en-ZA', { hour: '2-digit', minute: '2-digit' })
             : 'Tap to see whether a newer build has been deployed.'}</p>`}
      <div class="btn-row"><button class="btn-sm" id="checkupdate" ${updateState.checking ? 'disabled' : ''}>Check for a new version</button></div>
    </div>

    ${feedbackSection()}

    <p class="eyebrow">Backup</p>
    <div class="sync"><span class="dot ${last && !S.backupFail ? 'ok' : ''}"></span>
      <span class="txt"><b>${syncing ? 'Saving…' : last ? 'Last saved ' + last.toLocaleString('en-ZA', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'Not backed up yet'}</b>
      ${fileHandle ? fileHandle.name : ok ? 'Pick a file in your Drive folder once, then it saves there every time.' : 'This browser cannot write files. Use Export.'}
      ${S.backupFail ? `<span class="warnline">Backup failed ${new Date(S.backupFail.at).toLocaleString('en-ZA', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}: ${esc(S.backupFail.msg)}${
        fileHandle ? ' If it keeps happening, choose the file again.' : ''}</span>` : ''}</span></div>
    <div class="btn-row"><button class="btn-go" id="sync" ${ok && !syncing ? '' : 'disabled'}>Save to file</button>
      <button id="export">Export copy</button></div>
    ${fileHandle && ok ? `<div class="btn-row"><button class="btn-sm" id="repick" ${syncing ? 'disabled' : ''}>Choose the file again</button></div>` : ''}
    <div class="btn-row"><button id="import">Restore from file</button></div>

    <p class="eyebrow">Right arm rehab</p>
    <div class="card" style="padding:14px">
      ${rehabOn() ? (() => {
        const r = S.rehab, pains = (r.log || []).filter(e => e.pain != null).slice(-8);
        const wks = Math.max(1, Math.round((parseDay(today()) - parseDay(r.since)) / 6048e5));
        return `<p style="margin:0 0 6px">On for ${wks} week${wks > 1 ? 's' : ''} — stage ${r.stage + 1} of ${REHAB.stages.length}, <b>${rehabStage().name}</b> at ${r.w}kg.</p>
          ${pains.length ? `<p class="hint mono" style="margin:0 0 8px">Pain, last ${pains.length}: ${pains.map(e =>
            `<span class="pn ${e.pain <= REHAB.clean ? 'ok' : e.pain <= REHAB.setback ? 'mid' : 'hi'}">${e.pain}</span>`).join(' ')}</p>` : ''}
          ${r.done ? `<p class="hint" style="margin:0 0 8px">Two clean sessions at the top stage. The arm looks ready for the normal programme.</p>` : ''}
          <p class="hint" style="margin:0 0 10px">Reverse curls, preacher curls and wide-grip pull-ups are stood in for, and curls get no drop sets, until this is ended.</p>
          <button class="btn-sm ${r.done ? 'btn-go' : ''}" id="rehaboff">The arm is fine — end rehab</button>`;
      })() : `<p class="hint" style="margin:0 0 10px">Off. Starting it swaps out the exercises that aggravate the right elbow and adds a graded rehab exercise three times a week.</p>
          <button class="btn-sm" id="rehabon">Start right-arm rehab</button>`}
    </div>

    <p class="eyebrow">Club</p>
    <div class="card" style="padding:14px">
      <div class="chips">${CLUBS.map(c => `<button data-club="${c}" aria-pressed="${S.club === c}">${c}</button>`).join('')}</div>
      <p class="hint">Machine and cable weights are stored per club — a 150kg pulldown at one is not 150kg at another. Free weights carry across.</p>
    </div>

    <p class="eyebrow">Language</p>
    <div class="card" style="padding:14px">
      <div class="chips">
        <button id="lang-gym" aria-pressed="${S.settings.language !== 'clean'}">Gym</button>
        <button id="lang-clean" aria-pressed="${S.settings.language === 'clean'}">Keep it clean</button></div>
      <p class="hint">What pops up when you finish a set.</p>
    </div>

    ${Object.keys(S.clubOut || {}).some(c => outAt(c).length) ? `<p class="eyebrow">Not available</p>
    ${Object.entries(S.clubOut).filter(([, v]) => v.length).map(([club, ids]) => `<div class="card" style="padding:13px 14px">
      <div class="mono" style="font-size:11px;color:var(--dust-2);margin-bottom:7px">${club.toUpperCase()}</div>
      ${ids.map(id => `<button class="addrow" data-restore="${club}|${id}">
        <span class="an">${ACCESSORIES[id]?.name || id}</span>
        <span class="aw mono">tap to put it back</span></button>`).join('')}
    </div>`).join('')}` : ''}

    <p class="eyebrow">Cycle</p>
    <div class="card" style="padding:14px">
      <div class="mono" style="font-size:12px;color:var(--dust)">Started ${S.cycleStart}</div>
      <div class="btn-row"><button id="restart" class="btn-sm">Restart from this Monday</button></div></div>

    <div class="btn-row" style="margin-top:22px"><button id="wipe" style="color:var(--stall)">Erase everything</button></div>`;
}

function render() {
  try {
    ({ today: renderToday, plan: renderPlan, progress: renderProgress, data: renderData })[VIEW]();
  } catch (err) {
    /* A thrown render left the tab blank with no way to tell why. Showing the
       failure is the difference between "the app is broken" and a line you can
       act on. */
    noteError('render:' + VIEW, err);
    $('#v-' + VIEW).innerHTML = `<div class="crash">
      <div class="ch">This tab failed to draw</div>
      <p>Your data is safe — this is a display fault, not a data one.</p>
      <pre>${String((err && err.message) || err).replace(/[<>]/g, '')}</pre>
      <div class="btn-row">
        <button class="btn-go" id="repair">Repair data and reload</button>
        <button id="export">Export a copy</button>
      </div>
      <p class="hint">app ${APP_BUILD} · data ${BUILD.version}. If it persists, export and send that file on.</p>
    </div>`;
  }
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('on', v.id === 'v-' + VIEW));
  document.querySelectorAll('nav button').forEach(b => b.setAttribute('aria-current', b.dataset.v === VIEW ? 'page' : 'false'));
  try {
    $('#cycle').innerHTML = `<b>Cycle ${cycleNo(today())}</b>wk ${weekIndex(today()) + 1} · ${WAVE[weekIndex(today())].name}`;
  } catch (e) { /* the header is decoration; never let it take the app down */ }
}

/* Backfill everything the library expects and drop what it no longer knows
   about. Runs at boot and from the Repair button. */
function repairState() {
  S.acc = S.acc || {}; S.mains = S.mains || {}; S.records = S.records || {};
  S.coreLevel = S.coreLevel || {}; S.settings = S.settings || {};
  for (const [k, a] of Object.entries(ACCESSORIES))
    if (!S.acc[k]) S.acc[k] = { w: a.w, reps: a.reps, misses: 0, hist: [], lastDone: null };
  /* Drop the frozen set counts, and pull any rep target back inside the
     programme's current range in case that range has moved. */
  for (const [k, st] of Object.entries(S.acc)) {
    delete st.sets;
    const a = ACCESSORIES[k];
    if (!a) continue;
    if (st.reps != null) st.reps = Math.max(a.repMin, Math.min(a.repMax, st.reps));
    /* An exercise that moves in steps of two has to sit on one of its steps —
       a saved 11 on walking lunges goes up to 12, not down to 10, because
       that is what was actually being done. */
    if (a.repStep > 1 && st.reps != null && (st.reps - a.repMin) % a.repStep)
      st.reps = Math.min(a.repMax, a.repMin + Math.ceil((st.reps - a.repMin) / a.repStep) * a.repStep);
    /* Snap a drifted load back onto something loadable. A weight saved raw
       could land between plates — 44.7kg on a pair of dumbbells. */
    if (st.w) {
      const step = a.bar ? BAR_STEP : a.inc || 1.25;
      const snapped = round(st.w, step);
      if (Math.abs(snapped - st.w) > 1e-9) st.w = snapped;
    }
  }
  for (const [k, m] of Object.entries(MAINS))
    if (!S.mains[k]) S.mains[k] = { tm: m.tm, misses: 0, hist: [] };
  for (const [k, r] of Object.entries(SEED_RECORDS))
    if (!S.records[k]) S.records[k] = JSON.parse(JSON.stringify(r));
  const rung = (CORE_START[S.settings.coreStart] || CORE_START.advanced).rung;
  for (const t of CORE_TRACKS)
    if (S.coreLevel[t.id] == null) S.coreLevel[t.id] = Math.min(rung, t.levels.length - 1);
  for (const D of Object.values(DAYS))
    D.work = D.work
      .map(x => Array.isArray(x) ? x.filter(id => ACCESSORIES[id]) : x)
      .filter(x => Array.isArray(x) ? x.length : ACCESSORIES[x]);
  S.settings.swaps = Object.fromEntries(
    Object.entries(S.settings.swaps || {}).filter(([a, b]) => ACCESSORIES[a] && ACCESSORIES[b]));

  /* The right-arm rehab starts on with v47, because it was asked for; after
     that it is whatever the person set it to. */
  if (!S.rehab) S.rehab = { active: true, since: today(), stage: 0, clean: 0,
    w: REHAB.stages[0].startW, log: [] };
  S.rehab.stage = Math.max(0, Math.min(REHAB.stages.length - 1, S.rehab.stage || 0));

  /* S.posture, from the v43–v44 posture tab, is left exactly as it is. The
     practice was folded into the lifting programme, but three sessions and
     four measurements are the person's record, not clutter to tidy away. */
}

/* ═══ build ═════════════════════════════════════════════════
   Service workers happily serve a cached build for a launch or two after a
   deploy, which makes "did my change land" unanswerable from the phone. This
   fetches the copy on the server, bypassing every cache, and compares. */

let updateState = { checking: false, latest: null, checked: null };

async function checkForUpdate(quiet) {
  updateState.checking = true;
  if (!quiet && VIEW === 'data') render();
  try {
    const res = await fetch('./data.js?t=' + Date.now(), { cache: 'no-store' });
    const txt = await res.text();
    const dneedle = new RegExp('BUILD' + "\\s*=\\s*\\{\\s*version:\\s*'([^']+)',\\s*date:\\s*'([^']+)'", 'g');
    let m = null, dhit;
    while ((dhit = dneedle.exec(txt)) !== null) m = dhit;
    updateState.latest = (m && /^v[\d.]+$/.test(m[1])) ? { version: m[1], date: m[2] } : null;
    /* Check app.js separately — it is the file that actually behaves.
       The needle is assembled at runtime and the LAST match is taken, because
       a literal pattern would find its own source in this very file and
       report the regex fragment as the version number. */
    try {
      const a = await (await fetch('./app.js?t=' + Date.now(), { cache: 'no-store' })).text();
      const needle = new RegExp('APP_' + "BUILD\\s*=\\s*'([^']+)'", 'g');
      let am = null, hit;
      while ((hit = needle.exec(a)) !== null) am = hit;
      if (am && /^v[\d.]+$/.test(am[1]) && am[1] !== APP_BUILD)
        updateState.latest = { version: am[1], date: m ? m[2] : '' };
    } catch (e) { /* offline; the data.js result stands */ }
    updateState.checked = Date.now();
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg) await reg.update();
    }
  } catch (e) {
    updateState.latest = null;
  }
  updateState.checking = false;
  if (VIEW === 'data') render();
}

/* Updating a PWA properly means getting out from under the worker that is
   serving the stale files, not asking it nicely. reload(true) has been a
   no-op in browsers for years, and reloading straight after update() lands
   back on the old worker because the new one has not installed yet. So:
   unregister everything, empty every cache, then navigate to a URL the HTTP
   cache has never seen. */
async function applyUpdate() {
  const box = $('#sheet');
  box.innerHTML = `<div class="summary"><div class="finishline">Updating…</div>
    <p class="hint">Clearing the cache and fetching a fresh copy.</p></div>`;
  box.classList.add('on');

  try {
    if ('serviceWorker' in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map(r => r.unregister().catch(() => {})));
    }
  } catch (e) { noteError('update:unregister', e); }

  try {
    if ('caches' in window) {
      const keys = await caches.keys();
      await Promise.all(keys.map(k => caches.delete(k)));
    }
  } catch (e) { noteError('update:caches', e); }

  /* Unregistering and emptying the worker's caches is not enough: the page
     then loads app.js and data.js by their plain names, and Chrome's own HTTP
     cache hands back the old copies for as long as the server said it could —
     about ten minutes on GitHub Pages. cache:'reload' fetches each file from
     the server and overwrites that cached copy, so the navigation below
     actually lands on the new code. */
  try {
    await Promise.all(['./', './index.html', './app.js', './data.js', './styles.css', './sw.js']
      .map(u => fetch(u, { cache: 'reload' }).catch(() => {})));
  } catch (e) { noteError('update:refetch', e); }

  /* Your training data lives in IndexedDB and is untouched by any of the above. */
  const base = location.href.split('#')[0].split('?')[0];
  location.replace(base + '?u=' + Date.now());
}

/* ═══ sync ══════════════════════════════════════════════════ */

/* A backup that hangs used to hang everything waiting on it: Finish awaited it,
   so the summary never came up, and Save to file sat there with no toast at
   all. Every step now has a time limit, backups never queue behind each other,
   nothing waits on them except the button you pressed, and a failure is kept
   in the save with the step it stalled at, so it is on the Data tab after a
   restart. */
let syncing = null;
const SYNC_STEP_MS = 20000, ASK_MS = 10000;

function within(p, ms, step) {
  let t;
  return Promise.race([p, new Promise((_, rej) => {
    t = setTimeout(() => rej(Object.assign(new Error(`no answer after ${Math.round(ms / 1000)}s`), { name: 'Timeout', step })), ms);
  })]).finally(() => clearTimeout(t));
}

/* Asking for permission needs a tap. A background save that asked anyway is
   how a prompt could sit waiting with nothing to answer it, so only a save you
   pressed for ever asks — and a fresh pick skips the stored file entirely. */
async function ensureHandle(interactive, fresh) {
  if (fileHandle && !fresh) {
    if (await within(fileHandle.queryPermission({ mode: 'readwrite' }), ASK_MS, 'permission') === 'granted') return fileHandle;
    if (!interactive) return null;
    if (await within(fileHandle.requestPermission({ mode: 'readwrite' }), ASK_MS, 'permission') === 'granted') return fileHandle;
  }
  if (!interactive) return null;
  const h = await window.showSaveFilePicker({ suggestedName: 'lift-backup.json',
    types: [{ description: 'JSON', accept: { 'application/json': ['.json'] } }] });
  fileHandle = h;
  await put('handle', fileHandle);
  return fileHandle;
}

const STEP_WORDS = {
  permission: 'your phone did not give the app access to the file',
  open: 'the file would not open for writing',
  write: 'the file stopped taking data part-way',
  close: 'the file would not finish saving — Drive may be offline, or the file busy'
};

/* Compact JSON: no indentation, so the file is about half the size. Restore
   reads either. */
const backupText = () => JSON.stringify(S);

async function syncNow(silent, fresh) {
  if (syncing) { if (!silent) toast('Already saving — one moment'); return syncing; }
  syncing = (async () => {
    let step = 'permission', w = null;
    try {
      if (!silent && !('showSaveFilePicker' in window)) { toast('This browser cannot write files — use Export copy'); return false; }
      const h = await ensureHandle(!silent, fresh);
      if (!h) {
        if (fileHandle) S.backupFail = { at: new Date().toISOString(), step: 'permission',
          msg: 'The backup file needs your permission again. Tap Save to file.' };
        await save();
        return false;
      }
      const text = backupText();
      step = 'open';  w = await within(h.createWritable(), SYNC_STEP_MS, step);
      step = 'write'; await within(w.write(text), SYNC_STEP_MS, step);
      step = 'close'; await within(w.close(), SYNC_STEP_MS, step); w = null;
      S.lastSync = new Date().toISOString(); delete S.backupFail;
      await save();
      if (!silent) toast(`Saved · ${Math.round(text.length / 1024)} KB`);
      return true;
    } catch (e) {
      if (w) w.abort().catch(() => {});
      /* Backing out of the file picker is a choice, not a failure. */
      if (e.name === 'AbortError' && step === 'permission') return false;
      const why = STEP_WORDS[e.step || step] || 'something went wrong';
      S.backupFail = { at: new Date().toISOString(), step: e.step || step,
        msg: `${why[0].toUpperCase() + why.slice(1)} (${e.name === 'Timeout' ? e.message : e.name + ': ' + e.message}).` };
      await save();
      if (!silent) toast('Could not save — ' + why);
      return false;
    }
  })().finally(() => { syncing = null; if (VIEW === 'data') render(); });
  return syncing;
}

function exportCopy() {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([backupText()], { type: 'application/json' }));
  a.download = `lift-${today()}.json`; a.click();
  /* Revoked straight away, a large file can be cut off before the download
     has read it. */
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

function importFile() {
  const i = document.createElement('input'); i.type = 'file'; i.accept = 'application/json';
  i.onchange = async () => {
    const f = i.files[0]; if (!f) return;
    try {
      const p = JSON.parse(await f.text());
      if (!p.mains || !p.acc) throw new Error('not a backup from this app');
      S = p; S.settings = S.settings || {};
      rehydrateSwaps(); await save(); render(); toast('Restored');
    } catch (e) { toast('Could not read that — ' + e.message); }
  };
  i.click();
}

/* ═══ events ════════════════════════════════════════════════ */

function wire() {
  document.addEventListener('click', async e => {
    const t = e.target;

    const nav = t.closest('nav button');
    if (nav) { VIEW = nav.dataset.v; render(); return; }

    if (t.closest('#timerbar .skip')) { const n = timer?.next; stopRest(); autoStartNext(n, Date.now()); return; }

    const head = t.closest('.card > .head');
    if (head) {
      const card = head.parentElement, wasOpen = card.classList.contains('open');
      /* One at a time — scrolling past six expanded cards mid-set is miserable */
      for (const c of document.querySelectorAll('#v-today .card.open')) c.classList.remove('open');
      if (!wasOpen) card.classList.add('open');
      return;
    }

    const step = t.closest('.step button[data-act]');
    if (step) {
      const inp = step.parentElement.querySelector('input');
      inp.value = Math.max(0, (parseInt(inp.value) || 0) + (step.dataset.act === 'inc' ? 1 : -1));
      inp.dispatchEvent(new Event('change', { bubbles: true })); return;
    }

    /* What does this word mean */
    const what = t.closest('button.what');
    if (what) {
      const g = GLOSSARY[what.dataset.what];
      if (!g) return;
      const box = $('#sheet');
      box.innerHTML = `<h3>${g.title}</h3><p>${g.body}</p><button class="btn-go" id="sheetclose">Got it</button>`;
      box.classList.add('on'); return;
    }
    if (t.id === 'sheetclose' || t.id === 'sheet') { $('#sheet').classList.remove('on'); return; }

    const hd = t.closest('[data-hist]');
    if (hd) {
      const key = hd.dataset.hist.replace('|', ':');
      openHist = openHist === key ? null : key;
      const sess = $('#v-today')._sess;
      if (sess) redrawItem(sess, +hd.dataset.hist.split('|')[0]);
      return;
    }

    /* Set actions */
    const act = t.closest('[data-do]');
    if (act) {
      const sess = $('#v-today')._sess; if (!sess) return;
      const idx = +act.closest('[data-item]').dataset.item, si = +act.dataset.set;
      const it = sess.items[idx], s = it.sets[si];
      if (act.dataset.do === 'start') {
        if (setClock?.itemIdx === idx && setClock?.setIdx === si) { stopSetClock(); redrawItem(sess, idx); }
        else { startSetClock(idx, si, it.name); redrawItem(sess, idx); }
        return;
      }
      if (act.dataset.do === 'done') return completeSet(sess, idx, si, s.target);
      if (act.dataset.do === 'edit') {
        const ed = act.closest('.card').querySelector(`[data-editor="${si}"]`);
        ed.hidden = !ed.hidden;
        if (!ed.hidden) ed.querySelector('input').focus();
        return;
      }
    }

    const adj = t.closest('[data-adj]');
    if (adj) {
      const inp = adj.parentElement.querySelector('input');
      inp.value = Math.max(0, (parseInt(inp.value) || 0) + (+adj.dataset.adj));
      return;
    }
    const sv = t.closest('[data-save]');
    if (sv) {
      const sess = $('#v-today')._sess;
      const idx = +sv.closest('[data-item]').dataset.item, si = +sv.dataset.save;
      const val = parseInt(sv.parentElement.querySelector('input').value);
      if (isNaN(val)) return toast('How many reps?');
      return completeSet(sess, idx, si, Math.max(0, val));
    }
    const undo = t.closest('[data-undo]');
    if (undo) {
      const sess = $('#v-today')._sess;
      const idx = +undo.closest('[data-item]').dataset.item, si = +undo.dataset.undo;
      const s = sess.items[idx].sets[si];
      s.reps = null; delete s.dur; delete s.rpe; delete s.at;
      await save(); redrawItem(sess, idx); stopRest(); paintEta(); return;
    }

    const cs = t.closest('[data-cstart]');
    if (cs) { setCoreStart(cs.dataset.cstart); await save(); render(); toast('Core levels set'); return; }

    const clv = t.closest('[data-clv]');
    if (clv) {
      const id = clv.dataset.ct, tr = trackOf(id);
      S.coreLevel = S.coreLevel || {};
      S.coreLevel[id] = Math.max(0, Math.min(tr.levels.length - 1, coreLevel(id) + (+clv.dataset.clv)));
      S.coreClean[id] = 0;
      await save(); render(); return;
    }

    const pt = t.closest('[data-ptab]');
    if (pt) { progressTab = pt.dataset.ptab; openSession = null; render(); return; }

    const oh = t.closest('[data-open]');
    if (oh) { openSession = oh.dataset.open; render(); scrollTo({ top: 0 }); return; }
    if (t.id === 'histback') { openSession = null; render(); return; }

    const sc = t.closest('[data-setclub]');
    if (sc) {
      const [sid, club] = sc.dataset.setclub.split('|');
      const target = S.sessions.find(x => x.id === sid);
      if (target) {
        const was = target.club;
        target.club = club;
        /* Everything logged afterwards that inherited the wrong gym gets the
           correction too, which is the point of fixing it retroactively. */
        let also = 0;
        for (const other of S.sessions)
          if (other !== target && other.done && other.club === was
              && other.date >= target.date && other.venue !== 'home') { other.club = club; also++; }
        await save(); render();
        toast(also ? `Updated, plus ${also} later session${also > 1 ? 's' : ''}` : 'Updated');
      }
      return;
    }

    const wk = t.closest('[data-week]');
    if (wk) { const i = +wk.dataset.week; openWeek = openWeek === i ? null : i; render(); return; }

    /* Warm-up and mobility have no reps to log, so they tick instead */
    const tk = t.closest('[data-tick]');
    if (tk) {
      const sess = $('#v-today')._sess;
      const [idx, mid] = tk.dataset.tick.split('|');
      const it = sess.items[+idx];
      it.doneIds = it.doneIds || [];
      it.doneIds = it.doneIds.includes(mid) ? it.doneIds.filter(x => x !== mid) : [...it.doneIds, mid];
      if (!S.sessions.find(x => x.id === sess.id)) S.sessions.push(sess);
      if (sess.adhoc) draft = sess;
      await save(); redrawItem(sess, +idx); return;
    }
    const tka = t.closest('[data-tickall]');
    if (tka) {
      const sess = $('#v-today')._sess, idx = +tka.dataset.tickall;
      const it = sess.items[idx];
      it.doneIds = (it.doneIds || []).length >= it.list.length ? [] : it.list.map(m => m.id);
      if (!S.sessions.find(x => x.id === sess.id)) S.sessions.push(sess);
      if (sess.adhoc) draft = sess;
      await save(); redrawItem(sess, idx); return;
    }

    /* Working weight */
    const wn = t.closest('[data-wn]');
    if (wn) {
      const sess = $('#v-today')._sess;
      const v = nudgeWeight(wn.dataset.wk, wn.dataset.wr, +wn.dataset.wn);
      if (v == null) return;
      applyWeightToSession(sess, +wn.dataset.wi, v);
      await save(); redrawItem(sess, +wn.dataset.wi); return;
    }

    /* Kit not available at this club */
    const un = t.closest('[data-unavailable]');
    if (un) {
      const sess = $('#v-today')._sess, idx = +un.dataset.unavailable;
      const it = sess.items[idx], id = it.ref;
      S.clubOut[S.club] = [...new Set([...(S.clubOut[S.club] || []), id])];
      const taken = new Set(sess.items.map(x => x.ref));
      const sub = substituteFor(id, taken, sess.venue === 'home');
      sess.undo = { id, idx, item: it, club: S.club };
      if (sub) {
        const a = ACCESSORIES[sub], st = S.acc[sub];
        sess.items[idx] = { kind: 'acc', ref: sub, name: a.name, note: a.note, dbl: a.dbl, bar: a.bar,
          sets: Array.from({ length: setsOf(sub) }, () => ({ w: st.w, target: st.reps, reps: null })) };
        toast(`${a.name} instead — tap Undo if that was a mistake`);
      } else {
        sess.items.splice(idx, 1);
        toast('Removed — tap Undo if that was a mistake');
      }
      if (!S.sessions.find(x => x.id === sess.id)) S.sessions.push(sess);
      if (sess.adhoc) draft = sess;
      await save(); render(); return;
    }

    if (t.id === 'undoremove') {
      const sess = $('#v-today')._sess, u = sess && sess.undo;
      if (!u) return;
      S.clubOut[u.club] = outAt(u.club).filter(x => x !== u.id);
      const cur = sess.items[u.idx];
      if (cur && cur.ref !== u.id) sess.items[u.idx] = u.item;  /* swap the substitute back out */
      else sess.items.splice(u.idx, 0, u.item);
      delete sess.undo;
      await save(); render(); toast(`${u.item.name} is back`);
      return;
    }

    const rs = t.closest('[data-restore]');
    if (rs) {
      const [club, id] = rs.dataset.restore.split('|');
      S.clubOut[club] = outAt(club).filter(x => x !== id);
      await save(); render(); toast(`${ACCESSORIES[id]?.name || id} restored`); return;
    }

    /* Tested single */
    if (t.id === 'prsave') {
      const lift = $('#prlift').value, w = parseFloat($('#prw').value);
      if (!w) return toast('What did you lift?');
      S.records[lift] = S.records[lift] || {};
      S.records[lift].tested = { w, date: today() };
      const suggested = barRound(w * 0.9);
      await save();
      const box = $('#sheet');
      box.innerHTML = `<h3>${MAINS[lift].name} · ${w}kg</h3>
        <p>Logged as a tested single. Your training max for this lift is ${S.mains[lift].tm}kg; ninety percent of what you just did would be ${suggested}kg.</p>
        <button class="btn-go" id="tmset" data-lift="${lift}" data-w="${suggested}">Set training max to ${suggested}kg</button>
        <button id="sheetclose" style="margin-top:8px">Leave it where it is</button>`;
      box.classList.add('on'); return;
    }
    const tset = t.closest('#tmset');
    if (tset) {
      S.mains[tset.dataset.lift].tm = +tset.dataset.w;
      $('#sheet').classList.remove('on');
      await save(); render(); toast('Training max updated'); return;
    }

    /* Add or remove an exercise mid-session */
    if (t.closest('[data-addtoggle]')) { addOpen = !addOpen; return; }

    const add = t.closest('[data-add]');
    if (add) {
      const sess = $('#v-today')._sess, id = add.dataset.add;
      const a = ACCESSORIES[id], st = S.acc[id];
      sess.items.push({ kind: 'acc', ref: id, name: a.name, note: a.note, dbl: a.dbl, bar: a.bar,
        added: true, sets: Array.from({ length: setsOf(id) }, () => ({ w: st.w, target: st.reps, reps: null })) });
      if (!S.sessions.find(x => x.id === sess.id)) S.sessions.push(sess);
      if (sess.adhoc) draft = sess;
      await save(); render(); toast(`${a.name} added`); return;
    }
    const rm = t.closest('[data-remove]');
    if (rm) {
      const sess = $('#v-today')._sess;
      sess.items.splice(+rm.dataset.remove, 1);
      await save(); render(); return;
    }

    /* ── rehab ─────────────────────────────────────────────── */
    const pn = t.closest('[data-pain]');
    if (pn) {
      const [idx, n] = pn.dataset.pain.split('|').map(Number);
      const sess = $('#v-today')._sess, it = sess?.items[idx];
      if (!it || it.kind !== 'rehab') return;
      it.pain = n;
      if (!S.sessions.find(x => x.id === sess.id)) S.sessions.push(sess);
      await save(); redrawItem(sess, idx);
      toast(n <= REHAB.clean ? 'Logged — that counts as clean' : n <= REHAB.setback ? 'Logged — holding at this stage' : 'Logged — that steps back a stage when you finish');
      return;
    }
    const mo = t.closest('[data-morning]');
    if (mo) {
      const [idx, ok] = mo.dataset.morning.split('|').map(Number);
      const sess = $('#v-today')._sess, it = sess?.items[idx];
      if (!it || it.kind !== 'rehab' || !it.askMorning) return;
      const back = rehabMorning(it.askMorning, ok === 1);
      /* rebuild the rehab item so a step back shows straight away */
      const fresh = rehabItem();
      sess.items[idx] = { ...fresh, askMorning: null };
      await save(); render();
      toast(back || 'Good — carrying on');
      return;
    }
    if (t.id === 'rehaboff') {
      askConfirm({ title: 'End the right-arm rehab?',
        body: 'Reverse curls, preacher curls and wide-grip pull-ups come back into the programme, curls get their drop sets again, and the rehab exercise stops. If the elbow complains, you can start it again here.',
        label: 'End rehab', act: 'rehaboff' });
      return;
    }
    if (t.id === 'rehabon') {
      S.rehab = { ...(S.rehab || {}), active: true, since: today(), stage: 0, clean: 0,
        w: REHAB.stages[0].startW, log: (S.rehab && S.rehab.log) || [], done: null };
      draft = null; await save(); render(); toast('Rehab on — the arm work changes from the next session');
      return;
    }

    const rpe = t.closest('button[data-rpe]');
    if (rpe) {
      const card = rpe.closest('[data-item]'), sess = $('#v-today')._sess;
      const it = sess.items[+card.dataset.item];
      it.sets[+rpe.closest('.rpe').dataset.set].rpe = +rpe.dataset.rpe;
      rpe.parentElement.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', b === rpe));
      await save(); return;
    }

    const tf = t.closest('[data-tmfix]');
    if (tf) {
      if (tf.dataset.tmfix === '*') {
        const moved = [];
        for (const k of Object.keys(MAINS)) {
          const top = currentCeiling(k), want = top && tmTarget(top);
          if (want && want !== S.mains[k].tm) {
            moved.push(`${MAINS[k].name.split(' ')[0]} ${S.mains[k].tm}→${want}`);
            S.mains[k].tm = want; S.mains[k].misses = 0;
          }
        }
        await save(); render();
        toast(moved.length ? moved.join(' · ') : 'Nothing needed moving');
        return;
      }
      const [name, want] = tf.dataset.tmfix.split('|');
      const key = Object.entries(MAINS).find(([, m]) => m.name === name)?.[0];
      if (key) { S.mains[key].tm = +want; S.mains[key].misses = 0; await save(); render(); toast(`${name} training max → ${want}kg`); }
      return;
    }

    const tm = t.closest('[data-tm]');
    if (tm) { const k = tm.dataset.tm; S.mains[k].tm = barRound(S.mains[k].tm + (+tm.dataset.d) * MAINS[k].inc); await save(); render(); return; }

    const opt = t.closest('[data-opt]');
    if (opt) { const id = opt.closest('[data-plateau]').dataset.plateau; applyPlateau(id, plateauFor(id).opts[+opt.dataset.opt]); return; }

    const club = t.closest('[data-club]');
    if (club) { switchClub(club.dataset.club); await save(); render(); return; }

    const chip = t.closest('#amin button, #awhere button');
    if (chip) { chip.parentElement.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', b === chip)); return; }

    if (t.id === 'abuild') {
      const atHome = document.querySelector('#awhere button[aria-pressed=true]').dataset.h === '1';
      const m = +document.querySelector('#amin button[aria-pressed=true]').dataset.m;
      draft = buildAdhoc(today(), $('#af').value, m, atHome, false);
      if (!draft.items.length) draft = buildAdhoc(today(), $('#af').value, m, atHome, true);
      VIEW = 'today'; render(); scrollTo({ top: 0, behavior: 'smooth' }); return;
    }
    /* Leaving a session is closing it too, so it asks when that costs
       something: a reopened session left behind stays unfinished with its
       progression rolled back, and an unplanned one with sets in it is lost. */
    if (t.id === 'discard') {
      const sess = $('#v-today')._sess;
      const logged = sess ? sess.items.reduce((n, i) => n + (i.sets || []).filter(x => x.reps != null && !x.warm).length, 0) : 0;
      if (sess && S.reopened === sess.id) {
        askConfirm({ title: 'Leave this session unfinished?',
          body: `It stays in History as it is, with ${logged} set${logged === 1 ? '' : 's'} logged — but the progressions it had were rolled back when you reopened it, and they only come back when you finish it.`,
          label: 'Back to today', act: 'leave' });
        return;
      }
      if (sess && sess.adhoc && logged) {
        askConfirm({ title: 'Discard this session?',
          body: `${logged} set${logged === 1 ? '' : 's'} logged in it will be thrown away. This cannot be undone.`,
          label: 'Discard', act: 'leave' });
        return;
      }
      draft = null; delete S.reopened; await save(); render(); return;
    }

    if (t.id === 'startsession') {
      const sess = $('#v-today')._sess; if (!sess) return;
      startSession(sess);
      if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission();
      render(); toast('Clock running'); return;
    }
    if (t.id === 'endsession') { endSession(); render(); return; }

    /* ── exercise notes ──────────────────────────────────── */
    const ne = t.closest('[data-noteedit]');
    if (ne) {
      const it = $('#v-today')._sess?.items[+ne.dataset.noteedit];
      if (it && noteKey(it)) showNoteEdit(it, +ne.dataset.noteedit);
      return;
    }
    const ns = t.closest('[data-notesave], [data-noteclear]');
    if (ns) {
      const idx = +(ns.dataset.notesave ?? ns.dataset.noteclear);
      const sess = $('#v-today')._sess, it = sess?.items[idx];
      const k = noteKey(it);
      if (!k) return;
      S.exNotes = S.exNotes || {};
      const text = ns.dataset.notesave != null ? ($('#exnote').value || '').trim() : '';
      if (text) S.exNotes[k] = { text, updated: new Date().toISOString() };
      else delete S.exNotes[k];
      $('#sheet').classList.remove('on');
      await save(); redrawItem(sess, idx);
      toast(text ? 'Note saved — it shows every time this comes up' : 'Note removed');
      return;
    }

    if (t.id === 'sessionclock') {
      /* Whatever Today is showing is the session this clock belongs to. */
      const sess = $('#v-today')._sess;
      if (!sess) return;
      if (!S.active && !sess.done) return toast('Start the session first');
      showClockEdit(sess);
      return;
    }

    const cfx = t.closest('[data-clockfix]');
    if (cfx) {
      const sess = S.sessions.find(x => x.id === cfx.dataset.clockfix);
      if (sess) showClockEdit(sess);
      return;
    }

    const ca = t.closest('[data-clockadj]');
    if (ca) {
      const box = $('#clockmins');
      box.value = Math.max(0, (parseInt(box.value, 10) || 0) + +ca.dataset.clockadj);
      return;
    }

    const csv = t.closest('[data-clocksave]');
    if (csv) {
      const sess = S.sessions.find(x => x.id === csv.dataset.clocksave) || $('#v-today')._sess;
      if (!sess) return;
      /* A start time is the more precise of the two, so it wins when it has
         been moved; otherwise the minute box is what the person typed. */
      const mins = Math.max(0, parseInt($('#clockmins').value, 10) || 0);
      const tv = ($('#clockstart').value || '').match(/^(\d{1,2}):(\d{2})$/);
      let secs = mins * 60;
      if (tv) {
        const started = new Date();
        started.setHours(+tv[1], +tv[2], 0, 0);
        /* A start time later than now means it was yesterday evening. */
        if (started > new Date()) started.setDate(started.getDate() - 1);
        const fromClock = Math.round((Date.now() - started) / 1000);
        if (Math.abs(fromClock - secs) > 60) secs = fromClock;
      }
      if (S.active && S.active.id === sess.id) S.active.t0 = Date.now() - secs * 1000;
      if (sess.done) sess.duration = secs;
      $('#sheet').classList.remove('on');
      await save(); render(); paintSession();
      toast('Session time set to ' + Math.round(secs / 60) + ' min');
      return;
    }

    const rp = t.closest('[data-reopen]');
    if (rp) {
      const sess = S.sessions.find(x => x.id === rp.dataset.reopen);
      if (!sess) return;
      const busy = sessionInProgress(sess.id);
      if (busy) {
        $('#sheet').innerHTML = `<div class="summary">
          <h3>Finish the current one first</h3>
          <p class="hint">${esc(busy.label || 'A session')} is still under way. Reopening another now
            would leave two half-done sessions and only one of them on Today. Finish it — or, if it
            was a mistake, clear its sets — then come back to this.</p>
          <button class="btn-go" id="sheetclose">Got it</button></div>`;
        $('#sheet').classList.add('on');
        return;
      }
      const gains = (sess.notes || []).filter(isGain).length;
      const common = 'Your logged sets stay exactly as they are and the clock picks up where it stopped.';
      askConfirm({
        title: 'Reopen this session?',
        body: sess.undoProg
          ? common + (gains
              ? ` The ${gains} progression${gains > 1 ? 's' : ''} it applied will be rolled back and worked out again when you finish it properly.`
              : ' Nothing moved up when it finished, so there is nothing to roll back.')
          : common + ' This one finished before the app kept a snapshot, so the rollback is '
            + 'reconstructed from the ledger in History — it undoes what that recorded and '
            + 'tells you anything it could not.',
        label: 'Reopen it', act: 'reopen:' + sess.id
      });
      return;
    }

    if (t.id === 'easy') {
      const sess = $('#v-today')._sess; if (!sess) return;
      makeEasy(sess, !sess.easy);
      if (!S.sessions.find(x => x.id === sess.id)) S.sessions.push(sess);
      if (sess.adhoc) draft = sess;
      await save(); render(); return;
    }

    /* Finishing asks first. Reopening already existed as the way back from a
       mis-tap, but a confirmation is the cheaper fix — and it can show how
       much of the session is actually logged, which is the number that tells
       you whether the tap was a mistake. */
    if (t.id === 'finish') {
      const sess = $('#v-today')._sess; if (!sess || sess.done) return;
      const work = sess.items.filter(i => i.kind === 'main' || i.kind === 'acc' || i.kind === 'core');
      const all = work.flatMap(i => i.sets.filter(x => !x.warm));
      const logged = all.filter(x => x.reps != null).length;
      const untouched = work.filter(i => !i.sets.some(x => x.reps != null && !x.warm)).map(i => i.name);
      const rh = sess.items.find(i => i.kind === 'rehab');
      const unrated = rh && rh.sets.some(x => x.reps != null) && rh.pain == null
        ? ' The rehab exercise has no pain rating — without one it stays where it is.' : '';
      askConfirm({
        title: logged < all.length ? 'Finish with sets left?' : 'Finish this session?',
        body: (logged < all.length
          ? `${logged} of ${all.length} sets logged.`
            + (untouched.length ? ` Nothing logged yet for ${untouched.length > 3
                ? untouched.slice(0, 3).join(', ') + ' and ' + (untouched.length - 3) + ' more'
                : untouched.join(', ')}.` : '')
            + ' Unlogged sets simply do not count — nothing moves up or down for an exercise you did not log.'
          : `All ${all.length} sets logged. Progression is worked out now.`) + unrated,
        label: 'Finish', act: 'finish'
      });
      return;
    }

    if (t.id === 'lang-gym' || t.id === 'lang-clean') {
      S.settings.language = t.id === 'lang-clean' ? 'clean' : 'gym'; await save(); render();
      pop(phraseFor(true)); return;
    }
    if (t.id === 'clearerr') { lastError = null; render(); return; }
    if (t.id === 'copyerr') {
      const txt = `${lastError.where}: ${lastError.message}\n${lastError.stack}\napp ${APP_BUILD} data ${BUILD.version}`;
      try { await navigator.clipboard.writeText(txt); toast('Copied'); }
      catch (e) { toast('Could not copy — read it off the screen'); }
      return;
    }
    if (t.id === 'fbadd') {
      const text = ($('#fbnew').value || '').trim();
      if (!text) return toast('Write something first');
      S.feedback = S.feedback || [];
      S.feedback.push({ id: Date.now().toString(36), version: APP_BUILD, text, created: new Date().toISOString() });
      await save(); render(); toast('Noted'); return;
    }
    const fe = t.closest('[data-fbedit]');
    if (fe) { fbEdit = fe.dataset.fbedit; render(); return; }
    if (t.closest('[data-fbcancel]')) { fbEdit = null; render(); return; }
    const fs = t.closest('[data-fbsave]');
    if (fs) {
      const f = (S.feedback || []).find(x => x.id === fs.dataset.fbsave);
      const text = ($('#fbedit').value || '').trim();
      if (f && fbLive(f) && text) { f.text = text; f.updated = new Date().toISOString(); }
      fbEdit = null; await save(); render(); return;
    }
    const fd = t.closest('[data-fbdel]');
    if (fd) {
      const f = (S.feedback || []).find(x => x.id === fd.dataset.fbdel);
      if (f && fbLive(f)) askConfirm({ title: 'Remove this note?', body: esc(f.text),
        label: 'Remove it', act: 'fbdel:' + f.id, danger: true });
      return;
    }
    if (t.closest('[data-fbold]')) { fbOld = !fbOld; return; }

    if (t.id === 'repair') { repairState(); await save(); render(); toast('Repaired'); return; }
    if (t.id === 'checkupdate') return checkForUpdate(false);
    if (t.id === 'applyupdate') return applyUpdate();
    if (t.id === 'sync') return syncNow(false);
    if (t.id === 'repick') return syncNow(false, true);
    if (t.id === 'export') return exportCopy();
    if (t.id === 'import') return importFile();
    if (t.id === 'restart') {
      const wk = weekIndex(today()) + 1;
      askConfirm({
        title: 'Restart the cycle?',
        body: `You are on week ${wk} of 4${wk === 4 ? ' — the deload' : ''}. Restarting sets this Monday as week 1,
               so the wave begins again at the 5s and you skip whatever is left of the current cycle.
               Training maxes, logged sessions and working weights are all untouched.`,
        label: 'Restart from this Monday', act: 'restart'
      });
      return;
    }
    if (t.id === 'wipe') {
      const n = S.sessions.filter(x => x.done).length;
      askConfirm({
        title: 'Erase everything?',
        body: `This deletes ${n} logged session${n === 1 ? '' : 's'}, every training max, every working weight,
               your records and your core levels, and puts the app back to the day you installed it.
               ${S.lastSync ? `Your backup file is untouched — last saved ${new Date(S.lastSync).toLocaleString('en-ZA', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} — so you could restore from it afterwards.`
                 : 'You have never saved a backup, so there is nothing to restore from. This cannot be undone.'}`,
        label: `Erase ${n} session${n === 1 ? '' : 's'} and all progress`, act: 'wipe', danger: true
      });
      return;
    }

    const cf = t.closest('[data-confirm]');
    if (cf) {
      $('#sheet').classList.remove('on');
      if (cf.dataset.confirm.startsWith('fbdel:')) {
        const id = cf.dataset.confirm.slice(6);
        S.feedback = (S.feedback || []).filter(x => !(x.id === id && fbLive(x)));
        await save(); render(); toast('Removed'); return;
      }
      if (cf.dataset.confirm === 'rehaboff') { S.rehab.active = false; await save(); render(); toast('Rehab ended — normal arm work from the next session'); return; }
      if (cf.dataset.confirm === 'leave') { draft = null; delete S.reopened; await save(); render(); return; }
      if (cf.dataset.confirm === 'finish') {
        const sess = $('#v-today')._sess; if (!sess || sess.done) return;
        /* Taken before anything moves, so a mis-tap is recoverable. */
        const snap = progressionSnapshot(sess);
        sess.done = true; sess.completedAt = new Date().toISOString();
        if (S.active?.id === sess.id) { sess.duration = Math.round((Date.now() - S.active.t0) / 1000); endSession(); }
        const notes = applyProgression(sess);
        sess.notes = notes;
        if (!S.sessions.find(x => x.id === sess.id)) S.sessions.push(sess);
        sess.undoProg = snap; pruneSnapshots(sess.id);
        draft = null; delete S.reopened; stopRest(); stopSetClock();
        await save(); render();
        showSummary(sess, notes);
        /* After the summary, never before it: the backup is a bonus, and a
           slow file must not hold the session hostage. */
        syncNow(true);
        return;
      }
      if (cf.dataset.confirm.startsWith('reopen:')) {
        const sess = S.sessions.find(x => x.id === cf.dataset.confirm.slice(7));
        if (!sess || !sess.done) { toast('Could not reopen that one'); return; }
        /* Checked again here: something could have started between the
           question and the answer. */
        if (sessionInProgress(sess.id)) { toast('Finish the current session first'); return; }
        const legacy = sess.undoProg ? null : legacyRollback(sess);
        if (sess.undoProg) restoreProgression(sess.undoProg);
        const elapsed = sess.duration || 0;
        delete sess.undoProg; delete sess.completedAt; delete sess.notes; delete sess.duration;
        sess.done = false;
        /* Today renders whatever `draft` points at, which is how an unplanned
           session already works — so a session reopened the morning after
           shows up instead of the day's own plan rather than being stranded. */
        draft = sess;
        /* `draft` lives in memory only, so the id is parked in state too —
           otherwise a reload while a reopened session is open would strand it
           all over again, which is the bug this is meant to cure. */
        S.reopened = sess.id;
        startSession(sess, elapsed);
        await save(); render();
        /* A reconstructed rollback has to show its work — it is the one path
           here that cannot promise to be exact. */
        if (legacy && (legacy.did.length || legacy.cannot.length)) showRollback(legacy, elapsed);
        else toast(elapsed ? 'Reopened · clock back at ' + Math.round(elapsed / 60) + ' min' : 'Reopened');
        return;
      }
      if (cf.dataset.confirm === 'restart') {
        S.cycleStart = iso(mondayOf(new Date()));
        await save(); render(); toast('Cycle restarted at week 1');
      }
      if (cf.dataset.confirm === 'wipe') {
        S = seed(); await save(); render(); toast('Erased');
      }
      return;
    }
  });

  document.addEventListener('input', e => {
    if (e.target.id === 'addsearch') { addQuery = e.target.value; addOpen = true; renderToday();
      const el = $('#addsearch'); if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } return; }
    if (e.target.id === 'libsearch') { libQuery = e.target.value; renderPlan();
      const el = $('#libsearch'); if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } return; }
  });

  document.addEventListener('change', async e => {
    if (e.target.matches('[data-wv]')) {
      const sess = $('#v-today')._sess;
      const v = setWeight(e.target.dataset.wk, e.target.dataset.wv, e.target.value);
      const idx = e.target.dataset.wi;
      if (sess && idx != null) { applyWeightToSession(sess, +idx, v); redrawItem(sess, +idx); }
      await save();
      if (VIEW === 'plan') render();
      return;
    }
    if (e.target.matches('[data-tmv]')) {
      S.mains[e.target.dataset.tmv].tm = barRound(parseFloat(e.target.value) || 0);
      await save();
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') { if (fileHandle) syncNow(true); return; }
    /* Back from a locked screen — recompute every clock from its timestamp */
    paintSession();
    if (timer) paintRest(); else resumeRest();
  });
}

/* ═══ boot ══════════════════════════════════════════════════ */

/* Stamped separately from data.js. The two files update independently, so a
   single version number can report fresh while stale code is running — which
   is exactly how a v24 bug hid behind a v25 label. If these disagree, the
   cache handed back a mismatched pair. */
const APP_BUILD = 'v53';

let lastError = null;

function noteError(where, err) {
  lastError = {
    where,
    message: String((err && err.message) || err),
    stack: String((err && err.stack) || '').split('\n').slice(1, 4).join('\n'),
    when: new Date().toISOString()
  };
  console.error(where, err);
  try { if (VIEW === 'data') renderData(); } catch (e) {}
}

if (typeof window !== 'undefined') {
  window.addEventListener('error', e => noteError('window', e.error || e.message));
  window.addEventListener('unhandledrejection', e => noteError('promise', e.reason));
}

(async function init() {
  db = await open();
  S = await get('state') || seed();
  if (S.v !== 2) S = seed();
  fileHandle = await get('handle') || null;
  S.settings = S.settings || {}; S.settings.swaps = S.settings.swaps || {};
  S.clubW = S.clubW || {}; S.clubOut = S.clubOut || {};
  S.coreClean = S.coreClean || {}; S.coreQ = S.coreQ || []; S.coreHist = S.coreHist || {};
  S.feedback = S.feedback || [];

  S.settings.coreStart = S.settings.coreStart || 'advanced';
  /* Old builds stored flat core exercise ids; only track ids mean anything now. */
  S.coreSeen = (S.coreSeen || []).filter(id => CORE_TRACKS.some(t => t.id === id));
  repairState();

  /* Repair a cycle start written before dates were handled in local time.
     Safe while nothing has been logged; after that, use Restart in Data. */
  const anchor = iso(mondayOf(parseDay(S.cycleStart)));
  if (anchor !== S.cycleStart) {
    S.cycleStart = S.sessions.some(s => s.done) ? anchor : iso(mondayOf(new Date()));
  }
  rehydrateSwaps();

  /* Put a reopened session back in front of you after a reload. If it was
     finished in the meantime, or has gone, the pointer is simply dropped. */
  if (S.reopened) {
    const r = S.sessions.find(x => x.id === S.reopened);
    if (r && !r.done) draft = r; else delete S.reopened;
  }

  await save(); wire(); render(); resumeRest(); paintSession();
  if ((location.search || '').includes('u=')) {
    try { history.replaceState({}, '', location.pathname); } catch (e) {}
    toast('Updated to ' + APP_BUILD);
  }
  setTimeout(() => checkForUpdate(true), 2500);
  if ('serviceWorker' in navigator) {
    /* updateViaCache 'none' stops the browser handing back a cached sw.js */
    navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).catch(() => {});
    /* Reload once when a new worker replaces an existing one. Guarded on
       there having been a controller already, otherwise the first install
       triggers a pointless reload — and after an unregister, a loop. */
    const hadController = !!navigator.serviceWorker.controller;
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || reloaded) return;
      reloaded = true;
      location.reload();
    });
  }
})();
