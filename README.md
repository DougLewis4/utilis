> **Moved.** Utilis is now part of Vitruvius, at vitruvius.douglewis.io. This address only shows a "We've moved"
> page, which sends unsent changes, signs the device out and clears it. The old app is at the tag `before-move`.

# Utilis — weekly tasks

Daily tasks and weekly goals, with a running percentage for the week. Works on phone and
desktop, installs to the home screen, and keeps working offline.

Utilis is part of the **Vitruvius** app family, alongside **Firma** (workouts). The family shares
one login, one database, one web address and one look. The shared pieces (the theme, the security
rules and the house rules) live in [DougLewis4/shared](https://github.com/DougLewis4/shared): start
with its `FAMILY.md`.

- **Look:** Utilis loads the family theme from `../shared/theme.css`, then its own `styles.css`.
- **Data:** Utilis keeps its data in `users/{uid}/tasks` (below).

## Where the data lives

Each task is one document in `users/{uid}/tasks/{id}`:

| Field | Meaning |
|---|---|
| `text` | What the task says |
| `kind` | `"day"` (belongs to one day) or `"week"` (a goal for the whole week) |
| `date` | The day, as `YYYY-MM-DD` (day tasks only; `null` for weekly goals) |
| `week` | The Monday the week starts on, as `YYYY-MM-DD` |
| `done`, `doneAt` | Whether it's checked off, and when |
| `order`, `createdAt` | Sort order and creation time |
| `source` | Which app made it (`"utilis"`) — lets other apps add tasks later and stay traceable |
| `routineId` | For a repeating task: the routine it belongs to (see below) |
| `deleted` | `true` for a repeating task's copy removed with "Just this one" (kept, hidden, so it isn't made again) |
| `carriedTo` | On last week's list: the week an unfinished task was moved to (it still counts as unfinished there) |
| `carriedFrom` | On the new week's copy: the week it came from |
| `link`, `autoDone`, `autoOff` | For goals that count from Firma (see below) |
| `leftBehind` | `true` when last week's unfinished task was let go instead of moved |

### Repeating tasks

Each repeating task has a pattern in `users/{uid}/routines/{id}`:

| Field | Meaning |
|---|---|
| `text`, `kind` | What the task says, and `"day"` or `"week"` |
| `days` | For day tasks, which days it repeats on (0 = Monday … 6 = Sunday); `null` for weekly goals |
| `startDate`, `startWeek` | Where it started. The task it was made from is that day's copy; copies start after it |
| `active` | `false` once "Stop repeating" is chosen |

When a week is viewed (this week or later, never past weeks), Utilis makes the copies that week is
missing. Copies have fixed names (`r_<routine>_<date>` or `r_<routine>_<week>`) and are only created
if no device has made them already, so two devices can't double up. Changing a pattern removes its
upcoming unfinished copies, which are then re-made from the new pattern; finished copies and copies
removed with "Just this one" are never touched.

### Goals that count from Firma

A task can be linked to Firma in its edit box ("Counts Firma workouts" or "Counts Firma cardio
minutes") with a target. It's stored on the task as `link: { app: "firma", measure: "workouts" |
"cardio", target }`. Utilis reads (never writes) `users/{uid}/workouts` for the week on screen:
day tasks count that day, weekly goals count the whole week. It shows "3 of 4 workouts" and ticks
the task when the target is met (`autoDone: true`), unticking it again if a workout is deleted.
Ticking by hand always wins: `autoOff: true` marks a met goal the user unticked, so it isn't
re-ticked. Repeating and carried-forward tasks keep their link.

### Carrying tasks forward

On the current week, Utilis offers to move last week's unfinished tasks (not repeating ones, which
come back on their own). Moving copies them into this week (day tasks land on today) and marks the
originals with `carriedTo`.

## Database rules

The security rules for the whole family are backed up in the shared repo (`firestore.rules`). One
rule covers everything under `users/{uid}/…`, so Utilis needs no rule of its own. If the live
rules ever stop covering `tasks`, the app shows a "Database needs one change" card instead of tasks.

## Run it locally

Serve the folder that holds both `utilis/` and `shared/`, so the shared theme loads the same way
it does online:

```bash
cd .. && python3 -m http.server 8770
```

Then open http://localhost:8770/utilis/.
