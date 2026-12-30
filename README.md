# Legroom

A personal diary-style planner. For one person, Mac first, phone too, at no cost. It uses the same Supabase project and sign-in as Headroom.

- `design/pages.html`: the approved design, every page for Mac and phone.
- `docs/decisions.md`: what the app must do, and how each part can work for free.

## Built so far

The Day page: to-dos, habits, carrying over, hours with dragging, and Headroom's bills. The other tabs are switched off until they are built. Entries are saved in the browser, and sync once someone signs in.

## Run it

```bash
npm install
npm run dev
```

`npm test` runs the checks, including the database rules on a local copy of Postgres. `.env.local` needs `VITE_SUPABASE_URL` and `VITE_SUPABASE_KEY`, the same values as Headroom.

## Before signing in works

1. Run `supabase/migrations/20261230200000_planner.sql` in the Supabase project. It adds the planner's own table and leaves Headroom's alone.
2. Allow the app's address under Authentication, URL Configuration, Redirect URLs.
