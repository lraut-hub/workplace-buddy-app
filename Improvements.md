TASK
This is a small change request for the existing app. Apply only the changes below. Do not rebuild or refactor anything else, and keep all current behavior that is not mentioned. If ARCHITECTURE.md conflicts with this request, this request wins. Update ARCHITECTURE.md only where these changes affect it.

A. REMOVE HR REDUNDANCY
1. Remove the Ask HR tile from Home. Anything that used to open Ask HR now goes through the HR Helpdesk card.
2. Keep the "Need help? HR Helpdesk" card on Home as the single HR entry. Change its text from "Contact your HR department or supervisor." to "Contact HR." Floor supervisors have no role in this app.
3. Messages sent through the HR Helpdesk and "Talk to Buddy" reports all land in the same central HR help list.
4. Remove the "HR Helpdesk" row from the Account menu (see section E).

B. REMOVE PHRASES THAT EXPLAIN APP CAPABILITY
5. Remove the "Offline ready · Works without internet" pill from the Site & Joining Guide.
6. Remove the "Offline ready · Saved on phone if offline" pill from the Complete Onboarding sheet.
7. Search the whole app for any other text that tells the worker what the app can do, such as "works offline", "saved on phone" or "synced automatically", and remove it. Keep a message only when it reports a state the worker should know, such as "No internet, your work is saved", and show it only when the sync icon is tapped or while offline.

C. PULSE TILE ON HOME
8. Change the Pulse tile subtitle from "Check-ins & feedback" to "Share how it's going".
9. Show a small "Due" badge on the Pulse tile while a pulse is open for answering. Remove it once the pulse is answered.

D. PULSE: AUTOMATIC TIMING AND SCREEN
10. Names and schedule. The four pulses are named Pulse 1, Pulse 2, Pulse 3 and Pulse 4. Dates come from the worker's start date and first_payday_date: Pulse 1 at Day 7, Pulse 2 at payday minus 3, Pulse 3 at payday plus 3, Pulse 4 at Day 30. Remove the day_15 row. If no payday date exists yet (offer not locked), create only Pulse 1 and Pulse 4, and recalculate when the Offer sets first_payday_date.
11. The worker never chooses which pulse to answer. The app works it out by comparing today's date with the stored dates. A pulse opens for answering 1 day before its due date (opens_at = due_date minus 1 day) and stays open until answered. Show the earliest open, unanswered pulse. If several are open, show them one at a time, oldest first, after each answer. If none is open, show "All done for now. Next: Pulse 3 · 4 Jan."
12. Reminders. Send the first Alert 1 day before the due date, when the pulse opens: "Pulse 2 is ready. It takes 1 minute." Send one reminder on the due date and one 2 days later if it is still unanswered, then stop. Alerts are plain text with no action button. Use server dates when online and the stored dates when offline.
13. Screen layout, top to bottom: back arrow with the "Pulse" title and the sync icon; the open pulse with one question and a speaker icon; two big buttons, "All good" and "Talk to Buddy"; the optional note row; then the timeline.
14. Questions: Pulse 1 "How do your room, food and shift seem?" Pulse 2 first shows a payslip-style preview (Earnings, Deductions, Take-home) and then asks "Does your pay estimate look clear?" Pulse 3 "Did your pay come as you expected?" Pulse 4 "How has your first month been?"
15. Remove the Milestone dropdown, the Category dropdown, the "My Salary: ₹" box, the always-ticked "treated with respect" checkbox, the free-text milestone field and the "Scheduled & Submitted Pulses" table.
16. The timeline shows only the worker's own rows: "Pulse 1 · 18 Dec · Done", with the line "You said: All good" or "You asked to talk to your buddy". Statuses are Upcoming (before opens_at), Due now (amber, from opens_at until answered) and Done. Never use "missed" or "late". Use one short date format everywhere ("18 Dec", with the year only if it differs) and a plain "Payday" date marker. No raw keys (day_7), no ISO dates and no `needs_help` text on screen.
17. "Talk to Buddy" shows the buddy's name and a Call button, plus one optional row of category icons (pay, room, food, shift, treatment, other). The buddy is told, and the same report goes to central HR as a HelpRequest. If no buddy is assigned, show "HR will call you within 1 day" and send to HR only. The internal value stays `needs_help`; only the label changed.
18. After the answer, show one optional, skippable follow-up: "Do people at the site treat you with respect?" with "Yes" and "Not always". Report it at site level only, never by worker name.
19. Optional note on every pulse: a quiet row "Add a note (optional)" with a pencil icon (text, up to 300 characters) and a microphone icon (voice, up to 60 seconds: tap to start and stop, play back, delete and record again). The worker can use either or both. Whichever button is tapped sends the answer with the note.
20. Save the text and audio on the phone at once (encrypted, queued with an idempotency key). Send when connected, and delete the local copy after the server confirms. The row shows Done immediately, even offline.
21. Delivery: with "Talk to Buddy" the note goes to the buddy and to HR. With "All good" it goes to HR only. With no buddy assigned it goes to HR only. Show a small line: "Your buddy and HR can read or hear this."
22. Ask for microphone permission only when the microphone icon is first tapped. If refused, the text note still works. Compress audio mono to about 100 to 150 KB a minute.
23. Data: on PulseCheckIn replace `voice_or_note_ref` with `note_text`, `audio_ref`, `audio_seconds` and `delivered_to`, and add `opens_at`. Status is derived, never stored: Upcoming before opens_at, Due now from opens_at until answered, Done once a PulseCheckIn exists.
24. Buddy side: a "My recruit" tile shows the recruit's timeline in the same layout. The buddy answers a separate question, "How is <name> doing?", with "All good" and "Let HR know", and gets the same 1-day-early Alert. Store the two answers separately. Buddy rows never appear on the recruit's screen.

E. ACCOUNT MENU (avatar menu)
25. Remove the "HR Helpdesk" row.
26. At the top, show the account holder's name. On the same row, to the right, show a "Sign out" text button in red. If the name is too long for one row, put "Sign out" directly below the name.
27. Below that, show one row: "Select Language", which opens the language popup.
28. Rows are plain text with no icons or emoji. Rename "Logout" to "Sign out" everywhere. Show "Test Offline Mode" in debug builds only.

ARCHITECTURE DOC
29. In ARCHITECTURE.md, update only: the Home tile list (Ask HR removed, Pulse tile subtitle and badge), the HR Helpdesk card text, the Account menu, the Pulse schedule, timing and screen description, the PulseCheckIn fields, and remove any mention of the capability pills. Delete text these changes make obsolete. Add a short "Changes made" list at the end. Do not edit other sections.

CHECK AFTER BUILDING
- Home has no Ask HR tile, and the HR Helpdesk card reads "Contact HR."
- The Account menu shows the worker's name with a Sign out button and a Select Language row, and no HR Helpdesk row.
- No "Offline ready" pill or similar capability text appears on the Guide or the onboarding sheet.
- Set the test date to 1 day before Pulse 2's due date: the "Due" badge and the Alert appear, and the Pulse screen shows Pulse 2 with no selector. Answer it, and the next pulse shows as Upcoming.
- The Pulse screen has no dropdowns, no amount box and no table.
- In airplane mode, answer one pulse with a text note and a voice note, then reconnect. Exactly one server record is created per action.

OUTPUT
List the files changed, anything you could not complete, and anything ambiguous.