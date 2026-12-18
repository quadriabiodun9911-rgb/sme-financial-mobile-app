/**
 * Two-Factor Authentication Setup Screen
 *
 * Enrolls a Supabase-native TOTP factor (auth.mfa) rather than the old
 * custom, app-only scheme (twoFactorAuth.ts) -- only a native factor lets
 * the database itself require step-up (aal2) at login, which is the whole
 * point of this migration (see nativeMfa.ts's header for the full plan).
 *
 * Two ways to land here:
 * - Normally, from Security Center -- enroll a primary authenticator,
 *   then optionally a second one as a backup.
 * - Forced, right after a one-time legacy 2FA verification at login
 *   (navParams.forceMfaMigration) -- this account still only has the old
 *   custom secret; it must establish a real native factor before the
 *   reminder banner goes away.
 */

import React, { useState, useEffect } from 'react';
import {
    SafeAreaView,
    ScrollView,
    View,
    Text,
    TouchableOpacity,
    StyleSheet,
    ActivityIndicator,
    TextInput,
} from 'react-native';
import QRCode from 'react-native-qrcode-svg';
import { useApp } from '../contexts/AppContext';
import { Colors } from '../theme/colors';
import Icon from '../components/ui/Icon';
import { Radius, Shadow, Spacing } from '../theme/tokens';
import Header from '../components/Header';
import FooterNav from '../components/FooterNav';
import PinConfirmModal from '../components/PinConfirmModal';
import { showAlert, confirmAction } from '../utils/webAlert';
import { accountDisplayName } from '../utils/storage';
import { auditEvents } from '../utils/auditLog';
import { formatTOTPSecret, disableTwoFactor } from '../utils/twoFactorAuth';
import {
    enrollTotpFactor,
    verifyTotpFactor,
    unenrollFactor,
    listAllTotpFactors,
} from '../utils/nativeMfa';
import { t, TranslationKey } from '../utils/i18n';

interface SetupStep {
    step: number;
    titleKey: TranslationKey;
    description: string;
}

const SETUP_STEPS: SetupStep[] = [
    { step: 1, titleKey: 'installAuthenticatorStepTitle', description: 'Download Google Authenticator, Authy, or Microsoft Authenticator' },
    { step: 2, titleKey: 'scanQrCodeStepTitle', description: 'Open your authenticator app and scan the QR code' },
    { step: 3, titleKey: 'verifyCodeStepTitle', description: 'Enter the 6-digit code from your authenticator' },
];

type NativeFactor = { id: string; friendlyName: string; status: string };

export default function TwoFactorSetupScreen() {
    const { user, isDemoMode, navParams, clearNavParamsFlag, language } = useApp() as ReturnType<typeof useApp>;

    const [factors, setFactors] = useState<NativeFactor[]>([]);
    const [loading, setLoading] = useState(true);
    const [setupStep, setSetupStep] = useState(0);
    // Whether the enrollment currently in progress is the primary factor
    // or the optional second (backup) one -- same QR/verify UI either way,
    // just a different friendlyName and a different "what happens next".
    const [isBackupEnrollment, setIsBackupEnrollment] = useState(false);
    const [pendingFactorId, setPendingFactorId] = useState('');
    const [qrUri, setQrUri] = useState('');
    const [secret, setSecret] = useState('');
    const [verificationCode, setVerificationCode] = useState('');
    const [verifying, setVerifying] = useState(false);
    const [codeError, setCodeError] = useState('');
    const [enrollError, setEnrollError] = useState('');
    // Step-up PIN re-check before disabling 2FA -- same pattern as the other
    // high-risk actions in SettingsScreen.tsx (remove team member, reset
    // business data, delete account). Disabling 2FA on an unlocked, left-
    // open device shouldn't be a single tap-to-confirm away.
    const [showDisablePin, setShowDisablePin] = useState(false);

    const verifiedFactors = factors.filter(f => f.status === 'verified');
    const hasVerifiedFactor = verifiedFactors.length > 0;
    // Set only right after a legacy-2FA login verification, and only
    // until this account actually has a real native factor -- see
    // completeTwoFactorLogin (OptimizedContexts.tsx) for where it's set.
    const forceMigration = Boolean(navParams?.forceMfaMigration) && !hasVerifiedFactor;

    useEffect(() => {
        loadStatus();
    }, []);

    // Once a real factor exists, the migration reminder has done its job --
    // clear the flag so it doesn't keep nagging on every future visit to
    // this screen (e.g. to add a second factor later).
    useEffect(() => {
        if (hasVerifiedFactor && navParams?.forceMfaMigration) {
            clearNavParamsFlag('forceMfaMigration');
        }
    }, [hasVerifiedFactor, navParams?.forceMfaMigration]);

    const loadStatus = async () => {
        try {
            const all = await listAllTotpFactors();
            setFactors(all);
        } catch (e) {
            console.error('Failed to load 2FA status:', e);
        } finally {
            setLoading(false);
        }
    };

    const startSetup = async (backup: boolean) => {
        setEnrollError('');
        setIsBackupEnrollment(backup);
        const result = await enrollTotpFactor(backup ? 'Backup authenticator' : 'Primary authenticator');
        if (result.ok === false) {
            setEnrollError(result.error);
            return;
        }
        setPendingFactorId(result.factorId);
        setQrUri(result.qrUri);
        setSecret(result.secret);
        setSetupStep(1);
    };

    const handleVerifyCode = async () => {
        setCodeError('');
        if (!verificationCode || verificationCode.length !== 6) {
            setCodeError('Please enter a 6-digit code');
            return;
        }

        setVerifying(true);
        try {
            const isValid = await verifyTotpFactor(pendingFactorId, verificationCode);
            if (!isValid) {
                setCodeError('The code you entered is incorrect. Please try again.');
                return;
            }

            await loadStatus();
            setSetupStep(isBackupEnrollment ? 0 : 3);
            setVerificationCode('');
            if (!isDemoMode) auditEvents.twoFactorEnabled();
        } catch (e) {
            setCodeError(`Failed to verify code: ${e}`);
        } finally {
            setVerifying(false);
        }
    };

    const doDisable2FA = async () => {
        try {
            await Promise.all(factors.map(f => unenrollFactor(f.id)));
            // Clean up any lingering row from the old custom system too --
            // a half-migrated account (old row present, no native factor)
            // shouldn't still show as "enabled" anywhere that reads it.
            await disableTwoFactor().catch(() => {});
            setFactors([]);
            setSetupStep(0);
            if (!isDemoMode) auditEvents.twoFactorDisabled();
            showAlert(t(language, 'twoFaDisabledAlertTitle'), 'Two-factor authentication has been disabled.');
        } catch (e) {
            showAlert(t(language, 'error'), `Failed to disable 2FA: ${e}`);
        }
    };

    const handleDisable2FA = () => {
        confirmAction(t(language, 'disable2faConfirmTitle'), 'Are you sure you want to disable two-factor authentication?', t(language, 'disableBtn'), () => {
            // Demo mode has no real account/PIN behind it -- nothing to
            // step-up-verify, same reasoning as SettingsScreen's own
            // isDemoMode-gated PIN step-ups.
            if (isDemoMode) { doDisable2FA(); return; }
            setShowDisablePin(true);
        });
    };

    const handleRemoveFactor = (factorId: string, label: string) => {
        confirmAction(`Remove ${label}?`, 'You will no longer be able to use this authenticator to sign in.', t(language, 'removeBtn'), async () => {
            const ok = await unenrollFactor(factorId);
            if (ok) {
                await loadStatus();
                showAlert(t(language, 'removedAlertTitle'), `${label} has been removed.`);
            } else {
                showAlert(t(language, 'error'), 'Could not remove that authenticator. Try again.');
            }
        });
    };

    if (loading) {
        return (
            <SafeAreaView style={styles.safe}>
                <Header />
                <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center' }}>
                    <ActivityIndicator size="large" color={Colors.primary} />
                </View>
            </SafeAreaView>
        );
    }

    // setupStep !== 0 right after handleVerifyCode moves past the intro --
    // without this, this check would win on that very next render and the
    // "Add a backup authenticator?" screen below (reached by falling
    // through steps 0/1/2) would never be shown after enrolling a primary
    // factor. A fresh mount always starts setupStep back at 0, so this
    // still shows the normal "2FA is Enabled" screen on every later visit.
    if (hasVerifiedFactor && setupStep === 0) {
        return (
            <SafeAreaView style={styles.safe}>
                <Header />
                <ScrollView style={styles.scroll} contentContainerStyle={styles.pad}>
                    <Text style={styles.title}>{t(language, 'twoFactorAuthTitle')}</Text>

                    <View style={styles.statusCard}>
                        <View style={styles.statusIconWrap}>
                            <Icon name="check" size={28} color={Colors.income} />
                        </View>
                        <Text style={styles.statusTitle}>{t(language, 'twoFaEnabledStatusTitle')}</Text>
                        <Text style={styles.statusText}>Your account is protected with two-factor authentication, enforced by the server -- not just this app.</Text>
                    </View>

                    <Text style={styles.stepsLabel}>{t(language, 'yourAuthenticatorsLabel')}</Text>
                    {verifiedFactors.map(f => (
                        <View key={f.id} style={styles.factorRow}>
                            <Icon name="smartphone" size={16} color={Colors.textSecondary} />
                            <Text style={styles.factorLabel}>{f.friendlyName}</Text>
                            <TouchableOpacity onPress={() => handleRemoveFactor(f.id, f.friendlyName)}>
                                <Text style={styles.factorRemove}>{t(language, 'removeBtn')}</Text>
                            </TouchableOpacity>
                        </View>
                    ))}

                    {verifiedFactors.length < 2 ? (
                        <View style={styles.infoCard}>
                            <Text style={styles.infoText}>
                                You only have one authenticator. If you lose access to it, you won't be able to use a backup code to sign in -- add a second authenticator (a different device, or your password manager's TOTP support) as a safety net.
                            </Text>
                            <TouchableOpacity style={[styles.btn, styles.primaryBtn, { marginTop: Spacing.md }]} onPress={() => startSetup(true)}>
                                <Text style={styles.btnText}>{t(language, 'addBackupAuthenticatorInfoBtn')}</Text>
                            </TouchableOpacity>
                        </View>
                    ) : null}

                    {enrollError ? <Text style={styles.errorText}>{enrollError}</Text> : null}

                    <TouchableOpacity style={[styles.btn, styles.dangerBtn]} onPress={handleDisable2FA}>
                        <Text style={styles.btnText}>{t(language, 'disable2faBtn')}</Text>
                    </TouchableOpacity>
                </ScrollView>
                <FooterNav />

                <PinConfirmModal
                    visible={showDisablePin}
                    title={t(language, 'confirmDisabling2faTitle')}
                    message="Enter your PIN to disable two-factor authentication."
                    confirmLabel={t(language, 'disable2faBtn')}
                    destructive
                    onCancel={() => setShowDisablePin(false)}
                    onConfirm={() => { setShowDisablePin(false); doDisable2FA(); }}
                />
            </SafeAreaView>
        );
    }

    if (setupStep === 0) {
        return (
            <SafeAreaView style={styles.safe}>
                <Header />
                <ScrollView style={styles.scroll} contentContainerStyle={styles.pad}>
                    <Text style={styles.title}>{t(language, 'twoFactorAuthTitle')}</Text>
                    <Text style={styles.subtitle}>{t(language, 'twoFactorSetupSubtitle')}</Text>

                    {forceMigration && (
                        <View style={styles.migrationCard}>
                            <View style={styles.benefitTitleRow}>
                                <Icon name="alert-triangle" size={16} color={Colors.warning} />
                                <Text style={styles.migrationTitle}>{t(language, 'mfaNeedsResetupTitle')}</Text>
                            </View>
                            <Text style={styles.migrationText}>
                                We've upgraded two-factor authentication to be enforced by the server, not just the app. Your old authenticator entry no longer works for signing in -- scan a new QR code below to finish. This takes under a minute.
                            </Text>
                        </View>
                    )}

                    <View style={styles.benefitsCard}>
                        <View style={styles.benefitTitleRow}>
                            <Icon name="lock" size={16} color={Colors.textPrimary} />
                            <Text style={styles.benefitTitle}>{t(language, 'whatIs2faTitle')}</Text>
                        </View>
                        <Text style={styles.benefitText}>
                            Two-factor authentication requires you to verify your identity with something you know (your PIN) and something you have (your phone).
                        </Text>
                    </View>

                    <Text style={styles.stepsLabel}>{t(language, 'setupStepsLabel')}</Text>
                    {SETUP_STEPS.map((s) => (
                        <View key={s.step} style={styles.stepItem}>
                            <Text style={styles.stepNumber}>{s.step}</Text>
                            <View style={styles.stepContent}>
                                <Text style={styles.stepTitle}>{t(language, s.titleKey)}</Text>
                                <Text style={styles.stepDesc}>{s.description}</Text>
                            </View>
                        </View>
                    ))}

                    {enrollError ? <Text style={styles.errorText}>{enrollError}</Text> : null}

                    <TouchableOpacity style={styles.btn} onPress={() => startSetup(false)}>
                        <Text style={styles.btnText}>{t(language, 'startSetupBtn')}</Text>
                    </TouchableOpacity>
                </ScrollView>
                <FooterNav />
            </SafeAreaView>
        );
    }

    if (setupStep === 1) {
        return (
            <SafeAreaView style={styles.safe}>
                <Header />
                <ScrollView style={styles.scroll} contentContainerStyle={styles.pad}>
                    <Text style={styles.title}>{t(language, 'scanQrCodeStepTitle')}</Text>

                    <View style={styles.qrCard}>
                        <Text style={styles.qrLabel}>{t(language, 'openAuthenticatorScanLabel')}</Text>
                        <View style={styles.qrWrap}>
                            <QRCode value={qrUri} size={176} backgroundColor="#ffffff" color="#000000" />
                        </View>
                    </View>

                    <View style={styles.manualCard}>
                        <Text style={styles.manualLabel}>{t(language, 'orEnterManuallyLabel')}</Text>
                        <Text style={styles.manualKey}>{formatTOTPSecret(secret)}</Text>
                        <Text style={styles.manualHint}>Account: {accountDisplayName(user?.email)}</Text>
                    </View>

                    <TouchableOpacity style={styles.btn} onPress={() => setSetupStep(2)}>
                        <Text style={styles.btnText}>{t(language, 'scannedQrCodeBtn')}</Text>
                    </TouchableOpacity>
                </ScrollView>
                <FooterNav />
            </SafeAreaView>
        );
    }

    if (setupStep === 2) {
        return (
            <SafeAreaView style={styles.safe}>
                <Header />
                <ScrollView style={styles.scroll} contentContainerStyle={styles.pad}>
                    <Text style={styles.title}>{t(language, 'verifyCodeStepTitle')}</Text>
                    <Text style={styles.subtitle}>{t(language, 'enterSixDigitCodeSubtitle')}</Text>

                    <View style={styles.verifyCard}>
                        <TextInput
                            style={styles.codeInput}
                            placeholder="000000"
                            placeholderTextColor={Colors.textMuted}
                            keyboardType="number-pad"
                            maxLength={6}
                            value={verificationCode}
                            onChangeText={(text) => { setVerificationCode(text); if (codeError) setCodeError(''); }}
                            editable={!verifying}
                        />
                        {codeError ? <Text style={styles.errorText}>{codeError}</Text> : null}
                    </View>

                    <TouchableOpacity
                        style={[styles.btn, verifying && styles.btnDisabled]}
                        onPress={handleVerifyCode}
                        disabled={verifying || verificationCode.length !== 6}
                    >
                        {verifying ? (
                            <ActivityIndicator color="#fff" />
                        ) : (
                            <Text style={styles.btnText}>{t(language, 'verifyAndContinueBtn')}</Text>
                        )}
                    </TouchableOpacity>
                </ScrollView>
                <FooterNav />
            </SafeAreaView>
        );
    }

    // Primary factor just verified -- offer the optional backup factor
    // instead of the old "save backup codes" step (Supabase's native MFA
    // has no recovery-code concept; a second authenticator IS the backup).
    return (
        <SafeAreaView style={styles.safe}>
            <Header />
            <ScrollView style={styles.scroll} contentContainerStyle={styles.pad}>
                <View style={styles.completedRow}>
                    <Icon name="check-circle" size={18} color={Colors.income} />
                    <Text style={styles.completedLabel}>{t(language, 'primaryAuthenticatorSetUpLabel')}</Text>
                </View>

                <View style={styles.benefitsCard}>
                    <Text style={styles.benefitTitle}>{t(language, 'addBackupAuthenticatorQuestionTitle')}</Text>
                    <Text style={styles.benefitText}>
                        If you lose access to this device, you won't be able to sign in without one. Add a second authenticator now -- a different device, or your password manager's TOTP support -- as a safety net. You can also do this later from Security Center.
                    </Text>
                </View>

                <TouchableOpacity style={styles.btn} onPress={() => startSetup(true)}>
                    <Text style={styles.btnText}>{t(language, 'addBackupAuthenticatorBtn')}</Text>
                </TouchableOpacity>

                <TouchableOpacity style={[styles.btn, styles.primaryBtn]} onPress={() => setSetupStep(0)}>
                    <Text style={styles.btnText}>{t(language, 'skipForNowBtn')}</Text>
                </TouchableOpacity>
            </ScrollView>
            <FooterNav />
        </SafeAreaView>
    );
}

const styles = StyleSheet.create({
    safe: { flex: 1, backgroundColor: Colors.bg },
    scroll: { flex: 1 },
    pad: { padding: Spacing.lg, paddingBottom: 100, width: '100%', maxWidth: 560, alignSelf: 'center' },

    title: { fontSize: 26, fontWeight: 'bold', color: Colors.textPrimary, marginBottom: 4 },
    subtitle: { fontSize: 14, color: Colors.textMuted, marginBottom: Spacing.xl },

    statusCard: {
        backgroundColor: 'rgba(16,185,129,0.1)',
        borderWidth: 1,
        borderColor: Colors.income,
        borderRadius: Radius.md,
        padding: Spacing.xl,
        alignItems: 'center',
        marginBottom: Spacing.xl,
    },
    statusIconWrap: { marginBottom: Spacing.sm },
    statusTitle: { fontSize: 18, fontWeight: 'bold', color: Colors.textPrimary, marginBottom: 4 },
    statusText: { fontSize: 13, color: Colors.textSecondary, textAlign: 'center' },

    migrationCard: {
        backgroundColor: 'rgba(245,158,11,0.1)',
        borderWidth: 1,
        borderColor: Colors.warning,
        borderRadius: Radius.md,
        padding: Spacing.lg,
        marginBottom: Spacing.xl,
    },
    migrationTitle: { fontSize: 15, fontWeight: 'bold', color: Colors.textPrimary },
    migrationText: { fontSize: 13, color: Colors.textSecondary, lineHeight: 18, marginTop: Spacing.sm },

    infoCard: {
        backgroundColor: Colors.surface,
        borderRadius: Radius.md,
        padding: Spacing.lg,
        marginBottom: Spacing.lg,
        borderWidth: 1,
        borderColor: Colors.border,
        ...Shadow.sm,
    },
    infoLabel: { fontSize: 12, color: Colors.textMuted, marginBottom: Spacing.sm },
    infoValue: { fontSize: 28, fontWeight: 'bold', color: Colors.primary, marginBottom: Spacing.sm },
    infoText: { fontSize: 13, color: Colors.textSecondary, lineHeight: 18 },

    factorRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: Spacing.sm,
        backgroundColor: Colors.surface,
        borderRadius: 10,
        padding: Spacing.md,
        marginBottom: 10,
        borderWidth: 1,
        borderColor: Colors.border,
        ...Shadow.sm,
    },
    factorLabel: { flex: 1, fontSize: 14, fontWeight: '600', color: Colors.textPrimary },
    factorRemove: { fontSize: 13, color: Colors.expense, fontWeight: '600' },

    benefitsCard: {
        backgroundColor: Colors.surface,
        borderRadius: Radius.md,
        padding: Spacing.lg,
        marginBottom: Spacing.xl,
        borderLeftWidth: 4,
        borderLeftColor: Colors.primary,
        ...Shadow.sm,
    },
    benefitTitleRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, marginBottom: Spacing.sm },
    benefitTitle: { fontSize: 16, fontWeight: 'bold', color: Colors.textPrimary },
    benefitText: { fontSize: 13, color: Colors.textSecondary, lineHeight: 18 },

    stepsLabel: { fontSize: 14, fontWeight: '600', color: Colors.textPrimary, marginBottom: Spacing.md },
    stepItem: {
        flexDirection: 'row',
        backgroundColor: Colors.surface,
        borderRadius: 10,
        padding: Spacing.md,
        marginBottom: 10,
        alignItems: 'flex-start',
        borderWidth: 1,
        borderColor: Colors.border,
        ...Shadow.sm,
    },
    stepNumber: {
        fontSize: 18,
        fontWeight: 'bold',
        color: Colors.primary,
        marginRight: Spacing.md,
        minWidth: 30,
    },
    stepContent: { flex: 1 },
    stepTitle: { fontSize: 14, fontWeight: '600', color: Colors.textPrimary, marginBottom: 2 },
    stepDesc: { fontSize: 12, color: Colors.textMuted },

    qrCard: {
        backgroundColor: Colors.surface,
        borderRadius: Radius.md,
        padding: Spacing.xl,
        marginBottom: Spacing.lg,
        borderWidth: 1,
        borderColor: Colors.border,
        ...Shadow.sm,
    },
    qrLabel: { fontSize: 13, color: Colors.textSecondary, marginBottom: Spacing.lg, textAlign: 'center' },
    qrWrap: { alignSelf: 'center', backgroundColor: '#ffffff', padding: 14, borderRadius: Radius.md, ...Shadow.sm },

    manualCard: {
        backgroundColor: Colors.surface,
        borderRadius: Radius.md,
        padding: Spacing.lg,
        marginBottom: Spacing.xl,
        borderWidth: 1,
        borderColor: Colors.border,
        ...Shadow.sm,
    },
    manualLabel: { fontSize: 13, color: Colors.textMuted, marginBottom: Spacing.md },
    manualKey: {
        fontSize: 16,
        fontWeight: 'bold',
        color: Colors.textPrimary,
        fontFamily: 'monospace',
        marginBottom: Spacing.sm,
    },
    manualHint: { fontSize: 11, color: Colors.textMuted },

    verifyCard: {
        backgroundColor: Colors.surface,
        borderRadius: Radius.md,
        padding: Spacing.xl,
        marginBottom: Spacing.xl,
        alignItems: 'center',
        borderWidth: 1,
        borderColor: Colors.border,
        ...Shadow.sm,
    },
    codeInput: {
        fontSize: 28,
        fontWeight: 'bold',
        letterSpacing: 8,
        textAlign: 'center',
        color: Colors.textPrimary,
        borderBottomWidth: 2,
        borderBottomColor: Colors.primary,
        width: 200,
        paddingVertical: Spacing.md,
    },
    errorText: {
        fontSize: 13,
        color: Colors.expense,
        marginTop: Spacing.md,
        textAlign: 'center',
    },

    completedRow: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: Spacing.sm,
        marginTop: Spacing.xl,
        marginBottom: Spacing.xl,
    },
    completedLabel: {
        fontSize: 18,
        fontWeight: 'bold',
        color: Colors.income,
        textAlign: 'center',
    },

    btn: {
        backgroundColor: Colors.primary,
        paddingVertical: 13,
        borderRadius: 10,
        alignItems: 'center',
        marginBottom: Spacing.md,
        ...Shadow.sm,
    },
    btnDisabled: { opacity: 0.6 },
    btnText: { color: '#fff', fontWeight: 'bold', fontSize: 15 },
    dangerBtn: { backgroundColor: Colors.expense },
    primaryBtn: { backgroundColor: Colors.primary },
});
