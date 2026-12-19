# My Personal Dashboard

| Page | What it is |
|---|---|
| `index.html` | Home: a card for each project, plus a (+) card to create a new one |
| `qa.html` + `app.js` | Project 1, the QA Dashboard |
| `project.html` + `project.js` | A project you created: build your own tables (name + attributes), add rows and columns, see charts drawn from them |

All pages share `styles.css` and get their data from PostgreSQL through `server.py`.

| Table | Holds |
|---|---|
| `manual_testing` | Manual testing releases |
| `performance_testing` | Performance testing projects |
| `targets` | Future targets |
| `projects`, `project_tables`, `project_rows`, `project_targets` | Your own projects. A table's attributes and its rows are stored as JSON |

## First-time setup

Needs PostgreSQL and Python with `pip install "psycopg[binary]"`. 

1. Create a file named `.env` in this folder (git ignores it, so the password is never committed):

```
PGPASSWORD=your-postgres-password
PGUSER=postgres
PGHOST=localhost
PGPORT=5432
PGDATABASE=qa_dashboard
```

2. In a PowerShell window, in this folder, create the database (each command asks for the password):

```powershell
$pg = "C:\Program Files\PostgreSQL\18\bin"
& "$pg\createdb.exe" -U postgres qa_dashboard
& "$pg\psql.exe" -U postgres -d qa_dashboard -f db/schema.sql -f db/seed.sql
```

`db/seed.sql` imports the original rows once. It skips any table that already has rows.

Already set up before projects or sharing were added? Run only `db/schema.sql` again. It adds the new tables and leaves existing data alone.

## Run

```powershell
python server.py
```

Open http://127.0.0.1:8000. Opening `index.html` directly no longer works, because the data comes from the server.

There is no login, so the server only accepts connections from this computer.

## Sharing a project (view only)

Every project card on the home page has a **Share** button. It gives a link that shows only that project's Overview, Activities and Future Targets, with no way to edit.

`server.py` runs two servers:

| Port | What | Who can reach it |
|---|---|---|
| 8000 | The full app, with editing | Only this computer. Never share or tunnel this port |
| 8001 | Share links only: view-only pages and that one project's data | This computer, plus anyone you give a link to, once a tunnel points at it |

To let people on the internet open your links:

1. Start a tunnel to port **8001**, for example `cloudflared tunnel --url http://localhost:8001` (free, no account; it prints an `https://….trycloudflare.com` address that changes each time you start it) or `ngrok http 8001`.
2. Put that address in `.env`: `SHARE_URL=https://your-address.trycloudflare.com`
3. Restart `python server.py`. Share links now start with that address.

Links work only while your PC, `server.py` and the tunnel are running. Each link is a long random code, so it can't be guessed. If the tunnel address changes, your old links stop working and you have to share new ones.

## Test

`python test_server.py` (also uses `.env`) checks the API in a temporary schema and leaves your data alone.
