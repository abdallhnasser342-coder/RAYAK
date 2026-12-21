/* ==========================================================================
   RAYAK | رأيك — app.js
   كل الاتصال بقاعدة البيانات يمر من هذا الملف. لا يوجد أي مفتاح سري هنا.
   المفتاح المستخدم هو المفتاح العام (anon / publishable) فقط،
   والحماية الحقيقية في قاعدة البيانات عبر RLS والدوال (SECURITY DEFINER).
   ========================================================================== */
(function () {
  'use strict';

  /* ------------------------------ 1) الإعدادات ------------------------------ */
  var CFG = window.RAYAK_CONFIG || {};
  var PLACEHOLDER = /PASTE_|YOUR_|PUT_|example\.supabase\.co|SUPABASE_URL_HERE|SUPABASE_ANON_KEY_HERE/i;

  function isConfigured() {
    var u = String(CFG.SUPABASE_URL || '').trim();
    var k = String(CFG.SUPABASE_ANON_KEY || '').trim();
    if (!u || !k) return false;
    if (PLACEHOLDER.test(u) || PLACEHOLDER.test(k)) return false;
    return /^https?:\/\/[^\s]+$/i.test(u) && k.length > 20;
  }

  var CONFIGURED = isConfigured();
  var NOT_CONFIGURED_MSG = 'لم يتم ربط قاعدة البيانات بعد. افتح ملف config.js وضع فيه رابط المشروع والمفتاح العام (anon) من Supabase، ثم أعد تحميل الصفحة.';
  var sb = null;
  var session = null;
  var profile = null;
  var settings = {};
  var adminSurveyId = null;
  var adminTab = 'users';

  var pages = ['home', 'login', 'signup', 'surveys', 'survey-details', 'wallet', 'referrals', 'profile', 'companies', 'about', 'admin'];

  /* ------------------------------ 2) أدوات عامة ----------------------------- */
  function $(id) { return document.getElementById(id); }
  function show(el) { if (el) el.classList.remove('hidden'); }
  function hide(el) { if (el) el.classList.add('hidden'); }
  function esc(s) {
    return String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function egp(cents) { return (Number(cents || 0) / 100).toFixed(2) + ' ج'; }
  function centsFromEgp(v) { return Math.round(Number(v || 0) * 100); }
  function fmtDate(iso) {
    if (!iso) return '';
    try { return new Date(iso).toLocaleDateString('ar-EG', { year: 'numeric', month: 'short', day: 'numeric' }); }
    catch (e) { return String(iso).slice(0, 10); }
  }
  function msg(el, text, kind) {
    if (!el) return;
    el.textContent = text || '';
    el.className = 'msg show ' + (kind || 'info');
  }
  function clearMsg(el) { if (el) { el.textContent = ''; el.className = 'msg'; } }
  var toastTimer = null;
  function toast(text, kind) {
    var t = $('toast');
    if (!t) return;
    t.textContent = text;
    t.className = 'toast show ' + (kind || '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.className = 'toast'; }, 4500);
  }
  function busy(btn, on, label) {
    if (!btn) return;
    if (on) { btn.dataset.label = btn.textContent; btn.textContent = label || 'جارٍ التنفيذ...'; btn.disabled = true; }
    else { if (btn.dataset.label) btn.textContent = btn.dataset.label; btn.disabled = false; }
  }

  /* ترجمة أخطاء Supabase الشائعة إلى رسائل عربية واضحة */
  function errText(err) {
    if (!err) return 'حدث خطأ غير متوقع.';
    var m = String(err.message || err.error_description || err.msg || err || '').trim();
    m = m.replace(/^ERROR:\s*/i, '').trim();
    var map = [
      [/invalid login credentials/i, 'البريد الإلكتروني أو كلمة المرور غير صحيحة.'],
      [/email not confirmed/i, 'لم يتم تأكيد بريدك الإلكتروني بعد. افتح رسالة التأكيد التي وصلتك أولاً.'],
      [/user already registered|already been registered/i, 'هذا البريد مسجل بالفعل. جرّب تسجيل الدخول.'],
      [/password should be at least|password is too short/i, 'كلمة المرور قصيرة: استخدم 6 أحرف على الأقل.'],
      [/invalid email|email address .* is invalid/i, 'البريد الإلكتروني غير صحيح.'],
      [/rate limit|too many requests|over_email_send_rate_limit/i, 'محاولات كثيرة في وقت قصير. انتظر قليلاً ثم أعد المحاولة.'],
      [/failed to fetch|networkerror|network error/i, 'تعذر الاتصال بالخادم. تحقق من الإنترنت ثم أعد المحاولة.'],
      [/jwt|invalid api key|no api key/i, 'إعدادات الربط غير صحيحة: تحقق من رابط المشروع والمفتاح العام في config.js.'],
      [/relation .* does not exist|schema cache/i, 'قاعدة البيانات غير مهيأة بعد: شغّل ملف schema.sql في Supabase أولاً.'],
      [/permission denied|42501/i, 'ليس لديك صلاحية لتنفيذ هذه العملية.'],
      [/row-level security/i, 'ليس لديك صلاحية لتنفيذ هذه العملية.']
    ];
    for (var i = 0; i < map.length; i++) { if (map[i][0].test(m)) return map[i][1]; }
    return m || 'حدث خطأ غير متوقع.';
  }

  /* ------------------------------ 3) التنقل -------------------------------- */
  function parseHash() {
    var h = String(location.hash || '').replace(/^#/, '');
    var q = '';
    var i = h.indexOf('?');
    if (i >= 0) { q = h.slice(i + 1); h = h.slice(0, i); }
    return { page: h || 'home', query: q };
  }
  function queryParam(q, name) {
    var parts = String(q || '').split('&');
    for (var i = 0; i < parts.length; i++) {
      var kv = parts[i].split('=');
      if (decodeURIComponent(kv[0] || '') === name) return decodeURIComponent(kv[1] || '');
    }
    return '';
  }
  function go(page, query) { location.hash = '#' + page + (query ? '?' + query : ''); }

  function showPage(name) {
    if (pages.indexOf(name) < 0) name = 'home';
    pages.forEach(function (p) {
      var sec = $('page-' + p);
      if (sec) sec.classList.toggle('active', p === name);
    });
    document.querySelectorAll('#drawerLinks button').forEach(function (b) {
      b.classList.toggle('active', b.dataset.page === name);
    });
    closeDrawer();
    window.scrollTo({ top: 0, behavior: 'smooth' });
    onEnter(name);
  }

  function openDrawer() { var d = $('drawer'), b = $('backdrop'); if (d) d.classList.add('open'); if (b) b.classList.add('show'); }
  function closeDrawer() {
    var d = $('drawer'), b = $('backdrop');
    if (d) d.classList.remove('open');
    if (b) b.classList.remove('show');
    // إزالة التركيز من زر القائمة المنسحبة حتى لا ينزلق المتصفح أفقيًا
    var a = document.activeElement;
    if (a && d && d.contains(a) && a.blur) a.blur();
    if (window.scrollX !== 0) window.scrollTo(0, window.scrollY);
  }

  var entered = {};
  function onEnter(name) {
    var q = parseHash().query;
    if (name === 'surveys') loadSurveys();
    else if (name === 'survey-details') openSurvey(queryParam(q, 'id'));
    else if (name === 'wallet') loadWallet();
    else if (name === 'referrals') loadReferrals();
    else if (name === 'profile') fillProfileForm();
    else if (name === 'companies') loadPublicSettings();
    else if (name === 'admin') loadAdmin();
    else if (name === 'signup') { var ref = queryParam(q, 'ref'); if (ref && $('regRef') && !$('regRef').value) $('regRef').value = ref.toUpperCase(); }
  }

  /* ------------------------------ 4) حالة الدخول --------------------------- */
  async function initAuth() {
    if (!CONFIGURED) { refreshChrome(); return; }
    /* Supabase يستهلك وسم type=recovery من الرابط أثناء التهيئة، فنلتقطه قبلها */
    var hadRecoveryLink = /type=recovery/.test(location.hash) || /type=recovery/.test(location.search);
    try {
      sb = window.supabase.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_ANON_KEY, {
        auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
      });
    } catch (e) {
      CONFIGURED = false;
      refreshChrome();
      return;
    }
    try {
      var res = await sb.auth.getSession();
      session = (res && res.data && res.data.session) || null;
      if (session) await loadProfile();
    } catch (e) { console.warn(e); }

    sb.auth.onAuthStateChange(function (evt, s) {
      session = s || null;
      if (session) { loadProfile().then(refreshChrome); } else { profile = null; refreshChrome(); }
      if (evt === 'PASSWORD_RECOVERY') showRecovery();
    });
    if (hadRecoveryLink) showRecovery();
    refreshChrome();
  }

  async function loadProfile() {
    if (!sb || !session) { profile = null; return null; }
    var r = await sb.from('profiles')
      .select('id,email,full_name,phone,country,locale,role,referral_code,notify_new_surveys,created_at')
      .eq('id', session.user.id)
      .maybeSingle();
    if (r.error) { console.warn('profile', r.error); profile = null; return null; }
    profile = r.data || null;
    return profile;
  }

  function isAdmin() { return !!(profile && profile.role === 'admin'); }

  function refreshChrome() {
    var loggedIn = !!session;
    document.querySelectorAll('[data-auth="in"]').forEach(function (el) { el.classList.toggle('hidden', !loggedIn); });
    document.querySelectorAll('[data-auth="out"]').forEach(function (el) { el.classList.toggle('hidden', loggedIn); });
    var navAdmin = $('navAdmin');
    if (navAdmin) navAdmin.classList.toggle('hidden', !isAdmin());
    var entryBtn = $('adminEntryBtn');
    if (entryBtn) entryBtn.textContent = isAdmin() ? 'فتح لوحة الإدارة' : 'لوحة الإدارة (للمشرفين فقط)';
    var note = $('adminEntryNote');
    if (note) {
      note.textContent = !loggedIn
        ? 'سجّل الدخول بحساب مشرف للوصول إلى لوحة الإدارة.'
        : (isAdmin() ? 'حسابك مشرف، ولوحة الإدارة متاحة لك.' : 'هذا الحساب ليس مشرفًا، ولن تُعرض أي بيانات إدارية.');
    }
    var notice = $('dbNotice');
    if (notice) {
      if (!CONFIGURED) {
        notice.textContent = NOT_CONFIGURED_MSG;
        notice.style.display = 'block';
      } else {
        notice.textContent = 'كل الأرقام والاستطلاعات في هذه الصفحة تُقرأ من قاعدة البيانات. لا توجد بيانات وهمية.';
        notice.style.display = 'block';
      }
    }
  }

  /* ------------------------------ 5) تسجيل الدخول -------------------------- */
  async function doLogin(ev) {
    ev.preventDefault();
    var out = $('loginMsg'), btn = $('loginSubmit');
    clearMsg(out);
    if (!CONFIGURED) { msg(out, NOT_CONFIGURED_MSG, 'err'); return; }
    var email = String($('loginEmail').value || '').trim().toLowerCase();
    var pass = String($('loginPassword').value || '');
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { msg(out, 'أدخل بريدًا إلكترونيًا صحيحًا.', 'err'); return; }
    if (pass.length < 6) { msg(out, 'كلمة المرور قصيرة (6 أحرف على الأقل).', 'err'); return; }
    busy(btn, true, 'جارٍ الدخول...');
    try {
      var r = await sb.auth.signInWithPassword({ email: email, password: pass });
      if (r.error) { msg(out, errText(r.error), 'err'); return; }
      session = r.data.session;
      await loadProfile();
      refreshChrome();
      msg(out, 'تم تسجيل الدخول بنجاح.', 'ok');
      $('loginForm').reset();
      toast('مرحبًا بعودتك', 'ok');
      go(isAdmin() ? 'admin' : 'wallet');
    } catch (e) { msg(out, errText(e), 'err'); }
    finally { busy(btn, false); }
  }

  async function doSignup(ev) {
    ev.preventDefault();
    var out = $('signupMsg'), btn = $('signupSubmit');
    clearMsg(out);
    if (!CONFIGURED) { msg(out, NOT_CONFIGURED_MSG, 'err'); return; }
    var name = String($('regName').value || '').trim();
    var country = String($('regCountry').value || '').trim();
    var email = String($('regEmail').value || '').trim().toLowerCase();
    var phone = String($('regPhone').value || '').trim();
    var p1 = String($('regPassword').value || '');
    var p2 = String($('regPassword2').value || '');
    var ref = String($('regRef').value || '').trim().toUpperCase();
    if (name.length < 3) { msg(out, 'اكتب اسمك بالكامل.', 'err'); return; }
    if (!country) { msg(out, 'اختر الدولة.', 'err'); return; }
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { msg(out, 'البريد الإلكتروني غير صحيح.', 'err'); return; }
    if (phone.length < 6) { msg(out, 'أدخل رقم هاتف صحيح.', 'err'); return; }
    if (p1.length < 6) { msg(out, 'كلمة المرور يجب أن تكون 6 أحرف على الأقل.', 'err'); return; }
    if (p1 !== p2) { msg(out, 'كلمتا المرور غير متطابقتين.', 'err'); return; }
    if (!$('regTerms').checked) { msg(out, 'يجب الموافقة على شروط الاستخدام وسياسة الخصوصية.', 'err'); return; }

    busy(btn, true, 'جارٍ إنشاء الحساب...');
    try {
      var r = await sb.auth.signUp({
        email: email,
        password: p1,
        options: { data: { full_name: name, phone: phone, country: country, referral_code: ref || null } }
      });
      if (r.error) { msg(out, errText(r.error), 'err'); return; }
      if (r.data && r.data.session) {
        session = r.data.session;
        await loadProfile();
        refreshChrome();
        msg(out, 'تم إنشاء الحساب وتسجيل الدخول. أكمل ملفك وشارك في أول استطلاع.', 'ok');
        $('signupForm').reset();
        go('wallet');
      } else {
        msg(out, 'تم إنشاء الحساب. أرسلنا رسالة تأكيد إلى ' + email + ' — افتح الرابط في الرسالة ثم سجّل الدخول.', 'ok');
        $('signupForm').reset();
        go('login');
      }
    } catch (e) { msg(out, errText(e), 'err'); }
    finally { busy(btn, false); }
  }

  async function doSignOut() {
    if (!sb) return;
    await sb.auth.signOut();
    session = null; profile = null;
    refreshChrome();
    toast('تم تسجيل الخروج', 'ok');
    go('home');
  }

  function showRecovery() {
    var box = $('recoveryBox');
    if (!box) return;
    show(box);
    go('profile');
    setTimeout(function () { if ($('newPassword')) $('newPassword').focus(); }, 300);
  }

  async function doSaveNewPassword() {
    var out = $('recoveryMsg'), btn = $('saveNewPassword');
    clearMsg(out);
    var p1 = String(($('newPassword') && $('newPassword').value) || '');
    if (p1.length < 6) { msg(out, 'كلمة المرور يجب أن تكون 6 أحرف على الأقل.', 'err'); return; }
    if (!sb) { msg(out, NOT_CONFIGURED_MSG, 'err'); return; }
    busy(btn, true, 'جارٍ الحفظ...');
    try {
      var r = await sb.auth.updateUser({ password: p1 });
      if (r.error) { msg(out, errText(r.error), 'err'); return; }
      msg(out, 'تم تعيين كلمة المرور الجديدة. يمكنك استخدامها في تسجيل الدخول.', 'ok');
      $('newPassword').value = '';
      hide($('recoveryBox'));
      toast('تم تغيير كلمة المرور', 'ok');
    } catch (e) { msg(out, errText(e), 'err'); }
    finally { busy(btn, false); }
  }

  async function doForgotPassword(e) {
    if (e) e.preventDefault();
    var out = $('loginMsg');
    clearMsg(out);
    var em = String(($('loginEmail') && $('loginEmail').value) || '').trim();
    if (!em || em.indexOf('@') < 1) { msg(out, 'اكتب بريدك الإلكتروني في الحقل أعلى الصفحة ثم اضغط "نسيت كلمة المرور".', 'err'); return; }
    if (!CONFIGURED) { msg(out, NOT_CONFIGURED_MSG, 'err'); return; }
    var btn = $('forgotPassword');
    busy(btn, true, 'جارٍ الإرسال...');
    try {
      var r = await sb.auth.resetPasswordForEmail(em, { redirectTo: location.origin + location.pathname });
      if (r.error) { msg(out, errText(r.error), 'err'); return; }
      msg(out, 'أرسلنا رابط تغيير كلمة المرور إلى ' + em + '. افتح الرسالة واضغط الرابط، وبعدها اكتب كلمة المرور الجديدة.', 'ok');
      toast('تم إرسال رابط تغيير كلمة المرور', 'ok');
    } catch (err) { msg(out, errText(err), 'err'); }
    finally { busy(btn, false); }
  }

  async function doResetPassword() {
    var out = $('securityMsg');
    clearMsg(out);
    if (!CONFIGURED) { msg(out, NOT_CONFIGURED_MSG, 'err'); return; }
    if (!session || !session.user || !session.user.email) { msg(out, 'سجّل الدخول أولاً.', 'err'); return; }
    var r = await sb.auth.resetPasswordForEmail(session.user.email, { redirectTo: location.origin + location.pathname });
    if (r.error) { msg(out, errText(r.error), 'err'); return; }
    msg(out, 'أرسلنا رابط تغيير كلمة المرور إلى ' + session.user.email + '.', 'ok');
  }

  /* ------------------------------ 6) الاستطلاعات --------------------------- */
  var RESP_LABEL = { pending: 'بانتظار المراجعة', approved: 'معتمدة', rejected: 'مرفوضة' };
  var RESP_CLASS = { pending: 'warn', approved: 'ok', rejected: 'err' };

  async function loadSurveys() {
    var list = $('surveysList'), empty = $('surveysEmpty');
    if (!list) return;
    if (!CONFIGURED) {
      list.innerHTML = '';
      if (empty) { show(empty); empty.textContent = NOT_CONFIGURED_MSG; }
      return;
    }
    list.innerHTML = '<div class="spinner">جارٍ تحميل الاستطلاعات...</div>';
    var r = await sb.from('surveys')
      .select('id,title,description,category,estimated_minutes,reward_cents,closes_at')
      .eq('status', 'published').eq('funded', true)
      .order('published_at', { ascending: false });
    if (r.error) {
      list.innerHTML = '';
      if (empty) { show(empty); empty.textContent = errText(r.error); }
      return;
    }
    var answered = {};
    if (session) {
      var rr = await sb.from('responses').select('survey_id,status');
      if (!rr.error && rr.data) rr.data.forEach(function (x) { answered[x.survey_id] = x.status; });
    }
    var rows = r.data || [];
    if (!rows.length) {
      list.innerHTML = '';
      if (empty) { show(empty); empty.textContent = 'لا توجد استطلاعات منشورة حاليًا. تابع هذه الصفحة عند إضافة استطلاعات جديدة.'; }
      return;
    }
    if (empty) hide(empty);
    list.innerHTML = rows.map(function (s) {
      var st = answered[s.id];
      var badge = st
        ? '<span class="badge ' + (RESP_CLASS[st] || '') + '">' + (RESP_LABEL[st] || st) + '</span>'
        : '<span class="pill">' + (s.reward_cents > 0 ? 'مكافأة ' + egp(s.reward_cents) : 'بدون مكافأة') + '</span>';
      return '<div class="card"><h3>' + esc(s.title) + '</h3>' +
        '<p>' + esc(s.description || '') + (s.description ? ' · ' : '') + Number(s.estimated_minutes || 0) + ' دقائق' +
        (s.closes_at ? ' · ينتهي ' + esc(fmtDate(s.closes_at)) : '') + '</p>' +
        '<div style="margin-top:14px;display:flex;justify-content:space-between;align-items:center;gap:10px">' + badge +
        '<button class="btn primary" data-survey="' + esc(s.id) + '">' + (st ? 'عرض المشاركة' : 'عرض التفاصيل') + '</button></div></div>';
    }).join('');
  }

  async function openSurvey(id) {
    var box = $('surveyDetail');
    if (!box) return;
    if (!CONFIGURED) { box.innerHTML = '<div class="empty">' + esc(NOT_CONFIGURED_MSG) + '</div>'; return; }
    if (!id) { box.innerHTML = '<div class="empty">لم يتم تحديد استطلاع. اختر استطلاعًا من صفحة الاستطلاعات.</div>'; return; }
    box.innerHTML = '<div class="spinner">جارٍ تحميل الاستطلاع...</div>';

    var r = await sb.from('surveys')
      .select('id,title,description,category,estimated_minutes,reward_cents,status,funded,closes_at')
      .eq('id', id).maybeSingle();
    if (r.error || !r.data) { box.innerHTML = '<div class="empty">' + esc(r.error ? errText(r.error) : 'الاستطلاع غير متاح أو غير منشور.') + '</div>'; return; }
    var s = r.data;

    var qr = await sb.from('questions')
      .select('id,position,type,prompt,options,required')
      .eq('survey_id', id).order('position');
    if (qr.error) { box.innerHTML = '<div class="empty">' + esc(errText(qr.error)) + '</div>'; return; }
    var qs = qr.data || [];

    var head = '<span class="pill">' + (s.funded ? 'ممول' : 'غير ممول') + '</span>' +
      '<h2 style="font-size:19px;margin-top:10px">' + esc(s.title) + '</h2>' +
      '<p class="muted">المدة المتوقعة: ' + Number(s.estimated_minutes || 0) + ' دقائق · المكافأة: ' + egp(s.reward_cents) +
      (s.closes_at ? ' · ينتهي ' + esc(fmtDate(s.closes_at)) : '') + '</p>' +
      (s.description ? '<p class="muted">' + esc(s.description) + '</p>' : '') + '<hr>';

    if (!session) {
      box.innerHTML = head + '<div class="notice">تحتاج إلى حساب للمشاركة. سجّل الدخول أو أنشئ حسابًا مجانيًا، ثم عد إلى هذا الاستطلاع.</div>' +
        '<div class="form-actions"><button class="btn primary" data-go="login">تسجيل الدخول</button><button class="btn outline" data-go="signup">إنشاء حساب</button></div>';
      bindGo(box);
      return;
    }

    var mine = await sb.from('responses').select('id,status,reward_cents,submitted_at,review_note').eq('survey_id', id).maybeSingle();
    if (!mine.error && mine.data) {
      box.innerHTML = head +
        '<div class="notice">شاركت في هذا الاستطلاع بالفعل. الحالة: <strong>' + esc(RESP_LABEL[mine.data.status] || mine.data.status) + '</strong>' +
        (mine.data.status === 'approved' ? ' — أُضيفت المكافأة ' + egp(mine.data.reward_cents) + ' إلى رصيدك.' : '') +
        (mine.data.review_note ? '<br>ملاحظة الإدارة: ' + esc(mine.data.review_note) : '') + '</div>' +
        '<div class="form-actions"><button class="btn outline" data-go="wallet">عرض المحفظة</button><button class="btn outline" data-go="surveys">رجوع للاستطلاعات</button></div>';
      bindGo(box);
      return;
    }

    if (s.status !== 'published' || !s.funded) {
      box.innerHTML = head + '<div class="empty">هذا الاستطلاع غير متاح للمشاركة حاليًا.</div>';
      return;
    }
    if (!qs.length) {
      box.innerHTML = head + '<div class="empty">لم تُضف أسئلة لهذا الاستطلاع بعد.</div>';
      return;
    }

    var formHtml = qs.map(function (q, idx) {
      var opts = Array.isArray(q.options) ? q.options : [];
      var inner = '';
      if (q.type === 'single') {
        inner = '<select data-qid="' + esc(q.id) + '" data-qtype="single" ' + (q.required ? 'required' : '') + '>' +
          '<option value="">اختر إجابة</option>' +
          opts.map(function (o) { return '<option value="' + esc(o) + '">' + esc(o) + '</option>'; }).join('') + '</select>';
      } else if (q.type === 'multi') {
        inner = opts.map(function (o) {
          return '<label class="opt"><input type="checkbox" data-qid="' + esc(q.id) + '" data-qtype="multi" value="' + esc(o) + '"> ' + esc(o) + '</label>';
        }).join('');
      } else if (q.type === 'scale') {
        var min = (q.options && q.options.min) || 1, max = (q.options && q.options.max) || 5, so = '';
        for (var n = min; n <= max; n++) so += '<option value="' + n + '">' + n + '</option>';
        inner = '<select data-qid="' + esc(q.id) + '" data-qtype="scale" ' + (q.required ? 'required' : '') + '>' +
          '<option value="">اختر درجة</option>' + so + '</select>';
      } else {
        inner = '<textarea data-qid="' + esc(q.id) + '" data-qtype="text" ' + (q.required ? 'required' : '') + ' placeholder="اكتب إجابتك..."></textarea>';
      }
      return '<div class="q-block"><label class="q-label">' + (idx + 1) + '. ' + esc(q.prompt) + (q.required ? ' *' : ' (اختياري)') + '</label>' + inner + '</div>';
    }).join('');

    box.innerHTML = head +
      '<form id="surveyAnswerForm">' + formHtml +
      '<div class="form-actions"><button class="btn primary" type="submit" id="surveyAnswerBtn">إرسال المشاركة</button>' +
      '<button class="btn outline" type="button" data-go="surveys">رجوع للاستطلاعات</button></div></form>' +
      '<div class="msg" id="surveyAnswerMsg"></div>' +
      '<div class="notice">تُقبل مشاركة واحدة لكل مستخدم في كل استطلاع، وتُضاف المكافأة بعد اعتماد الإدارة للمشاركة.</div>';
    bindGo(box);
    $('surveyAnswerForm').addEventListener('submit', function (ev) { submitAnswer(ev, id); });
  }

  async function submitAnswer(ev, surveyId) {
    ev.preventDefault();
    var form = ev.target, out = $('surveyAnswerMsg'), btn = $('surveyAnswerBtn');
    clearMsg(out);
    var answers = [];
    var byId = {};
    form.querySelectorAll('[data-qid]').forEach(function (el) {
      var qid = el.getAttribute('data-qid');
      if (!byId[qid]) byId[qid] = { type: el.getAttribute('data-qtype'), values: [] };
      if (byId[qid].type === 'multi') { if (el.checked) byId[qid].values.push(el.value); }
      else if (String(el.value || '').trim() !== '') byId[qid].values.push(String(el.value).trim());
    });
    Object.keys(byId).forEach(function (qid) {
      var item = byId[qid];
      if (!item.values.length) return;
      answers.push({ question_id: qid, value: item.type === 'multi' ? item.values : item.values[0] });
    });
    busy(btn, true, 'جارٍ الإرسال...');
    try {
      var r = await sb.rpc('submit_survey_response', { p_survey_id: surveyId, p_answers: answers });
      if (r.error) { msg(out, errText(r.error), 'err'); return; }
      msg(out, 'تم إرسال مشاركتك، وهي بانتظار مراجعة الإدارة. ستُضاف المكافأة إلى محفظتك بعد الاعتماد.', 'ok');
      toast('تم إرسال المشاركة', 'ok');
      setTimeout(function () { openSurvey(surveyId); }, 1200);
    } catch (e) { msg(out, errText(e), 'err'); }
    finally { busy(btn, false); }
  }

  function bindGo(scope) {
    (scope || document).querySelectorAll('[data-go]').forEach(function (b) {
      if (b.dataset.bound) return;
      b.dataset.bound = '1';
      b.addEventListener('click', function (e) { e.preventDefault(); go(b.dataset.go); });
    });
  }
  /* ------------------------------ 7) المحفظة ------------------------------- */
  var KIND_LABEL = {
    survey_reward: 'مكافأة استطلاع',
    referral_bonus: 'مكافأة إحالة',
    admin_credit: 'إضافة من الإدارة',
    admin_debit: 'خصم من الإدارة',
    withdrawal_hold: 'طلب سحب',
    withdrawal_refund: 'إعادة مبلغ سحب'
  };
  var W_STATUS = { pending: 'بانتظار المراجعة', approved: 'معتمد — بانتظار التحويل', paid: 'تم التحويل', rejected: 'مرفوض' };
  var W_CLASS = { pending: 'warn', approved: 'info', paid: 'ok', rejected: 'err' };

  async function loadWallet() {
    var bal = $('walletBalance'), pend = $('walletPending'), minEl = $('walletMin');
    var txList = $('txList'), txEmpty = $('txEmpty'), wList = $('withdrawList'), wEmpty = $('withdrawEmpty');
    if (!CONFIGURED) { if (txEmpty) { show(txEmpty); txEmpty.textContent = NOT_CONFIGURED_MSG; } return; }
    if (!session) {
      [bal, pend, minEl].forEach(function (e) { if (e) e.textContent = '—'; });
      if (txList) txList.innerHTML = '';
      if (txEmpty) { show(txEmpty); txEmpty.textContent = 'سجّل الدخول لعرض محفظتك وسجل عملياتك.'; }
      if (wList) wList.innerHTML = '';
      if (wEmpty) { show(wEmpty); wEmpty.textContent = 'سجّل الدخول لعرض طلبات السحب.'; }
      return;
    }
    var w = await sb.from('wallets').select('balance_cents,pending_cents,currency').eq('user_id', session.user.id).maybeSingle();
    if (bal) bal.textContent = w.error ? '—' : egp(w.data ? w.data.balance_cents : 0);
    if (pend) pend.textContent = w.error ? '—' : egp(w.data ? w.data.pending_cents : 0);

    if (!Object.keys(settings).length) await loadPublicSettings();
    if (minEl) minEl.textContent = settings.min_withdrawal_cents ? egp(Number(settings.min_withdrawal_cents)) : '—';

    var tx = await sb.from('transactions')
      .select('kind,amount_cents,balance_after_cents,note,created_at')
      .order('created_at', { ascending: false }).limit(60);
    if (tx.error) {
      if (txList) txList.innerHTML = '';
      if (txEmpty) { show(txEmpty); txEmpty.textContent = errText(tx.error); }
    } else if (!tx.data || !tx.data.length) {
      if (txList) txList.innerHTML = '';
      if (txEmpty) { show(txEmpty); txEmpty.textContent = 'لا توجد عمليات مسجلة حتى الآن.'; }
    } else {
      hide(txEmpty);
      txList.innerHTML = tx.data.map(function (t) {
        var sign = t.amount_cents > 0 ? '+' : '';
        return '<div class="list-row"><div class="grow"><strong>' + esc(KIND_LABEL[t.kind] || t.kind) + '</strong>' +
          '<small>' + esc(fmtDate(t.created_at)) + (t.note ? ' · ' + esc(t.note) : '') + '</small></div>' +
          '<div style="text-align:left"><strong>' + sign + egp(t.amount_cents) + '</strong>' +
          '<small>الرصيد بعدها: ' + egp(t.balance_after_cents) + '</small></div></div>';
      }).join('');
    }

    var wr = await sb.from('withdrawal_requests')
      .select('amount_cents,method,status,admin_note,requested_at')
      .order('requested_at', { ascending: false }).limit(30);
    if (wr.error) {
      if (wList) wList.innerHTML = '';
      if (wEmpty) { show(wEmpty); wEmpty.textContent = errText(wr.error); }
    } else if (!wr.data || !wr.data.length) {
      if (wList) wList.innerHTML = '';
      if (wEmpty) { show(wEmpty); wEmpty.textContent = 'لا توجد طلبات سحب.'; }
    } else {
      hide(wEmpty);
      wList.innerHTML = wr.data.map(function (x) {
        return '<div class="list-row"><div class="grow"><strong>' + egp(x.amount_cents) + '</strong>' +
          '<small>' + esc(fmtDate(x.requested_at)) + ' · ' + esc(x.method === 'wallet' ? 'محفظة إلكترونية' : x.method === 'bank' ? 'حساب بنكي' : 'وسيلة أخرى') +
          (x.admin_note ? ' · ' + esc(x.admin_note) : '') + '</small></div>' +
          '<span class="badge ' + (W_CLASS[x.status] || '') + '">' + esc(W_STATUS[x.status] || x.status) + '</span></div>';
      }).join('');
    }
  }

  async function doWithdraw(ev) {
    ev.preventDefault();
    var out = $('withdrawMsg'), btn = $('withdrawSubmit');
    clearMsg(out);
    if (!CONFIGURED) { msg(out, NOT_CONFIGURED_MSG, 'err'); return; }
    if (!session) { msg(out, 'سجّل الدخول أولاً.', 'err'); return; }
    var amount = centsFromEgp($('withdrawAmount').value);
    var method = $('withdrawMethod').value;
    var account = String($('withdrawAccount').value || '').trim();
    var minCents = Number(settings.min_withdrawal_cents || 10000);
    if (!amount || amount < minCents) { msg(out, 'الحد الأدنى لطلب السحب ' + egp(minCents) + '.', 'err'); return; }
    if (!method) { msg(out, 'اختر وسيلة الاستلام.', 'err'); return; }
    if (account.length < 4) { msg(out, 'أدخل رقم المحفظة أو بيانات الحساب.', 'err'); return; }
    busy(btn, true, 'جارٍ الإرسال...');
    try {
      var r = await sb.rpc('request_withdrawal', { p_amount_cents: amount, p_method: method, p_account_ref: account });
      if (r.error) { msg(out, errText(r.error), 'err'); return; }
      msg(out, 'تم إرسال طلب السحب. خُصم المبلغ من رصيدك المتاح ويبقى مجمّدًا حتى تعتمده الإدارة.', 'ok');
      toast('تم إرسال طلب السحب', 'ok');
      $('withdrawForm').reset();
      loadWallet();
    } catch (e) { msg(out, errText(e), 'err'); }
    finally { busy(btn, false); }
  }

  /* ------------------------------ 8) الإحالات ------------------------------ */
  async function loadReferrals() {
    var linkEl = $('refLink'), countEl = $('refCount'), bonusEl = $('refBonus');
    var list = $('refList'), empty = $('refEmpty');
    if (!CONFIGURED) { if (empty) { show(empty); empty.textContent = NOT_CONFIGURED_MSG; } return; }
    if (!session || !profile) {
      if (linkEl) linkEl.value = 'سيظهر رابطك بعد تسجيل الدخول';
      if (countEl) countEl.textContent = '0';
      if (bonusEl) bonusEl.textContent = egp(0);
      if (list) list.innerHTML = '';
      if (empty) { show(empty); empty.textContent = 'سجّل الدخول لعرض رابط الدعوة الخاص بك.'; }
      return;
    }
    var link = location.origin + location.pathname + '#signup?ref=' + encodeURIComponent(profile.referral_code || '');
    if (linkEl) linkEl.value = link;

    var r = await sb.from('referrals').select('status,bonus_cents,created_at').order('created_at', { ascending: false });
    if (r.error) { if (empty) { show(empty); empty.textContent = errText(r.error); } return; }
    var rows = r.data || [];
    var qualified = rows.filter(function (x) { return x.status === 'qualified'; });
    var total = qualified.reduce(function (a, x) { return a + Number(x.bonus_cents || 0); }, 0);
    if (countEl) countEl.textContent = String(rows.length);
    if (bonusEl) bonusEl.textContent = egp(total);
    if (!rows.length) {
      if (list) list.innerHTML = '';
      if (empty) { show(empty); empty.textContent = 'لا توجد إحالات بعد. شارك رابطك للبدء.'; }
      return;
    }
    hide(empty);
    var L = { pending: 'بانتظار أول مشاركة معتمدة', qualified: 'مكتملة', rejected: 'مرفوضة' };
    var C = { pending: 'warn', qualified: 'ok', rejected: 'err' };
    list.innerHTML = rows.map(function (x) {
      return '<div class="list-row"><div class="grow"><strong>' + esc(L[x.status] || x.status) + '</strong>' +
        '<small>' + esc(fmtDate(x.created_at)) + '</small></div>' +
        '<span class="badge ' + (C[x.status] || '') + '">' + (x.status === 'qualified' ? egp(x.bonus_cents) : '—') + '</span></div>';
    }).join('');
  }

  /* ------------------------------ 9) الملف الشخصي -------------------------- */
  async function fillProfileForm() {
    var out = $('profileMsg');
    if (!CONFIGURED) { msg(out, NOT_CONFIGURED_MSG, 'err'); return; }
    if (!session) { msg(out, 'سجّل الدخول لعرض ملفك الشخصي.', 'err'); return; }
    if (!profile) await loadProfile();
    if (!profile) { msg(out, 'تعذر تحميل الملف الشخصي. تأكد من تشغيل schema.sql في Supabase.', 'err'); return; }
    clearMsg(out);
    $('profileName').value = profile.full_name || '';
    $('profileEmail').value = profile.email || (session.user && session.user.email) || '';
    $('profileCountry').value = profile.country || '';
    $('profilePhone').value = profile.phone || '';
    $('profileLocale').value = profile.locale || 'ar';
    $('profileNotify').checked = profile.notify_new_surveys !== false;
  }

  async function doSaveProfile(ev) {
    ev.preventDefault();
    var out = $('profileMsg'), btn = $('profileSubmit');
    clearMsg(out);
    if (!session) { msg(out, 'سجّل الدخول أولاً.', 'err'); return; }
    var name = String($('profileName').value || '').trim();
    if (name.length < 3) { msg(out, 'اكتب اسمك بالكامل.', 'err'); return; }
    busy(btn, true, 'جارٍ الحفظ...');
    try {
      var r = await sb.from('profiles').update({
        full_name: name,
        phone: String($('profilePhone').value || '').trim() || null,
        country: String($('profileCountry').value || '').trim() || null,
        locale: $('profileLocale').value || 'ar',
        notify_new_surveys: $('profileNotify').checked
      }).eq('id', session.user.id).select('id').maybeSingle();
      if (r.error) { msg(out, errText(r.error), 'err'); return; }
      await loadProfile();
      msg(out, 'تم حفظ التعديلات.', 'ok');
      toast('تم الحفظ', 'ok');
    } catch (e) { msg(out, errText(e), 'err'); }
    finally { busy(btn, false); }
  }

  /* ------------------------------ 10) الشركات ------------------------------ */
  async function loadPublicSettings() {
    if (!CONFIGURED || !sb) return;
    var r = await sb.from('app_settings').select('key,value,is_public').eq('is_public', true);
    if (r.error) return;
    (r.data || []).forEach(function (row) { settings[row.key] = row.value; });
    var w = $('companyWalletDisplay');
    if (w) w.textContent = settings.deposit_wallet_number || '—';
    var wa = $('companyWhatsapp');
    if (wa) wa.textContent = settings.support_whatsapp || '—';
    var minEl = $('walletMin');
    if (minEl && settings.min_withdrawal_cents) minEl.textContent = egp(Number(settings.min_withdrawal_cents));
  }

  async function doPartnerRequest(ev) {
    ev.preventDefault();
    var out = $('coMsg'), btn = $('coSubmit');
    clearMsg(out);
    if (!CONFIGURED) { msg(out, NOT_CONFIGURED_MSG, 'err'); return; }
    var payload = {
      p_company_name: String($('coCompany').value || '').trim(),
      p_contact_name: String($('coContact').value || '').trim(),
      p_email: String($('coEmail').value || '').trim().toLowerCase(),
      p_phone: String($('coPhone').value || '').trim() || null,
      p_request_type: $('coType').value,
      p_budget_egp: $('coBudget').value === '' ? null : Number($('coBudget').value),
      p_details: String($('coDetails').value || '').trim()
    };
    if (payload.p_company_name.length < 2) { msg(out, 'اكتب اسم الشركة.', 'err'); return; }
    if (payload.p_contact_name.length < 2) { msg(out, 'اكتب اسم مسؤول التواصل.', 'err'); return; }
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(payload.p_email)) { msg(out, 'البريد الإلكتروني غير صحيح.', 'err'); return; }
    if (!payload.p_request_type) { msg(out, 'اختر نوع الطلب.', 'err'); return; }
    if (payload.p_details.length < 10) { msg(out, 'اكتب تفاصيل الطلب (10 أحرف على الأقل).', 'err'); return; }
    busy(btn, true, 'جارٍ الإرسال...');
    try {
      var r = await sb.rpc('create_partner_request', payload);
      if (r.error) { msg(out, errText(r.error), 'err'); return; }
      msg(out, 'تم استلام طلبك. سيتواصل معك فريق رأيك على البريد أو الهاتف الذي أدخلته.', 'ok');
      toast('تم إرسال الطلب', 'ok');
      $('companyContact').reset();
    } catch (e) { msg(out, errText(e), 'err'); }
    finally { busy(btn, false); }
  }

  /* ------------------------------ 11) لوحة الإدارة ------------------------- */
  async function loadAdmin() {
    var gate = $('adminGate'), body = $('adminBody');
    if (!gate || !body) return;
    if (!CONFIGURED) { gate.innerHTML = '<div class="empty">' + esc(NOT_CONFIGURED_MSG) + '</div>'; hide(body); return; }
    if (!session) { gate.innerHTML = '<div class="empty">سجّل الدخول بحساب مشرف للوصول إلى لوحة الإدارة.</div>'; hide(body); return; }
    await loadProfile();
    if (!isAdmin()) {
      gate.innerHTML = '<div class="empty">هذا الحساب ليس مشرفًا. لا تعرض هذه الصفحة أي بيانات لغير المشرفين، وقاعدة البيانات نفسها ترفض قراءتها. لترقية حسابك: نفّذ أمر التحديث الموجود في نهاية ملف schema.sql.</div>';
      hide(body);
      return;
    }
    hide(gate); show(body);
    switchAdminTab(adminTab);
  }

  function switchAdminTab(tab) {
    adminTab = tab;
    ['users', 'surveys', 'responses', 'withdrawals', 'partners', 'settings'].forEach(function (t) {
      var p = $('adminPanel-' + t);
      if (p) p.classList.toggle('hidden', t !== tab);
    });
    document.querySelectorAll('#adminTabs button').forEach(function (b) {
      b.classList.toggle('active', b.dataset.atab === tab);
    });
    if (tab === 'users') loadAdminUsers();
    else if (tab === 'surveys') loadAdminSurveys();
    else if (tab === 'responses') loadAdminResponses();
    else if (tab === 'withdrawals') loadAdminWithdrawals();
    else if (tab === 'partners') loadAdminPartners();
    else if (tab === 'settings') loadAdminSettings();
  }

  async function loadAdminUsers() {
    var list = $('adminUsersList'), empty = $('adminUsersEmpty'), sel = $('adjUser');
    var term = String(($('adminUserSearch') && $('adminUserSearch').value) || '').trim().toLowerCase();
    list.innerHTML = '<div class="spinner">جارٍ التحميل...</div>';
    var r = await sb.from('profiles')
      .select('id,email,full_name,role,created_at,wallets(balance_cents,pending_cents)')
      .order('created_at', { ascending: false }).limit(300);
    if (r.error) { list.innerHTML = ''; show(empty); empty.textContent = errText(r.error); return; }
    var rows = (r.data || []).filter(function (u) {
      if (!term) return true;
      return String(u.full_name || '').toLowerCase().indexOf(term) >= 0 || String(u.email || '').toLowerCase().indexOf(term) >= 0;
    });
    if (!rows.length) { list.innerHTML = ''; show(empty); empty.textContent = 'لا يوجد مستخدمون مطابقون.'; return; }
    hide(empty);
    list.innerHTML = rows.map(function (u) {
      var w = u.wallets && u.wallets.length ? u.wallets[0] : (u.wallets || null);
      var bal = w ? egp(w.balance_cents) : egp(0);
      return '<div class="list-row"><div class="grow"><strong>' + esc(u.full_name || '(بدون اسم)') + '</strong>' +
        '<small>' + esc(u.email || '') + ' · انضم ' + esc(fmtDate(u.created_at)) + '</small></div>' +
        '<div style="text-align:left"><strong>' + bal + '</strong><small>' + (u.role === 'admin' ? 'مشرف' : 'مستخدم') + '</small></div></div>';
    }).join('');
    if (sel) {
      sel.innerHTML = rows.map(function (u) {
        return '<option value="' + esc(u.id) + '">' + esc((u.full_name || '') + ' — ' + (u.email || '')) + '</option>';
      }).join('');
    }
  }

  async function doAdjustBalance() {
    var out = $('adjMsg'), btn = $('adjSubmit');
    clearMsg(out);
    var uid = $('adjUser').value, amount = centsFromEgp($('adjAmount').value), reason = String($('adjReason').value || '').trim();
    if (!uid) { msg(out, 'اختر مستخدمًا.', 'err'); return; }
    if (!amount) { msg(out, 'أدخل مبلغًا غير صفري.', 'err'); return; }
    if (reason.length < 3) { msg(out, 'اكتب سبب التعديل.', 'err'); return; }
    busy(btn, true, 'جارٍ التنفيذ...');
    try {
      var r = await sb.rpc('admin_adjust_balance', { p_user_id: uid, p_amount_cents: amount, p_reason: reason });
      if (r.error) { msg(out, errText(r.error), 'err'); return; }
      msg(out, 'تم التعديل. الرصيد الجديد: ' + egp(r.data) + '.', 'ok');
      $('adjAmount').value = ''; $('adjReason').value = '';
      loadAdminUsers();
    } catch (e) { msg(out, errText(e), 'err'); }
    finally { busy(btn, false); }
  }

  async function loadAdminSurveys() {
    var list = $('adminSurveysList'), empty = $('adminSurveysEmpty');
    list.innerHTML = '<div class="spinner">جارٍ التحميل...</div>';
    var r = await sb.from('surveys')
      .select('id,title,status,funded,reward_cents,estimated_minutes,created_at,questions(count)')
      .order('created_at', { ascending: false });
    if (r.error) { list.innerHTML = ''; show(empty); empty.textContent = errText(r.error); return; }
    var rows = r.data || [];
    if (!rows.length) { list.innerHTML = ''; show(empty); empty.textContent = 'لا توجد استطلاعات بعد.'; return; }
    hide(empty);
    var S = { draft: 'مسودة', published: 'منشور', closed: 'مغلق' };
    var C = { draft: 'warn', published: 'ok', closed: 'info' };
    list.innerHTML = rows.map(function (s) {
      var qc = (s.questions && s.questions[0] && s.questions[0].count) || 0;
      return '<div class="list-row stack"><div style="display:flex;justify-content:space-between;width:100%;gap:10px;align-items:center">' +
        '<div class="grow"><strong>' + esc(s.title) + '</strong><small>' + qc + ' سؤال · مكافأة ' + egp(s.reward_cents) + ' · ' + (s.funded ? 'ممول' : 'غير ممول') + '</small></div>' +
        '<span class="badge ' + (C[s.status] || '') + '">' + esc(S[s.status] || s.status) + '</span></div>' +
        '<div class="row-actions" style="width:100%;justify-content:flex-start">' +
        '<button class="btn outline sm" data-qs="' + esc(s.id) + '">الأسئلة</button>' +
        (s.status !== 'published' ? '<button class="btn primary sm" data-pub="' + esc(s.id) + '">نشر</button>' : '') +
        (s.status === 'published' ? '<button class="btn outline sm" data-close="' + esc(s.id) + '">إغلاق</button>' : '') +
        '</div></div>';
    }).join('');
  }

  async function createSurvey() {
    var out = $('svMsg'), btn = $('svCreate');
    clearMsg(out);
    var title = String($('svTitle').value || '').trim();
    if (title.length < 3) { msg(out, 'اكتب عنوان الاستطلاع.', 'err'); return; }
    busy(btn, true, 'جارٍ الإنشاء...');
    try {
      var r = await sb.from('surveys').insert({
        title: title,
        description: String($('svDesc').value || '').trim(),
        category: String($('svCategory').value || '').trim() || null,
        estimated_minutes: Number($('svMinutes').value || 5),
        reward_cents: centsFromEgp($('svReward').value),
        funded: !!$('svFunded').checked
      }).select('id,title').maybeSingle();
      if (r.error) { msg(out, errText(r.error), 'err'); return; }
      msg(out, 'تم إنشاء الاستطلاع كمسودة. أضف الأسئلة ثم انشره.', 'ok');
      $('svTitle').value = ''; $('svDesc').value = ''; $('svCategory').value = '';
      loadAdminSurveys();
      adminSurveyId = r.data.id;
      loadAdminQuestions();
    } catch (e) { msg(out, errText(e), 'err'); }
    finally { busy(btn, false); }
  }

  async function loadAdminQuestions() {
    var list = $('adminQuestionsList'), title = $('questionPanelTitle');
    if (!adminSurveyId) { title.textContent = 'اختر استطلاعًا من القائمة أعلاه (زر «الأسئلة»).'; list.innerHTML = ''; return; }
    var s = await sb.from('surveys').select('title,status').eq('id', adminSurveyId).maybeSingle();
    title.textContent = s.data ? ('أسئلة: ' + s.data.title + ' — ' + (s.data.status === 'published' ? 'منشور' : s.data.status === 'closed' ? 'مغلق' : 'مسودة')) : '';
    var r = await sb.from('questions').select('id,position,type,prompt,options,required').eq('survey_id', adminSurveyId).order('position');
    if (r.error) { list.innerHTML = ''; return; }
    var T = { single: 'اختيار واحد', multi: 'اختيار متعدد', text: 'نص حر', scale: 'مقياس' };
    list.innerHTML = (r.data || []).map(function (q) {
      return '<div class="list-row"><div class="grow"><strong>' + q.position + '. ' + esc(q.prompt) + '</strong>' +
        '<small>' + (T[q.type] || q.type) + (Array.isArray(q.options) && q.options.length ? ' · ' + esc(q.options.join(' | ')) : '') + '</small></div>' +
        '<div class="row-actions"><button class="btn danger sm" data-delq="' + esc(q.id) + '">حذف</button></div></div>';
    }).join('');
    if (!(r.data || []).length) list.innerHTML = '<div class="empty">لا توجد أسئلة بعد.</div>';
  }

  async function addQuestion() {
    var out = $('qMsg'), btn = $('qAdd');
    clearMsg(out);
    if (!adminSurveyId) { msg(out, 'اختر استطلاعًا أولاً.', 'err'); return; }
    var prompt = String($('qPrompt').value || '').trim();
    var type = $('qType').value;
    if (prompt.length < 3) { msg(out, 'اكتب نص السؤال.', 'err'); return; }
    var options = [];
    if (type === 'single' || type === 'multi') {
      options = String($('qOptions').value || '').split(',').map(function (x) { return x.trim(); }).filter(Boolean);
      if (options.length < 2) { msg(out, 'أضف خيارين على الأقل مفصولين بفاصلة.', 'err'); return; }
    } else if (type === 'scale') {
      options = { min: 1, max: 5 };
    }
    busy(btn, true, 'جارٍ الإضافة...');
    try {
      var max = await sb.from('questions').select('position').eq('survey_id', adminSurveyId).order('position', { ascending: false }).limit(1);
      var nextPos = (max.data && max.data[0] ? Number(max.data[0].position) : 0) + 1;
      var r = await sb.from('questions').insert({
        survey_id: adminSurveyId, position: nextPos, type: type, prompt: prompt,
        options: options, required: true
      }).select('id').maybeSingle();
      if (r.error) { msg(out, errText(r.error), 'err'); return; }
      msg(out, 'تمت إضافة السؤال.', 'ok');
      $('qPrompt').value = ''; $('qOptions').value = '';
      loadAdminQuestions();
      loadAdminSurveys();
    } catch (e) { msg(out, errText(e), 'err'); }
    finally { busy(btn, false); }
  }

  async function setSurveyStatus(id, status) {
    var r = await sb.rpc('admin_set_survey_status', { p_survey_id: id, p_status: status });
    if (r.error) { toast(errText(r.error), 'err'); return; }
    toast(status === 'published' ? 'تم نشر الاستطلاع' : 'تم إغلاق الاستطلاع', 'ok');
    loadAdminSurveys();
    if (adminSurveyId === id) loadAdminQuestions();
  }

  async function loadAdminResponses() {
    var list = $('adminResponsesList'), empty = $('adminResponsesEmpty');
    list.innerHTML = '<div class="spinner">جارٍ التحميل...</div>';
    var r = await sb.from('responses')
      .select('id,status,submitted_at,reward_cents,user_id,survey_id,surveys(title),profiles!responses_user_id_fkey(full_name,email)')
      .eq('status', 'pending').order('submitted_at');
    if (r.error) { list.innerHTML = ''; show(empty); empty.textContent = errText(r.error); return; }
    var rows = r.data || [];
    if (!rows.length) { list.innerHTML = ''; show(empty); empty.textContent = 'لا توجد مشاركات في انتظار المراجعة.'; return; }
    hide(empty);
    list.innerHTML = rows.map(function (x) {
      var who = (x.profiles && x.profiles.full_name) || (x.profiles && x.profiles.email) || 'مستخدم';
      var sv = (x.surveys && x.surveys.title) || 'استطلاع';
      return '<div class="list-row stack"><div class="grow"><strong>' + esc(sv) + '</strong>' +
        '<small>' + esc(who) + ' · ' + esc(fmtDate(x.submitted_at)) + ' · مكافأة ' + egp(x.reward_cents) + '</small></div>' +
        '<div class="row-actions" style="justify-content:flex-start">' +
        '<button class="btn primary sm" data-approve="' + esc(x.id) + '">اعتماد وصرف المكافأة</button>' +
        '<button class="btn danger sm" data-reject="' + esc(x.id) + '">رفض</button>' +
        '<button class="btn outline sm" data-viewanswers="' + esc(x.id) + '">عرض الإجابات</button></div>' +
        '<div class="msg" id="ans-' + esc(x.id) + '"></div></div>';
    }).join('');
  }

  async function viewAnswers(id) {
    var box = $('ans-' + id);
    if (!box) return;
    if (box.dataset.loaded) { box.className = 'msg'; box.dataset.loaded = ''; return; }
    var r = await sb.from('answers').select('value,questions(prompt,position)').eq('response_id', id);
    if (r.error) { msg(box, errText(r.error), 'err'); return; }
    var rows = (r.data || []).sort(function (a, b) {
      return ((a.questions && a.questions.position) || 0) - ((b.questions && b.questions.position) || 0);
    });
    msg(box, rows.map(function (a) {
      var v = Array.isArray(a.value) ? a.value.join('، ') : String(a.value === null ? '' : a.value);
      return ((a.questions && a.questions.prompt) || '') + ': ' + v;
    }).join(' — ') || 'لا توجد إجابات محفوظة.', 'info');
    box.dataset.loaded = '1';
  }

  async function reviewResponse(id, approve) {
    var note = approve ? 'معتمدة من لوحة الإدارة' : (window.prompt('سبب الرفض (اختياري):') || 'مرفوضة من لوحة الإدارة');
    var r = await sb.rpc('review_response', { p_response_id: id, p_approve: approve, p_note: note });
    if (r.error) { toast(errText(r.error), 'err'); return; }
    toast(approve ? 'تم اعتماد المشاركة وإضافة المكافأة' : 'تم رفض المشاركة', approve ? 'ok' : 'err');
    loadAdminResponses();
  }

  async function loadAdminWithdrawals() {
    var list = $('adminWithdrawalsList'), empty = $('adminWithdrawalsEmpty');
    list.innerHTML = '<div class="spinner">جارٍ التحميل...</div>';
    var r = await sb.from('withdrawal_requests')
      .select('id,amount_cents,method,account_ref,status,admin_note,requested_at,user_id,profiles!withdrawal_requests_user_id_fkey(full_name,email)')
      .order('requested_at', { ascending: false }).limit(100);
    if (r.error) { list.innerHTML = ''; show(empty); empty.textContent = errText(r.error); return; }
    var rows = r.data || [];
    if (!rows.length) { list.innerHTML = ''; show(empty); empty.textContent = 'لا توجد طلبات سحب.'; return; }
    hide(empty);
    var M = { wallet: 'محفظة إلكترونية', bank: 'حساب بنكي', other: 'وسيلة أخرى' };
    list.innerHTML = rows.map(function (x) {
      var who = (x.profiles && x.profiles.full_name) || (x.profiles && x.profiles.email) || 'مستخدم';
      var actions = '';
      if (x.status === 'pending') actions = '<button class="btn primary sm" data-wset="approved" data-wid="' + esc(x.id) + '">اعتماد</button>' +
        '<button class="btn danger sm" data-wset="rejected" data-wid="' + esc(x.id) + '">رفض وإعادة المبلغ</button>';
      else if (x.status === 'approved') actions = '<button class="btn primary sm" data-wset="paid" data-wid="' + esc(x.id) + '">تم التحويل</button>' +
        '<button class="btn danger sm" data-wset="rejected" data-wid="' + esc(x.id) + '">رفض وإعادة المبلغ</button>';
      return '<div class="list-row stack"><div style="display:flex;justify-content:space-between;width:100%;gap:10px">' +
        '<div class="grow"><strong>' + egp(x.amount_cents) + ' — ' + esc(who) + '</strong>' +
        '<small>' + esc(M[x.method] || x.method) + ' · ' + esc(x.account_ref) + ' · ' + esc(fmtDate(x.requested_at)) + '</small></div>' +
        '<span class="badge ' + (W_CLASS[x.status] || '') + '">' + esc(W_STATUS[x.status] || x.status) + '</span></div>' +
        (actions ? '<div class="row-actions" style="width:100%;justify-content:flex-start">' + actions + '</div>' : '') + '</div>';
    }).join('');
  }

  async function setWithdrawal(id, status) {
    var r = await sb.rpc('admin_set_withdrawal_status', { p_request_id: id, p_status: status, p_note: null });
    if (r.error) { toast(errText(r.error), 'err'); return; }
    toast('تم تحديث حالة الطلب', 'ok');
    loadAdminWithdrawals();
  }

  async function loadAdminPartners() {
    var list = $('adminPartnersList'), empty = $('adminPartnersEmpty');
    list.innerHTML = '<div class="spinner">جارٍ التحميل...</div>';
    var r = await sb.from('partner_requests')
      .select('id,company_name,contact_name,email,phone,request_type,budget_egp,details,status,created_at')
      .order('created_at', { ascending: false }).limit(200);
    if (r.error) { list.innerHTML = ''; show(empty); empty.textContent = errText(r.error); return; }
    var rows = r.data || [];
    if (!rows.length) { list.innerHTML = ''; show(empty); empty.textContent = 'لا توجد طلبات شركات.'; return; }
    hide(empty);
    var T = { survey_request: 'طلب استطلاع', pricing: 'أسعار', deposit: 'إيداع', withdrawal: 'سحب', partnership: 'شراكة', other: 'أخرى' };
    var S = { new: 'جديد', in_review: 'قيد المراجعة', accepted: 'مقبول', rejected: 'مرفوض', closed: 'مغلق' };
    list.innerHTML = rows.map(function (p) {
      return '<div class="list-row stack"><div style="display:flex;justify-content:space-between;width:100%;gap:10px">' +
        '<div class="grow"><strong>' + esc(p.company_name) + ' — ' + esc(p.contact_name) + '</strong>' +
        '<small>' + esc(p.email) + (p.phone ? ' · ' + esc(p.phone) : '') + ' · ' + esc(T[p.request_type] || p.request_type) +
        (p.budget_egp ? ' · ميزانية ' + esc(p.budget_egp) + ' ج' : '') + ' · ' + esc(fmtDate(p.created_at)) + '</small></div>' +
        '<span class="badge ' + (p.status === 'new' ? 'warn' : p.status === 'accepted' ? 'ok' : 'info') + '">' + esc(S[p.status] || p.status) + '</span></div>' +
        '<div class="grow" style="font-size:12px;color:var(--muted);line-height:1.9">' + esc(p.details) + '</div>' +
        '<div class="row-actions" style="width:100%;justify-content:flex-start">' +
        ['in_review', 'accepted', 'rejected', 'closed'].map(function (s) {
          return '<button class="btn outline sm" data-pset="' + s + '" data-pid="' + esc(p.id) + '">' + esc(S[s]) + '</button>';
        }).join('') + '</div></div>';
    }).join('');
  }

  async function setPartnerStatus(id, status) {
    var r = await sb.rpc('admin_set_partner_status', { p_id: id, p_status: status });
    if (r.error) { toast(errText(r.error), 'err'); return; }
    toast('تم تحديث حالة الطلب', 'ok');
    loadAdminPartners();
  }

  async function loadAdminSettings() {
    var r = await sb.from('app_settings').select('key,value');
    if (r.error) { msg($('setMsg'), errText(r.error), 'err'); return; }
    var m = {};
    (r.data || []).forEach(function (x) { m[x.key] = x.value; });
    $('setWallet').value = m.deposit_wallet_number || '';
    $('setWhatsapp').value = m.support_whatsapp || '';
    $('setMin').value = m.min_withdrawal_cents ? Number(m.min_withdrawal_cents) / 100 : 100;
    $('setReferral').value = m.referral_bonus_cents ? Number(m.referral_bonus_cents) / 100 : 5;
  }

  async function saveAdminSettings() {
    var out = $('setMsg'), btn = $('setSave');
    clearMsg(out);
    busy(btn, true, 'جارٍ الحفظ...');
    try {
      var rows = [
        { key: 'deposit_wallet_number', value: String($('setWallet').value || '').trim(), is_public: true },
        { key: 'support_whatsapp', value: String($('setWhatsapp').value || '').trim(), is_public: true },
        { key: 'min_withdrawal_cents', value: String(centsFromEgp($('setMin').value)), is_public: true },
        { key: 'referral_bonus_cents', value: String(centsFromEgp($('setReferral').value)), is_public: true }
      ];
      var r = await sb.from('app_settings').upsert(rows, { onConflict: 'key' });
      if (r.error) { msg(out, errText(r.error), 'err'); return; }
      msg(out, 'تم حفظ الإعدادات.', 'ok');
      settings = {};
      await loadPublicSettings();
      toast('تم الحفظ', 'ok');
    } catch (e) { msg(out, errText(e), 'err'); }
    finally { busy(btn, false); }
  }

  /* ------------------------------ 12) التشغيل ------------------------------ */
  function bindStatic() {
    var mo = $('menuOpen'), mc = $('menuClose'), bd = $('backdrop'), qp = $('quickProfile');
    if (mo) mo.onclick = openDrawer;
    if (mc) mc.onclick = closeDrawer;
    if (bd) bd.onclick = closeDrawer;
    if (qp) qp.onclick = function () { go(session ? 'profile' : 'login'); };

    document.querySelectorAll('#drawerLinks [data-page]').forEach(function (b) {
      b.addEventListener('click', function () { go(b.dataset.page); });
    });
    bindGo(document);

    document.querySelectorAll('[data-policy]').forEach(function (tab) {
      tab.addEventListener('click', function () {
        var target = tab.dataset.policy;
        document.querySelectorAll('[data-policy]').forEach(function (x) { x.classList.toggle('active', x === tab); });
        document.querySelectorAll('.policy-panel').forEach(function (p) { p.classList.toggle('active', p.id === target); });
      });
    });

    if ($('loginForm')) $('loginForm').addEventListener('submit', doLogin);
    if ($('signupForm')) $('signupForm').addEventListener('submit', doSignup);
    if ($('withdrawForm')) $('withdrawForm').addEventListener('submit', doWithdraw);
    if ($('profileForm')) $('profileForm').addEventListener('submit', doSaveProfile);
    if ($('companyContact')) $('companyContact').addEventListener('submit', doPartnerRequest);
    if ($('signOut')) $('signOut').addEventListener('click', doSignOut);
    if ($('forgotPassword')) $('forgotPassword').addEventListener('click', doForgotPassword);
    if ($('resetPassword')) $('resetPassword').addEventListener('click', doResetPassword);
    if ($('saveNewPassword')) $('saveNewPassword').addEventListener('click', doSaveNewPassword);
    if ($('copyRef')) $('copyRef').addEventListener('click', async function () {
      try { await navigator.clipboard.writeText($('refLink').value); toast('تم نسخ الرابط', 'ok'); }
      catch (e) { $('refLink').select(); toast('انسخ الرابط يدويًا (Ctrl+C)', 'err'); }
    });

    if ($('surveysList')) $('surveysList').addEventListener('click', function (e) {
      var b = e.target.closest('[data-survey]');
      if (b) go('survey-details', 'id=' + encodeURIComponent(b.dataset.survey));
    });

    document.querySelectorAll('#adminTabs button').forEach(function (b) {
      b.addEventListener('click', function () { switchAdminTab(b.dataset.atab); });
    });
    if ($('adminUserSearch')) $('adminUserSearch').addEventListener('input', loadAdminUsers);
    if ($('adjSubmit')) $('adjSubmit').addEventListener('click', doAdjustBalance);
    if ($('svCreate')) $('svCreate').addEventListener('click', createSurvey);
    if ($('qAdd')) $('qAdd').addEventListener('click', addQuestion);
    if ($('setSave')) $('setSave').addEventListener('click', saveAdminSettings);

    if ($('adminSurveysList')) $('adminSurveysList').addEventListener('click', function (e) {
      var t = e.target.closest('button');
      if (!t) return;
      if (t.dataset.qs) { adminSurveyId = t.dataset.qs; loadAdminQuestions(); window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' }); }
      else if (t.dataset.pub) setSurveyStatus(t.dataset.pub, 'published');
      else if (t.dataset.close) setSurveyStatus(t.dataset.close, 'closed');
    });
    if ($('adminQuestionsList')) $('adminQuestionsList').addEventListener('click', async function (e) {
      var t = e.target.closest('[data-delq]');
      if (!t) return;
      if (!window.confirm('حذف هذا السؤال؟')) return;
      var r = await sb.from('questions').delete().eq('id', t.dataset.delq);
      if (r.error) { toast(errText(r.error), 'err'); return; }
      loadAdminQuestions(); loadAdminSurveys();
    });
    if ($('adminResponsesList')) $('adminResponsesList').addEventListener('click', function (e) {
      var t = e.target.closest('button');
      if (!t) return;
      if (t.dataset.approve) reviewResponse(t.dataset.approve, true);
      else if (t.dataset.reject) reviewResponse(t.dataset.reject, false);
      else if (t.dataset.viewanswers) viewAnswers(t.dataset.viewanswers);
    });
    if ($('adminWithdrawalsList')) $('adminWithdrawalsList').addEventListener('click', function (e) {
      var t = e.target.closest('[data-wset]');
      if (t) setWithdrawal(t.dataset.wid, t.dataset.wset);
    });
    if ($('adminPartnersList')) $('adminPartnersList').addEventListener('click', function (e) {
      var t = e.target.closest('[data-pset]');
      if (t) setPartnerStatus(t.dataset.pid, t.dataset.pset);
    });

    window.addEventListener('hashchange', function () {
      var p = parseHash().page;
      showPage(p);
    });
  }

  async function init() {
    bindStatic();
    var p = parseHash().page;
    showPage(pages.indexOf(p) >= 0 ? p : 'home');
    if (CONFIGURED) await initAuth();
    else refreshChrome();
    if (!CONFIGURED) {
      document.querySelectorAll('#loginMsg').forEach(function (e) { msg(e, NOT_CONFIGURED_MSG, 'err'); });
      if ($('signupMsg')) msg($('signupMsg'), NOT_CONFIGURED_MSG, 'err');
    }
    loadPublicSettings();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
