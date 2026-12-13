import { t, playAudioGuide, LocaleManager } from './i18n.js';
import { offlineStore } from './offlineStore.js';

const INDIAN_STATES = {
  Bihar: ['Siwan', 'Gopalganj', 'Patna', 'Muzaffarpur', 'Gaya'],
  Maharashtra: ['Mumbai', 'Pune', 'Satara', 'Nagpur', 'Nashik'],
  'Uttar Pradesh': ['Varanasi', 'Lucknow', 'Gorakhpur', 'Prayagraj'],
  Karnataka: ['Bengaluru', 'Mysuru', 'Hubballi'],
  'Tamil Nadu': ['Chennai', 'Coimbatore', 'Madurai'],
  Telangana: ['Hyderabad', 'Warangal'],
  'West Bengal': ['Kolkata', 'Howrah', 'Siliguri'],
  Gujarat: ['Ahmedabad', 'Surat', 'Vadodara']
};

// Exact 6 rows required for the First-Run Language Popup (no duplicate names, no emojis)
const POPUP_LANGUAGES = [
  { tag: 'hi', label: 'हिन्दी (Hindi)' },
  { tag: 'mr', label: 'मराठी (Marathi)' },
  { tag: 'bho', label: 'भोजपुरी (Bhojpuri)' },
  { tag: 'ta', label: 'தமிழ் (Tamil)' },
  { tag: 'te', label: 'తెలుగు (Telugu)' },
  { tag: 'en', label: 'English' }
];

const initialLang = LocaleManager.getApplicationLocale();
LocaleManager.setApplicationLocale(initialLang);

const state = {
  lang: initialLang,
  mode: offlineStore.getSession()?.worker?.user_role || 'worker',
  tab: 'home', // home | alerts | guide | pulse | buddy | help
  showLangPicker: !LocaleManager.hasExplicitUserLocale(), // Path A first-run popup
  loginExpanded: false,
  activeEntryAction: null, // 'new_reg' | 'login'
  activeLoginMethod: null, // 'otp' | 'pin'
  activePulseAction: null, // 'ok' | 'buddy'
  pulseShowText: false,
  pulseNoteText: '',
  pulseAudioDataUrl: null,
  pulseAudioSeconds: 0,
  isRecordingAudio: false,
  pulseTalkOpen: false,
  pulseCategory: null,
  pulseFollowUpTarget: null, // { worker_id, author_role, milestone }
  showAvatarMenu: false,
  showDebugMenu: false,
  showSyncNote: false,
  coachStep: 0,
  isSyncing: false,
  guideViewMode: offlineStore.getGuideViewMode(),
  openAccordionKey: null,
  activeGuideSheetKey: null,
  showIntakeSheet: false,
  intakeSheetExpanded: false,
  expandedTimelineIdx: null,
  session: offlineStore.getSession(),
  guides: offlineStore.getGuides(),
  statutoryConfig: offlineStore.getStatutoryConfig(),
  workerData: null,
  hrData: null,
  metricsData: null,
  authStep: 'phone', // phone | otp | pin_create | pin_login
  authPhone: '9876543210',
  audioPlayed: false,
  teachBackError: '',
  recruiterComfort: { night: true, room: true, deductions: true },
  recruiterIdleTimer: null,
  toastMsg: '',
  statusMsg: '',
  errorMsg: ''
};

let toastTimer = null;
function showToast(msg) {
  state.toastMsg = msg;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    state.toastMsg = '';
    render();
  }, 3000);
}

let syncNoteTimer = null;
function showBriefSyncNote() {
  state.showSyncNote = true;
  if (syncNoteTimer) clearTimeout(syncNoteTimer);
  syncNoteTimer = setTimeout(() => {
    state.showSyncNote = false;
    render();
  }, 3000);
}

function setLanguage(tag) {
  state.lang = LocaleManager.setApplicationLocale(tag);
  if (state.session?.worker?.id) {
    offlineStore.enqueue(
      'language_change',
      { worker_id: state.session.worker.id, preferred_language: state.lang },
      state.session.worker.id
    );
  }
}

function logEvent(event_type, metadata = {}) {
  const workerId = state.workerData?.worker?.id || state.session?.worker?.id || null;
  const siteId = state.workerData?.worker?.site_id || 'SITE_MUM_01';
  if (!workerId) return;
  offlineStore.enqueue(
    'event_log',
    {
      event_type,
      worker_id: workerId,
      site_id: siteId,
      role: state.mode,
      metadata,
      created_at: new Date().toISOString()
    },
    workerId
  );
}

async function apiFetch(url, options = {}) {
  if (offlineStore.isAirplaneMode()) throw new Error('OFFLINE');
  const resp = await fetch(url, {
    headers: {
      'Content-Type': 'application/json',
      ...(state.session?.token ? { Authorization: `Bearer ${state.session.token}` } : {})
    },
    ...options
  });
  return resp.json();
}

async function loadBootstrap() {
  if (offlineStore.isAirplaneMode()) return false;
  try {
    const res = await apiFetch('/api/bootstrap');
    if (res.ok) {
      state.guides = res.guides;
      state.statutoryConfig = res.statutory_config || null;
      offlineStore.saveBootstrap(res.guides, res.config, res.statutory_config);
      return true;
    }
  } catch {
    // Use cached guides
  }
  return false;
}

async function runBackgroundSync() {
  if (offlineStore.isAirplaneMode() || offlineStore.getPendingCount() === 0 || state.isSyncing) {
    return { synced: 0 };
  }
  state.isSyncing = true;
  render();
  const res = await offlineStore.flushQueue();
  state.isSyncing = false;
  if (res.results) {
    for (const r of res.results) {
      if (r.ok && r.entity_type === 'intake' && r.worker) {
        state.session = { token: r.token || state.session?.token || null, worker: r.worker };
        state.mode = r.worker.user_role || 'worker';
        offlineStore.saveSession(state.session);
        offlineStore.setProvisioned(true);
      }
    }
  }
  if (res.synced > 0) {
    showToast(t(state.lang, 'syncNoteSaved'));
  }
  return res;
}

async function refreshWorkerData() {
  const wid = state.session?.worker?.id;
  if (!wid) return false;
  if (offlineStore.isAirplaneMode()) {
    state.workerData = state.workerData || {
      worker: state.session.worker,
      offer: null,
      acknowledgements: offlineStore.getLocalAcks(wid),
      pairing: null,
      pulses: offlineStore.getLocalPulses(wid),
      buddy_assignments: [],
      alerts: offlineStore.getCachedAlerts(wid)
    };
    return false;
  }
  try {
    await runBackgroundSync();
    const todayStr = offlineStore.getTodayDate();
    const res = await apiFetch(`/api/worker/${wid}?today=${encodeURIComponent(todayStr)}`);
    if (res.ok) {
      state.workerData = res;
      state.session.worker = res.worker;
      state.mode = res.worker.user_role || state.mode;
      if (Array.isArray(res.alerts)) {
        offlineStore.saveCachedAlerts(wid, res.alerts);
      }
      if (LocaleManager.hasExplicitUserLocale()) {
        state.lang = LocaleManager.getApplicationLocale();
      } else {
        state.lang = LocaleManager.setApplicationLocale('en');
      }
      offlineStore.saveSession(state.session);
      return true;
    }
  } catch {
    // Fallback to cached
  }
  return false;
}

async function provisionDevice({ routeAfterLogin = false } = {}) {
  const bootOk = await loadBootstrap();
  const workerOk = await refreshWorkerData();
  if (bootOk && workerOk) {
    offlineStore.setProvisioned(true);
  }
  if (routeAfterLogin) {
    const w = state.workerData?.worker || state.session?.worker;
    // Path A vs Path B routing
    if (w && w.onboarding_status === 'pre_offer') {
      state.tab = 'guide'; // Path A: First-Time Guided Onboarding Flow
    } else if (state.mode === 'hr') {
      await loadHrData();
      state.tab = 'home';
    } else {
      state.tab = 'home'; // Path B: Already-onboarded returning user lands on Home
    }
  }
}

async function loadHrData() {
  if (offlineStore.isAirplaneMode()) return;
  try {
    const [hr, metrics] = await Promise.all([
      apiFetch('/api/hr/overview'),
      apiFetch('/api/metrics/summary')
    ]);
    if (hr.ok) state.hrData = hr;
    if (metrics.ok) state.metricsData = metrics;
  } catch {
    // ignore
  }
}

function resetRecruiterIdleTimer() {
  if (state.recruiterIdleTimer) clearTimeout(state.recruiterIdleTimer);
  if (state.mode === 'recruiter' && state.session) {
    state.recruiterIdleTimer = setTimeout(() => {
      endCandidateSession('3-minute idle timeout');
    }, 3 * 60 * 1000);
  }
}

async function endCandidateSession(reason = 'Done') {
  if (!offlineStore.isAirplaneMode()) await offlineStore.flushQueue();
  offlineStore.clearSessionState();
  state.session = null;
  state.workerData = null;
  state.audioPlayed = false;
  state.teachBackError = '';
  state.showAvatarMenu = false;
  state.showDebugMenu = false;
  state.showIntakeSheet = false;
  state.loginExpanded = false;
  state.activeEntryAction = null;
  state.activeLoginMethod = null;
  state.activePulseAction = null;
  state.authStep = 'phone';
  state.tab = 'home';
  state.mode = 'worker';
  state.statusMsg = `Session cleared (${reason}).`;
  render();
}

function getActiveGuide() {
  const siteId = state.workerData?.worker?.site_id || state.session?.worker?.site_id || 'SITE_MUM_01';
  return (
    state.guides.find((g) => g.site_id === siteId && g.language === state.lang) ||
    state.guides.find((g) => g.site_id === siteId && g.language === 'en') ||
    state.guides.find((g) => g.site_id === siteId) ||
    state.guides[0]
  );
}

function hasPassedTeachBack() {
  const wid = state.workerData?.worker?.id || state.session?.worker?.id;
  if (!wid) return false;
  const guide = getActiveGuide();
  const serverAcks = state.workerData?.acknowledgements || [];
  const localAcks = offlineStore.getLocalAcks(wid);
  return [...serverAcks, ...localAcks].some(
    (a) => a.teach_back_passed && (!guide || a.guide_version === guide.version)
  );
}

function formatShortDate(isoStr) {
  if (!isoStr) return '12 Dec 2026';
  try {
    return new Intl.DateTimeFormat(state.lang === 'bho' ? 'hi-IN' : state.lang, {
      day: '2-digit',
      month: 'short',
      year: 'numeric'
    }).format(new Date(isoStr));
  } catch {
    return String(isoStr).slice(0, 10);
  }
}

function isGuideStale(isoStr) {
  if (!isoStr) return false;
  return (Date.now() - new Date(isoStr).getTime()) / 86400000 > 90;
}

// Rule 2: Sync Globe SVG (rotating while syncing, static blue when synced, grey with slash when offline)
function getSyncGlobeState() {
  if (offlineStore.isAirplaneMode()) {
    return { cls: 'offline', note: t(state.lang, 'syncNoteOffline') };
  }
  if (state.isSyncing || offlineStore.getPendingCount() > 0) {
    return { cls: 'syncing', note: t(state.lang, 'syncNoteSyncing') };
  }
  return { cls: 'synced', note: t(state.lang, 'syncNoteSaved') };
}

function speakerIconSvg() {
  return `<svg class="speaker-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 5 6 9H2v6h4l5 4V5z"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>`;
}

function renderSyncGlobeButton() {
  const gs = getSyncGlobeState();
  const svg = gs.cls === 'offline'
    ? `<svg class="sync-globe-svg offline" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
         <circle cx="12" cy="12" r="9"/>
         <path d="M3.6 9h16.8M3.6 15h16.8M12 3a14.5 14.5 0 0 1 0 18M12 3a14.5 14.5 0 0 0 0 18"/>
         <line x1="3" y1="3" x2="21" y2="21" stroke="#f87171" stroke-width="2.4"/>
       </svg>`
    : gs.cls === 'syncing'
      ? `<svg class="sync-globe-svg syncing" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
           <path d="M21 12a9 9 0 0 0-15.5-6.3L3 8"/>
           <path d="M3 3v5h5"/>
           <path d="M3 12a9 9 0 0 0 15.5 6.3L21 16"/>
           <path d="M16 16h5v5"/>
         </svg>`
      : `<svg class="sync-globe-svg synced" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
           <circle cx="12" cy="12" r="9"/>
           <path d="M3.6 9h16.8M3.6 15h16.8M12 3a14.5 14.5 0 0 1 0 18M12 3a14.5 14.5 0 0 0 0 18"/>
         </svg>`;

  return `<button class="sync-globe-btn" id="syncGlobeBtn" data-coach="sync" aria-label="${gs.note}">${svg}</button>`;
}

function renderInnerHeader(title) {
  return `
    <div class="screen-header">
      <button class="icon-btn" data-nav="home" aria-label="Back">‹</button>
      <div style="flex:1;font-weight:800;font-size:1.15rem;">${title}</div>
      ${renderSyncGlobeButton()}
    </div>
    ${state.showSyncNote ? `<div class="muted" style="text-align:right;margin:-8px 0 10px 0;">${getSyncGlobeState().note}</div>` : ''}
  `;
}

// Rule 4 (Unprovisioned offline screen)
function renderUnprovisionedSetupView() {
  return `
    <div class="container" style="padding-top:40px;text-align:center;">
      <div class="card">
        <h2>${t(state.lang, 'appTitle')}</h2>
        <p style="font-size:1.05rem;margin-bottom:16px;">${t(state.lang, 'setupRequiredMsg')}</p>
        <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap;">
          <button class="btn btn-audio" data-speak="${t(state.lang, 'setupRequiredMsg')}" data-speak-lang="${state.lang}" aria-label="${t(state.lang, 'listen')}">${speakerIconSvg()}</button>
          <button class="btn btn-primary" id="retryProvisionBtn">${t(state.lang, 'setupTryAgain')}</button>
        </div>
      </div>
    </div>
  `;
}

// Entry / Logged-Out Screen: vertically centered; WorkSpace brand header; neutral buttons that hold clicked state
function renderAuthView() {
  return `
    <div class="auth-screen-center">
      <div class="entry-brand-header">
        <h1 class="entry-brand-title">${t(state.lang, 'appTitle')}</h1>
        <div class="header-actions">
          <button class="btn btn-neutral btn-sm" id="entryLangBtn">${t(state.lang, 'menuSelectLang')}</button>
          ${renderSyncGlobeButton()}
        </div>
      </div>
      ${state.showSyncNote ? `<div class="muted" style="text-align:right;margin:-10px 0 12px 0;">${getSyncGlobeState().note}</div>` : ''}

      <div class="card">
        <div style="display:flex;flex-direction:column;gap:10px;">
          <button class="btn ${state.activeEntryAction === 'new_reg' ? 'btn-selected' : 'btn-neutral'} btn-block" id="newRegBtn">${t(state.lang, 'newRegistrationBtn')}</button>
          <button class="btn ${state.activeEntryAction === 'login' ? 'btn-selected' : 'btn-neutral'} btn-block" id="toggleLoginBtn">${t(state.lang, 'logInBtn')}</button>
        </div>

        ${state.loginExpanded ? `
          <div style="margin-top:16px;padding-top:14px;border-top:1px solid var(--border);">
            <p class="muted" style="margin-top:0;">Demo: Worker <code>9876543210</code> (PIN <code>1234</code>) · Buddy <code>9876500001</code> (PIN <code>1111</code>)</p>
            ${state.authStep === 'phone' ? `
              <div class="field">
                <label for="authPhoneInput">${t(state.lang, 'phoneLabel')}</label>
                <input id="authPhoneInput" name="authPhoneInput" type="tel" maxlength="10" value="${state.authPhone}" autocomplete="tel" />
              </div>
              <div class="grid-2">
                <button class="btn ${state.activeLoginMethod === 'otp' ? 'btn-selected' : 'btn-neutral'}" id="reqOtpBtn">${t(state.lang, 'sendOtp')}</button>
                <button class="btn ${state.activeLoginMethod === 'pin' ? 'btn-selected' : 'btn-neutral'}" id="goPinLoginBtn">${t(state.lang, 'loginPin')}</button>
              </div>
            ` : ''}
            ${state.authStep === 'otp' ? `
              <div class="field">
                <label for="authOtpInput">${t(state.lang, 'enterOtp')}</label>
                <input id="authOtpInput" name="authOtpInput" type="text" maxlength="4" value="1234" autocomplete="one-time-code" />
              </div>
              <button class="btn btn-selected btn-block" id="verifyOtpBtn">${t(state.lang, 'verifyOtp')}</button>
            ` : ''}
            ${state.authStep === 'pin_create' ? `
              <div class="field">
                <label for="newPinInput">${t(state.lang, 'setPin')}</label>
                <input id="newPinInput" name="newPinInput" type="password" maxlength="4" placeholder="1234" autocomplete="new-password" />
              </div>
              <button class="btn btn-selected btn-block" id="savePinBtn">${t(state.lang, 'savePin')}</button>
            ` : ''}
            ${state.authStep === 'pin_login' ? `
              <div class="field">
                <label for="pinPhoneInput">${t(state.lang, 'phoneLabel')}</label>
                <input id="pinPhoneInput" name="pinPhoneInput" type="tel" maxlength="10" value="${state.authPhone}" autocomplete="tel" />
              </div>
              <div class="field">
                <label for="pinLoginInput">${t(state.lang, 'enterPin')}</label>
                <input id="pinLoginInput" name="pinLoginInput" type="password" maxlength="4" value="1234" autocomplete="current-password" />
              </div>
              <button class="btn btn-selected btn-block" id="doPinLoginBtn">${t(state.lang, 'loginPin')}</button>
            ` : ''}
          </div>
        ` : ''}
      </div>
    </div>
  `;
}

function addDaysClient(dateStr, offsetDays) {
  const d = new Date(`${String(dateStr).slice(0, 10)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offsetDays);
  return d.toISOString().slice(0, 10);
}

function formatPulseDate(dateStr) {
  if (!dateStr) return '';
  const d = new Date(`${String(dateStr).slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return String(dateStr);
  const currentYear = new Date().getUTCFullYear();
  const opts = d.getUTCFullYear() !== currentYear
    ? { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }
    : { day: 'numeric', month: 'short', timeZone: 'UTC' };
  try {
    return new Intl.DateTimeFormat(state.lang === 'bho' ? 'hi-IN' : state.lang, opts).format(d);
  } catch {
    return String(dateStr).slice(0, 10);
  }
}

const PULSE_META = {
  day_7: { name: 'Pulse 1', qKey: 'pulse1Question', order: 1 },
  payday_minus_3: { name: 'Pulse 2', qKey: 'pulse2Question', order: 2 },
  payday_plus_3: { name: 'Pulse 3', qKey: 'pulse3Question', order: 3 },
  day_30: { name: 'Pulse 4', qKey: 'pulse4Question', order: 4 }
};

function getPulseTimelineModel(worker, serverPulses, offer, authorRole = 'recruit') {
  const wid = worker?.id;
  const todayStr = offlineStore.getTodayDate();
  const localPulses = wid ? offlineStore.getLocalPulses(wid).filter((p) => p.author_role === authorRole) : [];
  const joinBase = (worker?.tenure_start_date || todayStr).slice(0, 10);

  // Build baseline schedule (Pulse 1 & 4 always; Pulse 2 & 3 only when Offer sets first_payday_date)
  const expected = [
    { milestone: 'day_7', due_date: addDaysClient(joinBase, 7) }
  ];
  if (offer && offer.first_payday_date) {
    expected.push({ milestone: 'payday_minus_3', due_date: addDaysClient(offer.first_payday_date, -3) });
    expected.push({ milestone: 'payday_plus_3', due_date: addDaysClient(offer.first_payday_date, 3) });
  }
  expected.push({ milestone: 'day_30', due_date: addDaysClient(joinBase, 30) });

  const mergedByMilestone = new Map();
  for (const m of expected) {
    mergedByMilestone.set(m.milestone, {
      milestone: m.milestone,
      due_date: m.due_date,
      opens_at: addDaysClient(m.due_date, -1),
      author_role: authorRole,
      submitted_at: null,
      status_flag: null
    });
  }
  for (const sp of (serverPulses || [])) {
    if (sp.milestone === 'day_15' || sp.author_role !== authorRole) continue;
    const prev = mergedByMilestone.get(sp.milestone) || {};
    mergedByMilestone.set(sp.milestone, {
      ...prev,
      ...sp,
      opens_at: sp.opens_at || addDaysClient(sp.due_date, -1)
    });
  }
  for (const lp of localPulses) {
    if (lp.milestone === 'day_15') continue;
    const prev = mergedByMilestone.get(lp.milestone) || {};
    mergedByMilestone.set(lp.milestone, {
      ...prev,
      ...lp,
      opens_at: prev.opens_at || addDaysClient(prev.due_date || lp.due_date, -1)
    });
  }

  const rows = Array.from(mergedByMilestone.values())
    .map((p) => {
      const meta = PULSE_META[p.milestone] || { name: 'Pulse', qKey: 'pulse1Question', order: 9 };
      const opensAt = p.opens_at || addDaysClient(p.due_date, -1);
      const status = p.submitted_at ? 'done' : todayStr >= opensAt ? 'due_now' : 'upcoming';
      return { ...p, ...meta, opens_at: opensAt, derivedStatus: status };
    })
    .sort((a, b) => a.due_date.localeCompare(b.due_date) || a.order - b.order);

  const openPulse = rows.find((r) => r.derivedStatus === 'due_now') || null;
  const nextUpcoming = rows.find((r) => r.derivedStatus === 'upcoming') || null;
  return { rows, openPulse, nextUpcoming, todayStr };
}

function getWorkerAlerts() {
  const wid = state.workerData?.worker?.id || state.session?.worker?.id;
  const serverAlerts = state.workerData?.alerts || (wid ? offlineStore.getCachedAlerts(wid) : []);
  const offer = state.workerData?.offer;
  const list = serverAlerts.map((a) => {
    if (a.kind === 'salary' && offer) {
      const est = LocaleManager.formatCurrency(offer.expected_first_pay || offer.net_pay, state.lang);
      return {
        id: a.id,
        title: t(state.lang, 'alertSalaryTitle'),
        body: `${t(state.lang, 'expectedFirstPayAlert')} ${est} ${t(state.lang, 'expectedFirstPayNote')}`,
        url: a.url || null
      };
    }
    return {
      id: a.id,
      title: a.custom_title || t(state.lang, a.title_key),
      body: a.custom_body || t(state.lang, a.body_key),
      url: a.url || null
    };
  });

  // Ensure local pulse reminders also compute offline from stored dates
  if (offlineStore.isAirplaneMode() && state.workerData?.worker) {
    const model = getPulseTimelineModel(state.workerData.worker, state.workerData.pulses, offer, 'recruit');
    for (const r of model.rows) {
      if (r.derivedStatus === 'done') continue;
      const plus2 = addDaysClient(r.due_date, 2);
      if (model.todayStr === r.opens_at || model.todayStr === r.due_date || model.todayStr === plus2) {
        const msg = `${r.name} is ready. It takes 1 minute.`;
        if (!list.some((x) => x.title === msg)) {
          list.unshift({ id: `loc_alt_${r.milestone}`, title: msg, body: 'Fill the feedback form.', url: null });
        }
      }
    }
  }
  return list;
}

// Rule 4: Alerts has NO "Open Tile" buttons; text only + Listen button, cached offline, optional online-only https link
function renderAlertsView() {
  const alerts = getWorkerAlerts();
  const isOnline = !offlineStore.isAirplaneMode();
  const speakAllText = alerts.map((a) => `${a.title}. ${a.body}`).join('. ') || t(state.lang, 'alertsEmpty');

  return `
    <div class="container">
      ${renderInnerHeader(t(state.lang, 'alertsScreenTitle'))}
      <div style="display:flex;justify-content:flex-end;margin-bottom:12px;">
        <button class="btn btn-audio btn-sm" data-speak="${speakAllText}" data-speak-lang="${state.lang}" aria-label="${t(state.lang, 'listen')}">${speakerIconSvg()}</button>
      </div>

      ${alerts.length === 0 ? `
        <div class="card"><p class="muted" style="margin:0;">${t(state.lang, 'alertsEmpty')}</p></div>
      ` : alerts.map((a) => {
        let domain = '';
        if (a.url && a.url.startsWith('https://')) {
          try { domain = new URL(a.url).hostname; } catch { domain = ''; }
        }
        return `
          <div class="banner-amber" style="cursor:default;flex-direction:column;align-items:stretch;">
            <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:10px;">
              <div>
                <div class="banner-amber-title">${a.title}</div>
                <div class="banner-amber-sub" style="margin-top:4px;">${a.body}</div>
                ${isOnline && domain ? `
                  <div style="margin-top:8px;">
                    <a href="${a.url}" target="_blank" rel="noopener noreferrer" style="color:var(--emerald);font-weight:700;font-size:0.86rem;">${domain}</a>
                  </div>
                ` : ''}
              </div>
              <button class="btn btn-audio btn-sm" data-speak="${a.title}. ${a.body}" data-speak-lang="${state.lang}" aria-label="${t(state.lang, 'listen')}">${speakerIconSvg()}</button>
            </div>
          </div>
        `;
      }).join('')}
    </div>
  `;
}

function renderBuddyBanner() {
  const w = state.workerData?.worker;
  const pairing = state.workerData?.pairing;
  if (!w || w.onboarding_status === 'pre_offer') return '';

  if (!pairing || pairing.status === 'pending_match') {
    return `
      <div class="banner-amber" data-coach="buddy" style="cursor:default;">
        <div>
          <div class="banner-amber-title">${t(state.lang, 'buddyFindingLabel')}</div>
          <div style="font-weight:700;">${t(state.lang, 'buddyPendingMsg')}</div>
        </div>
      </div>
    `;
  }
  return `
    <div class="banner-amber" data-coach="buddy" style="cursor:default;">
      <div style="display:flex;align-items:center;gap:12px;width:100%;justify-content:space-between;flex-wrap:wrap;">
        <div>
          <div class="banner-amber-title">${t(state.lang, 'buddyAssignedLabel')}</div>
          <div style="font-weight:700;">${t(state.lang, 'buddyAssignedText')}</div>
          <div class="muted" style="font-size:0.84rem;">${pairing.buddy_name || ''} · ${pairing.buddy_language || pairing.language}</div>
        </div>
        <a class="btn btn-primary btn-sm" href="tel:${pairing.buddy_phone || ''}" id="callBuddyLink">
          ${t(state.lang, 'callBuddy')}
        </a>
      </div>
    </div>
  `;
}

/**
 * Rules 1, 2, 4:
 * - No frozen header; greeting first, right side has ONLY sync globe + avatar.
 * - No "On duty" badge, no Ask HR tile, no "Offline ready" pill on Home.
 * - Attendance, My Salary, Leave, My Documents are frozen dummy cards (enabled: false).
 * - Onboarding, Pulse, My recruit (buddy), and HR Helpdesk remain active.
 */
function renderHomeView() {
  const w = state.workerData?.worker || state.session?.worker;
  const isPreOffer = !state.workerData?.offer && w?.onboarding_status === 'pre_offer';
  const hasName = Boolean(w?.name && w.name.trim());
  const greetingText = hasName
    ? `${t(state.lang, 'goodMorning')} ${w.name}`
    : t(state.lang, 'goodMorning').replace(/,\s*$/, '');
  const initials = (w?.name || w?.phone || 'W').slice(0, 2).toUpperCase();
  const alerts = getWorkerAlerts();
  const topAlertSummary = alerts[0] ? `${alerts[0].title}: ${alerts[0].body}` : t(state.lang, 'alertsSub');

  const pulseModel = getPulseTimelineModel(w, state.workerData?.pulses, state.workerData?.offer, 'recruit');
  const hasDuePulse = Boolean(pulseModel.openPulse);

  const homeTiles = [
    { key: 'attendance', title: t(state.lang, 'tileAttendance'), sub: t(state.lang, 'tileAttendanceFrozenSub'), nav: 'pulse', enabled: false },
    { key: 'salary', title: t(state.lang, 'tileSalary'), sub: t(state.lang, 'tileSalarySub'), nav: 'guide', enabled: false },
    { key: 'leave', title: t(state.lang, 'tileLeave'), sub: t(state.lang, 'tileLeaveSub'), nav: 'pulse', enabled: false },
    { key: 'docs', title: t(state.lang, 'tileDocs'), sub: t(state.lang, 'tileDocsSub'), nav: 'guide', enabled: false },
    { key: 'onboarding', title: t(state.lang, 'tileOnboarding'), sub: t(state.lang, 'tileOnboardingSub'), nav: 'guide', enabled: true, featured: true },
    { key: 'pulse', title: t(state.lang, 'tilePulse'), sub: t(state.lang, 'tilePulseSub'), nav: 'pulse', enabled: true, due: hasDuePulse }
  ];

  if (state.mode === 'buddy') {
    homeTiles.push({
      key: 'my_recruit',
      title: t(state.lang, 'tileMyRecruit'),
      sub: t(state.lang, 'tileMyRecruitSub'),
      nav: 'buddy',
      enabled: true,
      featured: true
    });
  }

  return `
    <div class="container">
      <div class="greeting-row">
        <div style="flex:1;">
          <h1 class="greeting-title">${greetingText}</h1>
          ${!isPreOffer ? `
            <div class="greeting-sub">${t(state.lang, 'employeeIdPrefix')}: ${w?.id || '10245'} · ${t(state.lang, 'warehouseDefault')}</div>
          ` : ''}
        </div>
        <div class="header-actions">
          ${renderSyncGlobeButton()}
          <button class="avatar-btn" id="avatarMenuBtn" aria-label="${t(state.lang, 'accountTitle')}">${initials}</button>
        </div>
      </div>

      ${state.showSyncNote ? `<div class="muted" style="text-align:right;margin:-6px 0 10px 0;">${getSyncGlobeState().note}</div>` : ''}

      <div class="banner-amber" data-nav="alerts">
        <div style="display:flex;align-items:center;gap:12px;flex:1;">
          <div class="banner-icon-box">🔔</div>
          <div>
            <div class="banner-amber-title">${t(state.lang, 'alertsTitle')} ${alerts.length ? `(${alerts.length})` : ''}</div>
            <div class="banner-amber-sub">${t(state.lang, 'alertsSub')}</div>
          </div>
        </div>
        <div style="display:flex;align-items:center;gap:8px;">
          <button type="button" class="btn btn-audio btn-sm" data-coach="speaker" data-speak="${topAlertSummary}" data-speak-lang="${state.lang}" aria-label="${t(state.lang, 'listen')}">${speakerIconSvg()}</button>
          <span style="color:var(--amber);font-weight:700;font-size:1.2rem;">›</span>
        </div>
      </div>

      <div class="grid-2" style="margin-bottom:16px;">
        ${homeTiles.map((tile) => `
          <div class="tile ${tile.featured ? 'tile-featured' : ''} ${tile.enabled ? '' : 'frozen'}"
               ${tile.enabled ? `data-nav="${tile.nav}"` : 'aria-disabled="true"'}
               data-tile-key="${tile.key}">
            <div class="tile-header-row">
              <div class="tile-title">${tile.title}</div>
              ${tile.due ? `<span class="due-badge">${t(state.lang, 'dueBadge')}</span>` : ''}
            </div>
            <div class="tile-sub">${tile.sub}</div>
          </div>
        `).join('')}
      </div>

      <div class="card" data-nav="help" style="cursor:pointer;">
        <div style="font-weight:700;font-size:1rem;margin-bottom:4px;">${t(state.lang, 'needHelpTitle')}</div>
        <div class="muted" style="margin-bottom:12px;">${t(state.lang, 'needHelpSub')}</div>
        <div style="display:flex;align-items:center;justify-content:space-between;font-weight:700;font-size:0.94rem;">
          <span>${t(state.lang, 'hrHelpdesk')}</span>
          <span class="muted">›</span>
        </div>
      </div>
    </div>
  `;
}

function buildChecklistTimeline() {
  const offer = state.workerData?.offer;
  const pulses = state.workerData?.pulses || [];
  const hasAck = hasPassedTeachBack();
  const paydayStr = offer?.first_payday_date
    ? formatShortDate(offer.first_payday_date)
    : t(state.lang, 'dateConfirmedAfterOffer');

  const pulseDone = (m) => pulses.some((p) => p.milestone === m && p.submitted_at);

  return [
    {
      title: 'Around Day 1',
      date: formatShortDate(state.workerData?.worker?.tenure_start_date || new Date().toISOString()),
      status: hasAck ? 'done' : 'due_now',
      detail: 'You reach the site, get your room and meet your buddy. You may get a call from your buddy within a day.'
    },
    {
      title: 'Around Day 7',
      date: pulses.find((p) => p.milestone === 'day_7')?.due_date || 'Day 7',
      status: pulseDone('day_7') ? 'done' : 'upcoming',
      detail: 'A short check-in about your room, food and shift. HR helps if something does not seem right.'
    },
    {
      title: 'A few days before payday',
      date: offer ? pulses.find((p) => p.milestone === 'payday_minus_3')?.due_date || paydayStr : t(state.lang, 'dateConfirmedAfterOffer'),
      status: pulseDone('payday_minus_3') ? 'done' : 'upcoming',
      detail: 'Take a look at your pay estimate. The first month can be less.'
    },
    {
      title: 'Payday',
      date: paydayStr,
      status: 'upcoming',
      detail: 'Your salary arrives in your bank account.'
    },
    {
      title: 'A few days after payday',
      date: offer ? pulses.find((p) => p.milestone === 'payday_plus_3')?.due_date || paydayStr : t(state.lang, 'dateConfirmedAfterOffer'),
      status: pulseDone('payday_plus_3') ? 'done' : 'upcoming',
      detail: 'A short check-in: does your payslip look as you expected?'
    },
    {
      title: 'Around Day 30',
      date: 'Day 30',
      status: 'upcoming',
      detail: 'A month-end check-in. You learn how to take leave and who to call.'
    }
  ];
}

function getGuideCardDetailHtml(key, guide) {
  const lastUpdated = `${t(state.lang, 'lastUpdatedLabel')}: ${formatShortDate(guide?.last_verified_at)}`;
  const verifiedBy = `${t(state.lang, 'verifiedByLabel')}: ${guide?.verified_by || 'Site Ops'}`;
  const staleWarning = isGuideStale(guide?.last_verified_at)
    ? `<div class="banner-amber" style="margin-top:10px;cursor:default;"><span>${t(state.lang, 'staleGuideNote')}</span></div>`
    : '';

  if (key === 'room') {
    const photos = guide?.living_photos || [];
    return `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;gap:8px;">
        <span class="muted">${lastUpdated} · ${verifiedBy}</span>
        <button class="btn btn-audio btn-sm" data-speak="${guide?.living_space_details?.room_type}. ${guide?.living_space_details?.mess_terms}" data-speak-lang="${state.lang}" aria-label="${t(state.lang, 'listen')}">${speakerIconSvg()}</button>
      </div>
      ${photos.length > 0 ? photos.map((p) => `
        <div class="card" style="padding:10px;">
          <img src="${p.url}" alt="${p.caption?.[state.lang] || p.caption?.en || 'Site photo'}" style="width:100%;border-radius:10px;" />
          <div class="muted" style="margin-top:6px;">${p.caption?.[state.lang] || p.caption?.en || ''}</div>
        </div>
      `).join('') : `
        <div class="photo-placeholder">${t(state.lang, 'photoComingSoon')}</div>
      `}
      <p>${guide?.living_space_details?.room_type || t(state.lang, 'livingCardSub')}</p>
      <p class="muted">${guide?.living_space_details?.mess_terms || ''}</p>
      <p class="muted">${guide?.living_space_details?.commute || ''}</p>
      ${staleWarning}
    `;
  }

  if (key === 'shift') {
    return `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
        <span class="muted">${lastUpdated}</span>
        <button class="btn btn-audio btn-sm" data-speak="${guide?.shift_details?.hours}. ${guide?.shift_details?.tasks}" data-speak-lang="${state.lang}" aria-label="${t(state.lang, 'listen')}">${speakerIconSvg()}</button>
      </div>
      <p>${guide?.shift_details?.hours || t(state.lang, 'shiftCardSub')}</p>
      <p class="muted">${guide?.shift_details?.overtime || ''}</p>
      <p class="muted">${guide?.shift_details?.tasks || ''}</p>
      ${staleWarning}
    `;
  }

  // Rule 5: Plain, clearly labeled Pay Example (no decorative icons) + Listen + Last updated date
  if (key === 'pay') {
    const speakPay = `${t(state.lang, 'payExampleHeading')}. ${t(state.lang, 'payExampleEarnings')}. ${t(state.lang, 'payExampleCuts')}. ${t(state.lang, 'payExampleTakeHome')}. ${t(state.lang, 'payExampleDisclaimer')}`;
    return `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
        <span class="muted">${lastUpdated}</span>
        <button class="btn btn-audio btn-sm" id="playPayAudioBtn" data-speak="${speakPay}" data-speak-lang="${state.lang}" aria-label="${t(state.lang, 'listen')}">${speakerIconSvg()}</button>
      </div>
      <div class="pay-example-box">
        <div style="font-weight:700;margin-bottom:8px;">${t(state.lang, 'payExampleHeading')}</div>
        <div class="pay-example-row"><span>${t(state.lang, 'payExampleEarnings')}</span></div>
        <div class="pay-example-row"><span>${t(state.lang, 'payExampleCuts')}</span></div>
        <div class="pay-example-row" style="font-weight:800;color:var(--emerald);"><span>${t(state.lang, 'payExampleTakeHome')}</span></div>
      </div>
      <p class="muted" style="margin:8px 0 0 0;">${t(state.lang, 'payExampleDisclaimer')}</p>
      <p class="muted" style="margin:8px 0 0 0;">${t(state.lang, 'companyShareNote')}</p>
      ${staleWarning}
    `;
  }

  const timeline = buildChecklistTimeline();
  return `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
      <span class="muted">${lastUpdated}</span>
      <button class="btn btn-audio btn-sm" data-speak="${timeline.map((i) => i.title).join('. ')}" data-speak-lang="${state.lang}" aria-label="${t(state.lang, 'listen')}">${speakerIconSvg()}</button>
    </div>
    <div class="timeline">
      ${timeline.map((item, idx) => `
        <div class="timeline-item ${item.status}" data-timeline-idx="${idx}">
          <span class="timeline-dot"></span>
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
            <strong>${item.title}</strong>
            <span class="pill ${item.status === 'done' ? 'pill-online' : item.status === 'due_now' ? 'pill-queued' : 'pill-info'}">${item.status.replace('_', ' ')}</span>
          </div>
          <div class="muted" style="font-size:0.82rem;margin-top:2px;">${item.date}</div>
          ${state.expandedTimelineIdx === idx ? `
            <p style="margin:8px 0 4px 0;font-size:0.92rem;">${item.detail}</p>
            <button class="btn btn-audio btn-sm" data-speak="${item.title}. ${item.detail}" data-speak-lang="${state.lang}" aria-label="${t(state.lang, 'listen')}">${speakerIconSvg()}</button>
          ` : ''}
        </div>
      `).join('')}
    </div>
  `;
}

function renderGuideView() {
  const guide = getActiveGuide();
  const w = state.workerData?.worker || state.session?.worker;
  const passed = hasPassedTeachBack();
  const lastUpdatedShort = formatShortDate(guide?.last_verified_at);

  const cards = [
    { key: 'room', title: t(state.lang, 'livingCard'), sub: t(state.lang, 'cardRoomSub') },
    { key: 'shift', title: t(state.lang, 'shiftCard'), sub: t(state.lang, 'cardShiftSub') },
    { key: 'pay', title: t(state.lang, 'payCard'), sub: t(state.lang, 'cardPaySub') },
    { key: 'checklist', title: t(state.lang, 'checklistCard'), sub: t(state.lang, 'cardChecklistSub') }
  ];

  return `
    <div class="container">
      ${renderInnerHeader(t(state.lang, 'guideTitle'))}
      <div class="muted" style="margin:-8px 0 12px 0;">${guide?.site_name || w?.site_id}</div>

      ${renderBuddyBanner()}

      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px;">
        <strong style="font-size:1.05rem;">${t(state.lang, 'siteConditionsTitle')}</strong>
        <button class="icon-btn" id="toggleGuideViewBtn" aria-label="Switch view">
          ${state.guideViewMode === 'grid' ? '☰' : '⊞'}
        </button>
      </div>

      ${state.guideViewMode === 'grid' ? `
        <div class="grid-2" style="margin-bottom:14px;">
          ${cards.map((c) => `
            <div class="guide-card" data-guide-card="${c.key}">
              <div>
                <div class="guide-card-title">${c.title}</div>
                <div class="guide-card-sub">${c.sub}</div>
              </div>
              <div class="muted" style="font-size:0.74rem;">${lastUpdatedShort}</div>
            </div>
          `).join('')}
        </div>
      ` : `
        <div style="margin-bottom:14px;">
          ${cards.map((c) => {
            const isOpen = state.openAccordionKey === c.key;
            return `
              <div class="accordion-row">
                <button class="accordion-header" data-accordion-key="${c.key}">
                  <div>
                    <div style="font-weight:700;">${c.title}</div>
                    <div class="muted" style="font-size:0.84rem;">${c.sub}</div>
                  </div>
                  <span>${isOpen ? '▴' : '▾'}</span>
                </button>
                ${isOpen ? `<div class="accordion-body">${getGuideCardDetailHtml(c.key, guide)}</div>` : ''}
              </div>
            `;
          }).join('')}
        </div>
      `}

      <div class="understand-bar" id="understandToggleBar">
        <span class="understand-box ${passed ? 'checked' : ''}">${passed ? '✓' : ''}</span>
        <span style="font-weight:700;font-size:0.96rem;">${t(state.lang, 'understandCheckbox')}</span>
      </div>

      ${passed ? `
        <button class="btn btn-primary btn-block" id="openIntakeSheetBtn">${t(state.lang, 'intakeTitle')}</button>
      ` : ''}
    </div>
  `;
}

function renderGuideDetailSheet() {
  if (!state.activeGuideSheetKey) return '';
  const guide = getActiveGuide();
  const titles = {
    room: t(state.lang, 'livingCard'),
    shift: t(state.lang, 'shiftCard'),
    pay: t(state.lang, 'payCard'),
    checklist: t(state.lang, 'checklistCard')
  };
  return `
    <div class="modal-backdrop" id="guideSheetBackdrop">
      <div class="modal-sheet auto-height">
        <div class="sheet-top">
          <div class="sheet-handle"></div>
          <div class="screen-header" style="margin-bottom:4px;">
            <h2 style="margin:0;">${titles[state.activeGuideSheetKey] || ''}</h2>
            <button class="icon-btn" id="closeGuideSheetBtn" aria-label="Close">✕</button>
          </div>
        </div>
        <div class="sheet-scroll">
          ${getGuideCardDetailHtml(state.activeGuideSheetKey, guide)}
        </div>
      </div>
    </div>
  `;
}

// Rule 5: Complete Onboarding sheet has ONLY Close (X) on the LEFT of top bar and drag handle (no up/down arrows)
function renderIntakeBottomSheet() {
  if (!state.showIntakeSheet) return '';
  const w = state.workerData?.worker || state.session?.worker;
  const draft = offlineStore.getDraft(w.id) || {};
  const val = (k, def = '') => (draft[k] !== undefined ? draft[k] : w[k] ?? def);
  const boolVal = (k, def = true) => Boolean(val(k, def));
  const selectedState = val('home_state', 'Bihar') || 'Bihar';
  const districts = INDIAN_STATES[selectedState] || ['Siwan'];

  return `
    <div class="modal-backdrop" id="intakeSheetBackdrop">
      <div class="modal-sheet ${state.intakeSheetExpanded ? 'expanded' : ''}" id="intakeSheetEl">
        <div class="sheet-top" id="intakeSheetTop">
          <div class="sheet-handle" id="intakeSheetHandle"></div>
          <div style="display:flex;align-items:center;gap:12px;">
            <button class="icon-btn" id="closeIntakeSheetBtn" aria-label="Close">✕</button>
            <div>
              <h2 style="margin:0;font-size:1.2rem;">${t(state.lang, 'intakeTitle')}</h2>
              <div class="muted" style="font-size:0.82rem;">${t(state.lang, 'intakeSubtitle')}</div>
            </div>
          </div>
        </div>

        <div class="sheet-scroll" id="intakeSheetScroll">
          <div class="card">
            <h3>${t(state.lang, 'joiningDetailsTitle')}</h3>
            <div class="grid-2">
              <div class="field">
                <label for="intakeName">${t(state.lang, 'fullName')}</label>
                <input id="intakeName" name="name" class="intake-field" data-key="name" value="${val('name')}" placeholder="${t(state.lang, 'fullNamePh')}" autocomplete="name" />
              </div>
              <div class="field">
                <label for="intakePhone">${t(state.lang, 'mobileNumber')}</label>
                <input id="intakePhone" name="phone" class="intake-field" data-key="phone" type="tel" maxlength="10" value="${val('phone')}" placeholder="${t(state.lang, 'mobilePh')}" ${w.phone ? 'readonly' : ''} autocomplete="tel" />
              </div>
            </div>
            <div class="field" style="margin-bottom:0;">
              <label for="intakeRole">${t(state.lang, 'workType')}</label>
              <select id="intakeRole" name="role_type" class="intake-field" data-key="role_type">
                <option value="security_guard" ${val('role_type') === 'security_guard' ? 'selected' : ''}>${t(state.lang, 'roleGuard')}</option>
                <option value="housekeeping" ${val('role_type') === 'housekeeping' ? 'selected' : ''}>${t(state.lang, 'roleHousekeeping')}</option>
                <option value="warehouse_helper" ${val('role_type') === 'warehouse_helper' ? 'selected' : ''}>${t(state.lang, 'roleWarehouse')}</option>
              </select>
            </div>
          </div>

          <div class="card">
            <h3>${t(state.lang, 'buddyMatchingTitle')}</h3>
            <div class="grid-2">
              <div class="field">
                <label for="intakeState">${t(state.lang, 'homeState')}</label>
                <select id="intakeState" name="home_state" class="intake-field" data-key="home_state">
                  ${Object.keys(INDIAN_STATES).map((st) => `<option value="${st}" ${selectedState === st ? 'selected' : ''}>${st}</option>`).join('')}
                </select>
              </div>
              <div class="field">
                <label for="intakeDistrict">${t(state.lang, 'homeDistrict')}</label>
                <select id="intakeDistrict" name="home_district" class="intake-field" data-key="home_district">
                  ${districts.map((d) => `<option value="${d}" ${val('home_district', districts[0]) === d ? 'selected' : ''}>${d}</option>`).join('')}
                </select>
              </div>
            </div>

            <div class="field">
              <label>${t(state.lang, 'firstTimeMigrant')}</label>
              <div class="radio-pair">
                <button type="button" class="radio-pill intake-pill ${boolVal('is_first_time_migrant', true) ? 'active' : ''}" data-key="is_first_time_migrant" data-val="true">
                  <span class="radio-dot"></span> ${t(state.lang, 'yesFirstTime')}
                </button>
                <button type="button" class="radio-pill intake-pill ${!boolVal('is_first_time_migrant', true) ? 'active' : ''}" data-key="is_first_time_migrant" data-val="false">
                  <span class="radio-dot"></span> ${t(state.lang, 'noWorkedAway')}
                </button>
              </div>
            </div>

            <div class="field" style="margin-bottom:0;">
              <label>${t(state.lang, 'referralQ')}</label>
              <div class="radio-pair">
                <button type="button" class="radio-pill intake-pill ${val('referral_type', 'solo') === 'solo' ? 'active' : ''}" data-key="referral_type" data-val="solo">
                  <span class="radio-dot"></span> ${t(state.lang, 'joinedSolo')}
                </button>
                <button type="button" class="radio-pill intake-pill ${val('referral_type', 'solo') === 'referred' ? 'active' : ''}" data-key="referral_type" data-val="referred">
                  <span class="radio-dot"></span> ${t(state.lang, 'joinedReferred')}
                </button>
              </div>
            </div>
          </div>

          <div class="card">
            <h3>${t(state.lang, 'livingSetupTitle')}</h3>
            <div class="field">
              <label>${t(state.lang, 'needRoomQ')}</label>
              <div class="radio-pair">
                <button type="button" class="radio-pill intake-pill ${boolVal('needs_accommodation', true) ? 'active' : ''}" data-key="needs_accommodation" data-val="true">
                  <span class="radio-dot"></span> ${t(state.lang, 'yesNeedRoom')}
                </button>
                <button type="button" class="radio-pill intake-pill ${!boolVal('needs_accommodation', true) ? 'active' : ''}" data-key="needs_accommodation" data-val="false">
                  <span class="radio-dot"></span> ${t(state.lang, 'noStayFamily')}
                </button>
              </div>
            </div>
            <div class="field" style="margin-bottom:0;">
              <label>${t(state.lang, 'nightShiftQ')}</label>
              <div class="radio-pair">
                <button type="button" class="radio-pill intake-pill ${boolVal('night_shift_ok', true) ? 'active' : ''}" data-key="night_shift_ok" data-val="true">
                  <span class="radio-dot"></span> ${t(state.lang, 'nightOk')}
                </button>
                <button type="button" class="radio-pill intake-pill ${!boolVal('night_shift_ok', true) ? 'active' : ''}" data-key="night_shift_ok" data-val="false">
                  <span class="radio-dot"></span> ${t(state.lang, 'dayOnly')}
                </button>
              </div>
            </div>
          </div>
        </div>

        <div class="sheet-footer">
          <button class="btn btn-primary btn-block" id="submitIntakeBtn">${t(state.lang, 'confirmFinishBtn')}</button>
        </div>
      </div>
    </div>
  `;
}

function renderTimelineRows(rows, offer) {
  const items = rows.map((r) => {
    const dateLabel = formatPulseDate(r.due_date);
    const statusLabel = r.derivedStatus === 'done' ? 'Done' : r.derivedStatus === 'due_now' ? 'Due now' : 'Upcoming';
    const answerText = r.derivedStatus === 'done'
      ? (r.status_flag === 'needs_help' ? t(state.lang, 'pulseYouAskedBuddy') : t(state.lang, 'pulseYouSaidAllGood'))
      : '';
    return `
      <div class="timeline-item ${r.derivedStatus}" style="cursor:default;">
        <span class="timeline-dot"></span>
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
          <strong>${r.name} · ${dateLabel}</strong>
          <span class="pill ${r.derivedStatus === 'done' ? 'pill-online' : r.derivedStatus === 'due_now' ? 'pill-queued' : 'pill-info'}">${statusLabel}</span>
        </div>
        ${answerText ? `<div class="muted" style="margin-top:4px;">${answerText}</div>` : ''}
      </div>
    `;
  });

  if (offer && offer.first_payday_date) {
    items.push(`
      <div class="timeline-item" style="cursor:default;border-style:dashed;">
        <span class="timeline-dot"></span>
        <strong>Payday · ${formatPulseDate(offer.first_payday_date)}</strong>
      </div>
    `);
  }

  return `<div class="timeline">${items.join('')}</div>`;
}

function renderPulseNoteSection() {
  return `
    <div class="quiet-note-row">
      <span class="muted" style="font-size:0.9rem;">${t(state.lang, 'pulseAddNote')}</span>
      <div style="display:flex;gap:8px;align-items:center;">
        <button type="button" class="icon-btn" id="toggleNoteTextBtn" aria-label="Text note" style="min-width:44px;min-height:44px;">✏️</button>
        <button type="button" class="icon-btn" id="toggleNoteMicBtn" aria-label="Voice note" style="min-width:44px;min-height:44px;${state.isRecordingAudio ? 'border-color:var(--danger);color:var(--danger);' : ''}">${state.isRecordingAudio ? '⏹' : '🎙️'}</button>
      </div>
    </div>
    ${state.pulseShowText ? `
      <div class="field" style="margin-top:10px;margin-bottom:4px;">
        <textarea id="pulseNoteInput" maxlength="300" rows="2" placeholder="${t(state.lang, 'pulseAddNote')}">${state.pulseNoteText || ''}</textarea>
      </div>
    ` : ''}
    ${state.isRecordingAudio ? `<div class="muted" style="margin-top:6px;">Recording (max 60s)... Tap stop when finished.</div>` : ''}
    ${state.pulseAudioDataUrl ? `
      <div style="display:flex;align-items:center;gap:8px;margin-top:8px;flex-wrap:wrap;">
        <audio controls src="${state.pulseAudioDataUrl}" style="height:36px;max-width:220px;"></audio>
        <button type="button" class="btn btn-sm btn-outline" id="deletePulseAudioBtn">Delete</button>
      </div>
    ` : ''}
    <div class="muted" style="font-size:0.78rem;margin-top:6px;">${t(state.lang, 'pulseDeliveryLine')}</div>
  `;
}

function renderPulseView() {
  const w = state.workerData?.worker || state.session?.worker;
  const offer = state.workerData?.offer;
  const pairing = state.workerData?.pairing;
  const model = getPulseTimelineModel(w, state.workerData?.pulses, offer, 'recruit');
  const open = model.openPulse;
  const categories = [
    { key: 'pay', label: '💰 Pay' },
    { key: 'room', label: '🏠 Room' },
    { key: 'food', label: '🍛 Food' },
    { key: 'shift', label: '🕒 Shift' },
    { key: 'treatment', label: '🤝 Respect' },
    { key: 'other', label: '📌 Other' }
  ];

  return `
    <div class="container">
      ${renderInnerHeader(t(state.lang, 'pulseTitle'))}

      ${state.pulseFollowUpTarget ? `
        <div class="card">
          <p style="font-weight:700;margin-top:0;">${t(state.lang, 'pulseRespectQ')}</p>
          <div class="grid-2" style="margin-bottom:8px;">
            <button class="btn btn-neutral" id="respectYesBtn">${t(state.lang, 'pulseRespectYes')}</button>
            <button class="btn btn-neutral" id="respectNoBtn">${t(state.lang, 'pulseRespectNotAlways')}</button>
          </div>
          <button class="btn btn-outline btn-block btn-sm" id="respectSkipBtn">${t(state.lang, 'pulseSkip')}</button>
        </div>
      ` : ''}

      <div class="card">
        ${open && open.milestone === 'payday_minus_3' && offer ? `
          <div class="pay-example-box" style="margin-top:0;">
            <div class="pay-example-row"><span>${t(state.lang, 'earningsLabel')}</span><strong>${LocaleManager.formatCurrency(offer.gross_pay, state.lang)}</strong></div>
            <div class="pay-example-row"><span>${t(state.lang, 'deductionsLabel')}</span><strong>−${LocaleManager.formatCurrency((offer.gross_pay || 0) - (offer.net_pay || 0), state.lang)}</strong></div>
            <div class="pay-example-row" style="color:var(--emerald);"><span>${t(state.lang, 'takeHomeLabel')}</span><strong>${LocaleManager.formatCurrency(offer.net_pay, state.lang)}</strong></div>
          </div>
        ` : ''}
        ${!open ? `
          <p style="font-weight:700;margin:0 0 12px 0;">
            ${t(state.lang, 'pulseAllDonePrefix')}
            ${model.nextUpcoming ? ` ${model.nextUpcoming.name} · ${formatPulseDate(model.nextUpcoming.due_date)}.` : ''}
          </p>
        ` : ''}
        <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:10px;margin-bottom:14px;">
          <div>
            ${open ? `<div class="muted" style="font-size:0.84rem;margin-bottom:4px;">${open.name} · ${formatPulseDate(open.due_date)}</div>` : ''}
            <div style="font-weight:700;font-size:1.1rem;">${open ? t(state.lang, open.qKey) : t(state.lang, 'tilePulseSub')}</div>
          </div>
          <button type="button" class="btn btn-audio btn-sm" data-speak="${open ? t(state.lang, open.qKey) : t(state.lang, 'tilePulseSub')}" data-speak-lang="${state.lang}" aria-label="${t(state.lang, 'listen')}">${speakerIconSvg()}</button>
        </div>

        <div class="grid-2">
          <button class="btn ${state.activePulseAction === 'ok' ? 'btn-selected' : 'btn-neutral'}" id="pulseOkBtn">${t(state.lang, 'everythingOk')}</button>
          <button class="btn ${state.activePulseAction === 'buddy' ? 'btn-selected' : 'btn-neutral'}" id="pulseHelpBtn">${t(state.lang, 'needHelpBtn')}</button>
        </div>

        ${state.pulseTalkOpen ? `
          <div class="banner-amber" style="margin-top:12px;margin-bottom:0;flex-direction:column;align-items:stretch;cursor:default;">
            ${pairing && pairing.buddy_name ? `
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
                <strong>${pairing.buddy_name}</strong>
                <a class="btn btn-primary btn-sm" href="tel:${pairing.buddy_phone || ''}">${t(state.lang, 'callBuddy')}</a>
              </div>
            ` : `<strong>${t(state.lang, 'pulseHrCallSoon')}</strong>`}
            <div class="category-chip-row">
              ${categories.map((c) => `
                <button type="button" class="category-chip ${state.pulseCategory === c.key ? 'active' : ''}" data-pulse-cat="${c.key}">${c.label}</button>
              `).join('')}
            </div>
            <button type="button" class="btn btn-primary btn-block" id="confirmTalkBuddyBtn">${t(state.lang, 'needHelpBtn')}</button>
          </div>
        ` : ''}

        ${renderPulseNoteSection()}
      </div>

      ${renderTimelineRows(model.rows, offer)}
    </div>
  `;
}

function renderBuddyTabView() {
  const assignments = state.workerData?.buddy_assignments || [];
  return `
    <div class="container">
      ${renderInnerHeader(t(state.lang, 'tileMyRecruit'))}
      ${assignments.length === 0 ? `<div class="card"><p class="muted" style="margin:0;">${t(state.lang, 'noRecruits')}</p></div>` : assignments.map((a) => {
        const recruitObj = { id: a.recruit_worker_id, name: a.recruit_name, tenure_start_date: a.assigned_at };
        const recruitModel = getPulseTimelineModel(recruitObj, a.recruit_pulses || [], null, 'recruit');
        const buddyModel = getPulseTimelineModel(recruitObj, a.buddy_pulses || [], null, 'buddy');
        const openBuddyPulse = buddyModel.openPulse;
        const buddyQ = t(state.lang, 'buddyHowDoing').replace('{name}', a.recruit_name || 'your recruit');
        return `
          <div class="card">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px;">
              <div>
                <strong>${a.recruit_name || a.recruit_worker_id}</strong>
                <div class="muted">${a.recruit_language} · ${a.home_district || ''}, ${a.home_state || ''}</div>
              </div>
              <div style="display:flex;gap:8px;">
                <a class="btn btn-primary btn-sm" href="tel:${a.recruit_phone}">${t(state.lang, 'callBuddy')}</a>
                <button class="btn btn-outline btn-sm log-contact-btn" data-pairing="${a.pairing_id}">${t(state.lang, 'logContact')}</button>
              </div>
            </div>

            ${openBuddyPulse ? `
              <div class="banner-emerald" style="margin-bottom:12px;">
                <div style="font-weight:700;margin-bottom:10px;">${openBuddyPulse.name}: ${buddyQ}</div>
                <div class="grid-2">
                  <button type="button" class="btn btn-neutral buddy-pulse-ok-btn" data-recruit="${a.recruit_worker_id}" data-pairing="${a.pairing_id}" data-milestone="${openBuddyPulse.milestone}">${t(state.lang, 'everythingOk')}</button>
                  <button type="button" class="btn btn-neutral buddy-pulse-hr-btn" data-recruit="${a.recruit_worker_id}" data-pairing="${a.pairing_id}" data-milestone="${openBuddyPulse.milestone}">${t(state.lang, 'letHrKnowBtn')}</button>
                </div>
              </div>
            ` : ''}

            ${renderTimelineRows(recruitModel.rows, null)}
          </div>
        `;
      }).join('')}
    </div>
  `;
}

function renderHelpView() {
  return `
    <div class="container">
      ${renderInnerHeader(t(state.lang, 'hrHelpdesk'))}
      <div class="card">
        <div class="field">
          <label for="helpCategory">${t(state.lang, 'askHrCategory')}</label>
          <select id="helpCategory" name="helpCategory">
            <option value="pay">${t(state.lang, 'tileSalary')}</option>
            <option value="room">${t(state.lang, 'livingCard')}</option>
            <option value="mess">Mess</option>
            <option value="shift">${t(state.lang, 'shiftCard')}</option>
            <option value="other">Other</option>
          </select>
        </div>
        <div class="field">
          <label for="helpNote">${t(state.lang, 'askHrMessage')}</label>
          <textarea id="helpNote" name="helpNote" rows="3" placeholder="..."></textarea>
        </div>
        <button class="btn btn-primary btn-block" id="submitHelpBtn">${t(state.lang, 'sendToHr')}</button>
      </div>
    </div>
  `;
}

function renderRecruiterDeskView() {
  return `
    <div class="container">
      <div class="screen-header">
        <h2 style="margin:0;flex:1;">Recruiter Desk</h2>
        ${renderSyncGlobeButton()}
        <button class="avatar-btn" id="avatarMenuBtn" aria-label="Account">R</button>
      </div>
      <div class="card">
        <p class="muted" style="margin-top:0;">Shared desk device: resets on Done, New Candidate, or 3-min idle.</p>
        <div class="field">
          <label for="recPhoneInput">${t(state.lang, 'phoneLabel')}</label>
          <input id="recPhoneInput" name="recPhoneInput" type="tel" maxlength="10" placeholder="9876543210" />
        </div>
        <div class="field">
          <label for="recSiteSelect">Site</label>
          <select id="recSiteSelect" name="recSiteSelect">
            <option value="SITE_MUM_01">SITE_MUM_01 (Mumbai)</option>
            <option value="SITE_BLR_02">SITE_BLR_02 (Bengaluru)</option>
          </select>
        </div>
        <div class="grid-2">
          <button class="btn btn-primary" id="recLoadCandidateBtn">Start Candidate</button>
          <button class="btn btn-outline" id="recDoneBtn">Done</button>
        </div>
      </div>
      ${state.session ? renderGuideView() : ''}
    </div>
  `;
}

function renderHrConsoleView() {
  const hr = state.hrData;
  const metrics = state.metricsData;
  if (!hr) {
    return `<div class="container"><div class="card">Loading Central HR Console... <button class="btn btn-sm btn-primary" id="refreshHrBtn">Load</button></div></div>`;
  }
  return `
    <div class="container">
      <div class="screen-header">
        <h2 style="margin:0;flex:1;">Central HR / Ops Console</h2>
        <button class="btn btn-sm btn-outline" id="runReassignBtn">Run 48h Reassign</button>
        <button class="avatar-btn" id="avatarMenuBtn" aria-label="Account">HR</button>
      </div>

      ${hr.missing_media && hr.missing_media.length > 0 ? `
        <div class="banner-amber" style="cursor:default;">
          <div>
            <div class="banner-amber-title">Sites Missing Real Photos</div>
            <div class="banner-amber-sub">${hr.missing_media.map((m) => `${m.site_name} (${m.site_id})`).join(', ')}</div>
          </div>
        </div>
      ` : ''}

      <div class="card">
        <h3>1. Lock Offer (Unlocks Exact Net Pay & Expected Pay Alert)</h3>
        <div class="grid-2">
          <div class="field">
            <label for="hrWorkerSelect">Worker</label>
            <select id="hrWorkerSelect" name="hrWorkerSelect">
              ${hr.workers.map((w) => `<option value="${w.id}">${w.name || w.phone} (${w.site_id})</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label for="hrExpSelect">Experience Band</label>
            <select id="hrExpSelect" name="hrExpSelect">
              <option value="fresher">Fresher</option>
              <option value="1_3_yrs">1–3 Years</option>
              <option value="3_plus_yrs">3+ Years</option>
            </select>
          </div>
          <div class="field">
            <label for="hrGrossInput">Gross Pay (₹)</label>
            <input id="hrGrossInput" name="hrGrossInput" type="number" value="16500" />
          </div>
          <div class="field">
            <label for="hrNetInput">Net / Expected First Pay (₹)</label>
            <input id="hrNetInput" name="hrNetInput" type="number" value="14200" />
          </div>
        </div>
        <div class="field">
          <label for="hrPaydayInput">First Payday Date</label>
          <input id="hrPaydayInput" name="hrPaydayInput" type="date" value="${new Date(Date.now() + 20 * 86400000).toISOString().slice(0, 10)}" />
        </div>
        <button class="btn btn-primary" id="hrLockOfferBtn">Lock Offer</button>
      </div>

      <div class="card">
        <h3>2. Open Help Requests</h3>
        ${hr.help_requests.length === 0 ? '<p class="muted">No help requests.</p>' : `
          <table>
            <tr><th>Worker</th><th>Site</th><th>Category</th><th>Status</th><th>Action</th></tr>
            ${hr.help_requests.map((r) => `
              <tr>
                <td>${r.worker_name || r.worker_id}</td>
                <td>${r.site_id}</td>
                <td>${r.category}</td>
                <td>${r.status}</td>
                <td>${r.status === 'open' ? `<button class="btn btn-sm btn-primary resolve-hr-btn" data-req="${r.request_id}">Resolve</button>` : 'Done'}</td>
              </tr>
            `).join('')}
          </table>
        `}
      </div>

      <div class="card">
        <h3>3. Buddy Pool & Pairings</h3>
        <table>
          <tr><th>Recruit</th><th>Buddy</th><th>Site</th><th>Status</th><th>Reassigns</th></tr>
          ${hr.pairings.map((p) => `
            <tr>
              <td>${p.recruit_name || p.recruit_worker_id}</td>
              <td>${p.buddy_name || 'Unmatched'}</td>
              <td>${p.site_id}</td>
              <td>${p.status}</td>
              <td>${p.reassignment_count}</td>
            </tr>
          `).join('')}
        </table>
      </div>

      <div class="card">
        <h3>4. Statutory Config & Anonymized Metrics</h3>
        <pre style="background:var(--bg);border:1px solid var(--border);padding:10px;border-radius:10px;overflow:auto;font-size:0.78rem;color:var(--emerald);">${JSON.stringify({ statutory_config: hr.statutory_config, respect_stats: hr.respect_stats, funnel: metrics?.funnel || [] }, null, 2)}</pre>
      </div>
    </div>
  `;
}

// Rule 3: Centered First-Run Language Popup over blurred/dimmed background (exact 6 rows, no duplicate names, no emojis)
function renderLanguagePopup() {
  if (!state.showLangPicker) return '';
  return `
    <div class="lang-popup-backdrop" id="langModalBackdrop">
      <div class="lang-popup-card" role="dialog" aria-modal="true" aria-label="${t(state.lang, 'chooseLanguage')}">
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px;">
          <h2 style="margin:0;font-size:1.15rem;">${t(state.lang, 'chooseLanguage')}</h2>
          <button class="btn btn-audio btn-sm" data-speak="${t(state.lang, 'chooseLanguage')}" data-speak-lang="${state.lang}" aria-label="${t(state.lang, 'listen')}">${speakerIconSvg()}</button>
        </div>
        ${POPUP_LANGUAGES.map((loc) => `
          <div class="lang-card ${state.lang === loc.tag ? 'selected' : ''}" data-lang="${loc.tag}">
            <span style="font-weight:700;">${loc.label}</span>
            <span>${state.lang === loc.tag ? '✓' : ''}</span>
          </div>
        `).join('')}
      </div>
    </div>
  `;
}

// Account Menu: Account holder's name + red "Sign out" on top row, "Select Language" below, plain text, no HR Helpdesk row.
function renderAvatarMenuSheet() {
  if (!state.showAvatarMenu) return '';
  const offline = offlineStore.isAirplaneMode();
  const w = state.workerData?.worker || state.session?.worker;
  const holderName = w?.name || w?.phone || t(state.lang, 'accountTitle');
  return `
    <div class="modal-backdrop" id="avatarBackdrop">
      <div class="modal-sheet auto-height">
        <div class="sheet-top">
          <div class="sheet-handle"></div>
          <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:4px;">
            <h2 style="margin:0;word-break:break-word;">${holderName}</h2>
            <div style="display:flex;align-items:center;gap:8px;">
              ${state.session ? `<button class="signout-link" id="logoutBtn">${t(state.lang, 'logout')}</button>` : ''}
              <button class="icon-btn" id="closeAvatarMenuBtn" aria-label="Close">✕</button>
            </div>
          </div>
        </div>
        <div class="sheet-scroll" style="display:flex;flex-direction:column;gap:10px;">
          <button class="menu-row" id="menuLangBtn">${t(state.lang, 'menuSelectLang')}</button>
          ${state.showDebugMenu ? `
            <button class="menu-row" id="toggleOfflineBtn">${offline ? 'Turn Offline Mode OFF (Debug)' : 'Test Offline Mode (Debug)'}</button>
            <div class="card" style="margin-bottom:0;">
              <label for="debugTestDateInput" class="muted">Test Date Override (YYYY-MM-DD)</label>
              <input id="debugTestDateInput" type="date" value="${offlineStore.getTodayDate()}" style="width:100%;min-height:44px;margin-top:6px;" />
            </div>
            <div class="card" style="margin-bottom:0;">
              <label for="debugRoleSelect" class="muted">Debug Role Switcher</label>
              <select id="debugRoleSelect" name="debugRoleSelect" style="width:100%;min-height:44px;margin-top:6px;">
                <option value="worker" ${state.mode === 'worker' ? 'selected' : ''}>Worker</option>
                <option value="buddy" ${state.mode === 'buddy' ? 'selected' : ''}>Buddy</option>
                <option value="recruiter" ${state.mode === 'recruiter' ? 'selected' : ''}>Recruiter</option>
                <option value="hr" ${state.mode === 'hr' ? 'selected' : ''}>Central HR</option>
              </select>
            </div>
          ` : ''}
        </div>
      </div>
    </div>
  `;
}

const COACH_STEPS = [
  { sel: '[data-tile-key="onboarding"]', key: 'coachOnboarding' },
  { sel: '[data-coach="speaker"]', key: 'coachSpeaker' },
  { sel: '[data-coach="buddy"]', key: 'coachBuddy' },
  { sel: '[data-tile-key="pulse"]', key: 'coachPulse' },
  { sel: '[data-coach="sync"]', key: 'coachSync' }
];

function coachStorageKey() {
  const id = state.workerData?.worker?.id || state.session?.worker?.id || 'device';
  return `wp_home_coach_${id}`;
}

function coachIsPending() {
  try { return localStorage.getItem(coachStorageKey()) === 'pending'; } catch { return false; }
}

function shouldShowCoach() {
  return Boolean(state.session)
    && state.mode === 'worker'
    && state.tab === 'home'
    && coachIsPending();
}

function markCoachPending(workerId) {
  try { localStorage.setItem(`wp_home_coach_${workerId}`, 'pending'); } catch { /* ignore */ }
  state.coachStep = 0;
}

function finishCoach() {
  try { localStorage.setItem(coachStorageKey(), 'done'); } catch { /* ignore */ }
  state.coachStep = 0;
  render();
}

function renderCoachOverlay() {
  if (!shouldShowCoach()) return '';
  const step = COACH_STEPS[state.coachStep] || COACH_STEPS[0];
  const last = state.coachStep >= COACH_STEPS.length - 1;
  return `
    <div class="coach-layer" id="coachLayer">
      <div class="coach-spot" id="coachSpot"></div>
      <div class="coach-card" id="coachCard" role="dialog" aria-live="polite">
        <p>${t(state.lang, step.key)}</p>
        <div class="coach-actions">
          <button type="button" class="btn btn-outline btn-sm" id="coachSkipBtn">${t(state.lang, 'coachSkip')}</button>
          <button type="button" class="btn btn-primary btn-sm" id="coachNextBtn">${last ? t(state.lang, 'coachDone') : t(state.lang, 'coachNext')}</button>
        </div>
      </div>
    </div>
  `;
}

function positionCoach() {
  if (!shouldShowCoach()) return;
  let i = state.coachStep || 0;
  while (i < COACH_STEPS.length && !document.querySelector(COACH_STEPS[i].sel)) i += 1;
  if (i >= COACH_STEPS.length) {
    finishCoach();
    return;
  }
  if (i !== state.coachStep) {
    state.coachStep = i;
    render();
    return;
  }
  const el = document.querySelector(COACH_STEPS[i].sel);
  el.scrollIntoView({ block: 'center', behavior: 'auto' });
  const spot = document.getElementById('coachSpot');
  const card = document.getElementById('coachCard');
  if (!el || !spot || !card) return;
  const r = el.getBoundingClientRect();
  const pad = 6;
  spot.style.top = `${Math.max(0, r.top - pad)}px`;
  spot.style.left = `${Math.max(0, r.left - pad)}px`;
  spot.style.width = `${r.width + pad * 2}px`;
  spot.style.height = `${r.height + pad * 2}px`;
  const cardHeight = card.offsetHeight || 140;
  let top = r.bottom + 12;
  if (top + cardHeight > window.innerHeight - 8) top = Math.max(8, r.top - cardHeight - 12);
  card.style.top = `${top}px`;
}

function render() {
  const root = document.getElementById('app');
  let body = '';

  if (state.session && !offlineStore.isProvisioned() && offlineStore.isAirplaneMode() && state.guides.length === 0) {
    body = renderUnprovisionedSetupView();
  } else if (state.mode === 'hr') {
    body = renderHrConsoleView();
  } else if (state.mode === 'recruiter') {
    body = renderRecruiterDeskView();
  } else if (!state.session) {
    body = renderAuthView();
  } else if (state.mode === 'buddy' && state.tab === 'buddy') {
    body = renderBuddyTabView();
  } else if (state.tab === 'alerts') {
    body = renderAlertsView();
  } else if (state.tab === 'guide') {
    body = renderGuideView();
  } else if (state.tab === 'pulse') {
    body = renderPulseView();
  } else if (state.tab === 'help') {
    body = renderHelpView();
  } else {
    body = renderHomeView();
  }

  root.innerHTML = `
    <div class="app-shell ${state.mode === 'hr' ? 'wide-hr' : ''}">
      ${state.errorMsg ? `<div class="container" style="padding-bottom:0;"><div class="alert-error">${state.errorMsg}</div></div>` : ''}
      ${state.statusMsg ? `<div class="container" style="padding-bottom:0;"><div class="alert-success">${state.statusMsg}</div></div>` : ''}
      ${body}
      ${renderGuideDetailSheet()}
      ${renderIntakeBottomSheet()}
      ${renderLanguagePopup()}
      ${renderAvatarMenuSheet()}
      ${renderCoachOverlay()}
      ${state.toastMsg ? `<div class="toast">${state.toastMsg}</div>` : ''}
    </div>
  `;
  attachEvents();
  positionCoach();
}

function attachEvents() {
  document.getElementById('coachSkipBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    finishCoach();
  });
  document.getElementById('coachNextBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (state.coachStep >= COACH_STEPS.length - 1) finishCoach();
    else {
      state.coachStep += 1;
      render();
    }
  });
  document.getElementById('coachLayer')?.addEventListener('click', (e) => {
    e.stopPropagation();
  });

  state.errorMsg = '';
  state.statusMsg = '';

  // Avatar tap + long-press (debug offline/role switcher behind long-press >= 550ms)
  const avatarBtn = document.getElementById('avatarMenuBtn');
  if (avatarBtn) {
    let pressTimer = null;
    let longPressed = false;
    avatarBtn.addEventListener('pointerdown', () => {
      longPressed = false;
      pressTimer = setTimeout(() => {
        longPressed = true;
        state.showDebugMenu = true;
        state.showAvatarMenu = true;
        render();
      }, 550);
    });
    avatarBtn.addEventListener('pointerup', () => clearTimeout(pressTimer));
    avatarBtn.addEventListener('pointerleave', () => clearTimeout(pressTimer));
    avatarBtn.addEventListener('click', () => {
      if (!longPressed) {
        state.showAvatarMenu = true;
        render();
      }
    });
  }

  document.getElementById('closeAvatarMenuBtn')?.addEventListener('click', () => { state.showAvatarMenu = false; render(); });
  document.getElementById('avatarBackdrop')?.addEventListener('click', (e) => {
    if (e.target.id === 'avatarBackdrop') { state.showAvatarMenu = false; render(); }
  });
  document.getElementById('menuLangBtn')?.addEventListener('click', () => {
    state.showAvatarMenu = false;
    state.showLangPicker = true;
    render();
  });
  document.getElementById('debugTestDateInput')?.addEventListener('change', async (e) => {
    offlineStore.setTestToday(e.target.value);
    await refreshWorkerData();
    render();
  });
  document.getElementById('debugRoleSelect')?.addEventListener('change', async (e) => {
    state.mode = e.target.value;
    state.showAvatarMenu = false;
    if (state.mode === 'hr') await loadHrData();
    if (state.mode === 'buddy') state.tab = 'buddy';
    else state.tab = 'home';
    resetRecruiterIdleTimer();
    render();
  });

  document.getElementById('toggleOfflineBtn')?.addEventListener('click', async () => {
    const next = !offlineStore.isAirplaneMode();
    offlineStore.setAirplaneMode(next);
    state.showAvatarMenu = false;
    if (!next) {
      await provisionDevice();
    }
    render();
  });

  document.getElementById('retryProvisionBtn')?.addEventListener('click', async () => {
    await provisionDevice();
    render();
  });

  // Sync Globe tap shows short note only ("All saved", "Syncing", "No internet, your work is saved")
  document.getElementById('syncGlobeBtn')?.addEventListener('click', () => {
    showBriefSyncNote();
    render();
  });

  document.getElementById('logoutBtn')?.addEventListener('click', () => endCandidateSession('Logout'));

  document.getElementById('langModalBackdrop')?.addEventListener('click', (e) => {
    if (e.target.id === 'langModalBackdrop') {
      state.showLangPicker = false;
      render();
    }
  });

  document.querySelectorAll('.lang-card').forEach((el) => {
    el.addEventListener('click', () => {
      setLanguage(el.dataset.lang);
      state.showLangPicker = false;
      render();
    });
  });

  document.querySelectorAll('[data-speak]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      playAudioGuide(btn.dataset.speak, btn.dataset.speakLang || state.lang);
    });
  });

  document.querySelectorAll('[data-nav]').forEach((el) => {
    el.addEventListener('click', () => {
      state.tab = el.dataset.nav;
      if (state.tab === 'guide') logEvent('guide_viewed');
      render();
    });
  });

  // Entry screen actions: Language, New Registration (Path A), Log In inline expand (Path B)
  document.getElementById('entryLangBtn')?.addEventListener('click', () => {
    state.showLangPicker = true;
    render();
  });

  document.getElementById('newRegBtn')?.addEventListener('click', () => {
    state.activeEntryAction = 'new_reg';
    const tmpId = `tmp_${Date.now().toString(36)}`;
    state.session = {
      token: null,
      isNewRegistration: true,
      worker: {
        id: tmpId,
        name: '',
        phone: '',
        site_id: 'SITE_MUM_01',
        preferred_language: state.lang,
        onboarding_status: 'pre_offer',
        user_role: 'worker'
      }
    };
    state.workerData = {
      worker: { ...state.session.worker },
      offer: null,
      acknowledgements: [],
      pairing: null,
      pulses: [],
      buddy_assignments: [],
      alerts: []
    };
    state.mode = 'worker';
    state.tab = 'guide'; // Path A: immediately enter guided onboarding flow
    render();
  });

  document.getElementById('toggleLoginBtn')?.addEventListener('click', () => {
    state.loginExpanded = !state.loginExpanded;
    state.activeEntryAction = state.loginExpanded ? 'login' : null;
    state.activeLoginMethod = null;
    state.authStep = 'phone';
    render();
  });

  // Auth events
  document.getElementById('reqOtpBtn')?.addEventListener('click', async () => {
    const phone = document.getElementById('authPhoneInput').value.trim();
    state.authPhone = phone;
    state.activeLoginMethod = 'otp';
    if (offlineStore.isAirplaneMode()) {
      state.errorMsg = t(state.lang, 'otpRequiresNetwork');
      return render();
    }
    try {
      const res = await apiFetch('/api/auth/request-otp', { method: 'POST', body: JSON.stringify({ phone }) });
      if (!res.ok) { state.errorMsg = res.error; return render(); }
      state.authStep = 'otp';
      state.statusMsg = `OTP sent (Demo OTP: ${res.dev_otp})`;
    } catch {
      state.errorMsg = t(state.lang, 'otpRequiresNetwork');
    }
    render();
  });

  document.getElementById('goPinLoginBtn')?.addEventListener('click', () => {
    state.authPhone = document.getElementById('authPhoneInput').value.trim();
    state.activeLoginMethod = 'pin';
    state.authStep = 'pin_login';
    render();
  });

  document.getElementById('verifyOtpBtn')?.addEventListener('click', async () => {
    const otp = document.getElementById('authOtpInput').value.trim();
    const res = await apiFetch('/api/auth/verify-otp', {
      method: 'POST',
      body: JSON.stringify({ phone: state.authPhone, otp, device_id: 'web_client' })
    });
    if (!res.ok) { state.errorMsg = res.error; return render(); }
    state.session = { token: res.token, worker: res.worker };
    state.mode = res.worker.user_role || 'worker';
    offlineStore.saveSession(state.session);
    if (!res.has_pin) {
      state.authStep = 'pin_create';
      render();
    } else {
      await provisionDevice({ routeAfterLogin: true });
      render();
    }
  });

  document.getElementById('savePinBtn')?.addEventListener('click', async () => {
    const pin = document.getElementById('newPinInput').value.trim();
    const res = await apiFetch('/api/auth/set-pin', {
      method: 'POST',
      body: JSON.stringify({ worker_id: state.session.worker.id, pin })
    });
    if (!res.ok) { state.errorMsg = res.error; return render(); }
    offlineStore.saveOfflineAccount(state.session.worker.phone, pin, state.session.worker, state.session.token);
    await provisionDevice({ routeAfterLogin: true });
    render();
  });

  document.getElementById('doPinLoginBtn')?.addEventListener('click', async () => {
    const phone = document.getElementById('pinPhoneInput').value.trim();
    const pin = document.getElementById('pinLoginInput').value.trim();

    const finishOfflineLogin = async () => {
      const offRes = offlineStore.verifyOfflinePin(phone, pin);
      if (!offRes.ok) {
        state.errorMsg = offRes.error;
        return render();
      }
      state.session = { token: offRes.token, worker: offRes.worker };
      state.mode = offRes.worker.user_role || 'worker';
      offlineStore.saveSession(state.session);
      offlineStore.setProvisioned(true);
      await refreshWorkerData();
      state.tab = offRes.worker.onboarding_status === 'pre_offer' ? 'guide' : 'home';
      return render();
    };

    if (offlineStore.isAirplaneMode()) {
      return finishOfflineLogin();
    }
    try {
      const res = await apiFetch('/api/auth/login-pin', {
        method: 'POST',
        body: JSON.stringify({ phone, pin, device_id: 'web_client' })
      });
      if (!res.ok) { state.errorMsg = res.error; return render(); }
      state.session = { token: res.token, worker: res.worker };
      state.mode = res.worker.user_role || 'worker';
      offlineStore.saveSession(state.session);
      offlineStore.saveOfflineAccount(phone, pin, res.worker, res.token);
      await provisionDevice({ routeAfterLogin: true });
      render();
    } catch {
      // Network unreachable even if navigator.onLine is true: fall back to offline PIN verification
      return finishOfflineLogin();
    }
  });

  // Guide Grid/List Toggle & Card/Accordion Handlers
  document.getElementById('toggleGuideViewBtn')?.addEventListener('click', () => {
    state.guideViewMode = state.guideViewMode === 'grid' ? 'list' : 'grid';
    offlineStore.setGuideViewMode(state.guideViewMode);
    render();
  });
  document.querySelectorAll('[data-guide-card]').forEach((el) => {
    el.addEventListener('click', () => {
      state.activeGuideSheetKey = el.dataset.guideCard;
      render();
    });
  });
  document.querySelectorAll('[data-accordion-key]').forEach((el) => {
    el.addEventListener('click', () => {
      const k = el.dataset.accordionKey;
      state.openAccordionKey = state.openAccordionKey === k ? null : k;
      render();
    });
  });
  document.getElementById('closeGuideSheetBtn')?.addEventListener('click', () => { state.activeGuideSheetKey = null; render(); });
  document.getElementById('guideSheetBackdrop')?.addEventListener('click', (e) => {
    if (e.target.id === 'guideSheetBackdrop') { state.activeGuideSheetKey = null; render(); }
  });
  document.querySelectorAll('[data-timeline-idx]').forEach((el) => {
    el.addEventListener('click', () => {
      const idx = Number(el.dataset.timelineIdx);
      state.expandedTimelineIdx = state.expandedTimelineIdx === idx ? null : idx;
      render();
    });
  });

  // Clicking "I understand the site conditions" immediately marks ack & opens Complete Onboarding sheet (no forced audio popup)
  document.getElementById('understandToggleBar')?.addEventListener('click', async () => {
    const guide = getActiveGuide();
    const wid = state.workerData?.worker?.id || state.session.worker.id;
    if (!hasPassedTeachBack()) {
      const ackPayload = {
        worker_id: wid,
        phone: state.workerData?.worker?.phone || offlineStore.getDraft(wid)?.phone || '',
        site_id: guide?.site_id || 'SITE_MUM_01',
        guide_version: guide?.version || 1,
        language: state.lang,
        audio_completed: Boolean(state.audioPlayed),
        teach_back_passed: true,
        timestamp: new Date().toISOString()
      };
      offlineStore.saveLocalAck(ackPayload);
      if (!String(wid).startsWith('tmp_')) {
        offlineStore.enqueue('acknowledgement', ackPayload, wid);
        logEvent('teach_back_passed', { guide_version: ackPayload.guide_version });
        await runBackgroundSync();
      }
    }
    state.intakeSheetExpanded = false;
    state.showIntakeSheet = true;
    render();
  });

  document.getElementById('openIntakeSheetBtn')?.addEventListener('click', () => {
    state.intakeSheetExpanded = false;
    state.showIntakeSheet = true;
    render();
  });
  document.getElementById('closeIntakeSheetBtn')?.addEventListener('click', () => {
    state.showIntakeSheet = false;
    state.intakeSheetExpanded = false;
    render();
  });
  document.getElementById('intakeSheetBackdrop')?.addEventListener('click', (e) => {
    if (e.target.id === 'intakeSheetBackdrop') {
      state.showIntakeSheet = false;
      state.intakeSheetExpanded = false;
      render();
    }
  });

  // Scroll up expands Complete Onboarding sheet to full screen; drag up expands, drag down >100px closes
  const intakeScroll = document.getElementById('intakeSheetScroll');
  if (intakeScroll) {
    intakeScroll.addEventListener('scroll', () => {
      if (intakeScroll.scrollTop > 10 && !state.intakeSheetExpanded) {
        state.intakeSheetExpanded = true;
        document.getElementById('intakeSheetEl')?.classList.add('expanded');
      }
    });
  }
  const intakeTop = document.getElementById('intakeSheetTop');
  if (intakeTop) {
    let startY = 0;
    intakeTop.addEventListener('pointerdown', (e) => { startY = e.clientY; });
    intakeTop.addEventListener('pointerup', (e) => {
      const dy = e.clientY - startY;
      if (dy < -30) {
        state.intakeSheetExpanded = true;
        render();
      } else if (dy > 100) {
        state.showIntakeSheet = false;
        state.intakeSheetExpanded = false;
        render();
      }
    });
  }

  document.getElementById('playPayAudioBtn')?.addEventListener('click', () => {
    const speakPay = `${t(state.lang, 'payExampleHeading')}. ${t(state.lang, 'payExampleEarnings')}. ${t(state.lang, 'payExampleCuts')}. ${t(state.lang, 'payExampleTakeHome')}. ${t(state.lang, 'payExampleDisclaimer')}`;
    playAudioGuide(speakPay, state.lang, () => {
      state.audioPlayed = true;
      render();
    });
  });

  // Intake draft autosave & radio-pill toggles
  document.querySelectorAll('.intake-field').forEach((el) => {
    el.addEventListener('change', () => {
      const wid = state.workerData?.worker?.id || state.session.worker.id;
      const draft = offlineStore.getDraft(wid) || {};
      draft[el.dataset.key] = el.value;
      if (el.dataset.key === 'home_state') {
        const list = INDIAN_STATES[el.value] || ['Siwan'];
        draft.home_district = list[0];
      }
      offlineStore.saveDraft(wid, draft);
      if (el.dataset.key === 'home_state') render();
    });
    el.addEventListener('input', () => {
      const wid = state.workerData?.worker?.id || state.session.worker.id;
      const draft = offlineStore.getDraft(wid) || {};
      draft[el.dataset.key] = el.value;
      offlineStore.saveDraft(wid, draft);
    });
  });

  document.querySelectorAll('.intake-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      const wid = state.workerData?.worker?.id || state.session.worker.id;
      const draft = offlineStore.getDraft(wid) || {};
      const raw = btn.dataset.val;
      draft[btn.dataset.key] = raw === 'true' ? true : raw === 'false' ? false : raw;
      offlineStore.saveDraft(wid, draft);
      render();
    });
  });

  document.getElementById('submitIntakeBtn')?.addEventListener('click', async () => {
    const wid = state.workerData?.worker?.id || state.session.worker.id;
    const draft = offlineStore.getDraft(wid) || {};
    const phone = String(draft.phone || state.workerData?.worker?.phone || '').trim();
    if (!/^\d{10}$/.test(phone)) {
      state.errorMsg = t(state.lang, 'phoneLabel');
      return render();
    }
    const payload = { worker_id: wid, phone, preferred_language: state.lang, ...draft };
    // If Path A started with tmp_ worker_id, ensure acknowledgement is also queued with phone
    if (String(wid).startsWith('tmp_')) {
      const localAcks = offlineStore.getLocalAcks(wid);
      for (const a of localAcks) {
        offlineStore.enqueue('acknowledgement', { ...a, phone }, wid);
      }
    }
    offlineStore.enqueue('intake', payload, wid);
    logEvent('intake_submitted');
    state.workerData.worker.onboarding_status = 'intake_submitted';
    state.workerData.worker.phone = phone;
    if (draft.name) state.workerData.worker.name = draft.name;
    state.showIntakeSheet = false;
    await runBackgroundSync();
    await refreshWorkerData();

    // Path A completion message + pending buddy notice + transition into personalized Home
    const pairing = state.workerData?.pairing;
    const isPendingBuddy = !pairing || pairing.status === 'pending_match';
    state.tab = 'home';
    const landedId = state.workerData?.worker?.id || wid;
    markCoachPending(landedId);
    state.statusMsg = isPendingBuddy
      ? `${t(state.lang, 'onboardingCompleteMsg')} ${t(state.lang, 'buddyPendingMsg')}`
      : t(state.lang, 'onboardingCompleteMsg');
    render();
  });

  // Pulse check-ins, optional note (text + 60s mono mic), category chips & skippable respect follow-up
  document.getElementById('toggleNoteTextBtn')?.addEventListener('click', () => {
    state.pulseShowText = !state.pulseShowText;
    render();
  });
  document.getElementById('pulseNoteInput')?.addEventListener('input', (e) => {
    state.pulseNoteText = e.target.value.slice(0, 300);
  });
  document.getElementById('deletePulseAudioBtn')?.addEventListener('click', () => {
    state.pulseAudioDataUrl = null;
    state.pulseAudioSeconds = 0;
    render();
  });

  document.getElementById('toggleNoteMicBtn')?.addEventListener('click', async () => {
    if (state.isRecordingAudio && window.__wpRecorder) {
      window.__wpRecorder.stop();
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true }
      });
      const opts = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? { mimeType: 'audio/webm;codecs=opus', audioBitsPerSecond: 16000 }
        : { audioBitsPerSecond: 16000 };
      const recorder = new MediaRecorder(stream, opts);
      const chunks = [];
      const startedAt = Date.now();
      recorder.ondataavailable = (ev) => { if (ev.data.size > 0) chunks.push(ev.data); };
      recorder.onstop = () => {
        stream.getTracks().forEach((tr) => tr.stop());
        state.isRecordingAudio = false;
        state.pulseAudioSeconds = Math.min(60, Math.max(1, Math.round((Date.now() - startedAt) / 1000)));
        const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
        const reader = new FileReader();
        reader.onloadend = () => {
          state.pulseAudioDataUrl = reader.result;
          render();
        };
        reader.readAsDataURL(blob);
      };
      window.__wpRecorder = recorder;
      state.isRecordingAudio = true;
      recorder.start();
      setTimeout(() => {
        if (state.isRecordingAudio && recorder.state === 'recording') recorder.stop();
      }, 60000);
      render();
    } catch {
      state.pulseShowText = true;
      state.errorMsg = 'Microphone unavailable. You can type a text note instead.';
      render();
    }
  });

  document.querySelectorAll('[data-pulse-cat]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.pulseCategory = state.pulseCategory === btn.dataset.pulseCat ? null : btn.dataset.pulseCat;
      render();
    });
  });

  const submitRecruitPulse = async (statusFlag) => {
    const w = state.workerData?.worker || state.session?.worker;
    const model = getPulseTimelineModel(w, state.workerData?.pulses, state.workerData?.offer, 'recruit');
    const open = model.openPulse;
    const pairing = state.workerData?.pairing;
    const deliveredTo = statusFlag === 'needs_help' && pairing?.buddy_worker_id ? 'buddy_and_hr' : 'hr_only';
    const noteText = (state.pulseNoteText || '').trim().slice(0, 300) || null;

    if (!open) {
      const label = statusFlag === 'ok' ? t(state.lang, 'everythingOk') : t(state.lang, 'needHelpBtn');
      const voiceBit = state.pulseAudioSeconds ? `Voice note (${state.pulseAudioSeconds}s)` : '';
      const note = [label, noteText, voiceBit].filter(Boolean).join('. ');
      offlineStore.enqueue('help_request', {
        worker_id: w.id,
        category: statusFlag === 'needs_help' ? (state.pulseCategory || 'other') : 'feedback',
        note
      }, w.id);
      state.pulseTalkOpen = false;
      state.pulseShowText = false;
      state.pulseNoteText = '';
      state.pulseAudioDataUrl = null;
      state.pulseAudioSeconds = 0;
      state.pulseCategory = null;
      state.activePulseAction = null;
      await runBackgroundSync();
      await refreshWorkerData();
      render();
      return;
    }

    const payload = {
      worker_id: w.id,
      pairing_id: pairing?.pairing_id || null,
      author_role: 'recruit',
      milestone: open.milestone,
      status_flag: statusFlag,
      issue_category: statusFlag === 'needs_help' ? (state.pulseCategory || 'other') : null,
      note_text: noteText,
      audio_ref: state.pulseAudioDataUrl || null,
      audio_seconds: state.pulseAudioSeconds || null,
      delivered_to: deliveredTo
    };

    const queued = offlineStore.enqueue('pulse', payload, w.id);
    if (noteText || state.pulseAudioDataUrl) {
      localStorage.setItem(`wp_pulse_media_${queued.idempotency_key}`, JSON.stringify({ noteText, hasAudio: Boolean(state.pulseAudioDataUrl) }));
    }
    offlineStore.saveLocalPulse({ ...payload, due_date: open.due_date, opens_at: open.opens_at, submitted_at: new Date().toISOString() });

    state.pulseTalkOpen = false;
    state.pulseShowText = false;
    state.pulseNoteText = '';
    state.pulseAudioDataUrl = null;
    state.pulseAudioSeconds = 0;
    state.pulseCategory = null;
    state.activePulseAction = null;
    state.pulseFollowUpTarget = { worker_id: w.id, author_role: 'recruit', milestone: open.milestone };

    await runBackgroundSync();
    await refreshWorkerData();
    render();
  };

  document.getElementById('pulseOkBtn')?.addEventListener('click', () => {
    state.activePulseAction = 'ok';
    submitRecruitPulse('ok');
  });
  document.getElementById('pulseHelpBtn')?.addEventListener('click', () => {
    state.activePulseAction = 'buddy';
    state.pulseTalkOpen = !state.pulseTalkOpen;
    render();
  });
  document.getElementById('confirmTalkBuddyBtn')?.addEventListener('click', () => {
    submitRecruitPulse('needs_help');
  });

  const submitRespectFollowUp = async (okVal) => {
    if (okVal !== null && state.pulseFollowUpTarget) {
      offlineStore.enqueue('pulse_respect', { ...state.pulseFollowUpTarget, treatment_respect_ok: okVal }, state.pulseFollowUpTarget.worker_id);
      await runBackgroundSync();
    }
    state.pulseFollowUpTarget = null;
    render();
  };
  document.getElementById('respectYesBtn')?.addEventListener('click', () => submitRespectFollowUp(true));
  document.getElementById('respectNoBtn')?.addEventListener('click', () => submitRespectFollowUp(false));
  document.getElementById('respectSkipBtn')?.addEventListener('click', () => submitRespectFollowUp(null));

  // Buddy separate check-in buttons
  const submitBuddyPulse = async (btn, statusFlag) => {
    const recruitId = btn.dataset.recruit;
    const pairingId = btn.dataset.pairing;
    const milestone = btn.dataset.milestone;
    const payload = {
      worker_id: recruitId,
      pairing_id: pairingId,
      author_role: 'buddy',
      milestone,
      status_flag: statusFlag,
      delivered_to: 'hr_only'
    };
    offlineStore.saveLocalPulse({ ...payload, due_date: offlineStore.getTodayDate(), submitted_at: new Date().toISOString() });
    offlineStore.enqueue('pulse', payload, recruitId);
    await runBackgroundSync();
    await refreshWorkerData();
    render();
  };
  document.querySelectorAll('.buddy-pulse-ok-btn').forEach((btn) => {
    btn.addEventListener('click', () => submitBuddyPulse(btn, 'ok'));
  });
  document.querySelectorAll('.buddy-pulse-hr-btn').forEach((btn) => {
    btn.addEventListener('click', () => submitBuddyPulse(btn, 'needs_help'));
  });

  // Buddy contact log
  document.querySelectorAll('.log-contact-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const wid = state.session.worker.id;
      offlineStore.enqueue('buddy_contact', { pairing_id: btn.dataset.pairing }, wid);
      await runBackgroundSync();
      await refreshWorkerData();
      render();
    });
  });

  // Help request
  document.getElementById('submitHelpBtn')?.addEventListener('click', async () => {
    const wid = state.session.worker.id;
    offlineStore.enqueue('help_request', {
      worker_id: wid,
      category: document.getElementById('helpCategory').value,
      note: document.getElementById('helpNote').value
    }, wid);
    await runBackgroundSync();
    render();
  });

  // Recruiter mode
  document.getElementById('recLoadCandidateBtn')?.addEventListener('click', async () => {
    const phone = document.getElementById('recPhoneInput').value.trim();
    const site_id = document.getElementById('recSiteSelect').value;
    const res = await apiFetch('/api/recruiter/candidate', {
      method: 'POST',
      body: JSON.stringify({ phone, site_id, preferred_language: state.lang })
    });
    if (!res.ok) { state.errorMsg = res.error; return render(); }
    state.session = { token: 'recruiter-assisted', worker: res.worker };
    await refreshWorkerData();
    resetRecruiterIdleTimer();
    render();
  });
  document.getElementById('recDoneBtn')?.addEventListener('click', () => endCandidateSession('Done'));

  // HR Console
  document.getElementById('refreshHrBtn')?.addEventListener('click', async () => { await loadHrData(); render(); });
  document.getElementById('hrLockOfferBtn')?.addEventListener('click', async () => {
    const netVal = Number(document.getElementById('hrNetInput').value);
    const res = await apiFetch('/api/hr/lock-offer', {
      method: 'POST',
      body: JSON.stringify({
        worker_id: document.getElementById('hrWorkerSelect').value,
        experience_band: document.getElementById('hrExpSelect').value,
        gross_pay: Number(document.getElementById('hrGrossInput').value),
        allowances: [{ label: 'Allowances', amount: 1500 }],
        net_pay: netVal,
        expected_first_pay: netVal,
        deduction_breakdown: [
          { label: 'Employee PF', amount: 1800 },
          { label: 'Employee ESIC', amount: 124 },
          { label: 'Food (mess)', amount: 2200 }
        ],
        first_payday_date: document.getElementById('hrPaydayInput').value
      })
    });
    if (res.ok) {
      state.statusMsg = 'Offer locked & payday pulses scheduled!';
      await loadHrData();
      render();
    }
  });

  document.querySelectorAll('.resolve-hr-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await apiFetch('/api/hr/help-request/resolve', {
        method: 'POST',
        body: JSON.stringify({ request_id: btn.dataset.req, status: 'resolved', resolution_note: 'Resolved by Central HR' })
      });
      await loadHrData();
      render();
    });
  });

  document.getElementById('runReassignBtn')?.addEventListener('click', async () => {
    const res = await apiFetch('/api/jobs/reassign-buddies', { method: 'POST' });
    state.statusMsg = `Reassignment job ran: ${res.reassigned?.length || 0} pairings reassigned.`;
    await loadHrData();
    render();
  });
}

// Android back / Escape dismissal for Complete Onboarding sheet without losing draft
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && state.showIntakeSheet) {
    state.showIntakeSheet = false;
    render();
  }
});
window.addEventListener('popstate', () => {
  if (state.showIntakeSheet) {
    state.showIntakeSheet = false;
    render();
  }
});

// Automatic background sync on connectivity return and periodic interval
window.addEventListener('online', async () => {
  await runBackgroundSync();
  await refreshWorkerData();
  render();
});

setInterval(async () => {
  if (!offlineStore.isAirplaneMode() && offlineStore.getPendingCount() > 0) {
    await runBackgroundSync();
    await refreshWorkerData();
    render();
  }
}, 15000);

(async function init() {
  // Always clear forced offline on startup & re-evaluate real connectivity
  offlineStore.setAirplaneMode(false);
  await loadBootstrap();
  if (!offlineStore.isAirplaneMode() && offlineStore.getPendingCount() > 0) {
    await runBackgroundSync();
  }
  if (state.session?.worker?.id && !String(state.session.worker.id).startsWith('tmp_')) {
    await refreshWorkerData();
    if (state.mode === 'hr') await loadHrData();
    // Path A vs Path B on session resume
    if (state.session.worker.onboarding_status === 'pre_offer') {
      state.tab = 'guide';
    }
  }
  render();
})();
