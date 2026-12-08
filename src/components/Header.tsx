import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, useWindowDimensions, Modal, ActivityIndicator, TextInput, Alert } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { LinearGradient } from 'expo-linear-gradient';
import { useApp } from '../contexts/AppContext';
import { Colors } from '../theme/colors';
import { Radius, Shadow, Spacing } from '../theme/tokens';
import Icon from './ui/Icon';
import GlobalSearch from './GlobalSearch';
import AlertsWidget from './AlertsWidget';
import { detectFinancialAlerts, DEFAULT_THRESHOLDS } from '../utils/alertEngine';
import { computeForecastRiskAlert } from '../utils/forecastRiskAlert';
import { ForecastAlert } from '../types/forecast';
import { sendCashFlowAlert, sendOverdueInvoiceAlert } from '../utils/whatsappIntegration';
import { ROLE_DISPLAY_LABEL } from '../utils/rolePermissions';
import { accountDisplayName, createBusiness, getAuthUserId, getWorkspaceOwnerId, getBusinessNameForOwner } from '../utils/storage';
import { showAlert } from '../utils/webAlert';
import { t } from '../utils/i18n';

const DISMISSED_ALERTS_KEY = '@quad360/dismissed_alerts';

export default function Header() {
    const { user, logout, setCurrentScreen, goBack, currentScreen, finance, transactions, invoices, loans, staff, payrollRuns, settings, goals, budgets, assets, inventory, localAccounts, switchAccountDirect, teamMemberships, refreshTeamMemberships, switchBusiness, workspaceVersion, userRole, canViewFinancials, language, navigate, locations, selectedLocationId, setSelectedLocationId } = useApp();
    const showBack = currentScreen !== 'dashboard' && currentScreen !== 'login';
    const { width } = useWindowDimensions();
    const isNarrow = width < 480;
    const [showSearch, setShowSearch] = useState(false);
    const [dismissedIds, setDismissedIds] = useState<string[]>([]);
    const currency = settings?.currency ?? '₦';

    // In-app account switcher -- reachable without signing out first, and
    // (unlike the pre-login Welcome Back screen's Switch Account) doesn't
    // ask for a PIN again: this device is already unlocked and rendering
    // real data for one account, so re-verifying to move to another
    // account it already knows about adds friction without adding
    // security. See switchLocalAccountDirect's comment in storage.ts.
    const [switcherOpen, setSwitcherOpen] = useState(false);
    const [switchingTo, setSwitchingTo] = useState<string | null>(null);
    const otherAccounts = useMemo(
        () => localAccounts.filter(a => a.email.toLowerCase() !== (user?.email ?? '').toLowerCase()),
        [localAccounts, user?.email]
    );
    const handleSwitchTo = useCallback(async (email: string) => {
        setSwitchingTo(email);
        try {
            const result = await switchAccountDirect(email);
            if (result === 'ok') {
                setSwitcherOpen(false);
            } else {
                // switchAccountDirect now aborts (rather than silently
                // continuing under the wrong account's cloud session) when
                // its own re-sign-in doesn't land -- a stale/rotated device
                // secret, a dropped request, or Supabase's own rate limit
                // after a few quick switches. Without this, the switcher
                // just sat there with no feedback, indistinguishable from a
                // successful switch that happened to leave the sheet open.
                showAlert('Could Not Switch Accounts', 'Please try again in a moment.');
            }
        } finally {
            setSwitchingTo(null);
        }
    }, [switchAccountDirect]);

    // Businesses this signed-in user has been invited into as a team
    // member (as opposed to otherAccounts above, which are separate local
    // logins on this device). Same switcher sheet, different action:
    // switching business keeps the current login, just re-points which
    // owner's data is active.
    const [switchingToBusiness, setSwitchingToBusiness] = useState<string | null>(null);
    const handleSwitchBusiness = useCallback(async (ownerUserId: string) => {
        setSwitchingToBusiness(ownerUserId);
        try {
            await switchBusiness(ownerUserId);
            setSwitcherOpen(false);
        } finally {
            setSwitchingToBusiness(null);
        }
    }, [switchBusiness]);

    // teamMemberships never includes this login's OWN primary business --
    // it's not a team_members row at all, it's the real auth identity (see
    // resolveWorkspaceRole's own-business shortcut in storage.ts). So once
    // switched into a second/shadow business, there was previously no
    // entry anywhere in this sheet that could switch back: the hardcoded
    // "Current" row below always showed whichever business is active (now
    // correctly, since switchBusiness no longer races on a stale
    // teamMemberships lookup) but had no onPress, and the primary business
    // appeared in no list. myAuthId/activeOwnerId read the real signed-in
    // identity and the live workspace pointer directly, independent of
    // user.businessName, so "is the primary business active right now" can
    // be answered reliably; when it's not, primaryBusinessName lets the
    // switch-back row show the right label without waiting on a
    // teamMemberships entry that will never exist for it.
    const [myAuthId, setMyAuthId] = useState<string | null>(null);
    const [activeOwnerId, setActiveOwnerId] = useState<string | null>(null);
    const [primaryBusinessName, setPrimaryBusinessName] = useState<string>('');
    useEffect(() => {
        (async () => {
            const [myId, ownerId] = await Promise.all([getAuthUserId(), getWorkspaceOwnerId()]);
            setMyAuthId(myId);
            setActiveOwnerId(ownerId);
            if (myId) setPrimaryBusinessName(await getBusinessNameForOwner(myId));
        })();
        // workspaceVersion covers a business switch; user?.email covers
        // switching to a DIFFERENT local login on this device (the "Other
        // Accounts" section below) -- finishAccountSwitch never bumps
        // workspaceVersion (it's a different identity, not a different
        // business for the same one), so without this this block would
        // keep showing the previous account's active-business comparison
        // after switching accounts.
    }, [workspaceVersion, user?.email]);
    const isPrimaryActive = !!myAuthId && activeOwnerId === myAuthId;

    // Businesses this same login OWNS outright (a second/third business,
    // not one someone else invited them into) -- see createBusiness() in
    // storage.ts and migration 040. These are team_members rows just like
    // any other membership, distinguished only by role === 'owner', so the
    // switch action itself (handleSwitchBusiness above) is identical;
    // they're just split into their own section here for clearer labeling.
    // Both lists exclude whichever business is currently active so it
    // isn't offered twice -- once as the live "Current" row and again as
    // a tappable entry that would just switch into itself.
    const ownedBusinesses = useMemo(
        () => teamMemberships.filter(m => m.role === 'owner' && m.ownerUserId !== activeOwnerId),
        [teamMemberships, activeOwnerId]
    );
    const invitedBusinesses = useMemo(
        () => teamMemberships.filter(m => m.role !== 'owner' && m.ownerUserId !== activeOwnerId),
        [teamMemberships, activeOwnerId]
    );

    const [addBusinessOpen, setAddBusinessOpen] = useState(false);
    const [newBusinessName, setNewBusinessName] = useState('');
    const [creatingBusiness, setCreatingBusiness] = useState(false);
    const handleCreateBusiness = useCallback(async () => {
        const name = newBusinessName.trim();
        if (!name) return;
        setCreatingBusiness(true);
        try {
            // New business defaults to the same currency as whichever
            // business is currently active -- the common case for an owner
            // opening a second branch/shop in the same country. There's no
            // currency picker in this first-cut form; a business created
            // with the wrong currency can still have it corrected later from
            // its own Settings screen once switched into, same as any
            // business's currency can be changed today.
            const { ownerId } = await createBusiness(name, settings?.currency ?? '₦', settings?.currencyCode ?? 'NGN');
            await refreshTeamMemberships();
            setNewBusinessName('');
            setAddBusinessOpen(false);
            await switchBusiness(ownerId);
            setSwitcherOpen(false);
        } catch (e) {
            Alert.alert('Could not create business', e instanceof Error ? e.message : String(e));
        } finally {
            setCreatingBusiness(false);
        }
    }, [newBusinessName, settings?.currency, settings?.currencyCode, refreshTeamMemberships, switchBusiness]);

    // Location switcher -- a separate control from the business switcher
    // above (switcherOpen/switchBusiness): that one moves between entirely
    // separate, siloed businesses; this one just changes which of the
    // CURRENT business's locations the UI is filtering to. Only offered
    // once there's a real choice to make -- a business with 0 or 1 active
    // locations has nothing to switch between, and showing "All Locations"
    // as the only option would just be clutter for the common case (see
    // LocationsScreen's own "nothing changes until you add a second one").
    const [locationSwitcherOpen, setLocationSwitcherOpen] = useState(false);
    const activeLocations = useMemo(() => locations.filter(l => l.isActive), [locations]);
    const selectedLocationName = activeLocations.find(l => l.id === selectedLocationId)?.name ?? 'All Locations';

    useEffect(() => {
        AsyncStorage.getItem(DISMISSED_ALERTS_KEY).then(raw => {
            if (raw) {
                try { setDismissedIds(JSON.parse(raw)); } catch { /* corrupt value, start fresh */ }
            }
        });
    }, []);

    // Separate from the dismissed-alerts effect above (that one is truly
    // mount-only) -- this has to re-run whenever the signed-in identity
    // changes, not just on mount, or teamMemberships keeps showing
    // whichever account was active when Header first mounted. Header
    // persists across the switchAccountDirect flow (no remount, no
    // reloadApp() call there), so without user?.email as a dependency, the
    // switcher would list the PREVIOUS account's owned/invited businesses
    // after switching to a different local login on this device.
    useEffect(() => {
        refreshTeamMemberships().catch(() => {});
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [user?.email]);

    const alerts = useMemo(() => {
        // Cash balance, loans, budgets, assets, and goals -- exactly the
        // P&L/cash-balance/loan detail canViewFinancials exists to keep
        // from a 'staff' role. This bell icon renders on every screen
        // (unlike DashboardScreen's own gated sections), so it was a real
        // leak of financial detail to a role explicitly meant not to see it.
        if (!canViewFinancials) return [];
        const base = detectFinancialAlerts(finance?.cashBalance ?? 0, transactions ?? [], invoices ?? [], currency, dismissedIds, loans ?? [], staff ?? [], payrollRuns ?? [], settings?.nextTaxDeadline, goals ?? [], budgets ?? [], assets ?? [], inventory ?? [], finance?.totalTaxCollected, finance?.totalTaxPaid, settings?.minReserve, settings?.businessType);
        // Additive: same negative_forecast alert type as detectFinancialAlerts
        // produces, but sourced from the richer forecastSummary.ts engine
        // (external relevance-gating, scenarios, health trajectory) instead
        // of forecastEngine.ts's shallower model. See forecastRiskAlert.ts.
        const forecastRisk = finance ? computeForecastRiskAlert(transactions ?? [], loans ?? [], finance, staff ?? [], settings?.macroAssumptions ?? [], inventory ?? [], settings?.futureEvents ?? [], budgets ?? [], currency, dismissedIds) : null;
        return forecastRisk ? [...base, forecastRisk] : base;
    }, [canViewFinancials, finance, transactions, invoices, currency, dismissedIds, loans, staff, payrollRuns, settings?.nextTaxDeadline, settings?.macroAssumptions, settings?.futureEvents, goals, budgets, assets, inventory, finance?.totalTaxCollected, finance?.totalTaxPaid, settings?.minReserve, settings?.businessType]);

    const handleDismiss = useCallback((alertId: string) => {
        setDismissedIds(prev => {
            const next = [...prev, alertId];
            AsyncStorage.setItem(DISMISSED_ALERTS_KEY, JSON.stringify(next));
            return next;
        });
    }, []);

    // Overdue-invoice alert ids are `alert-overdue-${invoice.id}` (see
    // alertEngine.ts) -- recovering the invoice from that id keeps this a
    // pure lookup instead of duplicating invoice data onto the alert.
    const overdueInvoiceFor = useCallback(
        (alert: ForecastAlert) => (invoices ?? []).find(inv => alert.id === `alert-overdue-${inv.id}`),
        [invoices]
    );

    const canNotify = useCallback((alert: ForecastAlert): boolean => {
        if (alert.type === 'overdue_invoice') return !!overdueInvoiceFor(alert)?.clientPhone;
        if (alert.type === 'low_cash' || alert.type === 'negative_forecast' || alert.type === 'large_expense_coming') return !!user?.phone;
        return false;
    }, [overdueInvoiceFor, user?.phone]);

    // Every send here opens WhatsApp with a pre-filled draft the sender
    // still has to tap "send" on themselves -- one merchant-initiated tap
    // per alert, never an automatic background send to a customer.
    const handleNotify = useCallback((alert: ForecastAlert) => {
        if (alert.type === 'overdue_invoice') {
            const invoice = overdueInvoiceFor(alert);
            if (!invoice?.clientPhone) return;
            const daysOverdue = Math.floor((Date.now() - new Date(invoice.dueDate).getTime()) / (1000 * 60 * 60 * 24));
            sendOverdueInvoiceAlert(invoice.clientPhone, user?.businessName || 'your supplier', invoice.invoiceNumber, invoice.total, daysOverdue, currency);
            return;
        }
        if (!user?.phone) return;
        if (alert.type !== 'low_cash' && alert.type !== 'negative_forecast' && alert.type !== 'large_expense_coming') return;
        const cashFlowAlertType = alert.type === 'large_expense_coming' ? 'large_expense' : alert.type;
        sendCashFlowAlert(user.phone, cashFlowAlertType, {
            currentCash: finance?.cashBalance,
            threshold: alert.type === 'low_cash' ? DEFAULT_THRESHOLDS.lowCashThreshold : undefined,
            expenseAmount: alert.type === 'large_expense_coming' ? alert.amount : undefined,
            projectedMonth: alert.affectedDate,
            currency,
        });
    }, [overdueInvoiceFor, user?.phone, user?.businessName, finance?.cashBalance, currency]);

    return (
        <View style={styles.header}>
            <View style={styles.left}>
                {showBack && (
                    <TouchableOpacity style={styles.backBtn} onPress={() => { if (!goBack()) setCurrentScreen('dashboard'); }} activeOpacity={0.7} accessibilityRole="button" accessibilityLabel="Go back">
                        <Icon name="chevron-left" size={16} color={Colors.primary} />
                    </TouchableOpacity>
                )}
                <TouchableOpacity style={styles.brandRow} onPress={() => setCurrentScreen('dashboard')} activeOpacity={0.8} accessibilityRole="button" accessibilityLabel="Quad360 home">
                    <LinearGradient colors={[Colors.primary, Colors.secondary]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={styles.mark} />
                    <View>
                        <Text style={styles.title}>Quad360</Text>
                        <Text style={styles.subtitle}>{user?.businessName || t(language, 'businessSuiteFallback')}</Text>
                    </View>
                </TouchableOpacity>
                {activeLocations.length > 1 && (
                    <TouchableOpacity
                        style={styles.locationPill}
                        onPress={() => setLocationSwitcherOpen(true)}
                        activeOpacity={0.7}
                        accessibilityRole="button"
                        accessibilityLabel={`Viewing ${selectedLocationName}. Switch location.`}
                    >
                        <Icon name="map-pin" size={11} color={Colors.primary} />
                        <Text style={styles.locationPillText} numberOfLines={1}>{selectedLocationName}</Text>
                        <Icon name="chevron-down" size={10} color={Colors.primary} />
                    </TouchableOpacity>
                )}
            </View>
            <View style={styles.right}>
                {canViewFinancials && (
                    <AlertsWidget
                        alerts={alerts}
                        currency={currency}
                        onDismiss={handleDismiss}
                        canNotify={canNotify}
                        onNotify={handleNotify}
                        onNavigate={(screen, params) => { if (screen) navigate(screen, params); }}
                    />
                )}
                {isNarrow && (
                    <TouchableOpacity style={styles.iconBtn} onPress={() => setSwitcherOpen(true)} activeOpacity={0.7} accessibilityRole="button" accessibilityLabel="Switch account">
                        <Icon name="repeat" size={16} color={Colors.textSecondary} />
                    </TouchableOpacity>
                )}
                <TouchableOpacity style={styles.iconBtn} onPress={() => setShowSearch(true)} activeOpacity={0.7} accessibilityRole="button" accessibilityLabel="Search">
                    <Icon name="search" size={16} color={Colors.textSecondary} />
                </TouchableOpacity>
                <TouchableOpacity style={styles.iconBtn} onPress={() => setCurrentScreen('settings')} activeOpacity={0.7} accessibilityRole="button" accessibilityLabel="Settings">
                    <Icon name="settings" size={16} color={Colors.textSecondary} />
                </TouchableOpacity>
                {!isNarrow && (
                    <TouchableOpacity
                        style={styles.userBlock}
                        onPress={() => setSwitcherOpen(true)}
                        activeOpacity={0.7}
                        accessibilityRole="button"
                        accessibilityLabel={`${(user?.email && accountDisplayName(user.email)) || t(language, 'adminFallback')}, ${ROLE_DISPLAY_LABEL[userRole]}. Switch account.`}
                    >
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                            <Text style={styles.userText}>{(user?.email && accountDisplayName(user.email)) || t(language, 'adminFallback')}</Text>
                            <Icon name="chevron-down" size={12} color={Colors.textMuted} />
                        </View>
                        <Text style={styles.userRole}>{ROLE_DISPLAY_LABEL[userRole]}</Text>
                    </TouchableOpacity>
                )}
                <TouchableOpacity style={styles.signOutBtn} onPress={logout} activeOpacity={0.8} accessibilityRole="button" accessibilityLabel={t(language, 'signOut')}>
                    <Text style={styles.signOutText}>{isNarrow ? t(language, 'signOutShort') : t(language, 'signOut')}</Text>
                </TouchableOpacity>
            </View>
            <GlobalSearch visible={showSearch} onClose={() => setShowSearch(false)} />
            <Modal
                visible={switcherOpen}
                transparent
                animationType="fade"
                onRequestClose={() => setSwitcherOpen(false)}
            >
                <TouchableOpacity style={styles.switcherBackdrop} activeOpacity={1} onPress={() => setSwitcherOpen(false)}>
                    <TouchableOpacity activeOpacity={1} style={styles.switcherSheet}>
                        <Text style={styles.switcherTitle}>{t(language, 'switchAccountTitle')}</Text>
                        <View style={styles.switcherCurrentRow}>
                            <View style={[styles.switcherAvatar, styles.switcherAvatarCurrent]}>
                                <Text style={styles.switcherAvatarText}>{(user?.businessName || '?').trim().charAt(0).toUpperCase()}</Text>
                            </View>
                            <View style={{ flex: 1 }}>
                                <Text style={styles.switcherName} numberOfLines={1}>{user?.businessName}</Text>
                                <Text style={styles.switcherEmail} numberOfLines={1}>{accountDisplayName(user?.email)} · Current</Text>
                            </View>
                            <Icon name="check" size={16} color={Colors.primary} />
                        </View>
                        {!isPrimaryActive && myAuthId && (
                            <TouchableOpacity
                                style={styles.switcherRow}
                                onPress={() => handleSwitchBusiness(myAuthId)}
                                disabled={switchingToBusiness !== null}
                                activeOpacity={0.7}
                            >
                                <View style={styles.switcherAvatar}>
                                    <Text style={styles.switcherAvatarText}>{(primaryBusinessName || '?').trim().charAt(0).toUpperCase()}</Text>
                                </View>
                                <View style={{ flex: 1 }}>
                                    <Text style={styles.switcherName} numberOfLines={1}>{primaryBusinessName}</Text>
                                    <Text style={styles.switcherEmail} numberOfLines={1}>{accountDisplayName(user?.email)}</Text>
                                </View>
                                {switchingToBusiness === myAuthId
                                    ? <ActivityIndicator size="small" color={Colors.primary} />
                                    : <Icon name="chevron-right" size={16} color={Colors.textMuted} />
                                }
                            </TouchableOpacity>
                        )}
                        {ownedBusinesses.length > 0 && (
                            <>
                                <Text style={styles.switcherSectionLabel}>{t(language, 'myBusinesses')}</Text>
                                {ownedBusinesses.map(m => (
                                    <TouchableOpacity
                                        key={m.membershipId}
                                        style={styles.switcherRow}
                                        onPress={() => handleSwitchBusiness(m.ownerUserId)}
                                        disabled={switchingToBusiness !== null}
                                        activeOpacity={0.7}
                                    >
                                        <View style={styles.switcherAvatar}>
                                            <Text style={styles.switcherAvatarText}>{m.ownerBusinessName.trim().charAt(0).toUpperCase() || '?'}</Text>
                                        </View>
                                        <View style={{ flex: 1 }}>
                                            <Text style={styles.switcherName} numberOfLines={1}>{m.ownerBusinessName}</Text>
                                        </View>
                                        {switchingToBusiness === m.ownerUserId
                                            ? <ActivityIndicator size="small" color={Colors.primary} />
                                            : <Icon name="chevron-right" size={16} color={Colors.textMuted} />
                                        }
                                    </TouchableOpacity>
                                ))}
                            </>
                        )}
                        {addBusinessOpen ? (
                            <View style={styles.addBusinessForm}>
                                <TextInput
                                    style={styles.addBusinessInput}
                                    placeholder={t(language, 'newBusinessNamePlaceholder')}
                                    placeholderTextColor={Colors.textMuted}
                                    value={newBusinessName}
                                    onChangeText={setNewBusinessName}
                                    editable={!creatingBusiness}
                                    autoFocus
                                />
                                <TouchableOpacity
                                    style={[styles.addBusinessConfirmBtn, (!newBusinessName.trim() || creatingBusiness) && { opacity: 0.5 }]}
                                    onPress={handleCreateBusiness}
                                    disabled={!newBusinessName.trim() || creatingBusiness}
                                >
                                    {creatingBusiness
                                        ? <ActivityIndicator size="small" color="#fff" />
                                        : <Text style={styles.addBusinessConfirmText}>{t(language, 'addBusiness')}</Text>
                                    }
                                </TouchableOpacity>
                            </View>
                        ) : (
                            <TouchableOpacity style={styles.switcherRow} onPress={() => setAddBusinessOpen(true)} activeOpacity={0.7}>
                                <View style={[styles.switcherAvatar, styles.addBusinessAvatar]}>
                                    <Icon name="plus" size={16} color={Colors.primary} />
                                </View>
                                <Text style={[styles.switcherName, { color: Colors.primary }]}>{t(language, 'addBusiness')}</Text>
                            </TouchableOpacity>
                        )}
                        {invitedBusinesses.length > 0 && (
                            <>
                                <Text style={styles.switcherSectionLabel}>{t(language, 'businessesYoureOn')}</Text>
                                {invitedBusinesses.map(m => (
                                    <TouchableOpacity
                                        key={m.membershipId}
                                        style={styles.switcherRow}
                                        onPress={() => handleSwitchBusiness(m.ownerUserId)}
                                        disabled={switchingToBusiness !== null}
                                        activeOpacity={0.7}
                                    >
                                        <View style={styles.switcherAvatar}>
                                            <Text style={styles.switcherAvatarText}>{m.ownerBusinessName.trim().charAt(0).toUpperCase() || '?'}</Text>
                                        </View>
                                        <View style={{ flex: 1 }}>
                                            <Text style={styles.switcherName} numberOfLines={1}>{m.ownerBusinessName}</Text>
                                            <Text style={styles.switcherEmail} numberOfLines={1}>{t(language, 'yourRolePrefix')} {m.role}</Text>
                                        </View>
                                        {switchingToBusiness === m.ownerUserId
                                            ? <ActivityIndicator size="small" color={Colors.primary} />
                                            : <Icon name="chevron-right" size={16} color={Colors.textMuted} />
                                        }
                                    </TouchableOpacity>
                                ))}
                            </>
                        )}
                        {otherAccounts.length > 0 && (
                            <Text style={styles.switcherSectionLabel}>{t(language, 'otherAccounts')}</Text>
                        )}
                        {otherAccounts.map(acct => (
                            <TouchableOpacity
                                key={acct.email}
                                style={styles.switcherRow}
                                onPress={() => handleSwitchTo(acct.email)}
                                disabled={switchingTo !== null}
                                activeOpacity={0.7}
                            >
                                <View style={styles.switcherAvatar}>
                                    <Text style={styles.switcherAvatarText}>{acct.businessName.trim().charAt(0).toUpperCase() || '?'}</Text>
                                </View>
                                <View style={{ flex: 1 }}>
                                    <Text style={styles.switcherName} numberOfLines={1}>{acct.businessName}</Text>
                                    <Text style={styles.switcherEmail} numberOfLines={1}>{accountDisplayName(acct.email)}</Text>
                                </View>
                                {switchingTo === acct.email
                                    ? <ActivityIndicator size="small" color={Colors.primary} />
                                    : <Icon name="chevron-right" size={16} color={Colors.textMuted} />
                                }
                            </TouchableOpacity>
                        ))}
                        <TouchableOpacity style={styles.switcherCancelBtn} onPress={() => setSwitcherOpen(false)} disabled={switchingTo !== null}>
                            <Text style={styles.switcherCancelText}>{t(language, 'cancel')}</Text>
                        </TouchableOpacity>
                    </TouchableOpacity>
                </TouchableOpacity>
            </Modal>
            <Modal
                visible={locationSwitcherOpen}
                transparent
                animationType="fade"
                onRequestClose={() => setLocationSwitcherOpen(false)}
            >
                <TouchableOpacity style={styles.switcherBackdrop} activeOpacity={1} onPress={() => setLocationSwitcherOpen(false)}>
                    <TouchableOpacity activeOpacity={1} style={styles.switcherSheet}>
                        <Text style={styles.switcherTitle}>VIEWING</Text>
                        <TouchableOpacity
                            style={styles.switcherRow}
                            onPress={() => { setSelectedLocationId(null); setLocationSwitcherOpen(false); }}
                        >
                            <View style={styles.switcherAvatar}>
                                <Icon name="grid" size={16} color={Colors.primary} />
                            </View>
                            <View style={{ flex: 1 }}>
                                <Text style={styles.switcherName}>All Locations</Text>
                                <Text style={styles.switcherEmail}>Combined across every store</Text>
                            </View>
                            {!selectedLocationId && <Icon name="check" size={16} color={Colors.primary} />}
                        </TouchableOpacity>
                        {activeLocations.map(loc => (
                            <TouchableOpacity
                                key={loc.id}
                                style={styles.switcherRow}
                                onPress={() => { setSelectedLocationId(loc.id); setLocationSwitcherOpen(false); }}
                            >
                                <View style={styles.switcherAvatar}>
                                    <Icon name="map-pin" size={16} color={Colors.primary} />
                                </View>
                                <View style={{ flex: 1 }}>
                                    <Text style={styles.switcherName} numberOfLines={1}>{loc.name}</Text>
                                </View>
                                {selectedLocationId === loc.id && <Icon name="check" size={16} color={Colors.primary} />}
                            </TouchableOpacity>
                        ))}
                        <TouchableOpacity style={styles.switcherCancelBtn} onPress={() => setLocationSwitcherOpen(false)}>
                            <Text style={styles.switcherCancelText}>{t(language, 'cancel')}</Text>
                        </TouchableOpacity>
                    </TouchableOpacity>
                </TouchableOpacity>
            </Modal>
        </View>
    );
}

const styles = StyleSheet.create({
    header: {
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'center',
        paddingHorizontal: Spacing.lg,
        paddingVertical: Spacing.md,
        backgroundColor: Colors.surface,
        borderBottomWidth: 1,
        borderBottomColor: Colors.border,
    },
    left:      { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm },
    brandRow:  { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm },
    mark:      { width: 26, height: 26, borderRadius: Radius.sm },
    backBtn: {
        width: 30, height: 30, borderRadius: Radius.pill,
        backgroundColor: Colors.bg, borderWidth: 1, borderColor: Colors.border,
        alignItems: 'center', justifyContent: 'center',
    },
    title:    { fontSize: 17, fontWeight: '800', color: Colors.textPrimary, letterSpacing: -0.3 },
    subtitle: { fontSize: 11, color: Colors.textMuted, fontWeight: '500' },
    locationPill: {
        flexDirection: 'row', alignItems: 'center', gap: 4,
        maxWidth: 140, marginLeft: Spacing.sm,
        paddingHorizontal: 8, paddingVertical: 4,
        backgroundColor: Colors.primary + '12', borderRadius: Radius.pill,
        borderWidth: 1, borderColor: Colors.primary + '33',
    },
    locationPillText: { fontSize: 11, fontWeight: '700', color: Colors.primary, flexShrink: 1 },
    right:    { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm },
    iconBtn: {
        width: 34, height: 34, borderRadius: Radius.pill,
        backgroundColor: Colors.bg, borderWidth: 1, borderColor: Colors.border,
        alignItems: 'center', justifyContent: 'center',
        ...Shadow.sm,
    },
    userBlock:  { alignItems: 'flex-end' },
    userText:   { fontSize: 12, color: Colors.textPrimary, fontWeight: '700' },
    userRole:   { fontSize: 10, color: Colors.textMuted, fontWeight: '500' },
    signOutBtn: {
        backgroundColor: Colors.surfaceVariant,
        borderWidth: 1,
        borderColor: Colors.border,
        paddingHorizontal: Spacing.md,
        paddingVertical: 6,
        borderRadius: Radius.pill,
    },
    signOutText: { color: Colors.textSecondary, fontSize: 11, fontWeight: '700' },

    switcherBackdrop: {
        flex: 1, backgroundColor: 'rgba(0,0,0,0.5)',
        alignItems: 'center', justifyContent: 'flex-start',
        paddingTop: 70, paddingHorizontal: Spacing.lg,
    },
    switcherSheet: {
        width: '100%', maxWidth: 340, backgroundColor: Colors.surface,
        borderRadius: Radius.lg, borderWidth: 1, borderColor: Colors.border,
        padding: Spacing.md, ...Shadow.lg,
    },
    switcherTitle: {
        fontSize: 11, fontWeight: '700', color: Colors.textMuted,
        textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 10, paddingHorizontal: 2,
    },
    switcherSectionLabel: {
        fontSize: 10, fontWeight: '700', color: Colors.textMuted,
        textTransform: 'uppercase', letterSpacing: 0.5,
        marginTop: 10, marginBottom: 2, paddingHorizontal: 4,
    },
    switcherCurrentRow: {
        flexDirection: 'row', alignItems: 'center', gap: 10,
        paddingVertical: 8, paddingHorizontal: 4,
        backgroundColor: Colors.bg, borderRadius: Radius.md, marginBottom: 4,
    },
    switcherRow: {
        flexDirection: 'row', alignItems: 'center', gap: 10,
        paddingVertical: 10, paddingHorizontal: 4,
    },
    switcherAvatar: {
        width: 34, height: 34, borderRadius: 17, backgroundColor: Colors.surfaceVariant,
        alignItems: 'center', justifyContent: 'center',
    },
    switcherAvatarCurrent: { backgroundColor: Colors.primary + '22' },
    switcherAvatarText: { fontSize: 14, fontWeight: '700', color: Colors.primary },
    switcherName: { fontSize: 14, fontWeight: '600', color: Colors.textPrimary },
    switcherEmail: { fontSize: 11.5, color: Colors.textMuted, marginTop: 1 },
    switcherCancelBtn: { paddingVertical: 12, alignItems: 'center', marginTop: 4 },
    switcherCancelText: { fontSize: 13, fontWeight: '600', color: Colors.textSecondary },
    addBusinessAvatar: { backgroundColor: Colors.primary + '15', borderWidth: 1, borderColor: Colors.primary + '33', borderStyle: 'dashed' },
    addBusinessForm: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 8, paddingHorizontal: 4 },
    addBusinessInput: {
        flex: 1, height: 38, borderRadius: Radius.md, borderWidth: 1, borderColor: Colors.border,
        paddingHorizontal: 10, fontSize: 13.5, color: Colors.textPrimary, backgroundColor: Colors.bg,
    },
    addBusinessConfirmBtn: {
        height: 38, paddingHorizontal: 12, borderRadius: Radius.md, backgroundColor: Colors.primary,
        alignItems: 'center', justifyContent: 'center',
    },
    addBusinessConfirmText: { fontSize: 12.5, fontWeight: '700', color: '#fff' },
});
