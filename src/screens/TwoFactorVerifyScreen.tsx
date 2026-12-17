/**
 * Two-Factor Verification Screen
 *
 * Shown after a correct PIN when the account has 2FA enabled. The user must
 * enter a valid authenticator code (or a backup code) before `user` is set
 * and they're granted access to the dashboard — this is the real login-time
 * enforcement that was previously missing (2FA could be enabled and saved,
 * but nothing ever checked it again after that).
 */

import React, { useState } from 'react';
import {
    SafeAreaView, View, Text, TextInput, TouchableOpacity,
    StyleSheet, ActivityIndicator,
} from 'react-native';
import { useApp } from '../contexts/AppContext';
import { t } from '../utils/i18n';
import { Colors } from '../theme/colors';
import Icon from '../components/ui/Icon';
import { Radius, Shadow, Spacing } from '../theme/tokens';

export default function TwoFactorVerifyScreen() {
    const { pendingTwoFactorProfile, completeTwoFactorLogin, cancelTwoFactorLogin, language } = useApp() as ReturnType<typeof useApp>;
    const isNative = pendingTwoFactorProfile?.mfaMode === 'native';
    const nativeFactors = pendingTwoFactorProfile?.nativeFactors ?? [];
    const [factorIndex, setFactorIndex] = useState(0);
    const [code, setCode] = useState('');
    const [useBackupCode, setUseBackupCode] = useState(false);
    const [submitting, setSubmitting] = useState(false);
    // Alert.alert is a confirmed no-op on web (same issue already fixed in
    // TwoFactorSetupScreen) — a wrong/empty code here produced zero visible
    // feedback on this security-critical login gate. Inline error, same
    // pattern used there.
    const [codeError, setCodeError] = useState('');

    const activeFactor = nativeFactors[factorIndex];

    const handleVerify = async () => {
        const trimmed = code.trim();
        setCodeError('');
        if (!trimmed) {
            setCodeError(useBackupCode ? t(language, 'enterBackupCodeError') : t(language, 'enterAuthenticatorCodeError'));
            return;
        }
        setSubmitting(true);
        try {
            const ok = isNative
                ? await completeTwoFactorLogin(trimmed, 'totp', false, activeFactor?.id)
                : await completeTwoFactorLogin(trimmed, 'totp', useBackupCode);
            if (!ok) {
                setCodeError(useBackupCode ? t(language, 'backupCodeInvalidError') : t(language, 'authenticatorCodeIncorrectError'));
                setCode('');
            }
        } finally {
            setSubmitting(false);
        }
    };

    return (
        <SafeAreaView style={s.safe}>
            <View style={s.container}>
                <View style={s.iconWrap}>
                    <Icon name="lock" size={40} color={Colors.primary} />
                </View>
                <Text style={s.title}>{t(language, 'twoFactorVerificationTitle')}</Text>
                <Text style={s.subtitle}>
                    {pendingTwoFactorProfile?.email ? `${t(language, 'signingInAsPrefix')} ${pendingTwoFactorProfile.email}` : t(language, 'enterCodeFromAuthenticatorText')}
                    {isNative && activeFactor?.friendlyName ? ` — ${activeFactor.friendlyName}` : ''}
                </Text>

                <TextInput
                    style={s.input}
                    value={code}
                    onChangeText={(text) => { setCode(text); if (codeError) setCodeError(''); }}
                    placeholder={useBackupCode ? 'Backup code' : '6-digit code'}
                    placeholderTextColor={Colors.textMuted}
                    keyboardType={useBackupCode ? 'default' : 'number-pad'}
                    maxLength={useBackupCode ? 12 : 6}
                    autoFocus
                    autoCapitalize="characters"
                />
                {codeError ? <Text style={s.errorText}>{codeError}</Text> : null}

                <TouchableOpacity style={s.primaryBtn} onPress={handleVerify} disabled={submitting}>
                    {submitting ? <ActivityIndicator color="#fff" /> : <Text style={s.primaryBtnText}>{t(language, 'verifyBtn')}</Text>}
                </TouchableOpacity>

                {isNative ? (
                    // More than one enrolled authenticator (primary + backup) --
                    // this toggle IS this account's recovery path: a lost
                    // primary device just means picking the backup factor
                    // here instead of typing a one-time code.
                    nativeFactors.length > 1 && (
                        <TouchableOpacity onPress={() => { setFactorIndex((factorIndex + 1) % nativeFactors.length); setCode(''); setCodeError(''); }}>
                            <Text style={s.link}>{t(language, 'useFactorPrefix')} {nativeFactors[(factorIndex + 1) % nativeFactors.length].friendlyName} {t(language, 'insteadSuffix')}</Text>
                        </TouchableOpacity>
                    )
                ) : (
                    <TouchableOpacity onPress={() => { setUseBackupCode(!useBackupCode); setCode(''); }}>
                        <Text style={s.link}>{useBackupCode ? t(language, 'useAuthenticatorCodeInsteadText') : t(language, 'cantAccessAuthenticatorText')}</Text>
                    </TouchableOpacity>
                )}

                <TouchableOpacity onPress={cancelTwoFactorLogin} style={{ marginTop: 24 }}>
                    <Text style={s.cancelLink}>{t(language, 'backToLoginArrow')}</Text>
                </TouchableOpacity>
            </View>
        </SafeAreaView>
    );
}

const s = StyleSheet.create({
    safe: { flex: 1, backgroundColor: Colors.bg },
    container: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: Spacing.xxxl, width: '100%', maxWidth: 440, alignSelf: 'center' },
    iconWrap: { marginBottom: Spacing.lg },
    title: { fontSize: 20, fontWeight: 'bold', color: Colors.textPrimary, marginBottom: Spacing.sm, textAlign: 'center' },
    subtitle: { fontSize: 13, color: Colors.textMuted, textAlign: 'center', lineHeight: 20, marginBottom: 28 },
    input: {
        width: '100%', backgroundColor: Colors.surface, borderRadius: 10, borderWidth: 1, borderColor: Colors.border,
        paddingHorizontal: Spacing.lg, paddingVertical: 14, fontSize: 18, color: Colors.textPrimary, textAlign: 'center',
        letterSpacing: 4, marginBottom: Spacing.xl,
    },
    errorText: { fontSize: 13, color: Colors.expense, textAlign: 'center', marginTop: -12, marginBottom: Spacing.lg },
    primaryBtn: { width: '100%', backgroundColor: Colors.primary, borderRadius: 10, paddingVertical: 14, alignItems: 'center', marginBottom: Spacing.lg, ...Shadow.sm },
    primaryBtnText: { color: '#fff', fontWeight: 'bold', fontSize: 15 },
    link: { fontSize: 13, color: Colors.primary, fontWeight: '600', textAlign: 'center' },
    cancelLink: { fontSize: 13, color: Colors.textMuted, fontWeight: '600' },
});
