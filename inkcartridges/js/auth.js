/**
 * AUTH.JS
 * =======
 * Supabase Authentication for InkCartridges.co.nz
 */

const Auth = {
    supabase: null,
    session: null,
    user: null,
    listeners: [],
    initialized: false,
    readyPromise: null,
    _resolveReady: null,

    // ---------------------------------------------------------------------
    // "REMEMBER ME" PERSISTENCE (ERR-209)
    //
    // supabase-js chooses its storage at createClient() time, which happens in
    // init() on DOMContentLoaded — long before a checkbox on a form can be read
    // at submit. So the mode cannot be a constructor argument. Instead the
    // adapter below consults _persistMode() on EVERY get/set/remove, and the
    // login page writes the mode just before signing in.
    //
    // ABSENT MEANS REMEMBERED. A missing flag is a user who was never offered
    // the choice, not a user who declined it — so an absent flag must never
    // sign anybody out. Every read failure also falls back to 'local' for the
    // same reason: a storage-hostile browser degrades to today's behaviour
    // rather than to surprise logouts.
    // ---------------------------------------------------------------------
    PERSIST_KEY: 'ic_auth_persist',   // localStorage, 'local' | 'session'
    _memory: {},                      // last-resort store (private-mode Safari throws on write)

    _persistMode() {
        try {
            return localStorage.getItem(Auth.PERSIST_KEY) === 'session' ? 'session' : 'local';
        } catch (e) {
            return 'local';
        }
    },

    // Derive the token key from the configured project rather than hardcoding
    // it, and match by PREFIX so chunked ('.0'/'.1') and PKCE ('-code-verifier')
    // keys a future supabase-js may introduce are swept too.
    _authKeyPrefix() {
        const ref = (String(Config.SUPABASE_URL).match(/\/\/([^.]+)\./) || [])[1] || '';
        return 'sb-' + ref + '-auth-token';
    },

    _isAuthKey(key) {
        if (!key) return false;
        const p = Auth._authKeyPrefix();
        return key === p || key.indexOf(p + '-') === 0 || key.indexOf(p + '.') === 0;
    },

    _storageAdapter: {
        getItem(key) {
            // NO FALLBACK, deliberately. In session mode this reads sessionStorage
            // and nothing else, so a stale localStorage token left by an earlier
            // remembered login is simply invisible. That makes "a session the user
            // asked to end cannot come back" a structural property rather than a
            // cleanup race — reintroducing a fallback here IS the bug (ERR-158).
            const store = Auth._persistMode() === 'session' ? sessionStorage : localStorage;
            try {
                const v = store.getItem(key);
                return v === null && Object.prototype.hasOwnProperty.call(Auth._memory, key)
                    ? Auth._memory[key]
                    : v;
            } catch (e) {
                return Object.prototype.hasOwnProperty.call(Auth._memory, key) ? Auth._memory[key] : null;
            }
        },
        setItem(key, value) {
            const session = Auth._persistMode() === 'session';
            const primary = session ? sessionStorage : localStorage;
            const other = session ? localStorage : sessionStorage;
            try { primary.setItem(key, value); } catch (e) { Auth._memory[key] = value; }
            // Symmetric: exactly one home, always. This is what stops a token
            // being left behind in localStorage when the user opts out.
            try { other.removeItem(key); } catch (e) { /* ignore */ }
        },
        removeItem(key) {
            // Unconditional across both stores — sign-out must not depend on
            // what the mode happens to say at the time.
            try { localStorage.removeItem(key); } catch (e) { /* ignore */ }
            try { sessionStorage.removeItem(key); } catch (e) { /* ignore */ }
            delete Auth._memory[key];
        }
    },

    // Remove every auth key from one or both stores, by predicate.
    _sweepAuthKeys(store) {
        const stores = store ? [store] : [localStorage, sessionStorage];
        stores.forEach(s => {
            try {
                for (let i = s.length - 1; i >= 0; i--) {
                    const k = s.key(i);
                    if (Auth._isAuthKey(k)) s.removeItem(k);
                }
            } catch (e) { /* ignore */ }
        });
    },

    // Belt-and-braces on top of getItem()'s blindness: if the user opted out,
    // no auth material should sit on disk at all. Runs before createClient().
    _reconcilePersistence() {
        if (Auth._persistMode() !== 'session') return;
        Auth._sweepAuthKeys(localStorage);
    },

    /**
     * Record whether this browser should stay signed in after it closes.
     * Called by the login page BEFORE signIn()/signInWithOAuth() so the adapter
     * is already in the right mode for every write supabase makes — including
     * ones we don't own, like the follow-on refresh and detectSessionInUrl.
     *
     * Existing auth material is MOVED rather than dropped, so the current tab
     * survives the change: a signed-in user who signs in again with the box
     * unticked simply has their session downgraded to tab-lifetime.
     *
     * @param {boolean} remember
     */
    setPersistMode(remember) {
        const mode = remember ? 'local' : 'session';
        try { localStorage.setItem(Auth.PERSIST_KEY, mode); } catch (e) { /* ignore */ }

        const from = remember ? sessionStorage : localStorage;
        const to = remember ? localStorage : sessionStorage;
        try {
            for (let i = from.length - 1; i >= 0; i--) {
                const k = from.key(i);
                if (!Auth._isAuthKey(k)) continue;
                const v = from.getItem(k);
                if (v !== null) { try { to.setItem(k, v); } catch (e) { /* ignore */ } }
                from.removeItem(k);
            }
        } catch (e) { /* ignore */ }

        if (Auth.session) Auth._setAuthCookie();   // re-express the cookie under the new mode
    },

    /**
     * Initialize Supabase client
     */
    async init() {
        // Create ready promise if not already created
        if (!this.readyPromise) {
            this.readyPromise = new Promise(resolve => { this._resolveReady = resolve; });
        }

        // supabase-js is ~43 KB that an anonymous shopper never uses, so the
        // browsing pages no longer ship its <script> tag (mobile-speed spec
        // fix 4, backend reply 2026-10-25). It is fetched here only when this
        // visitor may be signed in (a stored session, an OAuth return), and by
        // ensureClient() the moment anything needs it (sign in, sign up, a
        // sign-in in another tab). Pages that use the SDK directly — account,
        // admin, checkout, payment, quote — keep the tag.
        if (typeof supabase === 'undefined' || !supabase.createClient) {
            if (!this._needsClientNow()) {
                this._clearAuthCookie();
                this._watchForSignIn();
                this.updateUI();
                this.initialized = true;
                if (this._resolveReady) this._resolveReady();
                return true;
            }
            try {
                await this._loadSdk();
            } catch (e) {
                DebugLog.warn('Supabase SDK not loaded. Auth features disabled.');
                this.initialized = true;
                if (this._resolveReady) this._resolveReady();
                return false;
            }
        }
        return this._startClient();
    },

    // Pinned build of supabase-js, the same URL + SRI the remaining <script>
    // tags carry (a test holds them equal).
    SDK_URL: 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.98.0',
    SDK_INTEGRITY: 'sha384-Sm2s7OXxsAMTyJ4iIyRBgVpeGUvMPk2lRQnnZhE78Wej7oggIoolKt+SCt0XJbUB',
    _sdkPromise: null,
    _clientPromise: null,

    /** Load supabase-js once (no-op when a page's own tag already did). */
    _loadSdk() {
        if (typeof supabase !== 'undefined' && supabase.createClient) return Promise.resolve();
        if (!this._sdkPromise) {
            this._sdkPromise = new Promise((resolve, reject) => {
                const el = document.createElement('script');
                el.src = Auth.SDK_URL;
                el.integrity = Auth.SDK_INTEGRITY;
                el.crossOrigin = 'anonymous';
                el.onload = () => ((typeof supabase !== 'undefined' && supabase.createClient) ? resolve() : reject(new Error('supabase-js loaded without createClient')));
                el.onerror = () => { Auth._sdkPromise = null; reject(new Error('supabase-js failed to load')); };
                document.head.appendChild(el);
            });
        }
        return this._sdkPromise;
    },

    /**
     * True when this page view may belong to a signed-in visitor: an auth
     * token in the store the adapter reads (ERR-209 persist mode), or an
     * OAuth / recovery return in the URL hash. Storage that throws ⇒ true,
     * i.e. the old always-load behaviour, never a silent sign-out.
     */
    _needsClientNow() {
        try {
            if (/(^|[#&])(access_token|refresh_token|error_description)=|type=recovery/.test(location.hash || '')) return true;
            const store = Auth._persistMode() === 'session' ? sessionStorage : localStorage;
            for (let i = 0; i < store.length; i++) {
                if (Auth._isAuthKey(store.key(i))) return true;
            }
            return false;
        } catch (e) {
            return true;
        }
    },

    /** A sign-in in another tab writes the token here; start the client then. */
    _watchForSignIn() {
        if (this._watchingSignIn) return;
        this._watchingSignIn = true;
        window.addEventListener('storage', (e) => {
            if (!this.supabase && e && e.newValue && Auth._isAuthKey(e.key)) this.ensureClient();
        });
    },

    /**
     * The Supabase client, starting it (and loading the SDK) on first use.
     * Resolves to null when the SDK cannot load — callers keep their own
     * "Auth not initialized" branch.
     */
    ensureClient() {
        if (this.supabase) return Promise.resolve(this.supabase);
        if (!this._clientPromise) {
            this._clientPromise = this._loadSdk()
                .then(() => (this.supabase ? true : this._startClient()))
                .then(() => this.supabase)
                .catch(() => { this._clientPromise = null; return null; });
        }
        return this._clientPromise;
    },

    /** Create the client, read the session, wire auth events (was init()'s body). */
    async _startClient() {
        try {
            // Purge any on-disk token before the client can read it (ERR-209).
            this._reconcilePersistence();

            // persistSession/autoRefreshToken/detectSessionInUrl are the
            // supabase-js v2 defaults, spelled out so that adding an options
            // object here is provably a no-op for everything except `storage`.
            // Removing this block is a behaviour change, not cleanup (ERR-158)
            // — it silently returns every user to unconditional localStorage.
            this.supabase = supabase.createClient(
                Config.SUPABASE_URL,
                Config.SUPABASE_ANON_KEY,
                {
                    auth: {
                        storage: this._storageAdapter,
                        persistSession: true,
                        autoRefreshToken: true,
                        detectSessionInUrl: true
                    }
                }
            );

            // Get initial session
            const { data: { session } } = await this.supabase.auth.getSession();
            this.session = session;
            this.user = session?.user ?? null;
            if (session) this._setAuthCookie(); else this._clearAuthCookie();

            // Listen for auth changes
            this.supabase.auth.onAuthStateChange(async (event, session) => {
                const wasAuthenticated = this.isAuthenticated();
                this.session = session;
                this.user = session?.user ?? null;
                const isNowAuthenticated = this.isAuthenticated();
                if (isNowAuthenticated) this._setAuthCookie(); else this._clearAuthCookie();

                // Identity changed → drop any admin-mirrored catalogue responses
                // (ERR-234). API._swrCache is in-memory with a 60s TTL, so an
                // admin who signs out in place could otherwise keep seeing
                // admin-only rows on this page for up to a minute. Cheap to do
                // on every transition, and correct in both directions: signing
                // IN also needs the public entries dropped so the mirror is
                // consulted. AdminPreview re-resolves on the next catalogue read.
                if (wasAuthenticated !== isNowAuthenticated && typeof API !== 'undefined'
                    && typeof API.purgeCatalogCache === 'function') {
                    API.purgeCatalogCache();
                }

                // Handle sign in events - sync data
                if (event === 'SIGNED_IN' || (isNowAuthenticated && !wasAuthenticated)) {
                    // CRITICAL: Sync account profile first (creates profile if first login)
                    if (typeof API !== 'undefined') {
                        try {
                            const syncResult = await this.syncAccount();
                            if (syncResult && !syncResult.ok && syncResult.code === 'DISPOSABLE_EMAIL') {
                                if (typeof showToast === 'function') {
                                    showToast('This email provider is not supported. Please use a permanent email address.', 'error', 0);
                                }
                                return; // Stop post-login flow
                            }
                        } catch (e) {
                            DebugLog.warn('accountSync failed:', e.message);
                            if (typeof showToast === 'function') {
                                showToast('Account sync failed. Some features may not work.', 'error');
                            }
                        }
                    }

                    // Run remaining calls in parallel — they are independent of each other
                    const postLoginTasks = [];

                    if (typeof API !== 'undefined') {
                        postLoginTasks.push(
                            API.getAccountMe().catch(e => {
                                DebugLog.warn('getAccountMe failed:', e.message);
                            })
                        );
                    }

                    if (typeof Favourites !== 'undefined') {
                        postLoginTasks.push(
                            Favourites.onAuthStateChange(true).catch(e => {
                                DebugLog.warn('loadFavourites failed:', e.message);
                            })
                        );
                    }

                    await Promise.allSettled(postLoginTasks);
                }

                // Handle sign out - notify favourites to reload from localStorage
                if (event === 'SIGNED_OUT') this._clearSyncMarkers();
                if (event === 'SIGNED_OUT' && typeof Favourites !== 'undefined' && Favourites.onAuthStateChange) {
                    Favourites.onAuthStateChange(false);
                }

                // Notify listeners
                this.listeners.forEach(callback => callback(event, session));

                // Update UI
                this.updateUI();
            });

            // Initial UI update
            this.updateUI();

            // Mark as initialized
            this.initialized = true;
            if (this._resolveReady) this._resolveReady();

            return true;
        } catch (error) {
            DebugLog.error('Auth init error:', error);
            this.initialized = true; // Mark initialized even on error so we don't hang
            if (this._resolveReady) this._resolveReady();
            return false;
        }
    },

    // Retroactive loyalty claim ─────────────────────────────────────────────
    // When a guest signs up with an email that has prior guest orders, the
    // backend claims those orders and awards their points DURING
    // POST /api/account/sync. That used to happen on a nightly cron (~24h lag);
    // it is now immediate. The customer's balance and order history jump the
    // moment they land on the dashboard — and before this, nothing told them why.
    RETRO_STASH_KEY: 'ic_retro_claim',
    RETRO_SEEN_KEY: 'ic_retro_claim_seen',

    /**
     * Stash a retro-claim result for the dashboard to announce.
     *
     * STRICTLY BACKEND-DRIVEN. If the sync response carries no `retro` block, or
     * carries one with nothing actually awarded, this does NOTHING. It never
     * infers a claim from a balance, a ledger diff, or an order count — an
     * inferred "we found your orders" banner that is wrong is worse than no
     * banner, and every input here is a number we did not compute.
     *
     * Uses sessionStorage because the OAuth round-trip is a same-tab redirect and
     * signOut() is the only thing that clears it (see signOut below), so the
     * stash survives exactly as long as the session that earned it.
     *
     * @param {object|null} syncResult  the raw POST /api/account/sync envelope
     */
    captureRetroClaim(syncResult) {
        try {
            const retro = syncResult && syncResult.data && syncResult.data.retro;
            if (!retro || typeof retro !== 'object') return;

            const orders = Number(retro.orders_claimed);
            const points = Number(retro.points_awarded);
            // Both must be real, positive numbers. `{orders_claimed: 0}` is the
            // backend saying "nothing happened" — never render that as an event.
            if (!Number.isFinite(orders) || !Number.isFinite(points)) return;
            if (orders <= 0 || points <= 0) return;

            const uid = this.user && this.user.id ? this.user.id : null;
            if (!uid) return;

            const signature = `${uid}:${orders}:${points}`;
            if (this._retroAlreadySeen(signature)) return;

            sessionStorage.setItem(this.RETRO_STASH_KEY, JSON.stringify({
                v: 1,
                uid: uid,
                orders: Math.round(orders),
                points: Math.round(points),
                claimId: typeof retro.claim_id === 'string' ? retro.claim_id : null,
                signature: signature
            }));
        } catch (e) {
            // Storage can throw in private mode / when full. A missed banner is
            // a cosmetic loss; never let it break the login flow.
            DebugLog.warn('captureRetroClaim failed:', e.message);
        }
    },

    /**
     * Has this exact claim already been announced on this device?
     * Guards against a backend that re-sends the same block on later syncs.
     */
    _retroAlreadySeen(signature) {
        try {
            const raw = localStorage.getItem(this.RETRO_SEEN_KEY);
            if (!raw) return false;
            const seen = JSON.parse(raw);
            return !!seen && seen.signature === signature;
        } catch {
            return false;
        }
    },

    /** Record a claim as announced, so it is shown exactly once per device. */
    markRetroClaimSeen(signature) {
        try {
            localStorage.setItem(this.RETRO_SEEN_KEY, JSON.stringify({ v: 1, signature: signature }));
        } catch { /* non-critical */ }
    },

    /**
     * Read and CONSUME the stash. Delete-on-read, so two callers in the same page
     * load (the dashboard calls this both immediately and after its own sync)
     * cannot render the banner twice.
     * @returns {object|null}
     */
    takeRetroClaim() {
        try {
            const raw = sessionStorage.getItem(this.RETRO_STASH_KEY);
            if (!raw) return null;
            sessionStorage.removeItem(this.RETRO_STASH_KEY);

            const stash = JSON.parse(raw);
            if (!stash || stash.v !== 1) return null;
            // Shared-device guard: a stash belonging to a different user is
            // discarded rather than shown to whoever is signed in now.
            const uid = this.user && this.user.id ? this.user.id : null;
            if (!uid || stash.uid !== uid) return null;
            if (!(stash.orders > 0) || !(stash.points > 0)) return null;

            this.markRetroClaimSeen(stash.signature);
            return stash;
        } catch (e) {
            DebugLog.warn('takeRetroClaim failed:', e.message);
            return null;
        }
    },

    /**
     * POST /api/account/sync at most once per user per SYNC_TTL_MS (ERR-322).
     *
     * supabase-js emits SIGNED_IN on every page load with a stored session AND
     * on every tab refocus, and /account syncs again on load. The backend allows
     * 5 syncs per 15 min per IP, so a shopper with a few tabs open hit 429 within
     * minutes and every later sign-in event toasted "Account sync failed".
     *
     * The marker is written ONLY after an ok response, so a sync that never
     * succeeded (first sign-in killed by login-page navigation, a real outage)
     * is retried by the next caller. SIGNED_OUT clears it, so a real sign-in
     * always syncs — that call creates the profile, awards welcome points and
     * claims guest orders. A skip says so: `{ ok: true, skipped: true }`.
     */
    // ponytail: 12h TTL, so OAuth-metadata profile fill can lag 12h; drop TTL if that matters
    SYNC_TTL_MS: 12 * 60 * 60 * 1000,
    SYNC_MARKER_PREFIX: 'ic_account_synced:',
    _syncInFlight: null,

    async syncAccount() {
        const userId = this.user?.id;
        if (!userId || typeof API === 'undefined') return { ok: false, skipped: true, code: 'NO_USER' };
        const key = this.SYNC_MARKER_PREFIX + userId;
        const fresh = () => {
            try {
                const at = Number(localStorage.getItem(key));
                return !!at && Date.now() - at < this.SYNC_TTL_MS;
            } catch (e) { return false; /* storage blocked: sync every time, as before */ }
        };
        if (fresh()) return { ok: true, skipped: true };

        if (this._syncInFlight) return this._syncInFlight;
        // supabase-js broadcasts SIGNED_IN to EVERY open tab, so one sign-in
        // with N tabs open fired N syncs at once. The Web Locks API serialises
        // them across tabs; the marker re-check inside lets the losers skip.
        const run = async () => {
            if (fresh()) return { ok: true, skipped: true };
            const turnstileToken = await this.getTurnstileToken();
            const result = await API.accountSync(turnstileToken);
            // A converting guest's prior orders are claimed and their points
            // awarded DURING this call — stash it for the dashboard.
            this.captureRetroClaim(result);
            if (result && result.ok) {
                try { localStorage.setItem(key, String(Date.now())); } catch (e) { /* ignore */ }
            }
            return result;
        };
        const locks = typeof navigator !== 'undefined' && navigator.locks;
        this._syncInFlight = (locks ? locks.request('ic-account-sync', run) : run())
            .finally(() => { this._syncInFlight = null; });
        return this._syncInFlight;
    },

    _clearSyncMarkers() {
        try {
            for (let i = localStorage.length - 1; i >= 0; i--) {
                const k = localStorage.key(i);
                if (k && k.startsWith(this.SYNC_MARKER_PREFIX)) localStorage.removeItem(k);
            }
        } catch (e) { /* ignore */ }
    },

    /**
     * Get a Turnstile token for bot verification.
     * Dynamically loads the Turnstile script to avoid editing all HTML files.
     * Returns null if Turnstile is not configured or fails (non-blocking).
     */
    async getTurnstileToken() {
        const siteKey = typeof Config !== 'undefined' && Config.TURNSTILE_SITE_KEY;
        if (!siteKey) return null;

        // Dynamically load Turnstile script if not already present
        if (typeof turnstile === 'undefined') {
            await new Promise((resolve) => {
                const existing = document.querySelector('script[src*="challenges.cloudflare.com/turnstile"]');
                if (existing) { existing.addEventListener('load', resolve); return; }
                const s = document.createElement('script');
                s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
                s.onload = resolve;
                s.onerror = () => resolve(); // Don't block login if script fails
                document.head.appendChild(s);
            });
        }

        if (typeof turnstile === 'undefined') return null;

        // Create a hidden container for the invisible widget
        let container = document.getElementById('auth-turnstile');
        if (!container) {
            container = document.createElement('div');
            container.id = 'auth-turnstile';
            container.style.display = 'none';
            document.body.appendChild(container);
        }

        return new Promise((resolve) => {
            const timeout = setTimeout(() => resolve(null), 8000);
            const done = (val) => { clearTimeout(timeout); resolve(val); };
            // Remove any previous widget in this container
            turnstile.remove('#auth-turnstile');
            turnstile.render('#auth-turnstile', {
                sitekey: siteKey,
                action: 'account-sync',
                execution: 'execute',
                appearance: 'interaction-only',
                callback: (token) => done(token),
                'error-callback': () => done(null),
                'expired-callback': () => done(null)
            });
            turnstile.execute('#auth-turnstile');
        });
    },

    /**
     * Sign up with email and password
     * @param {string} email
     * @param {string} password
     * @param {object} [metadata] user_metadata (e.g. { full_name }), optional
     */
    async signUp(email, password, metadata) {
        if (!this.supabase) await this.ensureClient();
        if (!this.supabase) return { error: { message: 'Auth not initialized' } };

        const options = { emailRedirectTo: `${window.location.origin}/account/verify-email` };
        if (metadata && typeof metadata === 'object') options.data = metadata;
        const { data, error } = await this.supabase.auth.signUp({ email, password, options });

        return { data, error };
    },

    /**
     * Sign in with email and password
     * @param {string} email
     * @param {string} password
     */
    async signIn(email, password) {
        if (!this.supabase) await this.ensureClient();
        if (!this.supabase) return { error: { message: 'Auth not initialized' } };

        const { data, error } = await this.supabase.auth.signInWithPassword({
            email,
            password
        });

        return { data, error };
    },

    /**
     * Sign out
     */
    async signOut() {
        if (!this.supabase) await this.ensureClient();
        if (!this.supabase) return { error: { message: 'Auth not initialized' } };

        const { error } = await this.supabase.auth.signOut();

        // Clear local cart on sign out
        if (typeof Cart !== 'undefined') {
            Cart.clear();
        }
        try { localStorage.removeItem('cart_count'); } catch (e) { /* ignore */ }

        // Clear favourites in memory on sign out
        if (typeof Favourites !== 'undefined') {
            Favourites.onAuthStateChange(false);
        }

        // Clear any session-specific data (e.g., order data from payment flow).
        // NOTE (ERR-209): in session mode this also holds the auth token, so this
        // is now the ONLY place in the tree allowed to call sessionStorage.clear()
        // — anywhere else it would silently sign a non-remembered user out.
        // Pinned by tests/remember-me-session-scope-sep2026.test.js §4.
        try {
            sessionStorage.clear();
        } catch (e) { /* storage may be unavailable */ }

        // Total eviction. supabase's own removeItem already hits both stores via
        // the adapter; sweeping by predicate additionally catches chunked and
        // verifier keys.
        this._sweepAuthKeys();

        // Clear the flag rather than setting it to 'local': absent means
        // remembered, so a signed-out browser is indistinguishable from a fresh
        // one, and the next login writes the flag explicitly anyway. This also
        // keeps entry points that never see the checkbox — a reset-password or
        // verification link — on today's known-good behaviour.
        try { localStorage.removeItem(Auth.PERSIST_KEY); } catch (e) { /* ignore */ }

        // Called directly rather than relying only on the SIGNED_OUT event,
        // because the cookie's shape now depends on a flag we just deleted.
        // The event path calling it again is idempotent.
        this._clearAuthCookie();

        return { error };
    },

    /**
     * Update user password
     * @param {string} newPassword - The new password
     */
    async updatePassword(newPassword) {
        if (!this.supabase) await this.ensureClient();
        if (!this.supabase) return { ok: false, error: 'Auth not initialized' };

        try {
            const { data, error } = await this.supabase.auth.updateUser({
                password: newPassword
            });

            if (error) {
                return { ok: false, error: error.message };
            }

            return { ok: true, data };
        } catch (err) {
            return { ok: false, error: err.message };
        }
    },

    /**
     * Refresh the session
     */
    async refreshSession() {
        if (!this.supabase) await this.ensureClient();
        if (!this.supabase) return false;

        const { data: { session }, error } = await this.supabase.auth.refreshSession();
        if (error) {
            DebugLog.error('Session refresh failed:', error);
            return false;
        }

        this.session = session;
        this.user = session?.user ?? null;
        return true;
    },

    /**
     * Send password reset email via backend.
     * Backend always returns success to prevent email enumeration.
     * @param {string} email
     */
    async resetPassword(email) {
        try {
            const res = await fetch(`${Config.API_URL}/api/auth/request-password-reset`, {
            credentials: 'omit',
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ email })
            });

            if (res.status === 429) {
                return { error: { message: 'Too many requests. Please wait a minute before trying again.' } };
            }

            if (!res.ok) {
                let msg = 'Failed to send reset email. Please try again.';
                try {
                    const body = await res.json();
                    msg = body?.error?.message || body?.message || msg;
                } catch (_) { /* ignore */ }
                return { error: { message: msg } };
            }

            return { data: { ok: true } };
        } catch (err) {
            return { error: { message: 'Network error. Please check your connection and try again.' } };
        }
    },

    /**
     * Sign in with Google
     */
    async signInWithGoogle() {
        if (!this.supabase) await this.ensureClient();
        if (!this.supabase) return { error: { message: 'Auth not initialized' } };

        const { data, error } = await this.supabase.auth.signInWithOAuth({
            provider: 'google',
            options: {
                redirectTo: `${window.location.origin}/account`,
                queryParams: {
                    prompt: 'select_account'
                }
            }
        });

        return { data, error };
    },

    /**
     * Sign in with Microsoft (Azure / Entra ID)
     *
     * Supabase uses the `azure` provider slug for Microsoft Entra — NOT
     * `microsoft`. The Azure app registration is multi-tenant + personal
     * accounts, so both work/school (Microsoft 365 / Entra ID) and
     * consumer (@outlook.com / @hotmail.com) accounts can sign in.
     *
     * `scopes: 'email openid profile'` is the minimum that guarantees the
     * issued JWT carries an email claim, which the backend's
     * requireVerifiedEmail middleware depends on. Microsoft OAuth also
     * auto-populates email_confirmed_at, so verified-email gates pass.
     *
     * redirectTo points at /account — the SAME landing route the Google
     * button uses. The onAuthStateChange listener in init() is fully
     * provider-agnostic (it never branches on provider), so account sync,
     * favourites load, and UI refresh happen identically for both.
     */
    async signInWithMicrosoft() {
        if (!this.supabase) await this.ensureClient();
        if (!this.supabase) return { error: { message: 'Auth not initialized' } };

        const { data, error } = await this.supabase.auth.signInWithOAuth({
            provider: 'azure',
            options: {
                scopes: 'email openid profile',
                redirectTo: `${window.location.origin}/account`,
                queryParams: {
                    prompt: 'select_account'
                }
            }
        });

        return { data, error };
    },

    _setAuthCookie() {
        // Session mode omits max-age ENTIRELY, which makes this a session
        // cookie the browser drops at shutdown — the same lifetime as the
        // sessionStorage token it accompanies. Remembered mode is byte-for-byte
        // the pre-ERR-209 cookie.
        //
        // Its reader (middleware.js's /admin gate; rewards-nudge.js was the
        // other until it was retired in Sep 2026) tests only for
        // the presence of `__ink_auth=1`, and a session cookie is serialised
        // into the Cookie header identically to a persistent one for as long as
        // it exists — so the /admin edge gate is unaffected within a browsing
        // session, and correctly redirects to login after a restart.
        const base = '__ink_auth=1; path=/; SameSite=Strict';
        document.cookie = this._persistMode() === 'session' ? base : base + '; max-age=604800';
    },

    _clearAuthCookie() {
        document.cookie = '__ink_auth=; path=/; SameSite=Strict; max-age=0';
    },

    /**
     * Check if user is authenticated
     */
    isAuthenticated() {
        return !!this.session;
    },

    /**
     * Get current user
     */
    getUser() {
        return this.user;
    },

    /**
     * Add auth state change listener
     * @param {function} callback
     */
    onAuthStateChange(callback) {
        this.listeners.push(callback);
    },

    /**
     * Update UI based on auth state
     */
    updateUI() {
        const authLinks = document.querySelectorAll('.auth-link');
        const userMenus = document.querySelectorAll('.user-menu');
        const guestMenus = document.querySelectorAll('.guest-menu');
        const userNames = document.querySelectorAll('.user-name');

        if (this.isAuthenticated()) {
            // Show user menus, hide guest menus
            authLinks.forEach(el => el.style.display = 'none');
            guestMenus.forEach(el => el.style.display = 'none');
            userMenus.forEach(el => el.style.display = 'block');

            // Update user name displays
            if (this.user) {
                const displayName = this.user.user_metadata?.full_name ||
                    this.user.email?.split('@')[0] ||
                    'User';
                userNames.forEach(el => el.textContent = displayName);
            }
        } else {
            // Show guest menus, hide user menus
            authLinks.forEach(el => el.style.display = 'block');
            guestMenus.forEach(el => el.style.display = 'block');
            userMenus.forEach(el => el.style.display = 'none');
        }
    },

    /**
     * Require authentication - redirect if not logged in
     * @param {string} redirectUrl - URL to redirect after login
     */
    requireAuth(redirectUrl = null) {
        if (!this.isAuthenticated()) {
            window.location.href = this.loginUrl(redirectUrl);
            return false;
        }
        return true;
    },

    /**
     * The sign-in URL that brings the shopper back to `back` — by default the
     * page they are on, WITH its query (patches 0017 + 0028, ERR-408):
     * `/account/orders?x=1` and `/account/order-detail?id=…` used to come back
     * without the query, so order detail lost which order it was showing.
     * Same-origin only: an absolute URL keeps just its path + query, and the
     * login page runs the result through Security.safeRedirect again.
     * ONE builder for every "you must sign in to see this page" redirect.
     */
    loginUrl(back = null, extra = '') {
        let path = back || (window.location.pathname + (window.location.search || ''));
        if (!String(path).startsWith('/') || String(path).startsWith('//')) {
            try { const u = new URL(path, window.location.origin); path = u.pathname + u.search; } catch (_) { path = '/account'; }
        }
        return `/account/login?redirect=${encodeURIComponent(path)}${extra}`;
    },

    /**
     * Require verified email — redirects unverified users to verify-email page.
     * Returns true if verified (or not applicable), false if redirecting.
     */
    async requireVerifiedEmail() {
        // Guest browsing is fine
        if (!this.isAuthenticated()) return true;

        // OAuth users (e.g. Google) have inherently verified emails
        const provider = this.user?.app_metadata?.provider;
        if (provider && provider !== 'email') return true;

        // Fast path: check Supabase session field
        if (this.user?.email_confirmed_at) return true;

        // Fallback: check via backend API
        try {
            const response = await API.getVerificationStatus();
            if (response.ok && response.data && response.data.email_verified) {
                return true;
            }
        } catch (error) {
            // Fail closed — treat errors as unverified
        }

        // Unverified — redirect
        window.location.href = '/account/verify-email';
        return false;
    },

    /**
     * Check if email is verified and show banner if not
     */
    async checkEmailVerification() {
        if (!this.isAuthenticated()) return;

        try {
            const response = await API.getVerificationStatus();
            if (response.ok && response.data) {
                const isVerified = response.data.email_verified;
                if (!isVerified) {
                    this.showVerificationBanner();
                }
                return isVerified;
            }
        } catch (error) {
            // Could not check verification status
        }
        return false; // Deny by default if verification check fails
    },

    /**
     * Show email verification banner
     */
    showVerificationBanner() {
        // Don't show if already showing
        if (document.getElementById('verification-banner')) return;

        const banner = document.createElement('div');
        banner.id = 'verification-banner';
        banner.className = 'verification-banner';
        banner.innerHTML = `
            <div class="verification-banner__content">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <circle cx="12" cy="12" r="10"/>
                    <line x1="12" y1="8" x2="12" y2="12"/>
                    <line x1="12" y1="16" x2="12.01" y2="16"/>
                </svg>
                <span>Please verify your email address to place orders.</span>
                <button type="button" class="verification-banner__btn" id="resend-verification-btn">
                    Resend Email
                </button>
                <button type="button" class="verification-banner__close" aria-label="Dismiss">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <line x1="18" y1="6" x2="6" y2="18"/>
                        <line x1="6" y1="6" x2="18" y2="18"/>
                    </svg>
                </button>
            </div>
        `;

        // Insert at the top of the page
        document.body.insertBefore(banner, document.body.firstChild);

        // Handle resend button
        document.getElementById('resend-verification-btn').addEventListener('click', async (e) => {
            const btn = e.target;
            btn.disabled = true;
            btn.textContent = 'Sending...';

            try {
                const response = await API.resendVerificationEmail();
                if (response.ok) {
                    btn.textContent = 'Email Sent!';
                    setTimeout(() => {
                        btn.textContent = 'Resend Email';
                        btn.disabled = false;
                    }, 3000);
                } else {
                    btn.textContent = 'Failed - Try Again';
                    btn.disabled = false;
                }
            } catch (error) {
                btn.textContent = 'Failed - Try Again';
                btn.disabled = false;
            }
        });

        // Handle close button
        banner.querySelector('.verification-banner__close').addEventListener('click', () => {
            banner.remove();
        });
    }
};

// Create ready promise eagerly so consumers can await it before init() runs
Auth.readyPromise = new Promise(resolve => { Auth._resolveReady = resolve; });

// Initialize auth when DOM is ready
document.addEventListener('DOMContentLoaded', () => {
    Auth.init();
});

// Make Auth available globally
window.Auth = Auth;

// Node-only export so tests can exercise the persistence adapter directly
// (matches the guarded export in utils.js). No effect in the browser.
if (typeof module !== 'undefined' && module.exports) module.exports = { Auth };
