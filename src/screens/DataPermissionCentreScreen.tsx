import React, { useEffect, useMemo, useState } from 'react';
import { SafeAreaView, ScrollView, View, Text, TouchableOpacity, ActivityIndicator, StyleSheet } from 'react-native';
import { useApp } from '../contexts/AppContext';
import { Colors } from '../theme/colors';
import { Radius, Spacing, Shadow } from '../theme/tokens';
import Icon from '../components/ui/Icon';
import Header from '../components/Header';
import FooterNav from '../components/FooterNav';
import { confirmAction, showAlert } from '../utils/webAlert';
import { loadMyActiveLoanMonitoringShares, revokeLoanMonitoringShare, renewLoanMonitoringShare } from '../utils/loanMonitoringShare';
import { LoanMonitoringShareRow } from '../utils/loanMonitoringShare';
import { loadMyPipelineListings, revokePipelineListing } from '../utils/financingPipeline';
import { PipelineListing } from '../types';
import { canManageTeam, canPublishToLenders, canWriteBusinessData } from '../utils/rolePermissions';
import { t, Language } from '../utils/i18n';

function roleLabel(language: Language, role: string): string {
    if (role === 'accountant') return t(language, 'accountantRole');
    if (role === 'manager') return t(language, 'managerRole');
    if (role === 'staff') return t(language, 'staffRole');
    return role;
}

function formatDate(iso: string): string {
    const d = new Date(iso);
    if (isNaN(d.getTime())) return iso;
    return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

// Shares expire on a rolling 90-day window (see loanMonitoringShare.ts) so
// an ongoing lender view can't quietly stay open forever -- this renders
// how much runway is left on that window, not just the raw date, since
// "expires in 6 days" is the part that actually prompts action.
function describeExpiry(iso: string): { text: string; soon: boolean } {
    const days = Math.ceil((new Date(iso).getTime() - Date.now()) / 86400000);
    if (days <= 0) return { text: 'Expired', soon: true };
    if (days === 1) return { text: 'Expires tomorrow', soon: true };
    if (days <= 14) return { text: `Expires in ${days} days`, soon: true };
    return { text: `Renews automatically · expires ${formatDate(iso)}`, soon: false };
}

// One place to see, and revoke, everyone and everything with an ongoing
// view of this business's data -- team members (internal), lender
// loan-monitoring shares and financing-marketplace listings (external).
// Every row here already has a working revoke path elsewhere in the app
// (Settings > Team, a loan's share toggle, Financing Marketplace); this
// screen doesn't add new revocation logic, it just gathers them into one
// honest "who has access" list instead of leaving each buried in its own
// corner.
export default function DataPermissionCentreScreen() {
    const { teamMembers, removeMember, loans, updateLoan, settings, userRole, language } = useApp() as ReturnType<typeof useApp>;
    const currency = settings?.currency ?? '₦';
    // This screen had no role check at all on any of its three revoke
    // actions -- each one's own home screen (Settings > Team,
    // FinancingMarketplaceScreen) already gates the identical action at a
    // tighter tier than "can reach this screen," so gathering them here
    // must not loosen that.
    const canRemoveTeamMember = canManageTeam(userRole);
    const canManageListing = canPublishToLenders(userRole);
    const canManageLoanShare = canWriteBusinessData(userRole);

    const [loanShares, setLoanShares] = useState<LoanMonitoringShareRow[] | null>(null);
    const [listings, setListings] = useState<PipelineListing[] | null>(null);

    const refreshLoanShares = () => { loadMyActiveLoanMonitoringShares().then(setLoanShares); };
    const refreshListings = () => { loadMyPipelineListings().then(setListings); };

    useEffect(() => { refreshLoanShares(); refreshListings(); }, []);

    const loanById = useMemo(() => new Map(loans.map(l => [l.id, l])), [loans]);

    const handleRemoveTeamMember = (id: string, email: string) => {
        if (!canRemoveTeamMember) return;
        confirmAction(
            t(language, 'removeTeamMemberTitle'),
            `${email} ${t(language, 'removeTeamMemberMsgSuffix')}`,
            t(language, 'removeBtn'),
            () => removeMember(id),
        );
    };

    const handleRevokeLoanShare = (share: LoanMonitoringShareRow) => {
        if (!canManageLoanShare) return;
        const loan = loanById.get(share.loanId);
        confirmAction(
            t(language, 'revokeLenderAccessTitle'),
            `${loan?.lenderName ?? 'This lender'} ${t(language, 'revokeLenderAccessMsgSuffix')}`,
            t(language, 'revokeBtnLabel'),
            async () => {
                // Awaited (and checked) before touching local state -- a
                // real failure (e.g. offline) must not strip this row from
                // the list and mark the loan's consent off locally when the
                // server-side share is still active.
                const { ok } = await revokeLoanMonitoringShare(share.loanId);
                if (!ok) {
                    showAlert(t(language, 'couldNotRevokeAccessTitle'), t(language, 'connectionCheckRetryMsg'));
                    return;
                }
                if (loan) updateLoan(loan.id, { shareWithLenderConsent: false, shareConsentUpdatedAt: new Date().toISOString() });
                setLoanShares(prev => prev?.filter(s => s.id !== share.id) ?? null);
            },
        );
    };

    const handleRenewLoanShare = async (share: LoanMonitoringShareRow) => {
        if (!canManageLoanShare) return;
        const { ok } = await renewLoanMonitoringShare(share.loanId);
        if (ok) refreshLoanShares();
    };

    const handleRevokeListing = (listing: PipelineListing) => {
        if (!canManageListing) return;
        confirmAction(
            t(language, 'removeMarketplaceListingTitle'),
            t(language, 'removeMarketplaceListingMsg'),
            t(language, 'removeBtn'),
            async () => {
                await revokePipelineListing(listing.id);
                setListings(prev => prev?.filter(l => l.id !== listing.id) ?? null);
            },
        );
    };

    const loading = loanShares === null || listings === null;
    const totalAccess = (teamMembers?.length ?? 0) + (loanShares?.length ?? 0) + (listings?.length ?? 0);

    return (
        <SafeAreaView style={styles.safe}>
            <Header />
            <ScrollView style={styles.scroll} contentContainerStyle={styles.pad}>
                <View style={styles.titleRow}>
                    <Icon name="users" size={20} color={Colors.textPrimary} />
                    <Text style={styles.title}>{t(language, 'dataPermissionCentreLabel')}</Text>
                </View>
                <Text style={styles.subtitle}>
                    {t(language, 'dataPermCentreSubtitle')}
                </Text>

                {loading ? (
                    <View style={styles.emptyCard}><ActivityIndicator color={Colors.primary} /></View>
                ) : totalAccess === 0 ? (
                    <View style={styles.emptyCard}>
                        <Icon name="lock" size={28} color={Colors.textMuted} />
                        <Text style={styles.emptyTitle}>{t(language, 'noOneElseHasAccessTitle')}</Text>
                        <Text style={styles.emptyText}>{t(language, 'noAccessDescText')}</Text>
                    </View>
                ) : (
                    <>
                        {/* Team members */}
                        <View style={styles.card}>
                            <View style={styles.cardHeaderRow}>
                                <Icon name="user-check" size={14} color={Colors.textMuted} />
                                <Text style={styles.cardTitle}>{t(language, 'teamMembersCardTitle')}</Text>
                            </View>
                            {(teamMembers?.length ?? 0) === 0 ? (
                                <Text style={styles.cardBodyText}>{t(language, 'noTeamMembersYetText')}</Text>
                            ) : teamMembers.map(m => (
                                <View key={m.id} style={styles.row}>
                                    <View style={{ flex: 1 }}>
                                        <Text style={styles.rowTitle}>{m.memberEmail}</Text>
                                        <Text style={styles.rowDetail}>
                                            {roleLabel(language, m.role)} · {m.status === 'active' ? t(language, 'statusActive') : t(language, 'invitePendingLabel')}
                                        </Text>
                                    </View>
                                    {canRemoveTeamMember && (
                                        <TouchableOpacity style={styles.revokeBtn} onPress={() => handleRemoveTeamMember(m.id, m.memberEmail)}>
                                            <Text style={styles.revokeBtnText}>{t(language, 'removeBtn')}</Text>
                                        </TouchableOpacity>
                                    )}
                                </View>
                            ))}
                        </View>

                        {/* Lender loan-monitoring shares */}
                        <View style={styles.card}>
                            <View style={styles.cardHeaderRow}>
                                <Icon name="trending-up" size={14} color={Colors.textMuted} />
                                <Text style={styles.cardTitle}>{t(language, 'lenderDataSharesCardTitle')}</Text>
                            </View>
                            <Text style={styles.cardBodyText}>
                                {t(language, 'lenderDataSharesDescText')}
                            </Text>
                            {(loanShares?.length ?? 0) === 0 ? (
                                <Text style={[styles.cardBodyText, { marginTop: 6 }]}>{t(language, 'noLenderShareText')}</Text>
                            ) : loanShares!.map(share => {
                                const loan = loanById.get(share.loanId);
                                const expiry = describeExpiry(share.expiresAt);
                                return (
                                    <View key={share.id} style={styles.row}>
                                        <View style={{ flex: 1 }}>
                                            <Text style={styles.rowTitle}>{loan?.lenderName ?? 'Linked lender'}</Text>
                                            <Text style={styles.rowDetail}>{loan?.purpose ?? share.loanPurpose ?? 'Loan'} · shared since {formatDate(share.fundedAt)}</Text>
                                            <Text style={[styles.rowDetail, expiry.soon && { color: Colors.warning, fontWeight: '700' }]}>{expiry.text}</Text>
                                        </View>
                                        {canManageLoanShare && (
                                            <View style={{ gap: 6, alignItems: 'flex-end' }}>
                                                {expiry.soon && (
                                                    <TouchableOpacity style={styles.renewBtn} onPress={() => handleRenewLoanShare(share)}>
                                                        <Text style={styles.renewBtnText}>{t(language, 'renewBtnLabel')}</Text>
                                                    </TouchableOpacity>
                                                )}
                                                <TouchableOpacity style={styles.revokeBtn} onPress={() => handleRevokeLoanShare(share)}>
                                                    <Text style={styles.revokeBtnText}>{t(language, 'revokeBtnLabel')}</Text>
                                                </TouchableOpacity>
                                            </View>
                                        )}
                                    </View>
                                );
                            })}
                        </View>

                        {/* Financing marketplace listings */}
                        <View style={styles.card}>
                            <View style={styles.cardHeaderRow}>
                                <Icon name="briefcase" size={14} color={Colors.textMuted} />
                                <Text style={styles.cardTitle}>{t(language, 'financingMarketplaceListingsCardTitle')}</Text>
                            </View>
                            <Text style={styles.cardBodyText}>
                                {t(language, 'marketplaceListingsDescText')}
                            </Text>
                            {(listings?.length ?? 0) === 0 ? (
                                <Text style={[styles.cardBodyText, { marginTop: 6 }]}>{t(language, 'noActiveListingText')}</Text>
                            ) : listings!.map(listing => (
                                <View key={listing.id} style={styles.row}>
                                    <View style={{ flex: 1 }}>
                                        <Text style={styles.rowTitle}>{listing.purpose || listing.financingType.replace(/_/g, ' ')}</Text>
                                        <Text style={styles.rowDetail}>Grade {listing.grade} · listed {formatDate(listing.optedInAt)}</Text>
                                    </View>
                                    {canManageListing && (
                                        <TouchableOpacity style={styles.revokeBtn} onPress={() => handleRevokeListing(listing)}>
                                            <Text style={styles.revokeBtnText}>{t(language, 'removeBtn')}</Text>
                                        </TouchableOpacity>
                                    )}
                                </View>
                            ))}
                        </View>
                    </>
                )}
            </ScrollView>
            <FooterNav />
        </SafeAreaView>
    );
}

const styles = StyleSheet.create({
    safe: { flex: 1, backgroundColor: Colors.bg },
    scroll: { flex: 1 },
    pad: { padding: Spacing.lg, paddingBottom: 100, width: '100%', maxWidth: 560, alignSelf: 'center' },
    titleRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 4 },
    title: { fontSize: 20, fontWeight: 'bold', color: Colors.textPrimary },
    subtitle: { fontSize: 13, color: Colors.textMuted, lineHeight: 19, marginBottom: Spacing.lg },
    emptyCard: { alignItems: 'center', backgroundColor: Colors.surface, borderRadius: Radius.lg, padding: Spacing.xl, gap: 8, borderWidth: 1, borderColor: Colors.border, ...Shadow.sm },
    emptyTitle: { fontSize: 16, fontWeight: '700', color: Colors.textPrimary },
    emptyText: { fontSize: 13, color: Colors.textMuted, textAlign: 'center' },

    card: { backgroundColor: Colors.card, borderRadius: Radius.lg, padding: Spacing.lg, marginBottom: Spacing.lg, borderWidth: 1, borderColor: Colors.border, ...Shadow.sm },
    cardHeaderRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 6 },
    cardTitle: { fontSize: 14, fontWeight: '700', color: Colors.textPrimary },
    cardBodyText: { fontSize: 12, color: Colors.textSecondary, lineHeight: 17 },

    row: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 10, borderTopWidth: 1, borderTopColor: Colors.border, marginTop: 8 },
    rowTitle: { fontSize: 13, fontWeight: '700', color: Colors.textPrimary },
    rowDetail: { fontSize: 11.5, color: Colors.textMuted, marginTop: 2 },
    revokeBtn: { backgroundColor: Colors.expense + '22', borderRadius: Radius.pill, paddingHorizontal: 12, paddingVertical: 6 },
    revokeBtnText: { fontSize: 11.5, fontWeight: '700', color: Colors.expense },
    renewBtn: { backgroundColor: Colors.primary + '22', borderRadius: Radius.pill, paddingHorizontal: 12, paddingVertical: 6 },
    renewBtnText: { fontSize: 11.5, fontWeight: '700', color: Colors.primary },
});
