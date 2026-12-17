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
