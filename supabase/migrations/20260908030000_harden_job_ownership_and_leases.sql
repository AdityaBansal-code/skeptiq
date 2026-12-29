-- Apply before running the updated web/worker. Existing shared links remain valid.
-- Do not run old worker binaries that recreate the job creation function.
begin;

alter table public.simulation_jobs
  add column if not exists lease_token uuid;
alter table public.simulation_jobs
  alter column share_token drop default;

alter table public.simulation_jobs drop constraint if exists simulation_jobs_status_check;
alter table public.simulation_jobs add constraint simulation_jobs_status_check check (status in (
  'queued','market_recon','generating_personas','independent_phase','clustering',
  'crosstalk_phase','synthesizing','completed','failed'
));

-- The server authenticates callers and invokes the RPC using its privileged DB role.
-- Direct PostgREST inserts must not bypass input validation or the quota.
drop policy if exists "jobs: owner inserts" on public.simulation_jobs;
revoke insert, update, delete on public.simulation_jobs from anon, authenticated;
drop policy if exists "cross_examinations: owner inserts" on public.cross_examinations;
revoke insert, update, delete on public.cross_examinations from anon, authenticated;

create or replace function public.create_simulation_job_atomic(
  p_user_id uuid,
  p_raw_text text,
  p_mode text,
  p_panel_size int,
  p_segment_count int default null,
  p_rounds int default 12,
  p_debate_level text default 'standard',
  p_audience_preset text default 'general_consumer',
  p_seed int default null,
  p_webhook_url text default null,
  p_parent_job_id uuid default null,
  p_branch_label text default null
) returns uuid
language plpgsql security definer set search_path=public,pg_temp
as $$
declare
  v_active_count int;
  v_idea_id uuid;
  v_job_id uuid;
begin
  if p_user_id is null or (auth.uid() is not null and auth.uid() <> p_user_id) then
    raise exception 'Unauthorized simulation creation';
  end if;

  if p_raw_text is null or char_length(btrim(p_raw_text)) not between 20 and 4000
    or p_mode is null or p_mode not in ('segmentation','consensus')
    or p_panel_size is null or p_panel_size not between 3 and 30
    or (p_segment_count is not null and p_segment_count not between 2 and 6)
    or p_rounds is null or p_rounds not between 3 and 50
    or p_debate_level is null or p_debate_level not in ('quick','standard','exhaustive')
    or p_audience_preset is null or p_audience_preset not in
      ('general_consumer','b2b_saas_enterprise','gen_z_creator','smb_owners','developer_tools','healthcare_bio')
    or (p_branch_label is not null and char_length(p_branch_label) > 160)
    or (p_webhook_url is not null and (length(p_webhook_url)>2048 or p_webhook_url !~ '^https://'))
  then
    raise exception 'Invalid simulation parameters';
  end if;

  -- Lock the owner row so concurrent requests for this same account cannot
  -- independently see the same active count before inserting.
  perform 1 from auth.users where id=p_user_id for update;
  if not found then raise exception 'Unauthorized simulation owner'; end if;

  if p_parent_job_id is not null and not exists (
    select 1 from public.simulation_jobs parent
    join public.ideas source_idea on source_idea.id=parent.idea_id and source_idea.user_id=parent.user_id
    where parent.id=p_parent_job_id and parent.user_id=p_user_id and parent.status='completed'
  ) then
    raise exception 'Parent simulation must be completed and owned by this user';
  end if;

  select count(*) into v_active_count from public.simulation_jobs
    where user_id=p_user_id and status not in ('completed','failed');
  if v_active_count >= 2 then
    raise exception 'Concurrency limit reached: maximum 2 active or queued simulations';
  end if;

  insert into public.ideas(user_id,raw_text) values (p_user_id,btrim(p_raw_text))
    returning id into v_idea_id;
  insert into public.simulation_jobs(
    idea_id,user_id,mode,panel_size,segment_count,rounds,debate_level,audience_preset,
    seed,webhook_url,parent_job_id,branch_label,status,current_stage,stage_checkpoints
  ) values (
    v_idea_id,p_user_id,p_mode,p_panel_size,p_segment_count,p_rounds,p_debate_level,p_audience_preset,
    p_seed,p_webhook_url,p_parent_job_id,p_branch_label,'queued','queued','{}'::jsonb
  ) returning id into v_job_id;
  return v_job_id;
end;
$$;
revoke all on function public.create_simulation_job_atomic(uuid,text,text,int,int,int,text,text,int,text,uuid,text)
  from public, anon, authenticated;
grant execute on function public.create_simulation_job_atomic(uuid,text,text,int,int,int,text,text,int,text,uuid,text)
  to service_role;

-- Request reservation prevents overlapping retries from creating duplicate Q&A
-- or bypassing per-user limits. Only server/worker SQL can access it.
create table public.chat_requests (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  job_id uuid not null references public.simulation_jobs(id) on delete cascade,
  requested_persona_id uuid,
  question text not null check (char_length(question) between 1 and 1000),
  status text not null default 'pending' check (status in ('pending','completed','failed')),
  response jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index chat_requests_user_created_idx on public.chat_requests(user_id,created_at desc);
alter table public.chat_requests enable row level security;
revoke all on public.chat_requests from anon, authenticated;

commit;
