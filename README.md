# Dashboard
QA Dashboard

The page (`index.html`, `app.js`, `styles.css`) gets its data from PostgreSQL through `server.py`.

| Table | Holds |
|---|---|
| `manual_testing` | Manual testing releases |
| `performance_testing` | Performance testing projects |
| `targets` | Future targets |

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

## Run

```powershell
python server.py
```

Open http://127.0.0.1:8000. Opening `index.html` directly no longer works, because the data comes from the server.

There is no login, so the server only accepts connections from this computer.

## Test

`python test_server.py` (also uses `.env`) checks the API in a temporary schema and leaves your data alone.
