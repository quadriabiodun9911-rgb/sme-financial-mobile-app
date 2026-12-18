import React from 'react';
import { SafeAreaView, View, Text, TouchableOpacity, StyleSheet } from 'react-native';
import { useApp } from '../contexts/AppContext';
import { t } from '../utils/i18n';
import { Colors } from '../theme/colors';
import Header from '../components/Header';
import FooterNav from '../components/FooterNav';
import Icon from '../components/ui/Icon';
import { Spacing } from '../theme/tokens';

export default function RestrictedAccessScreen() {
    const { setCurrentScreen, language } = useApp() as ReturnType<typeof useApp>;

    return (
        <SafeAreaView style={s.safe}>
            <Header />
            <View style={s.body}>
                <View style={s.iconWrap}>
                    <Icon name="lock" size={40} color={Colors.textMuted} />
                </View>
                <Text style={s.title}>{t(language, 'forBusinessOwnerTitle')}</Text>
                <Text style={s.text}>
                    {t(language, 'restrictedAccessText')}
                </Text>
                <TouchableOpacity style={s.btn} onPress={() => setCurrentScreen('dashboard')}>
                    <Text style={s.btnText}>{t(language, 'backToHomeBtn')}</Text>
                </TouchableOpacity>
            </View>
            <FooterNav />
        </SafeAreaView>
    );
}

const s = StyleSheet.create({
    safe: { flex: 1, backgroundColor: Colors.bg },
    body: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: Spacing.xxxl, width: '100%', maxWidth: 480, alignSelf: 'center' },
    iconWrap: { marginBottom: Spacing.lg },
    title: { fontSize: 18, fontWeight: 'bold', color: Colors.textPrimary, marginBottom: 10, textAlign: 'center' },
    text: { fontSize: 13, color: Colors.textSecondary, textAlign: 'center', lineHeight: 19, marginBottom: Spacing.xxl, maxWidth: 400 },
    btn: { backgroundColor: Colors.primary, paddingVertical: Spacing.md, paddingHorizontal: Spacing.xxl, borderRadius: 10 },
    btnText: { color: '#fff', fontWeight: 'bold', fontSize: 14 },
});
