# Decisions

## What it must do

- Plan days and weeks, bigger goals, habits and upskilling. Meals and shopping were built, then dropped on 30 December 2026: not needed.
- Upskilling is a list on the Day page to tick off, with a time. A Study page and then a Learn page with a log were built and dropped on 31 December 2026: writing down what was learned served no purpose.
- Show a day as a list beside the hours. Drag from the list to the hours to give something a time.
- Show events from Google or Apple calendars.
- Send reminders on the Mac and the phone.
- Show bills and paydays from Headroom.
- Carry unfinished things over to the next day.
- Cost nothing.

## Look

Diary layout: two facing pages, a big date, tabs down the side. White pages and plain buttons. Soft colours show what kind of thing an entry is. Finished things fade. Red only means today and now. Little explanatory text.

## Can each part be free? (checked 30 December 2026, from official pages; nothing built or tested yet)

| Part | Free? | How |
| --- | --- | --- |
| Google calendar | Yes | Paste the calendar's "secret address in iCal format". Read only. A small server function has to fetch it, because Google's calendar file sends no header allowing other sites to read it. Work accounts may hide this address. |
| Apple calendar | Yes, with a catch | A shared iCloud link only exists if the calendar is made public, so anyone holding the link can read it. The alternative is an app-specific password kept on the server. |
| Reminders | Yes | Web push. On an iPhone the app must be added to the Home Screen (iOS 16.4 or later) and notifications allowed. No Apple developer membership needed. A job that runs each minute uses about 45,000 of the 500,000 free function calls a month. |
| Headroom | Yes | Simplest if the planner uses Headroom's Supabase project: same sign-in, and it can read the user's own bills and settings. |
| Storage and hosting | Yes | Supabase free plan and Vercel Hobby, as Headroom. Supabase allows two active free projects and pauses quiet ones after about a week, which is another reason to share one project. |

Calendar links and passwords are secrets: keep them on the server, never in the page or this repo.

## Settled on 30 December 2026

- The name is Legroom.
- It shares Headroom's Supabase project, in its own table.
- The calendar to connect is Google Calendar.
- An unfinished thing carries over whether or not it had a time. Ticking it stops that, so things on the hours have a tick circle too.

- Online at https://legroom-planner.vercel.app, on Vercel's free plan. Every push to `main` goes live.
- This repo and Headroom's are public. Names and amounts in tests and pictures are made up; never put real ones in.

## Google Calendar, both ways (1 January 2027)

- Connecting makes a calendar called Legroom in the person's own Google account. Things with a time go there, and changes made there come back. The main calendar is only read, and its events show on the hours. Nothing in it is ever changed, and the Legroom calendar can be hidden or deleted in one go.
- That split also keeps Google's permission small: Legroom may change only calendars it made itself.
- The function `gcal` does it, every five minutes and straight after a change made in Legroom. It keeps how each thing looked when both sides last agreed, so it knows which side changed. A new title on one side and a new time on the other are both kept; for the same part, the newest wins. Something deleted on either side goes from both.
- From a week ago to a year ahead. Repeating things go 30 days ahead, as single events, so one day can be moved or deleted in Google on its own. Repeating events made in the Legroom calendar come in the same way.
- The to-do list, goals, habits, ticks and colours stay in Legroom. Taking the time off something already in Google makes it an all-day event there.
- If Google can't be reached, refuses, or the Legroom calendar is gone, nothing is deleted in Legroom.
- Several Google accounts can be connected. The first holds the Legroom calendar. The rest are only read, so Google is asked for less. If the first is removed, the next account connected takes its place, even one that was only read until then.
- An event that is in two accounts, like a meeting both are invited to, shows once.
- Calendars added by link still work, for calendars that belong to someone else. Adding the main calendar both ways shows its events twice.

## Logo

Built like Headroom's: a white body part, an amber bar, and the gap between them. Headroom is a head under a ceiling; Legroom is a bent leg behind the seat in front. Same margins, bar and gap, with green in place of blue. The icon in `public/sw.js` is a 96px copy.

## Claude

One connector for both apps, because Claude's free plan allows one. It is the Edge Function `supabase/functions/mcp`, it uses Legroom's own rules from `src/model.ts`, and Headroom's code is untouched.

- Sign-in is Supabase's OAuth server with the person's existing Google account. The approval box is in Legroom at `/connect`. No open registration: Claude is added by hand as the only app, as a public client with no secret, returning to `https://claude.ai/api/mcp/auth_callback`.
- Claude reaches the connector at `https://legroom-planner.vercel.app/mcp`; `vercel.json` passes it on to the function, so Claude shows Legroom's name and not the Supabase project code.
- Google sign-in goes straight from each app to Google and back (an ID token with a nonce), so Google shows the app's address. A new address must be added to the Google Cloud client first. Supabase's own sign-in page would need a paid plan to rename.
- The function checks every request itself, so Verify JWT is off for it. Everything it reads and writes goes through the person's own sign-in and the usual database rules.
- Savings goals can be seen, added and changed, but not deleted. They are Headroom's own `goal` and `save` rows, written through its `push`. Giving a new total saved adds a saving dated today, or takes the difference off the newest savings first. A saving plan is given to Claude's tools as an amount for each month and kept as Headroom's own periods, in the goal's `plan`. It stays as it is unless a new one is given. A starting amount is the goal's `initial`: making one moves recorded savings into it, oldest first. `money_start` sets Headroom's start date. `money_see` gives what is left to spend, worked out by Headroom's own `engine.ts` from the same records. `src/headroom.test.sql` is a copy of Headroom's database rules for the tests.
- Budget categories can be seen, added, changed and removed. Each change is made to the whole budget and saved by Headroom's own `setLimit` and `changes`, so it matches an edit in the app. A limit starts from the current month. A category in use is only removed once its entries and bills have somewhere of the same type to go.
- Headroom entries can be added but not changed or deleted, apart from moving when their category is removed, because Headroom keeps no copy of what is deleted.
- Dates and times are UK ones.
- Deploy by pasting `npx rolldown supabase/functions/mcp/index.ts --format esm --minify --platform neutral`.
