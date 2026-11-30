/**
 * AdminMfa — super_admin step-up to aal2 (backend handoff 30 Nov 2026, §4 MFA).
 *
 * Any /api/admin/* route can answer a super_admin with 403 and
 *   MFA_REQUIRED             — a verified TOTP factor, session not aal2
 *   MFA_ENROLLMENT_REQUIRED  — strict mode, no verified factor yet
 * (dormant until the owner moves ADMIN_MFA_MODE off `log`).
 *
 * API._fetchWithAuth (js/api.js) is the ONE caller: on either code it awaits
 * stepUp(), then retries the refused request ONCE with the aal2 token. The retry
 * is safe for writes too: the refusal comes from requireAdmin, before any route
 * handler runs, so nothing was written the first time.
 *
 * Rules from the contract:
 *  - These codes are NOT "not an admin" (FORBIDDEN). Never sign out on them.
 *  - Enrolment code but listFactors() already shows a verified factor ⇒ run the
 *    MFA_REQUIRED flow instead.
 *
 * The prompt is a native <dialog> (top layer), NOT components/modal.js: Modal.open()
 * closes whatever modal is open, so a 403 on an expense/invoice save would throw
 * away the operator's unsaved form. Concurrent 403s share one prompt (single flight).
 */

const esc = (s) => (typeof Security !== 'undefined' ? Security.escapeHtml(String(s)) : String(s));

let inFlight = null;

function mfaApi() {
  const a = window.Auth;
  return a && a.supabase && a.supabase.auth && a.supabase.auth.mfa ? a.supabase.auth.mfa : null;
}

/** Pull the aal2 session into Auth now; onAuthStateChange may land a tick later. */
async function adoptSession() {
  const a = window.Auth;
  const { data } = await a.supabase.auth.getSession();
  if (data && data.session) {
    a.session = data.session;
    a.user = data.session.user || a.user;
  }
}

/**
 * Ask for a 6-digit code. `qr` (data: URL) + `secret` only when enrolling.
 * verify(code) → '' on success, or an error message to show and re-ask.
 * Resolves true on success, false when the operator cancels.
 */
function prompt({ title, intro, qr, secret, verify }) {
  return new Promise((resolve) => {
    const dlg = document.createElement('dialog');
    dlg.className = 'admin-mfa';
    dlg.setAttribute('aria-labelledby', 'admin-mfa-title');
    dlg.style.cssText = 'max-width:380px;width:calc(100% - 32px);border:0;border-radius:12px;padding:24px;box-shadow:0 20px 60px rgba(0,0,0,.3)';
    dlg.innerHTML = `
      <form method="dialog" novalidate>
        <h3 id="admin-mfa-title" style="margin:0 0 8px">${esc(title)}</h3>
        <p style="margin:0 0 12px;font-size:14px">${esc(intro)}</p>
        ${qr ? `<img src="${esc(qr)}" alt="QR code for your authenticator app" width="180" height="180" style="display:block;margin:0 auto 8px">` : ''}
        ${secret ? `<p style="margin:0 0 12px;font-size:12px;word-break:break-all">Or enter this key: <code>${esc(secret)}</code></p>` : ''}
        <label for="admin-mfa-code" style="display:block;font-size:13px;margin-bottom:4px">6-digit code</label>
        <input id="admin-mfa-code" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required
               style="width:100%;font-size:20px;letter-spacing:4px;padding:8px;box-sizing:border-box">
        <p class="admin-mfa__error" role="alert" style="color:#b42318;font-size:13px;min-height:1.2em;margin:8px 0"></p>
        <div style="display:flex;gap:8px;justify-content:flex-end">
          <button type="button" class="admin-btn" data-mfa-cancel>Cancel</button>
          <button type="submit" class="admin-btn admin-btn--primary" data-mfa-submit>Verify</button>
        </div>
      </form>`;
    document.body.appendChild(dlg);
    const input = dlg.querySelector('#admin-mfa-code');
    const errEl = dlg.querySelector('.admin-mfa__error');
    const submit = dlg.querySelector('[data-mfa-submit]');
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      if (dlg.open) dlg.close();
      dlg.remove();
      resolve(ok);
    };
    dlg.querySelector('[data-mfa-cancel]').addEventListener('click', () => finish(false));
    dlg.addEventListener('cancel', () => finish(false)); // Escape
    dlg.querySelector('form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const code = input.value.trim();
      if (!/^\d{6}$/.test(code)) { errEl.textContent = 'Enter the 6-digit code from your authenticator app.'; return; }
      submit.disabled = true;
      errEl.textContent = '';
      let msg;
      try { msg = await verify(code); } catch (err) { msg = (err && err.message) || 'Could not verify the code.'; }
      submit.disabled = false;
      if (!msg) { finish(true); return; }
      errEl.textContent = msg;
      input.select();
    });
    dlg.showModal();
    input.focus();
  });
}

async function verifyWith(mfa, factorId, code) {
  const { error } = await mfa.challengeAndVerify({ factorId, code });
  if (error) return error.message || 'That code did not work. Check the time on your phone and try again.';
  await adoptSession();
  return '';
}

async function run(code) {
  if (window.Auth && typeof window.Auth.ensureClient === 'function') await window.Auth.ensureClient();
  const mfa = mfaApi();
  if (!mfa) return false;

  const { data, error } = await mfa.listFactors();
  if (error) throw error;
  const all = (data && data.all) || [];
  const verified = all.find((f) => f.factor_type === 'totp' && f.status === 'verified');

  if (verified) {
    return prompt({
      title: 'Verify it’s you',
      intro: 'Enter the code from your authenticator app to continue in the Admin Centre.',
      verify: (c) => verifyWith(mfa, verified.id, c),
    });
  }

  if (code !== 'MFA_ENROLLMENT_REQUIRED') return false; // MFA_REQUIRED with no factor: nothing to verify against

  // A half-finished earlier enrolment leaves an unverified factor behind; clear it.
  for (const f of all) {
    if (f.factor_type === 'totp' && f.status !== 'verified') {
      try { await mfa.unenroll({ factorId: f.id }); } catch (_) { /* enrol below still works */ }
    }
  }
  const enrolled = await mfa.enroll({ factorType: 'totp' });
  if (enrolled.error) throw enrolled.error;
  const f = enrolled.data;
  return prompt({
    title: 'Set up two-step sign-in',
    intro: 'Scan this QR code with an authenticator app (Google Authenticator, 1Password, Authy), then enter the 6-digit code it shows.',
    qr: f && f.totp && f.totp.qr_code,
    secret: f && f.totp && f.totp.secret,
    verify: (c) => verifyWith(mfa, f.id, c),
  });
}

export const AdminMfa = {
  CODES: ['MFA_REQUIRED', 'MFA_ENROLLMENT_REQUIRED'],

  /** true ⇒ session is aal2 now, retry the request. false ⇒ cancelled or failed. Never throws. */
  stepUp(code) {
    if (!inFlight) {
      inFlight = run(code)
        .catch((e) => { DebugLog.error('[AdminMfa] step-up failed:', e); return false; })
        .finally(() => { inFlight = null; });
    }
    return inFlight;
  },
};

// js/api.js is a classic script; it finds the step-up here.
window.AdminMfa = AdminMfa;
