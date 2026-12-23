import React, { useState, useEffect, useMemo } from 'react';
import {
    SafeAreaView, ScrollView, View, Text, TextInput,
    TouchableOpacity, StyleSheet, Alert, ActivityIndicator, Image, Modal, Platform, useWindowDimensions,
} from 'react-native';
import { useApp } from '../contexts/AppContext';
import { Colors } from '../theme/colors';
import { Radius, Shadow, Spacing } from '../theme/tokens';
import Icon from '../components/ui/Icon';
import { t, LANGUAGES, Language } from '../utils/i18n';
import { DEMO_BUSINESSES } from '../utils/demoData';
import { trackUserLoggedIn, identifyUser } from '../utils/analytics';
import { supabase, createEphemeralAuthClient } from '../utils/supabase';
import { savePin, saveProfile, generateAuthSecret, saveAuthSecret, loadAuthSecret, loadProfile, localProfileMatchesEmail, syncFieldEncryptionKey, registerLocalAccount, usernameToLoginEmail, loginIdentifierToEmail, isUsernameAccountEmail, accountDisplayName, enableBiometricLogin, disableBiometricLogin, isBiometricLoginEnabled, tryBiometricPin, shouldOfferBiometricLogin, markBiometricLoginPromptShown } from '../utils/storage';
import { verifyBackupPassword, setBackupPassword } from '../utils/backupPassword';
import { pushWebAlert } from '../components/AlertHost';
import { Industry, BusinessSettings } from '../types';
import { buildQuickCheckSeedTransactions } from '../utils/quickHealthCheck';

const CURRENCIES = [
    { label: 'USD ($)',    value: '$',   code: 'USD' },
    { label: 'GBP (£)',   value: '£',   code: 'GBP' },
    { label: 'EUR (€)',   value: '€',   code: 'EUR' },
    { label: 'NGN (₦)',   value: '₦',   code: 'NGN' },
    { label: 'ZAR (R)',   value: 'R',   code: 'ZAR' },
    { label: 'KES (KSh)', value: 'KSh', code: 'KES' },
    { label: 'GHS (₵)',   value: '₵',   code: 'GHS' },
    { label: 'EGP (E£)',  value: 'E£',  code: 'EGP' },
    { label: 'AED (د.إ)', value: 'AED', code: 'AED' },
    { label: 'INR (₹)',   value: '₹',   code: 'INR' },
    { label: 'CNY (¥)',   value: '¥',   code: 'CNY' },
    { label: 'CAD (C$)',  value: 'C$',  code: 'CAD' },
    { label: 'AUD (A$)',  value: 'A$',  code: 'AUD' },
];

const INDUSTRIES: { label: string; value: Industry; hint: string }[] = [
    { label: '🏬 Retail / Wholesale', value: 'retail', hint: 'Shops, boutiques, distributors, pharmacies, fresh produce — stock velocity, expiry tracking for perishable stock, and inventory-backed lending tools (shared with any business that carries stock)' },
    { label: '🍽️ Food Service', value: 'food-service', hint: 'Restaurants, catering, food stalls — recipe & food cost tools' },
    { label: '🏭 Manufacturing', value: 'manufacturing', hint: 'Makers, assemblers, processors, building & construction contractors — production & unit cost tools (materials + labour + overhead, per project or per unit)' },
    { label: '💼 Professional Services', value: 'professional-services', hint: 'Consultants, agencies, law firms — project & retainer profitability' },
    { label: '🏢 General / Other', value: 'general', hint: 'Anything else' },
];

// Drives whether Inventory (and Inventory-only surfaces in Reports/
// Forecast) shows up at all -- see FooterNav.tsx. 'both' is the safe
// default for the two answers below that don't rule out ever carrying
// stock; only 'service' actually hides anything.
const BUSINESS_TYPES: { label: string; value: BusinessSettings['businessType']; hint: string }[] = [
    { label: 'I sell physical products', value: 'product', hint: 'Retail, food, manufacturing — anything with stock to track' },
    { label: 'I sell a service, no stock', value: 'service', hint: 'Consulting, transport & logistics, cleaning, salons — hides Inventory since there\'s nothing to track there' },
    { label: 'Both', value: 'both', hint: 'A mix, or not sure yet' },
];

// A device's PIN is purely local -- it only ever unlocks the app on that
// one device, never sent anywhere as a real credential (see login()'s own
// comment in OptimizedContexts.tsx) -- so there's nothing to gain from
// making the user invent one from scratch every time a new device gets set
// up. Pre-filling this suggestion removes that one extra "what do I want my
// PIN to be" decision; the field stays editable for anyone who'd rather
// pick something memorable.
function generateRandomPin(): string {
    return String(Math.floor(100000 + Math.random() * 900000));
}

function detectLocaleCurrency(): string {
    try {
        if (typeof Intl !== 'undefined') {
            const locale = Intl.DateTimeFormat().resolvedOptions().locale ?? '';
            const region = locale.split('-')[1]?.toUpperCase();
            const map: Record<string, string> = {
                ZA: 'R', NG: '₦', KE: 'KSh', GH: '₵', EG: 'E£',
                GB: '£', DE: '€', FR: '€', AE: 'AED', IN: '₹',
                CN: '¥', CA: 'C$', AU: 'A$',
            };
            if (region && map[region]) return map[region];
        }
    } catch {}
    return '$';
}

// Same region map as detectLocaleCurrency, in ISO codes rather than
// symbols -- kept as a sibling function (not a derived lookup) so the two
// can't drift silently out of sync with each other's region list.
function detectLocaleCurrencyCode(): string {
    try {
        if (typeof Intl !== 'undefined') {
            const locale = Intl.DateTimeFormat().resolvedOptions().locale ?? '';
            const region = locale.split('-')[1]?.toUpperCase();
            const map: Record<string, string> = {
                ZA: 'ZAR', NG: 'NGN', KE: 'KES', GH: 'GHS', EG: 'EGP',
                GB: 'GBP', DE: 'EUR', FR: 'EUR', AE: 'AED', IN: 'INR',
                CN: 'CNY', CA: 'CAD', AU: 'AUD',
            };
            if (region && map[region]) return map[region];
        }
    } catch {}
    return 'USD';
}

// The Backup Password field (optional, Create Account step 1) is the one
// real password in this screen -- the 6-digit PIN is a fixed-format local
// unlock, not a password, so "strength" has no meaning for it. This is a
// nicety on top of the existing length>=8 validation in handleSetup, never
// a replacement for it -- it's already paired with an emailed one-time
// code at sign-in (see handlePasswordLoginSubmit/OtpSubmit), so it's
// already a second factor rather than a lone credential.
function assessPasswordStrength(pw: string): { label: string; color: string; score: 1 | 2 | 3 } {
    if (!pw || pw.length < 8) return { label: 'Weak', color: Colors.danger, score: 1 };
    let variety = 0;
    if (/[a-z]/.test(pw)) variety++;
    if (/[A-Z]/.test(pw)) variety++;
    if (/[0-9]/.test(pw)) variety++;
    if (/[^a-zA-Z0-9]/.test(pw)) variety++;
    if (pw.length >= 15 || (pw.length >= 12 && variety >= 3)) return { label: 'Strong', color: Colors.income, score: 3 };
    if (pw.length >= 10 || variety >= 2) return { label: 'Fair', color: Colors.warning, score: 2 };
    return { label: 'Weak', color: Colors.danger, score: 1 };
}

type Mode = 'owner-setup' | 'owner-login' | 'join-team' | 'join-lender' | 'reset-pin' | 'demo-pick' | 'recover' | 'password-login';
type LoginMethod = 'pin' | 'email';

export default function LoginScreen() {
    const { isFirstLaunch, setupAccount, login, joinTeam, requestJoinRecoveryOtp, completeJoinWithOtp, joinAsLender, enterDemo, enterGuest, isDemoMode, transactions, assets, loans, inventory, invoices, settings, language, setLanguage, updateSettings, resetApp, isLockedOut, lockoutUntil, recoverAccount, navParams, recordConsent, navigate, localAccounts, switchAccount, refreshLocalAccounts } = useApp();
    // The split-screen setup layout only applies on wide web viewports --
    // narrow/native rendering is untouched, so the primary mobile
    // experience carries zero risk from this. 900px comfortably fits the
    // two-column layout without cramping the brand panel.
    const { width: windowWidth } = useWindowDimensions();
    const isWideWebSetup = Platform.OS === 'web' && windowWidth >= 900;
    // Modal renders via a portal on web, outside App.tsx's width constraint --
    // see FooterNav.tsx for the reference fix. Applied to the currency picker
    // sheet so it doesn't stretch full-bleed on desktop.
    const constrainSheetWidth = Platform.OS === 'web' && windowWidth >= 720;
    // LandingScreen's Login/Sign Up/Try Demo/Join as Lender buttons pass an
    // explicit starting mode via navParams so each button opens the form it
    // promised, rather than this screen guessing from isFirstLaunch (which
    // reflects "does this device have a saved profile," not what the
    // visitor just clicked).
    const initialMode: Mode = (navParams?.mode as Mode | undefined) ?? (isFirstLaunch ? 'owner-setup' : 'owner-login');
    const [mode, setMode] = useState<Mode>(initialMode);
    // Set only when this screen was opened via the Landing page's Quick
    // Health Check "Get My Full Health Score" button -- see LandingScreen's
    // goSignup. Read once here so both the setup form's carryover note and
    // handleSetup's guestData below stay in sync off the one value.
    const quickCheckSeed = navParams?.quickCheckSeed as
        { lastMonthRevenue: number; monthlyExpenses: number; cashInBank: number } | undefined;
    const [timeRemaining, setTimeRemaining] = useState<number | null>(null);
    const [loginMethod, setLoginMethod] = useState<LoginMethod>('pin');

    useEffect(() => {
        // Skip when an explicit mode was requested (LandingScreen's
        // Login/Sign Up/Try Demo/Join as Lender buttons) -- this effect
        // existed to keep `mode` in sync with isFirstLaunch for the
        // no-params entry path, but it ran unconditionally on every mount
        // and silently clobbered any explicitly-requested mode back to
        // owner-setup/owner-login a moment after render, which is why
        // e.g. "Try Demo" and "Join as Lender" from the landing page
        // always landed on the Create Account form instead.
        if (navParams?.mode) return;
        setMode(isFirstLaunch ? 'owner-setup' : 'owner-login');
    }, [isFirstLaunch, navParams]);

    // On web: detect a Supabase recovery/magic-link callback via the URL
    // hash's classic implicit-flow shape (#access_token=...&type=...).
    // The tokens are captured into recoveryTokens (state, above) rather
    // than left for handleWebResetComplete/handleDeviceVerifyComplete to
    // re-read window.location.hash later -- replaceState below clears the
    // hash immediately, long before the user finishes typing a new PIN and
    // submits. The main `supabase` client deliberately does NOT auto-adopt
    // this token itself (detectSessionInUrl is off -- see utils/supabase.ts
    // for why); the reset/verify handlers exchange it for a session on an
    // isolated client instead, so landing on this link can never silently
    // swap which account this browser's shared session is signed in as.
    useEffect(() => {
        if (Platform.OS !== 'web') return;
        const hash = window.location.hash;
        const params = new URLSearchParams(hash.replace('#', '?'));
        const type = params.get('type');
        const accessToken = params.get('access_token');
        const refreshToken = params.get('refresh_token');
        if ((type === 'recovery' || type === 'signup') && accessToken && refreshToken) {
            setRecoveryTokens({ accessToken, refreshToken });
            setMode('reset-pin');
            setResetStep('complete-web');
            window.history.replaceState(null, '', window.location.pathname);
        }
        // A magic-link landing (device verification, not a PIN reset) has no
        // distinct auth event the way PASSWORD_RECOVERY does -- signInWithOtp
        // just fires a plain SIGNED_IN, which is too generic to key off
        // (ordinary password logins fire it too). This hash check is the
        // only reliable signal, same best-effort caveat as the recovery
        // check above.
        if (type === 'magiclink' && accessToken && refreshToken) {
            setRecoveryTokens({ accessToken, refreshToken });
            setResetIntent('verify-device');
            setMode('reset-pin');
            setResetNewPin(generateRandomPin());
            setResetStep('confirm-device');
            window.history.replaceState(null, '', window.location.pathname);
        }
    }, []);

    // Update lockout timer
    useEffect(() => {
        if (!isLockedOut || !lockoutUntil) {
            setTimeRemaining(null);
            return;
        }
        const updateTimer = () => {
            const now = Date.now();
            const remaining = Math.max(0, lockoutUntil - now);
            if (remaining === 0) {
                setTimeRemaining(null);
            } else {
                setTimeRemaining(Math.ceil(remaining / 1000));
            }
        };
        updateTimer();
        const interval = setInterval(updateTimer, 1000);
        return () => clearInterval(interval);
    }, [isLockedOut, lockoutUntil]);

    const [currencyModalOpen, setCurrencyModalOpen] = useState(false);

    // Owner setup
    const [email, setEmail]         = useState('');
    // Lets a trader with no email address sign up on a username instead --
    // see usernameToLoginEmail (storage.ts) for how this becomes a real,
    // synthetic email under the hood so it still works with Supabase's
    // email/password auth. Mutually exclusive with the email field above;
    // only one of the two is validated/used depending on this flag.
    const [useUsername, setUseUsername] = useState(false);
    const [username, setUsername]   = useState('');
    const [phone, setPhone]         = useState('');
    const [business, setBusiness]   = useState('');
    const [pin, setPin]             = useState('');
    const [confirmPin, setConfirm]  = useState('');
    const [currency, setCurrency]   = useState(detectLocaleCurrency);
    const [currencyCode, setCurrencyCode] = useState(detectLocaleCurrencyCode);
    // Pre-filled from the guest session's own industry when converting
    // from Guest Mode, not a hardcoded 'general' -- unlike currency
    // (correctly locale-detected below, since the demo business's country
    // has nothing to do with a real guest's actual location), a guest
    // typically picked a demo close to their own real business on
    // purpose, and industry has no independent "fresh" signal the way
    // locale does. Without this, converting silently discarded whatever
    // real industry the guest session had -- e.g. exploring the Food
    // Service demo, then signing up with industry reset to General unless
    // the owner happened to notice and re-pick it here. Still fully
    // editable via the picker below either way.
    const [industry, setIndustry]   = useState<Industry>(() => (isDemoMode && settings.industry) ? settings.industry : 'general');
    // Was ONLY ever reachable post-signup via Settings -- no signup path
    // (fresh or Guest Mode conversion) asked this at all, so every new
    // real account defaulted to 'both' regardless of what kind of
    // business it actually is. That silently hid the service-only
    // customization (FooterNav/Reports/Forecast dropping Inventory-only
    // surfaces, see FooterNav.tsx) from exactly the businesses it exists
    // for -- a transport/logistics company, a consultancy, a cleaning
    // service -- unless the owner happened to discover Business Type
    // buried in Settings later. Same guest-session prefill reasoning as
    // industry above.
    const [businessType, setBusinessType] = useState<BusinessSettings['businessType']>(() => (isDemoMode && settings.businessType) ? settings.businessType : 'both');
    const [setupLang, setSetupLang] = useState<Language>(language);
    const [submitting, setSubmitting] = useState(false);
    const [agreedToTerms, setAgreedToTerms] = useState(false);
    // Optional -- asked here, at signup, rather than only in Settings,
    // since that's the one moment every user sees regardless of whether
    // they'd ever think to go looking for it later. Skippable: forcing a
    // second password to invent on every signup is its own cost, and this
    // fixes "stuck on a new device with no way in" either way once set,
    // whenever the user gets around to it.
    const [setupBackupPassword, setSetupBackupPassword] = useState('');
    const [setupBackupPasswordConfirm, setSetupBackupPasswordConfirm] = useState('');
    // Two steps: account & security (email/username, phone, PIN, optional
    // backup password), then the business profile (name, currency,
    // industry, size) -- see the Phase redesign brief this screen is being
    // brought in line with. Same fields, same handleSetup/validation, just
    // not all asked on one long page.
    const [setupStep, setSetupStep] = useState<1 | 2>(1);
    // Reveal toggles for the fields this redesign adds a show/hide eye icon
    // to -- purely a display concern, never touches secureTextEntry's
    // underlying value.
    const [showPin, setShowPin] = useState(false);
    const [showConfirmPin, setShowConfirmPin] = useState(false);
    const [showBackupPassword, setShowBackupPassword] = useState(false);
    const [showBackupPasswordConfirm, setShowBackupPasswordConfirm] = useState(false);
    const backupPasswordStrength = useMemo(() => assessPasswordStrength(setupBackupPassword), [setupBackupPassword]);
    useEffect(() => { if (mode === 'owner-setup') setSetupStep(1); }, [mode]);
    // Without this, advancing from Step 1 (often scrolled down to reach the
    // PIN fields) to Step 2 leaves the ScrollView at that same scroll
    // offset, landing the owner mid-way down Step 2's fields instead of at
    // its first one.
    const setupScrollRef = React.useRef<ScrollView>(null);
    useEffect(() => { setupScrollRef.current?.scrollTo({ y: 0, animated: false }); }, [setupStep]);

    // Owner return
    const [returnPin, setReturnPin] = useState('');
    const [emailLoginEmail, setEmailLoginEmail] = useState('');
    const [emailLoginPin, setEmailLoginPin] = useState('');
    const [showReturnPin, setShowReturnPin] = useState(false);
    const [showEmailLoginPin, setShowEmailLoginPin] = useState(false);

    // Face ID / fingerprint sign-in -- see storage.ts's enableBiometricLogin
    // for the full mechanism. Checked once on mount, not re-checked on
    // every render, since enabling/disabling it only ever happens via an
    // explicit action elsewhere on this same screen.
    const [biometricEnabled, setBiometricEnabled] = useState(false);
    useEffect(() => {
        if (Platform.OS === 'web') return;
        isBiometricLoginEnabled().then(setBiometricEnabled).catch(() => {});
    }, []);

    // Switch Account — which of this device's other known accounts (if any)
    // is currently being switched to, and its inline PIN prompt. See
    // localAccounts/switchAccount (OptimizedContexts.tsx) for why this
    // exists: the PIN-unlock screen only ever showed whichever ONE account
    // was last active on this device, so a second account sharing the same
    // browser had no way in without evicting the first.
    const [activeAccountEmail, setActiveAccountEmail] = useState<string | null>(null);
    const [switchTarget, setSwitchTarget] = useState<string | null>(null);
    const [switchPin, setSwitchPin] = useState('');
    const [switchSubmitting, setSwitchSubmitting] = useState(false);

    useEffect(() => {
        loadProfile().then(p => setActiveAccountEmail(p?.email ?? null)).catch(() => {});
    }, [localAccounts]);

    const otherLocalAccounts = localAccounts.filter(a => a.email.toLowerCase() !== (activeAccountEmail ?? '').toLowerCase());

    const handleSwitchAccount = async (targetEmail: string) => {
        if (!/^\d{6}$/.test(switchPin)) { showAlert(t(language, 'error'), 'Please enter your 6-digit PIN.'); return; }
        setSwitchSubmitting(true);
        try {
            const result = await switchAccount(targetEmail, switchPin);
            if (result === 'ok') {
                setSwitchTarget(null); setSwitchPin('');
                identifyUser(targetEmail);
                trackUserLoggedIn('switch-account');
            } else if (result === 'wrong-pin') {
                showAlert(t(language, 'error'), 'Incorrect PIN for that account. Please try again.');
                setSwitchPin('');
            } else {
                showAlert(t(language, 'error'), 'That account is no longer available on this device.');
                setSwitchTarget(null); setSwitchPin('');
            }
        } finally {
            setSwitchSubmitting(false);
        }
    };

    // Join team
    const [joinEmail, setJoinEmail]     = useState('');
    const [joinPin, setJoinPin]         = useState('');
    const [joinConfirm, setJoinConfirm] = useState('');
    const [inviteCode, setInviteCode]   = useState('');
    const [joiningTeam, setJoiningTeam] = useState(false);
    // Set when joinTeam signals JOIN_ACCOUNT_RECOVERY_NEEDED -- an earlier
    // join attempt already created the Supabase Auth account but never
    // finished claiming the invite, so this device's password guess can
    // never match. Switches the form into an OTP step instead of a
    // dead-end "invalid login credentials" alert.
    const [joinNeedsRecovery, setJoinNeedsRecovery] = useState(false);
    const [joinOtp, setJoinOtp]         = useState('');
    const [joinOtpSending, setJoinOtpSending] = useState(false);
    const [joinOtpSubmitting, setJoinOtpSubmitting] = useState(false);

    // Join as lender (lender-side onboarding — see lenderAuth.ts / joinAsLender)
    const [lenderEmail, setLenderEmail]     = useState('');
    const [lenderPin, setLenderPin]         = useState('');
    const [lenderConfirm, setLenderConfirm] = useState('');
    const [lenderInviteCode, setLenderInviteCode] = useState('');
    const [joiningLender, setJoiningLender] = useState(false);

    // Reset PIN
    const [resetEmail, setResetEmail]         = useState('');
    const [resetNewPin, setResetNewPin]       = useState('');
    const [resetConfirmPin, setResetConfirmPin] = useState('');
    const [resetOtp, setResetOtp]             = useState('');
    // Read from navParams so a recovery link detected at the top level
    // (AuthProvider, see the matching comment there) can land directly on
    // the "set a new PIN" step instead of the request-email step.
    const [resetStep, setResetStep]           = useState<'request' | 'verify' | 'complete-web' | 'confirm-device'>((navParams?.resetStep as any) ?? 'request');
    const [resetSubmitting, setResetSubmitting] = useState(false);
    // Distinguishes "I forgot my PIN" (resetPasswordForEmail — rotates this
    // account's real Supabase credential, correctly invalidating any other
    // device's stored secret) from "this is a new device" (signInWithOtp —
    // a magic link that authenticates without touching the shared
    // credential at all). Conflating these used to mean verifying a second
    // device silently broke sign-in on the first one, since Supabase only
    // has one password per account and every PIN-unlock re-derives a
    // session from whichever device's secret is currently set. See
    // handleResetRequest and the 'confirm-device' step below.
    const [resetIntent, setResetIntent]       = useState<'forgot-pin' | 'verify-device'>((navParams?.resetIntent as any) ?? 'forgot-pin');
    // Captured from the recovery/magic-link URL hash the moment it's seen
    // (see the hash-detection effect below) -- the hash gets cleared via
    // history.replaceState right after, well before the user finishes
    // typing a new PIN and submits, so handleWebResetComplete/
    // handleDeviceVerifyComplete can't just re-read window.location.hash
    // themselves. These are exchanged for a session on a throwaway client
    // (see createEphemeralAuthClient's comment) rather than the shared one.
    const [recoveryTokens, setRecoveryTokens] = useState<{ accessToken: string; refreshToken: string } | null>(null);

    // Backup-password sign-in (Settings > Backup Password) -- an
    // alternative to the email-link "Verify This Device" flow for a device
    // that's never seen this account before. Password alone isn't enough
    // here (this is the one login path reachable with no session and no
    // device of its own vouching for it), so a correct password unlocks a
    // typed 6-digit email code as the second factor, entered right here in
    // this same tab -- a clicked link has a real, live failure mode this
    // avoids: a magic link only works once, so if it's read (and clicked)
    // from a different browser/window than the one waiting for it -- which
    // is common, since mail is often checked in whatever browser/app is
    // already open -- the waiting tab never unblocks and the link is now
    // spent. A code sidesteps that entirely: whichever tab has it open,
    // typing it there is what verifies it.
    const [pwLoginStep, setPwLoginStep]           = useState<'password' | 'otp'>('password');
    const [pwLoginEmail, setPwLoginEmail]         = useState('');
    const [pwLoginPassword, setPwLoginPassword]   = useState('');
    const [pwLoginOtp, setPwLoginOtp]             = useState('');
    const [pwLoginSubmitting, setPwLoginSubmitting] = useState(false);

    // Alert.alert doesn't render on Expo web — every call site in this screen
    // used it unguarded, so PIN/email validation errors and reset/join-team
    // outcomes silently no-opped on web with zero visible feedback.
    //
    // The web branch used to fall back to window.confirm/window.alert, which
    // webAlert.ts's own showAlert deliberately avoids (see its header
    // comment): those browser dialogs can only ever show generic "OK"/
    // "Cancel" text, never a button's real label ("Verify Email", "Try
    // Again"), and are silently suppressed entirely in a standalone
    // (home-screen-installed) PWA on iOS and several in-app webview
    // wrappers -- a real user hit exactly the mislabeled-button version of
    // this on their phone (generic "Cancel"/"OK" instead of "Try Again"/
    // "Verify Email" on the new-device sign-in prompt). Routing through the
    // same AlertHost modal every other screen's showAlert/confirmAction
    // already uses fixes both: real button text, and a dialog that can't be
    // silently eaten by the host.
    const showAlert = (
        title: string,
        message: string,
        buttons?: { text: string; onPress?: () => void; style?: 'default' | 'cancel' | 'destructive' }[],
    ) => {
        if (Platform.OS === 'web') {
            pushWebAlert({ title, message, buttons: buttons ?? [{ text: t(language, 'okBtn') }] });
            return;
        }
        Alert.alert(title, message, buttons);
    };

    // Gates "Continue" from Step 1 (account & security) to Step 2 (business
    // profile) -- the exact same checks handleSetup already runs on these
    // same fields, just run earlier so a mistake here is caught before the
    // owner has typed their whole business profile, not after.
    const validateStep1 = (): boolean => {
        if (useUsername) {
            if (!/^[a-zA-Z0-9_]{3,20}$/.test(username.trim())) {
                showAlert(t(setupLang, 'error'), 'Username must be 3-20 characters: letters, numbers, and underscores only.'); return false;
            }
        } else if (!email.trim()) {
            showAlert(t(setupLang, 'missingFields'), t(setupLang, 'email')); return false;
        } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
            showAlert(t(setupLang, 'error'), 'Please enter a valid email address.'); return false;
        }
        if (!/^\d{6}$/.test(pin)) { showAlert(t(setupLang, 'error'), t(setupLang, 'invalidPin')); return false; }
        if (pin !== confirmPin)   { showAlert(t(setupLang, 'error'), t(setupLang, 'pinMismatch')); return false; }
        if (setupBackupPassword) {
            if (setupBackupPassword.length < 8) { showAlert(t(setupLang, 'error'), 'Backup password must be at least 8 characters (or leave both boxes empty to skip it).'); return false; }
            if (setupBackupPassword !== setupBackupPasswordConfirm) { showAlert(t(setupLang, 'error'), 'Backup passwords do not match.'); return false; }
        }
        return true;
    };

    const handleSetup = async () => {
        if (submitting) return;
        if (useUsername) {
            if (!/^[a-zA-Z0-9_]{3,20}$/.test(username.trim())) {
                showAlert(t(setupLang, 'error'), 'Username must be 3-20 characters: letters, numbers, and underscores only.'); return;
            }
        } else if (!email.trim()) {
            showAlert(t(setupLang, 'missingFields'), t(setupLang, 'email') + ' & ' + t(setupLang, 'businessName')); return;
        } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
            // Without this, a typo'd email (no "@", no dot, a pasted phone
            // number) passes this form, gets rejected by Supabase further
            // down, and setupAccount's own "never block local account
            // creation" contract silently swallows that rejection -- the
            // owner ends up looking fully signed up with a local-only
            // account that can never sync, recover a forgotten PIN by
            // email, or use any other server-dependent feature, with
            // nothing ever telling them why. Catching the obvious case here
            // is cheaper than detecting it after the fact.
            showAlert(t(setupLang, 'error'), 'Please enter a valid email address.'); return;
        }
        if (!business.trim()) {
            showAlert(t(setupLang, 'missingFields'), t(setupLang, 'email') + ' & ' + t(setupLang, 'businessName')); return;
        }
        if (!/^\d{6}$/.test(pin)) { showAlert(t(setupLang, 'error'), t(setupLang, 'invalidPin')); return; }
        if (pin !== confirmPin)   { showAlert(t(setupLang, 'error'), t(setupLang, 'pinMismatch')); return; }
        if (!agreedToTerms) { showAlert(t(setupLang, 'error'), 'Please agree to the Privacy Policy to continue.'); return; }
        // Only validated if they actually typed one -- this field is
        // optional, an empty box must never block signup.
        if (setupBackupPassword) {
            if (setupBackupPassword.length < 8) { showAlert(t(setupLang, 'error'), 'Backup password must be at least 8 characters (or leave both boxes empty to skip it).'); return; }
            if (setupBackupPassword !== setupBackupPasswordConfirm) { showAlert(t(setupLang, 'error'), 'Backup passwords do not match.'); return; }
        }
        setSubmitting(true);
        // The one and only place a username gets turned into the synthetic
        // email Supabase Auth actually stores -- see usernameToLoginEmail's
        // comment (storage.ts) for why this exists instead of a second auth
        // system. Everything downstream of this point (setupAccount, error
        // handling, the "already registered" redirect) works off this value
        // exactly as it would for a real email signup.
        const effectiveEmail = useUsername ? usernameToLoginEmail(username) : email.trim();
        try {
            setLanguage(setupLang);
            // Converting from Guest Mode: capture whatever's currently in
            // memory (uploaded/entered while browsing as a guest) so
            // setupAccount can carry it into the new account instead of
            // losing it to its own anti-leak cache clear -- see that
            // function's guestData handling. Also carry forward the guest
            // session's own settings (e.g. currency they were already
            // using) rather than only the form's fresh currency/industry
            // picks, which take priority via the spread order below.
            // Arriving straight from the Landing page's Quick Health Check
            // (never having been in guest/demo mode at all) carries its own
            // seed the same way -- see LandingScreen's goSignup and
            // buildQuickCheckSeedTransactions for why this needs more than
            // just the two typed numbers to reproduce the cash figure too.
            const guestData = isDemoMode
                ? { transactions, assets, loans, inventory, invoices, source: 'guest' as const }
                : quickCheckSeed
                ? { transactions: buildQuickCheckSeedTransactions(quickCheckSeed), source: 'quick-health-check' as const }
                : undefined;
            // Passed through setupAccount (not just updateSettings afterward) so
            // it's persisted before the post-signup settings-hydrate effect
            // resets/reloads settings — otherwise the chosen currency/industry can
            // be silently overwritten back to defaults by that reset.
            await setupAccount(
                effectiveEmail, business.trim(), pin, false, phone.trim(),
                isDemoMode ? { ...settings, currency, currencyCode, industry, businessType } : { currency, currencyCode, industry, businessType },
                guestData,
            );
            updateSettings({ currency, currencyCode, industry, businessType });
            // Fire-and-forget: recording consent must never block a
            // signup that already succeeded — see recordConsent's own
            // no-op-on-failure contract in storage.ts.
            recordConsent('privacy_policy', 'draft-v1');
            // Also fire-and-forget -- setupAccount above already
            // established the real session this needs (it signs in right
            // after signUp), so this can run now instead of sending the
            // user to Settings afterward. A failure here must not undo an
            // account creation that already succeeded; it's still there to
            // set from Settings any time.
            if (setupBackupPassword) setBackupPassword(setupBackupPassword).catch(() => {});
        } catch (e: any) {
            const msg: string = e?.message ?? '';
            if (msg.toLowerCase().includes('already registered') || msg.toLowerCase().includes('already been registered') || msg.toLowerCase().includes('user already exists') || msg.toLowerCase().includes('email address is already')) {
                const already = useUsername ? 'That username is already taken.' : 'An account with this email already exists.';
                if (Platform.OS === 'web' && typeof window !== 'undefined') {
                    const goSignIn = !useUsername && window.confirm(
                        `${already}\n\nPress OK to sign in, or Cancel to use a different email.`
                    );
                    if (goSignIn) { setMode('owner-login'); setLoginMethod('email'); setEmailLoginEmail(effectiveEmail); }
                    else if (useUsername) window.alert(already + '\n\nPlease pick a different username.');
                } else if (useUsername) {
                    Alert.alert(t(setupLang, 'usernameTakenTitle'), already + ' Please pick a different one.');
                } else {
                    Alert.alert(
                        t(setupLang, 'emailAlreadyRegisteredTitle'),
                        'An account with this email already exists. Please sign in instead, or use a different email address.',
                        [
                            { text: t(setupLang, 'signInBtn'), onPress: () => { setMode('owner-login'); setLoginMethod('email'); setEmailLoginEmail(effectiveEmail); } },
                            { text: t(setupLang, 'useDifferentEmailBtn'), style: 'cancel' },
                        ]
                    );
                }
            } else {
                showAlert(t(setupLang, 'error'), msg || 'Could not create account. Please try again.');
            }
            setSubmitting(false);
        }
    };

    const handleLogin = async () => {
        if (submitting) return;
        if (isLockedOut && timeRemaining !== null && timeRemaining > 0) {
            showAlert(
                t(language, 'accountLockedTitle'),
                `Too many failed login attempts. Please try again in ${Math.ceil(timeRemaining / 60)} minute${Math.ceil(timeRemaining / 60) !== 1 ? 's' : ''}.`,
            );
            return;
        }
        // An incomplete PIN (e.g. Enter pressed before all 6 digits are
        // typed) would otherwise still reach login() and burn one of the
        // 5 attempts before the lockout on a submission that was never
        // going to be correct -- validate the shape first, same as the
        // signup form already does, so only a real guess counts.
        if (!/^\d{6}$/.test(returnPin)) { showAlert(t(language, 'error'), 'Please enter your 6-digit PIN.'); return; }
        const typedPin = returnPin;
        setSubmitting(true);
        try {
            const ok = await login(typedPin);
            if (!ok) {
                showAlert(t(language, 'error'), 'Incorrect PIN. Please try again.');
                setReturnPin('');
                return;
            }
            await offerBiometricEnrollment(typedPin);
        } finally {
            setSubmitting(false);
        }
    };

    // One-time, after a successful MANUAL PIN login -- never after a
    // biometric one (nothing new to enable there) and never again once the
    // owner has answered, either way (shouldOfferBiometricLogin checks
    // both). `typedPin` is the PIN login() just verified; biometric sign-in
    // stores exactly that, never re-prompting for it separately.
    const offerBiometricEnrollment = async (typedPin: string) => {
        if (Platform.OS === 'web') return;
        if (!(await shouldOfferBiometricLogin().catch(() => false))) return;
        await markBiometricLoginPromptShown();
        showAlert(
            t(language, 'signInFasterTitle'),
            'Use Face ID or your fingerprint to sign in instead of typing your PIN?',
            [
                { text: t(language, 'notNowBtn'), style: 'cancel' },
                { text: t(language, 'enableBtn'), onPress: async () => {
                    const enabled = await enableBiometricLogin(typedPin);
                    if (enabled) { setBiometricEnabled(true); }
                    else { showAlert(t(language, 'error'), "Couldn't enable this on your device. Make sure Face ID, fingerprint, or a device passcode is set up."); }
                } },
            ],
        );
    };

    const handleBiometricLogin = async () => {
        if (isLockedOut && timeRemaining !== null && timeRemaining > 0) {
            showAlert(
                t(language, 'accountLockedTitle'),
                `Too many failed login attempts. Please try again in ${Math.ceil(timeRemaining / 60)} minute${Math.ceil(timeRemaining / 60) !== 1 ? 's' : ''}.`,
            );
            return;
        }
        // Prompts Face ID/fingerprint; null means cancelled or failed --
        // nothing to show for that, the owner can just use the PIN pad.
        const pin = await tryBiometricPin();
        if (!pin) return;
        const ok = await login(pin);
        if (!ok) {
            // The stored PIN no longer matches login()'s own hash check --
            // only reachable if the PIN was changed through some path that
            // didn't go through storage.ts's savePin (which keeps this in
            // sync), or the local account record itself was reset. Either
            // way, re-offering a biometric unlock that will never succeed
            // again is worse than turning it off and saying why.
            await disableBiometricLogin();
            setBiometricEnabled(false);
            showAlert(t(language, 'error'), 'Face ID / fingerprint sign-in is out of date for this account. Please enter your PIN, then re-enable it if you\'d like.');
        }
    };

    const handleEmailLogin = async () => {
        if (submitting) return;
        if (isLockedOut && timeRemaining !== null && timeRemaining > 0) {
            showAlert(
                t(language, 'accountLockedTitle'),
                `Too many failed login attempts. Please try again in ${Math.ceil(timeRemaining / 60)} minute${Math.ceil(timeRemaining / 60) !== 1 ? 's' : ''}.`,
            );
            return;
        }
        if (!emailLoginEmail.trim()) { showAlert(t(language, 'error'), 'Please enter your email or username.'); return; }
        // Same reasoning as handleLogin above -- an incomplete PIN must not
        // reach the local PIN check and burn one of the 5 lockout attempts.
        if (!/^\d{6}$/.test(emailLoginPin)) { showAlert(t(language, 'error'), 'Please enter your 6-digit PIN.'); return; }

        setSubmitting(true);
        let navigating = false;
        // A username account was never given a real email, so this device's
        // cached identifier for it is the same synthetic address created at
        // signup (see usernameToLoginEmail, storage.ts) -- typing the
        // username back here has to resolve to the exact same string for
        // every check below (authSecret sign-in, localProfileMatchesEmail,
        // switchAccount) to recognize it as the same account.
        const email = loginIdentifierToEmail(emailLoginEmail);
        try {
            // The PIN is never sent to Supabase as a credential — a 6-digit
            // PIN is far too small a space to be a real remote password (see
            // login()'s comment in OptimizedContexts.tsx for the full
            // reasoning). Only a device that already holds this account's
            // high-entropy secret (from a prior signup/recovery on this
            // device) can re-establish a session over the network; every
            // other case falls through to the local PIN check, which itself
            // handles migrating a legacy pre-secret account.
            const authSecret = await loadAuthSecret();
            // 'AuthApiError' means Supabase itself was reached and actively
            // rejected this secret (a real, confirmed mismatch between what
            // this device has cached and the account's actual current
            // password -- e.g. after a password rotation elsewhere that
            // this device's cache missed). A network/offline failure has a
            // different error name and must NOT trip this -- that case is
            // supposed to fall back to the local-only PIN check below.
            let remoteSecretRejected = false;
            if (authSecret) {
                const { error } = await supabase.auth.signInWithPassword({ email, password: authSecret });
                if (!error) {
                    await recoverAccount(email, emailLoginPin);
                    navigating = true;
                    identifyUser(email);
                    trackUserLoggedIn('email');
                    return;
                }
                // Secret didn't match this email (e.g. a different account was
                // set up on this device most recently) — fall through below.
                remoteSecretRejected = (error as any)?.name === 'AuthApiError';
            }
            // login(pin) is a PURELY LOCAL check -- see
            // localProfileMatchesEmail's comment (storage.ts) for why it
            // must not run here unless the locally cached profile actually
            // belongs to the email that was typed.
            const localProfile = await loadProfile();
            const sameAccount = localProfileMatchesEmail(localProfile, email);
            const ok = sameAccount && await login(emailLoginPin);
            if (ok) {
                navigating = true; identifyUser(email); trackUserLoggedIn('email');
                // The PIN and account both check out locally, but Supabase
                // itself just confirmed this device's cached secret no
                // longer works -- silently continuing would leave the owner
                // looking "signed in" (their cached data still loads) while
                // every real server call (payment provider setup, statement
                // scan, etc.) quietly fails with a confusing "not
                // authenticated" error and no visible cause. Surfacing it
                // here, once, with a direct path to fix it, beats them
                // discovering it later from an unrelated broken feature.
                if (remoteSecretRejected && isUsernameAccountEmail(email)) {
                    // The email-link "Verify This Device" flow needs a real
                    // inbox -- a username account has none, so there's no
                    // path to reconnect it remotely. Cached data still works
                    // locally; only server-dependent features are affected.
                    showAlert(
                        t(language, 'reconnectDeviceTitle'),
                        'You\'re in, but this device\'s saved sign-in has gone stale, so anything that needs to reach our servers (like connecting a payment provider) won\'t work here. Username accounts have no email to reconnect with remotely -- try signing in again on this same device, or contact support.',
                    );
                } else if (remoteSecretRejected) {
                    showAlert(
                        t(language, 'reconnectDeviceTitle'),
                        'You\'re in, but this device\'s saved sign-in has gone stale, so anything that needs to reach our servers (like connecting a payment provider) won\'t work yet. Verify your email to reconnect it.',
                        [
                            { text: t(language, 'verifyEmailBtn'), onPress: () => {
                                setResetEmail(email); setResetNewPin(''); setResetConfirmPin(''); setResetOtp('');
                                setResetIntent('verify-device'); setResetStep('request'); setMode('reset-pin');
                            } },
                            { text: t(language, 'laterBtn'), style: 'cancel' },
                        ],
                    );
                }
                return;
            }
            // Neither the active session nor the active local profile is
            // this email -- but this device may still know it as a SECOND
            // registered account (e.g. just reset or verified while a
            // different account was active here, see the PIN-reset/
            // device-verify flows). switchAccount checks the on-device
            // registry directly rather than only the single active slot,
            // so a known second account signs in here exactly like the
            // first one would, instead of wrongly reporting this device
            // as never having seen it.
            const switchResult = await switchAccount(email, emailLoginPin);
            if (switchResult === 'ok') { navigating = true; identifyUser(email); trackUserLoggedIn('switch-account'); return; }
            if (switchResult === 'wrong-pin') {
                showAlert(t(language, 'error'), 'Incorrect PIN. Please try again.');
                return;
            }
            // A brand-new device holds neither a local profile nor the
            // account's real secret, so this failure is expected, not a
            // dead end -- verifying by email (the flow below) is the actual
            // way to authenticate on a device that's never seen this
            // account before. Routing straight there with the email already
            // filled in turns "read an error, go find the right button,
            // retype your email" into one tap.
            if (isUsernameAccountEmail(email)) {
                // No real inbox to verify against -- a username account can
                // only ever be signed into on a device that already holds
                // its local secret (the one it was created or switched onto
                // before). There's no remote path to add a new device.
                showAlert(t(language, 'signInFailedTitle'), 'This device doesn\'t recognize that username and PIN. Username accounts can only be used on devices they were set up or switched onto before -- there\'s no email to verify a new device with.');
            } else {
                showAlert(t(language, 'signInFailedTitle'), 'This device doesn\'t recognize that email and PIN yet. Verify your email to set it up here.', [
                    { text: t(language, 'verifyEmailBtn'), onPress: () => {
                        setResetEmail(email); setResetNewPin(''); setResetConfirmPin(''); setResetOtp('');
                        setResetIntent('verify-device'); setResetStep('request'); setMode('reset-pin');
                    } },
                    { text: t(language, 'tryAgainBtn'), style: 'cancel' },
                ]);
            }
        } catch (e: any) {
            showAlert(t(language, 'signInFailedTitle'), 'Could not connect. Please check your internet connection and try again.');
        } finally {
            if (!navigating) setSubmitting(false);
        }
        setEmailLoginPin('');
    };

    const handleJoinTeam = async () => {
        if (!joinEmail.trim()) { showAlert(t(language, 'required'), t(language, 'email')); return; }
        if (!/^\d{6}$/.test(joinPin)) { showAlert(t(language, 'error'), t(language, 'invalidPin')); return; }
        if (joinPin !== joinConfirm)  { showAlert(t(language, 'error'), t(language, 'pinMismatch')); return; }
        if (!inviteCode.trim())       { showAlert(t(language, 'required'), t(language, 'inviteCode')); return; }
        setJoiningTeam(true);
        try {
            await joinTeam(joinEmail.trim(), joinPin, inviteCode.trim());
        } catch (e: any) {
            if (e?.message === 'JOIN_ACCOUNT_RECOVERY_NEEDED') {
                setJoiningTeam(false);
                await handleRequestJoinRecoveryOtp();
                return;
            }
            showAlert(t(language, 'joinFailedTitle'), e?.message ?? 'Invalid invite code or account error.');
            setJoiningTeam(false);
        }
    };

    // A previous join attempt already created this email's Supabase Auth
    // account but never finished claiming the invite (e.g. it hit the RLS
    // recursion bug that has since been fixed), so no password typed here
    // can ever match. Proves ownership via a one-time email code instead,
    // then rotates the account's password and completes the join --
    // exactly what a Dashboard-side "delete the orphaned user" manual fix
    // achieved before, but self-service.
    const handleRequestJoinRecoveryOtp = async () => {
        setJoinOtpSending(true);
        try {
            await requestJoinRecoveryOtp(joinEmail.trim());
            setJoinNeedsRecovery(true);
        } catch (e: any) {
            showAlert(t(language, 'joinFailedTitle'), e?.message ?? 'Could not send a verification code. Please try again.');
        } finally {
            setJoinOtpSending(false);
        }
    };

    const handleCompleteJoinWithOtp = async () => {
        if (!/^\d{4,8}$/.test(joinOtp.trim())) { showAlert(t(language, 'error'), 'Enter the code we emailed you.'); return; }
        setJoinOtpSubmitting(true);
        try {
            await completeJoinWithOtp(joinEmail.trim(), joinOtp.trim(), joinPin, inviteCode.trim());
        } catch (e: any) {
            showAlert(t(language, 'joinFailedTitle'), e?.message ?? 'That code didn\'t work. Please try again.');
        } finally {
            setJoinOtpSubmitting(false);
        }
    };

    const handleJoinLender = async () => {
        if (!lenderEmail.trim())        { showAlert(t(language, 'required'), t(language, 'email')); return; }
        if (!/^\d{6}$/.test(lenderPin)) { showAlert(t(language, 'error'), t(language, 'invalidPin')); return; }
        if (lenderPin !== lenderConfirm) { showAlert(t(language, 'error'), t(language, 'pinMismatch')); return; }
        if (!lenderInviteCode.trim())   { showAlert(t(language, 'required'), t(language, 'inviteCode')); return; }
        setJoiningLender(true);
        try {
            await joinAsLender(lenderEmail.trim(), lenderPin, lenderInviteCode.trim());
        } catch (e: any) {
            showAlert(t(language, 'joinFailedTitle'), e?.message ?? 'Invalid invite code or account error.');
            setJoiningLender(false);
        }
    };

    const handleResetRequest = async () => {
        if (!resetEmail.trim()) { showAlert(t(language, 'error'), 'Please enter your email address.'); return; }
        // This whole flow -- both intents -- works by sending something to a
        // real inbox. A username account's "email" is the synthetic,
        // unroutable address from signup (see usernameToLoginEmail,
        // storage.ts); Supabase will happily "succeed" sending to it and
        // nothing will ever arrive, which is a worse dead end than saying so
        // up front.
        if (!resetEmail.includes('@') || isUsernameAccountEmail(loginIdentifierToEmail(resetEmail))) {
            showAlert(t(language, 'noEmailOnAccountTitle'), 'This looks like a username account, and username accounts have no real email to send a reset link or verification code to. There is currently no way to recover a lost PIN for one -- keep it written down somewhere safe.');
            return;
        }
        setResetSubmitting(true);
        try {
            const redirectTo = Platform.OS === 'web' && typeof window !== 'undefined'
                ? window.location.origin + '/'
                : undefined;
            // verify-device (a new phone/laptop, PIN unchanged) uses a magic
            // link, which authenticates without touching this account's real
            // Supabase credential at all -- forgot-pin uses the password
            // reset, which deliberately does rotate it. See the resetIntent
            // state comment for why conflating these broke multi-device use.
            const { error } = resetIntent === 'verify-device'
                ? await supabase.auth.signInWithOtp({ email: resetEmail.trim(), options: { emailRedirectTo: redirectTo, shouldCreateUser: false } })
                : await supabase.auth.resetPasswordForEmail(resetEmail.trim(), { redirectTo });
            if (error) {
                const msg = error.message.toLowerCase();
                if (msg.includes('user not found') || msg.includes('not found') || msg.includes('signups not allowed')) {
                    showAlert(t(language, 'noAccountFoundTitle'), 'No account exists with that email address. Please check and try again.');
                } else {
                    showAlert(t(language, 'couldNotSendResetLinkTitle'), error.message);
                }
            } else {
                setResetStep('verify');
            }
        } catch (e: any) {
            showAlert(t(language, 'couldNotSendResetLinkTitle'), e?.message ?? 'Something went wrong. Please try again.');
        }
        setResetSubmitting(false);
    };

    // Called after the user clicks the reset-email link on web, which opens
    // in a fresh tab -- possibly while a DIFFERENT account is still active
    // in another tab on this same browser. The recovery token is exchanged
    // for a session on a throwaway client (see createEphemeralAuthClient's
    // comment in utils/supabase.ts) specifically so that never touches this
    // browser's shared session -- only once we know WHICH account this link
    // was for do we decide whether it's safe to make it the active one here.
    const handleWebResetComplete = async () => {
        if (!/^\d{6}$/.test(resetNewPin)) { showAlert(t(language, 'error'), 'New PIN must be exactly 6 digits.'); return; }
        if (resetNewPin !== resetConfirmPin) { showAlert(t(language, 'error'), 'PINs do not match.'); return; }
        if (!recoveryTokens) {
            showAlert(t(language, 'linkExpiredTitle'), 'This reset link has expired. Please request a new one.', [
                { text: t(language, 'okBtn'), onPress: () => { setResetStep('request'); setResetNewPin(''); setResetConfirmPin(''); } }
            ]);
            return;
        }
        setResetSubmitting(true);
        const ephemeral = createEphemeralAuthClient();
        try {
            const { data: { session }, error: sessionError } = await ephemeral.auth.setSession({
                access_token: recoveryTokens.accessToken,
                refresh_token: recoveryTokens.refreshToken,
            });
            if (sessionError || !session) {
                showAlert(t(language, 'linkExpiredTitle'), 'This reset link has expired. Please request a new one.', [
                    { text: t(language, 'okBtn'), onPress: () => { setResetStep('request'); setResetNewPin(''); setResetConfirmPin(''); } }
                ]);
                return;
            }
            // A password reset is exactly the moment a device (re)establishes
            // trust with the account — the point to (re)generate this
            // device's high-entropy secret rather than ever deriving the
            // real Supabase password from the PIN. Applied on the ephemeral
            // client -- it's this account's real credential either way,
            // regardless of which browser/tab happens to be doing the reset.
            const newAuthSecret = generateAuthSecret();
            const { error } = await ephemeral.auth.updateUser({ password: newAuthSecret });
            if (error) {
                showAlert(t(language, 'resetFailedTitle'), error.message + '\n\nPlease request a new reset link.', [
                    { text: t(language, 'tryAgainBtn'), onPress: () => setResetStep('request') }
                ]);
                return;
            }
            const email = session.user.email ?? '';
            const activeProfile = await loadProfile();
            const isDifferentActiveAccount = !!activeProfile
                && activeProfile.email.trim().toLowerCase() !== email.trim().toLowerCase();

            if (isDifferentActiveAccount) {
                // This browser is currently signed in to a DIFFERENT
                // account -- overwriting the active pin/profile/authSecret
                // slots (or this tab's live session) here would silently
                // evict it, which is exactly the "resetting one account
                // affects the other" bug. Just remember this account for
                // the Switch Account list instead; nothing about the
                // currently active account is touched.
                await registerLocalAccount(email, '', resetNewPin, newAuthSecret, new Date().toISOString()).catch(() => {});
                // Registering directly via storage.ts bypasses every
                // context method that would normally refresh the
                // AuthProvider's own localAccounts state -- without this,
                // Switch Account wouldn't list this account until the next
                // full reload.
                await refreshLocalAccounts().catch(() => {});
                const resetPinForSwitch = resetNewPin;
                showAlert(
                    t(language, 'pinResetSuccessfulTitle'),
                    `${email}'s PIN has been reset. This device is still signed in to ${activeProfile!.email}.`,
                    [
                        { text: 'Switch to ' + email, onPress: async () => {
                            // The user just proved they know this account's
                            // new PIN by setting it -- that's as explicit a
                            // signal to switch as asking again would be, so
                            // do it directly instead of sending them to find
                            // the Email tab or Switch Account themselves and
                            // retype what they just typed.
                            const result = await switchAccount(email, resetPinForSwitch);
                            if (result !== 'ok') {
                                // Very unlikely (the PIN was just set moments
                                // ago) -- fall back to a pre-filled Email tab
                                // rather than leaving the user stuck.
                                setLoginMethod('email'); setEmailLoginEmail(email); setEmailLoginPin('');
                            }
                            setResetStep('request'); setResetNewPin(''); setResetConfirmPin(''); setMode('owner-login');
                        } },
                        { text: `Stay signed in to ${activeProfile!.email}`, style: 'cancel', onPress: () => {
                            setResetStep('request'); setResetNewPin(''); setResetConfirmPin(''); setMode('owner-login');
                        } },
                    ],
                );
                return;
            }

            // Same account (or nothing else active on this device) — safe
            // to become the active session here, same as before. Capture
            // the field-encryption key on the ephemeral client BEFORE
            // overwriting the local auth secret below -- if this device
            // still holds the pre-reset secret and Supabase has no
            // canonical key yet, this is the last moment it can be
            // recovered and published for every future device/reset to
            // converge on, instead of the new secret silently minting an
            // incompatible key and orphaning existing data.
            await syncFieldEncryptionKey(ephemeral).catch(() => {});
            await savePin(resetNewPin).catch(() => {});
            await saveAuthSecret(newAuthSecret).catch(() => {});
            await saveProfile({ email, businessName: activeProfile?.businessName ?? '' }).catch(() => {});
            showAlert(t(language, 'pinResetSuccessfulTitle'), 'Your new PIN is set.', [
                { text: 'Continue', onPress: async () => {
                    try {
                        // recoverAccount's own 2FA check reads the CURRENT
                        // session's identity -- if this sign-in silently
                        // fails (offline, a token race) there is no
                        // session, getTwoFactorStatus() fails open to
                        // 'disabled', and recoverAccount grants the
                        // dashboard with the second factor never checked.
                        // Same guard handleResetVerify/handleDeviceVerifyComplete
                        // already apply to their own re-sign-in.
                        const { error: resignError } = await supabase.auth.signInWithPassword({ email, password: newAuthSecret });
                        if (resignError) {
                            showAlert(t(language, 'error'), 'Your PIN was reset, but reconnecting this device failed: ' + resignError.message + '. Please try signing in again.');
                            setResetStep('request'); setResetNewPin(''); setResetConfirmPin('');
                            return;
                        }
                        await recoverAccount(email, resetNewPin);
                    } catch {}
                    setResetStep('request'); setResetNewPin(''); setResetConfirmPin('');
                }}
            ]);
        } catch (e: any) {
            showAlert(t(language, 'error'), e?.message ?? 'Reset failed. Please try again.');
            setResetStep('request');
        } finally {
            setRecoveryTokens(null);
            setResetSubmitting(false);
            // scope: 'local' matters here -- the default ('global') revokes
            // the refresh token for EVERY session this account has, on
            // every device, not just this throwaway client (see
            // createEphemeralAuthClient's comment: it "holds no state worth
            // keeping around," which was never meant to imply logging the
            // account out everywhere). This client's own session was never
            // persisted, so there's nothing server-side that needs revoking
            // -- just drop it locally.
            await ephemeral.auth.signOut({ scope: 'local' }).catch(() => {});
        }
    };

    const handleResetVerify = async () => {
        if (!/^\d{6}$/.test(resetOtp.trim())) { showAlert(t(language, 'error'), 'Please enter the 6-digit code from the email link.'); return; }
        setResetSubmitting(true);
        try {

            // On web the reset link sets a session automatically via the URL hash;
            // verify the OTP token directly for environments that support it
            const { error: verifyError } = await supabase.auth.verifyOtp({
                email: resetEmail.trim(),
                token: resetOtp.trim(),
                type: 'recovery',
            });
            if (verifyError) {
                showAlert(t(language, 'invalidCodeTitle'), 'The code is incorrect or has expired. Please request a new reset email.');
                setResetSubmitting(false);
                return;
            }
            // Same reasoning as handleWebResetComplete: this is the point to
            // (re)generate this device's real secret, never derive it from
            // the PIN, and save both locally so this device can log in
            // offline afterwards too.
            const newAuthSecret = generateAuthSecret();
            const { error: updateError } = await supabase.auth.updateUser({ password: newAuthSecret });
            if (updateError) {
                showAlert(t(language, 'error'), 'Could not update PIN: ' + updateError.message);
                setResetSubmitting(false);
                return;
            }
            // Same "Auth session missing!" trap as handleDeviceVerifyComplete
            // -- updateUser() keeps re-saving the same (now server-side
            // invalidated) access token instead of handing back a fresh
            // one, and refreshSession() reuses that same session's own
            // refresh token, which the rotation can invalidate right along
            // with it -- so it can fail the exact same way, silently. A
            // fresh signInWithPassword doesn't depend on the old session at
            // all. See handleDeviceVerifyComplete's comment for the full
            // explanation.
            const { error: resignError } = await supabase.auth.signInWithPassword({ email: resetEmail.trim(), password: newAuthSecret });
            if (resignError) {
                showAlert(t(language, 'error'), 'Your PIN was reset, but reconnecting this device failed: ' + resignError.message + '. Please try signing in again.');
                setResetSubmitting(false);
                return;
            }
            // See the matching comment in handleWebResetComplete -- must run
            // before the local secret is overwritten below.
            await syncFieldEncryptionKey().catch(() => {});
            const email = resetEmail.trim();
            await savePin(resetNewPin).catch(() => {});
            await saveAuthSecret(newAuthSecret).catch(() => {});
            await saveProfile({ email, businessName: '' }).catch(() => {});
            showAlert(t(language, 'pinResetSuccessfulTitle'), 'Your new PIN is set.', [
                { text: 'Continue', onPress: async () => {
                    try { await recoverAccount(email, resetNewPin); } catch {}
                    setResetStep('request'); setResetOtp(''); setResetNewPin(''); setResetConfirmPin('');
                }}
            ]);
        } catch (e: any) {
            showAlert(t(language, 'error'), e?.message ?? 'Verification failed.');
        }
        setResetSubmitting(false);
    };

    // Called after a magic-link click — device verification, not a password
    // reset, so in the common case this never touches the account's shared
    // Supabase credential (see the resetIntent comment). The click already
    // proved this device can read the account's email; this step just
    // confirms the user knows the existing PIN and saves it as this
    // device's own local unlock. The token is exchanged for a session on a
    // throwaway client first so simply opening the link can never silently
    // swap which account a DIFFERENT already-active tab on this browser is
    // signed in as.
    //
    // This device still needs its OWN auth secret minted and saved before
    // this returns, same as the cross-account branch below -- a previous
    // version of this comment assumed the magic-link session alone was
    // "fine" to keep this device synced going forward, since login()'s
    // cloud reconnection is best-effort and never gates its return value.
    // That's true for THAT one login, but every login after it calls
    // login(pin), which needs a real, saved authSecret to sign back in --
    // without one it falls into the "legacy account" branch and tries a
    // PIN-derived password this account was never actually given, fails
    // silently, and leaves the device looking locally signed in with no
    // working cloud session at all, permanently, the moment this one
    // magic-link session ends (sign out, expiry, another verification).
    const handleDeviceVerifyComplete = async () => {
        if (!/^\d{6}$/.test(resetNewPin)) { showAlert(t(language, 'error'), 'Enter your 6-digit PIN.'); return; }
        if (!recoveryTokens) {
            showAlert(t(language, 'linkExpiredTitle'), 'This verification link has expired. Please request a new one.', [
                { text: t(language, 'okBtn'), onPress: () => { setResetStep('request'); setResetNewPin(''); } }
            ]);
            return;
        }
        setResetSubmitting(true);
        const ephemeral = createEphemeralAuthClient();
        try {
            const { data: { session }, error: sessionError } = await ephemeral.auth.setSession({
                access_token: recoveryTokens.accessToken,
                refresh_token: recoveryTokens.refreshToken,
            });
            if (sessionError || !session) {
                showAlert(t(language, 'linkExpiredTitle'), 'This verification link has expired. Please request a new one.', [
                    { text: t(language, 'okBtn'), onPress: () => { setResetStep('request'); setResetNewPin(''); } }
                ]);
                return;
            }
            const email = session.user.email ?? '';
            const activeProfile = await loadProfile();
            const isDifferentActiveAccount = !!activeProfile
                && activeProfile.email.trim().toLowerCase() !== email.trim().toLowerCase();

            if (isDifferentActiveAccount) {
                // Adding a SECOND account to this device via device-verify,
                // same situation as PIN-reset's cross-account branch. Unlike
                // the common case above, this needs a real secret to be
                // registered for Switch Account -- mint one via the same
                // ephemeral client, again never touching this browser's
                // live session or the currently active account's slots.
                const newAuthSecret = generateAuthSecret();
                const { error } = await ephemeral.auth.updateUser({ password: newAuthSecret });
                if (error) {
                    showAlert(t(language, 'error'), 'Could not verify this device: ' + error.message);
                    return;
                }
                await registerLocalAccount(email, '', resetNewPin, newAuthSecret, new Date().toISOString()).catch(() => {});
                // Registering directly via storage.ts bypasses every
                // context method that would normally refresh the
                // AuthProvider's own localAccounts state -- without this,
                // Switch Account wouldn't list this account until the next
                // full reload.
                await refreshLocalAccounts().catch(() => {});
                const devicePinForSwitch = resetNewPin;
                showAlert(
                    t(language, 'deviceVerifiedTitle'),
                    `${email} is now available on this device. This device is still signed in to ${activeProfile!.email}.`,
                    [
                        { text: 'Switch to ' + email, onPress: async () => {
                            const result = await switchAccount(email, devicePinForSwitch);
                            if (result !== 'ok') {
                                setLoginMethod('email'); setEmailLoginEmail(email); setEmailLoginPin('');
                            }
                            setResetStep('request'); setResetNewPin(''); setMode('owner-login');
                        } },
                        { text: `Stay signed in to ${activeProfile!.email}`, style: 'cancel', onPress: () => {
                            setResetStep('request'); setResetNewPin(''); setMode('owner-login');
                        } },
                    ],
                );
                return;
            }

            // Same account (or nothing else active here) — persist this
            // magic-link session on the shared client, exactly as before.
            await supabase.auth.setSession({
                access_token: recoveryTokens.accessToken,
                refresh_token: recoveryTokens.refreshToken,
            });
            // Mint and save this device's own auth secret now, on the main
            // client (which the setSession above just made live) -- see the
            // comment above this function for why skipping this leaves the
            // device unable to sign back in the moment this magic-link
            // session ends. recoverAccount() below reads this back via
            // loadAuthSecret() to register the device locally, so it must
            // be saved before that call, not after.
            const newAuthSecret = generateAuthSecret();
            const { error: rotateError } = await supabase.auth.updateUser({ password: newAuthSecret });
            if (!rotateError) await saveAuthSecret(newAuthSecret).catch(() => {});
            // updateUser() re-saves the session it started with, access
            // token unchanged -- it does NOT hand back a fresh one. That
            // stale token stays cryptographically valid (right signature,
            // not yet expired) so ordinary RLS-protected queries keep
            // working with it, but rotating the password invalidates the
            // underlying session Supabase Auth itself tracks server-side --
            // so anything that actually calls the real /user endpoint
            // (getUser(), used by every edge function's own auth check)
            // starts rejecting it immediately with "Auth session missing!".
            // A previous fix called refreshSession() here, but that reuses
            // THIS SAME session's own refresh token -- which the password
            // rotation can invalidate right along with the access token, so
            // it was failing the exact same way and silently (the .catch
            // swallowed it). A fresh signInWithPassword doesn't depend on
            // the old session at all -- it's the same mechanism the
            // ordinary PIN unlock already uses, and is the only thing here
            // guaranteed to hand back a session Supabase Auth still
            // recognizes.
            const { error: resignError } = await supabase.auth.signInWithPassword({ email, password: newAuthSecret });
            if (resignError) {
                showAlert(t(language, 'error'), 'Verification succeeded, but reconnecting this device failed: ' + resignError.message + '. Please try signing in again.');
                return;
            }
            try { await recoverAccount(email, resetNewPin); } catch {}
            setResetStep('request'); setResetNewPin('');
        } catch (e: any) {
            showAlert(t(language, 'error'), e?.message ?? 'Verification failed. Please try again.');
        } finally {
            setRecoveryTokens(null);
            setResetSubmitting(false);
            // scope: 'local' is the actual fix here, not just tidiness --
            // the "same account" branch above hands the MAIN persisted
            // client the exact same access/refresh token pair this
            // ephemeral client is holding (supabase.auth.setSession(...)
            // with recoveryTokens). Signing out here with the default
            // 'global' scope revokes that shared refresh token server-side,
            // so the session the app just adopted stops being able to
            // refresh -- it looks fine locally (device-trust/PIN already
            // saved) until the next refresh or reload, when every
            // authenticated call starts failing with "Not authenticated"
            // even though the account's data was never actually at risk.
            await ephemeral.auth.signOut({ scope: 'local' }).catch(() => {});
        }
    };

    // Manual fallback for the 'verify' step below, for the case this user
    // just reported: the verification email gets opened on a DIFFERENT
    // device (e.g. checked on a laptop while trying to verify a phone).
    // Tapping the link there creates a session on THAT browser, not this
    // one -- this device's 'verify' screen has no way to know that ever
    // happened and just sits waiting forever. Typing the same email's
    // 6-digit code back in here works no matter which device opened the
    // email, since it never depends on this browser having followed the
    // link at all -- same verifyOtp(type:'email') mechanism
    // handlePasswordLoginOtpSubmit above already uses, landing in the same
    // confirm-device / handleDeviceVerifyComplete pipeline the clicked link
    // itself leads to.
    const handleDeviceVerifyOtp = async () => {
        if (!/^\d{4,8}$/.test(resetOtp.trim())) { showAlert(t(language, 'error'), 'Enter the 6-digit code from the email.'); return; }
        setResetSubmitting(true);
        try {
            const ephemeral = createEphemeralAuthClient();
            const { data, error } = await ephemeral.auth.verifyOtp({ email: resetEmail.trim(), token: resetOtp.trim(), type: 'email' });
            if (error || !data.session) {
                showAlert(t(language, 'invalidCodeTitle'), error?.message ?? 'That code is incorrect or has expired. Please request a new one.');
                return;
            }
            setRecoveryTokens({ accessToken: data.session.access_token, refreshToken: data.session.refresh_token });
            setResetNewPin(generateRandomPin());
            setResetStep('confirm-device');
            setResetOtp('');
        } catch (e: any) {
            showAlert(t(language, 'error'), e?.message ?? 'That code didn\'t work. Please try again.');
        } finally {
            setResetSubmitting(false);
        }
    };

    // Step 1: just checks the password is right, then sends the email code.
    // Still calls signInWithOtp with emailRedirectTo set (same as
    // handleResetRequest) so the email's link keeps working too as a
    // fallback for anyone who'd rather click than type -- this only adds
    // the code as another way in, it doesn't remove the link.
    const handlePasswordLoginSubmit = async () => {
        if (!pwLoginEmail.trim()) { showAlert(t(language, 'error'), 'Please enter your email address.'); return; }
        if (!pwLoginPassword) { showAlert(t(language, 'error'), 'Please enter your password.'); return; }
        // Same identifier resolution as handleEmailLogin -- without it, a
        // typed username was going straight to verifyBackupPassword/
        // signInWithOtp as a literal "email," which fails lookups that were
        // stored under the synthetic address and, if it somehow got past
        // that, would silently mail an OTP to an address that doesn't
        // exist. This step's own recovery is email-dependent regardless
        // (see handleResetRequest's comment), so a username account is
        // stopped here with a clear reason instead of either failure mode.
        const email = loginIdentifierToEmail(pwLoginEmail);
        if (isUsernameAccountEmail(email)) {
            showAlert(t(language, 'noEmailOnAccountTitle'), 'This looks like a username account, and username accounts have no real email to verify a backup password sign-in with. There is currently no way to recover a lost PIN for one -- keep it written down somewhere safe.');
            return;
        }
        setPwLoginSubmitting(true);
        try {
            await verifyBackupPassword(email, pwLoginPassword);
            const redirectTo = Platform.OS === 'web' && typeof window !== 'undefined'
                ? window.location.origin + '/'
                : undefined;
            const { error } = await supabase.auth.signInWithOtp({ email, options: { emailRedirectTo: redirectTo, shouldCreateUser: false } });
            if (error) { showAlert(t(language, 'error'), error.message); return; }
            setPwLoginOtp('');
            setPwLoginStep('otp');
        } catch (e: any) {
            showAlert(t(language, 'signInFailedTitle'), e?.message ?? 'Incorrect email or password.');
        } finally {
            setPwLoginSubmitting(false);
        }
    };

    // Step 2: verifying the typed code is what actually proves this
    // device/browser can be trusted -- on a throwaway client (same
    // reasoning as createEphemeralAuthClient's own comment), then hands off
    // into the exact same confirm-device / handleDeviceVerifyComplete
    // pipeline the clicked-link path already uses, PIN auto-suggestion
    // included, so this device still ends up with its own saved secret.
    const handlePasswordLoginOtpSubmit = async () => {
        if (!/^\d{4,8}$/.test(pwLoginOtp.trim())) { showAlert(t(language, 'error'), 'Enter the code we emailed you.'); return; }
        setPwLoginSubmitting(true);
        try {
            // Resolved the same way as step 1 (handlePasswordLoginSubmit) --
            // this only ever runs after that step succeeded, which now
            // requires a real email, but resolving here too keeps this
            // function correct on its own rather than relying on the
            // caller having already normalized it.
            const email = loginIdentifierToEmail(pwLoginEmail);
            const ephemeral = createEphemeralAuthClient();
            const { data, error } = await ephemeral.auth.verifyOtp({ email, token: pwLoginOtp.trim(), type: 'email' });
            if (error || !data.session) {
                showAlert(t(language, 'error'), error?.message ?? 'That code didn\'t work. Please try again.');
                return;
            }
            setRecoveryTokens({ accessToken: data.session.access_token, refreshToken: data.session.refresh_token });
            setResetEmail(email); setResetIntent('verify-device'); setResetNewPin(generateRandomPin());
            setResetStep('confirm-device'); setMode('reset-pin');
        } catch (e: any) {
            showAlert(t(language, 'error'), e?.message ?? 'That code didn\'t work. Please try again.');
        } finally {
            setPwLoginSubmitting(false);
        }
    };

    // A visitor who lands on any of this screen's modes (Sign In, Sign Up,
    // Join Team, Reset PIN, ...) previously had no way back to the marketing
    // page short of the browser's own back button -- this screen never had
    // a header, logo link, or nav of its own. Same "Back to home" pattern
    // ContactScreen/BlogScreen already use, reused in every branch below.
    const goLanding = () => navigate('landing');
    const backToHomeLink = (
        <TouchableOpacity onPress={goLanding} style={styles.backLink}>
            <Icon name="arrow-left" size={13} color={Colors.textMuted} />
            <Text style={styles.backLinkText}>Back to home</Text>
        </TouchableOpacity>
    );

    // ── Recover existing account on new device ────────────────────────────────
    if (mode === 'recover') {
        return (
            <SafeAreaView style={styles.safe}>
                <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
                    {backToHomeLink}
                    <View style={styles.card}>
                        <Image source={require('../../assets/icon.png')} style={styles.logo} />
                        <Text style={styles.title}>{t(language, 'welcomeBackTitle')}</Text>
                        <Text style={styles.brandTagline}>
                            Quad360 helps you understand your business, know what you can afford, become financing-ready, and find the right capital — all in one place.
                        </Text>
                        <Text style={styles.subtitle}>{t(language, 'recoverSubtitle')}</Text>

                        <View style={styles.newDeviceBanner}>
                            <Icon name="smartphone" size={18} color={Colors.primary} />
                            <Text style={styles.newDeviceText}>
                                New device detected. If you've signed in here before, your email and PIN will restore your account. If this is the first time on this device, use "Forgot your PIN?" below to verify your email first.
                            </Text>
                        </View>

                        <Field label={t(language, 'emailOrUsernameLabel')}>
                            <TextInput style={styles.input} value={emailLoginEmail} onChangeText={setEmailLoginEmail}
                                placeholder="your@email.com or your username" placeholderTextColor={Colors.muted}
                                autoCapitalize="none" autoFocus />
                        </Field>
                        <Field label={t(language, 'yourPinDigitsLabel')}>
                            <TextInput style={styles.input} value={emailLoginPin} onChangeText={setEmailLoginPin}
                                placeholder="••••••" placeholderTextColor={Colors.muted}
                                secureTextEntry keyboardType="number-pad" maxLength={6}
                                onSubmitEditing={handleEmailLogin} />
                        </Field>

                        <TouchableOpacity
                            style={[styles.btn, submitting && styles.btnDisabled]}
                            onPress={handleEmailLogin}
                            disabled={submitting}
                        >
                            {submitting
                                ? <ActivityIndicator color="#fff" />
                                : <Text style={styles.btnText}>{t(language, 'restoreAccountArrow')}</Text>}
                        </TouchableOpacity>

                        <TouchableOpacity style={styles.switchBtn} onPress={() => {
                            setResetEmail(''); setResetNewPin(''); setResetConfirmPin(''); setResetStep('request');
                            setResetIntent('forgot-pin'); setMode('reset-pin');
                        }}>
                            <Text style={styles.resetText}>{t(language, 'forgotPinResetArrow')}</Text>
                        </TouchableOpacity>

                        <TouchableOpacity style={styles.switchBtn} onPress={() => {
                            setPwLoginEmail(emailLoginEmail); setPwLoginPassword(''); setPwLoginStep('password');
                            setMode('password-login');
                        }}>
                            <Text style={styles.resetText}>{t(language, 'signInWithBackupPasswordArrow')}</Text>
                        </TouchableOpacity>

                        <TouchableOpacity style={styles.switchBtn} onPress={() => setMode('owner-setup')}>
                            <Text style={styles.switchText}>{t(language, 'createNewAccountInsteadArrow')}</Text>
                        </TouchableOpacity>
                    </View>
                </ScrollView>
            </SafeAreaView>
        );
    }

    // ── Backup-password sign-in (Settings > Backup Password) ───────────────────
    if (mode === 'password-login') {
        return (
            <SafeAreaView style={styles.safe}>
                <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
                    {backToHomeLink}
                    <View style={styles.card}>
                        <Image source={require('../../assets/icon.png')} style={styles.logo} />
                        <Text style={styles.title}>{t(language, 'signInWithPasswordTitle')}</Text>
                        <Text style={styles.subtitle}>
                            {pwLoginStep === 'password'
                                ? t(language, 'passwordLoginSubtitle1')
                                : t(language, 'enterCodeEmailedSubtitle')}
                        </Text>

                        {pwLoginStep === 'password' ? (
                            <>
                                <Field label={t(language, 'emailOrUsernameLabel')}>
                                    <TextInput style={styles.input} value={pwLoginEmail} onChangeText={setPwLoginEmail}
                                        placeholder="your@email.com or your username" placeholderTextColor={Colors.muted}
                                        autoCapitalize="none" autoFocus />
                                </Field>
                                <Field label={t(language, 'passwordLabel')}>
                                    <TextInput style={styles.input} value={pwLoginPassword} onChangeText={setPwLoginPassword}
                                        placeholder="••••••••" placeholderTextColor={Colors.muted}
                                        secureTextEntry autoCapitalize="none" autoCorrect={false}
                                        onSubmitEditing={handlePasswordLoginSubmit} />
                                </Field>
                                <TouchableOpacity
                                    style={[styles.btn, pwLoginSubmitting && styles.btnDisabled]}
                                    onPress={handlePasswordLoginSubmit}
                                    disabled={pwLoginSubmitting}
                                >
                                    {pwLoginSubmitting
                                        ? <ActivityIndicator color="#fff" />
                                        : <Text style={styles.btnText}>{t(language, 'continueArrow')}</Text>}
                                </TouchableOpacity>
                            </>
                        ) : (
                            <>
                                <View style={styles.infoBox}>
                                    <Text style={styles.infoBoxTitle}>{t(language, 'checkYourEmailTitle')}</Text>
                                    <Text style={styles.infoText}>
                                        We sent a code to:{'\n'}
                                        <Text style={{ fontWeight: 'bold', color: Colors.textPrimary }}>{pwLoginEmail.trim()}</Text>
                                    </Text>
                                </View>
                                <Field label={t(language, 'sixDigitCodeLabel')}>
                                    <TextInput style={styles.input} value={pwLoginOtp} onChangeText={setPwLoginOtp}
                                        placeholder="123456" placeholderTextColor={Colors.muted}
                                        keyboardType="number-pad" maxLength={8}
                                        onSubmitEditing={handlePasswordLoginOtpSubmit} autoFocus />
                                </Field>
                                <TouchableOpacity
                                    style={[styles.btn, pwLoginSubmitting && styles.btnDisabled]}
                                    onPress={handlePasswordLoginOtpSubmit}
                                    disabled={pwLoginSubmitting}
                                >
                                    {pwLoginSubmitting
                                        ? <ActivityIndicator color="#fff" />
                                        : <Text style={styles.btnText}>{t(language, 'verifyAndContinueArrow')}</Text>}
                                </TouchableOpacity>
                                <TouchableOpacity style={styles.switchBtn} onPress={() => setPwLoginStep('password')}>
                                    <Text style={styles.switchText}>{t(language, 'backArrow')}</Text>
                                </TouchableOpacity>
                            </>
                        )}

                        <TouchableOpacity style={styles.switchBtn} onPress={() => setMode('recover')}>
                            <Text style={styles.switchText}>{t(language, 'signInWithPinInsteadArrow')}</Text>
                        </TouchableOpacity>
                    </View>
                </ScrollView>
            </SafeAreaView>
        );
    }

    // ── Demo picker ───────────────────────────────────────────────────────────
    if (mode === 'demo-pick') {
        return (
            <SafeAreaView style={styles.safe}>
                <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
                    {backToHomeLink}
                    <View style={styles.card}>
                        <Image source={require('../../assets/icon.png')} style={styles.logo} />
                        <Text style={styles.title}>{t(language, 'tryQuad360Title')}</Text>
                        <Text style={styles.subtitle}>{t(language, 'demoPickSubtitle')}</Text>

                        {/* Language applies immediately (not deferred to a
                            form submit like the signup screen's picker) --
                            there's no submit step here, guest/demo entry
                            happens the moment a card below is tapped. */}
                        <Text style={styles.pickerSectionLabel}>{t(language, 'sectionLanguage')}</Text>
                        <View style={styles.chipRow}>
                            {LANGUAGES.map(l => (
                                <TouchableOpacity key={l.code}
                                    style={[styles.chip, language === l.code && styles.chipActive]}
                                    onPress={() => setLanguage(l.code)}>
                                    <Text style={[styles.chipText, language === l.code && styles.chipTextActive]}>
                                        {l.nativeLabel}
                                    </Text>
                                </TouchableOpacity>
                            ))}
                        </View>

                        <View style={styles.pickerDivider}>
                            <View style={styles.pickerDividerLine} />
                        </View>

                        {/* Guest Mode is specifically the "your own numbers" path
                            below -- it must never show fake/sample data, so it's
                            kept visually and textually separate from the sample
                            businesses further down. */}
                        <Text style={styles.pickerSectionLabel}>{t(language, 'sectionGuestMode')}</Text>
                        <TouchableOpacity style={styles.bizCard} onPress={() => enterGuest()}>
                            <Text style={styles.bizEmoji}>📤</Text>
                            <View style={styles.bizInfo}>
                                <Text style={styles.bizCountry}>{t(language, 'yourBusinessLabel')}</Text>
                                <Text style={styles.bizName}>{t(language, 'startBlankUseOwnNumbers')}</Text>
                                <Text style={styles.bizDesc}>Upload a bank statement or add transactions yourself. No sample data.</Text>
                            </View>
                            <Icon name="chevron-right" size={18} color={Colors.primary} />
                        </TouchableOpacity>

                        <View style={styles.pickerDivider}>
                            <View style={styles.pickerDividerLine} />
                            <Text style={styles.pickerDividerText}>{t(language, 'orDivider')}</Text>
                            <View style={styles.pickerDividerLine} />
                        </View>

                        <Text style={styles.pickerSectionLabel}>{t(language, 'sectionPreviewSampleData')}</Text>
                        <Text style={styles.pickerSectionHint}>Every number below is fictional — see what a fully populated Quad360 looks like.</Text>
                        {/* One representative sample instead of a business
                            picked per country -- the country flags/names
                            used to imply localized content for each one,
                            when in reality only the LANGUAGE picker above
                            (English/Chinese/Hausa/Yoruba/Igbo) is actually
                            localized. A single sample plus an honest
                            language choice is more truthful than a long
                            list of countries that were only ever cosmetic. */}
                        {DEMO_BUSINESSES.slice(0, 1).map(biz => (
                            <TouchableOpacity key={biz.id} style={styles.bizCard} onPress={() => enterDemo(biz.id)}>
                                <Text style={styles.bizEmoji}>{biz.emoji}</Text>
                                <View style={styles.bizInfo}>
                                    {/* Currency, not the country name -- with
                                        only one sample business left, "NIGERIA"
                                        as an eyebrow read like the sample was
                                        still country-specific/localized. The
                                        currency symbol just labels what the
                                        numbers below are actually in. */}
                                    <Text style={styles.bizCountry}>{biz.currency}</Text>
                                    <Text style={styles.bizName}>{biz.businessName}</Text>
                                    <Text style={styles.bizDesc}>{biz.description}</Text>
                                </View>
                                <Icon name="chevron-right" size={18} color={Colors.primary} />
                            </TouchableOpacity>
                        ))}

                        <TouchableOpacity style={styles.switchBtn} onPress={() => setMode(isFirstLaunch ? 'owner-setup' : 'owner-login')}>
                            <Text style={styles.switchText}>{t(language, 'backArrow')}</Text>
                        </TouchableOpacity>
                    </View>
                </ScrollView>
            </SafeAreaView>
        );
    }

    // ── Reset PIN ─────────────────────────────────────────────────────────────
    if (mode === 'reset-pin') {
        return (
            <SafeAreaView style={styles.safe}>
                <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
                    {backToHomeLink}
                    <View style={styles.card}>
                        <Text style={styles.title}>
                            {resetIntent === 'verify-device' ? t(language, 'verifyThisDeviceTitle') : t(language, 'forgotYourPinTitle')}
                        </Text>
                        <Text style={styles.subtitle}>
                            {resetStep === 'request'
                                ? (resetIntent === 'verify-device'
                                    ? 'One-time check for a device that hasn\'t signed in before. Your PIN won\'t change.'
                                    : 'No problem. Follow the steps below and you\'ll be back in 2 minutes.')
                                : resetStep === 'complete-web'
                                ? 'Identity confirmed. Now set your new PIN.'
                                : resetStep === 'confirm-device'
                                ? 'Identity confirmed. Set a PIN to unlock this device.'
                                : 'Almost done — just check your email.'}
                        </Text>

                        {resetStep === 'request' && (
                            <>
                                <View style={styles.stepsBox}>
                                    <Text style={styles.stepsTitle}>{t(language, 'howItWorksTitle')}</Text>
                                    <Text style={styles.stepsItem}>1. Enter your account email below</Text>
                                    <Text style={styles.stepsItem}>2. We send a {resetIntent === 'verify-device' ? 'verification' : 'reset'} link to your email</Text>
                                    <Text style={styles.stepsItem}>3. Open the email on this device and tap the link</Text>
                                    <Text style={styles.stepsItem}>
                                        4. {resetIntent === 'verify-device'
                                            ? 'The link brings you back here to set a PIN for this device'
                                            : 'The link brings you back here to set your new PIN'}
                                    </Text>
                                </View>
                                <Field label={t(language, 'yourAccountEmailLabel')}>
                                    <TextInput style={styles.input} value={resetEmail} onChangeText={setResetEmail}
                                        placeholder="your@email.com" placeholderTextColor={Colors.muted}
                                        autoCapitalize="none" keyboardType="email-address" />
                                </Field>
                                <TouchableOpacity style={[styles.btn, resetSubmitting && styles.btnDisabled]}
                                    onPress={handleResetRequest} disabled={resetSubmitting}>
                                    {resetSubmitting
                                        ? <ActivityIndicator color="#fff" />
                                        : <Text style={styles.btnText}>
                                            {resetIntent === 'verify-device' ? t(language, 'sendVerificationLinkBtn') : t(language, 'sendResetLinkBtn')}
                                        </Text>}
                                </TouchableOpacity>
                            </>
                        )}

                        {resetStep === 'verify' && (
                            <>
                                <View style={styles.infoBox}>
                                    <Text style={styles.infoBoxTitle}>{t(language, 'checkYourEmailTitle')}</Text>
                                    <Text style={styles.infoText}>
                                        We sent a {resetIntent === 'verify-device' ? 'verification' : 'reset'} link to:{'\n'}
                                        <Text style={{ fontWeight: 'bold', color: Colors.textPrimary }}>{resetEmail}</Text>
                                    </Text>
                                    <View style={styles.infoSteps}>
                                        <Text style={styles.infoStep}>1. Open your email app now</Text>
                                        <Text style={styles.infoStep}>2. Find the email from Quad360</Text>
                                        <Text style={styles.infoStep}>3. Tap the link in the email</Text>
                                        <Text style={styles.infoStep}>4. It will bring you back here automatically</Text>
                                    </View>
                                    <Text style={styles.infoNote}>Link expires in 1 hour. Check your spam folder if you don't see it.</Text>
                                </View>
                                <View style={styles.stepsBox}>
                                    <Text style={styles.stepsTitle}>Reading that email on a different device, like a laptop?</Text>
                                    <Text style={styles.stepsItem}>Tapping the link there won't verify THIS device. Type the 6-digit code from the same email below instead — it works no matter where you read the email.</Text>
                                </View>
                                <Field label={t(language, 'codeFromEmailLabel')}>
                                    <TextInput style={styles.input} value={resetOtp} onChangeText={setResetOtp}
                                        placeholder="123456" placeholderTextColor={Colors.muted}
                                        keyboardType="number-pad" maxLength={8}
                                        onSubmitEditing={resetIntent === 'verify-device' ? handleDeviceVerifyOtp : handleResetVerify} />
                                </Field>
                                <TouchableOpacity style={[styles.btn, resetSubmitting && styles.btnDisabled]}
                                    onPress={resetIntent === 'verify-device' ? handleDeviceVerifyOtp : handleResetVerify} disabled={resetSubmitting}>
                                    {resetSubmitting
                                        ? <ActivityIndicator color="#fff" />
                                        : <Text style={styles.btnText}>{t(language, 'verifyCodeBtn')}</Text>}
                                </TouchableOpacity>
                                <TouchableOpacity style={styles.switchBtn} onPress={() => { setResetStep('request'); setResetOtp(''); }}>
                                    <Text style={styles.switchText}>{t(language, 'didntGetEmailTryAgainArrow')}</Text>
                                </TouchableOpacity>
                            </>
                        )}

                        {resetStep === 'complete-web' && (
                            <>
                                <Field label={t(language, 'newPinSixDigitsLabel')}>
                                    <TextInput style={styles.input} value={resetNewPin} onChangeText={setResetNewPin}
                                        placeholder="••••••" placeholderTextColor={Colors.muted}
                                        secureTextEntry keyboardType="number-pad" maxLength={6} />
                                </Field>
                                <Field label={t(language, 'confirmNewPin')}>
                                    <TextInput style={styles.input} value={resetConfirmPin} onChangeText={setResetConfirmPin}
                                        placeholder="••••••" placeholderTextColor={Colors.muted}
                                        secureTextEntry keyboardType="number-pad" maxLength={6} />
                                </Field>
                                <TouchableOpacity style={[styles.btn, resetSubmitting && styles.btnDisabled]}
                                    onPress={handleWebResetComplete} disabled={resetSubmitting}>
                                    {resetSubmitting
                                        ? <ActivityIndicator color="#fff" />
                                        : <Text style={styles.btnText}>{t(language, 'setNewPinBtn')}</Text>}
                                </TouchableOpacity>
                            </>
                        )}

                        {resetStep === 'confirm-device' && (
                            <>
                                <Field label={t(language, 'pinForThisDeviceLabel')}>
                                    <TextInput style={styles.input} value={resetNewPin} onChangeText={setResetNewPin}
                                        placeholder="••••••" placeholderTextColor={Colors.muted}
                                        keyboardType="number-pad" maxLength={6} />
                                </Field>
                                <Text style={{ fontSize: 12, color: Colors.textMuted, marginBottom: 16, marginTop: -8 }}>
                                    We've suggested a PIN above so you don't have to think one up — keep it, or type your own. Either way it just unlocks the app on this device; it doesn't need to match the PIN on your other devices.
                                </Text>
                                <TouchableOpacity style={[styles.btn, resetSubmitting && styles.btnDisabled]}
                                    onPress={handleDeviceVerifyComplete} disabled={resetSubmitting}>
                                    {resetSubmitting
                                        ? <ActivityIndicator color="#fff" />
                                        : <Text style={styles.btnText}>{t(language, 'confirmThisDeviceBtn')}</Text>}
                                </TouchableOpacity>
                            </>
                        )}

                        <TouchableOpacity style={styles.switchBtn}
                            onPress={() => { setMode('owner-login'); setResetStep('request'); setResetIntent('forgot-pin'); }}>
                            <Text style={styles.switchText}>{t(language, 'backToLoginArrow')}</Text>
                        </TouchableOpacity>
                    </View>
                </ScrollView>
            </SafeAreaView>
        );
    }

    // ── Join Team ─────────────────────────────────────────────────────────────
    if (mode === 'join-team') {
        return (
            <SafeAreaView style={styles.safe}>
                <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
                    {backToHomeLink}
                    <View style={styles.card}>
                        <Text style={styles.title}>{t(language, 'joinTeam')}</Text>

                        {!joinNeedsRecovery ? (
                            <>
                                <Text style={styles.subtitle}>{t(language, 'joinSubtitle')}</Text>

                                <Field label={t(language, 'yourEmail')}>
                                    <TextInput style={styles.input} value={joinEmail} onChangeText={setJoinEmail}
                                        placeholder="you@example.com" placeholderTextColor={Colors.muted}
                                        autoCapitalize="none" keyboardType="email-address" />
                                </Field>
                                <Field label={t(language, 'newPin')}>
                                    <TextInput style={styles.input} value={joinPin} onChangeText={setJoinPin}
                                        placeholder="••••••" placeholderTextColor={Colors.muted}
                                        secureTextEntry keyboardType="number-pad" maxLength={6} />
                                </Field>
                                <Field label={t(language, 'confirmPin')}>
                                    <TextInput style={styles.input} value={joinConfirm} onChangeText={setJoinConfirm}
                                        placeholder="••••••" placeholderTextColor={Colors.muted}
                                        secureTextEntry keyboardType="number-pad" maxLength={6} />
                                </Field>
                                <Field label={t(language, 'inviteCode')}>
                                    <TextInput style={[styles.input, styles.codeInput]}
                                        value={inviteCode} onChangeText={v => setInviteCode(v.toUpperCase())}
                                        placeholder="ABC123" placeholderTextColor={Colors.muted}
                                        autoCapitalize="characters" maxLength={6} />
                                </Field>

                                <TouchableOpacity style={[styles.btn, (joiningTeam || joinOtpSending) && styles.btnDisabled]} onPress={handleJoinTeam} disabled={joiningTeam || joinOtpSending}>
                                    {(joiningTeam || joinOtpSending)
                                        ? <ActivityIndicator color="#fff" />
                                        : <Text style={styles.btnText}>{t(language, 'joinTeamBtn')}</Text>
                                    }
                                </TouchableOpacity>
                                <TouchableOpacity style={styles.switchBtn} onPress={() => setMode(isFirstLaunch ? 'owner-setup' : 'owner-login')}>
                                    <Text style={styles.switchText}>{t(language, 'backToSignIn')}</Text>
                                </TouchableOpacity>
                            </>
                        ) : (
                            <>
                                <Text style={styles.subtitle}>
                                    We found an account for {joinEmail.trim()} from an earlier join attempt that didn't finish. Enter the verification code we just emailed you to finish joining.
                                </Text>

                                <Field label={t(language, 'verificationCodeLabel')}>
                                    <TextInput style={[styles.input, styles.codeInput]}
                                        value={joinOtp} onChangeText={setJoinOtp}
                                        placeholder="123456" placeholderTextColor={Colors.muted}
                                        keyboardType="number-pad" maxLength={8} />
                                </Field>

                                <TouchableOpacity style={[styles.btn, joinOtpSubmitting && styles.btnDisabled]} onPress={handleCompleteJoinWithOtp} disabled={joinOtpSubmitting}>
                                    {joinOtpSubmitting
                                        ? <ActivityIndicator color="#fff" />
                                        : <Text style={styles.btnText}>{t(language, 'verifyAndJoinBtn')}</Text>
                                    }
                                </TouchableOpacity>
                                <TouchableOpacity style={styles.switchBtn} onPress={handleRequestJoinRecoveryOtp} disabled={joinOtpSending}>
                                    <Text style={styles.switchText}>{joinOtpSending ? t(language, 'sendingEllipsis') : t(language, 'didntGetCodeResendArrow')}</Text>
                                </TouchableOpacity>
                                <TouchableOpacity style={styles.switchBtn} onPress={() => { setJoinNeedsRecovery(false); setJoinOtp(''); }}>
                                    <Text style={styles.switchText}>{t(language, 'backArrow')}</Text>
                                </TouchableOpacity>
                            </>
                        )}
                    </View>
                </ScrollView>
            </SafeAreaView>
        );
    }

    // ── Join as Lender ────────────────────────────────────────────────────────
    if (mode === 'join-lender') {
        return (
            <SafeAreaView style={styles.safe}>
                <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
                    {backToHomeLink}
                    <View style={styles.card}>
                        <Text style={styles.title}>{t(language, 'joinAsLenderTitle')}</Text>
                        <Text style={styles.brandTagline}>
                            Don't just receive SME loan applications. Understand the businesses behind them.
                        </Text>
                        <Text style={styles.subtitle}>
                            {t(language, 'joinLenderSubtitle')}
                        </Text>

                        <Field label={t(language, 'yourEmail')}>
                            <TextInput style={styles.input} value={lenderEmail} onChangeText={setLenderEmail}
                                placeholder="you@lender.com" placeholderTextColor={Colors.muted}
                                autoCapitalize="none" keyboardType="email-address" />
                        </Field>
                        <Field label={t(language, 'newPin')}>
                            <TextInput style={styles.input} value={lenderPin} onChangeText={setLenderPin}
                                placeholder="••••••" placeholderTextColor={Colors.muted}
                                secureTextEntry keyboardType="number-pad" maxLength={6} />
                        </Field>
                        <Field label={t(language, 'confirmPin')}>
                            <TextInput style={styles.input} value={lenderConfirm} onChangeText={setLenderConfirm}
                                placeholder="••••••" placeholderTextColor={Colors.muted}
                                secureTextEntry keyboardType="number-pad" maxLength={6} />
                        </Field>
                        <Field label={t(language, 'inviteCode')}>
                            <TextInput style={[styles.input, styles.codeInput]}
                                value={lenderInviteCode} onChangeText={v => setLenderInviteCode(v.toUpperCase())}
                                placeholder="ABC123" placeholderTextColor={Colors.muted}
                                autoCapitalize="characters" maxLength={6} />
                        </Field>

                        <TouchableOpacity style={[styles.btn, joiningLender && styles.btnDisabled]} onPress={handleJoinLender} disabled={joiningLender}>
                            {joiningLender
                                ? <ActivityIndicator color="#fff" />
                                : <Text style={styles.btnText}>{t(language, 'joinAsLenderTitle')}</Text>
                            }
                        </TouchableOpacity>
                        <TouchableOpacity style={styles.switchBtn} onPress={() => setMode(isFirstLaunch ? 'owner-setup' : 'owner-login')}>
                            <Text style={styles.switchText}>{t(language, 'backToSignIn')}</Text>
                        </TouchableOpacity>
                    </View>
                </ScrollView>
            </SafeAreaView>
        );
    }

    // ── Owner first-launch setup ──────────────────────────────────────────────
    if (mode === 'owner-setup') {
        // Shared across both layouts below -- the exact same fields, state,
        // and handlers either way, only the surrounding chrome differs.
        const languagePicker = (
            <>
                <Text style={styles.sectionLabel}>{t(setupLang, 'preferredLanguage')}</Text>
                <View style={styles.chipRow}>
                    {LANGUAGES.map(l => (
                        <TouchableOpacity key={l.code}
                            style={[styles.chip, setupLang === l.code && styles.chipActive]}
                            onPress={() => setSetupLang(l.code)}>
                            <Text style={[styles.chipText, setupLang === l.code && styles.chipTextActive]}>
                                {l.nativeLabel}
                            </Text>
                        </TouchableOpacity>
                    ))}
                </View>
            </>
        );

        const stepDots = (
            <View style={styles.stepDotsRow}>
                <View style={[styles.stepDot, setupStep >= 1 && styles.stepDotActive]} />
                <View style={[styles.stepDot, setupStep >= 2 && styles.stepDotActive]} />
            </View>
        );

        // Step 1 — Create your account: identity + the PIN that unlocks this
        // device, plus the one optional real password this screen has.
        const step1Fields = (
            <>
                {isDemoMode && (
                    <View style={styles.guestCarryoverNote}>
                        <Icon name="lock" size={13} color={Colors.primary} />
                        <Text style={styles.guestCarryoverNoteText}>
                            Your analysis is ready. Create your account to securely save it — you won't need to upload again.
                        </Text>
                    </View>
                )}
                {!isDemoMode && quickCheckSeed && (
                    <View style={styles.guestCarryoverNote}>
                        <Icon name="lock" size={13} color={Colors.primary} />
                        <Text style={styles.guestCarryoverNoteText}>
                            We'll bring the numbers from your 60-second Quick Health Check into your new account, so your Dashboard isn't starting from zero.
                        </Text>
                    </View>
                )}
                {useUsername ? (
                    <Field label={t(setupLang, 'usernameLabel')}>
                        <TextInput style={styles.input} value={username} onChangeText={setUsername}
                            placeholder="e.g. ngozi_fabrics" placeholderTextColor={Colors.muted}
                            autoCapitalize="none" autoCorrect={false} />
                    </Field>
                ) : (
                    <Field label={t(setupLang, 'email')}>
                        <TextInput style={styles.input} value={email} onChangeText={setEmail}
                            placeholder="admin@yourbusiness.com" placeholderTextColor={Colors.muted}
                            autoCapitalize="none" keyboardType="email-address" />
                    </Field>
                )}
                <TouchableOpacity onPress={() => setUseUsername(u => !u)} style={{ marginTop: -Spacing.sm, marginBottom: Spacing.sm }}>
                    <Text style={{ color: Colors.primary, fontSize: 13, fontWeight: '600' }}>
                        {useUsername ? t(setupLang, 'useEmailInsteadToggle') : t(setupLang, 'useUsernameInsteadToggle')}
                    </Text>
                </TouchableOpacity>
                {useUsername && (
                    <View style={styles.guestCarryoverNote}>
                        <Icon name="alert-triangle" size={13} color={Colors.primary} />
                        <Text style={styles.guestCarryoverNoteText}>
                            Every "forgot PIN" option in this app works by emailing you a code or link, so without an email there is no way to recover this account if the PIN is lost — write it down somewhere safe.
                        </Text>
                    </View>
                )}
                <Field label={t(setupLang, 'phoneNumberLabel')}>
                    <TextInput style={styles.input} value={phone} onChangeText={setPhone}
                        placeholder="+1 555 000 1234" placeholderTextColor={Colors.muted}
                        keyboardType="phone-pad" />
                </Field>
                <Field label={t(setupLang, 'createPin')}>
                    <RevealInput value={pin} onChangeText={setPin} placeholder="••••••"
                        visible={showPin} onToggleVisible={() => setShowPin(v => !v)}
                        keyboardType="number-pad" maxLength={6} />
                </Field>
                <Field label={t(setupLang, 'confirmPin')}>
                    <RevealInput value={confirmPin} onChangeText={setConfirm} placeholder="••••••"
                        visible={showConfirmPin} onToggleVisible={() => setShowConfirmPin(v => !v)}
                        keyboardType="number-pad" maxLength={6} />
                </Field>
                <Text style={styles.fieldHint}>Exactly 6 digits. This PIN only unlocks Quad360 on this device.</Text>

                {/* Optional -- the PIN above only ever unlocks THIS device;
                    a password set here works on any device (password, then
                    a typed email code, not a full reset). Asked now, not
                    just left for Settings, since this is the one moment
                    every signup passes through. */}
                <Field label={t(setupLang, 'backupPasswordOptionalLabel')}>
                    <RevealInput value={setupBackupPassword} onChangeText={setSetupBackupPassword} placeholder="Leave blank to skip"
                        visible={showBackupPassword} onToggleVisible={() => setShowBackupPassword(v => !v)} />
                </Field>
                {!!setupBackupPassword ? (
                    <View style={styles.strengthRow}>
                        <View style={styles.strengthTrack}>
                            <View style={[styles.strengthFill, { width: `${(backupPasswordStrength.score / 3) * 100}%`, backgroundColor: backupPasswordStrength.color }]} />
                        </View>
                        <Text style={[styles.strengthLabel, { color: backupPasswordStrength.color }]}>
                            {t(setupLang, backupPasswordStrength.label === 'Strong' ? 'strongLabel' : backupPasswordStrength.label === 'Fair' ? 'fairLabel' : 'weakLabel')}
                        </Text>
                    </View>
                ) : (
                    <Text style={styles.fieldHint}>At least 8 characters. Confirmed with an emailed code at sign-in, so it's never a lone credential.</Text>
                )}
                {!!setupBackupPassword && (
                    <Field label={t(setupLang, 'confirmBackupPasswordLabel')}>
                        <RevealInput value={setupBackupPasswordConfirm} onChangeText={setSetupBackupPasswordConfirm} placeholder="••••••••"
                            visible={showBackupPasswordConfirm} onToggleVisible={() => setShowBackupPasswordConfirm(v => !v)} />
                    </Field>
                )}

                <TouchableOpacity style={styles.btn} onPress={() => { if (validateStep1()) setSetupStep(2); }}>
                    <Text style={styles.btnText}>{t(setupLang, 'continueArrow')}</Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.switchBtn} onPress={() => { setEmailLoginEmail(email); setMode('recover'); }}>
                    <Text style={styles.switchText}>{t(setupLang, 'alreadyHaveAccountSignInArrow')}</Text>
                </TouchableOpacity>
                {/* This screen shows whenever this device has no saved profile
                    at all (isFirstLaunch), which also happens to a RETURNING
                    owner whose browser cleared its storage (private browsing,
                    an in-app browser like WhatsApp's, or a "clear data on
                    close" setting) -- to them this looks like being asked to
                    sign up again, not log in. The 'recover' screen above
                    (email + PIN) can't help them either: it depends on the
                    exact same wiped local storage. This skips straight to the
                    one path that doesn't -- an emailed sign-in link, no
                    password typed anywhere. */}
                <TouchableOpacity style={styles.switchBtn} onPress={() => {
                    setResetEmail(email); setResetNewPin(''); setResetConfirmPin(''); setResetOtp('');
                    setResetStep('request'); setResetIntent('verify-device'); setMode('reset-pin');
                }}>
                    <Text style={styles.switchText}>{t(setupLang, 'usedBeforeSignInLinkArrow')}</Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.demoBtn} onPress={() => setMode('demo-pick')}>
                    <Icon name="eye" size={13} color={Colors.primary} />
                    <Text style={styles.demoBtnText}>{t(setupLang, 'tryGuestModeBtn')}</Text>
                </TouchableOpacity>
            </>
        );

        // Step 2 — Set up your business: the profile that drives which
        // tools (Inventory, Recipe Costing, ...) show up later, plus the
        // actual account-creation submit.
        const step2Fields = (
            <>
                <Field label={t(setupLang, 'businessName')}>
                    <TextInput style={styles.input} value={business} onChangeText={setBusiness}
                        placeholder="Acme Corp" placeholderTextColor={Colors.muted} />
                </Field>

                {/* Currency picker — compact single row */}
                <Field label={t(setupLang, 'preferredCurrency')}>
                    <TouchableOpacity style={styles.currencyRow} onPress={() => setCurrencyModalOpen(true)}>
                        <Text style={styles.currencySelected}>
                            {CURRENCIES.find(c => c.value === currency)?.label ?? currency}
                        </Text>
                        <Icon name="chevron-down" size={16} color={Colors.muted} />
                    </TouchableOpacity>
                </Field>

                {/* Industry — drives which industry-specific tools show up later
                    (e.g. Recipe/Menu Item Costing only for Food Service), so it
                    doesn't clutter a retailer's or consultant's app. */}
                <Field label={t(setupLang, 'whatKindOfBusinessLabel')}>
                    {INDUSTRIES.map(ind => (
                        <TouchableOpacity
                            key={ind.value}
                            style={[styles.industryOption, industry === ind.value && styles.industryOptionActive]}
                            onPress={() => setIndustry(ind.value)}
                        >
                            <View style={styles.flex}>
                                <Text style={[styles.industryLabel, industry === ind.value && styles.industryLabelActive]}>{ind.label}</Text>
                                <Text style={styles.industryHint}>{ind.hint}</Text>
                            </View>
                            {industry === ind.value && <Icon name="check" size={16} color={Colors.primary} />}
                        </TouchableOpacity>
                    ))}
                </Field>

                {/* Business Type -- separate from Industry above (a Food
                    Service business and a Professional Services one can
                    each be Product/Service/Both), and specifically drives
                    whether Inventory shows up at all. Previously only
                    reachable post-signup via Settings, so a transport/
                    logistics company, a consultancy, or any other
                    service-only business defaulted to 'both' and saw
                    Inventory-only surfaces meant for a business that
                    actually carries stock. */}
                <Field label={t(setupLang, 'sellProductsServiceLabel')}>
                    {BUSINESS_TYPES.map(bt => (
                        <TouchableOpacity
                            key={bt.value}
                            style={[styles.industryOption, businessType === bt.value && styles.industryOptionActive]}
                            onPress={() => setBusinessType(bt.value)}
                        >
                            <View style={styles.flex}>
                                <Text style={[styles.industryLabel, businessType === bt.value && styles.industryLabelActive]}>{bt.label}</Text>
                                <Text style={styles.industryHint}>{bt.hint}</Text>
                            </View>
                            {businessType === bt.value && <Icon name="check" size={16} color={Colors.primary} />}
                        </TouchableOpacity>
                    ))}
                </Field>

                <TouchableOpacity style={styles.consentRow} onPress={() => setAgreedToTerms(v => !v)} activeOpacity={0.7}>
                    <View style={[styles.consentCheckbox, agreedToTerms && styles.consentCheckboxChecked]}>
                        {agreedToTerms && <Icon name="check" size={12} color="#fff" />}
                    </View>
                    <Text style={styles.consentText}>
                        {t(setupLang, 'agreeToThe')}{' '}
                        <Text style={styles.consentLink} onPress={() => navigate('privacy-policy')}>{t(setupLang, 'privacyPolicyLink')}</Text>
                    </Text>
                </TouchableOpacity>

                <TouchableOpacity style={[styles.btn, (submitting || !agreedToTerms) && styles.btnDisabled]} onPress={handleSetup} disabled={submitting || !agreedToTerms}>
                    {submitting
                        ? <ActivityIndicator color="#fff" />
                        : <Text style={styles.btnText}>{t(setupLang, 'createAccount')}</Text>
                    }
                </TouchableOpacity>
                <View style={styles.trustNoteRow}>
                    <Icon name="lock" size={11} color={Colors.textMuted} />
                    <Text style={styles.trustNote}>Your data is encrypted and stored securely. We never share your information.</Text>
                </View>
                <TouchableOpacity style={styles.switchBtn} onPress={() => setSetupStep(1)}>
                    <Text style={styles.switchText}>{t(setupLang, 'backArrow')}</Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.switchBtn} onPress={() => setMode('join-team')}>
                    <Text style={styles.switchText}>{t(setupLang, 'joiningTeam')}</Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.switchBtn} onPress={() => setMode('join-lender')}>
                    <Text style={styles.switchText}>{t(setupLang, 'areYouALenderJoinArrow')}</Text>
                </TouchableOpacity>
            </>
        );

        const formFields = setupStep === 1 ? step1Fields : step2Fields;

        const currencyModal = (
            <Modal visible={currencyModalOpen} transparent animationType="slide" onRequestClose={() => setCurrencyModalOpen(false)}>
                <TouchableOpacity style={styles.modalOverlay} activeOpacity={1} onPress={() => setCurrencyModalOpen(false)}>
                    <View style={[styles.currencyModal, constrainSheetWidth && styles.currencyModalWide]}>
                        <Text style={styles.currencyModalTitle}>{t(setupLang, 'selectCurrencyTitle')}</Text>
                        <ScrollView>
                            {CURRENCIES.map(c => (
                                <TouchableOpacity key={c.value} style={[styles.currencyOption, currency === c.value && styles.currencyOptionActive]}
                                    onPress={() => { setCurrency(c.value); setCurrencyCode(c.code); setCurrencyModalOpen(false); }}>
                                    <Text style={[styles.currencyOptionText, currency === c.value && { color: Colors.primary, fontWeight: '700' }]}>
                                        {c.label}
                                    </Text>
                                    {currency === c.value && <Icon name="check" size={16} color={Colors.primary} />}
                                </TouchableOpacity>
                            ))}
                        </ScrollView>
                    </View>
                </TouchableOpacity>
            </Modal>
        );

        // Wide web only -- narrow/native rendering (below) is completely
        // untouched by this branch.
        if (isWideWebSetup) {
            return (
                <SafeAreaView style={styles.safe}>
                    <View style={styles.splitShell}>
                        <View style={styles.splitBrand}>
                            {backToHomeLink}
                            <View style={styles.splitBrandMid}>
                                <Image source={require('../../assets/icon.png')} style={styles.splitLogo} />
                                <Text style={styles.splitTagline}>The Financial Intelligence Layer Between African Businesses and Capital</Text>
                                <Text style={styles.splitHeadline}>
                                    From business data to better decisions to better capital.
                                </Text>
                                <Text style={styles.splitSub}>
                                    Understand your business. Improve your financial health. Become financing-ready. Find the right capital.
                                </Text>
                            </View>
                            <View style={styles.socialProofSetup}>
                                <View style={styles.socialProofPill}>
                                    <Text style={styles.socialProofPillText}>{t(setupLang, 'builtForSMEsPill')}</Text>
                                </View>
                                <View style={styles.socialProofPill}>
                                    <Text style={styles.socialProofPillText}>{t(setupLang, 'dataStaysPrivatePill')}</Text>
                                </View>
                            </View>
                        </View>

                        <ScrollView ref={setupScrollRef} style={styles.splitFormPanel} contentContainerStyle={styles.splitFormPanelContent} keyboardShouldPersistTaps="handled">
                            <View style={styles.splitFormCard}>
                                {stepDots}
                                <Text style={styles.splitFormTitle}>{setupStep === 1 ? t(setupLang, 'createYourAccountTitle') : t(setupLang, 'setUpYourBusinessTitle')}</Text>
                                <Text style={[styles.subtitle, styles.splitFormSubtitle]}>{t(setupLang, 'setupSubtitle')}</Text>
                                {setupStep === 1 && languagePicker}
                                {formFields}
                            </View>
                        </ScrollView>
                    </View>
                    {currencyModal}
                </SafeAreaView>
            );
        }

        return (
            <SafeAreaView style={styles.safe}>
                <ScrollView ref={setupScrollRef} contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
                    {backToHomeLink}
                    <View style={styles.card}>
                        <View style={styles.brandHeader}>
                            <Image source={require('../../assets/icon.png')} style={styles.logoMark} />
                            <Text style={styles.wordmark}>{t(setupLang, 'appName')}</Text>
                            <Text style={styles.tagline}>{t(setupLang, 'appTagline')}</Text>
                        </View>
                        {stepDots}
                        <Text style={styles.screenTitle}>{setupStep === 1 ? t(setupLang, 'createYourAccountTitle') : t(setupLang, 'setUpYourBusinessTitle')}</Text>
                        <Text style={styles.subtitle}>{t(setupLang, 'setupSubtitle')}</Text>

                        {/* Social proof strip */}
                        {setupStep === 1 && (
                            <View style={styles.socialProofSetup}>
                                <View style={styles.socialProofPill}>
                                    <Text style={styles.socialProofPillText}>{t(setupLang, 'builtForSMEsPill')}</Text>
                                </View>
                                <View style={styles.socialProofPill}>
                                    <Text style={styles.socialProofPillText}>{t(setupLang, 'dataStaysPrivatePill')}</Text>
                                </View>
                            </View>
                        )}

                        {setupStep === 1 && languagePicker}
                        {formFields}
                    </View>
                </ScrollView>
                {currencyModal}
            </SafeAreaView>
        );
    }

    // ── Owner return login ────────────────────────────────────────────────────
    const loginFormFields = (
        <>
            {isLockedOut && timeRemaining !== null && timeRemaining > 0 && (
                <View style={styles.lockoutBanner}>
                    <Icon name="lock" size={14} color={Colors.danger} />
                    <Text style={styles.lockoutText}>
                        Too many failed attempts. Try again in {Math.floor(timeRemaining / 60)}:{String(timeRemaining % 60).padStart(2, '0')}
                    </Text>
                </View>
            )}

            {/* Switch Account — only appears once this device actually knows
                more than one account, so the ~100% of single-account devices
                see zero change here. */}
            {otherLocalAccounts.length > 0 && (
                <View style={styles.switchAccountBox}>
                    <Text style={styles.switchAccountTitle}>{t(language, 'switchAccountTitleLabel')}</Text>
                    {otherLocalAccounts.map(acct => (
                        <View key={acct.email} style={styles.switchAccountRow}>
                            <TouchableOpacity
                                style={styles.switchAccountRowMain}
                                onPress={() => {
                                    setSwitchTarget(switchTarget === acct.email ? null : acct.email);
                                    setSwitchPin('');
                                }}
                            >
                                <View style={styles.switchAccountAvatar}>
                                    <Text style={styles.switchAccountAvatarText}>{acct.businessName.trim().charAt(0).toUpperCase() || '?'}</Text>
                                </View>
                                <View style={{ flex: 1 }}>
                                    <Text style={styles.switchAccountName} numberOfLines={1}>{acct.businessName}</Text>
                                    <Text style={styles.switchAccountEmail} numberOfLines={1}>{accountDisplayName(acct.email)}</Text>
                                </View>
                                <Icon name={switchTarget === acct.email ? 'chevron-up' : 'chevron-down'} size={16} color={Colors.muted} />
                            </TouchableOpacity>
                            {switchTarget === acct.email && (
                                <View style={styles.switchAccountExpand}>
                                    <TextInput
                                        style={styles.switchAccountPinInput}
                                        placeholder="Enter PIN for this account"
                                        placeholderTextColor={Colors.muted}
                                        secureTextEntry keyboardType="number-pad" maxLength={6}
                                        value={switchPin} onChangeText={setSwitchPin}
                                        onSubmitEditing={() => handleSwitchAccount(acct.email)}
                                        autoFocus
                                    />
                                    <TouchableOpacity
                                        style={[styles.switchAccountBtn, switchSubmitting && styles.btnDisabled]}
                                        onPress={() => handleSwitchAccount(acct.email)}
                                        disabled={switchSubmitting}
                                    >
                                        {switchSubmitting
                                            ? <ActivityIndicator color="#fff" size="small" />
                                            : <Text style={styles.switchAccountBtnText}>{t(language, 'switchActionBtn')}</Text>
                                        }
                                    </TouchableOpacity>
                                </View>
                            )}
                        </View>
                    ))}
                    <Text style={styles.switchAccountHint}>
                        Adding a different account? Use the <Text style={{ color: Colors.primary }} onPress={() => setLoginMethod('email')}>Email tab</Text> below.
                    </Text>
                </View>
            )}

            {/* Login Method Tabs */}
            <View style={styles.methodTabRow}>
                <TouchableOpacity
                    style={[styles.methodTab, loginMethod === 'pin' && styles.methodTabActive]}
                    onPress={() => setLoginMethod('pin')}
                >
                    <Text style={[styles.methodTabText, loginMethod === 'pin' && styles.methodTabTextActive]}>{t(language, 'pinTabLabel')}</Text>
                </TouchableOpacity>
                <TouchableOpacity
                    style={[styles.methodTab, loginMethod === 'email' && styles.methodTabActive]}
                    onPress={() => setLoginMethod('email')}
                >
                    <Text style={[styles.methodTabText, loginMethod === 'email' && styles.methodTabTextActive]}>{t(language, 'email')}</Text>
                </TouchableOpacity>
            </View>

            {loginMethod === 'pin' ? (
                // PIN Login Form
                <>
                    <View style={styles.pinContainer}>
                        <View style={styles.pinInputWrap}>
                            <TextInput style={styles.pinInput}
                                placeholder="••••••" placeholderTextColor={Colors.muted}
                                secureTextEntry={!showReturnPin} keyboardType="number-pad" maxLength={6}
                                value={returnPin} onChangeText={setReturnPin}
                                onSubmitEditing={handleLogin} autoFocus />
                            <TouchableOpacity onPress={() => setShowReturnPin(v => !v)} style={styles.pinInputIconBtn} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                                <Icon name={showReturnPin ? 'eye-off' : 'eye'} size={17} color={Colors.textMuted} />
                            </TouchableOpacity>
                        </View>
                    </View>
                    <TouchableOpacity style={[styles.btn, submitting && styles.btnDisabled]} onPress={handleLogin} disabled={submitting}>
                        <Text style={styles.btnText}>{t(language, 'unlock')}</Text>
                    </TouchableOpacity>
                    {biometricEnabled && (
                        <TouchableOpacity
                            style={[styles.btn, { backgroundColor: 'transparent', borderWidth: 1, borderColor: Colors.primary, marginTop: 10 }]}
                            onPress={handleBiometricLogin}
                        >
                            <Text style={[styles.btnText, { color: Colors.primary }]}>{t(language, 'signInWithFaceIdBtn')}</Text>
                        </TouchableOpacity>
                    )}
                    <Text style={{ textAlign: 'center', color: Colors.muted, fontSize: 12, marginTop: 8 }}>
                        New device or browser? Use the <Text style={{ color: Colors.primary }} onPress={() => setLoginMethod('email')}>Email tab</Text> instead.
                    </Text>
                </>
            ) : (
                // Email Login Form
                <>
                    <Field label={t(language, 'emailAddressLabel')}>
                        <TextInput style={styles.input}
                            placeholder="your@email.com"
                            placeholderTextColor={Colors.muted}
                            autoCapitalize="none"
                            keyboardType="email-address"
                            value={emailLoginEmail}
                            onChangeText={setEmailLoginEmail}
                        />
                    </Field>
                    <Field label={t(language, 'pinTabLabel')}>
                        <RevealInput value={emailLoginPin} onChangeText={setEmailLoginPin} placeholder="••••••"
                            visible={showEmailLoginPin} onToggleVisible={() => setShowEmailLoginPin(v => !v)}
                            keyboardType="number-pad" maxLength={6} onSubmitEditing={handleEmailLogin} />
                    </Field>
                    <TouchableOpacity style={[styles.btn, submitting && styles.btnDisabled]} onPress={handleEmailLogin} disabled={submitting}>
                        {submitting
                            ? <ActivityIndicator color="#fff" />
                            : <Text style={styles.btnText}>{t(language, 'unlock')}</Text>
                        }
                    </TouchableOpacity>
                </>
            )}

            <TouchableOpacity style={styles.switchBtn} onPress={() => { setEmail(''); setBusiness(''); setPin(''); setConfirm(''); setMode('owner-setup'); }}>
                <Text style={styles.switchText}>{t(language, 'dontHaveAccountSignUpArrow')}</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.switchBtn} onPress={() => setMode('join-team')}>
                <Text style={styles.switchText}>{t(language, 'joiningTeam')}</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.switchBtn} onPress={() => setMode('join-lender')}>
                <Text style={styles.switchText}>{t(language, 'areYouALenderJoinArrow')}</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.resetBtn} onPress={() => {
                setResetEmail(''); setResetNewPin(''); setResetConfirmPin(''); setResetOtp(''); setResetStep('request');
                setResetIntent('forgot-pin'); setMode('reset-pin');
            }}>
                <Text style={styles.resetText}>{t(language, 'forgotPinResetMinutesArrow')}</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.switchBtn} onPress={() => {
                setPwLoginEmail(emailLoginEmail); setPwLoginPassword(''); setPwLoginStep('password');
                setMode('password-login');
            }}>
                <Text style={styles.switchText}>{t(language, 'newDeviceSignInWithBackupPasswordArrow')}</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.demoBtn} onPress={() => setMode('demo-pick')}>
                <Icon name="eye" size={13} color={Colors.primary} />
                <Text style={styles.demoBtnText}>{t(language, 'tryGuestModeFirstBtn')}</Text>
            </TouchableOpacity>
        </>
    );

    // Wide web only -- narrow/native rendering (below) is completely
    // untouched by this branch. Mirrors the owner-setup split layout above
    // so Log In carries the same brand panel as Sign Up instead of falling
    // back to a plain centered card just because this mode has no explicit
    // wide-web branch of its own.
    if (isWideWebSetup) {
        return (
            <SafeAreaView style={styles.safe}>
                <View style={styles.splitShell}>
                    <View style={styles.splitBrand}>
                        {backToHomeLink}
                        <View style={styles.splitBrandMid}>
                            <Image source={require('../../assets/icon.png')} style={styles.splitLogo} />
                            <Text style={styles.splitTagline}>The Financial Intelligence Layer Between African Businesses and Capital</Text>
                            <Text style={styles.splitHeadline}>
                                From business data to better decisions to better capital.
                            </Text>
                            <Text style={styles.splitSub}>
                                Understand your business. Improve your financial health. Become financing-ready. Find the right capital.
                            </Text>
                        </View>
                        <View style={styles.socialProofSetup}>
                            <View style={styles.socialProofPill}>
                                <Text style={styles.socialProofPillText}>{t(language, 'builtForSMEsPill')}</Text>
                            </View>
                            <View style={styles.socialProofPill}>
                                <Text style={styles.socialProofPillText}>{t(language, 'dataStaysPrivatePill')}</Text>
                            </View>
                        </View>
                    </View>

                    <ScrollView style={styles.splitFormPanel} contentContainerStyle={styles.splitFormPanelContent} keyboardShouldPersistTaps="handled">
                        <View style={styles.splitFormCard}>
                            <Text style={styles.splitFormTitle}>{t(language, 'welcomeBackTitle')}</Text>
                            <Text style={[styles.subtitle, styles.splitFormSubtitle]}>{t(language, 'loginSubtitle')}</Text>
                            {loginFormFields}
                        </View>
                    </ScrollView>
                </View>
            </SafeAreaView>
        );
    }

    return (
        <SafeAreaView style={styles.safe}>
            <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
                {backToHomeLink}
                <View style={styles.card}>
                    <View style={styles.brandHeader}>
                        <Image source={require('../../assets/icon.png')} style={styles.logoMark} />
                        <Text style={styles.wordmark}>{t(language, 'appName')}</Text>
                        <Text style={styles.tagline}>{t(language, 'appTagline')}</Text>
                    </View>
                    <Text style={styles.screenTitle}>{t(language, 'welcomeBackTitle')}</Text>
                    <Text style={styles.subtitle}>{t(language, 'loginSubtitle')}</Text>

                    {/* Social proof strip */}
                    <View style={styles.socialProof}>
                        <View style={styles.socialProofAvatars}>
                            {['🇳🇬','🇿🇦','🇰🇪','🇬🇭','🇬🇧'].map((flag, i) => (
                                <View key={i} style={[styles.avatar, { marginLeft: i === 0 ? 0 : -8 }]}>
                                    <Text style={styles.avatarFlag}>{flag}</Text>
                                </View>
                            ))}
                        </View>
                        <Text style={styles.socialProofText}>{t(language, 'builtForSMEsPill')}</Text>
                    </View>

                    {loginFormFields}
                </View>
            </ScrollView>
        </SafeAreaView>
    );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
    return (
        <View style={styles.group}>
            <Text style={styles.label}>{label}</Text>
            {children}
        </View>
    );
}

// A masked text input with a show/hide eye icon -- same input used for
// every PIN and the one real password on this screen, just with a way to
// check what you typed before submitting instead of trusting dots alone.
function RevealInput({ value, onChangeText, placeholder, visible, onToggleVisible, maxLength, keyboardType, onSubmitEditing, autoFocus }: {
    value: string;
    onChangeText: (v: string) => void;
    placeholder: string;
    visible: boolean;
    onToggleVisible: () => void;
    maxLength?: number;
    keyboardType?: 'number-pad' | 'default';
    onSubmitEditing?: () => void;
    autoFocus?: boolean;
}) {
    return (
        <View style={styles.inputWrap}>
            <TextInput
                style={[styles.input, styles.inputHasIcon]}
                value={value} onChangeText={onChangeText}
                placeholder={placeholder} placeholderTextColor={Colors.muted}
                secureTextEntry={!visible}
                autoCapitalize="none" autoCorrect={false}
                keyboardType={keyboardType}
                maxLength={maxLength}
                onSubmitEditing={onSubmitEditing}
                autoFocus={autoFocus}
            />
            <TouchableOpacity onPress={onToggleVisible} style={styles.inputIconBtn} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                <Icon name={visible ? 'eye-off' : 'eye'} size={16} color={Colors.textMuted} />
            </TouchableOpacity>
        </View>
    );
}

const styles = StyleSheet.create({
    safe:   { flex: 1, backgroundColor: Colors.bg },
    scroll: { flexGrow: 1, justifyContent: 'center', padding: 20 },
    backLink: {
        flexDirection: 'row', alignItems: 'center', gap: 6,
        width: '100%', maxWidth: 480, alignSelf: 'center', marginBottom: 14,
    },
    backLinkText: { fontSize: 12.5, color: Colors.textMuted, fontWeight: '600' },
    card: {
        backgroundColor: Colors.surface, borderRadius: Radius.lg, padding: Spacing.xxl,
        borderWidth: 1, borderColor: Colors.border,
        width: '100%', maxWidth: 480, alignSelf: 'center',
        ...Shadow.lg,
    },
    logo:     { width: 80, height: 80, alignSelf: 'center', borderRadius: Radius.lg, marginBottom: 8, ...Shadow.md },
    title:    { fontSize: 26, fontWeight: 'bold', color: Colors.textPrimary, textAlign: 'center' },
    brandTagline: { fontSize: 12.5, color: Colors.primary, textAlign: 'center', fontStyle: 'italic', lineHeight: 17, marginTop: 2, marginBottom: 6 },
    subtitle: { fontSize: 13, color: Colors.textMuted, textAlign: 'center', marginBottom: 20, marginTop: 4 },

    // Sign In / Create Account header -- Q mark, wordmark, one-line
    // tagline, then the screen's own headline. Added alongside (not
    // replacing) logo/title/brandTagline above, which every other mode on
    // this screen (Recover, Join Team, Reset PIN, ...) still renders as-is.
    brandHeader: { alignItems: 'center', marginBottom: 4 },
    logoMark: { width: 52, height: 52, borderRadius: Radius.md, marginBottom: 10, ...Shadow.sm },
    wordmark: { fontSize: 20, fontWeight: '800', color: Colors.textPrimary, letterSpacing: -0.2 },
    tagline: { fontSize: 12.5, color: Colors.textMuted, textAlign: 'center', marginTop: 2 },
    screenTitle: { fontSize: 23, fontWeight: '800', color: Colors.textPrimary, textAlign: 'center', marginTop: 18 },

    stepDotsRow: { flexDirection: 'row', justifyContent: 'center', gap: 6, marginTop: 14 },
    stepDot: { width: 22, height: 4, borderRadius: 2, backgroundColor: Colors.border },
    stepDotActive: { backgroundColor: Colors.primary },

    // Eye-icon reveal toggle, shared by every PIN field and the one real
    // password field on this screen (see RevealInput).
    inputWrap: { position: 'relative', justifyContent: 'center' },
    inputHasIcon: { paddingRight: 44 },
    inputIconBtn: { position: 'absolute', right: 2, top: 0, bottom: 0, width: 38, alignItems: 'center', justifyContent: 'center' },
    pinInputWrap: { position: 'relative', justifyContent: 'center' },
    pinInputIconBtn: { position: 'absolute', right: 10, top: 0, bottom: 0, justifyContent: 'center' },

    fieldHint: { fontSize: 11, color: Colors.textMuted, lineHeight: 15, marginTop: -8, marginBottom: 14 },
    strengthRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: -8, marginBottom: 14 },
    strengthTrack: { flex: 1, height: 4, borderRadius: 2, backgroundColor: Colors.border, overflow: 'hidden' },
    strengthFill: { height: '100%', borderRadius: 2 },
    strengthLabel: { fontSize: 11, fontWeight: '700' },

    // Wide-web-only split layout for owner-setup (see isWideWebSetup) --
    // reuses the same Colors tokens as the rest of the app, so it follows
    // whichever theme (dark / warm-paper) the device already has set,
    // rather than a fixed palette of its own.
    splitShell: { flex: 1, flexDirection: 'row' },
    splitBrand: {
        width: '42%', maxWidth: 480, minWidth: 360,
        backgroundColor: Colors.surface, borderRightWidth: 1, borderRightColor: Colors.border,
        padding: 48, justifyContent: 'space-between',
    },
    splitBrandMid: { flex: 1, justifyContent: 'center' },
    splitLogo: { width: 56, height: 56, borderRadius: Radius.lg, marginBottom: 12, ...Shadow.md },
    splitTagline: { fontSize: 12.5, fontWeight: '600', color: Colors.textMuted, marginBottom: 16 },
    splitHeadline: { fontSize: 32, fontWeight: '800', color: Colors.textPrimary, lineHeight: 40, marginBottom: 16 },
    splitSub: { fontSize: 15, color: Colors.textSecondary, lineHeight: 23, maxWidth: 420 },
    splitFormPanel: { flex: 1, backgroundColor: Colors.bg },
    splitFormPanelContent: { flexGrow: 1, justifyContent: 'center', padding: 56 },
    splitFormCard: { maxWidth: 440, width: '100%', alignSelf: 'center' },
    splitFormTitle: { fontSize: 25, fontWeight: '800', color: Colors.textPrimary, marginBottom: 2 },
    splitFormSubtitle: { textAlign: 'left', marginTop: 0, marginBottom: 24 },

    group: { marginBottom: 14 },
    label: { fontSize: 12, fontWeight: '600', color: Colors.textSecondary, marginBottom: 6 },
    input: {
        backgroundColor: Colors.bg, borderColor: Colors.border, borderWidth: 1,
        borderRadius: Radius.md, paddingHorizontal: 14, paddingVertical: 13,
        color: Colors.textPrimary, fontSize: 15, minHeight: 48,
    },
    codeInput: { fontSize: 20, letterSpacing: 8, textAlign: 'center', fontWeight: 'bold' },

    sectionLabel: { fontSize: 12, fontWeight: '600', color: Colors.textSecondary, marginBottom: 8, marginTop: 4 },

    chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 16 },
    chip:         { paddingHorizontal: 12, paddingVertical: 7, borderWidth: 1, borderColor: Colors.border, borderRadius: Radius.pill, backgroundColor: Colors.bg },
    chipActive:   { borderColor: Colors.primary, backgroundColor: Colors.primary + '22' },
    chipText:     { fontSize: 12, color: Colors.textMuted },
    chipTextActive: { color: Colors.primary, fontWeight: '600' },

    currencyRow: {
        flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
        borderWidth: 1, borderColor: Colors.border, borderRadius: 10,
        backgroundColor: Colors.bg, paddingHorizontal: 14, paddingVertical: 13,
    },
    currencySelected: { fontSize: 14, color: Colors.textPrimary, fontWeight: '600' },

    flex: { flex: 1 },
    industryOption: {
        flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
        borderWidth: 1, borderColor: Colors.border, borderRadius: 10,
        backgroundColor: Colors.bg, paddingHorizontal: 14, paddingVertical: 12, marginBottom: 8,
    },
    industryOptionActive: { borderColor: Colors.primary, backgroundColor: Colors.primary + '15' },
    industryLabel: { fontSize: 13.5, fontWeight: '600', color: Colors.textPrimary },
    industryLabelActive: { color: Colors.primary },
    industryHint: { fontSize: 11, color: Colors.muted, marginTop: 2, lineHeight: 15 },
    modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end' },
    currencyModal: {
        backgroundColor: Colors.surface, borderTopLeftRadius: 18, borderTopRightRadius: 18,
        paddingTop: 16, paddingHorizontal: 16, maxHeight: '60%',
        ...Shadow.md,
    },
    currencyModalWide: { maxWidth: 440, width: '100%', alignSelf: 'center' },
    currencyModalTitle: { fontSize: 16, fontWeight: '700', color: Colors.textPrimary, marginBottom: 12, textAlign: 'center' },
    currencyOption: {
        flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
        paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: Colors.border,
    },
    currencyOptionActive: { backgroundColor: Colors.primary + '11', marginHorizontal: -16, paddingHorizontal: 16 },
    currencyOptionText: { fontSize: 14, color: Colors.textPrimary },

    demoRow: { flexDirection: 'row', gap: 10, marginBottom: 20 },
    demoOpt: {
        flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderColor: Colors.border,
        borderRadius: 10, padding: 12, marginBottom: 10, backgroundColor: Colors.bg,
    },
    demoOptActive:     { borderColor: Colors.primary, backgroundColor: Colors.primary + '22' },
    demoOptText:       { fontSize: 13, fontWeight: '600', color: Colors.textSecondary, marginBottom: 4 },
    demoOptTextActive: { color: Colors.primary },
    demoOptSub:        { fontSize: 10, color: Colors.textMuted, textAlign: 'center', lineHeight: 14 },

    demoFooter: { marginTop: 24, marginBottom: 32, alignItems: 'center', padding: 20, backgroundColor: '#1e3a5f', borderRadius: 16, borderWidth: 1, borderColor: '#3b82f6' },
    demoFooterText: { color: '#93c5fd', fontSize: 13, marginBottom: 4 },
    demoFooterSub: { color: Colors.textPrimary, fontSize: 15, fontWeight: '600', marginBottom: 12 },
    demoSignupBtn: { backgroundColor: Colors.primary, paddingHorizontal: 24, paddingVertical: 12, borderRadius: 10 },
    demoSignupBtnText: { color: Colors.textPrimary, fontWeight: 'bold', fontSize: 14 },

    pinContainer: { alignItems: 'center', marginVertical: 24 },
    pinInput: {
        backgroundColor: Colors.bg, borderColor: Colors.border, borderWidth: 1,
        borderRadius: 10, paddingHorizontal: 24, paddingVertical: 14,
        color: Colors.textPrimary, fontSize: 28, letterSpacing: 12,
        textAlign: 'center', width: 180,
    },

    btn:        { backgroundColor: Colors.primary, paddingVertical: 15, minHeight: 50, justifyContent: 'center', borderRadius: Radius.md, alignItems: 'center', marginTop: 4, ...Shadow.sm },
    btnDisabled: { opacity: 0.6 },
    btnText:    { color: '#fff', fontWeight: 'bold', fontSize: 15 },
    switchBtn:  { paddingVertical: 14, alignItems: 'center' },
    switchText: { color: Colors.primary, fontSize: 13 },
    resetBtn:   { paddingVertical: 10, alignItems: 'center' },
    resetText:  { color: Colors.danger, fontSize: 12 },
    trustNoteRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5, marginTop: 10 },
    trustNote:  { fontSize: 11, color: Colors.textMuted, textAlign: 'center', lineHeight: 16 },

    consentRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 9, marginTop: 6, marginBottom: 10 },
    consentCheckbox: {
        width: 18, height: 18, borderRadius: 4, borderWidth: 1.5, borderColor: Colors.border,
        alignItems: 'center', justifyContent: 'center', marginTop: 1,
    },
    consentCheckboxChecked: { backgroundColor: Colors.primary, borderColor: Colors.primary },
    consentText: { flex: 1, fontSize: 12.5, color: Colors.textSecondary, lineHeight: 17 },
    consentLink: { color: Colors.primary, fontWeight: '700' },

    stepsBox: {
        backgroundColor: Colors.bg, borderRadius: 10, padding: 14, marginBottom: 16,
        borderWidth: 1, borderColor: Colors.border,
    },
    stepsTitle: { fontSize: 12, fontWeight: '700', color: Colors.textMuted, marginBottom: 8, textTransform: 'uppercase', letterSpacing: 0.5 },
    stepsItem:  { fontSize: 13, color: Colors.textSecondary, lineHeight: 22 },

    infoBox: {
        backgroundColor: 'rgba(0,102,204,0.08)', borderWidth: 1, borderColor: Colors.primary,
        borderRadius: 12, padding: 16, marginBottom: 16,
    },
    infoBoxTitle: { fontSize: 16, fontWeight: '700', color: Colors.textPrimary, marginBottom: 8, textAlign: 'center' },
    infoText:     { fontSize: 13, color: Colors.textSecondary, lineHeight: 20, textAlign: 'center', marginBottom: 12 },
    infoSteps:    { backgroundColor: Colors.surface, borderRadius: 8, padding: 12, marginBottom: 10 },
    infoStep:     { fontSize: 13, color: Colors.textSecondary, lineHeight: 24 },
    infoNote:     { fontSize: 11, color: Colors.textMuted, textAlign: 'center', fontStyle: 'italic' },

    lockoutBanner: {
        flexDirection: 'row', alignItems: 'center', gap: 8,
        backgroundColor: Colors.danger + '18', borderWidth: 1, borderColor: Colors.danger,
        borderRadius: Radius.md, padding: 12, marginBottom: 16,
    },
    lockoutText: { flex: 1, color: Colors.danger, fontSize: 13, fontWeight: '600' },

    switchAccountBox: {
        backgroundColor: Colors.bg, borderWidth: 1, borderColor: Colors.border,
        borderRadius: Radius.md, padding: 10, marginBottom: 16, gap: 4,
    },
    switchAccountTitle: {
        fontSize: 11, fontWeight: '700', color: Colors.textMuted,
        textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 2, paddingHorizontal: 2,
    },
    switchAccountRow: { borderRadius: Radius.sm, overflow: 'hidden' },
    switchAccountRowMain: {
        flexDirection: 'row', alignItems: 'center', gap: 10,
        paddingVertical: 8, paddingHorizontal: 4,
    },
    switchAccountAvatar: {
        width: 32, height: 32, borderRadius: 16, backgroundColor: Colors.primary + '22',
        alignItems: 'center', justifyContent: 'center',
    },
    switchAccountAvatarText: { fontSize: 14, fontWeight: '700', color: Colors.primary },
    switchAccountName: { fontSize: 13.5, fontWeight: '600', color: Colors.textPrimary },
    switchAccountEmail: { fontSize: 11.5, color: Colors.textMuted, marginTop: 1 },
    switchAccountExpand: {
        flexDirection: 'row', alignItems: 'center', gap: 8,
        paddingHorizontal: 4, paddingBottom: 10,
    },
    switchAccountPinInput: {
        flex: 1, borderWidth: 1, borderColor: Colors.border, borderRadius: Radius.sm,
        paddingVertical: 8, paddingHorizontal: 10, fontSize: 14, color: Colors.textPrimary,
        backgroundColor: Colors.surface,
    },
    switchAccountBtn: {
        backgroundColor: Colors.primary, borderRadius: Radius.sm,
        paddingVertical: 8, paddingHorizontal: 16, alignItems: 'center', justifyContent: 'center',
    },
    switchAccountBtnText: { color: '#fff', fontWeight: '700', fontSize: 13 },
    switchAccountHint: { fontSize: 11, color: Colors.textMuted, paddingHorizontal: 2, paddingTop: 2 },

    // Segmented control — a pill-shaped track with a solid active segment
    // reads as one deliberate control, unlike the flat two-button row this
    // replaced (which also happened to hardcode colors outside the theme).
    methodTabRow: {
        flexDirection: 'row',
        backgroundColor: Colors.bg,
        borderRadius: Radius.md,
        borderWidth: 1,
        borderColor: Colors.border,
        padding: 4,
        marginBottom: 16,
        gap: 4,
    },
    methodTab: {
        flex: 1,
        paddingVertical: 10,
        borderRadius: Radius.sm,
        alignItems: 'center',
    },
    methodTabActive: {
        backgroundColor: Colors.primary,
        ...Shadow.sm,
    },
    methodTabText: {
        fontSize: 13,
        fontWeight: '700',
        color: Colors.textMuted,
    },
    methodTabTextActive: {
        color: '#fff',
    },

    demoBtn: {
        flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
        marginTop: 12, paddingVertical: 12, borderRadius: Radius.md,
        borderWidth: 1, borderColor: Colors.primary, backgroundColor: 'transparent',
    },
    demoBtnText: { color: Colors.primary, fontWeight: '600', fontSize: 13 },

    guestCarryoverNote: {
        flexDirection: 'row', alignItems: 'flex-start', gap: 8,
        backgroundColor: Colors.primary + '15', borderWidth: 1, borderColor: Colors.primary,
        borderRadius: Radius.md, padding: 12, marginBottom: 16,
    },
    guestCarryoverNoteText: { flex: 1, color: Colors.textPrimary, fontSize: 12.5, lineHeight: 18 },

    newDeviceBanner: {
        flexDirection: 'row', alignItems: 'flex-start',
        backgroundColor: Colors.primary + '18', borderWidth: 1,
        borderColor: Colors.primary, borderRadius: Radius.lg,
        padding: 14, marginBottom: 20, gap: 10,
    },
    newDeviceText: { flex: 1, fontSize: 13, color: Colors.textSecondary, lineHeight: 20 },

    socialProof: {
        flexDirection: 'row', alignItems: 'center', gap: 10,
        backgroundColor: Colors.bg, borderRadius: 10, padding: 10,
        marginBottom: 16, borderWidth: 1, borderColor: Colors.border,
    },
    socialProofAvatars: { flexDirection: 'row' },
    avatar: {
        width: 28, height: 28, borderRadius: 14,
        backgroundColor: Colors.surface, borderWidth: 1.5,
        borderColor: Colors.bg, alignItems: 'center', justifyContent: 'center',
    },
    avatarFlag:      { fontSize: 14 },
    socialProofText: { flex: 1, fontSize: 11, color: Colors.textMuted, fontWeight: '500' },

    socialProofSetup: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 16 },
    socialProofPill:  {
        backgroundColor: Colors.bg, borderRadius: 20,
        paddingHorizontal: 10, paddingVertical: 5,
        borderWidth: 1, borderColor: Colors.border,
    },
    socialProofPillText: { fontSize: 11, color: Colors.textMuted, fontWeight: '500' },

    bizCard: {
        flexDirection: 'row', alignItems: 'center', backgroundColor: Colors.bg,
        borderRadius: 12, padding: 14, marginBottom: 10,
        borderWidth: 1, borderColor: Colors.border,
    },
    bizEmoji:   { fontSize: 28, marginRight: 12 },
    bizInfo:    { flex: 1 },
    bizCountry: { fontSize: 11, fontWeight: '700', color: Colors.primary, textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 2 },
    bizName:    { fontSize: 14, fontWeight: '700', color: Colors.textPrimary, marginBottom: 2 },
    bizDesc:    { fontSize: 11, color: Colors.textMuted },
    bizArrow: { fontSize: 18, color: Colors.primary, marginLeft: 8 },

    pickerSectionLabel: { fontSize: 11, fontWeight: '800', color: Colors.textMuted, letterSpacing: 0.6, marginTop: 4, marginBottom: 8 },
    pickerSectionHint: { fontSize: 11.5, color: Colors.textMuted, marginBottom: 10, lineHeight: 16 },
    pickerDivider: { flexDirection: 'row', alignItems: 'center', marginVertical: 18, gap: 10 },
    pickerDividerLine: { flex: 1, height: 1, backgroundColor: Colors.border },
    pickerDividerText: { fontSize: 11, fontWeight: '700', color: Colors.textMuted },
});
