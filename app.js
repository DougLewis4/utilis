import { initializeApp } from "https://www.gstatic.com/firebasejs/12.12.1/firebase-app.js";
import { initializeFirestore, persistentLocalCache, persistentMultipleTabManager, collection, query, where,
  onSnapshot, addDoc, updateDoc, deleteDoc, setDoc, doc, getDocFromServer, getDocsFromServer, getDocs, limit,
  serverTimestamp, waitForPendingWrites, terminate, clearIndexedDbPersistence, runTransaction, writeBatch }
  from "https://www.gstatic.com/firebasejs/12.12.1/firebase-firestore.js";
import { getAuth, onAuthStateChanged, createUserWithEmailAndPassword, signInWithEmailAndPassword,
  sendEmailVerification, sendPasswordResetEmail, signOut }
  from "https://www.gstatic.com/firebasejs/12.12.1/firebase-auth.js";
// The quote of the day is shared with Firma (edit the list in shared/quotes.js)
import { dayNumber, morningQuote } from "../shared/quotes.js";

// ── Firebase ─────────────────────────────────────────────────
// The same Firebase project as Firma: one account, one invite list and one database for
// every app in the family. Each app keeps its own collections under users/{uid}/… (Utilis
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
// browser's local storage: every key Utilis keeps there starts with "utilis_".
const ACCESS_KEY = "utilis_access_ok";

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
  drafts: { day: "", week: "" },
  rawTasks: [],             // this week's records, including "deleted" copies of repeating tasks
  fromServer: false,        // whether rawTasks is confirmed by the server (not just the offline copy)
  routines: [],             // repeating tasks: the pattern each week's copies are made from
  routinesLoaded: false,
  leftover: [],             // last week's unfinished tasks that haven't been moved or let go
  editingId: null, editDraft: null,
  deletingId: null,
  workouts: [],             // Firma's workouts in the week on screen (read only: Utilis never changes them)
  workoutsFromServer: false
};
let unsubscribeTasks = null, unsubscribePrev = null, unsubscribeRoutines = null, unsubscribeWorkouts = null;

const isThisWeek = () => ymd(state.weekStart) === ymd(mondayOf(new Date()));
const isToday = i => isThisWeek() && i === todayIndex();
const dayDate = i => ymd(addDays(state.weekStart, i));
const thisWeekYmd = () => ymd(mondayOf(new Date()));
const dayIndexOf = date => (new Date(date + "T12:00").getDay() + 6) % 7;
const tasksCol = () => collection(db, "users", currentUser.uid, "tasks");
// Repeating tasks live in their own folder, users/{uid}/routines (listed in the family's FAMILY.md)
const routinesCol = () => collection(db, "users", currentUser.uid, "routines");
const routineOf = t => t.routineId && state.routines.find(r => r.id === t.routineId && r.active);
// Firma's workouts, users/{uid}/workouts. Utilis only reads them (Firma owns them; see FAMILY.md)
const workoutsCol = () => collection(db, "users", currentUser.uid, "workouts");

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
const pct = (d, n) => n ? Math.round(d / n * 100) : 0;
const byOrder = (a, b) => (a.order || 0) - (b.order || 0);

// ── Data ─────────────────────────────────────────────────────
// Listen to this week's tasks. Changes from any device arrive here within a second or two.
function watchWeek() {
  if (unsubscribeTasks) unsubscribeTasks();
  if (unsubscribePrev) { unsubscribePrev(); unsubscribePrev = null; }
  if (unsubscribeWorkouts) unsubscribeWorkouts();
  state.workouts = []; state.workoutsFromServer = false;
  state.loading = true; state.error = null; state.tasks = []; state.rawTasks = []; state.leftover = [];
  state.editingId = null; state.deletingId = null;
  render();
  const onError = err => {
    console.error(err);
    state.loading = false;
    state.error = err.code === "permission-denied" ? "rules" : "other";
    render();
  };
  const q = query(tasksCol(), where("week", "==", ymd(state.weekStart)));
  // includeMetadataChanges: also hear when the server confirms the offline copy (needed before making repeat copies)
  unsubscribeTasks = onSnapshot(q, { includeMetadataChanges: true }, snap => {
    state.rawTasks = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    state.tasks = state.rawTasks.filter(t => !t.deleted);
    state.fromServer = !snap.metadata?.fromCache;
    state.loading = false; state.error = null;
    render();
    ensureRoutines();
    syncLinked();
  }, onError);
  // Firma's workouts for the same week, so goals linked to Firma can count them
  const wq = query(workoutsCol(), where("date", ">=", ymd(state.weekStart)), where("date", "<=", dayDate(6)));
  unsubscribeWorkouts = onSnapshot(wq, { includeMetadataChanges: true }, snap => {
    state.workouts = snap.docs.map(d => d.data());
    state.workoutsFromServer = !snap.metadata?.fromCache;
    render();
    syncLinked();
  }, err => console.error(err));
  // On the current week, also watch last week for unfinished tasks to offer to carry forward
  if (isThisWeek()) {
    const pq = query(tasksCol(), where("week", "==", ymd(addDays(state.weekStart, -7))));
    unsubscribePrev = onSnapshot(pq, snap => {
      state.leftover = snap.docs.map(d => ({ id: d.id, ...d.data() }))
        .filter(t => !t.done && !t.deleted && !t.routineId && !t.carriedTo && !t.leftBehind)
        .sort(byOrder);
      render();
    }, err => console.error(err));
  }
}

function watchRoutines() {
  if (unsubscribeRoutines) unsubscribeRoutines();
  unsubscribeRoutines = onSnapshot(routinesCol(), { includeMetadataChanges: true }, snap => {
    state.routines = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    state.routinesLoaded = state.routinesLoaded || !snap.metadata?.fromCache;
    render();
    ensureRoutines();
  }, err => console.error(err));
}

// ── Repeating tasks ──────────────────────────────────────────
// A routine is the pattern ("Every Monday: plan the week"). Each week it's viewed (this week or
// later, never past weeks), Utilis makes the copies that week is missing. Each copy has a fixed
// name (r_<routine>_<date>), and is only created if no device has made it already, so two
// devices can't double up.
const REPEAT_LABELS = { daily: "Every day", weekdays: "Weekdays", weekly: null, none: "Doesn't repeat" };
function repeatValue(r) {
  if (!r) return "none";
  if (r.kind === "week") return "weekly";
  if (r.days.length === 7) return "daily";
  if (r.days.length === 5 && r.days.every((d, i) => d === i)) return "weekdays";
  return "weekly";
}
function repeatLabel(r) {
  const v = repeatValue(r);
  if (v === "weekly") return r.kind === "week" ? "Every week" : "Every " + DAY_NAMES[r.days[0]];
  return REPEAT_LABELS[v];
}
function daysFor(repeat, t) {
  if (t.kind === "week") return null;
  if (repeat === "daily") return [0, 1, 2, 3, 4, 5, 6];
  if (repeat === "weekdays") return [0, 1, 2, 3, 4];
  return [dayIndexOf(t.date)];
}

// The task a routine was made from is that day's (or week's) copy, so copies start after it.
// Utilis waits a moment before making copies, so updates to tasks and routines that arrive
// separately have both landed first.
let ensuring = false, ensureTimer = null;
function ensureRoutines() {
  clearTimeout(ensureTimer);
  ensureTimer = setTimeout(makeMissingCopies, 400);
}
async function makeMissingCopies() {
  if (ensuring) { ensureRoutines(); return; }               // busy: check again shortly
  if (!state.routinesLoaded || state.loading || !state.fromServer || !navigator.onLine) return;
  const week = ymd(state.weekStart);
  if (week < thisWeekYmd()) return;                       // past weeks are history: leave them be
  const has = (r, field, value) => state.rawTasks.some(t => t.routineId === r.id && t[field] === value);
  const wanted = [];
  for (const r of state.routines) {
    if (!r.active) continue;
    if (r.kind === "week") {
      if (week > r.startWeek && !has(r, "week", week)) wanted.push({ r, date: null, id: "r_" + r.id + "_" + week });
    } else {
      for (const i of r.days) {
        const date = dayDate(i);
        if (date > r.startDate && !has(r, "date", date)) wanted.push({ r, date, id: "r_" + r.id + "_" + date });
      }
    }
  }
  if (!wanted.length) return;
  ensuring = true;
  try {
    for (const w of wanted) {
      const ref = doc(tasksCol(), w.id);
      await runTransaction(db, async tx => {
        if ((await tx.get(ref)).exists()) return;
        tx.set(ref, {
          text: w.r.text, kind: w.r.kind, done: false, doneAt: null, week, date: w.date,
          order: w.r.order || 0, createdAt: serverTimestamp(), source: "utilis", routineId: w.r.id,
          link: w.r.link || null
        });
      });
    }
  } catch (e) { console.error(e); }
  finally { ensuring = false; }
}

// Remove a routine's upcoming copies that aren't done yet (they're re-made from the new pattern).
// Copies deleted on purpose ("just this one") stay deleted.
async function clearFuture(routineId, keepId) {
  const today = ymd(new Date()), week = thisWeekYmd();
  const snap = await getDocs(query(tasksCol(), where("routineId", "==", routineId)));
  const batch = writeBatch(db);
  let n = 0;
  snap.docs.forEach(d => {
    const t = d.data();
    if (d.id === keepId || t.done || t.deleted) return;
    if (t.kind === "week" ? t.week > week : t.date > today) { batch.delete(d.ref); n++; }
  });
  if (n) await batch.commit();
}

// ── Goals that count from Firma ──────────────────────────────
// A task can be linked to something Firma records, with a target ("4 workouts"). Utilis counts
// Firma's workouts for that day (day tasks) or that week (weekly goals), shows the progress,
// and ticks the task when the target is met. Stored on the task as
// link: { app: "firma", measure: "workouts" | "cardio", target: <number> }.
const MEASURES = {
  workouts: { menu: "Counts Firma workouts", unit: n => n === 1 ? "workout" : "workouts",
              value: ws => ws.length },
  cardio:   { menu: "Counts Firma cardio minutes", unit: () => "min cardio",
              value: ws => ws.reduce((sum, w) => sum + (Number(w.cardio) || 0), 0) }
};
function progressOf(t) {
  const m = t.link && MEASURES[t.link.measure];
  if (!m) return null;
  const ws = t.kind === "day" ? state.workouts.filter(w => w.date === t.date) : state.workouts;
  return { value: m.value(ws), target: t.link.target, met: m.value(ws) >= t.link.target };
}
// Ticks a linked task when its target is met, and unticks it if it was ticked that way and the
// count drops (a workout deleted in Firma). A task ticked by hand stays ticked; one unticked by
// hand after the target was met stays unticked (autoOff). Waits until both lists are confirmed
// by the server, so a half-loaded offline copy can't flip tasks back and forth.
let linkTimer = null;
function syncLinked() {
  clearTimeout(linkTimer);
  linkTimer = setTimeout(() => {
    if (!state.fromServer || !state.workoutsFromServer || state.loading) return;
    for (const t of state.tasks) {
      const p = progressOf(t);
      if (!p) continue;
      if (p.met && !t.done && !t.autoOff)
        updateDoc(doc(tasksCol(), t.id), { done: true, doneAt: serverTimestamp(), autoDone: true }).catch(e => console.error(e));
      else if (!p.met && t.done && t.autoDone)
        updateDoc(doc(tasksCol(), t.id), { done: false, doneAt: null, autoDone: false }).catch(e => console.error(e));
    }
  }, 400);
}
// A number in the task's words is a handy starting target: "Work out 4 times" suggests 4
function suggestTarget(text, measure, kind) {
  const n = parseInt((text.match(/\d+/) || [])[0], 10);
  if (n > 0 && n < 1000) return n;
  return measure === "cardio" ? (kind === "week" ? 90 : 30) : (kind === "week" ? 3 : 1);
}

async function addTask(kind, text) {
  const data = {
    text, kind, done: false, doneAt: null,
    week: ymd(state.weekStart),
    date: kind === "day" ? dayDate(state.dayIdx) : null,
    order: Date.now(),
    createdAt: serverTimestamp(),
    source: "utilis"
  };
  try { await addDoc(tasksCol(), data); }
  catch (e) { console.error(e); toast("Couldn't save that task. Try again."); }
}

function toggleTask(id) {
  const t = state.tasks.find(x => x.id === id);
  if (!t) return;
  const change = { done: !t.done, doneAt: t.done ? null : serverTimestamp() };
  state.justDone = t.done ? null : id;               // a short pulse when it redraws as done
  setTimeout(() => { if (state.justDone === id) state.justDone = null; }, 700);
  if (t.link) {
    change.autoDone = false;                          // by hand from now on
    change.autoOff = t.done && !!progressOf(t)?.met;  // unticked although met: don't re-tick it
  }
  updateDoc(doc(tasksCol(), id), change)
    .catch(e => { console.error(e); toast("Couldn't update that task."); });
}

function deleteTask(id) {
  const t = state.tasks.find(x => x.id === id);
  if (!t) return;
  // A repeating task asks first: just this one, or stop repeating
  if (routineOf(t)) { state.deletingId = id; state.editingId = null; render(); return; }
  const { id: _, ...data } = t;
  deleteDoc(doc(tasksCol(), id)).catch(e => console.error(e));
  toast("Task deleted", "Undo", () => setDoc(doc(tasksCol(), id), data).catch(e => console.error(e)));
}

// "Just this one": keep a hidden record, so the routine doesn't make this copy again
function deleteOne(id) {
  state.deletingId = null;
  updateDoc(doc(tasksCol(), id), { deleted: true }).catch(e => console.error(e));
  toast("Removed for this day", "Undo", () => updateDoc(doc(tasksCol(), id), { deleted: false }).catch(e => console.error(e)));
}

// "Stop repeating": switch the routine off and remove this and its upcoming unfinished copies
async function stopRepeating(id) {
  const t = state.tasks.find(x => x.id === id), r = t && routineOf(t);
  state.deletingId = null;
  if (!r) return;
  try {
    await updateDoc(doc(routinesCol(), r.id), { active: false });
    await clearFuture(r.id, id);
    if (!t.done) await updateDoc(doc(tasksCol(), id), { deleted: true });
    toast("Stopped repeating", "Undo", async () => {
      await updateDoc(doc(routinesCol(), r.id), { active: true });
      await updateDoc(doc(tasksCol(), id), { deleted: false });
    });
  } catch (e) { console.error(e); toast("Couldn't change that. Try again."); }
}

function startEdit(id) {
  const t = state.tasks.find(x => x.id === id);
  if (!t) return;
  state.editingId = id; state.deletingId = null;
  state.editDraft = { text: t.text, repeat: repeatValue(routineOf(t)),
                     link: t.link?.measure || "none", target: t.link?.target || "" };
  render();
  const input = document.getElementById("edit-input");
  if (input) { input.focus(); input.setSelectionRange(input.value.length, input.value.length); }
}

async function saveEdit() {
  const t = state.tasks.find(x => x.id === state.editingId);
  const { text: raw, repeat, link: measure, target: rawTarget } = state.editDraft || {};
  state.editingId = null; state.editDraft = null;
  if (!t) { render(); return; }
  const text = (raw || "").trim();
  if (!text) { render(); toast("A task needs some words."); return; }
  const target = Math.round(Number(rawTarget));
  if (measure !== "none" && !(target >= 1 && target <= 9999)) { render(); toast("Set a target of 1 or more."); return; }
  const link = measure === "none" ? null : { app: "firma", measure, target };
  const sameLink = (a, b) => (a?.measure || null) === (b?.measure || null) && (a?.target || null) === (b?.target || null);
  const linkChanged = !sameLink(link, t.link);
  const r = routineOf(t), was = repeatValue(r);
  render();
  try {
    const change = {};
    if (text !== t.text) change.text = text;
    if (linkChanged) Object.assign(change, { link, autoOff: false });
    if (Object.keys(change).length) await updateDoc(doc(tasksCol(), t.id), change);
    if (r && repeat === "none") {
      await updateDoc(doc(routinesCol(), r.id), { active: false });
      await clearFuture(r.id, t.id);
    } else if (r && (repeat !== was || text !== r.text || !sameLink(link, r.link))) {
      await updateDoc(doc(routinesCol(), r.id), { text, days: daysFor(repeat, t), link });
      await clearFuture(r.id, t.id);                 // upcoming copies are re-made from the new pattern
    } else if (!r && repeat !== "none") {
      // Save the pattern and link this task to it in one step, so the task counts as this day's
      // copy and Utilis doesn't make a second one
      const ref = doc(routinesCol()), batch = writeBatch(db);
      batch.set(ref, {
        text, kind: t.kind, days: daysFor(repeat, t), startDate: t.date, startWeek: t.week,
        active: true, order: t.order || Date.now(), createdAt: serverTimestamp(), source: "utilis", link
      });
      batch.update(doc(tasksCol(), t.id), { routineId: ref.id });
      await batch.commit();
    }
  } catch (e) { console.error(e); toast("Couldn't save that change. Try again."); }
}

// ── Carrying unfinished tasks forward ─────────────────────────
// Moved tasks are copied into this week (day tasks land on today) and marked as moved on last
// week's list, where they still count as unfinished, so last week's record stays honest.
async function carryForward() {
  const list = state.leftover, week = thisWeekYmd(), today = ymd(new Date());
  if (!list.length) return;
  const batch = writeBatch(db);
  list.forEach((t, i) => {
    batch.set(doc(tasksCol()), {
      text: t.text, kind: t.kind, done: false, doneAt: null, week,
      date: t.kind === "day" ? today : null, order: Date.now() + i,
      createdAt: serverTimestamp(), source: "utilis", carriedFrom: t.week, link: t.link || null
    });
    batch.update(doc(tasksCol(), t.id), { carriedTo: week });
  });
  try {
    await batch.commit();
    toast("Moved " + list.length + (list.length === 1 ? " task" : " tasks") + " to this week");
  } catch (e) { console.error(e); toast("Couldn't move those. Try again."); }
}

async function letGo() {
  const batch = writeBatch(db);
  state.leftover.forEach(t => batch.update(doc(tasksCol(), t.id), { leftBehind: true }));
  try { await batch.commit(); } catch (e) { console.error(e); }
}

// ── Rendering ────────────────────────────────────────────────
const ICON_CHECK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="color:var(--on-accent)"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
const ICON_X = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
const ICON_PLUS = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
const ICON_EDIT = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16v4zM14 6l4 4"/></svg>';
const ICON_REPEAT = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 2l3 3-3 3M4 11V9a4 4 0 0 1 4-4h12M7 22l-3-3 3-3M20 13v2a4 4 0 0 1-4 4H4"/></svg>';
const ICON_FORWARD = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';
const ICON_FIRMA = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 7v10M18 7v10M3 10v4M21 10v4M6 12h12"/></svg>';
const ICON_LEFT ='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 6l-6 6 6 6"/></svg>';
const ICON_RIGHT = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>';

// ── Atrium: Firma's statues and a daily line behind the Tasks screen ───────
// fx/fy frame each statue so its figure stays in view when the picture is cropped
const STATUES = [
  { src: "images/statue-columns.webp", fx: "50%", fy: "52%" },
  { src: "images/statue-rope.webp",    fx: "62%", fy: "8%" },
  { src: "images/statue-stone.webp",   fx: "50%", fy: "20%" },
  { src: "images/statue-boulder.webp", fx: "45%", fy: "30%" },
  { src: "images/statue-runner.webp",  fx: "62%", fy: "34%" }
];
// Utilis starts two statues along from Firma, so the two apps show different statues on the same day
const statueOfDay = () => STATUES[(dayNumber() + 2) % STATUES.length];
const quoteOfDay = morningQuote;                     // the same line Firma shows today
const ICON_LAUREL = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M12 20c-4-1-7-4.5-7-9.5M12 20c4-1 7-4.5 7-9.5M5.5 14.5l-2 .5M6.5 11l-2-.5M8 17.5l-1.5 1.5M18.5 14.5l2 .5M17.5 11l2-.5M16 17.5l1.5 1.5"/></svg>';

// The statue header is kept between redraws (only its words change), so the picture never flickers
let heroEl = null, heroKey = "", lastSweep = null;
function updateHero(dayList) {
  const statue = statueOfDay();
  if (!heroEl || heroEl.dataset.src !== statue.src) {
    heroEl = document.createElement("section");
    heroEl.className = "atrium-hero";
    heroEl.dataset.src = statue.src;
    heroEl.style.setProperty("--fx", statue.fx); heroEl.style.setProperty("--fy", statue.fy);
    // The statue fades in once, when the app opens; after that it stays put even if it's
    // briefly taken off the page (going to Progress and back)
    heroEl.addEventListener("animationend", e => { if (e.target.classList.contains("hero-author")) heroEl.classList.add("settled"); });
    heroEl.innerHTML = '<img src="' + statue.src + '" alt="">' +
      '<div class="hero-text"><div class="hero-row"><h1 class="hero-eyebrow"></h1><div class="week-nav"></div></div>' +
      '<p class="hero-quote"></p><div class="hero-author"></div></div>';
    heroKey = "";
  }
  const total = dayList.length, sweep = !state.loading && total > 0 && dayList.every(t => t.done);
  const q = quoteOfDay();                             // one quote all day, whichever day or list is showing
  const dayName = DAY_NAMES[isToday(state.dayIdx) ? todayIndex() : state.dayIdx];
  const eyebrow = sweep ? ICON_LAUREL + "A clean sweep" : esc(dayName) + " · " + weekRange(state.weekStart);
  const key = eyebrow + q.text;
  if (key !== heroKey) {
    heroKey = key;
    heroEl.classList.toggle("sweep", sweep);
    heroEl.querySelector(".hero-eyebrow").innerHTML = eyebrow;
    // Re-adding the quote replays its fade-in
    const quote = heroEl.querySelector(".hero-quote"), author = heroEl.querySelector(".hero-author");
    const text = "“" + q.text + "”";
    if (quote.textContent !== text) {                 // only a new quote (a new day) fades in again
      const first = !quote.textContent;
      quote.textContent = text; author.textContent = q.author;
      quote.classList.toggle("long", q.text.length > 90);   // smaller type so long quotes fit
      if (!first) [quote, author].forEach(el => { el.style.animation = "none"; void el.offsetWidth; el.style.animation = ""; });
    }
  }
  // The week arrows sit either side of the days; only the way back to this week stays up here
  heroEl.querySelector(".week-nav").innerHTML =
    isThisWeek() ? "" : '<button class="pill-btn" data-act="thisWeek">This week</button>';

  // A laurel when the day's last task is ticked (not when opening a finished day)
  if (!state.loading) {
    const where = ymd(state.weekStart) + state.dayIdx;
    if (lastSweep && lastSweep.where === where && !lastSweep.sweep && sweep) laurelBurst();
    lastSweep = { where, sweep };
  }
}

// A laurel wreath, leaves in pairs along two stems (the first `p` of each branch in colour `on`)
function laurel(size, p, on, off, stem) {
  // Two branches rising from the bottom, leaves in pairs along each stem; the first `p` of each
  // branch (from the bottom) is "earned" and coloured
  const c = size / 2, R = size * 0.40, L = size * 0.07, W = size * 0.026, n = 11; let s = "";
  [-1, 1].forEach(side => {
    for (let k = 0; k < n; k++) {
      const t = k / (n - 1);
      const a = (90 + side * (14 + t * 140)) * Math.PI / 180;          // 90° = bottom of the circle
      const x = c + R * Math.cos(a), y = c + R * Math.sin(a);
      const dx = -Math.sin(a) * side, dy = Math.cos(a) * side;          // along the stem, towards the tip
      const nx = Math.cos(a), ny = Math.sin(a);                          // outward
      const base = Math.atan2(-dx, dy) * 180 / Math.PI;
      const fill = t <= p ? on : off, scale = 1 - t * 0.35;
      [-1, 1].forEach(o => {
        const cx = x + nx * o * W * 1.9 * scale + dx * L * 0.35, cy = y + ny * o * W * 1.9 * scale + dy * L * 0.35;
        s += '<ellipse cx="' + cx.toFixed(1) + '" cy="' + cy.toFixed(1) + '" rx="' + (W * scale).toFixed(2) + '" ry="' + (L * scale).toFixed(2) +
             '" fill="' + fill + '" transform="rotate(' + (base + o * side * -32).toFixed(1) + ' ' + cx.toFixed(1) + ' ' + cy.toFixed(1) + ')"/>';
      });
    }
  });
  const pt = deg => [c + R * Math.cos(deg * Math.PI / 180), c + R * Math.sin(deg * Math.PI / 180)].map(v => v.toFixed(1));
  const stemPath = (a0, a1, sweep) => '<path d="M' + pt(a0) + ' A' + R + ' ' + R + ' 0 0 ' + sweep + ' ' + pt(a1) + '" fill="none" stroke="' + stem + '" stroke-width="' + (size * 0.012).toFixed(2) + '" stroke-linecap="round"/>';
  return '<svg viewBox="0 0 ' + size + ' ' + size + '" width="' + size + '" height="' + size + '">' +
    stemPath(100, 248, 1) + stemPath(80, -68, 0) + s + '</svg>';
}

function laurelBurst() {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) { toast("A clean sweep. Well done."); return; }
  const el = document.createElement("div");
  el.className = "laurel-burst";
  el.innerHTML = '<div class="burst-inner">' + laurel(220, 1, "#D9B66F", "#D9B66F", "#B8954F") + '<div class="burst-text">Clean<br>sweep</div></div>';
  document.body.append(el);
  setTimeout(() => el.remove(), 2200);
}

// On phones the tasks sit on a card pulled up over the still statue: as it rises the quote fades,
// and the header turns solid once the card reaches it
const phoneQuery = matchMedia("(max-width: 899px)");
function onScroll() {
  const on = document.body.classList.contains("atrium-on") && heroEl && phoneQuery.matches;
  if (!on) { document.body.classList.remove("scrolled"); heroEl?.style.removeProperty("--cover"); return; }
  const header = document.querySelector(".app-header").offsetHeight;
  const card = document.querySelector("#app-main .atrium-card");
  const travel = Math.max(1, (card ? card.getBoundingClientRect().top + scrollY : heroEl.offsetHeight - 28) - header);
  heroEl.style.setProperty("--cover", Math.min(1, Math.max(0, scrollY / travel)).toFixed(3));
  document.body.classList.toggle("scrolled", scrollY >= travel - 2);
  return travel;
}

// Snapping open: when you're heading back up and come to rest with the card partway down the
// statue, it glides the rest of the way to the top. Scrolling down never snaps, and nothing
// moves while your finger is still on the screen.
let lastY = 0, headingUp = false, touching = false, settleTimer = null;
function onScrollSettle() {
  const y = scrollY;
  if (y < lastY - 1) headingUp = true; else if (y > lastY + 1) headingUp = false;
  lastY = y;
  clearTimeout(settleTimer);
  settleTimer = setTimeout(settle, 140);
}
function settle() {
  if (touching || !headingUp || !document.body.classList.contains("atrium-on") || !phoneQuery.matches) return;
  const travel = onScroll();
  if (travel && scrollY > 0 && scrollY < travel - 2) window.scrollTo({ top: 0, behavior: "smooth" });
}
window.addEventListener("scroll", () => { onScroll(); onScrollSettle(); }, { passive: true });
window.addEventListener("touchstart", () => { touching = true; clearTimeout(settleTimer); }, { passive: true });
window.addEventListener("touchend", () => { touching = false; clearTimeout(settleTimer); settleTimer = setTimeout(settle, 140); }, { passive: true });
window.addEventListener("touchcancel", () => { touching = false; }, { passive: true });
phoneQuery.addEventListener("change", onScroll);

// Morning screen: once a day on each device, a statue, the day's line and what's planned
const WELCOME_KEY = "utilis_welcome_day";
function maybeWelcome() {
  const today = ymd(new Date());
  if (state.loading || state.screen !== "tasks" || !isThisWeek() || localStorage.getItem(WELCOME_KEY) === today) return;
  localStorage.setItem(WELCOME_KEY, today);
  const statue = statueOfDay(), q = quoteOfDay();
  const open = state.tasks.filter(t => t.kind === "day" && t.date === today && !t.done).sort(byOrder);
  const el = document.createElement("div");
  el.className = "atrium-welcome";
  el.setAttribute("role", "dialog"); el.setAttribute("aria-label", "Good morning");
  el.style.setProperty("--fx", statue.fx); el.style.setProperty("--fy", statue.fy);
  el.innerHTML = '<img src="' + statue.src + '" alt=""><div class="inner"><div class="mark">Utilis</div>' +
    '<p class="q' + (q.text.length > 90 ? " long" : "") + '">“' + esc(q.text) + '”</p><div class="a">' + esc(q.author) + '</div>' +
    '<div class="plan"><div class="eyebrow">Today · ' + (open.length ? open.length + " to do" : "nothing planned") + '</div><ul>' +
      (open.length ? open.slice(0, 4).map(t => '<li>' + esc(t.text) + '</li>').join("") + (open.length > 4 ? '<li class="more">+' + (open.length - 4) + ' more</li>' : "")
        : '<li>Add the first thing that matters.</li>') + '</ul></div>' +
    '<button class="go">' + (open.length ? "Begin the day" : "Plan the day") + '</button>' +
    '<div class="date">' + new Date().toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" }) + '</div></div>';
  el.querySelector(".go").onclick = () => {
    el.classList.add("leaving");
    document.body.classList.remove("no-scroll");
    setTimeout(() => el.remove(), 750);
    if (!open.length) setTimeout(() => document.getElementById("add-day")?.focus(), 760);
  };
  document.body.classList.add("no-scroll");
  document.body.append(el);
  el.querySelector(".go").focus();
}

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

// The progress ring. The sidebar one always shows the week. The one at the top of the Tasks
// screen follows the Daily / Weekly switch: the chosen day's tasks, or every task in the week.
function ringFigures(s, stacked) {
  if (!stacked && state.scope === "day") {
    const d = s.perDay[state.dayIdx], date = addDays(state.weekStart, state.dayIdx);
    return { done: d.done, total: d.total, pct: d.pct, key: "day" + ymd(date),
      label: isToday(state.dayIdx) ? "Today" : DAY_NAMES[state.dayIdx],   // the date is in the header above
      aria: "Progress for the day" };
  }
  return { done: s.finished, total: s.total, pct: s.weekPct, key: "week" + ymd(state.weekStart),
    label: isThisWeek() ? "This week" : "That week", aria: "Weekly progress" };
}
const RING_LEN = 326.73;
const ringOffset = p => (RING_LEN * (1 - p / 100)).toFixed(2);
function ringHTML(s, stacked) {
  const f = ringFigures(s, stacked);
  return '<section class="ring-card' + (stacked ? " stacked" : " ring-main") + '" aria-label="' + f.aria + '" data-key="' + f.key + '" data-pct="' + f.pct + '">' +
    '<div class="ring"><svg viewBox="0 0 120 120" aria-hidden="true">' +
      '<circle cx="60" cy="60" r="52" fill="none" stroke="var(--border)" stroke-width="8"/>' +
      '<circle class="ring-prog" cx="60" cy="60" r="52" fill="none" stroke="var(--accent)" stroke-width="8" stroke-linecap="round" stroke-dasharray="' + RING_LEN + '" stroke-dashoffset="' + ringOffset(f.pct) + '" transform="rotate(-90 60 60)"/>' +
    '</svg><div class="ring-center"><span class="ring-pct">' + f.pct + '%</span><span class="ring-sub">' + (stacked ? (isThisWeek() ? "This week" : "That week") : "Done") + '</span></div></div>' +
    '<div class="ring-text">' +
      (stacked ? "" : '<span class="eyebrow">' + esc(f.label) + '</span>') +
      '<span class="ring-count">' + f.done + ' of ' + f.total + (f.total === 1 ? ' task' : ' tasks') + (stacked ? " done" : "") + '</span>' +
    '</div></section>';
}

// The ring replays: from empty when you switch to another day or to Weekly, from where it
// was when a tick changes the number; the percentage counts along with it. The animation is
// driven step by step against whatever ring is on screen, so a redraw midway doesn't cut it short.
const RING_MS = 1000, POP_MS = 700;
let ringAnim = null;   // { key, from, to, start, viewStart }
const ringEase = t => 1 - Math.pow(1 - t, 3);
const ringValueAt = (a, now) => a.from + (a.to - a.from) * ringEase(Math.min(1, (now - a.start) / RING_MS));
function animateRing() {
  const card = document.querySelector("#app-main .ring-main");
  if (!card) return;
  const key = card.dataset.key, to = Number(card.dataset.pct), now = performance.now();
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) { ringAnim = { key, from: to, to, start: 0, viewStart: 0 }; return; }
  if (!ringAnim || ringAnim.key !== key) ringAnim = { key, from: 0, to, start: now, viewStart: now };
  else if (ringAnim.to !== to) ringAnim = { ...ringAnim, from: ringValueAt(ringAnim, now), to, start: now };
  const a = ringAnim;
  // A new view: the ring swells and settles, the words rise in (picked up partway after a redraw)
  if (now - a.viewStart < POP_MS) {
    card.classList.add("ring-pop");
    card.style.setProperty("--pop-delay", -Math.round(now - a.viewStart) + "ms");
  }
  if (now - a.start >= RING_MS) return;
  const step = () => {
    if (ringAnim !== a) return;                       // a newer animation took over
    const t = performance.now(), v = ringValueAt(a, t);
    const c = document.querySelector("#app-main .ring-main");
    if (c && c.dataset.key === a.key) {
      const prog = c.querySelector(".ring-prog");
      prog.style.transition = "none";
      prog.setAttribute("stroke-dashoffset", ringOffset(v));
      c.querySelector(".ring-pct").textContent = Math.round(v) + "%";
    }
    if (t - a.start < RING_MS) setTimeout(step, 16);
  };
  step();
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

function repeatOptions(t, value) {
  const opts = t.kind === "week"
    ? [["none", "Doesn't repeat"], ["weekly", "Every week"]]
    : [["none", "Doesn't repeat"], ["daily", "Every day"], ["weekdays", "Weekdays (Mon–Fri)"], ["weekly", "Every " + DAY_NAMES[dayIndexOf(t.date)]]];
  return opts.map(([v, label]) => '<option value="' + v + '"' + (v === value ? " selected" : "") + '>' + label + '</option>').join("");
}

function taskHTML(t) {
  const id = esc(t.id);
  if (state.editingId === t.id) {
    const d = state.editDraft;
    return '<form class="task task-edit" data-id="' + id + '">' +
      '<label class="sr-only" for="edit-input">Task</label>' +
      '<input class="edit-input" id="edit-input" maxlength="200" autocomplete="off" value="' + esc(d.text) + '">' +
      '<div class="edit-row">' +
        '<label class="edit-repeat">' + ICON_REPEAT + '<span class="sr-only">Repeat</span>' +
          '<select id="edit-repeat">' + repeatOptions(t, d.repeat) + '</select></label>' +
        '<label class="edit-repeat">' + ICON_FIRMA + '<span class="sr-only">How it\'s ticked</span>' +
          '<select id="edit-link">' + [["none", "Ticked by hand"], ...Object.entries(MEASURES).map(([k, m]) => [k, m.menu])]
            .map(([v, label]) => '<option value="' + v + '"' + (v === d.link ? " selected" : "") + '>' + label + '</option>').join("") +
          '</select></label>' +
        (d.link === "none" ? "" :
          '<label class="edit-target"><span>Target</span>' +
            '<input id="edit-target" type="number" inputmode="numeric" min="1" max="9999" value="' + esc(d.target) + '">' +
            '<span>' + esc(MEASURES[d.link].unit(Number(d.target)) + (t.kind === "day" ? " that day" : " this week")) + '</span></label>') +
        '<button type="button" class="link-btn muted" data-act="cancelEdit">Cancel</button>' +
        '<button type="submit" class="save-btn">Save</button>' +
      '</div></form>';
  }
  if (state.deletingId === t.id) {
    return '<div class="task task-confirm" role="group" aria-label="Delete a repeating task">' +
      '<span class="confirm-text">' + ICON_REPEAT + ' Delete <b>' + esc(t.text) + '</b>?</span>' +
      '<div class="confirm-actions">' +
        '<button class="pill-btn" data-act="delOne" data-id="' + id + '">Just this one</button>' +
        '<button class="pill-btn danger" data-act="delAll" data-id="' + id + '">Stop repeating</button>' +
        '<button class="link-btn muted" data-act="cancelDel">Cancel</button>' +
      '</div></div>';
  }
  const r = routineOf(t), p = progressOf(t);
  const metas = (p ? '<span class="task-meta' + (p.met ? " met" : "") + '">' + ICON_FIRMA +
        esc(p.value + " of " + p.target + " " + MEASURES[t.link.measure].unit(p.target)) + '</span>' : "") +
    (r ? '<span class="task-meta">' + ICON_REPEAT + esc(repeatLabel(r)) + '</span>'
    : t.carriedTo ? '<span class="task-meta">' + ICON_FORWARD + 'Moved to the next week</span>'
    : t.carriedFrom ? '<span class="task-meta">' + ICON_FORWARD + 'From last week</span>' : "");
  const meta = metas ? '<span class="task-metas">' + metas + '</span>' : "";
  return '<div class="task' + (t.done ? " done" : "") + (t.carriedTo ? " carried" : "") + (t.done && t.id === state.justDone ? " just-done" : "") + '">' +
    '<button class="task-toggle" data-act="toggle" data-id="' + id + '" aria-pressed="' + !!t.done + '" aria-label="' + (t.done ? "Mark not done: " : "Mark done: ") + esc(t.text) + '">' +
      '<span class="check">' + ICON_CHECK + '</span><span class="task-body"><span class="task-text">' + esc(t.text) + '</span>' + meta + '</span>' +
    '</button>' +
    '<button class="task-edit-btn" data-act="edit" data-id="' + id + '" aria-label="Edit: ' + esc(t.text) + '">' + ICON_EDIT + '</button>' +
    '<button class="task-del" data-act="del" data-id="' + id + '" aria-label="Delete: ' + esc(t.text) + '">' + ICON_X + '</button>' +
  '</div>';
}

function carryHTML() {
  const n = state.leftover.length;
  if (!isThisWeek() || !n || state.loading) return "";
  const preview = state.leftover.slice(0, 3).map(t => esc(t.text)).join(" · ") + (n > 3 ? " · +" + (n - 3) + " more" : "");
  return '<section class="card carry" aria-label="Unfinished from last week">' +
    '<div class="carry-text"><div class="section-title">From last week</div>' +
    '<p class="auth-text">' + n + (n === 1 ? " unfinished task" : " unfinished tasks") + '. Bring ' + (n === 1 ? "it" : "them") + ' into this week?</p>' +
    '<p class="carry-preview">' + preview + '</p></div>' +
    '<div class="carry-actions"><button class="pill-btn" data-act="carry">Move to this week</button>' +
    '<button class="link-btn muted" data-act="letGo">Let ' + (n === 1 ? "it" : "them") + ' go</button></div></section>';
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
      '<p class="auth-text" style="margin-top:8px">You\'re signed in, but the database\'s security rules don\'t let Utilis save tasks yet. ' +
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
  return ringHTML(s, false) +
    carryHTML() +
    '<div class="segmented phone-only" role="tablist" aria-label="Task list">' +
      '<button role="tab" data-act="scope" data-scope="day" aria-selected="' + (state.scope === "day") + '">Daily</button>' +
      '<button role="tab" data-act="scope" data-scope="week" aria-selected="' + (state.scope === "week") + '">Weekly goals</button>' +
    '</div>' +
    (state.error ? errorHTML() : "") +
    // Week arrows at either end of the days. On a phone showing weekly goals the days are hidden,
    // so the week's dates sit between the arrows instead.
    '<div class="days-row">' +
      '<button class="week-arrow" data-act="prevWeek" aria-label="Previous week">' + ICON_LEFT + '</button>' +
      '<div class="days' + (state.scope === "week" ? " hide-on-phone" : "") + '">' + days + '</div>' +
      (state.scope === "week" ? '<div class="days-week phone-only">' + (isThisWeek() ? "This week · " : "") + weekRange(state.weekStart) + '</div>' : "") +
      '<button class="week-arrow" data-act="nextWeek" aria-label="Next week">' + ICON_RIGHT + '</button>' +
    '</div>' +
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
  const onTasks = state.screen === "tasks";
  document.body.classList.toggle("atrium-on", onTasks);
  document.documentElement.classList.toggle("atrium-snap", onTasks);   // phone: no bounce past the top
  if (onTasks) {
    // Only the card is redrawn: the statue stays on the page untouched, so it never flickers or
    // replays its fade-in when you switch Daily / Weekly, change day or tick a task
    updateHero(state.tasks.filter(t => t.kind === "day" && t.date === dayDate(state.dayIdx)));
    if (heroEl.parentNode !== main) { main.innerHTML = ""; main.append(heroEl); }
    [...main.children].forEach(el => { if (el !== heroEl) el.remove(); });
    heroEl.insertAdjacentHTML("afterend", '<div class="atrium-card">' + tasksScreen(s) + '</div>');
  } else {
    main.innerHTML = progressScreen(s);
  }
  document.getElementById("ring-side").innerHTML = ringHTML(s, true);
  animateRing();
  slideDays();
  document.querySelectorAll("[data-screen]").forEach(b => {
    const on = b.dataset.screen === state.screen;
    b.classList.toggle("active", on);
    if (on) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current");
  });
  if (focusedId && (focusedId.startsWith("add-") || focusedId.startsWith("edit-"))) {
    const el = document.getElementById(focusedId);
    if (el) { el.focus(); if (el.setSelectionRange) el.setSelectionRange(el.value.length, el.value.length); }
  }
  onScroll();
  maybeWelcome();
}

// ── Interaction ──────────────────────────────────────────────
// Changing week slides the days across: in from the right going forward, from the left going back.
// The app redraws a few times while the new week loads, so each redraw picks the slide up where it
// had got to rather than starting it again.
const SLIDE_MS = 340;   // the slide plus the ripple across the days
let weekSlide = null;   // { dir: 1 forward / -1 back, start }
function slideDays() {
  if (!weekSlide) return;
  const t = performance.now() - weekSlide.start;
  if (t >= SLIDE_MS) { weekSlide = null; return; }
  document.querySelectorAll("#app-main .days, #app-main .days-week").forEach(el => {
    el.classList.add(weekSlide.dir > 0 ? "slide-next" : "slide-prev");
    el.style.setProperty("--slide-delay", -Math.round(t) + "ms");
  });
}

function setWeek(start) {
  const dir = Math.sign(start - state.weekStart);
  if (dir && !matchMedia("(prefers-reduced-motion: reduce)").matches) weekSlide = { dir, start: performance.now() };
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
  else if (act === "edit") startEdit(el.dataset.id);
  else if (act === "cancelEdit") { state.editingId = null; state.editDraft = null; render(); }
  else if (act === "delOne") deleteOne(el.dataset.id);
  else if (act === "delAll") stopRepeating(el.dataset.id);
  else if (act === "cancelDel") { state.deletingId = null; render(); }
  else if (act === "carry") carryForward();
  else if (act === "letGo") letGo();
  else if (act === "day") { state.dayIdx = +el.dataset.i; state.scope = "day"; render(); }
  else if (act === "scope") { state.scope = el.dataset.scope; render(); }
  else if (act === "prevWeek") setWeek(addDays(state.weekStart, -7));
  else if (act === "nextWeek") setWeek(addDays(state.weekStart, 7));
  else if (act === "thisWeek") setWeek(mondayOf(new Date()));
});

document.getElementById("app-main").addEventListener("input", e => {
  if (e.target.classList.contains("add-input")) state.drafts[e.target.id.slice(4)] = e.target.value;
  if (e.target.id === "edit-input" && state.editDraft) state.editDraft.text = e.target.value;
  if (e.target.id === "edit-target" && state.editDraft) state.editDraft.target = e.target.value;
});
document.getElementById("app-main").addEventListener("change", e => {
  if (e.target.id === "edit-repeat" && state.editDraft) state.editDraft.repeat = e.target.value;
  if (e.target.id === "edit-link" && state.editDraft) {
    const d = state.editDraft, t = state.tasks.find(x => x.id === state.editingId);
    d.link = e.target.value;
    if (d.link !== "none" && t) d.target = suggestTarget(d.text, d.link, t.kind);
    render();
  }
});

document.getElementById("app-main").addEventListener("submit", e => {
  if (e.target.closest(".task-edit")) { e.preventDefault(); saveEdit(); return; }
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
    '<a class="menu-item" role="menuitem" href="../health-tracker/">Open Firma</a>' +
    '<button class="menu-item" role="menuitem" data-signout>Sign out</button>';
  accountMenu.classList.toggle("hidden", !open);
  accountBtn.setAttribute("aria-expanded", String(open));
});
document.addEventListener("click", e => {
  if (e.target.closest("[data-signout]")) { closeMenu(); doSignOut(); return; }
  if (!e.target.closest("#account-menu")) closeMenu();
});
document.addEventListener("keydown", e => {
  if (e.key !== "Escape") return;
  closeMenu();
  if (state.editingId || state.deletingId) { state.editingId = null; state.editDraft = null; state.deletingId = null; render(); }
});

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

// ── Accounts (same flow and same accounts as Firma) ──────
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
        '<div class="auth-hint">' + (signup ? "Invite-only — use the email you were invited with." : "Already use Firma? Sign in with the same email and password.") + '</div>' +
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
    '<div class="auth-mark">Utilis</div><div class="auth-sub serif">Your week, one task at a time.</div>' +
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

// Same invite check as Firma: a verified email on the invites list (admins can list it).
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
  watchRoutines();
  watchWeek();
}

async function doSignOut() {
  const synced = await Promise.race([
    waitForPendingWrites(db).then(() => true),
    new Promise(r => setTimeout(() => r(false), 3000))
  ]);
  if (!synced && !confirm("Some changes haven't synced yet because you're offline. If you sign out now they'll be lost. Sign out anyway?")) return;
  [unsubscribeTasks, unsubscribePrev, unsubscribeRoutines, unsubscribeWorkouts].forEach(u => u && u());
  Object.keys(localStorage).filter(k => k.startsWith("utilis_")).forEach(k => localStorage.removeItem(k));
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
