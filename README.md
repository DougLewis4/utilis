# Cadence — weekly tasks

Daily tasks and weekly goals, with a running percentage for the week. Works on phone and
desktop, installs to the home screen, and keeps working offline.

Cadence is the second app in a family with **Vitruvius** (the fitness tracker). The two are
built the same way so they can grow into one "operating system":

| Shared piece | How it's shared today | Next step |
|---|---|---|
| **Accounts** | Same Firebase project (`fitness-tracker-11a95`): one email + password and one invite list for both apps. | — |
| **Data** | Each app keeps its own collection under `users/{uid}/…` in the same database (Vitruvius: `workouts`, `bodyweight`, …; Cadence: `tasks`). | Let the apps read each other's collections, e.g. a logged workout ticks off a "Work out" goal. |
| **Web address** | Both live on `douglewis4.github.io` (Vitruvius at `/health-tracker/`, Cadence at `/cadence/`), so signing in to one signs you in to the other in that browser. | A home page at `douglewis4.github.io` that links every app. |
| **Look** | `theme.css` holds the colours, fonts and corner sizes, under the same names Vitruvius's `styles.css` uses. | Move `theme.css` to its own small repo and have both apps load it from there, so one edit rebrands both. |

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
| `source` | Which app made it (`"cadence"`) — lets other apps add tasks later and stay traceable |

## Database rule needed

[`firestore.rules`](firestore.rules) is the backup copy of the security rules for the whole
app family. One rule covers everything under `users/{uid}/…`, so a signed-in, verified, invited
person can read and write their own data in any app, and a new app needs no rule change.

The live rules are whatever is pasted into Firebase console → Firestore Database → Rules. When
you change them, change this file too, so the two stay the same.

If the live rules don't cover `tasks`, the app shows a "Database needs one change" card
instead of tasks.

## Run it locally

```bash
python3 -m http.server 8766
```

Then open http://localhost:8766.
