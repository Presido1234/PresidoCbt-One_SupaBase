-- PRESIDO-CBT database schema
-- Copy this entire file into Supabase Dashboard -> SQL Editor -> Run.
-- Safe to re-run: tables are created only when missing and policies are replaced.

create extension if not exists "uuid-ossp";
create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------------
-- Profiles
-- ---------------------------------------------------------------------------
create table if not exists profiles (
  id uuid references auth.users on delete cascade primary key,
  email text,
  full_name text,
  role text check (role in ('admin','student')) default 'student',
  status text check (status in ('active','inactive')) default 'active',
  college_id uuid,
  department_id uuid,
  created_at timestamptz default now()
);

alter table profiles add column if not exists status text default 'active';
update profiles set role = 'student' where role is null or role not in ('admin','student');
update profiles set status = 'active' where status is null or status not in ('active','inactive');
alter table profiles drop constraint if exists profiles_role_check;
alter table profiles add constraint profiles_role_check check (role in ('admin','student'));
alter table profiles drop constraint if exists profiles_status_check;
alter table profiles add constraint profiles_status_check check (status in ('active','inactive'));

alter table profiles add column if not exists phone text;
alter table profiles drop constraint if exists profiles_phone_check;
alter table profiles add constraint profiles_phone_check check (phone is null or phone ~ '^[0-9]{11}$');

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  is_first_user boolean;
begin
  -- Serialize bootstrap checks so concurrent first sign-ups cannot both become admin.
  perform pg_advisory_xact_lock(hashtext('presido-cbt-first-admin'));
  select not exists (select 1 from public.profiles) into is_first_user;

  insert into public.profiles (id, email, full_name, role, status, avatar_url, phone)
  values (
    new.id,
    new.email,
    coalesce(new.raw_user_meta_data->>'full_name', new.raw_user_meta_data->>'name'),
    case when is_first_user then 'admin' else 'student' end,
    'active',
    coalesce(new.raw_user_meta_data->>'avatar_url', new.raw_user_meta_data->>'picture'),
    case when new.raw_user_meta_data->>'phone' ~ '^[0-9]{11}$' then new.raw_user_meta_data->>'phone' end
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute procedure public.handle_new_user();

-- ---------------------------------------------------------------------------
-- Academic structure
-- ---------------------------------------------------------------------------
create table if not exists colleges (
  id uuid default uuid_generate_v4() primary key,
  name text not null,
  code text not null unique,
  created_at timestamptz default now()
);

create table if not exists departments (
  id uuid default uuid_generate_v4() primary key,
  name text not null,
  code text not null,
  college_id uuid references colleges(id) on delete set null,
  created_at timestamptz default now()
);

create table if not exists courses (
  id uuid default uuid_generate_v4() primary key,
  code text not null,
  name text not null,
  description text,
  topic text,
  college_id uuid references colleges(id) on delete set null,
  department_id uuid references departments(id) on delete set null,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz default now()
);

create table if not exists questions (
  id uuid default uuid_generate_v4() primary key,
  course_id uuid references courses(id) on delete cascade,
  question_text text not null,
  option_a text not null,
  option_b text not null,
  option_c text not null,
  option_d text not null,
  correct_answer text check (correct_answer in ('A','B','C','D')),
  difficulty text check (difficulty in ('easy','medium','hard')) default 'medium',
  created_at timestamptz default now()
);

alter table questions add column if not exists source text default 'manual';
alter table questions add column if not exists ai_batch_id uuid;
alter table questions add column if not exists explanation text;
alter table questions add column if not exists topic text;
alter table questions add column if not exists source_excerpt text;
alter table questions add column if not exists question_hash text;
update questions
set source = 'manual'
where source is null;
alter table questions drop constraint if exists questions_source_check;
alter table questions add constraint questions_source_check check (source in ('manual','ai'));
update questions
set question_hash = encode(digest(lower(regexp_replace(question_text, '\W+', '', 'g')), 'sha256'), 'hex')
where question_hash is null;

-- ---------------------------------------------------------------------------
-- AI question drafts and review queue
-- ---------------------------------------------------------------------------
create table if not exists ai_batches (
  id uuid default uuid_generate_v4() primary key,
  course_id uuid not null references courses(id) on delete cascade,
  created_by uuid references profiles(id) on delete set null,
  method text not null check (method in ('topic','document','paste')),
  source_name text,
  requested_count integer not null default 10 check (requested_count between 1 and 50),
  difficulty text not null default 'mixed' check (difficulty in ('easy','medium','hard','mixed')),
  model text,
  status text not null default 'processing' check (status in ('processing','ready','failed')),
  error_message text,
  created_at timestamptz default now(),
  completed_at timestamptz
);

create table if not exists ai_generated_questions (
  id uuid default uuid_generate_v4() primary key,
  batch_id uuid not null references ai_batches(id) on delete cascade,
  course_id uuid not null references courses(id) on delete cascade,
  question_text text not null,
  option_a text not null,
  option_b text not null,
  option_c text not null,
  option_d text not null,
  correct_option text not null check (correct_option in ('A','B','C','D')),
  explanation text,
  difficulty text not null default 'medium' check (difficulty in ('easy','medium','hard')),
  topic text,
  source_excerpt text,
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  question_hash text not null,
  reviewed_by uuid references profiles(id) on delete set null,
  reviewed_at timestamptz,
  created_at timestamptz default now()
);

alter table questions drop constraint if exists questions_ai_batch_id_fkey;
alter table questions
  add constraint questions_ai_batch_id_fkey
  foreign key (ai_batch_id) references ai_batches(id) on delete set null;


-- ---------------------------------------------------------------------------
-- Exams and attempts
-- ---------------------------------------------------------------------------
create table if not exists exams (
  id uuid default uuid_generate_v4() primary key,
  course_id uuid not null references courses(id) on delete cascade,
  title text not null,
  total_questions integer not null default 10 check (total_questions > 0),
  duration_minutes integer not null default 30 check (duration_minutes > 0),
  pass_mark integer not null default 50 check (pass_mark between 0 and 100),
  start_time timestamptz,
  end_time timestamptz,
  status text not null default 'draft' check (status in ('draft','published','closed')),
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz default now()
);

create table if not exists exam_sessions (
  id uuid default uuid_generate_v4() primary key,
  course_id uuid references courses(id) on delete cascade,
  exam_id uuid references exams(id) on delete cascade,
  student_id uuid references profiles(id) on delete cascade,
  start_time timestamptz default now(),
  end_time timestamptz,
  score integer default 0,
  total_questions integer,
  status text check (status in ('in_progress','submitted','graded')) default 'in_progress',
  submitted_at timestamptz
);

alter table exam_sessions add column if not exists exam_id uuid references exams(id) on delete cascade;
alter table exam_sessions add column if not exists total_questions integer;

create table if not exists answers (
  id uuid default uuid_generate_v4() primary key,
  exam_session_id uuid references exam_sessions(id) on delete cascade,
  question_id uuid references questions(id) on delete cascade,
  selected_answer text check (selected_answer in ('A','B','C','D')),
  answered_at timestamptz default now(),
  unique(exam_session_id, question_id)
);

-- ---------------------------------------------------------------------------
-- Administration
-- ---------------------------------------------------------------------------
create table if not exists system_settings (
  key text primary key,
  value text,
  updated_at timestamptz default now()
);

create table if not exists audit_logs (
  id uuid default uuid_generate_v4() primary key,
  user_id uuid references profiles(id) on delete set null,
  action text not null,
  details text,
  created_at timestamptz default now()
);

create index if not exists exam_sessions_student_idx on exam_sessions(student_id);
create index if not exists exam_sessions_exam_idx on exam_sessions(exam_id);
create index if not exists answers_session_idx on answers(exam_session_id);
create index if not exists audit_logs_created_idx on audit_logs(created_at desc);
create index if not exists ai_generated_questions_status_idx on ai_generated_questions(status, created_at desc);
create index if not exists ai_generated_questions_hash_idx on ai_generated_questions(question_hash);
create index if not exists questions_hash_idx on questions(question_hash);

-- ---------------------------------------------------------------------------
-- Role helper
-- ---------------------------------------------------------------------------
create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and role = 'admin' and status = 'active'
  );
$$;

create or replace function public.approve_ai_questions(p_ids uuid[])
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  inserted_count integer;
begin
  if not public.is_admin() then
    raise exception 'Administrator access is required';
  end if;

  with approved as (
    update public.ai_generated_questions q
    set status = 'approved',
        reviewed_by = auth.uid(),
        reviewed_at = now()
    where q.id = any(p_ids)
      and q.status = 'pending'
      and not exists (
        select 1 from public.questions existing
        where existing.question_hash = q.question_hash
      )
    returning q.*
  ),
  inserted as (
    insert into public.questions (
      course_id, question_text, option_a, option_b, option_c, option_d,
      correct_answer, difficulty, source, ai_batch_id, explanation, topic,
      source_excerpt, question_hash
    )
    select
      approved.course_id, approved.question_text, approved.option_a,
      approved.option_b, approved.option_c, approved.option_d,
      approved.correct_option, approved.difficulty, 'ai', approved.batch_id,
      approved.explanation, approved.topic, approved.source_excerpt,
      approved.question_hash
    from approved
    returning 1
  )
  select count(*) into inserted_count from inserted;

  return inserted_count;
end;
$$;

revoke execute on function public.approve_ai_questions(uuid[]) from anon;
grant execute on function public.approve_ai_questions(uuid[]) to authenticated;

-- ---------------------------------------------------------------------------
-- Row Level Security
-- ---------------------------------------------------------------------------
alter table profiles enable row level security;
alter table colleges enable row level security;
alter table departments enable row level security;
alter table courses enable row level security;
alter table questions enable row level security;
alter table exams enable row level security;
alter table exam_sessions enable row level security;
alter table answers enable row level security;
alter table system_settings enable row level security;
alter table audit_logs enable row level security;

-- Replace previous/legacy policies so this script can be re-run.
drop policy if exists "Colleges viewable by all" on colleges;
drop policy if exists "Departments viewable by all" on departments;
drop policy if exists "Courses viewable by all" on courses;
drop policy if exists "Questions viewable by all" on questions;
drop policy if exists "Users can insert own profile" on profiles;
drop policy if exists "Users can view own profile" on profiles;
drop policy if exists "Authenticated can insert courses" on courses;
drop policy if exists "Authenticated can insert questions" on questions;
drop policy if exists "Authenticated can insert exam_sessions" on exam_sessions;
drop policy if exists "Authenticated can insert answers" on answers;
drop policy if exists "Users can view own exam sessions" on exam_sessions;
drop policy if exists "Users can view own answers" on answers;

drop policy if exists "Profiles: read own or admin" on profiles;
drop policy if exists "Profiles: admin update" on profiles;
drop policy if exists "Colleges: authenticated read" on colleges;
drop policy if exists "Colleges: admin manage" on colleges;
drop policy if exists "Departments: authenticated read" on departments;
drop policy if exists "Departments: admin manage" on departments;
drop policy if exists "Courses: authenticated read" on courses;
drop policy if exists "Courses: admin manage" on courses;
drop policy if exists "Questions: authenticated read" on questions;
drop policy if exists "Questions: admin manage" on questions;
drop policy if exists "Exams: published or admin read" on exams;
drop policy if exists "Exams: admin manage" on exams;
drop policy if exists "Sessions: own or admin read" on exam_sessions;
drop policy if exists "Sessions: student insert" on exam_sessions;
drop policy if exists "Sessions: own or admin update" on exam_sessions;
drop policy if exists "Sessions: admin delete" on exam_sessions;
drop policy if exists "Answers: own or admin read" on answers;
drop policy if exists "Answers: own insert" on answers;
drop policy if exists "Answers: own update" on answers;
drop policy if exists "Answers: admin delete" on answers;
drop policy if exists "Settings: admin read" on system_settings;
drop policy if exists "Settings: admin manage" on system_settings;
drop policy if exists "Logs: admin read" on audit_logs;
drop policy if exists "Logs: authenticated insert" on audit_logs;

create policy "Profiles: read own or admin" on profiles
  for select using (auth.uid() = id or public.is_admin());
create policy "Profiles: admin update" on profiles
  for update using (public.is_admin()) with check (public.is_admin());

create policy "Colleges: authenticated read" on colleges
  for select using (auth.role() = 'authenticated');
create policy "Colleges: admin manage" on colleges
  for all using (public.is_admin()) with check (public.is_admin());

create policy "Departments: authenticated read" on departments
  for select using (auth.role() = 'authenticated');
create policy "Departments: admin manage" on departments
  for all using (public.is_admin()) with check (public.is_admin());

create policy "Courses: authenticated read" on courses
  for select using (auth.role() = 'authenticated');
create policy "Courses: admin manage" on courses
  for all using (public.is_admin()) with check (public.is_admin());

create policy "Questions: authenticated read" on questions
  for select using (auth.role() = 'authenticated');
create policy "Questions: admin manage" on questions
  for all using (public.is_admin()) with check (public.is_admin());

create policy "Exams: published or admin read" on exams
  for select using (auth.role() = 'authenticated' and (status = 'published' or public.is_admin()));
create policy "Exams: admin manage" on exams
  for all using (public.is_admin()) with check (public.is_admin());

create policy "Sessions: own or admin read" on exam_sessions
  for select using (auth.uid() = student_id or public.is_admin());
create policy "Sessions: student insert" on exam_sessions
  for insert with check (auth.uid() = student_id and status = 'in_progress');
create policy "Sessions: own or admin update" on exam_sessions
  for update using (auth.uid() = student_id or public.is_admin())
  with check (auth.uid() = student_id or public.is_admin());
create policy "Sessions: admin delete" on exam_sessions
  for delete using (public.is_admin());

create policy "Answers: own or admin read" on answers
  for select using (
    public.is_admin() or exists (
      select 1 from exam_sessions
      where exam_sessions.id = answers.exam_session_id
        and exam_sessions.student_id = auth.uid()
    )
  );
create policy "Answers: own insert" on answers
  for insert with check (
    exists (
      select 1 from exam_sessions
      where exam_sessions.id = answers.exam_session_id
        and exam_sessions.student_id = auth.uid()
    )
  );
create policy "Answers: own update" on answers
  for update using (
    exists (
      select 1 from exam_sessions
      where exam_sessions.id = answers.exam_session_id
        and exam_sessions.student_id = auth.uid()
    )
  ) with check (
    exists (
      select 1 from exam_sessions
      where exam_sessions.id = answers.exam_session_id
        and exam_sessions.student_id = auth.uid()
    )
  );
create policy "Answers: admin delete" on answers
  for delete using (public.is_admin());

create policy "Settings: admin read" on system_settings
  for select using (public.is_admin());
create policy "Settings: admin manage" on system_settings
  for all using (public.is_admin()) with check (public.is_admin());

create policy "Logs: admin read" on audit_logs
  for select using (public.is_admin());
create policy "Logs: authenticated insert" on audit_logs
  for insert with check (auth.uid() = user_id);

-- ---------------------------------------------------------------------------
-- User interaction plan: Phase 1 (notifications, announcements, support)
-- ---------------------------------------------------------------------------
create table if not exists notifications (
  id uuid default uuid_generate_v4() primary key,
  user_id uuid not null references profiles(id) on delete cascade,
  type text not null default 'system',
  title text not null,
  body text,
  link text,
  is_read boolean not null default false,
  created_at timestamptz default now()
);

create table if not exists announcements (
  id uuid default uuid_generate_v4() primary key,
  admin_id uuid references profiles(id) on delete set null,
  title text not null,
  body text not null,
  audience_type text not null default 'all' check (audience_type in ('all','department','level','exam')),
  audience_id text,
  pinned boolean not null default false,
  expires_at timestamptz,
  created_at timestamptz default now()
);

create table if not exists tickets (
  id uuid default uuid_generate_v4() primary key,
  user_id uuid not null references profiles(id) on delete cascade,
  category text not null default 'other' check (category in ('exam_issue','result_issue','account','other')),
  subject text not null,
  status text not null default 'open' check (status in ('open','in_progress','resolved')),
  priority text not null default 'normal' check (priority in ('low','normal','high','urgent')),
  created_at timestamptz default now(),
  closed_at timestamptz
);

create table if not exists ticket_messages (
  id uuid default uuid_generate_v4() primary key,
  ticket_id uuid not null references tickets(id) on delete cascade,
  sender_id uuid references profiles(id) on delete set null,
  message text not null check (char_length(message) <= 1000),
  attachment text,
  created_at timestamptz default now()
);

create table if not exists feature_flags (
  feature text primary key,
  is_enabled boolean not null default true
);

insert into feature_flags (feature, is_enabled) values
  ('notifications', true),
  ('announcements', true),
  ('support_tickets', true),
  ('messages', false),
  ('forum', false),
  ('leaderboard', false),
  ('study_groups', false),
  ('challenges', false)
on conflict (feature) do nothing;

create index if not exists notifications_user_idx on notifications(user_id, is_read, created_at desc);
create index if not exists tickets_status_idx on tickets(status, created_at desc);
create index if not exists announcements_created_idx on announcements(created_at desc);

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

alter table notifications enable row level security;
alter table announcements enable row level security;
alter table tickets enable row level security;
alter table ticket_messages enable row level security;
alter table feature_flags enable row level security;

drop policy if exists "Notifications: own read" on notifications;
drop policy if exists "Notifications: own update" on notifications;
drop policy if exists "Notifications: authenticated insert" on notifications;
drop policy if exists "Announcements: authenticated read" on announcements;
drop policy if exists "Announcements: admin manage" on announcements;
drop policy if exists "Tickets: own or admin read" on tickets;
drop policy if exists "Tickets: student insert" on tickets;
drop policy if exists "Tickets: own or admin update" on tickets;
drop policy if exists "Ticket messages: participant or admin read" on ticket_messages;
drop policy if exists "Ticket messages: participant insert" on ticket_messages;
drop policy if exists "Feature flags: authenticated read" on feature_flags;
drop policy if exists "Feature flags: admin manage" on feature_flags;

create policy "Notifications: own read" on notifications
  for select using (auth.uid() = user_id or public.is_admin());
create policy "Notifications: own update" on notifications
  for update using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "Notifications: authenticated insert" on notifications
  for insert with check (auth.uid() = user_id or public.is_admin());

create policy "Announcements: authenticated read" on announcements
  for select using (auth.role() = 'authenticated' and (expires_at is null or expires_at > now()));
create policy "Announcements: admin manage" on announcements
  for all using (public.is_admin()) with check (public.is_admin());

create policy "Tickets: own or admin read" on tickets
  for select using (auth.uid() = user_id or public.is_admin());
create policy "Tickets: student insert" on tickets
  for insert with check (auth.uid() = user_id and status = 'open');
create policy "Tickets: own or admin update" on tickets
  for update using (auth.uid() = user_id or public.is_admin())
  with check (auth.uid() = user_id or public.is_admin());

create policy "Ticket messages: participant or admin read" on ticket_messages
  for select using (
    public.is_admin() or exists (
      select 1 from tickets t
      where t.id = ticket_messages.ticket_id and t.user_id = auth.uid()
    )
  );
create policy "Ticket messages: participant insert" on ticket_messages
  for insert with check (
    auth.uid() = sender_id and (
      public.is_admin() or exists (
        select 1 from tickets t
        where t.id = ticket_messages.ticket_id and t.user_id = auth.uid()
      )
    )
  );

create policy "Feature flags: authenticated read" on feature_flags
  for select using (auth.role() = 'authenticated');
create policy "Feature flags: admin manage" on feature_flags
  for all using (public.is_admin()) with check (public.is_admin());

-- ---------------------------------------------------------------------------
-- User interaction plan: Phase 1 automatic notification triggers
-- ---------------------------------------------------------------------------
create or replace function public.notify_all_students(p_type text, p_title text, p_body text, p_link text)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.notifications (user_id, type, title, body, link)
  select id, p_type, p_title, p_body, p_link
  from public.profiles
  where role = 'student' and status = 'active';
$$;

create or replace function public.notify_admins(p_type text, p_title text, p_body text, p_link text, p_exclude uuid default null)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.notifications (user_id, type, title, body, link)
  select id, p_type, p_title, p_body, p_link
  from public.profiles
  where role = 'admin' and status = 'active'
    and (p_exclude is null or id <> p_exclude);
$$;

-- Exam assigned / scheduled: notify students when an exam becomes published.
create or replace function public.on_exam_published()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.status = 'published' and (tg_op = 'INSERT' or old.status is distinct from new.status) then
    perform public.notify_all_students(
      'exam',
      'Exam assigned',
      coalesce(new.title, 'Exam') || ' has been assigned to you.',
      'exam-list.html'
    );
  end if;
  return new;
end;
$$;

drop trigger if exists exam_published_notify on exams;
create trigger exam_published_notify
  after insert or update on exams
  for each row execute function public.on_exam_published();

-- Time extended: notify students when an exam end time is pushed back.
create or replace function public.on_exam_time_extended()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.end_time is not null
     and old.end_time is not null
     and new.end_time > old.end_time then
    perform public.notify_all_students(
      'exam',
      'Time extended',
      'Admin added time to ' || coalesce(new.title, 'your exam') || '. New end: ' || to_char(new.end_time, 'YYYY-MM-DD HH24:MI'),
      'exam-list.html'
    );
  end if;
  return new;
end;
$$;

drop trigger if exists exam_time_extended_notify on exams;
create trigger exam_time_extended_notify
  after update on exams
  for each row execute function public.on_exam_time_extended();

-- Results published: notify the student when their attempt is graded/submitted.
create or replace function public.on_session_results_published()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_exam_title text;
begin
  if new.status in ('submitted', 'graded')
     and old.status is distinct from new.status
     and new.student_id is not null then
    select title into v_exam_title from public.exams where id = new.exam_id;
    insert into public.notifications (user_id, type, title, body, link)
    values (
      new.student_id,
      'result',
      'Results published',
      coalesce(v_exam_title, 'Your exam') || ' result is ready.',
      'results.html'
    );
  end if;
  return new;
end;
$$;

drop trigger if exists session_results_notify on exam_sessions;
create trigger session_results_notify
  after update on exam_sessions
  for each row execute function public.on_session_results_published();

-- New support ticket: notify admins.
create or replace function public.on_ticket_created()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.notify_admins('ticket', 'New ticket', coalesce(new.subject, 'A new support ticket.'), 'dashboard.html', new.user_id);
  return new;
end;
$$;

drop trigger if exists ticket_created_notify on tickets;
create trigger ticket_created_notify
  after insert on tickets
  for each row execute function public.on_ticket_created();

-- Ticket replied: notify the other side.
create or replace function public.on_ticket_replied()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_owner uuid;
  v_subject text;
begin
  select user_id, subject into v_owner, v_subject from public.tickets where id = new.ticket_id;
  if v_owner is not null and v_owner is distinct from new.sender_id then
    insert into public.notifications (user_id, type, title, body, link)
    values (v_owner, 'ticket', 'Ticket replied', 'Admin replied to your ticket.', 'support.html');
  elsif v_owner is not null and v_owner = new.sender_id
     and exists (select 1 from public.ticket_messages where ticket_id = new.ticket_id and id <> new.id) then
    perform public.notify_admins('ticket', 'Ticket replied', coalesce(v_subject, 'Student replied to a ticket.'), 'dashboard.html', new.sender_id);
  end if;
  return new;
end;
$$;

drop trigger if exists ticket_replied_notify on ticket_messages;
create trigger ticket_replied_notify
  after insert on ticket_messages
  for each row execute function public.on_ticket_replied();

-- Account created: welcome notification.
create or replace function public.on_profile_created()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.notifications (user_id, type, title, body, link)
  values (new.id, 'account', 'Your account is ready.', 'Welcome to PRESIDO-CBT.', null);
  return new;
end;
$$;

drop trigger if exists profile_created_notify on profiles;
create trigger profile_created_notify
  after insert on profiles
  for each row execute function public.on_profile_created();

-- Exam reminders: 24 hours before and 30 minutes before.
-- Run periodically (pg_cron below, or schedule notify_exam_reminders() every 15 minutes).
-- No enrollment table exists, so reminders go to every active student; duplicates are suppressed.
create or replace function public.notify_exam_reminders()
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.notifications (user_id, type, title, body, link)
  select p.id, 'exam_reminder_24h', 'Exam reminder',
         'Your exam starts tomorrow at ' || to_char(e.start_time, 'HH24:MI') || '.',
         'exam.html?exam=' || e.id::text
  from public.profiles p
  join public.exams e on true
  where p.role = 'student' and p.status = 'active'
    and e.status = 'published'
    and e.start_time > now() + interval '23 hours'
    and e.start_time <= now() + interval '24 hours'
    and not exists (
      select 1 from public.notifications n
      where n.user_id = p.id and n.type = 'exam_reminder_24h'
        and n.link = 'exam.html?exam=' || e.id::text
    );

  insert into public.notifications (user_id, type, title, body, link)
  select p.id, 'exam_reminder_30m', 'Exam reminder',
         'Exam opens in 30 minutes.',
         'exam.html?exam=' || e.id::text
  from public.profiles p
  join public.exams e on true
  where p.role = 'student' and p.status = 'active'
    and e.status = 'published'
    and e.start_time > now() + interval '25 minutes'
    and e.start_time <= now() + interval '30 minutes'
    and not exists (
      select 1 from public.notifications n
      where n.user_id = p.id and n.type = 'exam_reminder_30m'
        and n.link = 'exam.html?exam=' || e.id::text
    );
end;
$$;

do $$
begin
  execute 'create extension if not exists pg_cron';
  begin
    perform cron.unschedule('exam-reminders');
  exception when others then null;
  end;
  perform cron.schedule('exam-reminders', '*/15 * * * *', 'select public.notify_exam_reminders();');
exception when others then
  raise notice 'pg_cron not available; schedule public.notify_exam_reminders() every 15 minutes manually.';
end $$;

-- ---------------------------------------------------------------------------
-- Social layer: profile pictures, friends, posts (exam lock applies)
-- ---------------------------------------------------------------------------
alter table profiles add column if not exists avatar_url text;

create or replace function public.update_my_profile(p_full_name text default null, p_avatar_url text default null, p_clear_avatar boolean default false)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.profiles
  set full_name = coalesce(p_full_name, full_name),
      avatar_url = case when p_clear_avatar then null else coalesce(p_avatar_url, avatar_url) end
  where id = auth.uid();
end;
$$;

revoke execute on function public.update_my_profile(text, text, boolean) from anon;
grant execute on function public.update_my_profile(text, text, boolean) to authenticated;

create or replace view public.public_profiles
with (security_invoker = false) as
  select id, full_name, avatar_url, created_at
  from public.profiles;

revoke all on public.public_profiles from anon;
grant select on public.public_profiles to authenticated;

insert into storage.buckets (id, name, public) values
  ('avatars', 'avatars', true),
  ('post-images', 'post-images', true)
on conflict (id) do update set public = true;

drop policy if exists "Avatars: public read" on storage.objects;
drop policy if exists "Avatars: own upload" on storage.objects;
drop policy if exists "Avatars: own update" on storage.objects;
drop policy if exists "Avatars: own delete" on storage.objects;
drop policy if exists "Post images: public read" on storage.objects;
drop policy if exists "Post images: own upload" on storage.objects;
drop policy if exists "Post images: own update" on storage.objects;
drop policy if exists "Post images: own delete" on storage.objects;

create policy "Avatars: public read" on storage.objects
  for select using (bucket_id = 'avatars');
create policy "Avatars: own upload" on storage.objects
  for insert with check (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "Avatars: own update" on storage.objects
  for update using (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "Avatars: own delete" on storage.objects
  for delete using (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);

create policy "Post images: public read" on storage.objects
  for select using (bucket_id = 'post-images');
create policy "Post images: own upload" on storage.objects
  for insert with check (bucket_id = 'post-images' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "Post images: own update" on storage.objects
  for update using (bucket_id = 'post-images' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "Post images: own delete" on storage.objects
  for delete using (bucket_id = 'post-images' and (storage.foldername(name))[1] = auth.uid()::text);

-- Friends ------------------------------------------------------------------
create table if not exists friendships (
  id uuid default uuid_generate_v4() primary key,
  requester_id uuid not null references profiles(id) on delete cascade,
  addressee_id uuid not null references profiles(id) on delete cascade,
  status text not null default 'pending' check (status in ('pending','accepted','rejected')),
  created_at timestamptz default now(),
  updated_at timestamptz default now(),
  unique (requester_id, addressee_id),
  check (requester_id <> addressee_id)
);

create index if not exists friendships_requester_idx on friendships(requester_id, status);
create index if not exists friendships_addressee_idx on friendships(addressee_id, status);

create or replace function public.are_friends(a uuid, b uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.friendships f
    where f.status = 'accepted'
      and ((f.requester_id = a and f.addressee_id = b) or (f.requester_id = b and f.addressee_id = a))
  );
$$;

alter table friendships enable row level security;

drop policy if exists "Friendships: own read" on friendships;
drop policy if exists "Friendships: request insert" on friendships;
drop policy if exists "Friendships: addressee respond" on friendships;
drop policy if exists "Friendships: participant delete" on friendships;

create policy "Friendships: own read" on friendships
  for select using (auth.uid() = requester_id or auth.uid() = addressee_id or public.is_admin());
create policy "Friendships: request insert" on friendships
  for insert with check (
    auth.uid() = requester_id
    and status = 'pending'
    and not public.has_active_exam(auth.uid())
    and not exists (
      select 1 from public.friendships f
      where f.status = 'accepted'
        and ((f.requester_id = auth.uid() and f.addressee_id = friendships.addressee_id)
          or (f.requester_id = friendships.addressee_id and f.addressee_id = auth.uid()))
    )
  );
create policy "Friendships: addressee respond" on friendships
  for update using (auth.uid() = addressee_id and not public.has_active_exam(auth.uid()))
  with check (auth.uid() = addressee_id and status in ('accepted','rejected'));
create policy "Friendships: participant delete" on friendships
  for delete using (auth.uid() = requester_id or auth.uid() = addressee_id or public.is_admin());

revoke update on friendships from authenticated;
grant update (status, updated_at) on friendships to authenticated;

create or replace function public.on_friend_request()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_name text;
begin
  select full_name into v_name from public.profiles where id = new.requester_id;
  insert into public.notifications (user_id, type, title, body, link)
  values (new.addressee_id, 'friend', 'Friend request', coalesce(v_name, 'Someone') || ' wants to add you as a friend.', 'profile.html');
  return new;
end;
$$;

drop trigger if exists friend_request_notify on friendships;
create trigger friend_request_notify
  after insert on friendships
  for each row execute function public.on_friend_request();

create or replace function public.on_friend_accepted()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_name text;
begin
  if new.status = 'accepted' and old.status is distinct from new.status then
    select full_name into v_name from public.profiles where id = new.addressee_id;
    insert into public.notifications (user_id, type, title, body, link)
    values (new.requester_id, 'friend', 'Friend request accepted', coalesce(v_name, 'Someone') || ' accepted your friend request.', 'profile.html?id=' || new.addressee_id::text);
  end if;
  return new;
end;
$$;

drop trigger if exists friend_accepted_notify on friendships;
create trigger friend_accepted_notify
  after update on friendships
  for each row execute function public.on_friend_accepted();

-- Posts --------------------------------------------------------------------
create table if not exists posts (
  id uuid default uuid_generate_v4() primary key,
  author_id uuid not null references profiles(id) on delete cascade,
  body text not null check (char_length(body) between 1 and 4000),
  image_url text,
  visibility text not null default 'friends' check (visibility in ('public','friends')),
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

create index if not exists posts_author_idx on posts(author_id, created_at desc);
create index if not exists posts_created_idx on posts(created_at desc);

create table if not exists post_likes (
  post_id uuid not null references posts(id) on delete cascade,
  user_id uuid not null references profiles(id) on delete cascade,
  created_at timestamptz default now(),
  primary key (post_id, user_id)
);

create table if not exists post_comments (
  id uuid default uuid_generate_v4() primary key,
  post_id uuid not null references posts(id) on delete cascade,
  author_id uuid not null references profiles(id) on delete cascade,
  body text not null check (char_length(body) between 1 and 1000),
  created_at timestamptz default now()
);

create index if not exists post_comments_post_idx on post_comments(post_id, created_at);

alter table posts enable row level security;
alter table post_likes enable row level security;
alter table post_comments enable row level security;

drop policy if exists "Posts: visible read" on posts;
drop policy if exists "Posts: own insert" on posts;
drop policy if exists "Posts: own update" on posts;
drop policy if exists "Posts: own delete" on posts;
drop policy if exists "Post likes: authenticated read" on post_likes;
drop policy if exists "Post likes: own insert" on post_likes;
drop policy if exists "Post likes: own delete" on post_likes;
drop policy if exists "Post comments: authenticated read" on post_comments;
drop policy if exists "Post comments: own insert" on post_comments;
drop policy if exists "Post comments: own delete" on post_comments;

create policy "Posts: visible read" on posts
  for select using (
    public.is_admin()
    or author_id = auth.uid()
    or visibility = 'public'
    or (visibility = 'friends' and public.are_friends(auth.uid(), author_id))
  );
create policy "Posts: own insert" on posts
  for insert with check (author_id = auth.uid() and not public.has_active_exam(auth.uid()));
create policy "Posts: own update" on posts
  for update using (author_id = auth.uid()) with check (author_id = auth.uid());
create policy "Posts: own delete" on posts
  for delete using (author_id = auth.uid() or public.is_admin());

create policy "Post likes: authenticated read" on post_likes
  for select using (exists (select 1 from public.posts p where p.id = post_likes.post_id));
create policy "Post likes: own insert" on post_likes
  for insert with check (
    user_id = auth.uid()
    and not public.has_active_exam(auth.uid())
    and exists (select 1 from public.posts p where p.id = post_likes.post_id)
  );
create policy "Post likes: own delete" on post_likes
  for delete using (user_id = auth.uid());

create policy "Post comments: authenticated read" on post_comments
  for select using (exists (select 1 from public.posts p where p.id = post_comments.post_id));
create policy "Post comments: own insert" on post_comments
  for insert with check (
    author_id = auth.uid()
    and not public.has_active_exam(auth.uid())
    and exists (select 1 from public.posts p where p.id = post_comments.post_id)
  );
create policy "Post comments: own delete" on post_comments
  for delete using (author_id = auth.uid() or public.is_admin());

-- Real-time direct messages -------------------------------------------------
create table if not exists messages (
  id uuid default uuid_generate_v4() primary key,
  sender_id uuid not null references profiles(id) on delete cascade,
  receiver_id uuid not null references profiles(id) on delete cascade,
  body text not null check (char_length(body) between 1 and 4000),
  is_read boolean not null default false,
  created_at timestamptz default now(),
  read_at timestamptz,
  check (sender_id <> receiver_id)
);

create index if not exists messages_sender_idx on messages(sender_id, created_at desc);
create index if not exists messages_receiver_idx on messages(receiver_id, created_at desc);
create index if not exists messages_unread_idx on messages(receiver_id, is_read, sender_id);

alter table messages enable row level security;

drop policy if exists "Messages: participant read" on messages;
drop policy if exists "Messages: own send" on messages;
drop policy if exists "Messages: receiver mark read" on messages;
drop policy if exists "Messages: own delete" on messages;

create policy "Messages: participant read" on messages
  for select using (auth.uid() = sender_id or auth.uid() = receiver_id or public.is_admin());
create policy "Messages: own send" on messages
  for insert with check (
    auth.uid() = sender_id
    and public.are_friends(auth.uid(), receiver_id)
    and not public.has_active_exam(auth.uid())
  );
create policy "Messages: receiver mark read" on messages
  for update using (auth.uid() = receiver_id) with check (auth.uid() = receiver_id);
create policy "Messages: own delete" on messages
  for delete using (auth.uid() = sender_id);

revoke update on messages from authenticated;
grant update (is_read, read_at) on messages to authenticated;

alter table messages replica identity full;

create or replace function public.on_message_sent()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_name text;
begin
  select full_name into v_name from public.profiles where id = new.sender_id;
  insert into public.notifications (user_id, type, title, body, link)
  values (new.receiver_id, 'message', 'New message', coalesce(v_name, 'Someone') || ' sent you a message.', 'chat.html?with=' || new.sender_id::text);
  return new;
end;
$$;

drop trigger if exists message_sent_notify on messages;
create trigger message_sent_notify
  after insert on messages
  for each row execute function public.on_message_sent();

do $$
begin
  alter publication supabase_realtime add table messages;
exception when others then null;
end $$;

insert into feature_flags (feature, is_enabled) values ('messages', true)
on conflict (feature) do nothing;
update feature_flags set is_enabled = true where feature = 'messages';

-- Moderation ---------------------------------------------------------------
create table if not exists reports (
  id uuid default uuid_generate_v4() primary key,
  reporter_id uuid references profiles(id) on delete set null,
  target_type text not null check (target_type in ('post','comment','friend','user','message','other')),
  target_id uuid not null,
  reason text not null check (reason in ('spam','abuse','cheating_help','inappropriate','other')),
  details text,
  status text not null default 'open' check (status in ('open','dismissed','actioned')),
  handled_by uuid references profiles(id) on delete set null,
  created_at timestamptz default now(),
  handled_at timestamptz
);

create index if not exists reports_status_idx on reports(status, created_at desc);
create index if not exists reports_target_idx on reports(target_type, target_id);

alter table reports enable row level security;

drop policy if exists "Reports: reporter insert" on reports;
drop policy if exists "Reports: own read" on reports;
drop policy if exists "Reports: admin read" on reports;
drop policy if exists "Reports: admin manage" on reports;

create policy "Reports: reporter insert" on reports
  for insert with check (auth.uid() = reporter_id and not public.has_active_exam(auth.uid()));
create policy "Reports: own read" on reports
  for select using (auth.uid() = reporter_id or public.is_admin());
create policy "Reports: admin manage" on reports
  for all using (public.is_admin()) with check (public.is_admin());

create or replace function public.on_report_created()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.notify_admins('report', 'Content reported', 'A ' || new.target_type || ' was reported: ' || new.reason, 'dashboard.html', new.reporter_id);
  return new;
end;
$$;

drop trigger if exists report_created_notify on reports;
create trigger report_created_notify
  after insert on reports
  for each row execute function public.on_report_created();

