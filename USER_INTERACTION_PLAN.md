# PRESIDO-CBT User Interaction Plan

## 1. Goals

- Keep students informed about exam dates, results, rule changes, and administrative notices.
- Give students a fast way to get help when something goes wrong.
- Help students learn from each other through practice and discussion.
- Keep the admin in control through moderation and feature switches.
- **Never let interaction compromise exam integrity.**

One rule runs through everything: **all social features are disabled during an exam.** Interaction is for practice, learning, and support. It never runs inside a live exam, so it can't become a cheating channel.

## 2. Implementation note for PRESIDO-CBT

The current PRESIDO-CBT app is a static frontend using **Supabase PostgreSQL + Auth + Row Level Security**, not PHP/MySQL. The plan below is adapted accordingly:

- PHP REST endpoints are implemented as **Supabase tables + RLS + supabase-js calls** (and SQL helper functions where needed).
- The exam lock is enforced **server-side** in RLS policies, not only in the UI.
- Frontend code lives in `js/interactions.js`; schema additions live in `db_schema.sql`.
- Apply the schema in **Supabase Dashboard -> SQL Editor -> Run** before using the community features.

## 3. Interaction map

```text
                 ┌────────────────────┐
                 │       ADMIN        │
                 └─────────┬──────────┘
   Announcements ▼  ▲ Tickets/Messages   ▼ Moderation
                 ┌─────────┴──────────┐
                 │      STUDENTS      │
                 └─────────┬──────────┘
         Forum · Study groups · Leaderboard · Challenges
                 (student ↔ student, practice mode only)

     SYSTEM ──► Notifications ──► everyone (automatic events)
```

| Channel | Direction | Purpose | Priority |
|---|---|---|---|
| Notifications | System → all | Automatic alerts | Phase 1 |
| Announcements | Admin → students | Official notices | Phase 1 |
| Support tickets | Student ↔ admin | Problem reporting | Phase 1 |
| Direct messages | Student ↔ admin | Quick help | Phase 2 |
| Course forum | Student ↔ student | Q&A | Phase 3 |
| Leaderboard | Students | Motivation | Phase 3 |
| Study groups | Student ↔ student | Collaboration | Phase 4 |
| Challenges | Student ↔ student | Friendly competition | Phase 4 |

## 4. Phased rollout

### Phase 1: Essential communication

Deliverables:

- Notification bell with unread count, dropdown, and full notification page.
- Announcements: admin composer (audience, pin, expiry) and student feed.
- Support tickets: student form, admin inbox, replies, status (`Open`, `In Progress`, `Resolved`).
- Exam lock helper (see section 5).

Automatic notification triggers:

| Event | Recipient | Message example |
|---|---|---|
| Exam assigned | Assigned students | `CSC 301 Test has been assigned to you.` |
| 24 hours before exam | Assigned students | `Your exam starts tomorrow at 10:00 AM.` |
| 30 minutes before | Assigned students | `Exam opens in 30 minutes.` |
| Time extended | Affected students | `Admin added 10 minutes to your exam.` |
| Results published | Student | `Your CSC 301 result is ready.` |
| Ticket replied | Student | `Admin replied to your ticket.` |
| New ticket | Admin | `New ticket: exam froze.` |
| Account created or password reset | Student | `Your account is ready.` |

### Phase 2: Direct communication

- One-to-one message thread between student and admin.
- Admin broadcast message to a live exam (`10 minutes remaining`), shown as a read-only banner inside the exam screen.
- Canned replies for the admin (`Please clear your browser cache and retry`).
- Optional email or SMS for high-priority alerts.

### Phase 3: Community

- Course forum: threads, replies, accepted answer, upvotes, pinned threads.
- Report button on every post, with the admin's moderation queue.
- Leaderboard (opt-in, practice scores only).
- Student profile statistics link into these (forum helper badge, rank).

### Phase 4: Collaboration

- Study groups (create, join, share notes, group discussion).
- Practice challenges between two students.
- Follow and peer profiles with privacy controls.

## 5. Key user flows

### Flow A: Student reports a problem

Student → Support → New Ticket (category, subject, message, screenshot)  
→ Ticket created (`Open`) → Admin notified  
→ Admin replies → Student notified → Student replies or accepts  
→ Admin marks `Resolved` → Student can rate the support

### Flow B: Admin makes an announcement

Admin → New Announcement → choose audience (all / department / level / exam)  
→ set pin + expiry → Publish  
→ System creates a notification for each recipient → appears in feed + bell

### Flow C: Student asks a forum question

Student → Course Forum → Ask Question (title, details)  
→ Posted → Classmates reply → Student marks the best reply as Accepted  
→ Answerer earns XP and progress toward the Forum Helper badge  
→ Any user can Report → goes to the admin's moderation queue

### Flow D: Practice challenge

Student A → Challenge → pick course + opponent → Student B notified  
→ B accepts → both answer the same 10 practice questions within 10 minutes  
→ Scores compared → winner gets XP → result in both activity timelines

## 6. Exam lock rule (most important safeguard)

While a student has an active attempt:

- Forum, chat, groups, and challenges are hidden in the interface and rejected by the server.
- Notifications still arrive, but only exam-related and admin broadcast items are displayed.
- The only visible interaction is the read-only admin broadcast banner and a `Report a problem` button that opens a minimal form (it logs the issue without leaving the exam).

### Server-side check

In Supabase this is enforced with RLS on community tables, e.g.:

```sql
create or replace function public.has_active_exam(uid uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.exam_sessions
    where student_id = uid and status = 'in_progress'
  );
$$;
```

And community tables require `not public.has_active_exam(auth.uid())` for inserts. PRESIDO-CBT uses Supabase RLS instead of a PHP middleware helper, but the rule is identical: **apply it to every forum, message, group, and challenge endpoint.**

## 7. Roles and permissions

| Action | Student | Admin |
|---|---|---|
| Read announcements | Yes | Yes |
| Create announcements | No | Yes |
| Open ticket | Yes | Yes (on behalf of a student) |
| Reply and close ticket | Own tickets only | All tickets |
| Post in forum | Yes (when not muted) | Yes |
| Delete or lock posts | Own posts only | Any |
| Mute or suspend a user | No | Yes |
| Join or create study group | Yes | View and moderate |
| Appear on leaderboard | Opt-in | View only |
| Toggle features on or off | No | Yes |

## 8. Moderation plan

- **Prevention:** profanity filter, 1,000-character limit, rate limit (for example 5 posts per minute), and clear community rules shown before first post.
- **Reporting:** report button with reasons (`Spam`, `Abuse`, `Cheating help`, `Other`).
- **Review:** admin queue sorted by report count, with `Dismiss`, `Delete post`, `Warn user`, and `Mute user`.
- **Escalation:** warn → 24-hour mute → 7-day mute → forum ban. Each step is logged.
- **Cheating protection:** any post that shares exam answers is deleted and flagged against the student record.
- **Kill switch:** admin settings let the forum, chat, or leaderboard be turned off instantly (for example during exam week).

## 9. Data model

```sql
notifications (id, user_id, type, title, body, link, is_read, created_at)
announcements (id, admin_id, title, body, audience_type, audience_id, pinned, expires_at, created_at)
tickets (id, user_id, category, subject, status, priority, created_at, closed_at)
ticket_messages (id, ticket_id, sender_id, message, attachment, created_at)
messages (id, sender_id, receiver_id, body, is_read, created_at)
forum_threads (id, course_id, user_id, title, body, is_pinned, is_locked, created_at)
forum_replies (id, thread_id, user_id, body, is_accepted, upvotes, created_at)
reports (id, reporter_id, target_type, target_id, reason, status, handled_by, created_at)
user_sanctions (id, user_id, type, reason, expires_at, created_by, created_at)
study_groups (id, course_id, name, owner_id, created_at)
group_members (group_id, user_id, role, joined_at)
challenges (id, challenger_id, opponent_id, course_id, status, winner_id, created_at)
user_privacy (user_id, show_photo, show_badges, show_on_leaderboard, nickname)
feature_flags (feature, is_enabled)
```

Add indexes on `notifications(user_id, is_read)`, `tickets(status)`, and `forum_threads(course_id, created_at)`.

## 10. API endpoints (conceptual)

The original REST endpoints are mapped to Supabase operations in PRESIDO-CBT. Conceptually:

| Endpoint | Method | Purpose |
|---|---|---|
| `/api/notifications` | GET | List notifications |
| `/api/notifications/unread-count` | GET | Badge number (polled every 30-60 s) |
| `/api/notifications/{id}/read` | POST | Mark one as read |
| `/api/announcements` | GET / POST | Feed / admin create |
| `/api/tickets` | GET / POST | List / open ticket |
| `/api/tickets/{id}/messages` | GET / POST | Thread |
| `/api/tickets/{id}/status` | PATCH | Admin updates status |
| `/api/forum/{courseId}/threads` | GET / POST | Threads |
| `/api/forum/threads/{id}/replies` | GET / POST | Replies |
| `/api/forum/replies/{id}/accept` | POST | Mark accepted |
| `/api/reports` | POST | Report content |
| `/api/admin/reports` | GET | Moderation queue |
| `/api/admin/users/{id}/sanction` | POST | Warn or mute |
| `/api/leaderboard` | GET | Rankings |
| `/api/groups` | GET / POST | Study groups |
| `/api/admin/features` | GET / PATCH | Feature switches |

In Supabase these are direct table reads/writes under RLS. Every endpoint checks login, role, ownership, and the exam lock.

## 11. Screen checklist

**Student side:** notification bell and page, announcements feed, support center (my tickets, new ticket, thread), messages, course forum (list, thread, ask), leaderboard, study groups (browse, group page), challenges, privacy and notification settings.

**Admin side:** announcement composer, ticket inbox, message inbox, moderation queue, sanctions list, feature switches, interaction analytics.

**Interface style:** green top bar, bell icon in the top bar for both roles, white cards, green primary buttons, amber for pending items, red only for reports and urgent items, mint highlight for unread items.

## 12. Nigerian network considerations

- **Polling over WebSockets at first** (every 30-60 s). It is cheap, reliable, and works on weak connections.
- Keep payloads small: return only new items using `?since=timestamp`.
- Make ticket and message forms draft-safe: save the text locally so a dropped connection doesn't lose a typed message.
- Send an SMS or email only for critical items (exam reminders, results), since data is costly for students.
- In offline lab mode, only announcements, notifications, and tickets run on the local server. Forum and leaderboard wait until the system is online.

## 13. Testing plan

| Test | What to check |
|---|---|
| Exam lock | A student with an active attempt cannot post or message (interface and API) |
| Permissions | A student cannot open admin routes or read other students' tickets |
| Targeting | An announcement reaches only the chosen audience |
| Triggers | Each automatic notification fires once, with no duplicates |
| Moderation | Reported posts reach the queue, muted users cannot post |
| Privacy | Opted-out students never appear on the leaderboard |
| Load | 300 students polling notifications at the same time does not slow the exam server |
| Failure | Lost connection during a ticket draft keeps the text |

## 14. Success measures

- Average ticket first-response time under 4 hours.
- At least 80% of tickets resolved within 24 hours.
- Over 90% of students open an exam notification before the exam.
- Fewer "I didn't know" complaints on exam day.
- Forum questions answered within a day.
- Zero reports of answer sharing that went unnoticed.

## 15. Suggested timeline

| Week | Work |
|---|---|
| 1 | Notifications table, bell, unread polling, automatic triggers |
| 2 | Announcements and support tickets, exam lock |
| 3 | Direct messages, broadcast banner, canned replies |
| 4 | Forum, reports, moderation queue |
| 5 | Leaderboard, privacy settings, feature switches |
| 6 | Study groups, challenges, testing, load test |
