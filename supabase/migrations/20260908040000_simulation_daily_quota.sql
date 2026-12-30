-- Apply ONLY to the personal Skeptiq database after draining/pausing admissions.
-- Count accepted attempts in UTC, independent of report/job deletion.
begin;
lock table public.simulation_jobs in share row exclusive mode;

create table public.simulation_daily_usage (
  usage_day date not null,
  subject text not null,
  attempts integer not null check (attempts >= 0),
  primary key (usage_day,subject)
);
alter table public.simulation_daily_usage enable row level security;
revoke all on public.simulation_daily_usage from public,anon,authenticated;

-- Conservatively count accepted jobs and previous recovery attempts already
-- created or last started today. Cross-day historical attempts may overcount; no history is copied or modified.
with day as (
  select (statement_timestamp() at time zone 'UTC')::date as usage_day
), by_user as (
  select d.usage_day,j.user_id::text as subject,
         sum(greatest(coalesce(j.attempt_count,0),1))::integer as attempts
  from public.simulation_jobs j cross join day d
  where j.created_at >= d.usage_day::timestamp at time zone 'UTC'
     or j.started_at >= d.usage_day::timestamp at time zone 'UTC'
  group by d.usage_day,j.user_id
)
insert into public.simulation_daily_usage (usage_day,subject,attempts)
select usage_day,subject,attempts from by_user
union all
select d.usage_day,'global',coalesce(sum(b.attempts),0)::integer
from day d left join by_user b on b.usage_day=d.usage_day
group by d.usage_day;

-- A single locked daily global row serializes all admissions, even for
-- different users. The update also makes concurrent REPEATABLE READ
-- transactions fail rather than observe an outdated quota.
create or replace function public.reserve_simulation_daily_slot(p_user_id uuid)
returns text language plpgsql security definer set search_path=public,pg_temp
as $$
declare
  v_day date := (clock_timestamp() at time zone 'UTC')::date;
  v_global integer;
  v_user integer;
begin
  if p_user_id is null or (auth.uid() is not null and auth.uid() <> p_user_id) then
    raise exception 'Unauthorized simulation quota reservation';
  end if;
  insert into public.simulation_daily_usage(usage_day,subject,attempts)
    values(v_day,'global',0) on conflict do nothing;
  select attempts into v_global from public.simulation_daily_usage
    where usage_day=v_day and subject='global' for update;
  select attempts into v_user from public.simulation_daily_usage
    where usage_day=v_day and subject=p_user_id::text;
  if coalesce(v_user,0) >= 3 then return 'user_limit'; end if;
  if v_global >= 10 then return 'global_limit'; end if;
  insert into public.simulation_daily_usage(usage_day,subject,attempts)
    values(v_day,p_user_id::text,1)
    on conflict(usage_day,subject) do update set attempts=simulation_daily_usage.attempts+1;
  update public.simulation_daily_usage set attempts=attempts+1
    where usage_day=v_day and subject='global';
  return 'ok';
end;
$$;
revoke all on function public.reserve_simulation_daily_slot(uuid) from public,anon,authenticated;
grant execute on function public.reserve_simulation_daily_slot(uuid) to service_role;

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
  v_quota text;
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

  v_quota := public.reserve_simulation_daily_slot(p_user_id);
  if v_quota = 'user_limit' then raise exception 'Simulation daily user limit reached'; end if;
  if v_quota = 'global_limit' then raise exception 'Simulation daily global limit reached'; end if;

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
  from public,anon,authenticated;
grant execute on function public.create_simulation_job_atomic(uuid,text,text,int,int,int,text,text,int,text,uuid,text)
  to service_role;
commit;
