import { initializeApp } from "https://www.gstatic.com/firebasejs/12.12.1/firebase-app.js";
import { initializeFirestore, persistentLocalCache, persistentMultipleTabManager, collection, query, where,
  onSnapshot, addDoc, updateDoc, deleteDoc, setDoc, doc, getDocFromServer, getDocsFromServer, limit,
  serverTimestamp, waitForPendingWrites, terminate, clearIndexedDbPersistence }
  from "https://www.gstatic.com/firebasejs/12.12.1/firebase-firestore.js";
import { getAuth, onAuthStateChanged, createUserWithEmailAndPassword, signInWithEmailAndPassword,
  sendEmailVerification, sendPasswordResetEmail, signOut }
  from "https://www.gstatic.com/firebasejs/12.12.1/firebase-auth.js";

// ── Firebase ─────────────────────────────────────────────────
// The same Firebase project as Vitruvius: one account, one invite list and one database for
// every app in the family. Each app keeps its own collections under users/{uid}/… (Cadence
// uses users/{uid}/tasks), so the apps can read each other's data later without copying it.
const firebaseConfig = {
  apiKey: "AIzaSyAPqZIbL4KQVmv_C1NqZ2-B3RmzS4mCj6g",
  authDomain: "fitness-tracker-11a95.firebaseapp.com",
  projectId: "fitness-tracker-11a95",
  storageBucket: "fitness-tracker-11a95.firebasestorage.app",
  messagingSenderId: "561252185881",
  appId: "1:561252185881:web:edb9d343ebeb324077f788"
};
const firebaseApp = initializeApp(firebaseConfig);
// Keep a copy of the database on the device so the app works without signal; changes made
// offline are queued and sent once the connection is back.
const db = initializeFirestore(firebaseApp, {
  localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() })
});
const auth = getAuth(firebaseApp);
let currentUser = null;

// Both apps live on the same web address (douglewis4.github.io), so they share this
// browser's local storage: every key Cadence keeps there starts with "cadence_".
const ACCESS_KEY = "cadence_access_ok";

// ── Dates ────────────────────────────────────────────────────
const DAY_LABELS = ["MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN"];
const DAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

function ymd(d) {
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
}
function addDays(d, n) { const x = new Date(d); x.setDate(x.getDate() + n); return x; }
function mondayOf(d) { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate()); return addDays(x, -((x.getDay() + 6) % 7)); }
function shortMonth(d) { return d.toLocaleDateString("en-US", { month: "short" }); }
function weekRange(start) {
  const end = addDays(start, 6);
  return shortMonth(start) === shortMonth(end)
    ? shortMonth(start) + " " + start.getDate() + "–" + end.getDate()
    : shortMonth(start) + " " + start.getDate() + " – " + shortMonth(end) + " " + end.getDate();
}
function todayIndex() { return (new Date().getDay() + 6) % 7; }

// ── State ────────────────────────────────────────────────────
const state = {
  screen: "tasks",          // tasks | progress
  scope: "day",             // phone only: which list is showing
  weekStart: mondayOf(new Date()),
  dayIdx: todayIndex(),
  tasks: [],
  loading: true,
  error: null,
  drafts: { day: "", week: "" }
};
let unsubscribeTasks = null;

const isThisWeek = () => ymd(state.weekStart) === ymd(mondayOf(new Date()));
const isToday = i => isThisWeek() && i === todayIndex();
const dayDate = i => ymd(addDays(state.weekStart, i));
const tasksCol = () => collection(db, "users", currentUser.uid, "tasks");

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
const pct = (d, n) => n ? Math.round(d / n * 100) : 0;
const byOrder = (a, b) => (a.order || 0) - (b.order || 0);

// ── Data ─────────────────────────────────────────────────────
// Listen to this week's tasks. Changes from any device arrive here within a second or two.
function watchWeek() {
  if (unsubscribeTasks) unsubscribeTasks();
  state.loading = true; state.error = null; state.tasks = [];
  render();
  const q = query(tasksCol(), where("week", "==", ymd(state.weekStart)));
  unsubscribeTasks = onSnapshot(q, snap => {
    state.tasks = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    state.loading = false; state.error = null;
    render();
  }, err => {
    console.error(err);
    state.loading = false;
    state.error = err.code === "permission-denied" ? "rules" : "other";
    render();
  });
}

async function addTask(kind, text) {
  const data = {
    text, kind, done: false, doneAt: null,
    week: ymd(state.weekStart),
    date: kind === "day" ? dayDate(state.dayIdx) : null,
    order: Date.now(),
    createdAt: serverTimestamp(),
    source: "cadence"
  };
  try { await addDoc(tasksCol(), data); }
  catch (e) { console.error(e); toast("Couldn't save that task. Try again."); }
}

function toggleTask(id) {
  const t = state.tasks.find(x => x.id === id);
  if (!t) return;
  updateDoc(doc(tasksCol(), id), { done: !t.done, doneAt: t.done ? null : serverTimestamp() })
    .catch(e => { console.error(e); toast("Couldn't update that task."); });
}

function deleteTask(id) {
  const t = state.tasks.find(x => x.id === id);
  if (!t) return;
  const { id: _, ...data } = t;
  deleteDoc(doc(tasksCol(), id)).catch(e => console.error(e));
  toast("Task deleted", "Undo", () => setDoc(doc(tasksCol(), id), data).catch(e => console.error(e)));
}

// ── Rendering ────────────────────────────────────────────────
const ICON_CHECK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="color:var(--on-accent)"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
const ICON_X = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
const ICON_PLUS = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
const ICON_LEFT = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 6l-6 6 6 6"/></svg>';
const ICON_RIGHT = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>';

function stats() {
  const day = state.tasks.filter(t => t.kind === "day");
  const week = state.tasks.filter(t => t.kind === "week");
  const done = l => l.filter(t => t.done).length;
  const total = state.tasks.length, finished = done(state.tasks);
  const perDay = DAY_LABELS.map((_, i) => {
    const l = day.filter(t => t.date === dayDate(i));
    return { total: l.length, done: done(l), pct: pct(done(l), l.length) };
  });
  return { total, finished, weekPct: pct(finished, total), dailyDone: done(day), dailyTotal: day.length,
           goalsDone: done(week), goalsTotal: week.length, perDay };
}

function ringHTML(s, stacked) {
  const left = s.total - s.finished;
  const line = s.total === 0 ? "A fresh week. What matters most?"
    : left === 0 ? "A clean sweep this week." : left + " to go — keep the rhythm.";
  const offset = (326.73 * (1 - s.weekPct / 100)).toFixed(2);
  return '<section class="ring-card' + (stacked ? " stacked" : " ring-main") + '" aria-label="Weekly progress">' +
    '<div class="ring"><svg viewBox="0 0 120 120" aria-hidden="true">' +
      '<circle cx="60" cy="60" r="52" fill="none" stroke="var(--border)" stroke-width="8"/>' +
      '<circle class="ring-prog" cx="60" cy="60" r="52" fill="none" stroke="var(--accent)" stroke-width="8" stroke-linecap="round" stroke-dasharray="326.73" stroke-dashoffset="' + offset + '" transform="rotate(-90 60 60)"/>' +
    '</svg><div class="ring-center"><span class="ring-pct">' + s.weekPct + '%</span><span class="ring-sub">' + (stacked ? (isThisWeek() ? "This week" : "That week") : "Done") + '</span></div></div>' +
    '<div class="ring-text">' +
      (stacked ? "" : '<span class="eyebrow">' + (isThisWeek() ? "This week" : "Week") + ' · ' + weekRange(state.weekStart) + '</span>') +
      '<span class="ring-count">' + s.finished + ' of ' + s.total + ' tasks' + (stacked ? " done" : "") + '</span>' +
      '<span class="ring-line serif">' + esc(line) + '</span>' +
    '</div></section>';
}

function weekHeadHTML(title) {
  return '<div class="week-head">' +
    '<div><div class="eyebrow">Week of ' + weekRange(state.weekStart) + '</div>' +
    '<h1 class="page-title">' + esc(title) + '</h1></div>' +
    '<div class="week-nav">' +
      (isThisWeek() ? "" : '<button class="pill-btn" data-act="thisWeek">This week</button>') +
      '<button class="icon-btn" data-act="prevWeek" aria-label="Previous week">' + ICON_LEFT + '</button>' +
      '<button class="icon-btn" data-act="nextWeek" aria-label="Next week">' + ICON_RIGHT + '</button>' +
    '</div></div>';
}

function taskHTML(t) {
  return '<div class="task' + (t.done ? " done" : "") + '">' +
    '<button class="task-toggle" data-act="toggle" data-id="' + esc(t.id) + '" aria-pressed="' + !!t.done + '" aria-label="' + (t.done ? "Mark not done: " : "Mark done: ") + esc(t.text) + '">' +
      '<span class="check">' + ICON_CHECK + '</span><span class="task-text">' + esc(t.text) + '</span>' +
    '</button>' +
    '<button class="task-del" data-act="del" data-id="' + esc(t.id) + '" aria-label="Delete: ' + esc(t.text) + '">' + ICON_X + '</button>' +
  '</div>';
}

function panelHTML(kind, title, list) {
  const open = list.filter(t => !t.done).sort(byOrder), done = list.filter(t => t.done).sort(byOrder);
  const n = done.length, total = list.length;
  const placeholder = kind === "week" ? "Add a goal for this week…"
    : "Add a task for " + (isToday(state.dayIdx) ? "today" : DAY_NAMES[state.dayIdx]) + "…";
  let body = "";
  if (state.loading) body = '<div class="empty">Loading…</div>';
  else if (total === 0) body = '<div class="empty">' + (kind === "week" ? "No weekly goals yet." : "Nothing planned yet.") + '</div>';
  else if (open.length === 0) body = '<div class="empty">All clear. Nicely done.</div>';
  body += open.map(taskHTML).join("");
  if (done.length) body += '<div class="eyebrow list-label">Completed</div>' + done.map(taskHTML).join("");
  const active = (state.scope === kind) ? " active" : "";
  return '<section class="panel' + active + '" aria-label="' + esc(title) + '">' +
    '<div class="panel-head"><h2 class="panel-title">' + esc(title) + '</h2>' +
    '<span class="panel-count">' + n + ' / ' + total + ' · <b>' + pct(n, total) + '%</b></span></div>' +
    '<form class="add-form" data-kind="' + kind + '">' +
      '<label class="sr-only" for="add-' + kind + '">' + placeholder + '</label>' +
      '<input class="add-input" id="add-' + kind + '" autocomplete="off" maxlength="200" placeholder="' + placeholder + '" value="' + esc(state.drafts[kind]) + '">' +
      '<button class="add-btn" type="submit" aria-label="' + (kind === "week" ? "Add weekly goal" : "Add task") + '">' + ICON_PLUS + '</button>' +
    '</form>' + body + '</section>';
}

function errorHTML() {
  if (state.error === "rules") {
    return '<div class="card"><div class="section-title">Database needs one change</div>' +
      '<p class="auth-text" style="margin-top:8px">You\'re signed in, but the database\'s security rules don\'t let Cadence save tasks yet. ' +
      'Add the rule in this project\'s README to Firebase (Firestore → Rules), then reload.</p></div>';
  }
  return '<div class="card"><p class="auth-text">Couldn\'t load your tasks. Check your connection and reload.</p></div>';
}

function tasksScreen(s) {
  const dayTitle = isToday(state.dayIdx) ? "Today" : DAY_NAMES[state.dayIdx];
  const dayList = state.tasks.filter(t => t.kind === "day" && t.date === dayDate(state.dayIdx));
  const weekList = state.tasks.filter(t => t.kind === "week");
  const days = DAY_LABELS.map((label, i) => {
    const d = s.perDay[i], date = addDays(state.weekStart, i);
    return '<button class="day' + (isToday(i) ? " today" : "") + '" data-act="day" data-i="' + i + '" aria-pressed="' + (i === state.dayIdx) + '" aria-label="' + DAY_NAMES[i] + ', ' + d.done + ' of ' + d.total + ' done">' +
      '<span class="day-label">' + label + '</span><span class="day-num">' + date.getDate() + '</span>' +
      '<span class="day-bar"><span class="' + (d.total && d.pct === 100 ? "full" : "") + '" style="width:' + d.pct + '%"></span></span></button>';
  }).join("");
  return weekHeadHTML(isThisWeek() ? "This week" : "Week of " + shortMonth(state.weekStart) + " " + state.weekStart.getDate()) +
    ringHTML(s, false) +
    '<div class="segmented phone-only" role="tablist" aria-label="Task list">' +
      '<button role="tab" data-act="scope" data-scope="day" aria-selected="' + (state.scope === "day") + '">Daily</button>' +
      '<button role="tab" data-act="scope" data-scope="week" aria-selected="' + (state.scope === "week") + '">Weekly goals</button>' +
    '</div>' +
    (state.error ? errorHTML() : "") +
    '<div class="days' + (state.scope === "week" ? " hide-on-phone" : "") + '">' + days + '</div>' +
    '<div class="panels">' + panelHTML("day", dayTitle, dayList) + panelHTML("week", "Weekly goals", weekList) + '</div>';
}

function progressScreen(s) {
  const bars = s.perDay.map((d, i) => {
    const cls = isToday(i) ? " today" : (d.total && d.pct === 100 ? " full" : "");
    return '<div class="bar-col"><span class="bar-pct">' + (d.total ? d.pct + "%" : "–") + '</span>' +
      '<div class="bar-track"><div class="bar-fill' + cls + '" style="height:' + d.pct + '%"></div></div>' +
      '<span class="bar-day' + (isToday(i) ? " today" : "") + '">' + DAY_LABELS[i] + '</span></div>';
  }).join("");
  return weekHeadHTML("Progress") +
    '<section><div class="big-pct">' + s.weekPct + '%</div>' +
    '<p class="auth-text">' + s.finished + ' of ' + s.total + ' tasks checked off ' + (isThisWeek() ? "so far this week" : "that week") + '</p></section>' +
    '<section class="card" aria-label="Completion by day"><h2 class="section-title">By day</h2><div class="bars">' + bars + '</div></section>' +
    '<div class="stat-row">' +
      '<div class="card stat"><span class="eyebrow">Daily tasks</span><span class="stat-num">' + s.dailyDone + '<small> / ' + s.dailyTotal + '</small></span></div>' +
      '<div class="card stat"><span class="eyebrow">Weekly goals</span><span class="stat-num">' + s.goalsDone + '<small> / ' + s.goalsTotal + '</small></span></div>' +
    '</div>';
}

function render() {
  if (!currentUser) return;
  const main = document.getElementById("app-main");
  // Keep the cursor in the add box if the list redraws while typing (e.g. a change from another device)
  const focusedId = document.activeElement?.id;
  const s = stats();
  main.innerHTML = state.screen === "progress" ? progressScreen(s) : tasksScreen(s);
  document.getElementById("ring-side").innerHTML = ringHTML(s, true);
  document.querySelectorAll("[data-screen]").forEach(b => {
    const on = b.dataset.screen === state.screen;
    b.classList.toggle("active", on);
    if (on) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current");
  });
  if (focusedId && focusedId.startsWith("add-")) {
    const el = document.getElementById(focusedId);
    if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
  }
}

// ── Interaction ──────────────────────────────────────────────
function setWeek(start) {
  state.weekStart = start;
  state.dayIdx = isThisWeek() ? todayIndex() : 0;
  watchWeek();
}

document.getElementById("app-main").addEventListener("click", e => {
  const el = e.target.closest("[data-act]");
  if (!el) return;
  const act = el.dataset.act;
  if (act === "toggle") toggleTask(el.dataset.id);
  else if (act === "del") deleteTask(el.dataset.id);
  else if (act === "day") { state.dayIdx = +el.dataset.i; state.scope = "day"; render(); }
  else if (act === "scope") { state.scope = el.dataset.scope; render(); }
  else if (act === "prevWeek") setWeek(addDays(state.weekStart, -7));
  else if (act === "nextWeek") setWeek(addDays(state.weekStart, 7));
  else if (act === "thisWeek") setWeek(mondayOf(new Date()));
});

document.getElementById("app-main").addEventListener("input", e => {
  if (e.target.classList.contains("add-input")) state.drafts[e.target.id.slice(4)] = e.target.value;
});

document.getElementById("app-main").addEventListener("submit", e => {
  const form = e.target.closest(".add-form");
  if (!form) return;
  e.preventDefault();
  const kind = form.dataset.kind;
  const text = state.drafts[kind].trim();
  if (!text) return;
  state.drafts[kind] = "";
  form.querySelector("input").value = "";
  addTask(kind, text);
});

document.querySelectorAll("[data-screen]").forEach(b => b.addEventListener("click", () => {
  state.screen = b.dataset.screen; render(); window.scrollTo(0, 0);
}));

// Account menu (phone header) and sidebar account block
const accountBtn = document.getElementById("account-btn");
const accountMenu = document.getElementById("account-menu");
function closeMenu() { accountMenu.classList.add("hidden"); accountBtn.setAttribute("aria-expanded", "false"); }
accountBtn.addEventListener("click", e => {
  e.stopPropagation();
  const open = accountMenu.classList.contains("hidden");
  accountMenu.innerHTML = '<div class="email">' + esc(currentUser?.email) + '</div>' +
    '<a class="menu-item" role="menuitem" href="../health-tracker/">Open Vitruvius</a>' +
    '<button class="menu-item" role="menuitem" data-signout>Sign out</button>';
  accountMenu.classList.toggle("hidden", !open);
  accountBtn.setAttribute("aria-expanded", String(open));
});
document.addEventListener("click", e => {
  if (e.target.closest("[data-signout]")) { closeMenu(); doSignOut(); return; }
  if (!e.target.closest("#account-menu")) closeMenu();
});
document.addEventListener("keydown", e => { if (e.key === "Escape") closeMenu(); });

let toastTimer = null;
function toast(text, actionLabel, action) {
  const el = document.getElementById("toast");
  el.innerHTML = '<span>' + esc(text) + '</span>' + (actionLabel ? '<button>' + esc(actionLabel) + '</button>' : "");
  if (actionLabel) el.querySelector("button").onclick = () => { action(); el.classList.add("hidden"); };
  el.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add("hidden"), 5000);
}

function updateOnline() { document.getElementById("offline-banner").hidden = navigator.onLine; }
window.addEventListener("online", updateOnline);
window.addEventListener("offline", updateOnline);

document.getElementById("header-date").textContent =
  new Date().toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" }).replace(",", " ·");

// ── Accounts (same flow and same accounts as Vitruvius) ──────
let authMode = "signin";
const AUTH_ERRORS = {
  "auth/invalid-credential": "Wrong email or password.",
  "auth/wrong-password": "Wrong email or password.",
  "auth/invalid-email": "That doesn't look like an email address.",
  "auth/email-already-in-use": "There's already an account with this email — try signing in.",
  "auth/weak-password": "Use at least 6 characters for your password.",
  "auth/missing-password": "Enter your password.",
  "auth/too-many-requests": "Too many tries. Wait a minute and try again.",
  "auth/network-request-failed": "No connection. Check your internet and try again."
};
const authErrorText = e => AUTH_ERRORS[e?.code] || "Something went wrong. Please try again.";

function showAuth(mode, message) {
  authMode = mode;
  const el = document.getElementById("auth-screen");
  const email = currentUser?.email || "";
  let body;
  if (mode === "signin" || mode === "signup") {
    const signup = mode === "signup";
    body =
      '<div class="auth-tabs" role="tablist">' +
        '<button role="tab" aria-selected="' + !signup + '" class="' + (signup ? "" : "on") + '" data-auth="signin">Sign in</button>' +
        '<button role="tab" aria-selected="' + signup + '" class="' + (signup ? "on" : "") + '" data-auth="signup">Create account</button>' +
      '</div>' +
      '<form class="auth-form" id="auth-form">' +
        '<label class="auth-label" for="auth-email">Email</label>' +
        '<input class="input-field" id="auth-email" type="email" autocomplete="email" required>' +
        '<label class="auth-label" for="auth-password">Password</label>' +
        '<input class="input-field" id="auth-password" type="password" required minlength="6" autocomplete="' + (signup ? "new-password" : "current-password") + '">' +
        '<div class="auth-hint">' + (signup ? "Invite-only — use the email you were invited with." : "Already use Vitruvius? Sign in with the same email and password.") + '</div>' +
        '<div class="auth-msg" id="auth-msg" role="alert">' + esc(message || "") + '</div>' +
        '<button class="btn-primary" id="auth-submit" type="submit">' + (signup ? "Create account" : "Sign in") + '</button>' +
      '</form>' +
      (signup ? "" : '<button class="link-btn auth-forgot" data-auth="reset">Forgot password?</button>');
  } else if (mode === "reset") {
    body =
      '<div class="auth-title">Reset password</div>' +
      '<div class="auth-text">We\'ll email you a link to choose a new password. It works for every app on this account.</div>' +
      '<form class="auth-form" id="auth-form">' +
        '<label class="auth-label" for="auth-email">Email</label>' +
        '<input class="input-field" id="auth-email" type="email" autocomplete="email" required>' +
        '<div class="auth-msg" id="auth-msg" role="alert">' + esc(message || "") + '</div>' +
        '<button class="btn-primary" id="auth-submit" type="submit">Send reset link</button>' +
      '</form>' +
      '<button class="link-btn auth-forgot" data-auth="signin">Back to sign in</button>';
  } else if (mode === "verify") {
    body =
      '<div class="auth-title">Check your email</div>' +
      '<div class="auth-text">We sent a link to <b>' + esc(email) + '</b>. Tap it to confirm your email, then come back and tap Continue.</div>' +
      '<div class="auth-msg" id="auth-msg" role="alert">' + esc(message || "") + '</div>' +
      '<button class="btn-primary" id="auth-submit" data-auth="recheck">Continue</button>' +
      '<button class="link-btn auth-forgot" data-auth="resend">Resend email</button>' +
      '<button class="link-btn muted auth-forgot" data-auth="signout">Use a different email</button>';
  } else if (mode === "notinvited") {
    body =
      '<div class="auth-title">Not invited yet</div>' +
      '<div class="auth-text"><b>' + esc(email) + '</b> isn\'t on the invite list. Ask for an invite, then tap Try again.</div>' +
      '<div class="auth-msg" id="auth-msg" role="alert">' + esc(message || "") + '</div>' +
      '<button class="btn-primary" id="auth-submit" data-auth="recheck">Try again</button>' +
      '<button class="link-btn muted auth-forgot" data-auth="signout">Sign out</button>';
  }
  el.innerHTML = '<div class="auth-inner">' +
    '<img class="auth-logo" src="icons/icon-192.png?v=1" alt="" width="88" height="88">' +
    '<div class="auth-mark">Cadence</div><div class="auth-sub serif">Your week, one task at a time.</div>' +
    body + '</div>';
  el.classList.remove("hidden");
  document.body.classList.add("no-scroll");
  const first = el.querySelector("input");
  if (first && !("ontouchstart" in window)) first.focus();
}

function hideAuth() {
  const el = document.getElementById("auth-screen");
  el.classList.add("hidden"); el.innerHTML = "";
  document.body.classList.remove("no-scroll");
}
function setAuthBusy(busy, label) {
  const btn = document.getElementById("auth-submit");
  if (!btn) return;
  if (busy) { btn.dataset.label = btn.textContent; btn.textContent = label || "One moment…"; }
  else if (btn.dataset.label) btn.textContent = btn.dataset.label;
  btn.disabled = busy;
}
function setAuthMsg(text, ok) {
  const m = document.getElementById("auth-msg");
  if (m) { m.textContent = text; m.classList.toggle("ok", !!ok); }
}

const authScreen = document.getElementById("auth-screen");
authScreen.addEventListener("click", async e => {
  const b = e.target.closest("[data-auth]");
  if (!b) return;
  const a = b.dataset.auth;
  if (a === "signin" || a === "signup" || a === "reset") showAuth(a);
  else if (a === "signout") doSignOut();
  else if (a === "resend") {
    try { await sendEmailVerification(currentUser, { url: location.origin + location.pathname }); setAuthMsg("Sent — check your inbox.", true); }
    catch (err) { setAuthMsg(authErrorText(err)); }
  } else if (a === "recheck") {
    setAuthBusy(true, "Checking…");
    try { await currentUser.reload(); await afterSignIn(auth.currentUser); }
    catch (err) { console.error(err); setAuthBusy(false); setAuthMsg(authErrorText(err)); }
  }
});
authScreen.addEventListener("submit", async e => {
  e.preventDefault();
  const email = document.getElementById("auth-email").value.trim();
  setAuthBusy(true);
  if (authMode === "reset") {
    try { await sendPasswordResetEmail(auth, email, { url: location.origin + location.pathname }); }
    catch (err) {
      if (err?.code === "auth/invalid-email" || err?.code === "auth/network-request-failed") { setAuthBusy(false); setAuthMsg(authErrorText(err)); return; }
    }
    setAuthBusy(false);
    setAuthMsg("If there's an account for that email, a reset link is on its way.", true);
    return;
  }
  const password = document.getElementById("auth-password").value;
  try {
    if (authMode === "signup") {
      const cred = await createUserWithEmailAndPassword(auth, email, password);
      await sendEmailVerification(cred.user, { url: location.origin + location.pathname });
    } else {
      await signInWithEmailAndPassword(auth, email, password);
    }
  } catch (err) { console.error(err); setAuthBusy(false); setAuthMsg(authErrorText(err)); }
});

// Same invite check as Vitruvius: a verified email on the invites list (admins can list it).
// These reads go to the server on purpose, so the security rules judge them.
async function checkAccess(user) {
  try {
    let admin = false;
    try { await getDocsFromServer(query(collection(db, "invites"), limit(1))); admin = true; }
    catch (e) { if (e.code === "unavailable") throw e; }
    const ok = admin || (await getDocFromServer(doc(db, "invites", user.email.toLowerCase()))).exists();
    if (ok) localStorage.setItem(ACCESS_KEY, user.uid); else localStorage.removeItem(ACCESS_KEY);
    return ok;
  } catch (e) {
    if (e.code === "unavailable" && localStorage.getItem(ACCESS_KEY) === user.uid) return true;   // offline: trust the last check
    throw e;
  }
}

async function afterSignIn(user) {
  currentUser = user;
  if (!user.emailVerified) { showAuth("verify"); return; }
  if (!(await checkAccess(user))) { showAuth("notinvited"); return; }
  hideAuth();
  document.getElementById("side-account").innerHTML =
    '<span class="email">' + esc(user.email) + '</span><button class="link-btn muted" data-signout>Sign out</button>';
  watchWeek();
}

async function doSignOut() {
  const synced = await Promise.race([
    waitForPendingWrites(db).then(() => true),
    new Promise(r => setTimeout(() => r(false), 3000))
  ]);
  if (!synced && !confirm("Some changes haven't synced yet because you're offline. If you sign out now they'll be lost. Sign out anyway?")) return;
  if (unsubscribeTasks) unsubscribeTasks();
  Object.keys(localStorage).filter(k => k.startsWith("cadence_")).forEach(k => localStorage.removeItem(k));
  await signOut(auth);
  // The next person on this device must not be able to read this person's cached data
  try { await terminate(db); await clearIndexedDbPersistence(db); } catch (e) { console.error(e); }
  location.reload();
}

onAuthStateChanged(auth, async user => {
  document.getElementById("boot").classList.add("hidden");
  updateOnline();
  if (!user) { currentUser = null; showAuth(authMode === "signup" ? "signup" : "signin"); return; }
  try { await afterSignIn(user); }
  catch (e) { console.error(e); currentUser = user; showAuth("signin", authErrorText(e)); }
});

// Midnight rollover: if the app stays open overnight, move "today" along with the clock
let lastDay = ymd(new Date());
setInterval(() => {
  const now = ymd(new Date());
  if (now === lastDay || !currentUser) return;
  const wasThisWeek = ymd(state.weekStart) === ymd(mondayOf(new Date(lastDay + "T12:00")));
  lastDay = now;
  if (wasThisWeek) setWeek(mondayOf(new Date())); else render();
}, 60000);
