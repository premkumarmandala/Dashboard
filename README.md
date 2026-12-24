# My Personal Dashboard

| Page | What it is |
|---|---|
| `login.html` + `login.js` | The login page |
| `index.html` + `home.js` | Home: a card for each project, plus a (+) card to create a new one |
| `qa.html` + `app.js` | Project 1, the QA Dashboard |
| `project.html` + `project.js` | A project you created: build your own tables (name + attributes), add rows and columns, rename any of them, see charts drawn from them |

All pages share `styles.css` and get their data from PostgreSQL through `server.py`. Chart.js, the Lucide icons and the fonts are copies in `vendor/` (pinned versions, checked against npm's published checksums when downloaded), so the pages load nothing from other websites.

| Table | Holds |
|---|---|
| `manual_testing` | Manual testing releases |
| `performance_testing` | Performance testing projects |
| `targets` | Future targets |
| `projects`, `project_tables`, `project_rows`, `project_targets` | Your own projects. A table's attributes and its rows are stored as JSON |
| `qa_share` | The share link of Project 1 |

## First-time setup

Needs PostgreSQL and Python, then `pip install -r requirements.txt`.

1. Create a file named `.env` in this folder (git ignores it, so passwords are never committed). These are the database owner's details:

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

3. Create the two limited database users the servers log in as: `python server.py create-db-users`. It saves their random passwords in `.env`.

Already set up before? Run `db/schema.sql` again (it adds new tables and columns and leaves your data alone), then step 3 if `.env` has no `APP_DB_USER` yet.

## Using Supabase instead of a local PostgreSQL

Supabase is hosted PostgreSQL, so only the database moves. The pages still talk to `server.py`, and `server.py` talks to the database. Supabase's own API and keys are not used.

1. On supabase.com, create a project in the region nearest you (each request opens a new connection to it). Keep the database password.
2. Click **Connect** and pick **Session pooler** (the Direct connection needs IPv6). Put its host and user in `.env` in place of the local values:

```
PGHOST=aws-0-ap-south-1.pooler.supabase.com
PGPORT=5432
PGDATABASE=postgres
PGUSER=postgres.your-project-ref
PGPASSWORD=your-supabase-database-password
PGSSLMODE=require
```

Use port 5432 (session mode), not 6543.

3. Create the tables (asks for the database password):

```powershell
$pg = "C:\Program Files\PostgreSQL\18\bin"
$db = "host=YOUR-PGHOST port=5432 dbname=postgres user=postgres.your-project-ref sslmode=require"
& "$pg\psql.exe" $db -f db/schema.sql -f db/seed.sql
```

To bring your current data instead of the seed rows: before step 2, while `.env` still points at the local database, run `python server.py backup`. In step 3, run only `-f db/schema.sql`, then copy the rows one table at a time, parents first (it asks for the password for each table):

```powershell
foreach ($t in "manual_testing", "performance_testing", "targets", "projects", "project_tables", "project_rows", "project_targets", "qa_share") {
    & "$pg\pg_restore.exe" --data-only -t $t -t "${t}_id_seq" -d $db backups\qa_dashboard-YYYYMMDD-HHMMSS.dump
}
```

4. Run `python server.py create-db-users`. On Supabase it also:
   - saves the user names with your project ref (`dashboard_app.your-project-ref`) when you connect through the pooler
   - removes the Data API's access (`anon`, `authenticated`) to these tables, so nobody can read them with the project's public key
   - lets the two users past the row-level security Supabase turns on for new tables (with no rules, it hides every row). The table rights are still what limit them.

Then start the server as usual. Backups work the same way. `python test_server.py` stops with "search_path not applied" if the pooler drops its settings: if so, run it against your local database or Supabase's Direct connection.

## Run

```powershell
python server.py
```

The first time, it asks you to choose a login password (at least 12 characters). Then open http://127.0.0.1:8000 and log in.

- Change the password: `python server.py set-password`, then restart the server.
- A login lasts 12 hours. Restarting the server logs you out.
- After 5 wrong passwords in a minute, logging in is blocked for the rest of that minute.

## Sharing a project (view only)

Every project card on the home page has a **Share** button. It gives a link that shows only that project's Overview, Activities and Future Targets, with no way to edit. In the same window you can:

- **Reset link**: makes a new link. The old one stops working for everyone who has it.
- **Link works until**: the last day the link works. Leave it empty for no end date.

`server.py` runs two servers:

| Port | What | Who can reach it |
|---|---|---|
| 8000 | The full app, with editing, behind the login | Only this computer. Never share or tunnel this port |
| 8001 | Share links only: view-only pages and that one project's data | This computer, plus anyone you give a link to, once a tunnel points at it |

To let people on the internet open your links:

1. Start a tunnel to port **8001**, for example `cloudflared tunnel --url http://localhost:8001` (free, no account; it prints an `https://….trycloudflare.com` address that changes each time you start it) or `ngrok http 8001`.
2. Put that address in `.env`: `SHARE_URL=https://your-address.trycloudflare.com`. It must start with `https://`, or the server won't start.
3. Restart `python server.py`. Share links now start with that address.

Links work only while your PC, `server.py` and the tunnel are running. Each link is a long random code, so it can't be guessed. If the tunnel address changes, your old links stop working and you have to share new ones.

## How it is protected

- **Login** on port 8000, with the password stored only as a scrypt hash. The cookie can't be read by scripts and isn't sent by other websites.
- Port 8000 answers only requests addressed to `127.0.0.1` or `localhost`, so a malicious website can't reach it through your browser (DNS rebinding).
- The servers log into PostgreSQL as `dashboard_app` (read and write these tables only) and `dashboard_share` (read only), never as the owner. The server refuses to start as a superuser.
- The share port can't change anything, rate-limits each visitor (120 requests a minute), and checks a share code before touching the database.
- Both servers cap open connections (50) and database connections, and close silent connections after 20 seconds.
- Every response sends security headers: a Content-Security-Policy that allows only this site's own files, no framing by other sites, no referrer. API answers are never cached.
- The API checks what it saves: attribute names and types, value types and lengths. Database error details go to the log, not the browser.

## Logs

`logs/access.log` records every request and login, on both ports. It keeps 5 files of 1 MB each. Share codes are replaced with `<code>`. Behind a Cloudflare tunnel it records the visitor's real IP.

## Backups

`python server.py backup` saves the whole database to `backups/` with `pg_dump` and keeps the newest 30 copies. It uses the owner account from `.env`.

To run it every evening at 9 pm, in a PowerShell window in this folder:

```powershell
$action = New-ScheduledTaskAction -Execute (Get-Command python).Source -Argument "server.py backup" -WorkingDirectory $PWD
Register-ScheduledTask -TaskName "Dashboard backup" -Action $action -Trigger (New-ScheduledTaskTrigger -Daily -At 9pm)
```

To restore a backup into a new, empty database:

```powershell
& "C:\Program Files\PostgreSQL\18\bin\pg_restore.exe" -U postgres -d qa_dashboard backups\qa_dashboard-YYYYMMDD-HHMMSS.dump
```

`backups/` and `logs/` are in `.gitignore`: they hold all your data and your visitors' IPs.

## Running it on Zoho Catalyst AppSail

Catalyst Slate only hosts files, so the pages load there but can't log in or load data. AppSail runs `server.py` itself. It gives the app one HTTPS address on the internet, and that address carries both the app (behind the login) and the share links. It needs the database on Supabase (above), reached through the **Session pooler**.

1. `python server.py build-appsail` puts what AppSail needs in `appsail/`: `server.py`, the pages and a Linux build of the dependencies. It never copies `.env`, backups or logs. Run it again after every change.
2. In a terminal, in this folder, deploy it. Pick your org and **Python 3.12** when it asks:

```powershell
cd appsail
catalyst deploy appsail --name dashboard --build-path "$PWD" --command "python3 -u server.py"
```

3. In the Catalyst console, open the AppSail service, copy its URL, and add these environment variables. Copy the passwords and the hash from `.env`. Never add `PGUSER` or `PGPASSWORD`, the owner account:

| Variable | Value |
|---|---|
| `PGHOST` | the Session pooler host, e.g. `aws-0-eu-west-1.pooler.supabase.com` |
| `PGPORT`, `PGDATABASE`, `PGSSLMODE` | `5432`, `postgres`, `require` |
| `APP_DB_USER`, `SHARE_DB_USER` | `dashboard_app.your-project-ref`, `dashboard_share.your-project-ref` |
| `APP_DB_PASSWORD`, `SHARE_DB_PASSWORD`, `DASHBOARD_PASSWORD_HASH` | from `.env` |
| `SHARE_URL` | the AppSail URL, `https://…` |

4. Deploy again (step 2) or restart the service. The first start fails until the variables are set.

On AppSail the editing app is on the internet, protected by the login over HTTPS: use a long password. Logins live in memory, so a restart or a redeploy logs you out. Requests are logged to AppSail's logs, not to `logs/`.

## Running it for real

- Settings set as real environment variables override `.env`. On a server, put the passwords there (or in the host's secret store) instead of in a file.
- `PGPASSWORD` (the owner account) is only needed for setup, tests and backups. The running servers use the two limited users.
- If this GitHub repository is public, `db/seed.sql` publishes the QA release figures. Make the repository private if that matters. Making it private now doesn't remove them from copies made earlier.

## Test

`python test_server.py` (also uses `.env`) checks the API, the login and the share links in a temporary schema, and leaves your data alone.
