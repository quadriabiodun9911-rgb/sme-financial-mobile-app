import { supabase } from './supabase';

// Shared by PaymentLinkScreen's "Collect Payment" flow and Checkout's own
// "Pay Online" option -- the edge function always replies with a JSON
// { error } body on failure, so surface that instead of a generic
// "Edge Function returned a non-2xx status code".
export async function invokePaymentInit(body: Record<string, unknown>): Promise<any> {
    const { data, error } = await supabase.functions.invoke('payment-init', { body });
    if (error) {
        const errResponse = (error as { context?: Response }).context;
        const errBody = errResponse && typeof errResponse.json === 'function'
            ? await errResponse.json().catch(() => null)
            : null;
        throw new Error(errBody?.error || error.message || 'Could not start payment.');
    }
    return data;
}
