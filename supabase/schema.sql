-- ============================================================================
--  RAYAK | رأيك — مخطط قاعدة البيانات على Supabase
--  ملف واحد للصق كامل داخل: Supabase Dashboard > SQL Editor > New query > Run
--  آمن للتشغيل أكثر من مرة (idempotent) — لا يحذف بيانات موجودة.
--  لا يحتوي على أي مفتاح سري. المفاتيح توضع في ملف config.js على الموقع فقط.
-- ============================================================================

-- 0) ملاحظة: لا نحتاج أي امتداد إضافي.
--    الدالة gen_random_uuid() مدمجة في PostgreSQL 13+ (Supabase يشغّل 15+).

-- 1) الجداول
-- ---------------------------------------------------------------------------
-- 1.1 الملفات الشخصية: صف واحد لكل مستخدم في auth.users
--     role: 'user' أو 'admin' — لا يمكن للمستخدم تغييره (انظر الحماية أدناه)
-- ---------------------------------------------------------------------------
create table if not exists public.profiles (
  id                 uuid primary key references auth.users(id) on delete cascade,
  email              text,
  full_name          text not null default '' check (char_length(full_name) <= 120),
  phone              text check (phone is null or char_length(phone) <= 32),
  country            text check (country is null or char_length(country) <= 60),
  locale             text not null default 'ar' check (locale in ('ar','en')),
  role               text not null default 'user' check (role in ('user','admin')),
  referral_code      text not null unique check (referral_code ~ '^[A-Z0-9]{6,12}$'),
  referred_by        uuid references public.profiles(id) on delete set null,
  notify_new_surveys boolean not null default true,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

-- عمود البريد (للإصدارات السابقة) + تعبئته من auth.users + منع التكرار
alter table public.profiles add column if not exists email text;
update public.profiles p
   set email = lower(u.email)
  from auth.users u
 where u.id = p.id and p.email is null;
create unique index if not exists profiles_email_key on public.profiles (lower(email));

-- 1.2 المحافظ: رصيد لكل مستخدم. لا يكتب فيها العميل أبدًا.
create table if not exists public.wallets (
  user_id       uuid primary key references public.profiles(id) on delete cascade,
  balance_cents bigint not null default 0 check (balance_cents >= 0),
  pending_cents bigint not null default 0 check (pending_cents >= 0),
  currency      text not null default 'EGP' check (currency = 'EGP'),
  updated_at    timestamptz not null default now()
);

-- 1.3 دفتر الحركات: سجل إضافي فقط (append-only). لا تعديل ولا حذف.
--     amount_cents بإشارة: موجب = إضافة، سالب = خصم.
create table if not exists public.transactions (
  id                  bigserial primary key,
  user_id             uuid not null references public.profiles(id) on delete cascade,
  kind                text not null check (kind in (
                        'survey_reward','referral_bonus','admin_credit',
                        'admin_debit','withdrawal_hold','withdrawal_refund')),
  amount_cents        bigint not null check (amount_cents <> 0),
  balance_after_cents bigint not null check (balance_after_cents >= 0),
  ref_type            text,
  ref_id              uuid,
  note                text,
  created_by          uuid references public.profiles(id),
  created_at          timestamptz not null default now()
);
create index if not exists transactions_user_idx on public.transactions (user_id, created_at desc);

-- 1.4 الاستطلاعات
create table if not exists public.surveys (
  id                uuid primary key default gen_random_uuid(),
  title             text not null check (char_length(btrim(title)) between 3 and 160),
  description       text not null default '',
  category          text,
  estimated_minutes int  not null default 5 check (estimated_minutes between 1 and 120),
  reward_cents      bigint not null default 0 check (reward_cents between 0 and 1000000),
  status            text not null default 'draft' check (status in ('draft','published','closed')),
  funded            boolean not null default false,
  target_country    text,
  min_age           int check (min_age is null or min_age between 13 and 99),
  max_age           int check (max_age is null or max_age between 13 and 99),
  opens_at          timestamptz,
  closes_at         timestamptz,
  created_by        uuid default auth.uid() references public.profiles(id),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  published_at      timestamptz,
  constraint surveys_dates_ok check (closes_at is null or opens_at is null or closes_at > opens_at)
);
create index if not exists surveys_public_idx on public.surveys (status, funded) where status = 'published';

-- 1.5 أسئلة الاستطلاع
--     options: لأسئلة الاختيار مصفوفة نصوص ["أ","ب"]، ولمقياس رقمي {"min":1,"max":5}
create table if not exists public.questions (
  id        uuid primary key default gen_random_uuid(),
  survey_id uuid not null references public.surveys(id) on delete cascade,
  position  int  not null default 1 check (position between 1 and 200),
  type      text not null check (type in ('single','multi','text','scale')),
  prompt    text not null check (char_length(btrim(prompt)) between 3 and 500),
  options   jsonb not null default '[]'::jsonb,
  required  boolean not null default true,
  unique (survey_id, position)
);
create index if not exists questions_survey_idx on public.questions (survey_id, position);

-- 1.6 المشاركات: مشاركة واحدة لكل مستخدم لكل استطلاع
create table if not exists public.responses (
  id            uuid primary key default gen_random_uuid(),
  survey_id     uuid not null references public.surveys(id) on delete cascade,
  user_id       uuid not null references public.profiles(id) on delete cascade,
  status        text not null default 'pending' check (status in ('pending','approved','rejected')),
  reward_cents  bigint not null default 0 check (reward_cents >= 0),
  submitted_at  timestamptz not null default now(),
  reviewed_at   timestamptz,
  reviewed_by   uuid references public.profiles(id),
  review_note   text,
  unique (survey_id, user_id)
);
create index if not exists responses_user_idx on public.responses (user_id, submitted_at desc);
create index if not exists responses_status_idx on public.responses (status) where status = 'pending';

-- 1.7 الإجابات
create table if not exists public.answers (
  id          bigserial primary key,
  response_id uuid not null references public.responses(id) on delete cascade,
  question_id uuid not null references public.questions(id) on delete cascade,
  value       jsonb not null,
  unique (response_id, question_id)
);

-- 1.8 الإحالات: كود فريد لكل مستخدم، وصف واحد لكل مدعو
create table if not exists public.referrals (
  id           uuid primary key default gen_random_uuid(),
  referrer_id  uuid not null references public.profiles(id) on delete cascade,
  referred_id  uuid not null unique references public.profiles(id) on delete cascade,
  code         text not null,
  status       text not null default 'pending' check (status in ('pending','qualified','rejected')),
  bonus_cents  bigint not null default 0 check (bonus_cents >= 0),
  qualified_at timestamptz,
  created_at   timestamptz not null default now(),
  constraint referrals_no_self check (referrer_id <> referred_id)
);
create index if not exists referrals_referrer_idx on public.referrals (referrer_id, status);

-- 1.9 طلبات السحب
create table if not exists public.withdrawal_requests (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references public.profiles(id) on delete cascade,
  amount_cents bigint not null check (amount_cents >= 10000),
  method       text not null check (method in ('wallet','bank','other')),
  account_ref  text not null check (char_length(btrim(account_ref)) between 4 and 120),
  status       text not null default 'pending' check (status in ('pending','approved','paid','rejected')),
  admin_note   text,
  requested_at timestamptz not null default now(),
  decided_at   timestamptz,
  decided_by   uuid references public.profiles(id)
);
create index if not exists withdrawals_user_idx on public.withdrawal_requests (user_id, requested_at desc);
create index if not exists withdrawals_status_idx on public.withdrawal_requests (status) where status in ('pending','approved');

-- 1.10 طلبات الشركات والشراكات: تُكتب من نموذج عام، تُقرأ من الإدارة فقط
create table if not exists public.partner_requests (
  id           uuid primary key default gen_random_uuid(),
  company_name text not null check (char_length(btrim(company_name)) between 2 and 120),
  contact_name text not null check (char_length(btrim(contact_name)) between 2 and 120),
  email        text not null check (email ~* '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]{2,}$'),
  phone        text check (phone is null or char_length(phone) <= 32),
  request_type text not null check (request_type in (
                 'survey_request','pricing','deposit','withdrawal','partnership','other')),
  budget_egp   numeric(12,2) check (budget_egp is null or budget_egp >= 0),
  details      text not null check (char_length(btrim(details)) between 10 and 4000),
  status       text not null default 'new' check (status in ('new','in_review','accepted','rejected','closed')),
  user_id      uuid references public.profiles(id),
  created_at   timestamptz not null default now()
);
create index if not exists partner_requests_created_idx on public.partner_requests (created_at desc);

-- 1.11 إعدادات المنصة (رقم محفظة الإيداع، الواتساب، الحد الأدنى للسحب، مكافأة الإحالة)
create table if not exists public.app_settings (
  key        text primary key,
  value      text not null default '',
  is_public  boolean not null default false,
  updated_at timestamptz not null default now()
);
insert into public.app_settings (key, value, is_public) values
  ('deposit_wallet_number', 'يُضاف رقم المحفظة من لوحة الإدارة', true),
  ('support_whatsapp',      'يُضاف رقم الواتساب من لوحة الإدارة',  true),
  ('min_withdrawal_cents',  '10000',  true),
  ('referral_bonus_cents',  '500',    true)
on conflict (key) do nothing;

-- 1.12 سجل أعمال الإدارة (غير المالية — المالية في transactions)
create table if not exists public.admin_audit_log (
  id         bigserial primary key,
  admin_id   uuid references public.profiles(id),
  action     text not null,
  target_id  uuid,
  details    jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
-- ============================================================================
--  الجزء الثاني: الدوال والصلاحيات والحماية (RLS)
-- ============================================================================

-- 2) دوال مساعدة
-- ---------------------------------------------------------------------------
-- 2.1 هل المستخدم الحالي أدمن؟ (تقرأ من قاعدة البيانات نفسها، لا من المتصفح)
--     SECURITY DEFINER حتى لا تتعارض مع سياسات القراءة على جدول profiles.
create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.role = 'admin'
  );
$$;

-- 2.2 تحديث updated_at تلقائيًا
create or replace function public.touch_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- 2.3 توليد كود دعوة فريد لكل مستخدم
create or replace function public.generate_referral_code()
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_alphabet text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  v_code text;
  v_attempt int := 0;
begin
  loop
    v_code := '';
    for i in 1..8 loop
      v_code := v_code || substr(v_alphabet, 1 + floor(random() * length(v_alphabet))::int, 1);
    end loop;
    exit when not exists (select 1 from public.profiles where referral_code = v_code);
    v_attempt := v_attempt + 1;
    if v_attempt > 50 then
      raise exception 'تعذر إنشاء كود دعوة فريد، حاول مرة أخرى';
    end if;
  end loop;
  return v_code;
end;
$$;

-- 2.4 إنشاء الملف الشخصي والمحفظة تلقائيًا عند تسجيل حساب جديد في auth.users
--     ويُربط كود الدعوة إن أرسله المستخدم في بيانات التسجيل (metadata).
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_code text;
  v_ref text;
  v_referrer uuid;
begin
  insert into public.profiles (id, email, full_name, phone, country, referral_code)
  values (
    new.id,
    lower(new.email),
    left(coalesce(new.raw_user_meta_data->>'full_name', ''), 120),
    nullif(left(coalesce(new.raw_user_meta_data->>'phone', ''), 32), ''),
    nullif(left(coalesce(new.raw_user_meta_data->>'country', ''), 60), ''),
    public.generate_referral_code()
  )
  on conflict (id) do nothing;

  insert into public.wallets (user_id) values (new.id)
  on conflict (user_id) do nothing;

  v_ref := upper(btrim(coalesce(new.raw_user_meta_data->>'referral_code', '')));
  if v_ref <> '' then
    select p.id into v_referrer from public.profiles p where p.referral_code = v_ref;
    -- منع الإحالة الذاتية: المدعو هو نفسه صاحب الكود
    if v_referrer is not null and v_referrer <> new.id then
      update public.profiles set referred_by = v_referrer where id = new.id;
      insert into public.referrals (referrer_id, referred_id, code)
      values (v_referrer, new.id, v_ref)
      on conflict (referred_id) do nothing;
    end if;
  end if;

  return new;
end;
$$;

-- 2.4.1 مزامنة البريد عند تغييره من إعدادات الحساب
create or replace function public.sync_user_email()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.profiles set email = lower(new.email) where id = new.id;
  return new;
end;
$$;

-- 2.5 حماية أعمدة الملف الشخصي: المستخدم لا يستطيع ترقية نفسه إلى أدمن
--     (طبقة ثانية فوق صلاحيات الأعمدة الممنوحة في نهاية الملف)
create or replace function public.guard_profile_columns()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is not null and not public.is_admin() then
    new.role          := old.role;
    new.email         := old.email;
    new.referral_code := old.referral_code;
    new.referred_by   := old.referred_by;
    new.created_at    := old.created_at;
    new.id            := old.id;
  end if;
  new.updated_at := now();
  return new;
end;
$$;

-- 2.6 دفتر الحركات إضافي فقط: لا تعديل ولا حذف لأي صف بعد كتابته
create or replace function public.prevent_ledger_mutation()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'دفتر الحركات للقراءة فقط: لا يمكن تعديل أو حذف حركة مالية سابقة'
    using errcode = '42501';
end;
$$;

-- 3) الدوال المالية (SECURITY DEFINER) — كل حركة رصيد تمر من هنا
-- ---------------------------------------------------------------------------
-- 3.1 تعديل رصيد + كتابة سطر في الدفتر. داخلية: لا يستدعيها العميل مباشرة.
create or replace function public.credit_wallet(
  p_user_id    uuid,
  p_amount     bigint,
  p_kind       text,
  p_ref_type   text default null,
  p_ref_id     uuid default null,
  p_note       text default null,
  p_created_by uuid default null
)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_balance bigint;
begin
  if p_amount is null or p_amount = 0 then
    raise exception 'المبلغ يجب أن يكون أكبر من صفر' using errcode = '22023';
  end if;
  if p_kind not in ('survey_reward','referral_bonus','admin_credit','admin_debit','withdrawal_hold','withdrawal_refund') then
    raise exception 'نوع الحركة غير معروف' using errcode = '22023';
  end if;

  insert into public.wallets (user_id) values (p_user_id)
  on conflict (user_id) do nothing;

  select w.balance_cents into v_balance
  from public.wallets w where w.user_id = p_user_id
  for update;

  if v_balance + p_amount < 0 then
    raise exception 'الرصيد المتاح غير كافٍ' using errcode = 'P0001';
  end if;

  update public.wallets
     set balance_cents = v_balance + p_amount,
         updated_at = now()
   where user_id = p_user_id
  returning balance_cents into v_balance;

  insert into public.transactions
    (user_id, kind, amount_cents, balance_after_cents, ref_type, ref_id, note, created_by)
  values
    (p_user_id, p_kind, p_amount, v_balance, p_ref_type, p_ref_id, p_note, p_created_by);

  return v_balance;
end;
$$;

-- 3.2 إرسال مشاركة في استطلاع (مرة واحدة لكل مستخدم لكل استطلاع)
create or replace function public.submit_survey_response(p_survey_id uuid, p_answers jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_survey public.surveys%rowtype;
  v_response_id uuid;
  v_missing int;
  v_bad int;
begin
  if v_uid is null then
    raise exception 'يجب تسجيل الدخول أولاً' using errcode = '42501';
  end if;
  if p_answers is null or jsonb_typeof(p_answers) <> 'array' then
    raise exception 'صيغة الإجابات غير صحيحة' using errcode = '22023';
  end if;

  select * into v_survey from public.surveys s where s.id = p_survey_id;
  if not found then
    raise exception 'الاستطلاع غير موجود' using errcode = 'P0002';
  end if;
  if v_survey.status <> 'published' or v_survey.funded = false then
    raise exception 'هذا الاستطلاع غير متاح للمشاركة حاليًا' using errcode = 'P0001';
  end if;
  if v_survey.opens_at is not null and v_survey.opens_at > now() then
    raise exception 'لم يبدأ هذا الاستطلاع بعد' using errcode = 'P0001';
  end if;
  if v_survey.closes_at is not null and v_survey.closes_at <= now() then
    raise exception 'انتهى وقت هذا الاستطلاع' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.responses r where r.survey_id = p_survey_id and r.user_id = v_uid) then
    raise exception 'لقد شاركت في هذا الاستطلاع بالفعل' using errcode = '23505';
  end if;

  -- التحقق من صيغة معرفات الأسئلة
  select count(*) into v_bad
  from jsonb_array_elements(p_answers) a
  where (a->>'question_id') is null
     or (a->>'question_id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  if v_bad > 0 then
    raise exception 'صيغة الأسئلة غير صحيحة' using errcode = '22023';
  end if;

  -- كل سؤال إلزامي في هذا الاستطلاع يجب أن تكون له إجابة غير فارغة
  select count(*) into v_missing
  from public.questions q
  where q.survey_id = p_survey_id
    and q.required
    and not exists (
      select 1 from jsonb_array_elements(p_answers) a
      where (a->>'question_id')::uuid = q.id
        and a ? 'value'
        and a->'value' not in ('null'::jsonb, '""'::jsonb, '[]'::jsonb)
    );
  if v_missing > 0 then
    raise exception 'يرجى الإجابة على جميع الأسئلة الإلزامية (% سؤال ناقص)', v_missing using errcode = 'P0001';
  end if;

  -- قيم الاختيار يجب أن تكون من الخيارات المعرفة في السؤال نفسه
  select count(*) into v_bad
  from jsonb_array_elements(p_answers) a
  join public.questions q on q.id = (a->>'question_id')::uuid
  cross join lateral jsonb_array_elements_text(
    case when jsonb_typeof(a->'value') = 'array' then a->'value'
         else jsonb_build_array(a->'value') end
  ) as v(val)
  where q.survey_id = p_survey_id
    and q.type in ('single','multi')
    and v.val not in (select o.val from jsonb_array_elements_text(q.options) as o(val));
  if v_bad > 0 then
    raise exception 'إحدى الإجابات لا تطابق خيارات السؤال' using errcode = '22023';
  end if;

  insert into public.responses (survey_id, user_id, reward_cents)
  values (p_survey_id, v_uid, v_survey.reward_cents)
  returning id into v_response_id;

  insert into public.answers (response_id, question_id, value)
  select v_response_id, (a->>'question_id')::uuid, coalesce(a->'value', 'null'::jsonb)
  from jsonb_array_elements(p_answers) a
  join public.questions q on q.id = (a->>'question_id')::uuid and q.survey_id = p_survey_id
  on conflict (response_id, question_id) do nothing;

  return v_response_id;
exception
  when unique_violation then
    raise exception 'لقد شاركت في هذا الاستطلاع بالفعل' using errcode = '23505';
end;
$$;

-- 3.3 اعتماد/رفض مشاركة (إدارة فقط). الاعتماد هو الذي يضيف المكافأة.
create or replace function public.review_response(
  p_response_id uuid,
  p_approve boolean,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_admin uuid := auth.uid();
  v_resp public.responses%rowtype;
  v_bonus bigint;
  v_ref public.referrals%rowtype;
  v_first boolean;
begin
  if not public.is_admin() then
    raise exception 'هذه العملية للإدارة فقط' using errcode = '42501';
  end if;

  select * into v_resp from public.responses r where r.id = p_response_id for update;
  if not found then
    raise exception 'المشاركة غير موجودة' using errcode = 'P0002';
  end if;
  if v_resp.status <> 'pending' then
    raise exception 'تمت مراجعة هذه المشاركة مسبقًا' using errcode = 'P0001';
  end if;

  if p_approve then
    update public.responses
       set status = 'approved', reviewed_at = now(), reviewed_by = v_admin, review_note = p_note
     where id = p_response_id;

    if v_resp.reward_cents > 0 then
      perform public.credit_wallet(v_resp.user_id, v_resp.reward_cents, 'survey_reward',
                                   'response', v_resp.id, 'مكافأة استطلاع معتمد', v_admin);
    end if;

    -- تأهيل الإحالة: فقط عند أول مشاركة معتمدة للمستخدم المدعو
    select not exists (
      select 1 from public.responses r
      where r.user_id = v_resp.user_id and r.status = 'approved' and r.id <> v_resp.id
    ) into v_first;

    if v_first then
      select * into v_ref from public.referrals rf
      where rf.referred_id = v_resp.user_id and rf.status = 'pending';
      if found then
        v_bonus := coalesce((select s.value::bigint from public.app_settings s where s.key = 'referral_bonus_cents'), 0);
        update public.referrals
           set status = 'qualified', qualified_at = now(), bonus_cents = v_bonus
         where id = v_ref.id;
        if v_bonus > 0 then
          perform public.credit_wallet(v_ref.referrer_id, v_bonus, 'referral_bonus',
                                       'referral', v_ref.id, 'مكافأة إحالة', v_admin);
        end if;
      end if;
    end if;
  else
    update public.responses
       set status = 'rejected', reviewed_at = now(), reviewed_by = v_admin, review_note = p_note
     where id = p_response_id;
  end if;

  insert into public.admin_audit_log (admin_id, action, target_id, details)
  values (v_admin, case when p_approve then 'response_approved' else 'response_rejected' end,
          p_response_id, jsonb_build_object('note', p_note));

  return jsonb_build_object('ok', true, 'status', case when p_approve then 'approved' else 'rejected' end);
end;
$$;

-- 3.4 طلب سحب: يتحقق من الرصيد والحد الأدنى ثم يخصم المبلغ فورًا ويجمّده
create or replace function public.request_withdrawal(
  p_amount_cents bigint,
  p_method text,
  p_account_ref text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_min bigint;
  v_bal bigint;
  v_id uuid;
begin
  if v_uid is null then
    raise exception 'يجب تسجيل الدخول أولاً' using errcode = '42501';
  end if;
  v_min := coalesce((select s.value::bigint from public.app_settings s where s.key = 'min_withdrawal_cents'), 10000);
  if p_amount_cents is null or p_amount_cents < v_min then
    raise exception 'الحد الأدنى لطلب السحب % جنيه', (v_min / 100) using errcode = '22023';
  end if;
  if p_method is null or p_method not in ('wallet','bank','other') then
    raise exception 'وسيلة الاستلام غير صحيحة' using errcode = '22023';
  end if;
  if p_account_ref is null or char_length(btrim(p_account_ref)) < 4 then
    raise exception 'أدخل بيانات استلام صحيحة (رقم محفظة أو حساب)' using errcode = '22023';
  end if;
  if exists (
    select 1 from public.withdrawal_requests w
    where w.user_id = v_uid and w.status in ('pending','approved')
  ) then
    raise exception 'لديك طلب سحب قيد المراجعة بالفعل' using errcode = 'P0001';
  end if;

  select w.balance_cents into v_bal from public.wallets w where w.user_id = v_uid for update;
  if v_bal is null or v_bal < p_amount_cents then
    raise exception 'الرصيد المتاح غير كافٍ' using errcode = 'P0001';
  end if;

  insert into public.withdrawal_requests (user_id, amount_cents, method, account_ref)
  values (v_uid, p_amount_cents, p_method, btrim(p_account_ref))
  returning id into v_id;

  -- خصم فوري من الرصيد المتاح + تجميده في pending حتى قرار الإدارة
  perform public.credit_wallet(v_uid, -p_amount_cents, 'withdrawal_hold',
                               'withdrawal', v_id, 'طلب سحب رقم ' || v_id::text, v_uid);
  update public.wallets
     set pending_cents = pending_cents + p_amount_cents, updated_at = now()
   where user_id = v_uid;

  return v_id;
end;
$$;

-- 3.5 تغيير حالة طلب سحب (إدارة فقط)
--     pending -> approved (تمت الموافقة، بانتظار التحويل)
--     approved -> paid (تم التحويل فعليًا: يُستهلك المبلغ المجمّد)
--     pending/approved -> rejected (يُعاد المبلغ إلى الرصيد المتاح)
create or replace function public.admin_set_withdrawal_status(
  p_request_id uuid,
  p_status text,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_admin uuid := auth.uid();
  v_req public.withdrawal_requests%rowtype;
begin
  if not public.is_admin() then
    raise exception 'هذه العملية للإدارة فقط' using errcode = '42501';
  end if;
  if p_status not in ('approved','paid','rejected') then
    raise exception 'حالة غير معروفة' using errcode = '22023';
  end if;

  select * into v_req from public.withdrawal_requests w where w.id = p_request_id for update;
  if not found then
    raise exception 'طلب السحب غير موجود' using errcode = 'P0002';
  end if;

  if p_status = 'approved' and v_req.status <> 'pending' then
    raise exception 'لا يمكن اعتماد طلب في حالة %', v_req.status using errcode = 'P0001';
  end if;
  if p_status = 'paid' and v_req.status <> 'approved' then
    raise exception 'يجب اعتماد الطلب قبل تسجيل التحويل' using errcode = 'P0001';
  end if;
  if p_status = 'rejected' and v_req.status not in ('pending','approved') then
    raise exception 'لا يمكن رفض طلب في حالة %', v_req.status using errcode = 'P0001';
  end if;

  if p_status = 'paid' then
    update public.wallets
       set pending_cents = greatest(pending_cents - v_req.amount_cents, 0), updated_at = now()
     where user_id = v_req.user_id;
  elsif p_status = 'rejected' then
    perform public.credit_wallet(v_req.user_id, v_req.amount_cents, 'withdrawal_refund',
                                 'withdrawal', v_req.id, 'إعادة مبلغ طلب سحب مرفوض', v_admin);
    update public.wallets
       set pending_cents = greatest(pending_cents - v_req.amount_cents, 0), updated_at = now()
     where user_id = v_req.user_id;
  end if;

  update public.withdrawal_requests
     set status = p_status, admin_note = p_note, decided_at = now(), decided_by = v_admin
   where id = p_request_id;

  insert into public.admin_audit_log (admin_id, action, target_id, details)
  values (v_admin, 'withdrawal_' || p_status, p_request_id,
          jsonb_build_object('amount_cents', v_req.amount_cents, 'note', p_note));

  return jsonb_build_object('ok', true, 'status', p_status);
end;
$$;

-- 3.6 تعديل رصيد مستخدم يدويًا (إدارة فقط، مع سبب إلزامي ويسجل في الدفتر)
create or replace function public.admin_adjust_balance(
  p_user_id uuid,
  p_amount_cents bigint,
  p_reason text
)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_admin uuid := auth.uid();
  v_kind text;
  v_balance bigint;
begin
  if not public.is_admin() then
    raise exception 'هذه العملية للإدارة فقط' using errcode = '42501';
  end if;
  if p_reason is null or char_length(btrim(p_reason)) < 3 then
    raise exception 'يجب كتابة سبب التعديل' using errcode = '22023';
  end if;
  v_kind := case when p_amount_cents > 0 then 'admin_credit' else 'admin_debit' end;

  v_balance := public.credit_wallet(p_user_id, p_amount_cents, v_kind,
                                    'admin', null, btrim(p_reason), v_admin);

  insert into public.admin_audit_log (admin_id, action, target_id, details)
  values (v_admin, 'balance_adjust', p_user_id,
          jsonb_build_object('amount_cents', p_amount_cents, 'reason', p_reason));

  return v_balance;
end;
$$;

-- 3.7 نشر أو إغلاق استطلاع (إدارة فقط) — النشر يتطلب سؤالًا واحدًا على الأقل
create or replace function public.admin_set_survey_status(p_survey_id uuid, p_status text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_admin uuid := auth.uid();
  v_count int;
begin
  if not public.is_admin() then
    raise exception 'هذه العملية للإدارة فقط' using errcode = '42501';
  end if;
  if p_status not in ('draft','published','closed') then
    raise exception 'حالة غير معروفة' using errcode = '22023';
  end if;

  if p_status = 'published' then
    select count(*) into v_count from public.questions q where q.survey_id = p_survey_id;
    if v_count = 0 then
      raise exception 'لا يمكن نشر استطلاع بدون أسئلة' using errcode = 'P0001';
    end if;
  end if;

  update public.surveys
     set status = p_status,
         published_at = case when p_status = 'published' then coalesce(published_at, now()) else published_at end,
         updated_at = now()
   where id = p_survey_id;

  insert into public.admin_audit_log (admin_id, action, target_id, details)
  values (v_admin, 'survey_' || p_status, p_survey_id, '{}'::jsonb);

  return jsonb_build_object('ok', true, 'status', p_status);
end;
$$;

-- 3.8 طلب شركة/باحث: يُكتب من الزائر بدون تسجيل دخول، ويُقرأ من الإدارة فقط
create or replace function public.create_partner_request(
  p_company_name text,
  p_contact_name text,
  p_email text,
  p_phone text,
  p_request_type text,
  p_budget_egp numeric,
  p_details text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_email text := lower(btrim(coalesce(p_email, '')));
begin
  if char_length(btrim(coalesce(p_company_name,''))) < 2 then
    raise exception 'اسم الشركة مطلوب' using errcode = '22023';
  end if;
  if char_length(btrim(coalesce(p_contact_name,''))) < 2 then
    raise exception 'اسم مسؤول التواصل مطلوب' using errcode = '22023';
  end if;
  if v_email !~* '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]{2,}$' then
    raise exception 'البريد الإلكتروني غير صحيح' using errcode = '22023';
  end if;
  if p_request_type is null or p_request_type not in ('survey_request','pricing','deposit','withdrawal','partnership','other') then
    raise exception 'نوع الطلب غير صحيح' using errcode = '22023';
  end if;
  if char_length(btrim(coalesce(p_details,''))) < 10 then
    raise exception 'اكتب تفاصيل الطلب (10 أحرف على الأقل)' using errcode = '22023';
  end if;
  if (select count(*) from public.partner_requests p
      where p.email = v_email and p.created_at > now() - interval '1 hour') >= 3 then
    raise exception 'تم استلام طلبك بالفعل، وسنتواصل معك قريبًا' using errcode = 'P0001';
  end if;

  insert into public.partner_requests
    (company_name, contact_name, email, phone, request_type, budget_egp, details, user_id)
  values
    (btrim(p_company_name), btrim(p_contact_name), v_email,
     nullif(btrim(coalesce(p_phone,'')), ''), p_request_type,
     case when p_budget_egp is null then null else round(p_budget_egp, 2) end,
     btrim(p_details), auth.uid())
  returning id into v_id;

  return v_id;
end;
$$;

-- 3.9 تحديث حالة طلب شركة (إدارة فقط)
create or replace function public.admin_set_partner_status(p_id uuid, p_status text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() then
    raise exception 'هذه العملية للإدارة فقط' using errcode = '42501';
  end if;
  if p_status not in ('new','in_review','accepted','rejected','closed') then
    raise exception 'حالة غير معروفة' using errcode = '22023';
  end if;
  update public.partner_requests set status = p_status where id = p_id;
  insert into public.admin_audit_log (admin_id, action, target_id, details)
  values (auth.uid(), 'partner_' || p_status, p_id, '{}'::jsonb);
  return jsonb_build_object('ok', true, 'status', p_status);
end;
$$;
-- ============================================================================
--  الجزء الثالث: المشغلات (Triggers) + الحماية (RLS) + الصلاحيات
-- ============================================================================

-- 4) المشغلات
-- ---------------------------------------------------------------------------
drop trigger if exists trg_profiles_guard on public.profiles;
create trigger trg_profiles_guard
  before update on public.profiles
  for each row execute function public.guard_profile_columns();

drop trigger if exists trg_surveys_touch on public.surveys;
create trigger trg_surveys_touch
  before update on public.surveys
  for each row execute function public.touch_updated_at();

drop trigger if exists trg_transactions_append_only on public.transactions;
create trigger trg_transactions_append_only
  before update or delete on public.transactions
  for each row execute function public.prevent_ledger_mutation();

drop trigger if exists on_auth_user_email_changed on auth.users;
create trigger on_auth_user_email_changed
  after update of email on auth.users
  for each row execute function public.sync_user_email();

-- إنشاء الملف الشخصي والمحفظة تلقائيًا بعد تسجيل أي حساب جديد
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- 5) تشغيل الحماية على كل الجداول
-- ---------------------------------------------------------------------------
alter table public.profiles            enable row level security;
alter table public.wallets             enable row level security;
alter table public.transactions        enable row level security;
alter table public.surveys             enable row level security;
alter table public.questions           enable row level security;
alter table public.responses           enable row level security;
alter table public.answers             enable row level security;
alter table public.referrals           enable row level security;
alter table public.withdrawal_requests enable row level security;
alter table public.partner_requests    enable row level security;
alter table public.app_settings        enable row level security;
alter table public.admin_audit_log     enable row level security;

-- 6) السياسات
-- ---------------------------------------------------------------------------
-- 6.1 الملفات الشخصية: كل مستخدم يقرأ ويعدّل ملفه فقط، والإدارة ترى الجميع
drop policy if exists profiles_select on public.profiles;
create policy profiles_select on public.profiles
  for select to authenticated
  using (id = auth.uid() or public.is_admin());

drop policy if exists profiles_update_own on public.profiles;
create policy profiles_update_own on public.profiles
  for update to authenticated
  using (id = auth.uid())
  with check (id = auth.uid());

drop policy if exists profiles_admin_write on public.profiles;
create policy profiles_admin_write on public.profiles
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());

-- 6.2 المحافظ: قراءة الرصيد فقط. لا توجد أي سياسة كتابة => لا يستطيع العميل
--     تعديل رصيده. كل الحركة تمر من الدوال المالية (SECURITY DEFINER).
drop policy if exists wallets_select on public.wallets;
create policy wallets_select on public.wallets
  for select to authenticated
  using (user_id = auth.uid() or public.is_admin());

-- 6.3 دفتر الحركات: قراءة حركاتك فقط + الإدارة. لا كتابة إطلاقًا.
drop policy if exists transactions_select on public.transactions;
create policy transactions_select on public.transactions
  for select to authenticated
  using (user_id = auth.uid() or public.is_admin());

-- 6.4 الاستطلاعات: القراءة العامة للمنشور والممول فقط، والكتابة للإدارة
drop policy if exists surveys_public_read on public.surveys;
create policy surveys_public_read on public.surveys
  for select to anon, authenticated
  using ((status = 'published' and funded = true) or public.is_admin());

drop policy if exists surveys_admin_write on public.surveys;
create policy surveys_admin_write on public.surveys
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());

-- 6.5 الأسئلة: تُقرأ مع الاستطلاع المنشور الممول فقط
drop policy if exists questions_public_read on public.questions;
create policy questions_public_read on public.questions
  for select to anon, authenticated
  using (
    exists (
      select 1 from public.surveys s
      where s.id = questions.survey_id and s.status = 'published' and s.funded = true
    )
    or public.is_admin()
  );

drop policy if exists questions_admin_write on public.questions;
create policy questions_admin_write on public.questions
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());

-- 6.6 المشاركات: يقرأ المستخدم مشاركاته فقط. الإدخال عبر الدالة فقط
--     (لا سياسة insert) حتى لا يمكن تجاوز التحقق أو تكرار المشاركة.
drop policy if exists responses_select on public.responses;
create policy responses_select on public.responses
  for select to authenticated
  using (user_id = auth.uid() or public.is_admin());

-- 6.7 الإجابات: صاحب المشاركة فقط أو الإدارة
drop policy if exists answers_select on public.answers;
create policy answers_select on public.answers
  for select to authenticated
  using (
    exists (
      select 1 from public.responses r
      where r.id = answers.response_id
        and (r.user_id = auth.uid() or public.is_admin())
    )
  );

-- 6.8 الإحالات: صاحب الكود يرى من دعاهم، والمدعو يرى إحالته
drop policy if exists referrals_select on public.referrals;
create policy referrals_select on public.referrals
  for select to authenticated
  using (referrer_id = auth.uid() or referred_id = auth.uid() or public.is_admin());

-- 6.9 طلبات السحب: صاحب الطلب والإدارة فقط. الإنشاء والتغيير عبر الدوال.
drop policy if exists withdrawals_select on public.withdrawal_requests;
create policy withdrawals_select on public.withdrawal_requests
  for select to authenticated
  using (user_id = auth.uid() or public.is_admin());

-- 6.10 طلبات الشركات: الإدارة فقط تقرأ. الزائر يكتب عبر الدالة فقط.
drop policy if exists partner_requests_admin_read on public.partner_requests;
create policy partner_requests_admin_read on public.partner_requests
  for select to authenticated
  using (public.is_admin());

drop policy if exists partner_requests_admin_write on public.partner_requests;
create policy partner_requests_admin_write on public.partner_requests
  for update to authenticated
  using (public.is_admin())
  with check (public.is_admin());

-- 6.11 إعدادات المنصة: العام يُقرأ للجميع، والكتابة للإدارة
drop policy if exists app_settings_read on public.app_settings;
create policy app_settings_read on public.app_settings
  for select to anon, authenticated
  using (is_public = true or public.is_admin());

drop policy if exists app_settings_admin_write on public.app_settings;
create policy app_settings_admin_write on public.app_settings
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());

-- 6.12 سجل الإدارة: للإدارة فقط
drop policy if exists admin_audit_read on public.admin_audit_log;
create policy admin_audit_read on public.admin_audit_log
  for select to authenticated
  using (public.is_admin());

-- 7) الصلاحيات (Grants)
-- ---------------------------------------------------------------------------
revoke all on all tables in schema public from anon, authenticated;
grant usage on schema public to anon, authenticated;

grant select on public.profiles to authenticated;
-- المستخدم يعدّل هذه الأعمدة فقط؛ الدور (role) وكود الدعوة والمُحيل غير قابلة للتعديل
grant update (full_name, phone, country, locale, notify_new_surveys) on public.profiles to authenticated;

grant select on public.wallets to authenticated;
grant select on public.transactions to authenticated;

grant select on public.surveys to anon, authenticated;
grant insert, update, delete on public.surveys to authenticated;      -- RLS: الإدارة فقط

grant select on public.questions to anon, authenticated;
grant insert, update, delete on public.questions to authenticated;    -- RLS: الإدارة فقط

grant select on public.responses to authenticated;
grant select on public.answers to authenticated;
grant select on public.referrals to authenticated;
grant select on public.withdrawal_requests to authenticated;
grant select on public.partner_requests to authenticated;             -- RLS: الإدارة فقط
grant select on public.app_settings to anon, authenticated;
grant insert, update, delete on public.app_settings to authenticated; -- RLS: الإدارة فقط
grant select on public.admin_audit_log to authenticated;              -- RLS: الإدارة فقط

-- 8) صلاحيات تنفيذ الدوال
-- ---------------------------------------------------------------------------
revoke all on function public.credit_wallet(uuid, bigint, text, text, uuid, text, uuid) from public, anon, authenticated;
revoke all on function public.generate_referral_code() from public, anon, authenticated;
revoke all on function public.handle_new_user() from public, anon, authenticated;
revoke all on function public.guard_profile_columns() from public, anon, authenticated;
revoke all on function public.sync_user_email() from public, anon, authenticated;
revoke all on function public.prevent_ledger_mutation() from public, anon, authenticated;

revoke all on function public.is_admin() from public;
grant execute on function public.is_admin() to anon, authenticated;

revoke all on function public.submit_survey_response(uuid, jsonb) from public;
grant execute on function public.submit_survey_response(uuid, jsonb) to authenticated;

revoke all on function public.request_withdrawal(bigint, text, text) from public;
grant execute on function public.request_withdrawal(bigint, text, text) to authenticated;

revoke all on function public.create_partner_request(text, text, text, text, text, numeric, text) from public;
grant execute on function public.create_partner_request(text, text, text, text, text, numeric, text) to anon, authenticated;

revoke all on function public.review_response(uuid, boolean, text) from public;
grant execute on function public.review_response(uuid, boolean, text) to authenticated;

revoke all on function public.admin_set_withdrawal_status(uuid, text, text) from public;
grant execute on function public.admin_set_withdrawal_status(uuid, text, text) to authenticated;

revoke all on function public.admin_adjust_balance(uuid, bigint, text) from public;
grant execute on function public.admin_adjust_balance(uuid, bigint, text) to authenticated;

revoke all on function public.admin_set_survey_status(uuid, text) from public;
grant execute on function public.admin_set_survey_status(uuid, text) to authenticated;

revoke all on function public.admin_set_partner_status(uuid, text) from public;
grant execute on function public.admin_set_partner_status(uuid, text) to authenticated;

-- ============================================================================
-- 9) بعد إنشاء حسابك من الموقع، اجعل نفسك أدمن: بدّل البريد ثم شغّل السطر
-- ============================================================================
-- update public.profiles
--    set role = 'admin'
--  where id = (select id from auth.users where email = 'ضع_بريدك_هنا@example.com');
--
-- للتحقق:  select id, full_name, role from public.profiles order by created_at desc limit 5;

-- ============================================================================
-- 10) بيانات تجريبية اختيارية (استطلاع واحد بثلاثة أسئلة) — للتجربة فقط
--     شغّل هذا الجزء إذا أردت اختبار المشاركة والمكافأة قبل إضافة استطلاعات حقيقية
-- ============================================================================
-- insert into public.surveys (title, description, category, estimated_minutes, reward_cents, status, funded)
-- values ('عادات التسوق عبر الإنترنت', 'استطلاع تجريبي قصير عن عادات الشراء.', 'تسوق', 3, 500, 'draft', true)
-- returning id;
--
-- ثم استخدم الـ id الناتج في السطور التالية بدل <SURVEY_ID>:
-- insert into public.questions (survey_id, position, type, prompt, options) values
--  ('<SURVEY_ID>', 1, 'single', 'كم مرة تتسوق عبر الإنترنت؟', '["يوميًا","أسبوعيًا","شهريًا","نادرًا"]'),
--  ('<SURVEY_ID>', 2, 'single', 'ما العامل الأهم عند الشراء؟', '["السعر","الجودة","سرعة التوصيل","التقييمات"]'),
--  ('<SURVEY_ID>', 3, 'text',   'اكتب اقتراحًا لتحسين تجربة التسوق (اختياري)', '[]');
--
-- ثم انشر الاستطلاع (أو من لوحة الإدارة):
-- select public.admin_set_survey_status('<SURVEY_ID>', 'published');
-- ============================================================================
