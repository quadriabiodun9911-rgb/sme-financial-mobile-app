import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
    SafeAreaView, ScrollView, View, Text, TextInput,
    TouchableOpacity, StyleSheet, Modal, Share, Platform, useWindowDimensions, Linking, findNodeHandle,
} from 'react-native';
import { useApp } from '../contexts/AppContext';
import { Colors, ColorThemeMode, getColorThemeMode, setColorThemeMode } from '../theme/colors';
import Header from '../components/Header';
import FooterNav from '../components/FooterNav';
import DateInput from '../components/DateInput';
import { BusinessSettings } from '../types';
import { t, LANGUAGES } from '../utils/i18n';
import { generateAccountantReportCSV } from '../utils/finance';
import { Config } from '../config';
import { openSupportChat } from '../utils/whatsappIntegration';
import { showAlert, confirmAction } from '../utils/webAlert';
import Icon, { IconName } from '../components/ui/Icon';
import { Radius, Shadow, Spacing } from '../theme/tokens';
import { trackDataExported } from '../utils/analytics';
import { auditEvents } from '../utils/auditLog';
import { localDateStr } from '../utils/localDate';
import { PRIMARY_GOAL_OPTIONS } from '../utils/primaryGoals';
import { auditDataIntegrity } from '../utils/dataIntegrity';
import { canManageTeam, canManagePaymentSettings, canDeleteBusinessData } from '../utils/rolePermissions';
import { PRO_MONTHLY_PRICE_LABEL } from '../utils/subscription';
import PinConfirmModal from '../components/PinConfirmModal';
import { PaymentProvider, savePaymentSecret, deletePaymentSecret, getConnectedProviders } from '../utils/paymentSecrets';
import {
    AccountingProvider, AccountingConnectionInfo,
    getAccountingConnectionStatus, connectAccountingProvider, disconnectAccountingProvider,
    fetchAndReconcileAccountingTransactions, categorizeAccountingRows, saveCategoryMapping, UnmappedExternalCategory,
} from '../utils/accountingSync';
import { ExistingSyncedTransaction } from '../utils/transactionDedup';
import { joinBusinessInviteWithCode, isBiometricLoginEnabled, enableBiometricLogin, disableBiometricLogin, verifyPin } from '../utils/storage';
import { MonoConnectionInfo, getMonoConnectionStatus, connectMonoAccount, disconnectMonoAccount, fetchAndReconcileMonoTransactions } from '../utils/monoConnect';
import { setBackupPassword, deleteBackupPassword, getBackupPasswordStatus } from '../utils/backupPassword';
import { WhatsAppLinkStatus, WHATSAPP_BOT_NUMBER, getWhatsAppLinkStatus, createWhatsAppLinkRequest, disconnectWhatsApp } from '../utils/whatsappTransactions';
import CurrencyAccountsModal from '../components/CurrencyAccountsModal';
import { computeCurrencyAccountsTotal } from '../utils/foreignCurrency';

const ROLE_BADGE_COLOR: Record<string, string> = {
    admin: Colors.expense,
    accountant: Colors.primary,
    manager: Colors.secondary,
    external_accountant: Colors.asset,
    staff: Colors.warning,
    viewer: Colors.textMuted,
};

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

const BUSINESS_TYPES: { label: string; value: BusinessSettings['businessType'] }[] = [
    { label: 'Product', value: 'product' },
    { label: 'Service', value: 'service' },
    { label: 'Both',    value: 'both'    },
];

const INDUSTRIES: { label: string; value: NonNullable<BusinessSettings['industry']> }[] = [
    { label: '🏬 Retail / Wholesale', value: 'retail' },
    { label: '🍽️ Food Service', value: 'food-service' },
    { label: '🏭 Manufacturing', value: 'manufacturing' },
    { label: '💼 Professional Services', value: 'professional-services' },
    { label: '🏢 General / Other', value: 'general' },
];

const LEGAL_ENTITY_TYPES: { label: string; value: NonNullable<BusinessSettings['legalEntityType']> }[] = [
    { label: 'Sole Proprietorship', value: 'sole-proprietorship' },
    { label: 'Partnership', value: 'partnership' },
    { label: 'LLC / Limited Company', value: 'llc' },
    { label: 'Corporation', value: 'corporation' },
    { label: 'Nonprofit', value: 'nonprofit' },
];

export default function SettingsScreen() {
    // Modal renders via a portal on web, outside App.tsx's width constraint --
    // see FooterNav.tsx for the reference fix. Applied here to the bottom
    // sheets so they don't stretch full-bleed on desktop.
    const { width: windowWidth } = useWindowDimensions();
    const constrainSheetWidth = Platform.OS === 'web' && windowWidth >= 720;

    const {
        settings, updateSettings, setCurrentScreen, navigate, navParams,
        changePin, exportData, importData, clearData, resetBusinessData, deleteAccount, logout,
        userRole, teamMembers, inviteMember, removeMember, refreshTeam,
        language, setLanguage,
        transactions, addTransaction, updateTransaction, user, updateProfile,
        finance, assets, loans, isDemoMode,
        invoices, bills, inventory, goals, budgets, accounts, journalEntries, staff,
        currencyAccounts, locations,
    } = useApp() as ReturnType<typeof useApp>;

    // "Export Data" in the More menu used to just open this screen with no
    // way to tell it apart from tapping "Settings" itself -- this scrolls to
    // and force-opens the Data & Backup section instead, the same
    // deep-link-then-scroll pattern BeforeYouDecideContent uses for its own
    // navParams.decideFocusTool.
    const scrollRef = useRef<ScrollView>(null);
    const dataBackupRef = useRef<View>(null);
    useEffect(() => {
        if (!navParams?.openDataBackup) return;
        const timer = setTimeout(() => {
            const scrollNode = findNodeHandle(scrollRef.current);
            if (!scrollNode) return;
            dataBackupRef.current?.measureLayout(
                scrollNode,
                (_x, y) => scrollRef.current?.scrollTo({ y: Math.max(0, y - 16), animated: true }),
                () => {},
            );
        }, 150);
        return () => clearTimeout(timer);
    }, [navParams?.openDataBackup]);

    // Drives the Data & Backup card below -- it must never claim data is
    // safely backed up while records it can't actually decrypt are sitting
    // in the account (see DataIntegrityScreen). Skipped in demo mode, whose
    // sample data was never encrypted and would always read as broken.
    const integrityIssueCount = useMemo(
        () => isDemoMode ? 0 : auditDataIntegrity({ transactions, invoices, bills, assets, inventory, goals, loans, budgets, accounts, journalEntries, staff }).length,
        [isDemoMode, transactions, invoices, bills, assets, inventory, goals, loans, budgets, accounts, journalEntries, staff]
    );

    // Feature flags
    const enableTeam = process.env.EXPO_PUBLIC_ENABLE_TEAM !== 'false';

    // businessName falls back to the signed-in identity's own profile name
    // (user.businessName) when settings.businessName is missing -- a real
    // gap for any account that signed up before setupAccount started
    // writing businessName into the settings row (see its own comment in
    // OptimizedContexts.tsx): settings.businessName was simply absent,
    // which showed this form a blank, Save-blocking field even though the
    // business's real name was right there in the header the whole time.
    const [form, setForm]       = useState({ ...settings, businessName: settings.businessName || user?.businessName || '' });
    const [phone, setPhone]     = useState(user?.phone || '');
    const [colorTheme, setColorThemeState] = useState<ColorThemeMode>(getColorThemeMode());
    const [applyingTheme, setApplyingTheme] = useState(false);
    const [showCurrencyAccounts, setShowCurrencyAccounts] = useState(false);
    // Tracked here (not just inside each ProviderKeyField) so "Create Payment
    // Link →" below can gate on whether ANY provider is connected.
    const [connectedProviders, setConnectedProviders] = useState({ paystack: false, korapay: false, flutterwave: false });
    const [whatsappStatus, setWhatsappStatus] = useState<WhatsAppLinkStatus>({ linked: false });
    const [whatsappConnecting, setWhatsappConnecting] = useState(false);

    // Re-sync the whole form once real settings arrive from storage/Supabase.
    // settings hydrates asynchronously (a network round-trip, then an
    // AsyncStorage fallback) well after this screen's first render, so the
    // form's useState({ ...settings }) above can capture nothing but
    // hardcoded app defaults if Settings is opened before that finishes.
    // This used to only re-sync the two payment-key fields — every other
    // field (tax rate, opening balances, target margin, business type,
    // mission/vision/values, next tax deadline...) stayed frozen at
    // whatever `form` captured at mount, so hitting Save while settings
    // were still loading silently overwrote the user's real, already-saved
    // settings back to those defaults. `settings` only ever changes here
    // from hydration completing or this same screen's own updateSettings()
    // calls, so re-syncing the full object on every change is safe — it's
    // a no-op after a self-triggered save, since form already matches.
    useEffect(() => {
        setForm({ ...settings, businessName: settings.businessName || user?.businessName || '' });
    }, [settings, user?.businessName]);

    // Same bug, same fix, for the one field that lives on `user` instead of
    // `settings`: phone's useState(user?.phone || '') above only reads
    // user.phone at this screen's first render, so if `user` was still
    // hydrating at that moment, `phone` state permanently froze on '' --
    // and unlike businessName, an empty phone doesn't block Save. It went
    // straight to doSave()'s `phone !== (user?.phone || '')` check, which
    // by then usually sees user.phone hydrated in and treats that as a
    // real edit, silently overwriting the account's actually-saved phone
    // number with blank on the very next Save, even one that never
    // touched this field.
    useEffect(() => {
        setPhone(user?.phone || '');
    }, [user?.phone]);

    useEffect(() => {
        let cancelled = false;
        getWhatsAppLinkStatus().then(status => { if (!cancelled) setWhatsappStatus(status); });
        return () => { cancelled = true; };
    }, []);

    const handleConnectWhatsApp = async () => {
        if (!WHATSAPP_BOT_NUMBER) {
            showAlert('Not available yet', "WhatsApp logging isn't live yet — check back soon.");
            return;
        }
        setWhatsappConnecting(true);
        try {
            const request = await createWhatsAppLinkRequest();
            if (!request) {
                showAlert('Could not start linking', 'Please try again in a moment.');
                return;
            }
            if (Platform.OS === 'web') {
                const win = window.open(request.deepLink, '_blank');
                if (!win || win.closed) window.location.href = request.deepLink;
            } else {
                Linking.openURL(request.deepLink).catch(() => showAlert('Error', 'Could not open WhatsApp.'));
            }
            showAlert('One more step', 'Tap Send in WhatsApp to finish connecting — then come back here.');
        } finally {
            setWhatsappConnecting(false);
        }
    };

    const handleDisconnectWhatsApp = () => {
        confirmAction('Disconnect WhatsApp?', "You'll stop being able to log transactions or get updates by text.", 'Disconnect', async () => {
            const ok = await disconnectWhatsApp();
            if (ok) setWhatsappStatus({ linked: false });
        });
    };

    // Change PIN
    const [currentPin, setCurrentPin] = useState('');
    const [newPin, setNewPin]         = useState('');
    const [confirmPin, setConfirmPin] = useState('');

    // Face ID / fingerprint sign-in -- see storage.ts's enableBiometricLogin.
    // Enabling it here needs the CURRENT PIN re-typed (this screen never
    // has it in memory otherwise), same confirmation cost as Change PIN
    // above asks for.
    const [biometricEnabled, setBiometricEnabled] = useState(false);
    const [biometricPinInput, setBiometricPinInput] = useState('');
    useEffect(() => {
        if (Platform.OS === 'web') return;
        isBiometricLoginEnabled().then(setBiometricEnabled).catch(() => {});
    }, []);

    // Import modal
    const [importModal, setImportModal] = useState(false);
    const [importJson, setImportJson]   = useState('');

    // Type-to-confirm modals
    const [resetModal, setResetModal]       = useState(false);
    const [resetConfirmText, setResetConfirmText] = useState('');
    const [deleteModal, setDeleteModal]     = useState(false);
    const [deleteConfirmText, setDeleteConfirmText] = useState('');
    // Step-up PIN re-check gating the highest-risk actions -- pinConfirm holds
    // the action to actually run once the PIN is verified, plus the copy for
    // that specific action. See PinConfirmModal / verifyPin (storage.ts).
    const [pinConfirm, setPinConfirm] = useState<{ title: string; message: string; confirmLabel: string; destructive: boolean; action: () => void } | null>(null);

    // Team invite modal
    const [inviteModal, setInviteModal]   = useState(false);
    const [inviteEmail, setInviteEmail]   = useState('');
    const [inviteRole, setInviteRole]     = useState<'accountant' | 'manager' | 'staff' | 'admin' | 'external_accountant' | 'viewer'>('accountant');
    const [pendingCode, setPendingCode]   = useState<string | null>(null);
    const [pendingInviteEmail, setPendingInviteEmail] = useState('');

    // Claiming an accountant-sent invite code -- the inverse of the invite
    // flow above: here an accountant already created the pending row
    // (inviteBusinessAsAccountant, storage.ts) naming themselves, and this
    // business owner is the one entering the code to let them in.
    const [claimModal, setClaimModal] = useState(false);
    const [claimCode, setClaimCode] = useState('');
    const [claimLoading, setClaimLoading] = useState(false);
    const [inviting, setInviting] = useState(false);

    useEffect(() => {
        if (userRole === 'owner') refreshTeam().catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const doSave = () => {
        updateSettings(form);
        if (updateProfile && phone !== (user?.phone || '')) updateProfile({ phone: phone.trim() });
        showAlert(t(language, 'success'), 'Settings updated successfully.', () => setCurrentScreen('dashboard'));
    };

    const handleSave = () => {
        if (!form.businessName?.trim()) {
            showAlert('Required', 'Business name can\'t be blank -- it\'s shown on invoices, payment links, and team invites.'); return;
        }
        if (isNaN(parseFloat(form.minReserve)) || parseFloat(form.minReserve) < 0) {
            showAlert('Invalid value', 'Minimum reserve must be a non-negative number.'); return;
        }
        if (isNaN(parseFloat(form.targetMargin)) || parseFloat(form.targetMargin) < 0 || parseFloat(form.targetMargin) > 100) {
            showAlert('Invalid value', 'Target margin must be between 0 and 100.'); return;
        }
        const taxRate = parseFloat(form.defaultTaxRate);
        if (isNaN(taxRate) || taxRate < 0 || taxRate > 100) {
            showAlert('Invalid value', 'Default tax rate must be between 0 and 100.'); return;
        }
        if (form.openingAssets && (isNaN(parseFloat(form.openingAssets)) || parseFloat(form.openingAssets) < 0)) {
            showAlert('Invalid value', 'Opening assets must be a non-negative number.'); return;
        }
        if (form.openingLiabilities && (isNaN(parseFloat(form.openingLiabilities)) || parseFloat(form.openingLiabilities) < 0)) {
            showAlert('Invalid value', 'Opening liabilities must be a non-negative number.'); return;
        }
        if (form.billFlagThreshold && (isNaN(parseFloat(form.billFlagThreshold)) || parseFloat(form.billFlagThreshold) < 0)) {
            showAlert('Invalid value', 'Bill flag threshold must be a non-negative number, or left blank.'); return;
        }
        if (phone.trim() && !/^\+?[\d\s\-().]{7,20}$/.test(phone.trim())) {
            showAlert('Invalid phone', 'Enter your number with country code, e.g. +1 555 000 1234 (USA), +44 7700 900123 (UK), +234 801 234 5678 (Nigeria).'); return;
        }
        // Warn if currency changed -- but save every OTHER edit made in this
        // session regardless of what the owner decides here. This dialog
        // used to gate doSave() (which saves the entire form) behind
        // confirming the currency change specifically; tapping Cancel on
        // just the currency warning silently discarded every unrelated
        // field the owner had also changed (business name, tax rate,
        // opening balances), with no indication that happened.
        if (form.currency !== settings.currency) {
            // Hold BOTH currency fields back until confirmed, not just the
            // symbol -- the currency picker (below) always sets currency and
            // currencyCode together, so saving currencyCode alone here while
            // reverting currency left the two out of sync (e.g. a "NGN"
            // header next to a "$" amount) for as long as the confirm dialog
            // was on screen, and permanently if the owner cancelled it.
            updateSettings({ ...form, currency: settings.currency, currencyCode: settings.currencyCode });
            if (updateProfile && phone !== (user?.phone || '')) updateProfile({ phone: phone.trim() });
            confirmAction(
                t(language, 'currencyChangeTitle'),
                `${t(language, 'currencyChangeWarning')}\n\nYour other changes on this screen have already been saved either way -- this only decides whether the currency itself also changes.`,
                t(language, 'confirm'),
                () => {
                    updateSettings({ currency: form.currency, currencyCode: form.currencyCode });
                    showAlert(t(language, 'success'), 'Currency updated.', () => setCurrentScreen('dashboard'));
                },
                false,
            );
            return;
        }
        doSave();
    };

    const handleChangePin = async () => {
        if (!/^\d{6}$/.test(newPin)) {
            showAlert('Invalid PIN', 'New PIN must be exactly 6 digits.');
            return;
        }
        if (newPin !== confirmPin) {
            showAlert('PIN mismatch', 'New PINs do not match.');
            return;
        }
        const result = await changePin(currentPin, newPin);
        if (!result.ok) {
            if (result.lockedUntil) {
                const mins = Math.ceil((result.lockedUntil - Date.now()) / 60000);
                showAlert('Too Many Attempts', `PIN change locked for ${mins} minute${mins !== 1 ? 's' : ''}. Use "Forgot PIN?" if needed.`);
            } else {
                showAlert('Incorrect PIN', 'Your current PIN is wrong. Please try again.');
            }
            return;
        }
        setCurrentPin(''); setNewPin(''); setConfirmPin('');
        showAlert('✅ PIN Changed', 'Your PIN has been updated on this device. Other devices you\'re signed in on keep using their own PIN — set a new one there separately, or use "Forgot PIN?" if you need to.');
    };

    // Re-verifies the typed PIN the same way changePin does (same
    // storage.ts verifyPin call) before trusting it enough to hand to
    // enableBiometricLogin -- this screen has no other proof the owner
    // actually knows the current PIN.
    const handleEnableBiometric = async () => {
        if (!/^\d{6}$/.test(biometricPinInput)) {
            showAlert('Invalid PIN', 'Enter your current 6-digit PIN to confirm.');
            return;
        }
        if (!(await verifyPin(biometricPinInput))) {
            showAlert('Incorrect PIN', 'That\'s not your current PIN.');
            return;
        }
        const enabled = await enableBiometricLogin(biometricPinInput);
        setBiometricPinInput('');
        if (enabled) {
            setBiometricEnabled(true);
            showAlert('Enabled', 'You can now sign in with Face ID or your fingerprint.');
        } else {
            showAlert('Error', "Couldn't enable this on your device. Make sure Face ID, fingerprint, or a device passcode is set up.");
        }
    };

    const handleDisableBiometric = async () => {
        await disableBiometricLogin();
        setBiometricEnabled(false);
        showAlert('Disabled', 'Face ID / fingerprint sign-in has been turned off. Your PIN still works as before.');
    };

    const handleExport = async () => {
        try {
            const json = await exportData();
            if (!isDemoMode) { trackDataExported(); auditEvents.dataExport(); }
            if (Platform.OS === 'web') {
                const blob = new Blob([json], { type: 'application/json' });
                const url  = URL.createObjectURL(blob);
                const a    = document.createElement('a');
                a.href     = url;
                a.download = `quad360-backup-${localDateStr()}.json`;
                a.click();
                URL.revokeObjectURL(url);
            } else {
                await Share.share({ message: json, title: 'Quad360 Backup' });
            }
        } catch {
            showAlert('Export failed', 'Could not export data. Please try again.');
        }
    };

    const handleAccountantExport = async () => {
        try {
            const csv = generateAccountantReportCSV(finance, transactions, assets, loans);
            if (!isDemoMode) { trackDataExported(); auditEvents.dataExport(); }
            const filename = `quad360-accountant-report-${localDateStr()}.csv`;
            if (Platform.OS === 'web') {
                const blob = new Blob([csv], { type: 'text/csv' });
                const url  = URL.createObjectURL(blob);
                const a    = document.createElement('a');
                a.href     = url;
                a.download = filename;
                a.click();
                URL.revokeObjectURL(url);
            } else {
                await Share.share({ message: csv, title: filename });
            }
        } catch {
            showAlert('Export failed', 'Could not generate report. Please try again.');
        }
    };

    const handleImport = async () => {
        if (!importJson.trim()) {
            showAlert('Empty input', 'Please paste your backup JSON.');
            return;
        }
        try {
            await importData(importJson.trim());
            setImportModal(false);
            setImportJson('');
            showAlert('Imported', 'Data restored successfully.');
        } catch (e: any) {
            showAlert('Import failed', e?.message ?? 'Invalid backup file.');
        }
    };

    const handleInvite = async () => {
        if (!inviteEmail.trim()) { showAlert('Required', 'Please enter the member\'s email.'); return; }
        setInviting(true);
        try {
            const code = await inviteMember(inviteEmail.trim(), inviteRole);
            setPendingInviteEmail(inviteEmail.trim());
            setInviteEmail('');
            setPendingCode(code);
        } catch (e: any) {
            showAlert('Invite failed', e?.message ?? 'Could not create invite.');
        } finally {
            setInviting(false);
        }
    };

    const handleClaimBusinessInvite = async () => {
        if (!claimCode.trim()) { showAlert('Required', 'Please enter the invite code.'); return; }
        setClaimLoading(true);
        try {
            const { role } = await joinBusinessInviteWithCode(claimCode.trim());
            setClaimCode('');
            setClaimModal(false);
            await refreshTeam().catch(() => {});
            const roleLabel = role === 'external_accountant' ? 'an external accountant' : 'an accountant';
            showAlert('Added to your team', `You've given ${roleLabel} access to your business.`);
        } catch (e: any) {
            showAlert('Invalid code', e?.message ?? 'That invite code is invalid or has already been used.');
        } finally {
            setClaimLoading(false);
        }
    };

    // Explicit share channels for the invite code -- the generic OS share
    // sheet (navigator.share/Share.share, kept below as a fallback) doesn't
    // reliably surface Mail or Messages on every platform (e.g. macOS Safari
    // offers Notes/Reminders/Freeform but no Mail/SMS entry), so email,
    // WhatsApp and SMS get their own one-tap buttons via explicit URL schemes.
    const inviteShareMessage = () =>
        `You're invited to join ${settings.businessName || 'our business'} on Quad360. Your invite code: ${pendingCode}`;

    const handleShareInviteEmail = () => {
        const subject = encodeURIComponent('Your Quad360 team invite');
        const body = encodeURIComponent(inviteShareMessage());
        const to = encodeURIComponent(pendingInviteEmail || '');
        Linking.openURL(`mailto:${to}?subject=${subject}&body=${body}`).catch(() => {
            showAlert('Could not open email', 'No email app is configured on this device.');
        });
    };

    const handleShareInviteWhatsApp = () => {
        const text = encodeURIComponent(inviteShareMessage());
        const url = Platform.OS === 'web' ? `https://wa.me/?text=${text}` : `whatsapp://send?text=${text}`;
        Linking.openURL(url).catch(() => {
            showAlert('WhatsApp not available', 'WhatsApp isn\'t installed on this device.');
        });
    };

    const handleShareInviteSMS = () => {
        const body = encodeURIComponent(inviteShareMessage());
        const separator = Platform.OS === 'ios' ? '&' : '?';
        Linking.openURL(`sms:${separator}body=${body}`).catch(() => {
            showAlert('Could not open messages', 'No messaging app is configured on this device.');
        });
    };

    const handleRemoveMember = (id: string, email: string) => {
        confirmAction('Remove member', `Remove ${email} from your team?`, 'Remove', () => {
            // Demo mode has no real account/PIN behind it -- nothing to
            // step-up-verify, and gating it here would just strand demo
            // visitors on a PIN box they can never pass.
            if (isDemoMode) { removeMember(id); return; }
            setPinConfirm({
                title: 'Confirm removal',
                message: `Enter your PIN to remove ${email} from your team.`,
                confirmLabel: 'Remove member',
                destructive: true,
                action: () => removeMember(id),
            });
        });
    };

    const handleResetBusinessData = () => {
        setResetConfirmText('');
        setResetModal(true);
    };

    const handleClearData = () => {
        const msg = 'This signs you out and clears the local app cache. Your data stays safely in the cloud — sign back in any time to restore everything.';
        confirmAction('Sign Out & Clear Local Cache', msg, 'Sign Out', async () => { auditEvents.dataClear(); await clearData(); logout(); });
    };

    const handleDeleteAccount = () => {
        setDeleteConfirmText('');
        setDeleteModal(true);
    };

    return (
        <SafeAreaView style={styles.safe}>
            <Header />
            <ScrollView style={styles.scroll} ref={scrollRef}>
                <View style={styles.pad}>
                    <Text style={styles.title}>{t(language, 'settings')}</Text>
                    <Text style={styles.titleSubtitle}>
                        {settings.businessName || 'Your business'} · {userRole.replace('_', ' ')}
                    </Text>

                    {/* Role info for non-owners -- shown right up top since it's
                        the first thing a non-owner needs to know about this
                        screen: what they can and can't touch here. */}
                    {userRole !== 'owner' && (
                        <View style={styles.accessCard}>
                            <View style={styles.btnIconRow}>
                                <Icon name="info" size={13} color={Colors.textSecondary} />
                                <Text style={styles.accessCardTitle}>{t(language, 'yourAccessTitle')}</Text>
                            </View>
                            <Text style={styles.accessCardBody}>
                                {userRole === 'accountant'
                                    ? 'You have Accountant access — you can view all data, record transactions, and export reports. Team management, payment settings, and business-data deletion stay with the owner.'
                                    : userRole === 'manager'
                                    ? 'You have Manager access — you can view all data and record transactions, invoices, and inventory. Team management, payment settings, and business-data deletion stay with the owner.'
                                    : 'You have Staff access — you can add transactions. Contact your business owner for full access.'}
                            </Text>
                        </View>
                    )}

                    {/* Business Profile — identity fields only (name, type,
                        industry, contact number). Strategy content and
                        locale prefs used to live in here too, cluttering
                        one giant "Business Setup" card; split out below so
                        this stays a short, scannable identity card. */}
                    <SectionHeader icon="briefcase" title={t(language, 'sectionBusinessProfile')} />
                    <CollapsibleSection title={t(language, 'sectionBusinessProfile')} icon="briefcase" defaultOpen={true}>
                        <Section title={t(language, 'businessName')}>
                            <Text style={styles.hint}>Shown on invoices, payment links, and team invites.</Text>
                            <TextInput
                                style={styles.input}
                                value={form.businessName ?? ''}
                                onChangeText={v => setForm((f: typeof form) => ({ ...f, businessName: v }))}
                                placeholder="e.g. Amara Enterprises"
                                placeholderTextColor={Colors.muted}
                            />
                        </Section>

                        <Section title={t(language, 'businessType')}>
                            <View style={styles.optRow}>
                                {BUSINESS_TYPES.map(bt => (
                                    <Opt key={bt.value} label={bt.label} active={form.businessType === bt.value}
                                        onPress={() => setForm((f: typeof form) => ({ ...f, businessType: bt.value }))} />
                                ))}
                            </View>
                        </Section>

                        {/* Drives which industry-specific tools show up (e.g. Recipe/Menu
                            Item Costing is Food Service only) — doesn't clutter a
                            retailer's or consultant's app with tools that don't apply. */}
                        <Section title={t(language, 'industryLabel')}>
                            <Text style={styles.hint}>
                                Unlocks tools built for how your industry actually works — e.g. food cost costing for Food Service, expiry tracking for Retail/Wholesale (pharmacies, fresh produce), and materials + labour cost-per-project for Manufacturing (including building & construction contractors).
                            </Text>
                            <View style={styles.optRow}>
                                {INDUSTRIES.map(ind => (
                                    <Opt key={ind.value} label={ind.label} active={(form.industry ?? 'general') === ind.value}
                                        onPress={() => setForm((f: typeof form) => ({ ...f, industry: ind.value }))} />
                                ))}
                            </View>
                        </Section>

                        <Section title={t(language, 'phoneNumberLabel')}>
                            <Text style={styles.hint}>Used to send you cash-flow alerts (low cash, overdue invoices, large upcoming expenses). Include your country code — e.g. +1 (USA/Canada), +44 (UK), +234 (Nigeria), +27 (South Africa), +254 (Kenya), +233 (Ghana)</Text>
                            <TextInput
                                style={styles.input}
                                value={phone}
                                onChangeText={setPhone}
                                placeholder="+1 555 000 1234"
                                placeholderTextColor="#888"
                                keyboardType="phone-pad"
                            />
                        </Section>

                        <Section title={t(language, 'locationsLabel')}>
                            <Text style={styles.hint}>
                                {locations.length > 0
                                    ? `${locations.filter(l => l.isActive).length} active location${locations.filter(l => l.isActive).length === 1 ? '' : 's'}. Tag transactions, invoices, and inventory with one to see each store's own numbers.`
                                    : 'Running more than one store or branch? Add them here to tag transactions, invoices, and inventory by location.'}
                            </Text>
                            <TouchableOpacity style={styles.locationsLinkBtn} onPress={() => navigate('locations')}>
                                <Text style={styles.locationsLinkBtnText}>{t(language, 'manageLocationsBtn')}</Text>
                            </TouchableOpacity>
                        </Section>

                        <Section title={t(language, 'onlineStorefrontLabel')}>
                            <Text style={styles.hint}>
                                Publish a public, no-login page where customers browse a catalog you pick and place an order -- a shareable link and QR code, ready for social media or a walk-in customer to scan.
                            </Text>
                            <TouchableOpacity style={styles.locationsLinkBtn} onPress={() => navigate('storefront-settings')}>
                                <Text style={styles.locationsLinkBtnText}>{t(language, 'manageStorefrontBtn')}</Text>
                            </TouchableOpacity>
                        </Section>

                        <Text style={styles.saveScopeHint}>{t(language, 'saveScopeHint')}</Text>
                        <TouchableOpacity style={styles.saveBtn} onPress={handleSave}>
                            <Text style={styles.saveBtnText}>{t(language, 'saveSettings')}</Text>
                        </TouchableOpacity>
                        <TouchableOpacity style={styles.cancelBtn} onPress={() => setCurrentScreen('dashboard')}>
                            <Text style={styles.cancelBtnText}>{t(language, 'cancel')}</Text>
                        </TouchableOpacity>
                    </CollapsibleSection>

                    {/* Preferences — theme, language, currency. Theme
                        switching requires every screen's stylesheet to
                        rebuild against the new colors, which only happens on
                        a fresh module evaluation, so this reloads the app
                        the same way other global settings changes
                        (reset/clear data) already do. */}
                    <SectionHeader icon="sliders" title={t(language, 'sectionPreferences')} />
                    <CollapsibleSection title={t(language, 'sectionPreferences')} icon="sliders" defaultOpen={false}>
                        <Section title={t(language, 'themeLabel')}>
                            <View style={styles.optRow}>
                                <Opt
                                    label={t(language, 'darkLabel')}
                                    active={colorTheme === 'dark'}
                                    onPress={async () => {
                                        if (colorTheme === 'dark' || applyingTheme) return;
                                        setApplyingTheme(true);
                                        setColorThemeState('dark');
                                        await setColorThemeMode('dark');
                                    }}
                                />
                                <Opt
                                    label={t(language, 'lightLabel')}
                                    active={colorTheme === 'warm-paper'}
                                    onPress={async () => {
                                        if (colorTheme === 'warm-paper' || applyingTheme) return;
                                        setApplyingTheme(true);
                                        setColorThemeState('warm-paper');
                                        await setColorThemeMode('warm-paper');
                                    }}
                                />
                            </View>
                            {applyingTheme && (
                                <Text style={{ fontSize: 12, color: Colors.textMuted, marginTop: 8 }}>
                                    {t(language, 'applyingThemeText')}
                                </Text>
                            )}
                        </Section>

                        <Section title={t(language, 'language')}>
                            <View style={styles.optRow}>
                                {LANGUAGES.map(l => (
                                    <Opt key={l.code} label={l.nativeLabel} active={language === l.code}
                                        onPress={() => setLanguage(l.code)} />
                                ))}
                            </View>
                        </Section>

                        <Section title={t(language, 'currency')}>
                            <Text style={styles.hint}>Unlike Theme and Language above, this only takes effect once you tap "Save Settings" below.</Text>
                            <View style={styles.optRow}>
                                {CURRENCIES.map(c => (
                                    <Opt key={c.value} label={c.label} active={form.currency === c.value}
                                        onPress={() => setForm((f: typeof form) => ({ ...f, currency: c.value, currencyCode: c.code }))} />
                                ))}
                            </View>
                        </Section>

                        <Text style={styles.saveScopeHint}>{t(language, 'saveScopeHint')}</Text>
                        <TouchableOpacity style={styles.saveBtn} onPress={handleSave}>
                            <Text style={styles.saveBtnText}>{t(language, 'saveSettings')}</Text>
                        </TouchableOpacity>
                        <TouchableOpacity style={styles.cancelBtn} onPress={() => setCurrentScreen('dashboard')}>
                            <Text style={styles.cancelBtnText}>{t(language, 'cancel')}</Text>
                        </TouchableOpacity>
                    </CollapsibleSection>

                    {/* Strategy & Planning — content an owner sets occasionally,
                        not every visit: priority ranking, mission/vision/values,
                        and the two forward-looking inputs the forecast reads. */}
                    <SectionHeader icon="compass" title={t(language, 'sectionStrategyPlanning')} />
                    <CollapsibleSection title={t(language, 'sectionStrategyPlanning')} icon="compass" defaultOpen={false}>
                        {/* Set once at onboarding, changeable any time here.
                            Reranks Dashboard's priority list and the action
                            plan toward this -- see dashboardPriorities.ts and
                            actionRecommendationEngine.ts -- it never changes
                            what's shown, only what surfaces first. */}
                        <Section title={t(language, 'whatMattersMostLabel')}>
                            <Text style={styles.hint}>
                                Changes what Dashboard and your action plan surface first — never what's shown, only the order.
                            </Text>
                            <View style={styles.optRow}>
                                {PRIMARY_GOAL_OPTIONS.map(opt => (
                                    <Opt key={opt.label} label={opt.label} active={(form.primaryGoal ?? null) === opt.value}
                                        onPress={() => setForm((f: typeof form) => ({ ...f, primaryGoal: opt.value ?? undefined }))} />
                                ))}
                            </View>
                        </Section>

                        {/* Mission/Vision/Values moved to Business Passport --
                            it's actually used there (and on the Weekly
                            Report) as a lender-facing "who we are" summary,
                            not a standing section every owner needs to see
                            on every Settings visit. Edit it from the
                            Passport's own guideline card. */}

                        <Section title={t(language, 'macroAssumptionsLabel')}>
                            <Text style={styles.hint}>
                                Quad360 has no live feed for energy prices, FX, interest rates, inflation or other external factors — tell it what you're seeing, linked to the expense categories it affects. When a linked category is also rising in your own transactions, the Cost Exposure tab (Transactions screen) turns that into a specific early warning instead of a generic headline.
                            </Text>
                            <TouchableOpacity style={styles.dataBtn} onPress={() => setCurrentScreen('macro-assumptions')}>
                                <Text style={styles.dataBtnText}>
                                    {(settings.macroAssumptions?.length ?? 0) > 0
                                        ? `${t(language, 'manageAssumptionsBtn')} (${settings.macroAssumptions!.length})`
                                        : t(language, 'addAssumptionsBtn')}
                                </Text>
                            </TouchableOpacity>
                        </Section>

                        <Section title={t(language, 'knownFutureEventsLabel')}>
                            <Text style={styles.hint}>
                                Plans you already know about — a new branch, a hire, a signed contract, an equipment
                                purchase — aren't in your transaction history yet. Add them so the forecast can
                                place them in the right month, never applied silently.
                            </Text>
                            <TouchableOpacity style={styles.dataBtn} onPress={() => navigate('future-statements', { openEventsManager: true })}>
                                <Text style={styles.dataBtnText}>
                                    {(settings.futureEvents?.length ?? 0) > 0
                                        ? `${t(language, 'manageFutureEventsBtn')} (${settings.futureEvents!.length})`
                                        : t(language, 'addFutureEventBtn')}
                                </Text>
                            </TouchableOpacity>
                        </Section>

                        <Text style={styles.saveScopeHint}>{t(language, 'saveScopeHint')}</Text>
                        <TouchableOpacity style={styles.saveBtn} onPress={handleSave}>
                            <Text style={styles.saveBtnText}>{t(language, 'saveSettings')}</Text>
                        </TouchableOpacity>
                        <TouchableOpacity style={styles.cancelBtn} onPress={() => setCurrentScreen('dashboard')}>
                            <Text style={styles.cancelBtnText}>{t(language, 'cancel')}</Text>
                        </TouchableOpacity>
                    </CollapsibleSection>

                    {/* Security */}
                    <SectionHeader icon="shield" title={t(language, 'sectionSecurity')} />
                    <CollapsibleSection title={t(language, 'sectionSecurity')} icon="shield" defaultOpen={false}>
                        <Section title={t(language, 'yourFinancialDataLabel')}>
                            <Text style={styles.hint}>
                                A read-only overview of what's protecting your data — encryption, data isolation, two-factor authentication and who currently has access. To actually revoke a lender or team member's access, use Data Permission Centre below instead.
                            </Text>
                            <TouchableOpacity style={styles.dataBtn} onPress={() => setCurrentScreen('security-center')}>
                                <Text style={styles.dataBtnText}>{t(language, 'openSecurityCenterBtn')}</Text>
                            </TouchableOpacity>
                        </Section>

                        <Section title={t(language, 'dataPermissionCentreLabel')}>
                            <Text style={styles.hint}>
                                Where you actually grant or revoke access — team members, lenders, and marketplace listings — each with a control to remove it.
                            </Text>
                            <TouchableOpacity style={styles.dataBtn} onPress={() => setCurrentScreen('data-permission-centre')}>
                                <Text style={styles.dataBtnText}>{t(language, 'openDataPermissionCentreBtn')}</Text>
                            </TouchableOpacity>
                        </Section>

                        <Section title={t(language, 'privacyPolicyDataRightsLabel')}>
                            <Text style={styles.hint}>
                                What Quad360 collects, how it's used, and your rights under Nigeria's Data Protection Act 2023 — each one mapped to the real control that exercises it, not just a promise.
                            </Text>
                            <TouchableOpacity style={styles.dataBtn} onPress={() => setCurrentScreen('privacy-policy')}>
                                <Text style={styles.dataBtnText}>{t(language, 'readPrivacyPolicyBtn')}</Text>
                            </TouchableOpacity>
                        </Section>

                        <Text style={styles.hint}>
                            These three work together, not as alternatives: your PIN is what you type to open the app on THIS device; your Backup Password is what verifies you when you set up a NEW device or reset a forgotten PIN; Extra Security Lock (2FA) adds a second, separate code on top of either one at login.
                        </Text>

                        <Section title={t(language, 'changePin')}>
                            <FieldLabel>{t(language, 'currentPin')}</FieldLabel>
                            <TextInput style={styles.input} value={currentPin}
                                onChangeText={setCurrentPin}
                                secureTextEntry keyboardType="number-pad" maxLength={6}
                                placeholder="••••" placeholderTextColor={Colors.muted} />
                            <FieldLabel>{t(language, 'newPinLabel')}</FieldLabel>
                            <TextInput style={styles.input} value={newPin}
                                onChangeText={setNewPin}
                                secureTextEntry keyboardType="number-pad" maxLength={6}
                                placeholder="••••" placeholderTextColor={Colors.muted} />
                            <FieldLabel>{t(language, 'confirmNewPin')}</FieldLabel>
                            <TextInput style={styles.input} value={confirmPin}
                                onChangeText={setConfirmPin}
                                secureTextEntry keyboardType="number-pad" maxLength={6}
                                placeholder="••••" placeholderTextColor={Colors.muted} />
                            <TouchableOpacity style={[styles.saveBtn, { marginTop: 12, marginBottom: 0 }]} onPress={handleChangePin}>
                                <Text style={styles.saveBtnText}>{t(language, 'updatePin')}</Text>
                            </TouchableOpacity>
                        </Section>

                        {Platform.OS !== 'web' && (
                            <Section title={t(language, 'faceIdSignInLabel')}>
                                {biometricEnabled ? (
                                    <>
                                        <Text style={styles.hint}>Enabled on this device. You can sign in with Face ID or your fingerprint instead of typing your PIN.</Text>
                                        <TouchableOpacity style={styles.dataBtn} onPress={handleDisableBiometric}>
                                            <Text style={styles.dataBtnText}>{t(language, 'turnOffBtn')}</Text>
                                        </TouchableOpacity>
                                    </>
                                ) : (
                                    <>
                                        <Text style={styles.hint}>Enter your current PIN once to turn this on for next time.</Text>
                                        <TextInput style={styles.input} value={biometricPinInput}
                                            onChangeText={setBiometricPinInput}
                                            secureTextEntry keyboardType="number-pad" maxLength={6}
                                            placeholder="Current PIN" placeholderTextColor={Colors.muted} />
                                        <TouchableOpacity style={[styles.saveBtn, { marginTop: 12, marginBottom: 0 }]} onPress={handleEnableBiometric}>
                                            <Text style={styles.saveBtnText}>{t(language, 'enableFaceIdBtn')}</Text>
                                        </TouchableOpacity>
                                    </>
                                )}
                            </Section>
                        )}

                        <BackupPasswordSection />

                        <Section title={t(language, 'extraSecurityLockLabel')}>
                            <Text style={styles.hint}>
                                Turn this on to require a second code when you log in. Makes your account much harder to break into.
                            </Text>
                            <TouchableOpacity style={styles.dataBtn} onPress={() => setCurrentScreen('2fa')}>
                                <Text style={styles.dataBtnText}>{t(language, 'setupExtraSecurityLockBtn')}</Text>
                            </TouchableOpacity>
                        </Section>

                        <Section title={t(language, 'dataIntegrityCheckLabel')}>
                            <Text style={styles.hint}>
                                A password reset can occasionally leave a few records unreadable. Check whether any of yours were affected and clean them up.
                            </Text>
                            <TouchableOpacity style={styles.dataBtn} onPress={() => setCurrentScreen('data-integrity')}>
                                <Text style={styles.dataBtnText}>{t(language, 'runDataIntegrityCheckBtn')}</Text>
                            </TouchableOpacity>
                        </Section>

                        <Section title={t(language, 'activityLogLabel')}>
                            <Text style={styles.hint}>
                                Security-relevant activity — logins, PIN changes, team changes, data exports/imports, and anyone
                                on the team deleting a transaction, invoice, inventory item, or bill.
                            </Text>
                            <TouchableOpacity style={styles.dataBtn} onPress={() => setCurrentScreen('audit-log')}>
                                <Text style={styles.dataBtnText}>{t(language, 'viewActivityLogBtn')}</Text>
                            </TouchableOpacity>
                        </Section>
                    </CollapsibleSection>

                    {/* Team */}
                    {enableTeam && canManageTeam(userRole) && (
                        <>
                        <SectionHeader icon="users" title={t(language, 'sectionTeam')} />
                        <CollapsibleSection title={t(language, 'sectionTeam')} icon="users" defaultOpen={false}>
                            <Section title={t(language, 'teamManagement')}>
                                <Text style={styles.hint}>
                                    Invite team members to access your business data. Admins can do everything you can except delete business data. Accountants and Managers see full financial reports, record transactions and export. External Accountants get the same financial visibility for reporting and reconciliation, without team, payment, or operational access. Staff can log sales/expenses, send invoices, and manage inventory — full P&L, cash balance, and bank/loan details stay hidden from them. Viewers see the same reports as an External Accountant but can never add, edit or delete anything.
                                </Text>
                                <TouchableOpacity style={styles.dataBtn} onPress={() => { setPendingCode(null); setInviteModal(true); }}>
                                    <Text style={styles.dataBtnText}>{t(language, 'inviteTeamMemberBtn')}</Text>
                                </TouchableOpacity>
                                <TouchableOpacity style={[styles.dataBtn, { marginTop: 8 }]} onPress={() => { setClaimCode(''); setClaimModal(true); }}>
                                    <Text style={styles.dataBtnText}>{t(language, 'enterAccountantInviteCodeBtn')}</Text>
                                </TouchableOpacity>

                                {teamMembers.length > 0 && (
                                    <View style={{ marginTop: 14 }}>
                                        {teamMembers.map((m: any) => (
                                            <View key={m.id} style={styles.memberRow}>
                                                <View style={{ flex: 1 }}>
                                                    <Text style={styles.memberEmail}>{m.memberEmail}</Text>
                                                    <View style={styles.memberMeta}>
                                                        <View style={[styles.roleBadge, { backgroundColor: (ROLE_BADGE_COLOR[m.role as keyof typeof ROLE_BADGE_COLOR] ?? Colors.warning) + '22' }]}>
                                                            <Text style={[styles.roleText, { color: ROLE_BADGE_COLOR[m.role as keyof typeof ROLE_BADGE_COLOR] ?? Colors.warning }]}>
                                                                {m.role.replace('_', ' ').toUpperCase()}
                                                            </Text>
                                                        </View>
                                                        <View style={[styles.roleBadge, { backgroundColor: m.status === 'active' ? Colors.income + '22' : Colors.textMuted + '22' }]}>
                                                            <Text style={[styles.roleText, { color: m.status === 'active' ? Colors.income : Colors.textMuted }]}>
                                                                {m.status.toUpperCase()}
                                                            </Text>
                                                        </View>
                                                    </View>
                                                </View>
                                                <TouchableOpacity onPress={() => handleRemoveMember(m.id, m.memberEmail)}>
                                                    <Text style={{ color: Colors.expense, fontSize: 12, fontWeight: '600' }}>{t(language, 'removeBtn')}</Text>
                                                </TouchableOpacity>
                                            </View>
                                        ))}
                                    </View>
                                )}
                            </Section>
                        </CollapsibleSection>
                        </>
                    )}

                    {/* FINANCE */}
                    <SectionHeader icon="dollar-sign" title={t(language, 'sectionFinancialSetup')} />

                    {/* Profit Goals & Tax */}
                    <CollapsibleSection title={t(language, 'profitGoalsTaxLabel')} icon="target" defaultOpen={false}>
                        <Section title={t(language, 'financialThresholds')}>
                            <FieldLabel>Minimum savings to keep at all times ({form.currency})</FieldLabel>
                            <Text style={styles.hint}>The app will warn you if your account drops below this amount.</Text>
                            <TextInput style={styles.input} value={form.minReserve}
                                onChangeText={v => setForm((f: typeof form) => ({ ...f, minReserve: v }))}
                                keyboardType="numeric" placeholder="5000" placeholderTextColor={Colors.muted} />

                            <FieldLabel>How much of each sale should be profit? (%)</FieldLabel>
                            <Text style={styles.hint}>Example: if you charge {form.currency}1,000 and your costs are {form.currency}400, your profit is 60%.</Text>
                            <TextInput style={styles.input} value={form.targetMargin}
                                onChangeText={v => setForm((f: typeof form) => ({ ...f, targetMargin: v }))}
                                keyboardType="numeric" placeholder="65" placeholderTextColor={Colors.muted} />

                            <FieldLabel>Flag vendor bills above ({form.currency})</FieldLabel>
                            <Text style={styles.hint}>A captured bill at or above this amount gets flagged for a second look before it's recorded. Leave blank to turn this off.</Text>
                            <TextInput style={styles.input} value={form.billFlagThreshold ?? ''}
                                onChangeText={v => setForm((f: typeof form) => ({ ...f, billFlagThreshold: v }))}
                                keyboardType="numeric" placeholder="e.g. 500000" placeholderTextColor={Colors.muted} />
                        </Section>

                        <Section title={t(language, 'taxSettings')}>
                            <FieldLabel>{t(language, 'defaultTaxRateLabel')}</FieldLabel>
                            <Text style={styles.hint}>
                                Applied automatically to new transactions. Can be overridden per transaction.
                            </Text>
                            <TextInput style={styles.input} value={form.defaultTaxRate}
                                onChangeText={v => setForm((f: typeof form) => ({ ...f, defaultTaxRate: v }))}
                                keyboardType="numeric" placeholder="0" placeholderTextColor={Colors.muted} />

                            <FieldLabel>{t(language, 'nextTaxFilingDeadlineLabel')}</FieldLabel>
                            <Text style={styles.hint}>
                                Your next VAT return, Corporation Tax, or equivalent filing due date. Tax Filing Readiness uses this to warn you before it's close — missed deadlines are the single biggest reason SMEs get hit with penalties.
                            </Text>
                            <DateInput
                                value={form.nextTaxDeadline ?? ''}
                                onChange={v => setForm((f: typeof form) => ({ ...f, nextTaxDeadline: v }))}
                            />

                            <FieldLabel>{t(language, 'legalStructureLabel')}</FieldLabel>
                            <Text style={styles.hint}>
                                Drives the compliance checklist on Tax Filing Readiness — e.g. an LLC has separate annual-return and corporate-tax obligations a sole proprietorship doesn't.
                            </Text>
                            <View style={styles.optRow}>
                                {LEGAL_ENTITY_TYPES.map(ent => (
                                    <Opt key={ent.value} label={ent.label} active={form.legalEntityType === ent.value}
                                        onPress={() => setForm((f: typeof form) => ({ ...f, legalEntityType: ent.value }))} />
                                ))}
                            </View>
                        </Section>

                        <Section title={t(language, 'openingBalanceSectionLabel')}>
                            <Text style={styles.hint}>
                                If you already had money, equipment, or loans before you started using Quad360, enter them here so your numbers are accurate from day one.
                            </Text>
                            <FieldLabel>{t(language, 'valueOwnedLabel')} ({form.currency})</FieldLabel>
                            <TextInput style={styles.input} value={form.openingAssets}
                                onChangeText={v => setForm((f: typeof form) => ({ ...f, openingAssets: v }))}
                                keyboardType="numeric" placeholder="0" placeholderTextColor={Colors.muted} />

                            <FieldLabel>{t(language, 'moneyOwedLabel')} ({form.currency})</FieldLabel>
                            <TextInput style={styles.input} value={form.openingLiabilities}
                                onChangeText={v => setForm((f: typeof form) => ({ ...f, openingLiabilities: v }))}
                                keyboardType="numeric" placeholder="0" placeholderTextColor={Colors.muted} />
                        </Section>

                        <Text style={styles.saveScopeHint}>{t(language, 'saveScopeHint')}</Text>
                        <TouchableOpacity style={styles.saveBtn} onPress={handleSave}>
                            <Text style={styles.saveBtnText}>{t(language, 'saveSettings')}</Text>
                        </TouchableOpacity>
                        <TouchableOpacity style={styles.cancelBtn} onPress={() => setCurrentScreen('dashboard')}>
                            <Text style={styles.cancelBtnText}>{t(language, 'cancel')}</Text>
                        </TouchableOpacity>
                    </CollapsibleSection>

                    <SectionHeader icon="credit-card" title={t(language, 'sectionPaymentsBanking')} />

                    {/* Subscription -- Quad360 charging THIS business for
                        Pro access, not to be confused with the payment
                        gateways below (those are for customers paying THIS
                        business). Kept deliberately thin: current plan/
                        status/cancel logic all lives in UpgradeScreen so
                        it's defined in exactly one place; this is just an
                        entry point. */}
                    <CollapsibleSection title={t(language, 'subscriptionLabel')} icon="star" defaultOpen={false}>
                        <Text style={styles.hint}>
                            Bookkeeping, quick-capture, invoices, inventory and payroll are free. Quad360 Pro ({PRO_MONTHLY_PRICE_LABEL}/mo) unlocks Credit-Worthiness, Business Passport, MacroShield, Future Financial Statements, and the full Financial Assessment.
                        </Text>
                        <TouchableOpacity style={styles.saveBtn} onPress={() => setCurrentScreen('upgrade')}>
                            <Text style={styles.saveBtnText}>{t(language, 'manageSubscriptionBtn')}</Text>
                        </TouchableOpacity>
                    </CollapsibleSection>

                    {/* Integrations -- umbrella for the five third-party/
                        external connections (payment gateways, accounting
                        software, bank, currency tracking, WhatsApp), grouped
                        together so Settings doesn't read as 15 top-level
                        sections of equal weight -- these are all things most
                        pilot users never touch, versus the core settings
                        (Business Profile, Security) above. */}
                    <CollapsibleSection title={t(language, 'integrationsLabel')} icon="link" defaultOpen={false}>
                        <Text style={styles.hint}>
                            Connect the external accounts and tools Quad360 can pull data from or send payments through.
                        </Text>

                        {/* Payment Gateways */}
                        <CollapsibleSection title={t(language, 'paymentGatewaysLabel')} icon="credit-card" defaultOpen={false}>
                            <Text style={styles.hint}>
                                Connect your own Paystack, Korapay, or Flutterwave account below so customer payments land directly in YOUR account, under YOUR business name -- not a shared Quad360 account. Then tap "Create Payment Link" to charge customers by card, bank transfer, or USSD.
                            </Text>

                            <ProviderKeyField provider="paystack" label="Paystack" hintUrl="dashboard.paystack.com → Settings → API Keys"
                                placeholder="sk_live_xxxxxxxxxxxxxxxxxx" canManage={canManagePaymentSettings(userRole)}
                                onConnectionChange={connected => setConnectedProviders(p => ({ ...p, paystack: connected }))} />

                            <ProviderKeyField provider="korapay" label="Korapay" hintUrl="merchant.korapay.com → Settings → API Keys"
                                placeholder="sk_live_xxxxxxxxxxxxxxxxxx" canManage={canManagePaymentSettings(userRole)}
                                onConnectionChange={connected => setConnectedProviders(p => ({ ...p, korapay: connected }))} />

                            <ProviderKeyField provider="flutterwave" label="Flutterwave" hintUrl="dashboard.flutterwave.com → Settings → API Keys"
                                placeholder="FLWSECK_TEST-xxxxxxxxxxxxxxxxxx-X" canManage={canManagePaymentSettings(userRole)}
                                onConnectionChange={connected => setConnectedProviders(p => ({ ...p, flutterwave: connected }))} />

                            <TouchableOpacity
                                style={[styles.dataBtn, { marginTop: 8 }]}
                                onPress={() => {
                                    const anyConnected = connectedProviders.paystack || connectedProviders.korapay || connectedProviders.flutterwave;
                                    if (!anyConnected) {
                                        showAlert('No account connected', 'Connect your Paystack, Korapay, or Flutterwave account above first.');
                                        return;
                                    }
                                    setCurrentScreen('payment-link');
                                }}
                            >
                                <View style={styles.btnIconRow}>
                                    <Icon name="credit-card" size={14} color={Colors.primary} />
                                    <Text style={styles.dataBtnText}>{t(language, 'createPaymentLinkBtn')}</Text>
                                </View>
                            </TouchableOpacity>
                        </CollapsibleSection>

                        {/* Accounting Systems -- Quad360 as an intelligence layer
                            on top of the accounting system a business's
                            accountant already uses, rather than a replacement
                            for it. Read-only: transactions are pulled in for
                            Quad360's own forecasting/DSCR/CFO tools, nothing is
                            ever written back to QuickBooks or Xero. See
                            accountingSync.ts. */}
                        <CollapsibleSection title={t(language, 'accountingSystemsLabel')} icon="link-2" defaultOpen={false}>
                            <Text style={styles.hint}>
                                Already keep your books in QuickBooks or Xero? Connect it here so Quad360 can read those transactions for forecasting, credit-worthiness, and the other tools on this app -- nothing is ever written back to your books.
                            </Text>

                            <AccountingProviderField provider="quickbooks" label="QuickBooks Online" canManage={canManagePaymentSettings(userRole)}
                                transactions={transactions} addTransaction={addTransaction} updateTransaction={updateTransaction} />

                            <AccountingProviderField provider="xero" label="Xero" canManage={canManagePaymentSettings(userRole)}
                                transactions={transactions} addTransaction={addTransaction} updateTransaction={updateTransaction} />
                        </CollapsibleSection>

                        {/* Bank & Mobile Money */}
                        <CollapsibleSection title={t(language, 'bankMobileMoneyLabel')} icon="folder" defaultOpen={false}>
                            <Text style={styles.hint}>
                                Connect your bank directly for verified, always-current transactions -- or upload a statement file / scan a photo instead.
                            </Text>

                            <MonoConnectionField canManage={canManagePaymentSettings(userRole)} businessName={settings.businessName}
                                industry={settings.industry} transactions={transactions} addTransaction={addTransaction} updateTransaction={updateTransaction} />

                            <TouchableOpacity style={styles.dataBtn} onPress={() => setCurrentScreen('import-transactions')}>
                                <View style={styles.btnIconRow}>
                                    <Icon name="folder" size={14} color={Colors.primary} />
                                    <Text style={styles.dataBtnText}>{t(language, 'importBankStatementBtn')}</Text>
                                </View>
                            </TouchableOpacity>
                        </CollapsibleSection>

                        {/* Currency Accounts -- "what do I hold, across
                            currencies," a standalone owner-maintained tracker.
                            Deliberately not wired into cashBalance/runway/DSCR/
                            forecasts -- see CurrencyAccount (types/index.ts). */}
                        <CollapsibleSection title={t(language, 'currencyAccountsLabel')} icon="globe" defaultOpen={false}>
                            <Text style={styles.hint}>
                                Hold money in a currency other than {settings.currency}? Track it here -- a USD account, a GBP escrow -- converted for reference only. Your reports and cash figures stay in {settings.currency}.
                            </Text>
                            {currencyAccounts.length > 0 && (
                                <Text style={styles.hint}>
                                    {currencyAccounts.length} account{currencyAccounts.length === 1 ? '' : 's'} tracked -- {settings.currency}{computeCurrencyAccountsTotal(currencyAccounts).toLocaleString()} combined
                                </Text>
                            )}
                            <TouchableOpacity style={styles.dataBtn} onPress={() => setShowCurrencyAccounts(true)}>
                                <View style={styles.btnIconRow}>
                                    <Icon name="globe" size={14} color={Colors.primary} />
                                    <Text style={styles.dataBtnText}>{t(language, 'manageCurrencyAccountsBtn')}</Text>
                                </View>
                            </TouchableOpacity>
                        </CollapsibleSection>

                        {/* WhatsApp -- log a sale/expense by text instead of opening
                            the app, plus a daily cash-position message. See
                            whatsappTransactions.ts / whatsapp-webhook/index.ts.
                            WHATSAPP_BOT_NUMBER is still blank (no Twilio WhatsApp
                            sender provisioned yet), same "built, not live yet"
                            state the Bank Aggregator connect flow above was in --
                            the card stays visible rather than hidden, matching how
                            every other not-yet-deployed integration in this app
                            (AI Advisor, AI categorization) shipped its full UI
                            ahead of the backend going live. */}
                        <CollapsibleSection title={t(language, 'whatsappLabel')} icon="message-circle" defaultOpen={false}>
                            <Text style={styles.hint}>
                                Log a sale or expense by texting it -- no need to open the app. You'll also get a daily message with yesterday's numbers and your cash position.
                            </Text>
                            {whatsappStatus.linked ? (
                                <View style={styles.dataSafetyCard}>
                                    <View style={styles.btnIconRow}>
                                        <Icon name="check-circle" size={14} color={Colors.textPrimary} />
                                        <Text style={styles.dataSafetyTitle}>{t(language, 'connectedLabel')}</Text>
                                    </View>
                                    <Text style={styles.dataSafetyBody}>{whatsappStatus.whatsappNumber}</Text>
                                    <TouchableOpacity style={[styles.dataBtn, { marginTop: 8 }]} onPress={handleDisconnectWhatsApp}>
                                        <Text style={styles.dataBtnText}>{t(language, 'disconnectBtn')}</Text>
                                    </TouchableOpacity>
                                </View>
                            ) : (
                                <TouchableOpacity style={styles.dataBtn} onPress={handleConnectWhatsApp} disabled={whatsappConnecting}>
                                    <View style={styles.btnIconRow}>
                                        <Icon name="message-circle" size={14} color={Colors.primary} />
                                        <Text style={styles.dataBtnText}>{whatsappConnecting ? t(language, 'openingWhatsappText') : t(language, 'connectWhatsappBtn')}</Text>
                                    </View>
                                </TouchableOpacity>
                            )}
                            {!WHATSAPP_BOT_NUMBER && (
                                <Text style={styles.hint}>Not live yet -- check back soon.</Text>
                            )}
                        </CollapsibleSection>
                    </CollapsibleSection>

                    {/* ANALYTICS */}
                    <SectionHeader icon="upload" title={t(language, 'sectionDataExport')} />

                    {/* Data & Backup */}
                    <View ref={dataBackupRef} collapsable={false}>
                    <CollapsibleSection title={t(language, 'dataBackupLabel')} icon="package" defaultOpen={false} forceOpen={navParams?.openDataBackup}>
                        {/* Must never claim everything is fine while
                            integrityIssueCount says otherwise -- that exact
                            contradiction (a green "synced to cloud" checkmark
                            next to a screen listing unreadable records) is
                            what broke a real user's trust in the app. Shown
                            only once there's actually something to back up. */}
                        {transactions.length > 0 && (
                            integrityIssueCount === 0 ? (
                                <View style={styles.dataSafetyCard}>
                                    <View style={styles.btnIconRow}>
                                        <Icon name="lock" size={14} color={Colors.textPrimary} />
                                        <Text style={styles.dataSafetyTitle}>{t(language, 'dataIsSafeLabel')}</Text>
                                    </View>
                                    <Text style={styles.dataSafetyBody}>
                                        All your data is backed up to the cloud automatically. Even if you lose your phone, log in from any device to restore it.
                                    </Text>
                                    <Text style={styles.dataSafetyStatus}>Last backup: synced to cloud ✓</Text>
                                </View>
                            ) : (
                                <TouchableOpacity style={styles.dataWarningCard} onPress={() => setCurrentScreen('data-integrity')}>
                                    <View style={styles.btnIconRow}>
                                        <Icon name="alert-triangle" size={14} color={Colors.expense} />
                                        <Text style={styles.dataWarningTitle}>{integrityIssueCount} Record{integrityIssueCount === 1 ? '' : 's'} Need Attention</Text>
                                    </View>
                                    <Text style={styles.dataWarningBody}>
                                        Everything else is backed up to the cloud normally, but {integrityIssueCount === 1 ? 'this record' : 'these records'} were encrypted before a past PIN reset and can't be decrypted on this device. Tap to review and clean them up.
                                    </Text>
                                </TouchableOpacity>
                            )
                        )}

                        <Section title={t(language, 'exportImportLabel')}>
                            <Text style={styles.hint}>
                                Download a JSON data file of your account — transactions, invoices, assets, loans, budgets, inventory, staff, payroll, goals, settings, and activity history. Import to restore it elsewhere. (Not the same as your Backup Password above -- that's a login credential, this is a data file.)
                            </Text>
                            <TouchableOpacity style={styles.dataBtn} onPress={handleExport}>
                                <View style={styles.btnIconRow}>
                                    <Icon name="package" size={14} color={Colors.primary} />
                                    <Text style={styles.dataBtnText}>{t(language, 'exportAllDataBtn')}</Text>
                                </View>
                            </TouchableOpacity>
                            <TouchableOpacity style={[styles.dataBtn, { marginTop: 8, backgroundColor: '#10b981' }]} onPress={handleAccountantExport}>
                                <View style={styles.btnIconRow}>
                                    <Icon name="bar-chart-2" size={14} color={Colors.primary} />
                                    <Text style={styles.dataBtnText}>{t(language, 'exportAccountantReportBtn')}</Text>
                                </View>
                            </TouchableOpacity>
                            <Text style={[styles.hint, { marginTop: 6 }]}>
                                Includes P&L, Balance Sheet, Cash Flow summary, and full transaction list — ready for your accountant or tax filing.
                            </Text>
                            <TouchableOpacity style={[styles.dataBtn, { marginTop: 8 }]} onPress={() => setImportModal(true)}>
                                <Text style={styles.dataBtnText}>{t(language, 'importData')}</Text>
                            </TouchableOpacity>
                        </Section>
                    </CollapsibleSection>
                    </View>

                    {/* Help & Support */}
                    <SectionHeader icon="help-circle" title={t(language, 'sectionSupport')} />
                    <CollapsibleSection title={t(language, 'helpSupportLabel')} icon="help-circle" defaultOpen={false}>
                        <Section title={t(language, 'talkToHumanLabel')}>
                            <Text style={styles.hint}>
                                {Config.SUPPORT_WHATSAPP_NUMBER
                                    ? "Have a question or stuck on something? Chat with the Quad360 team directly on WhatsApp."
                                    : "WhatsApp support isn't set up on this deployment yet — a support number needs to be configured before this can go live."}
                            </Text>
                            <TouchableOpacity
                                style={[styles.dataBtn, !Config.SUPPORT_WHATSAPP_NUMBER && { opacity: 0.5 }]}
                                disabled={!Config.SUPPORT_WHATSAPP_NUMBER}
                                onPress={() => openSupportChat(Config.SUPPORT_WHATSAPP_NUMBER)}
                            >
                                <View style={styles.btnIconRow}>
                                    <Icon name="message-circle" size={14} color={Colors.primary} />
                                    <Text style={styles.dataBtnText}>{t(language, 'chatOnWhatsappBtn')}</Text>
                                </View>
                            </TouchableOpacity>
                        </Section>
                    </CollapsibleSection>

                    {/* Sign Out is not destructive -- data stays safe in the
                        cloud -- so it gets a plain, neutral treatment instead
                        of living inside the red-flagged Danger Zone below,
                        which is reserved for the two genuinely irreversible
                        actions. */}
                    <Section title={t(language, 'signOut')}>
                        <Text style={styles.hint}>
                            Signs you out and clears the local cache. Your data is safely stored in the cloud and will be restored when you sign back in.
                        </Text>
                        <TouchableOpacity style={styles.dataBtn} onPress={handleClearData}>
                            <View style={styles.btnIconRow}>
                                <Icon name="log-out" size={14} color={Colors.primary} />
                                <Text style={styles.dataBtnText}>{t(language, 'signOutClearCacheBtn')}</Text>
                            </View>
                        </TouchableOpacity>
                    </Section>

                    {/* Danger Zone -- only the two genuinely irreversible
                        actions live here now. The red-tinted card border
                        (tone="danger") signals "handle carefully" even
                        while collapsed, not just once opened. */}
                    <SectionHeader icon="alert-triangle" title={t(language, 'dangerZone')} />
                    <CollapsibleSection title={t(language, 'dangerZone')} icon="alert-triangle" tone="danger" defaultOpen={false}>
                        {/* Owner-only: an invited accountant is meant to be
                            read+export only, but resetBusinessData's real
                            deletion is scoped to the account's own auth id
                            matching the workspace owner's id (see
                            deleteAllBusinessRecords in storage.ts) -- hiding
                            the button for anyone else keeps that consistent
                            at the UI layer too, not just silently no-op. */}
                        {canDeleteBusinessData(userRole) && (
                        <Section title={t(language, 'resetBusinessDataLabel')}>
                            <Text style={styles.hint}>
                                Permanently deletes all transactions, invoices, goals, assets, loans, and inventory. Your account and settings are kept — use this to start fresh without creating a new account.
                            </Text>
                            <TouchableOpacity style={styles.dangerBtn} onPress={handleResetBusinessData}>
                                <Text style={styles.dangerBtnText}>{t(language, 'resetBusinessDataLabel')}</Text>
                            </TouchableOpacity>
                        </Section>
                        )}

                        <Section title={t(language, 'deleteAccountLabel')}>
                            <Text style={styles.hint}>
                                Permanently removes all your business data from the cloud. This cannot be undone.
                            </Text>
                            <TouchableOpacity style={[styles.dangerBtn, { borderColor: '#7f1d1d', backgroundColor: 'rgba(127,29,29,0.12)' }]} onPress={handleDeleteAccount}>
                                <Text style={[styles.dangerBtnText, { color: '#ef4444' }]}>{t(language, 'deleteAccountLabel')}</Text>
                            </TouchableOpacity>
                        </Section>
                    </CollapsibleSection>
                </View>
            </ScrollView>
            <FooterNav />

            {/* Invite Modal */}
            <Modal visible={inviteModal} animationType="slide" transparent>
                <View style={styles.modalOverlay}>
                    <View style={[styles.modalCard, constrainSheetWidth && styles.modalCardWide]}>
                        <Text style={styles.modalTitle}>{t(language, 'inviteTeamMemberModalTitle')}</Text>
                        {pendingCode ? (
                            <>
                                <Text style={styles.hint}>Invite created! Share this code with your team member:</Text>
                                <View style={styles.codeBox}>
                                    <Text style={styles.codeText}>{pendingCode}</Text>
                                </View>
                                <Text style={[styles.hint, { marginTop: 8 }]}>
                                    They enter this code on the "Join a Team" screen in the app along with their email and a new PIN.
                                </Text>
                                <View style={styles.shareChannelRow}>
                                    <TouchableOpacity style={styles.shareChannelBtn} onPress={handleShareInviteEmail}>
                                        <Text style={styles.shareChannelBtnText}>✉️ Email</Text>
                                    </TouchableOpacity>
                                    <TouchableOpacity style={styles.shareChannelBtn} onPress={handleShareInviteWhatsApp}>
                                        <Text style={styles.shareChannelBtnText}>💬 WhatsApp</Text>
                                    </TouchableOpacity>
                                    <TouchableOpacity style={styles.shareChannelBtn} onPress={handleShareInviteSMS}>
                                        <Text style={styles.shareChannelBtnText}>📱 Text</Text>
                                    </TouchableOpacity>
                                </View>
                                <TouchableOpacity style={styles.saveBtn} onPress={async () => {
                                    const msg = inviteShareMessage();
                                    if (Platform.OS === 'web') {
                                        if (navigator.share) { await navigator.share({ text: msg }); }
                                        else { await navigator.clipboard.writeText(msg); showAlert('Copied!', 'Invite code copied to clipboard.'); }
                                    } else {
                                        await Share.share({ message: msg });
                                    }
                                }}>
                                    <Text style={styles.saveBtnText}>{t(language, 'moreOptionsCopyBtn')}</Text>
                                </TouchableOpacity>
                                <TouchableOpacity style={styles.cancelBtn} onPress={() => { setInviteModal(false); setPendingCode(null); setPendingInviteEmail(''); }}>
                                    <Text style={styles.cancelBtnText}>{t(language, 'done')}</Text>
                                </TouchableOpacity>
                            </>
                        ) : (
                            <>
                                <Text style={styles.label}>{t(language, 'memberEmailLabel')}</Text>
                                <TextInput style={styles.input} value={inviteEmail} onChangeText={setInviteEmail}
                                    placeholder="colleague@company.com" placeholderTextColor={Colors.muted}
                                    autoCapitalize="none" keyboardType="email-address" />
                                <Text style={styles.label}>{t(language, 'roleLabel')}</Text>
                                <View style={styles.optRow}>
                                    <Opt label={t(language, 'adminRole')} active={inviteRole === 'admin'} onPress={() => setInviteRole('admin')} />
                                    <Opt label={t(language, 'accountantRole')} active={inviteRole === 'accountant'} onPress={() => setInviteRole('accountant')} />
                                    <Opt label={t(language, 'managerRole')} active={inviteRole === 'manager'} onPress={() => setInviteRole('manager')} />
                                    <Opt label={t(language, 'externalAccountantRole')} active={inviteRole === 'external_accountant'} onPress={() => setInviteRole('external_accountant')} />
                                    <Opt label={t(language, 'staffRole')} active={inviteRole === 'staff'} onPress={() => setInviteRole('staff')} />
                                    <Opt label={t(language, 'viewerRole')} active={inviteRole === 'viewer'} onPress={() => setInviteRole('viewer')} />
                                </View>
                                <Text style={[styles.hint, { marginTop: 10 }]}>
                                    {inviteRole === 'admin'
                                        ? 'Admin: everything you can do except permanently delete business data — can manage the team, payment settings, and publish to lenders.'
                                        : inviteRole === 'accountant'
                                        ? 'Accountant: full financial visibility, can record transactions, invoices and inventory, and export reports.'
                                        : inviteRole === 'manager'
                                        ? 'Manager: same day-to-day access as Accountant — records transactions, invoices and inventory, sees full reports.'
                                        : inviteRole === 'external_accountant'
                                        ? 'External Accountant: full read access to reports, reconciliation and analysis for a bookkeeper or auditor outside the business — no team, payment, or operational access.'
                                        : inviteRole === 'viewer'
                                        ? 'Viewer: can see reports, financial health and analysis — cannot add, edit or delete anything, anywhere. For a board member or investor who should be able to look, not touch.'
                                        : 'Staff: can add transactions only.'}
                                </Text>
                                <View style={[styles.modalBtns, { marginTop: 16 }]}>
                                    <TouchableOpacity style={styles.cancelBtn} onPress={() => setInviteModal(false)}>
                                        <Text style={styles.cancelBtnText}>{t(language, 'cancel')}</Text>
                                    </TouchableOpacity>
                                    <TouchableOpacity
                                        style={[styles.saveBtn, { flex: 1, marginBottom: 0 }, inviting && { opacity: 0.6 }]}
                                        onPress={handleInvite}
                                        disabled={inviting}
                                    >
                                        <Text style={styles.saveBtnText}>{inviting ? t(language, 'creatingText') : t(language, 'createInviteBtn')}</Text>
                                    </TouchableOpacity>
                                </View>
                            </>
                        )}
                    </View>
                </View>
            </Modal>

            {/* Claim Business Invite Modal -- an accountant sent you a code
                (they created the invite from their own side), not you
                inviting them -- the inverse of the modal just above. */}
            <Modal visible={claimModal} animationType="slide" transparent>
                <View style={styles.modalOverlay}>
                    <View style={[styles.modalCard, constrainSheetWidth && styles.modalCardWide]}>
                        <Text style={styles.modalTitle}>{t(language, 'enterAccountantInviteCodeBtn')}</Text>
                        <Text style={styles.hint}>
                            If an accountant has invited you to let them manage your business on Quad360, enter the code they sent you below. They'll get the same access as a team member you invited yourself.
                        </Text>
                        <Text style={styles.label}>{t(language, 'inviteCode')}</Text>
                        <TextInput
                            style={styles.input}
                            value={claimCode}
                            onChangeText={(v) => setClaimCode(v.toUpperCase())}
                            placeholder="ABC123"
                            placeholderTextColor={Colors.muted}
                            autoCapitalize="characters"
                            maxLength={6}
                        />
                        <View style={[styles.modalBtns, { marginTop: 16 }]}>
                            <TouchableOpacity style={styles.cancelBtn} onPress={() => setClaimModal(false)}>
                                <Text style={styles.cancelBtnText}>{t(language, 'cancel')}</Text>
                            </TouchableOpacity>
                            <TouchableOpacity
                                style={[styles.saveBtn, { flex: 1, marginBottom: 0 }, claimLoading && { opacity: 0.6 }]}
                                onPress={handleClaimBusinessInvite}
                                disabled={claimLoading}
                            >
                                <Text style={styles.saveBtnText}>{claimLoading ? t(language, 'addingText') : t(language, 'addAccountantBtn')}</Text>
                            </TouchableOpacity>
                        </View>
                    </View>
                </View>
            </Modal>

            {/* Import Modal */}
            <Modal visible={importModal} animationType="slide" transparent>
                <View style={styles.modalOverlay}>
                    <View style={[styles.modalCard, constrainSheetWidth && styles.modalCardWide]}>
                        <Text style={styles.modalTitle}>{t(language, 'importBackupTitle')}</Text>
                        <Text style={styles.hint}>Paste your Quad360 JSON backup below.</Text>
                        <TextInput
                            style={[styles.input, styles.importArea]}
                            value={importJson}
                            onChangeText={setImportJson}
                            multiline
                            placeholder={'{"version": 1, ...}'}
                            placeholderTextColor={Colors.muted}
                            textAlignVertical="top"
                        />
                        <View style={styles.modalBtns}>
                            <TouchableOpacity style={styles.cancelBtn} onPress={() => { setImportModal(false); setImportJson(''); }}>
                                <Text style={styles.cancelBtnText}>{t(language, 'cancel')}</Text>
                            </TouchableOpacity>
                            <TouchableOpacity style={[styles.saveBtn, { flex: 1, marginBottom: 0 }]} onPress={handleImport}>
                                <Text style={styles.saveBtnText}>{t(language, 'importBtn')}</Text>
                            </TouchableOpacity>
                        </View>
                    </View>
                </View>
            </Modal>

            {/* Reset Business Data Modal */}
            <Modal visible={resetModal} animationType="slide" transparent onRequestClose={() => setResetModal(false)}>
                <View style={styles.modalOverlay}>
                    <View style={[styles.modalCard, constrainSheetWidth && styles.modalCardWide]}>
                        <Text style={styles.modalTitle}>{t(language, 'resetBusinessDataLabel')}</Text>
                        <Text style={[styles.hint, { marginBottom: 12 }]}>
                            This permanently deletes all transactions, invoices, goals, assets, loans, and inventory.
                            Your account and settings are kept. This cannot be undone.
                        </Text>
                        <Text style={styles.label}>{t(language, 'typeResetConfirmLabel')}</Text>
                        <TextInput
                            style={[styles.input, { marginBottom: 16, letterSpacing: 2, fontWeight: '700' }]}
                            value={resetConfirmText}
                            onChangeText={v => setResetConfirmText(v.toUpperCase())}
                            placeholder="RESET"
                            placeholderTextColor={Colors.muted}
                            autoCapitalize="characters"
                        />
                        <View style={styles.modalBtns}>
                            <TouchableOpacity style={styles.cancelBtn} onPress={() => setResetModal(false)}>
                                <Text style={styles.cancelBtnText}>{t(language, 'cancel')}</Text>
                            </TouchableOpacity>
                            <TouchableOpacity
                                style={[styles.saveBtn, { flex: 1, marginBottom: 0, backgroundColor: resetConfirmText === 'RESET' ? Colors.expense : Colors.muted }]}
                                disabled={resetConfirmText !== 'RESET'}
                                onPress={() => {
                                    setResetModal(false);
                                    if (isDemoMode) { resetBusinessData(); return; }
                                    setPinConfirm({
                                        title: 'Confirm reset',
                                        message: 'Enter your PIN to permanently delete all transactions, invoices, goals, assets, loans, and inventory.',
                                        confirmLabel: 'Delete All Records',
                                        destructive: true,
                                        action: () => { auditEvents.businessDataReset(); resetBusinessData(); },
                                    });
                                }}
                            >
                                <Text style={styles.saveBtnText}>{t(language, 'deleteAllRecordsBtn')}</Text>
                            </TouchableOpacity>
                        </View>
                    </View>
                </View>
            </Modal>

            {/* Delete Account Modal */}
            <Modal visible={deleteModal} animationType="slide" transparent onRequestClose={() => setDeleteModal(false)}>
                <View style={styles.modalOverlay}>
                    <View style={[styles.modalCard, constrainSheetWidth && styles.modalCardWide]}>
                        <Text style={styles.modalTitle}>{t(language, 'deleteAccountLabel')}</Text>
                        <Text style={[styles.hint, { marginBottom: 12 }]}>
                            This permanently removes your account and ALL business data from the cloud.
                            This cannot be undone. You will need to create a new account to use Quad360 again.
                        </Text>
                        <Text style={styles.label}>{t(language, 'typeDeleteConfirmLabel')}</Text>
                        <TextInput
                            style={[styles.input, { marginBottom: 16, letterSpacing: 2, fontWeight: '700' }]}
                            value={deleteConfirmText}
                            onChangeText={v => setDeleteConfirmText(v.toUpperCase())}
                            placeholder="DELETE"
                            placeholderTextColor={Colors.muted}
                            autoCapitalize="characters"
                        />
                        <View style={styles.modalBtns}>
                            <TouchableOpacity style={styles.cancelBtn} onPress={() => setDeleteModal(false)}>
                                <Text style={styles.cancelBtnText}>{t(language, 'cancel')}</Text>
                            </TouchableOpacity>
                            <TouchableOpacity
                                style={[styles.saveBtn, { flex: 1, marginBottom: 0, backgroundColor: deleteConfirmText === 'DELETE' ? '#7f1d1d' : Colors.muted }]}
                                disabled={deleteConfirmText !== 'DELETE'}
                                onPress={() => {
                                    setDeleteModal(false);
                                    if (isDemoMode) { deleteAccount(); return; }
                                    setPinConfirm({
                                        title: 'Confirm account deletion',
                                        message: 'Enter your PIN to permanently delete your account and all business data from the cloud.',
                                        confirmLabel: 'Delete My Account',
                                        destructive: true,
                                        action: () => { auditEvents.accountDelete(); deleteAccount(); },
                                    });
                                }}
                            >
                                <Text style={styles.saveBtnText}>{t(language, 'deleteMyAccountBtn')}</Text>
                            </TouchableOpacity>
                        </View>
                    </View>
                </View>
            </Modal>

            <CurrencyAccountsModal visible={showCurrencyAccounts} onClose={() => setShowCurrencyAccounts(false)} />

            <PinConfirmModal
                visible={!!pinConfirm}
                title={pinConfirm?.title ?? ''}
                message={pinConfirm?.message ?? ''}
                confirmLabel={pinConfirm?.confirmLabel}
                destructive={pinConfirm?.destructive}
                onCancel={() => setPinConfirm(null)}
                onConfirm={() => {
                    const action = pinConfirm?.action;
                    setPinConfirm(null);
                    action?.();
                }}
            />
        </SafeAreaView>
    );
}

function SectionHeader({ icon, title }: { icon: IconName; title: string }) {
    return (
        <View style={styles.sectionHeaderMainRow}>
            <Icon name={icon} size={13} color={Colors.textPrimary} />
            <Text style={styles.sectionHeaderMain}>{title}</Text>
        </View>
    );
}

function CollapsibleSection({ title, children, defaultOpen = false, icon, tone = 'default', forceOpen }: {
    title: string; children: React.ReactNode; defaultOpen?: boolean; icon?: IconName; tone?: 'default' | 'danger'; forceOpen?: boolean;
}) {
    const [open, setOpen] = useState(defaultOpen);
    useEffect(() => {
        if (forceOpen) setOpen(true);
    }, [forceOpen]);
    const isDanger = tone === 'danger';
    return (
        <View style={[styles.section, isDanger && styles.sectionDanger]}>
            <TouchableOpacity style={styles.sectionHeader} onPress={() => setOpen(v => !v)}>
                <View style={styles.sectionHeaderLeft}>
                    {icon && <Icon name={icon} size={15} color={isDanger ? Colors.expense : Colors.textSecondary} />}
                    <Text style={[styles.sectionTitle, isDanger && { color: Colors.expense }]}>{title}</Text>
                </View>
                <Icon name={open ? 'chevron-down' : 'chevron-right'} size={16} color={Colors.textMuted} />
            </TouchableOpacity>
            {open && <View style={styles.sectionBody}>{children}</View>}
        </View>
    );
}

// One provider's secret-key connect/disconnect card. Write-only by design
// (see 025_payment_provider_secrets.sql): once saved, the key is never
// fetched back -- this only ever knows "connected" (true/false), not the
// key itself.
function ProviderKeyField({ provider, label, hintUrl, placeholder, canManage, onConnectionChange }: {
    provider: PaymentProvider; label: string; hintUrl: string; placeholder: string;
    canManage: boolean; onConnectionChange: (connected: boolean) => void;
}) {
    const { language } = useApp() as ReturnType<typeof useApp>;
    const [value, setValue]         = useState('');
    const [connected, setConnected] = useState<boolean | null>(null); // null = still checking
    const [saving, setSaving]       = useState(false);

    useEffect(() => {
        let cancelled = false;
        getConnectedProviders().then(result => {
            if (cancelled) return;
            setConnected(result[provider]);
            onConnectionChange(result[provider]);
        });
        return () => { cancelled = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [provider]);

    const handleSave = async () => {
        if (!canManage) { showAlert('Permission denied', 'Only the account owner or an admin can change payment settings.'); return; }
        if (!value.trim()) { showAlert('Secret key required', `Paste your ${label} secret key first.`); return; }
        setSaving(true);
        try {
            await savePaymentSecret(provider, value.trim());
            setValue('');
            setConnected(true);
            onConnectionChange(true);
            showAlert('✅ Connected', `${label} is connected. Customer payments will go straight into your own ${label} account.`);
        } catch (e: any) {
            showAlert('Could not save', e.message || 'Please try again.');
        } finally {
            setSaving(false);
        }
    };

    const handleDisconnect = () => {
        if (!canManage) { showAlert('Permission denied', 'Only the account owner or an admin can change payment settings.'); return; }
        confirmAction(
            `Disconnect ${label}?`,
            `Customers won't be able to pay via ${label} until you reconnect it.`,
            'Disconnect',
            async () => {
                try {
                    await deletePaymentSecret(provider);
                    setConnected(false);
                    onConnectionChange(false);
                } catch (e: any) {
                    showAlert('Could not disconnect', e.message || 'Please try again.');
                }
            },
            true,
        );
    };

    return (
        <Section title={label}>
            <Text style={styles.hint}>Get your secret key from {hintUrl}</Text>
            {connected ? (
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 4 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                        <Icon name="check" size={13} color={Colors.success} />
                        <Text style={{ fontSize: 13, fontWeight: '700', color: Colors.success }}>{t(language, 'connectedLabel')}</Text>
                    </View>
                    <TouchableOpacity onPress={handleDisconnect}>
                        <Text style={{ fontSize: 12, color: Colors.textMuted, fontWeight: '600' }}>{t(language, 'disconnectBtn')}</Text>
                    </TouchableOpacity>
                </View>
            ) : (
                <>
                    <TextInput
                        style={styles.input}
                        value={value}
                        onChangeText={setValue}
                        placeholder={placeholder}
                        placeholderTextColor={Colors.muted}
                        autoCapitalize="none"
                        autoCorrect={false}
                        secureTextEntry
                    />
                    <TouchableOpacity
                        style={[styles.saveBtn, { marginTop: 8 }, saving && { opacity: 0.6 }]}
                        onPress={handleSave}
                        disabled={saving}
                    >
                        <Text style={styles.saveBtnText}>{saving ? t(language, 'connectingText') : `${t(language, 'connectWord')} ${label}`}</Text>
                    </TouchableOpacity>
                </>
            )}
        </Section>
    );
}

// One accounting system's connect/sync/disconnect card -- OAuth instead of
// a pasted secret key (ProviderKeyField above), so "Connect" hands off to
// the provider's own consent page rather than taking input here. Polls
// status once on mount; there's no webhook telling this screen the OAuth
// callback (which runs entirely server-side, in a browser tab this
// component has no handle to) just finished, so the owner taps "Refresh
// status" after connecting -- same tab-hands-off-then-comes-back shape as
// PaymentLinkScreen's checkout redirect, just without that screen's
// same-tab navigation (this is a background connection, not a checkout the
// user needs to complete before continuing).
function AccountingProviderField({ provider, label, canManage, transactions, addTransaction, updateTransaction }: {
    provider: AccountingProvider; label: string; canManage: boolean;
    transactions: import('../types').Transaction[];
    addTransaction: (tx: Omit<import('../types').Transaction, 'id'> & { id?: string }) => void;
    updateTransaction: (id: string, tx: Partial<import('../types').Transaction>) => void;
}) {
    const { language } = useApp() as ReturnType<typeof useApp>;
    const [info, setInfo] = useState<AccountingConnectionInfo | 'loading'>('loading');
    const [connecting, setConnecting] = useState(false);
    const [syncing, setSyncing] = useState(false);
    // Set only while a category review is actually up -- see
    // CategoryReviewModal below. Holding the raw+categorized sync results
    // here lets "Save & Continue" re-categorize and finish the same sync
    // instead of asking the owner to tap "Sync now" a second time.
    const [review, setReview] = useState<{
        fresh: Awaited<ReturnType<typeof fetchAndReconcileAccountingTransactions>>['fresh'];
        changed: Awaited<ReturnType<typeof fetchAndReconcileAccountingTransactions>>['changed'];
        unmapped: UnmappedExternalCategory[];
    } | null>(null);

    const refreshStatus = async () => {
        const all = await getAccountingConnectionStatus();
        setInfo(all[provider]);
    };

    useEffect(() => {
        let cancelled = false;
        getAccountingConnectionStatus().then(all => { if (!cancelled) setInfo(all[provider]); });
        return () => { cancelled = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [provider]);

    const handleConnect = async () => {
        if (!canManage) { showAlert('Permission denied', 'Only the account owner or an admin can manage accounting connections.'); return; }
        setConnecting(true);
        try {
            await connectAccountingProvider(provider);
        } catch (e: any) {
            showAlert('Could not connect', e.message || 'Please try again.');
        } finally {
            setConnecting(false);
        }
    };

    const handleDisconnect = () => {
        if (!canManage) { showAlert('Permission denied', 'Only the account owner or an admin can manage accounting connections.'); return; }
        confirmAction(
            `Disconnect ${label}?`,
            'Quad360 will stop pulling in transactions from this account. Transactions already imported stay as they are.',
            'Disconnect',
            async () => {
                try {
                    await disconnectAccountingProvider(provider);
                    await refreshStatus();
                } catch (e: any) {
                    showAlert('Could not disconnect', e.message || 'Please try again.');
                }
            },
            true,
        );
    };

    // The part that actually writes: new rows via addTransaction, rows the
    // source system has since edited via updateTransaction on the matching
    // local id (never a second addTransaction, which would duplicate it).
    const applyCategorized = async (categorized: Awaited<ReturnType<typeof categorizeAccountingRows>>) => {
        for (const c of categorized.candidates) {
            addTransaction({
                date: c.date, description: c.description, amount: c.amount,
                type: c.type, category: c.category, status: 'paid',
                source: provider, externalId: c.externalId,
            });
        }
        for (const { id, candidate: c } of categorized.changed) {
            updateTransaction(id, { date: c.date, description: c.description, amount: c.amount, type: c.type, category: c.category });
        }
        const unmappedCount = categorized.candidates.filter(c => c.isUnmappedCategory).length + categorized.changed.filter(c => c.candidate.isUnmappedCategory).length;
        const parts = [`Imported ${categorized.candidates.length} transaction${categorized.candidates.length !== 1 ? 's' : ''}.`];
        if (categorized.changed.length > 0) parts.push(`Updated ${categorized.changed.length} that changed in ${label}.`);
        if (unmappedCount > 0) parts.push(`${unmappedCount} used their ${label} category name as-is.`);
        showAlert('Sync complete', parts.join(' '));
        await refreshStatus();
    };

    const handleSync = async () => {
        if (!canManage) { showAlert('Permission denied', 'Only the account owner or an admin can manage accounting connections.'); return; }
        setSyncing(true);
        try {
            const existing: ExistingSyncedTransaction[] = transactions.map(t => ({
                id: t.id, externalId: t.externalId, date: t.date, description: t.description,
                amount: t.amount, type: t.type, category: t.category,
            }));
            const { fresh, changed } = await fetchAndReconcileAccountingTransactions(provider, existing);
            const categorized = await categorizeAccountingRows(provider, fresh, changed);
            if (categorized.unmappedExternalCategories.length > 0) {
                // Hand off to the review modal -- it calls applyCategorized
                // itself once the owner saves or skips, so this sync isn't
                // "done" from the caller's point of view until then.
                setReview({ fresh, changed, unmapped: categorized.unmappedExternalCategories });
                return;
            }
            await applyCategorized(categorized);
        } catch (e: any) {
            showAlert('Sync failed', e.message || 'Please try again.');
        } finally {
            setSyncing(false);
        }
    };

    const connected = info !== 'loading' && info.status === 'connected';
    const hasError = info !== 'loading' && info.status === 'error';
    const isUnknown = info !== 'loading' && info.status === 'unknown';

    return (
        <Section title={label}>
            {info === 'loading' ? (
                <Text style={styles.hint}>{t(language, 'checkingConnectionText')}</Text>
            ) : isUnknown ? (
                <View>
                    <Text style={[styles.hint, { color: Colors.expense }]}>Could not check connection status -- this doesn't mean {label} is disconnected, just that the check itself failed.</Text>
                    <TouchableOpacity onPress={refreshStatus} style={[styles.saveBtn, { marginTop: 8 }]}>
                        <Text style={styles.saveBtnText}>{t(language, 'retryBtn')}</Text>
                    </TouchableOpacity>
                </View>
            ) : connected || hasError ? (
                <View>
                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 4 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flex: 1 }}>
                            <Icon name={hasError ? 'alert-triangle' : 'check'} size={13} color={hasError ? Colors.expense : Colors.success} />
                            <Text style={{ fontSize: 13, fontWeight: '700', color: hasError ? Colors.expense : Colors.success }} numberOfLines={1}>
                                {hasError ? t(language, 'connectionErrorText') : `${t(language, 'connectedLabel')}${info.externalAccountName ? ` — ${info.externalAccountName}` : ''}`}
                            </Text>
                        </View>
                        <TouchableOpacity onPress={handleDisconnect}>
                            <Text style={{ fontSize: 12, color: Colors.textMuted, fontWeight: '600' }}>{t(language, 'disconnectBtn')}</Text>
                        </TouchableOpacity>
                    </View>
                    {hasError && info.errorMessage && (
                        <Text style={[styles.hint, { color: Colors.expense, marginTop: 4 }]}>{info.errorMessage}</Text>
                    )}
                    <Text style={[styles.hint, { marginTop: 4 }]}>
                        {info.lastSyncedAt ? `Last synced ${new Date(info.lastSyncedAt).toLocaleString()}` : t(language, 'neverSyncedText')}
                    </Text>
                    <TouchableOpacity
                        style={[styles.saveBtn, { marginTop: 8 }, syncing && { opacity: 0.6 }]}
                        onPress={handleSync}
                        disabled={syncing}
                    >
                        <Text style={styles.saveBtnText}>{syncing ? t(language, 'syncingText') : t(language, 'syncNowBtn')}</Text>
                    </TouchableOpacity>
                </View>
            ) : (
                <>
                    <TouchableOpacity
                        style={[styles.saveBtn, { marginTop: 4 }, connecting && { opacity: 0.6 }]}
                        onPress={handleConnect}
                        disabled={connecting}
                    >
                        <Text style={styles.saveBtnText}>{connecting ? t(language, 'openingText') : `${t(language, 'connectWord')} ${label}`}</Text>
                    </TouchableOpacity>
                    <TouchableOpacity onPress={refreshStatus} style={{ marginTop: 8, alignSelf: 'center' }}>
                        <Text style={{ fontSize: 12, color: Colors.textMuted, fontWeight: '600' }}>{t(language, 'alreadyConnectedRefreshText')}</Text>
                    </TouchableOpacity>
                </>
            )}

            {review && (
                <CategoryReviewModal
                    provider={provider}
                    label={label}
                    unmapped={review.unmapped}
                    onDone={async (savedAny) => {
                        const { fresh, changed } = review;
                        setReview(null);
                        try {
                            // Re-categorize locally against whatever mappings
                            // were just saved (or, on skip, unchanged) --
                            // no second provider fetch needed.
                            const categorized = await categorizeAccountingRows(provider, fresh, changed);
                            await applyCategorized(categorized);
                        } catch (e: any) {
                            showAlert('Sync failed', e.message || 'Please try again.');
                        } finally {
                            setSyncing(false);
                        }
                    }}
                />
            )}
        </Section>
    );
}

// Mono Connect -- direct, consent-based bank linking. Simpler than
// AccountingProviderField above in one real way: there's no category-review
// step, since a bank narration ("POS-PURCHASE 123 SHOPRITE") has no
// provider-defined category worth mapping the way QuickBooks/Xero's own
// chart of accounts does -- fetchAndReconcileMonoTransactions already runs
// every row through Quad360's own classifyByDescription (the same
// categorizer a manually-typed transaction gets) before this ever sees it.
// One real extra state AccountingProviderField doesn't have: 'pending' --
// linking finishes asynchronously via mono-webhook (anywhere from ~0.1s to
// a few minutes per Mono's own docs), so there's a real gap between "the
// owner finished Mono's hosted flow" and "Quad360 actually knows the
// account id," which the UI has to represent honestly rather than silently
// sitting on the old "not connected" button.
function MonoConnectionField({ canManage, businessName, industry, transactions, addTransaction, updateTransaction }: {
    canManage: boolean; businessName: string; industry?: string;
    transactions: import('../types').Transaction[];
    addTransaction: (tx: Omit<import('../types').Transaction, 'id'> & { id?: string }) => void;
    updateTransaction: (id: string, tx: Partial<import('../types').Transaction>) => void;
}) {
    const { language } = useApp() as ReturnType<typeof useApp>;
    const [info, setInfo] = useState<MonoConnectionInfo | 'loading'>('loading');
    const [connecting, setConnecting] = useState(false);
    const [syncing, setSyncing] = useState(false);

    const refreshStatus = async () => setInfo(await getMonoConnectionStatus());

    useEffect(() => {
        let cancelled = false;
        getMonoConnectionStatus().then(i => { if (!cancelled) setInfo(i); });
        return () => { cancelled = true; };
    }, []);

    const handleConnect = async () => {
        if (!canManage) { showAlert('Permission denied', 'Only the account owner or an admin can manage bank connections.'); return; }
        setConnecting(true);
        try {
            await connectMonoAccount(businessName);
            // The account only finishes linking once mono-webhook's events
            // arrive, not immediately on return from the hosted flow -- a
            // status refresh here just picks up the 'pending' row this
            // function's own initiate call already wrote.
            await refreshStatus();
        } catch (e: any) {
            showAlert('Could not connect', e.message || 'Please try again.');
        } finally {
            setConnecting(false);
        }
    };

    const handleDisconnect = () => {
        if (!canManage) { showAlert('Permission denied', 'Only the account owner or an admin can manage bank connections.'); return; }
        confirmAction(
            'Disconnect your bank account?',
            'Quad360 will stop pulling in transactions from this account. Transactions already imported stay as they are.',
            'Disconnect',
            async () => {
                try {
                    await disconnectMonoAccount();
                    await refreshStatus();
                } catch (e: any) {
                    showAlert('Could not disconnect', e.message || 'Please try again.');
                }
            },
            true,
        );
    };

    const handleSync = async () => {
        if (!canManage) { showAlert('Permission denied', 'Only the account owner or an admin can manage bank connections.'); return; }
        setSyncing(true);
        try {
            const existing: ExistingSyncedTransaction[] = transactions.map(t => ({
                id: t.id, externalId: t.externalId, date: t.date, description: t.description,
                amount: t.amount, type: t.type, category: t.category,
            }));
            const { fresh, changed, unchangedImported } = await fetchAndReconcileMonoTransactions(existing, industry);
            for (const c of fresh) {
                addTransaction({ date: c.date, description: c.description, amount: c.amount, type: c.type, category: c.category, status: 'paid', source: 'mono', externalId: c.externalId });
            }
            for (const { id, candidate: c } of changed) {
                updateTransaction(id, { date: c.date, description: c.description, amount: c.amount, type: c.type, category: c.category });
            }
            const parts = [`Imported ${fresh.length} transaction${fresh.length !== 1 ? 's' : ''}.`];
            if (changed.length > 0) parts.push(`Updated ${changed.length} that changed.`);
            if (unchangedImported > 0) parts.push(`${unchangedImported} already up to date.`);
            showAlert('Sync complete', parts.join(' '));
            await refreshStatus();
        } catch (e: any) {
            showAlert('Sync failed', e.message || 'Please try again.');
        } finally {
            setSyncing(false);
        }
    };

    const connected = info !== 'loading' && info.status === 'connected';
    const hasError = info !== 'loading' && info.status === 'error';
    const isUnknown = info !== 'loading' && info.status === 'unknown';
    const isPending = info !== 'loading' && info.status === 'pending';
    const dataNotReady = connected && info.dataStatus !== 'available' && info.dataStatus !== 'partial';

    return (
        <Section title={t(language, 'connectBankMonoLabel')}>
            {info === 'loading' ? (
                <Text style={styles.hint}>{t(language, 'checkingConnectionText')}</Text>
            ) : isUnknown ? (
                <View>
                    <Text style={[styles.hint, { color: Colors.expense }]}>Could not check connection status -- this doesn't mean your bank is disconnected, just that the check itself failed.</Text>
                    <TouchableOpacity onPress={refreshStatus} style={[styles.saveBtn, { marginTop: 8 }]}>
                        <Text style={styles.saveBtnText}>{t(language, 'retryBtn')}</Text>
                    </TouchableOpacity>
                </View>
            ) : isPending ? (
                <View>
                    <Text style={[styles.hint, { color: Colors.warning }]}>Finishing your bank's connection -- this usually takes a few seconds to a couple of minutes. If you closed the bank window before finishing, tap "Start over" to pick a bank again.</Text>
                    <TouchableOpacity onPress={refreshStatus} style={[styles.saveBtn, { marginTop: 8 }]}>
                        <Text style={styles.saveBtnText}>{t(language, 'refreshStatusBtn')}</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                        onPress={handleConnect}
                        disabled={connecting}
                        style={{ marginTop: 8, alignSelf: 'center' }}
                    >
                        <Text style={{ fontSize: 12, color: Colors.textMuted, fontWeight: '600' }}>{connecting ? t(language, 'openingText') : t(language, 'startOverBtn')}</Text>
                    </TouchableOpacity>
                </View>
            ) : connected || hasError ? (
                <View>
                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 4 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flex: 1 }}>
                            <Icon name={hasError ? 'alert-triangle' : 'check'} size={13} color={hasError ? Colors.expense : Colors.success} />
                            <Text style={{ fontSize: 13, fontWeight: '700', color: hasError ? Colors.expense : Colors.success }} numberOfLines={1}>
                                {hasError ? t(language, 'connectionErrorText') : `${t(language, 'connectedLabel')}${info.bankName ? ` — ${info.bankName}` : ''}${info.accountNumber ? ` ${info.accountNumber}` : ''}`}
                            </Text>
                        </View>
                        <TouchableOpacity onPress={handleDisconnect}>
                            <Text style={{ fontSize: 12, color: Colors.textMuted, fontWeight: '600' }}>{t(language, 'disconnectBtn')}</Text>
                        </TouchableOpacity>
                    </View>
                    {hasError && info.errorMessage && (
                        <Text style={[styles.hint, { color: Colors.expense, marginTop: 4 }]}>{info.errorMessage}</Text>
                    )}
                    {dataNotReady ? (
                        <Text style={[styles.hint, { marginTop: 4 }]}>Your bank is still preparing this account's transaction history -- try syncing again shortly.</Text>
                    ) : (
                        <Text style={[styles.hint, { marginTop: 4 }]}>
                            {info.lastSyncedAt ? `Last synced ${new Date(info.lastSyncedAt).toLocaleString()}` : t(language, 'neverSyncedText')}
                        </Text>
                    )}
                    <TouchableOpacity
                        style={[styles.saveBtn, { marginTop: 8 }, syncing && { opacity: 0.6 }]}
                        onPress={handleSync}
                        disabled={syncing}
                    >
                        <Text style={styles.saveBtnText}>{syncing ? t(language, 'syncingText') : t(language, 'syncNowBtn')}</Text>
                    </TouchableOpacity>
                </View>
            ) : (
                <>
                    <TouchableOpacity
                        style={[styles.saveBtn, { marginTop: 4 }, connecting && { opacity: 0.6 }]}
                        onPress={handleConnect}
                        disabled={connecting}
                    >
                        <Text style={styles.saveBtnText}>{connecting ? t(language, 'openingText') : t(language, 'connectBankAccountBtn')}</Text>
                    </TouchableOpacity>
                    <TouchableOpacity onPress={refreshStatus} style={{ marginTop: 8, alignSelf: 'center' }}>
                        <Text style={{ fontSize: 12, color: Colors.textMuted, fontWeight: '600' }}>{t(language, 'alreadyConnectedRefreshText')}</Text>
                    </TouchableOpacity>
                </>
            )}
        </Section>
    );
}

// Lets the owner assign each of this sync's genuinely-unrecognized provider
// category labels to a Quad360 income/expense category before the
// transactions carrying them are saved -- see the "unmappedExternalCategories"
// doc comment in accountingSync.ts for why this exists (without it, an
// unmapped category has no path to ever become mapped). "Skip for now"
// proceeds without saving any mapping, so those categories stay unmapped
// and get offered for review again on the next sync rather than silently
// locking in a choice nobody actually made.
function CategoryReviewModal({ provider, label, unmapped, onDone }: {
    provider: AccountingProvider; label: string; unmapped: UnmappedExternalCategory[];
    onDone: (savedAny: boolean) => void;
}) {
    const { language } = useApp() as ReturnType<typeof useApp>;
    const [choices, setChoices] = useState<Record<string, { type: 'income' | 'expense'; category: string }>>(() => {
        const initial: Record<string, { type: 'income' | 'expense'; category: string }> = {};
        for (const u of unmapped) initial[u.externalCategory] = { type: u.fallbackType, category: u.externalCategory };
        return initial;
    });
    const [saving, setSaving] = useState(false);

    const handleSaveAndContinue = async () => {
        setSaving(true);
        try {
            for (const u of unmapped) {
                const choice = choices[u.externalCategory];
                if (!choice.category.trim()) continue; // an emptied-out category name just falls back to the raw label next time, not saved as blank
                await saveCategoryMapping(provider, u.externalCategory, choice.type, choice.category.trim());
            }
            onDone(true);
        } catch (e: any) {
            showAlert('Could not save categories', e.message || 'Please try again.');
            setSaving(false);
        }
    };

    return (
        <Modal visible transparent animationType="fade">
            <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'center', padding: 20 }}>
                <View style={{ backgroundColor: Colors.card, borderRadius: 16, padding: 20, maxHeight: '80%' }}>
                    <Text style={{ fontSize: 15, fontWeight: '800', color: Colors.textPrimary, marginBottom: 4 }}>
                        {unmapped.length} {label} categor{unmapped.length === 1 ? 'y needs' : 'ies need'} a quick look
                    </Text>
                    <Text style={[styles.hint, { marginBottom: 12 }]}>
                        These didn't match anything Quad360 already knows. Confirm how each should be recorded -- Quad360 will remember your choice for future syncs.
                    </Text>
                    <ScrollView style={{ maxHeight: 360 }}>
                        {unmapped.map(u => {
                            const choice = choices[u.externalCategory];
                            return (
                                <View key={u.externalCategory} style={{ marginBottom: 14, paddingBottom: 14, borderBottomWidth: 1, borderBottomColor: Colors.border }}>
                                    <Text style={{ fontSize: 12.5, fontWeight: '700', color: Colors.textPrimary, marginBottom: 6 }} numberOfLines={1}>{u.externalCategory}</Text>
                                    <View style={{ flexDirection: 'row', gap: 8, marginBottom: 6 }}>
                                        {(['income', 'expense'] as const).map(ty => (
                                            <TouchableOpacity
                                                key={ty}
                                                onPress={() => setChoices(c => ({ ...c, [u.externalCategory]: { ...c[u.externalCategory], type: ty } }))}
                                                style={{
                                                    paddingHorizontal: 12, paddingVertical: 6, borderRadius: 8, borderWidth: 1,
                                                    borderColor: choice.type === ty ? Colors.primary : Colors.border,
                                                    backgroundColor: choice.type === ty ? Colors.primary + '15' : 'transparent',
                                                }}
                                            >
                                                <Text style={{ fontSize: 12, fontWeight: '700', color: choice.type === ty ? Colors.primary : Colors.textMuted }}>
                                                    {ty === 'income' ? t(language, 'income') : t(language, 'expense')}
                                                </Text>
                                            </TouchableOpacity>
                                        ))}
                                    </View>
                                    <TextInput
                                        style={styles.input}
                                        value={choice.category}
                                        onChangeText={v => setChoices(c => ({ ...c, [u.externalCategory]: { ...c[u.externalCategory], category: v } }))}
                                        placeholder="Quad360 category name"
                                        placeholderTextColor={Colors.muted}
                                    />
                                </View>
                            );
                        })}
                    </ScrollView>
                    <View style={{ flexDirection: 'row', gap: 10, marginTop: 4 }}>
                        <TouchableOpacity style={[styles.saveBtn, { flex: 1, backgroundColor: Colors.bg, borderWidth: 1, borderColor: Colors.border }]} onPress={() => onDone(false)} disabled={saving}>
                            <Text style={[styles.saveBtnText, { color: Colors.textPrimary }]}>{t(language, 'skipForNowBtn')}</Text>
                        </TouchableOpacity>
                        <TouchableOpacity style={[styles.saveBtn, { flex: 1 }, saving && { opacity: 0.6 }]} onPress={handleSaveAndContinue} disabled={saving}>
                            <Text style={styles.saveBtnText}>{saving ? t(language, 'savingText') : t(language, 'saveContinueBtn')}</Text>
                        </TouchableOpacity>
                    </View>
                </View>
            </View>
        </Modal>
    );
}

// A real, memorable password the owner can use to sign in directly on a
// device that's never seen this account before -- password first, then a
// 6-digit code emailed on the spot and typed right back in, all in the same
// tab (no clicking away to a link, which only works once and can land in
// the wrong browser if mail happens to open somewhere else). Separate from
// the per-device secret the PIN normally unlocks (see backupPassword.ts and
// the password-login edge function for why the two must stay independent);
// this is purely optional, and off by default.
function BackupPasswordSection() {
    const [isSet, setIsSet]           = useState<boolean | null>(null); // null = still checking
    const [password, setPassword]     = useState('');
    const [confirm, setConfirm]       = useState('');
    const [saving, setSaving]         = useState(false);

    useEffect(() => {
        let cancelled = false;
        getBackupPasswordStatus().then(result => { if (!cancelled) setIsSet(result); });
        return () => { cancelled = true; };
    }, []);

    const handleSave = async () => {
        if (password.length < 8) { showAlert('Too short', 'Password must be at least 8 characters.'); return; }
        if (password !== confirm) { showAlert('Password mismatch', 'The two passwords do not match.'); return; }
        setSaving(true);
        try {
            await setBackupPassword(password);
            setPassword(''); setConfirm('');
            setIsSet(true);
            showAlert('✅ Backup password set', 'You can now sign in on any new device with your email and this password, then a code we\'ll email you — no waiting on a link, just type it in.');
        } catch (e: any) {
            showAlert('Could not save', e.message || 'Please try again.');
        } finally {
            setSaving(false);
        }
    };

    const handleRemove = () => {
        confirmAction(
            'Remove backup password?',
            'You\'ll only be able to sign in on new devices by verifying your email again.',
            'Remove',
            async () => {
                try {
                    await deleteBackupPassword();
                    setIsSet(false);
                } catch (e: any) {
                    showAlert('Could not remove', e.message || 'Please try again.');
                }
            },
            true,
        );
    };

    const { language } = useApp() as ReturnType<typeof useApp>;
    return (
        <Section title={t(language, 'backupPasswordLabel')}>
            <Text style={styles.hint}>
                Optional. Your PIN only unlocks devices you've already set up — a new phone or browser still needs to verify your email first. Set a real password here once, and you can sign straight in on any new device instead.
            </Text>
            {isSet ? (
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 4 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                        <Icon name="check" size={13} color={Colors.success} />
                        <Text style={{ fontSize: 13, fontWeight: '700', color: Colors.success }}>{t(language, 'backupPasswordSetLabel')}</Text>
                    </View>
                    <TouchableOpacity onPress={handleRemove}>
                        <Text style={{ fontSize: 12, color: Colors.textMuted, fontWeight: '600' }}>{t(language, 'removeBtn')}</Text>
                    </TouchableOpacity>
                </View>
            ) : (
                <>
                    <FieldLabel>{t(language, 'newPasswordLabel')}</FieldLabel>
                    <TextInput style={styles.input} value={password} onChangeText={setPassword}
                        secureTextEntry autoCapitalize="none" autoCorrect={false}
                        placeholder="••••••••" placeholderTextColor={Colors.muted} />
                    <FieldLabel>{t(language, 'confirmPasswordLabel')}</FieldLabel>
                    <TextInput style={styles.input} value={confirm} onChangeText={setConfirm}
                        secureTextEntry autoCapitalize="none" autoCorrect={false}
                        placeholder="••••••••" placeholderTextColor={Colors.muted} />
                    <TouchableOpacity
                        style={[styles.saveBtn, { marginTop: 8 }, saving && { opacity: 0.6 }]}
                        onPress={handleSave}
                        disabled={saving}
                    >
                        <Text style={styles.saveBtnText}>{saving ? t(language, 'savingText') : t(language, 'setBackupPasswordBtn')}</Text>
                    </TouchableOpacity>
                </>
            )}
        </Section>
    );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
    return (
        <View style={styles.subsection}>
            <Text style={styles.subsectionTitle}>{title}</Text>
            {children}
        </View>
    );
}
function FieldLabel({ children }: { children: React.ReactNode }) {
    return <Text style={styles.label}>{children}</Text>;
}
function Opt({ label, active, onPress }: { label: string; active: boolean; onPress: () => void }) {
    return (
        <TouchableOpacity style={[styles.opt, active && styles.optActive]} onPress={onPress}>
            <Text style={styles.optText}>{label}</Text>
        </TouchableOpacity>
    );
}

const styles = StyleSheet.create({
    safe:   { flex: 1, backgroundColor: Colors.bg },
    scroll: { flex: 1 },
    pad:    { padding: Spacing.lg },
    title:  { fontSize: 20, fontWeight: 'bold', color: Colors.textPrimary, marginBottom: 2 },
    titleSubtitle: { fontSize: 13, color: Colors.textMuted, marginBottom: Spacing.xl, textTransform: 'capitalize' },

    // Shared icon + label row used for section headers and icon-prefixed
    // buttons throughout this screen.
    btnIconRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.xs },
    sectionHeaderMainRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.xs, marginBottom: Spacing.sm, marginTop: Spacing.lg },
    sectionHeaderMain: { fontSize: 12, fontWeight: '800', color: Colors.textMuted, letterSpacing: 0.8, textTransform: 'uppercase' },

    section:        {
        backgroundColor: Colors.surface, borderRadius: Radius.md, padding: Spacing.lg, marginBottom: Spacing.lg,
        borderWidth: 1, borderColor: Colors.border, ...Shadow.sm,
    },
    sectionDanger:  { borderColor: Colors.expense, backgroundColor: 'rgba(239,68,68,0.05)' },
    sectionHeader:  { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
    sectionHeaderLeft: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm },
    sectionTitle:   { fontSize: 15, fontWeight: 'bold', color: Colors.textPrimary },
    sectionBody:    { marginTop: Spacing.md },

    accessCard:      { backgroundColor: Colors.surface, borderRadius: Radius.md, padding: Spacing.lg, marginBottom: Spacing.lg, borderWidth: 1, borderColor: Colors.border, ...Shadow.sm },
    accessCardTitle: { fontSize: 13, fontWeight: '700', color: Colors.textSecondary },
    accessCardBody:  { fontSize: 12, color: Colors.textMuted, lineHeight: 18, marginTop: Spacing.xs },

    subsection:      { marginBottom: Spacing.lg },
    subsectionTitle: { fontSize: 13, fontWeight: 'bold', color: Colors.textSecondary, marginBottom: Spacing.sm, textTransform: 'uppercase', letterSpacing: 0.5 },

    hint:  { fontSize: 12, color: Colors.textMuted, lineHeight: 18, marginBottom: Spacing.sm },
    label: { fontSize: 12, color: Colors.textSecondary, fontWeight: '600', marginBottom: 6, marginTop: 10 },
    input: {
        backgroundColor: Colors.bg, borderWidth: 1, borderColor: Colors.border,
        borderRadius: Radius.sm, paddingHorizontal: Spacing.md, paddingVertical: 10,
        color: Colors.textPrimary, fontSize: 14,
    },
    optRow:    { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.sm },
    opt:       { paddingHorizontal: 14, paddingVertical: Spacing.sm, backgroundColor: Colors.bg, borderWidth: 1, borderColor: Colors.border, borderRadius: Radius.sm },
    optActive: { backgroundColor: Colors.primary, borderColor: Colors.primary },
    optText:   { color: Colors.textSecondary, fontSize: 13 },

    saveScopeHint: { fontSize: 11, color: Colors.textMuted, textAlign: 'center', marginBottom: Spacing.sm, fontStyle: 'italic' },
    saveBtn:     { backgroundColor: Colors.primary, paddingVertical: 14, borderRadius: 10, alignItems: 'center', marginBottom: Spacing.md },
    saveBtnText: { color: '#fff', fontWeight: 'bold', fontSize: 15 },
    locationsLinkBtn: { alignSelf: 'flex-start', marginTop: 8 },
    locationsLinkBtnText: { color: Colors.primary, fontWeight: '700', fontSize: 13 },
    cancelBtn:   { paddingVertical: Spacing.md, alignItems: 'center' },
    cancelBtnText: { color: Colors.textMuted, fontSize: 14 },

    dataBtn:     { backgroundColor: Colors.bg, borderWidth: 1, borderColor: Colors.primary, paddingVertical: Spacing.md, borderRadius: Radius.sm, alignItems: 'center' },
    dataBtnText: { color: Colors.primary, fontWeight: '600', fontSize: 14 },

    dangerBtn:     { backgroundColor: 'rgba(239,68,68,0.12)', borderWidth: 1, borderColor: Colors.expense, paddingVertical: Spacing.md, borderRadius: Radius.sm, alignItems: 'center' },
    dangerBtnText: { color: Colors.expense, fontWeight: '700', fontSize: 14 },

    dataSafetyCard:   { backgroundColor: 'rgba(0,102,204,0.08)', borderWidth: 1, borderColor: Colors.primary, borderRadius: Radius.md, padding: Spacing.lg, marginBottom: Spacing.lg },
    dataSafetyTitle:  { fontSize: 14, fontWeight: '700', color: Colors.textPrimary },
    dataSafetyBody:   { fontSize: 12, color: Colors.textSecondary, lineHeight: 18, marginBottom: Spacing.sm, marginTop: Spacing.xs },
    dataSafetyStatus: { fontSize: 12, color: Colors.income, fontWeight: '600' },
    dataWarningCard:  { backgroundColor: Colors.expense + '14', borderWidth: 1, borderColor: Colors.expense, borderRadius: Radius.md, padding: Spacing.lg, marginBottom: Spacing.lg },
    dataWarningTitle: { fontSize: 14, fontWeight: '700', color: Colors.textPrimary },
    dataWarningBody:  { fontSize: 12, color: Colors.textSecondary, lineHeight: 18, marginTop: Spacing.xs },

    modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'flex-end' },
    modalCard:    { backgroundColor: Colors.surface, borderTopLeftRadius: Radius.xl, borderTopRightRadius: Radius.xl, padding: Spacing.xxl, paddingBottom: 36, ...Shadow.md },
    modalCardWide: { maxWidth: 480, width: '100%', alignSelf: 'center' },
    modalTitle:   { fontSize: 17, fontWeight: 'bold', color: Colors.textPrimary, marginBottom: Spacing.sm },
    importArea:   { height: 180, marginBottom: Spacing.lg },
    modalBtns:    { flexDirection: 'row', gap: Spacing.md, alignItems: 'center' },

    memberRow:   { flexDirection: 'row', alignItems: 'center', paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: Colors.border },
    memberEmail: { fontSize: 13, color: Colors.textPrimary, marginBottom: Spacing.xs },
    memberMeta:  { flexDirection: 'row', gap: 6 },
    roleBadge:   { paddingHorizontal: 6, paddingVertical: 2, borderRadius: Radius.pill },
    roleText:    { fontSize: 10, fontWeight: 'bold' },

    codeBox:  { backgroundColor: Colors.bg, borderRadius: 10, padding: Spacing.xl, alignItems: 'center', marginVertical: Spacing.md },
    codeText: { fontSize: 32, fontWeight: 'bold', color: Colors.primary, letterSpacing: 8 },
    shareChannelRow: { flexDirection: 'row', gap: Spacing.sm, marginTop: Spacing.sm },
    shareChannelBtn: { flex: 1, backgroundColor: Colors.bg, borderRadius: Radius.md, paddingVertical: Spacing.md, alignItems: 'center', borderWidth: 1, borderColor: Colors.border },
    shareChannelBtnText: { color: Colors.text, fontWeight: '600', fontSize: 13 },
});
