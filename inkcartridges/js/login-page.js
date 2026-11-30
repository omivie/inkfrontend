        document.addEventListener('DOMContentLoaded', function() {
            // ERR-297: a ?redirect= must survive SIGN-UP. Registering sends the
            // user to /account/verify-email, and the verification link comes back
            // to /account/login?verified=true (often in a NEW tab), so the query
            // string is gone by the time they sign in. /business "Create an
            // account" → apply lost its way back. The target is kept in
            // localStorage for 24h and read only when the URL carries none.
            const REDIRECT_KEY = 'post_verify_redirect';
            const REDIRECT_TTL_MS = 24 * 60 * 60 * 1000;
            function rememberRedirect(params) {
                const target = params.get('redirect');
                if (!target || Security.safeRedirect(target, '') !== target.trim()) return;
                try { localStorage.setItem(REDIRECT_KEY, JSON.stringify({ path: target.trim(), at: Date.now() })); } catch (_) { /* storage blocked: the link still lands on /account */ }
            }
            // Memoised: one sign-in fires BOTH onAuthStateChange(SIGNED_IN) and the
            // form's own redirect. Reading-and-removing twice would send the first
            // to /business and the second (which wins) to /account.
            let savedRedirect;
            function postLoginRedirect(params) {
                if (params.get('redirect')) return Security.safeRedirect(params.get('redirect'));
                if (savedRedirect !== undefined) return savedRedirect;
                let saved = null;
                try {
                    saved = JSON.parse(localStorage.getItem(REDIRECT_KEY) || 'null');
                    localStorage.removeItem(REDIRECT_KEY);
                } catch (_) { saved = null; }
                const fresh = saved && typeof saved.path === 'string' && Number.isFinite(saved.at)
                    && Date.now() - saved.at >= 0 && Date.now() - saved.at < REDIRECT_TTL_MS;
                savedRedirect = Security.safeRedirect(fresh ? saved.path : null);
                return savedRedirect;
            }

            // Tab switching
            const tabs = document.querySelectorAll('.auth-tabs__tab');
            const panels = document.querySelectorAll('.auth-panel');
            const switchBtns = document.querySelectorAll('.auth-switch-btn');

            function switchTab(targetId) {
                // Update tabs
                tabs.forEach(tab => {
                    const isActive = tab.getAttribute('aria-controls') === targetId;
                    tab.classList.toggle('auth-tabs__tab--active', isActive);
                    tab.setAttribute('aria-selected', isActive);
                });

                // Update panels
                panels.forEach(panel => {
                    const isActive = panel.id === targetId;
                    panel.classList.toggle('auth-panel--active', isActive);
                    panel.hidden = !isActive;
                });
            }

            // Tab click handlers
            tabs.forEach(tab => {
                tab.addEventListener('click', () => {
                    switchTab(tab.getAttribute('aria-controls'));
                });
            });

            // Switch button handlers (e.g., "Create one" link)
            switchBtns.forEach(btn => {
                btn.addEventListener('click', () => {
                    switchTab(btn.dataset.target);
                });
            });

            // Handle Supabase email verification callback (from email link)
            // Supabase may include tokens in URL hash or query params
            const hashParams = new URLSearchParams(window.location.hash.substring(1));
            const urlParams = new URLSearchParams(window.location.search);

            // Check for Supabase auth callback in hash (access_token, type=recovery, etc.)
            if (hashParams.get('access_token') || hashParams.get('type')) {
                // Supabase will handle this automatically via onAuthStateChange
                // Just show a loading state briefly
                DebugLog.log('Processing email verification...');
            }

            // Auto-open register tab when ?tab=register is in URL
            if (urlParams.get('tab') === 'register') {
                switchTab('register-panel');
            }

            // Check if user just verified their email (our custom redirect)
            if (urlParams.get('verified') === 'true') {
                // Show success message
                const loginPanel = document.getElementById('login-panel');
                if (loginPanel) {
                    const successMsg = document.createElement('div');
                    successMsg.className = 'auth-message auth-message--success';
                    successMsg.innerHTML = `
                        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/>
                            <polyline points="22 4 12 14.01 9 11.01"/>
                        </svg>
                        <span>Email verified successfully! You can now sign in.</span>
                    `;
                    const formWrapper = loginPanel.querySelector('.auth-form-wrapper');
                    if (formWrapper) {
                        formWrapper.insertBefore(successMsg, formWrapper.querySelector('.auth-form'));
                    }
                }
                // Clean up URL
                window.history.replaceState({}, '', window.location.pathname);
            }

            // Listen for auth state changes (handles verification callback)
            if (typeof Auth !== 'undefined' && Auth.supabase) {
                Auth.supabase.auth.onAuthStateChange((event, session) => {
                    // Auth state change detected
                    if (event === 'SIGNED_IN' && session) {
                        // User just signed in (possibly via email verification)
                        const params = new URLSearchParams(window.location.search);
                        const redirect = postLoginRedirect(params);
                        window.location.href = redirect;
                    }
                });
            }

            // D4: field errors are announced (aria-live on the span), the field is
            // marked invalid and points at its error, and focus lands on it.
            function showFieldError(inputEl, errEl, msg) {
                if (errEl) {
                    if (msg) errEl.textContent = msg;
                    errEl.hidden = false;
                    if (inputEl) inputEl.setAttribute('aria-describedby', errEl.id);
                }
                if (inputEl) {
                    inputEl.setAttribute('aria-invalid', 'true');
                    inputEl.focus();
                }
            }
            function clearFieldError(inputEl) {
                if (!inputEl) return;
                inputEl.removeAttribute('aria-invalid');
                inputEl.removeAttribute('aria-describedby');
            }

            // Login form submission
            const loginForm = document.getElementById('login-form');
            if (loginForm) {
                loginForm.addEventListener('submit', async (e) => {
                    e.preventDefault();
                    const email = document.getElementById('login-email').value;
                    const password = document.getElementById('login-password').value;
                    const submitBtn = loginForm.querySelector('button[type="submit"]');

                    // ERR-209: record BEFORE signing in, so supabase's very first
                    // write lands in the right store. Deliberately not a third
                    // argument to Auth.signIn — the mode must govern every write
                    // supabase makes, not just this one call.
                    // A missing checkbox means remembered (see Auth.PERSIST_KEY).
                    Auth.setPersistMode(document.getElementById('remember-me')?.checked ?? true);

                    ['login-email', 'login-password'].forEach(id => clearFieldError(document.getElementById(id)));
                    submitBtn.disabled = true;
                    submitBtn.textContent = 'Signing in...';

                    const { data, error } = await Auth.signIn(email, password);

                    if (error) {

                        // Show user-friendly error messages
                        let errorMessage = error.message || 'Login failed. Please try again.';
                        let showResend = false;

                        if (error.message?.includes('Email not confirmed')) {
                            errorMessage = 'Please verify your email address before signing in. Check your inbox for the verification link.';
                            showResend = true;
                        } else if (error.message?.includes('Invalid login credentials')) {
                            // Patch 0014 (backend note 29 Nov §5, high, ERR-408): this
                            // branch used to call auth.signUp() with the typed email and
                            // password "to detect an unverified account". For an email
                            // with no account that CREATED one and sent it a verification
                            // email — a failed log-in signed strangers up. Supabase says
                            // "Email not confirmed" (above) when the password is right and
                            // the address unverified; this branch never needs to guess.
                            errorMessage = 'Invalid email or password. Please check your details and try again. If you have just created an account, verify your email first — the link is in your inbox.';
                        }

                        // Show error inline instead of alert
                        let loginError = document.getElementById('login-error');
                        if (!loginError) {
                            loginError = document.createElement('div');
                            loginError.id = 'login-error';
                            loginError.className = 'form-error';
                            loginError.setAttribute('role', 'alert');
                            loginError.style.marginBottom = '16px';
                            loginForm.insertBefore(loginError, loginForm.firstChild);
                        }
                        loginError.innerHTML = Security.escapeHtml(errorMessage);

                        // Offer to resend verification email
                        if (showResend) {
                            const resendLink = document.createElement('button');
                            resendLink.type = 'button';
                            resendLink.textContent = 'Resend verification email';
                            resendLink.style.cssText = 'background:none;border:none;color:#2563eb;cursor:pointer;text-decoration:underline;padding:0;margin-top:8px;display:block;font-size:0.9rem;';
                            resendLink.addEventListener('click', async () => {
                                resendLink.textContent = 'Sending...';
                                resendLink.disabled = true;
                                try {
                                    // Use Supabase resend directly — user is not authenticated on login page,
                                    // so the backend API (which requires auth) would return 401.
                                    const { error: resendError } = await Auth.supabase.auth.resend({
                                        type: 'signup',
                                        email: email,
                                        options: {
                                            emailRedirectTo: `${window.location.origin}/account/login?verified=true`
                                        }
                                    });
                                    resendLink.textContent = resendError ? 'Failed to send. Try again later.' : 'Verification email sent! Check your inbox.';
                                } catch (_) {
                                    resendLink.textContent = 'Failed to send. Try again later.';
                                }
                                resendLink.disabled = false;
                            });
                            loginError.appendChild(resendLink);
                        }
                        loginError.hidden = false;
                        const loginEmailEl = document.getElementById('login-email');
                        const loginPasswordEl = document.getElementById('login-password');
                        loginPasswordEl.setAttribute('aria-invalid', 'true');
                        loginPasswordEl.setAttribute('aria-describedby', 'login-error');
                        showFieldError(loginEmailEl, loginError);

                        submitBtn.disabled = false;
                        submitBtn.textContent = 'Sign in';
                    } else {
                        // Merge guest cart into user cart immediately after login
                        // This transfers items from the guest cart cookie to the user's cart
                        try {
                            DebugLog.log('🛒 Merging guest cart...');
                            const mergeResult = await API.mergeCart();
                            if (mergeResult.ok && mergeResult.data) {
                                DebugLog.log('🛒 Cart merge result:', mergeResult.data);
                                if (mergeResult.data.merged_count > 0 || mergeResult.data.added_count > 0) {
                                    DebugLog.log(`🛒 Merged ${mergeResult.data.added_count} new items, ${mergeResult.data.merged_count} quantities updated`);
                                }
                            }
                        } catch (mergeError) {
                            // Non-critical - cart will sync on next page
                            DebugLog.log('Cart merge:', mergeError.message);
                        }

                        // Sync profile to backend after successful login
                        if (data.user) {
                            try {
                                const userMeta = data.user.user_metadata || {};
                                await API.updateProfile({
                                    first_name: userMeta.first_name || null,
                                    last_name: userMeta.last_name || null,
                                    full_name: userMeta.full_name || data.user.email?.split('@')[0] || null,
                                    phone: userMeta.phone || null,
                                    marketing_consent: userMeta.marketing_consent || false
                                });
                            } catch (profileError) {
                                // Non-critical - continue to redirect
                                DebugLog.log('Profile sync:', profileError.message);
                            }
                        }

                        // Check email verification before redirecting
                        const isOAuth = data.user?.app_metadata?.provider && data.user.app_metadata.provider !== 'email';
                        if (!isOAuth && !data.user?.email_confirmed_at) {
                            window.location.href = '/account/verify-email';
                            return;
                        }

                        // Redirect to account or original page
                        const params = new URLSearchParams(window.location.search);
                        const redirect = postLoginRedirect(params);
                        window.location.href = redirect;
                    }
                });
            }

            // Register form submission
            const registerForm = document.getElementById('register-form');
            if (registerForm) {
                registerForm.addEventListener('submit', async (e) => {
                    e.preventDefault();
                    const firstName = document.getElementById('register-first-name').value.trim();
                    const lastName = document.getElementById('register-last-name').value.trim();
                    const email = document.getElementById('register-email').value.trim();
                    const phone = document.getElementById('register-phone').value.trim();
                    const password = document.getElementById('register-password').value;
                    const confirmPassword = document.getElementById('register-confirm-password').value;
                    const marketingConsent = document.getElementById('marketing-consent').checked;
                    const termsConsent = document.getElementById('terms-consent').checked;
                    const submitBtn = registerForm.querySelector('button[type="submit"]');

                    // Get error elements
                    const firstNameError = document.getElementById('first-name-error');
                    const lastNameError = document.getElementById('last-name-error');
                    const emailError = document.getElementById('email-error');
                    const passwordError = document.getElementById('password-error');
                    const termsError = document.getElementById('terms-error');

                    const firstNameEl = document.getElementById('register-first-name');
                    const lastNameEl = document.getElementById('register-last-name');
                    const emailEl = document.getElementById('register-email');
                    const passwordEl = document.getElementById('register-password');
                    const confirmEl = document.getElementById('register-confirm-password');

                    // Clear previous errors
                    [firstNameError, lastNameError, emailError, passwordError, termsError].forEach(el => { if (el) el.hidden = true; });
                    [firstNameEl, lastNameEl, emailEl, passwordEl, confirmEl, document.getElementById('terms-consent')].forEach(clearFieldError);

                    // Validate required fields in order
                    if (!firstName) return showFieldError(firstNameEl, firstNameError, 'Please enter your first name.');
                    if (!lastName) return showFieldError(lastNameEl, lastNameError, 'Please enter your last name.');
                    if (!email) return showFieldError(emailEl, emailError, 'Please enter your email address.');

                    // Basic email format validation
                    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
                    if (!emailRegex.test(email)) return showFieldError(emailEl, emailError, 'Please enter a valid email address.');

                    if (!password) return showFieldError(passwordEl, passwordError, 'Please enter a password.');
                    if (password.length < 8) return showFieldError(passwordEl, passwordError, 'Password must be at least 8 characters.');
                    if (!confirmPassword) return showFieldError(confirmEl, passwordError, 'Please confirm your password.');
                    if (password !== confirmPassword) return showFieldError(confirmEl, passwordError, 'Passwords do not match.');
                    if (!termsConsent) return showFieldError(document.getElementById('terms-consent'), termsError);

                    submitBtn.disabled = true;
                    submitBtn.innerHTML = '<span class="spinner" style="width:16px;height:16px;border-width:2px;display:inline-block;vertical-align:middle;margin-right:8px"></span>Creating account...';

                    // Validate email before sending confirmation (blocks disposable addresses)
                    try {
                        const turnstileToken = typeof Auth !== 'undefined' ? await Auth.getTurnstileToken() : null;
                        const emailCheck = await API.validateEmail(email, turnstileToken);
                        if (!emailCheck.ok) {
                            const msg = emailCheck.error?.message || emailCheck.error || 'This email address is not allowed.';
                            showFieldError(emailEl, emailError, msg);
                            submitBtn.disabled = false;
                            submitBtn.textContent = 'Create account';
                            return;
                        }
                    } catch (valErr) {
                        // If validation endpoint is unavailable, allow signup to proceed
                        DebugLog.warn('Email validation unavailable:', valErr.message);
                    }

                    DebugLog.log('📧 Starting signup for:', email);
                    DebugLog.log('🔗 Redirect URL:', `${window.location.origin}/account/login?verified=true`);

                    try {
                    // Sign up with Supabase
                    const { data, error } = await Auth.supabase.auth.signUp({
                        email,
                        password,
                        options: {
                            emailRedirectTo: `${window.location.origin}/account/login?verified=true`,
                            data: {
                                full_name: `${firstName} ${lastName}`.trim(),
                                first_name: firstName,
                                last_name: lastName,
                                phone: phone || null,
                                marketing_consent: marketingConsent
                            }
                        }
                    });

                    DebugLog.log('📬 Supabase signup response:', { data, error });

                    if (error) {
                        DebugLog.error('❌ Signup error:', error);
                        let errorMessage = error.message || 'Registration failed. Please try again.';
                        if (error.message?.toLowerCase().includes('already registered') || error.message?.toLowerCase().includes('already been registered')) {
                            errorMessage = 'An account with this email already exists. Please sign in instead.';
                        }
                        showFieldError(emailEl, emailError, errorMessage);
                    } else if (data.user && data.user.identities?.length === 0) {
                        // Supabase returns a fake success with empty identities when email is taken
                        showFieldError(emailEl, emailError, 'An account with this email already exists. Please sign in instead.');
                    } else {
                        DebugLog.log('✅ Signup successful!');

                        // Try to create profile in backend (may require email verification first)
                        if (data.user && data.session) {
                            try {
                                await API.updateProfile({
                                    first_name: firstName,
                                    last_name: lastName,
                                    full_name: `${firstName} ${lastName}`.trim(),
                                    phone: phone || null,
                                    marketing_consent: marketingConsent
                                });
                            } catch (profileError) {
                                // Profile will be created after email verification
                                DebugLog.log('Profile will be synced after email verification');
                            }
                        }

                        // Redirect to verify email page, keeping any ?redirect= for
                        // the sign-in that follows verification (ERR-297).
                        rememberRedirect(new URLSearchParams(window.location.search));
                        window.location.href = '/account/verify-email';
                        return; // Skip re-enable since we're navigating away
                    }
                    } finally {
                        submitBtn.disabled = false;
                        submitBtn.textContent = 'Create account';
                    }
                });
            }

            // Social sign-in (Google + Microsoft). On success the browser
            // navigates away to the provider's consent screen, so the button
            // is only re-enabled when signInWithOAuth returns/throws an error
            // — in which case we surface a toast so the user isn't left
            // staring at a dead button.
            const socialProviders = [
                { selector: '.btn--google', signIn: () => Auth.signInWithGoogle(), label: 'Google' },
                { selector: '.btn--microsoft', signIn: () => Auth.signInWithMicrosoft(), label: 'Microsoft' }
            ];
            socialProviders.forEach(({ selector, signIn, label }) => {
                document.querySelectorAll(selector).forEach(btn => {
                    btn.addEventListener('click', async () => {
                        // ERR-209: MUST run before signInWithOAuth navigates away.
                        // The provider returns to /account, which has no checkbox —
                        // a preference recorded after this point is never recorded
                        // at all (same shape as ERR-151→155).
                        // querySelectorAll matches the social buttons in BOTH
                        // panels; only #login-panel has the checkbox, and a new
                        // registration is remembered.
                        Auth.setPersistMode(
                            btn.closest('#login-panel')
                                ? (document.getElementById('remember-me')?.checked ?? true)
                                : true
                        );
                        btn.disabled = true;
                        try {
                            const { error } = await signIn();
                            if (error) {
                                DebugLog.error(`[auth] ${label} sign-in`, error);
                                if (typeof showToast === 'function') {
                                    showToast(`Couldn't sign in with ${label}. Please try again.`, 'error');
                                }
                                btn.disabled = false;
                            }
                        } catch (e) {
                            DebugLog.error(`[auth] ${label} sign-in`, e);
                            if (typeof showToast === 'function') {
                                showToast(`Couldn't sign in with ${label}. Please try again.`, 'error');
                            }
                            btn.disabled = false;
                        }
                    });
                });
            });

            // Clear field errors when user types
            const fieldErrorPairs = [
                { input: 'register-first-name', error: 'first-name-error' },
                { input: 'register-last-name', error: 'last-name-error' },
                { input: 'register-email', error: 'email-error' }
            ];

            fieldErrorPairs.forEach(({ input, error }) => {
                const inputEl = document.getElementById(input);
                const errorEl = document.getElementById(error);
                if (inputEl && errorEl) {
                    inputEl.addEventListener('input', () => {
                        errorEl.hidden = true;
                        clearFieldError(inputEl);
                    });
                }
            });

            // Clear terms error when checkbox is checked
            const termsCheckbox = document.getElementById('terms-consent');
            const termsErrorEl = document.getElementById('terms-error');
            if (termsCheckbox && termsErrorEl) {
                termsCheckbox.addEventListener('change', () => {
                    if (termsCheckbox.checked) {
                        termsErrorEl.hidden = true;
                        clearFieldError(termsCheckbox);
                    }
                });
            }

            // Clear password error when user types (one error serves both fields)
            const passwordInput = document.getElementById('register-password');
            const confirmPasswordInput = document.getElementById('register-confirm-password');
            const passwordErrorEl = document.getElementById('password-error');
            if (passwordErrorEl) {
                if (passwordInput) {
                    passwordInput.addEventListener('input', () => {
                        passwordErrorEl.hidden = true;
                        clearFieldError(passwordInput);
                        clearFieldError(confirmPasswordInput);
                    });
                }
                if (confirmPasswordInput) {
                    confirmPasswordInput.addEventListener('input', () => {
                        passwordErrorEl.hidden = true;
                        clearFieldError(passwordInput);
                        clearFieldError(confirmPasswordInput);
                    });
                }
            }

            // Login: editing either field clears the invalid marks (the message stays until the next try)
            ['login-email', 'login-password'].forEach(id => {
                const el = document.getElementById(id);
                if (el) el.addEventListener('input', () => clearFieldError(el));
            });

            // Password toggle
            document.querySelectorAll('.password-toggle').forEach(toggle => {
                toggle.addEventListener('click', () => {
                    const wrapper = toggle.closest('.password-input-wrapper');
                    const input = wrapper.querySelector('input');
                    const showIcon = toggle.querySelector('.password-toggle__show');
                    const hideIcon = toggle.querySelector('.password-toggle__hide');

                    if (input.type === 'password') {
                        input.type = 'text';
                        showIcon.style.display = 'none';
                        hideIcon.style.display = 'block';
                    } else {
                        input.type = 'password';
                        showIcon.style.display = 'block';
                        hideIcon.style.display = 'none';
                    }
                    const shown = input.type === 'text';
                    toggle.setAttribute('aria-label', shown ? 'Hide password' : 'Show password');
                });
            });

            // If already logged in, redirect to account
            setTimeout(() => {
                if (Auth.isAuthenticated()) {
                    const params = new URLSearchParams(window.location.search);
                    const redirect = postLoginRedirect(params);
                    window.location.href = redirect;
                }
            }, 500);
        });
