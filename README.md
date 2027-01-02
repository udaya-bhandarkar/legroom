# Legroom

A planner that looks like a paper diary: today's list on the left, the hours on the right.

**[Open Legroom](https://legroom-planner.vercel.app)**. It works without an account, and nothing leaves your browser unless you sign in.

![The Day page: a list of things to do beside the hours of the day](docs/screens/day.png)

*Everything in these pictures is made up.*

## What it does

**Day.** Drag something from the list to the hours to give it a time. Whatever isn't finished carries over to the next day.

**Week.** The same things across seven days. Drag them to another day or time.

![The Week page: seven days side by side](docs/screens/week.png)

**Goals** are made of steps. A step with a date also shows on its day, and the bar fills as steps are ticked.

![The Goals page: a goal with its steps and this week](docs/screens/goals.png)

**Habits** are ticked each day, with five weeks to look back on.

![The Habits page: five weeks of squares for each habit](docs/screens/habits.png)

**On a phone** the list and the hours are one tap apart.

<img src="docs/screens/phone.png" width="280" alt="Legroom on a phone">

Things can also repeat on chosen weekdays. Signed in, Legroom shows events from Google Calendar, sends reminders, and lists bills and paydays from [Headroom](https://github.com/udaya-bhandarkar/headroom), its sister app for budgets.

## Try it

1. Open [Legroom](https://legroom-planner.vercel.app) and add a few things to do.
2. Drag one across to the hours.
3. Open Goals, make one, and give a step a date. It turns up on that day.

## Works with Claude

Legroom has a connector (an MCP server) that lets Claude see and change both apps. You can say "move my run to Saturday morning", "add £12.50 at Tesco" or "how much is left this month?". It signs in as you, so it can only reach your own things, and it uses the apps' own rules so its answers match the screen. The code is in `supabase/functions/mcp`. Connections are added by hand, so it isn't open to everyone.

## How it is built

React, TypeScript and Vite. Supabase for sign-in, sync, reminders and the connector, hosted on Vercel, all on free plans.

- **Works offline first.** Every change is saved in the browser, then synced. The newest change to a thing wins everywhere.
- **Private calendar links and Google's keys stay on the server.** Devices can add or remove one, but never read it back.
- **Tested against the real database rules,** on a local copy of Postgres.

The first design is in `design/pages.html`, and the reasons behind the choices are in `docs/decisions.md`.

## Run it

The connector and its tests use Headroom's own calculations, so both projects sit side by side:

```bash
git clone https://github.com/udaya-bhandarkar/headroom.git ledger-2027
(cd ledger-2027 && npm install)
git clone https://github.com/udaya-bhandarkar/legroom.git
cd legroom
npm install
npm run dev
npm test
```

`.env` holds the Supabase address and publishable key, the same as Headroom's. Both are public; never put a secret key there.

## Supabase setup

Done on 30 December 2026 in Headroom's project:

1. Ran `supabase/migrations/20261230200000_planner.sql`. It adds the planner's own table and leaves Headroom's alone.
2. Allowed `http://localhost:5210/` under Authentication, URL Configuration, Redirect URLs. A hosted address needs adding there too.

3. Ran `supabase/migrations/20261230230000_planner_calendars.sql`. It turns on Supabase's free `http` extension, which fetches the calendar, and adds a table for the private calendar links. Devices can add or remove a link but never read it back.

For Google Calendar accounts (not needed for calendars added by link):

1. In Google Cloud, in the project that holds the sign-in client, turn on the Google Calendar API.
2. Under Google Auth Platform, Data Access, add the scope `calendar.events.owned.readonly`. Under Audience, publish the app. While it is in testing, Google ends each connection after seven days. Google may show an "unverified app" warning when connecting, which is expected for an app of your own.
3. Under Clients, open the client that signs people in and check that the site's address, with a `/` at the end, is under Authorised redirect URIs. Make a client secret there, and add it in Supabase under Edge Functions, Secrets, as `GOOGLE_CLIENT_SECRET`. Never put it in this repo.
4. Add an Edge Function named `gcal`, with "Verify JWT" turned off. Paste in what `npx rolldown supabase/functions/gcal/index.ts --format esm --minify --platform neutral` prints.
5. Run `supabase/migrations/20270101220000_planner_google.sql`, `20270102010000_planner_google_more.sql` and `20270102120000_planner_google_read_only.sql`, and deploy the `mcp` function again so Claude sees events too.
6. In Legroom's account box, choose Connect Google Calendar and tick the calendar box on Google's page. More accounts can be connected the same way.

For reminders:

4. Add an Edge Function named `remind` from `supabase/functions/remind/index.ts`, with "Verify JWT" turned off.
5. Run `supabase/migrations/20261231000000_planner_reminders.sql`. It turns on the free `pg_cron` extension.

Each device works out its own reminders for the next 30 days and leaves the list on the server, so Legroom has to be opened at least once a month. The function makes its own signing key the first time it runs; nobody needs to see it.

The `mcp` function lets Claude see and add things in both apps. Its sums come from Headroom's `src/engine.ts`, `src/figures.ts`, `src/goals.ts` and `src/sync.ts`, so the Headroom project must sit beside this one, in a folder named `ledger-2027`. Deploying packs those files in: deploy the function again after changing them.
