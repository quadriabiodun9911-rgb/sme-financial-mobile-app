import { supabase } from './supabase';
import { getWorkspaceOwnerId } from './storage';

export type AuditAction =
    | 'LOGIN'
    | 'LOGOUT'
    | 'ACCOUNT_SETUP'
    | 'TEAM_JOIN'
    | 'TEAM_INVITE'
    | 'TEAM_REMOVE'
    | 'PIN_CHANGE'
    | 'SETTINGS_UPDATE'
    | 'TRANSACTION_CREATE'
    | 'TRANSACTION_UPDATE'
    | 'TRANSACTION_DELETE'
    | 'INVOICE_CREATE'
    | 'INVOICE_UPDATE'
    | 'INVOICE_DELETE'
    | 'GOAL_CREATE'
    | 'GOAL_UPDATE'
    | 'GOAL_DELETE'
    | 'ASSET_CREATE'
    | 'ASSET_UPDATE'
    | 'ASSET_DELETE'
    | 'INVENTORY_CREATE'
    | 'INVENTORY_UPDATE'
    | 'INVENTORY_DELETE'
    | 'BILL_DELETE'
    | 'BILL_APPROVE'
    | 'BILL_REJECT'
    | 'LOAN_DELETE'
    | 'LOAN_RESTRUCTURED'
    | 'DATA_EXPORT'
    | 'DATA_IMPORT'
    | 'DATA_CLEAR'
    | 'BUSINESS_DATA_RESET'
    | 'ACCOUNT_DELETE'
    | 'TWO_FACTOR_ENABLED'
    | 'TWO_FACTOR_DISABLED'
    | 'FAILED_LOGIN'
    | 'ACCOUNT_LOCKED'
    | 'LENDER_SHARE_GRANTED'
    | 'LENDER_SHARE_REVOKED'
    // Financing Marketplace's own opted-in listing (financingPipeline.ts)
    // had no audit trail at all before this -- LENDER_SHARE_GRANTED/REVOKED
    // above only ever covered the per-loan monitoring share, leaving the
    // other real consent mechanism in this app unlogged. Parity, not a new
    // mechanism.
    | 'PIPELINE_LISTING_PUBLISHED'
    | 'PIPELINE_LISTING_REVOKED'
    | 'PIPELINE_LISTING_MATCHED'
    // A completed POS sale (CheckoutScreen's completeSale/payOnline) had no
    // audit trail at all before this -- every individual line item it
    // writes is just a plain Transaction row like a manual entry, with
    // nothing tying them together as one till event or naming who rang it
    // up. One entry per sale (not per cart line), since the sale -- not
    // the line -- is the real auditable event a security review cares
    // about (an unusually large till ring-up, an after-hours sale).
    | 'SALE_COMPLETED';

interface AuditLogEntry {
    action: AuditAction;
    details?: Record<string, any>;
    severity?: 'low' | 'medium' | 'high';
}

/**
 * Log an audit event to Supabase for compliance and security tracking
 * Note: This is best-effort — network issues should not block app operations
 */
export async function logAudit(entry: AuditLogEntry): Promise<void> {
    try {
        const { data: { session } } = await supabase.auth.getSession();
        const userId = session?.user?.id;
        if (!userId) return; // Only log if user is authenticated
        // Which workspace this belongs to -- falls back to the caller's own
        // id when there's no cached workspace pointer (i.e. the caller IS
        // the owner), so this is never null for an authenticated user. See
        // loadRecentAuditLogs's own comment for why this, not user_id, is
        // what the owner's query filters by.
        const ownerUserId = (await getWorkspaceOwnerId()) ?? userId;

        const { error } = await supabase.from('audit_logs').insert({
            user_id: userId,
            owner_user_id: ownerUserId,
            actor_email: session?.user?.email ?? null,
            action: entry.action,
            details: entry.details,
            severity: entry.severity ?? 'low',
            timestamp: new Date().toISOString(),
            // Device/IP info would go here in production
        });

        if (error) {
            console.warn('[Quad360] Audit log failed:', error);
        }
    } catch (e) {
        // Silently fail — don't block app operations for logging failures
        console.warn('[Quad360] Audit log error:', e);
    }
}

export interface AuditLogRecord {
    id: string;
    action: AuditAction;
    details: Record<string, any> | null;
    severity: 'low' | 'medium' | 'high';
    timestamp: string;
    // Whichever authenticated account actually performed this action --
    // own_user_id matches the signed-in viewer's own id when this is their
    // own entry, letting the UI tell "something I did" apart from "a
    // teammate's action" without a second round trip.
    user_id: string;
    // Denormalized at write time (see logAudit), not resolved at read time
    // against team_members/profiles -- so the record of who did something
    // survives that person later being removed from the team. Null for
    // rows logged before this column existed.
    actor_email: string | null;
}

/**
 * This workspace's recent activity -- the owner (or an active 'admin' team
 * member) sees every teammate's entries via owner_user_id, same shared-
 * workspace RLS pattern every other business table already uses (see
 * 017_workspace_rls_for_team_members.sql); a plain team member (e.g.
 * 'staff') still only ever gets back their own, since RLS only grants them
 * the "own user_id" clause -- this one query serves both audiences
 * correctly, the database decides what each caller is allowed to see.
 */
export async function loadRecentAuditLogs(limit: number = 50): Promise<AuditLogRecord[]> {
    try {
        const ownerUserId = await getWorkspaceOwnerId();
        if (!ownerUserId) return [];
        const { data, error } = await supabase
            .from('audit_logs')
            .select('id, action, details, severity, timestamp, user_id, actor_email')
            .eq('owner_user_id', ownerUserId)
            .order('timestamp', { ascending: false })
            .limit(limit);
        if (error || !data) return [];
        return data as AuditLogRecord[];
    } catch {
        return [];
    }
}

const AUDIT_ACTION_LABEL: Record<AuditAction, string> = {
    LOGIN: 'Logged in',
    LOGOUT: 'Logged out',
    ACCOUNT_SETUP: 'Account created',
    TEAM_JOIN: 'Joined the team',
    TEAM_INVITE: 'Invited a team member',
    TEAM_REMOVE: 'Removed a team member',
    PIN_CHANGE: 'Changed PIN',
    SETTINGS_UPDATE: 'Updated a setting',
    TRANSACTION_CREATE: 'Recorded a transaction',
    TRANSACTION_UPDATE: 'Updated a transaction',
    TRANSACTION_DELETE: 'Deleted a transaction',
    INVOICE_CREATE: 'Created an invoice',
    INVOICE_UPDATE: 'Updated an invoice',
    INVOICE_DELETE: 'Deleted an invoice',
    GOAL_CREATE: 'Created a goal',
    GOAL_UPDATE: 'Updated a goal',
    GOAL_DELETE: 'Deleted a goal',
    ASSET_CREATE: 'Added an asset',
    ASSET_UPDATE: 'Updated an asset',
    ASSET_DELETE: 'Deleted an asset',
    INVENTORY_CREATE: 'Added an inventory item',
    INVENTORY_UPDATE: 'Updated an inventory item',
    INVENTORY_DELETE: 'Deleted an inventory item',
    BILL_DELETE: 'Deleted a bill',
    BILL_APPROVE: 'Approved a staff-submitted bill',
    BILL_REJECT: 'Rejected a staff-submitted bill',
    LOAN_DELETE: 'Deleted a loan',
    LOAN_RESTRUCTURED: 'Restructured a loan\'s repayment terms',
    DATA_EXPORT: 'Exported data',
    DATA_IMPORT: 'Imported a bank statement',
    DATA_CLEAR: 'Cleared data',
    BUSINESS_DATA_RESET: 'Reset all business data',
    ACCOUNT_DELETE: 'Deleted the account',
    TWO_FACTOR_ENABLED: 'Enabled two-factor authentication',
    TWO_FACTOR_DISABLED: 'Disabled two-factor authentication',
    FAILED_LOGIN: 'Failed login attempt',
    ACCOUNT_LOCKED: 'Account locked after failed attempts',
    LENDER_SHARE_GRANTED: 'Shared loan status with a lender',
    LENDER_SHARE_REVOKED: 'Revoked a lender\'s access to loan status',
    PIPELINE_LISTING_PUBLISHED: 'Published a listing to the Financing Marketplace',
    PIPELINE_LISTING_REVOKED: 'Removed a Financing Marketplace listing',
    PIPELINE_LISTING_MATCHED: 'Linked a Financing Marketplace listing to a funded loan',
    SALE_COMPLETED: 'Completed a POS sale',
};

/**
 * Plain-language description for one entry -- e.g. "Invited a team member
 * (james@example.com, staff)" -- folding in the few detail fields that are
 * actually meaningful to read back, without dumping the raw JSON.
 */
export function describeAuditLog(entry: AuditLogRecord): string {
    const base = AUDIT_ACTION_LABEL[entry.action] ?? entry.action;
    const d = entry.details;
    if (!d) return base;
    if (entry.action === 'TEAM_INVITE' && d.email) return `${base} (${d.email}${d.role ? `, ${d.role}` : ''})`;
    if (entry.action === 'TEAM_REMOVE' && d.email) return `${base} (${d.email})`;
    if (entry.action === 'TEAM_JOIN' && d.email) return `${base} (${d.email})`;
    if (entry.action === 'ACCOUNT_SETUP' && d.email) return `${base} (${d.email})`;
    if (entry.action === 'SETTINGS_UPDATE' && d.key) return `${base} (${d.key})`;
    if (entry.action === 'FAILED_LOGIN' && d.reason) return `${base} (${d.reason})`;
    if ((entry.action === 'LENDER_SHARE_GRANTED' || entry.action === 'LENDER_SHARE_REVOKED') && d.lenderOrgId) return `${base} (loan ${d.loanId ?? ''})`;
    if (entry.action === 'PIPELINE_LISTING_PUBLISHED' && d.financingType) return `${base} (${d.financingType})`;
    if (entry.action === 'PIPELINE_LISTING_MATCHED' && d.loanId) return `${base} (loan ${d.loanId})`;
    if (entry.action === 'INVENTORY_DELETE' && d.name) return `${base} (${d.name})`;
    if (entry.action === 'BILL_DELETE' && d.vendorName) return `${base} (${d.vendorName})`;
    if ((entry.action === 'BILL_APPROVE' || entry.action === 'BILL_REJECT') && d.vendorName) return `${base} (${d.vendorName})`;
    if (entry.action === 'ASSET_DELETE' && d.name) return `${base} (${d.name})`;
    if ((entry.action === 'GOAL_CREATE' || entry.action === 'GOAL_DELETE') && d.title) return `${base} (${d.title})`;
    if (entry.action === 'LOAN_DELETE' && d.lenderName) return `${base} (${d.lenderName})`;
    if (entry.action === 'LOAN_RESTRUCTURED' && d.lenderName) return `${base} (${d.lenderName})`;
    if (entry.action === 'SALE_COMPLETED' && typeof d.total === 'number') {
        return `${base} (${d.itemCount ?? '?'} item${d.itemCount === 1 ? '' : 's'}, ${d.total.toLocaleString()}${d.staffNameLabel ? `, ${d.staffNameLabel}` : ''})`;
    }
    return base;
}

/**
 * Security events that should always be logged
 */
export const auditEvents = {
    login: () => logAudit({ action: 'LOGIN', severity: 'low' }),
    loginFailed: (reason: string) => logAudit({ action: 'FAILED_LOGIN', details: { reason }, severity: 'medium' }),
    accountLocked: () => logAudit({ action: 'ACCOUNT_LOCKED', severity: 'high' }),
    logout: () => logAudit({ action: 'LOGOUT', severity: 'low' }),
    accountSetup: (email: string) => logAudit({ action: 'ACCOUNT_SETUP', details: { email }, severity: 'high' }),
    teamJoin: (email: string) => logAudit({ action: 'TEAM_JOIN', details: { email }, severity: 'medium' }),
    teamInvite: (email: string, role: string) => logAudit({ action: 'TEAM_INVITE', details: { email, role }, severity: 'medium' }),
    teamRemove: (email: string) => logAudit({ action: 'TEAM_REMOVE', details: { email }, severity: 'medium' }),
    pinChange: () => logAudit({ action: 'PIN_CHANGE', severity: 'high' }),
    settingsUpdate: (key: string) => logAudit({ action: 'SETTINGS_UPDATE', details: { key }, severity: 'low' }),
    transactionCreate: (amount: number, type: string) => logAudit({ action: 'TRANSACTION_CREATE', details: { amount, type }, severity: 'low' }),
    transactionUpdate: (id: string) => logAudit({ action: 'TRANSACTION_UPDATE', details: { id }, severity: 'low' }),
    transactionDelete: (id: string) => logAudit({ action: 'TRANSACTION_DELETE', details: { id }, severity: 'medium' }),
    invoiceCreate: (amount: number) => logAudit({ action: 'INVOICE_CREATE', details: { amount }, severity: 'low' }),
    invoiceDelete: (id: string) => logAudit({ action: 'INVOICE_DELETE', details: { id }, severity: 'medium' }),
    // INVENTORY_DELETE/BILL_DELETE already had a human-readable label above
    // (and, for the first, a type entry) but no convenience function and no
    // call site anywhere actually fired either -- deleting an inventory
    // item or a bill was entirely unlogged, for every role including the
    // owner's own account.
    inventoryDelete: (id: string, name: string) => logAudit({ action: 'INVENTORY_DELETE', details: { id, name }, severity: 'medium' }),
    billDelete: (id: string, vendorName: string) => logAudit({ action: 'BILL_DELETE', details: { id, vendorName }, severity: 'medium' }),
    billApprove: (id: string, vendorName: string) => logAudit({ action: 'BILL_APPROVE', details: { id, vendorName }, severity: 'low' }),
    billReject: (id: string, vendorName: string) => logAudit({ action: 'BILL_REJECT', details: { id, vendorName }, severity: 'low' }),
    // GOAL_CREATE/UPDATE/DELETE and ASSET_DELETE already had type entries
    // and human-readable labels above but no convenience function and no
    // call site anywhere -- same half-wired-feature gap as INVENTORY_DELETE/
    // BILL_DELETE had before those were closed.
    assetDelete: (id: string, name: string) => logAudit({ action: 'ASSET_DELETE', details: { id, name }, severity: 'medium' }),
    goalCreate: (id: string, title: string) => logAudit({ action: 'GOAL_CREATE', details: { id, title }, severity: 'low' }),
    goalUpdate: (id: string) => logAudit({ action: 'GOAL_UPDATE', details: { id }, severity: 'low' }),
    goalDelete: (id: string, title: string) => logAudit({ action: 'GOAL_DELETE', details: { id, title }, severity: 'medium' }),
    loanDelete: (id: string, lenderName: string) => logAudit({ action: 'LOAN_DELETE', details: { id, lenderName }, severity: 'medium' }),
    // Deliberately only the repayment terms that changed -- never principal
    // (what's actually owed doesn't change by restructuring) or the
    // payments already made, so this entry documents exactly what a
    // restructure is: a change to the remaining schedule, not the debt itself.
    loanRestructured: (id: string, lenderName: string, changes: Record<string, unknown>) =>
        logAudit({ action: 'LOAN_RESTRUCTURED', details: { id, lenderName, ...changes }, severity: 'medium' }),
    dataExport: () => logAudit({ action: 'DATA_EXPORT', severity: 'medium' }),
    dataImport: () => logAudit({ action: 'DATA_IMPORT', severity: 'high' }),
    dataClear: () => logAudit({ action: 'DATA_CLEAR', severity: 'high' }),
    // The two most destructive actions in the app -- wiping every business
    // record, and deleting the account/cloud data outright -- had no audit
    // trail at all, not even an action type, unlike every lesser delete.
    businessDataReset: () => logAudit({ action: 'BUSINESS_DATA_RESET', severity: 'high' }),
    accountDelete: () => logAudit({ action: 'ACCOUNT_DELETE', severity: 'high' }),
    twoFactorEnabled: () => logAudit({ action: 'TWO_FACTOR_ENABLED', severity: 'high' }),
    twoFactorDisabled: () => logAudit({ action: 'TWO_FACTOR_DISABLED', severity: 'high' }),
    lenderShareGranted: (loanId: string, lenderOrgId: string) => logAudit({ action: 'LENDER_SHARE_GRANTED', details: { loanId, lenderOrgId }, severity: 'high' }),
    lenderShareRevoked: (loanId: string) => logAudit({ action: 'LENDER_SHARE_REVOKED', details: { loanId }, severity: 'medium' }),
    pipelineListingPublished: (financingType: string) => logAudit({ action: 'PIPELINE_LISTING_PUBLISHED', details: { financingType }, severity: 'high' }),
    pipelineListingRevoked: (listingId: string) => logAudit({ action: 'PIPELINE_LISTING_REVOKED', details: { listingId }, severity: 'medium' }),
    pipelineListingMatched: (listingId: string, loanId: string) => logAudit({ action: 'PIPELINE_LISTING_MATCHED', details: { listingId, loanId }, severity: 'medium' }),
    saleCompleted: (total: number, itemCount: number, paymentMethod: string, saleType: string, staffNameLabel?: string) =>
        logAudit({ action: 'SALE_COMPLETED', details: { total, itemCount, paymentMethod, saleType, staffNameLabel }, severity: 'low' }),
};
