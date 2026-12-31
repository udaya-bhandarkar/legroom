# Legroom

A personal diary-style planner. For one person, Mac first, phone too, at no cost. It uses the same Supabase project and sign-in as Headroom.

- `design/pages.html`: the approved design, every page for Mac and phone.
- `docs/decisions.md`: what the app must do, and how each part can work for free.

## Built so far

The Day page: to-dos, habits, carrying over, hours with dragging, Headroom's bills, and Google calendars (read only).

The Week page: the same things across seven days. Drag anything of your own to another day or time, or to the all-day row. Click a day to open it.

The Goals page: each goal has steps, and its bar fills as they are ticked. A step is a to-do, so one with a date also shows on that day.

The Habits page: tick today on the left, see five weeks on the right. Click a past square to correct it.

Upskilling is a list on the Day page, under To do. Tick things off, and drag them to the hours or open them to say from when to when.

Things can repeat on chosen weekdays. Changing one asks whether to change that day only or every later one too. A missed repeat does not carry over. The other tabs are switched off until they are built. Entries are saved in the browser, and sync once someone signs in.

## Run it

```bash
npm install
npm run dev
```

`npm test` runs the checks, including the database rules on a local copy of Postgres. `.env` holds the Supabase address and publishable key, the same as Headroom's. Both are public; never put a secret key there.

## Supabase setup

Done on 30 December 2026 in Headroom's project:

1. Ran `supabase/migrations/20261230200000_planner.sql`. It adds the planner's own table and leaves Headroom's alone.
2. Allowed `http://localhost:5210/` under Authentication, URL Configuration, Redirect URLs. A hosted address needs adding there too.

3. Ran `supabase/migrations/20261230230000_planner_calendars.sql`. It turns on Supabase's free `http` extension, which fetches the calendar, and adds a table for the private calendar links. Devices can add or remove a link but never read it back.

For reminders:

4. Add an Edge Function named `remind` from `supabase/functions/remind/index.ts`, with "Verify JWT" turned off.
5. Run `supabase/migrations/20261231000000_planner_reminders.sql`. It turns on the free `pg_cron` extension.

Each device works out its own reminders for the next 30 days and leaves the list on the server, so Legroom has to be opened at least once a month. The function makes its own signing key the first time it runs; nobody needs to see it.

The `mcp` function lets Claude see and add things in both apps. Its sums come from Headroom's `src/engine.ts`, `src/figures.ts`, `src/goals.ts` and `src/sync.ts`, so the Headroom project must sit beside this one as `../ledger-2027`. Deploying packs those files in: deploy the function again after changing them.
