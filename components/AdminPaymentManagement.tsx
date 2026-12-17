"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { supabase } from "@/lib/supabase";

type Season = { id: number; season_year: number; name: string; status: string };
type Status = "pending" | "paid" | "rejected";
type Payment = { id: number; participant_id: number; payment_type: "dues" | "penalty"; amount: number; payment_method: string | null; status: Status; submitted_at: string; payment_note: string | null };
type Balance = { participant_id: number; name: string; dues_assessed: number; dues_paid: number; dues_pending: number; dues_balance: number; penalties_assessed: number; penalties_paid: number; penalties_pending: number; penalty_balance: number };
type PaymentType = "dues" | "penalty";
type PaymentMethod = "cash" | "cashapp" | "zelle" | "paypal" | "other";
const paymentMethods: { value: PaymentMethod; label: string }[] = [
    { value: "cash", label: "Cash" },
    { value: "cashapp", label: "Cash App" },
    { value: "zelle", label: "Zelle" },
    { value: "paypal", label: "PayPal" },
    { value: "other", label: "Other" },
];
const money = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD" });
const inputClass = "w-full rounded-xl border border-zinc-700 bg-zinc-950 px-3 py-3 text-white";
const buttonClass = "rounded-xl px-4 py-2 font-bold disabled:opacity-50";
function amount(value: unknown) {
    if (value === null || value === undefined || value === "") throw new Error("Missing financial value.");
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0) throw new Error("Invalid financial value.");
    return n;
}
function normalize(row: Balance): Balance {
    return { ...row, dues_assessed: amount(row.dues_assessed), dues_paid: amount(row.dues_paid), dues_pending: amount(row.dues_pending), dues_balance: amount(row.dues_balance), penalties_assessed: amount(row.penalties_assessed), penalties_paid: amount(row.penalties_paid), penalties_pending: amount(row.penalties_pending), penalty_balance: amount(row.penalty_balance) };
}
export default function AdminPaymentManagement() {
    const [seasons, setSeasons] = useState<Season[]>([]);
    const [seasonId, setSeasonId] = useState<number | null>(null);
    const [payments, setPayments] = useState<Payment[]>([]);
    const [balances, setBalances] = useState<Balance[]>([]);
    const [names, setNames] = useState<Record<number, string>>({});
    const [filter, setFilter] = useState<"all" | Status>("all");
    const [participant, setParticipant] = useState("");
    const [manualParticipant, setManualParticipant] = useState("");
    const [manualType, setManualType] = useState<PaymentType>("dues");
    const [manualMethod, setManualMethod] = useState<PaymentMethod>("cash");
    const [manualAmount, setManualAmount] = useState("");
    const [manualNote, setManualNote] = useState("");
    const manualRetry = useRef<{ key: string; id: string } | null>(null);
    const [loading, setLoading] = useState(true);
    const [working, setWorking] = useState(false);
    const [error, setError] = useState("");
    const [message, setMessage] = useState("");
    const [ready, setReady] = useState(false);
    const busy = useRef(false);
    const request = useRef(0);
    const load = useCallback(async (selected?: number) => {
        const token = ++request.current;
        setLoading(true); setReady(false); setError("");
        try {
            const auth = await supabase.auth.getUser();
            if (auth.error || !auth.data.user) throw new Error("Please sign in as commissioner.");
            const admin = await supabase.from("participants").select("is_admin").eq("auth_user_id", auth.data.user.id).single();
            if (admin.error || !admin.data?.is_admin) throw new Error("Commissioner access required.");
            const result = await supabase.from("seasons").select("id, season_year, name, status").order("season_year", { ascending: false });
            if (result.error) throw new Error(result.error.message);
            const rows = (result.data ?? []) as Season[];
            const season = rows.find(s => s.id === selected) ?? rows.find(s => s.status === "active") ?? rows.find(s => s.status === "completed") ?? rows[0];
            if (!season) throw new Error("No seasons found.");
            const [b, p] = await Promise.all([
                supabase.rpc("get_season_payment_balances", { p_season_id: season.id }),
                supabase.from("participant_payments").select("id, participant_id, payment_type, amount, payment_method, status, submitted_at, payment_note").eq("season_id", season.id).order("submitted_at", { ascending: false })
            ]);
            if (b.error) throw new Error(b.error.message);
            if (p.error) throw new Error(p.error.message);
            const balanceRows = ((b.data ?? []) as Balance[]).map(normalize);
            const paymentRows = ((p.data ?? []) as Payment[]).map(row => ({ ...row, amount: amount(row.amount) }));
            const lookup: Record<number, string> = {};
            for (const row of balanceRows) lookup[row.participant_id] = row.name;
            const missing = [...new Set(paymentRows.map(row => row.participant_id).filter(id => !lookup[id]))];
            if (missing.length) {
                const result = await supabase.from("participants").select("id, name").in("id", missing);
                if (result.error) throw new Error(result.error.message);
                for (const row of result.data ?? []) lookup[row.id] = row.name;
            }
            if (token !== request.current) return;
            setSeasons(rows); setSeasonId(season.id); setBalances(balanceRows); setPayments(paymentRows); setNames(lookup); setReady(true);
        } catch (err) {
            if (token === request.current) setError(err instanceof Error ? err.message : "Unable to load payments.");
        } finally {
            if (token === request.current) setLoading(false);
        }
    }, []);
    useEffect(() => { void load(); return () => { request.current++; }; }, [load]);
    const season = seasons.find(s => s.id === seasonId);
    const manualBalance = balances.find(b => String(b.participant_id) === manualParticipant);
    const outstanding = manualBalance
        ? (manualType === "dues" ? manualBalance.dues_balance : manualBalance.penalty_balance)
        : 0;
    const pending = manualBalance
        ? (manualType === "dues" ? manualBalance.dues_pending : manualBalance.penalties_pending)
        : 0;
    const manualAmountValue = Number(manualAmount);
    const validManualAmount = /^\d+(\.\d{1,2})?$/.test(manualAmount.trim())
        && Number.isFinite(manualAmountValue) && manualAmountValue > 0;
    const manualEligible = season?.status === "active" || season?.status === "completed";
    const canRecord = ready && !loading && !working && manualEligible && !!manualBalance
        && pending === 0 && validManualAmount && manualAmountValue <= outstanding;

    async function recordManualPayment() {
        if (busy.current || !canRecord || !manualBalance || seasonId === null) return;
        const methodLabel = paymentMethods.find(m => m.value === manualMethod)?.label ?? manualMethod;
        const typeLabel = manualType === "dues" ? "participation dues" : "penalty fees";
        const note = manualNote.trim() || null;
        if (!window.confirm(`Confirm actual receipt of ${money(manualAmountValue)} by ${methodLabel} from ${manualBalance.name} for ${typeLabel}, ${season?.name}? This payment will be immediately verified.`)) return;
        busy.current = true;
        setWorking(true); setError(""); setMessage("");
        try {
            const key = JSON.stringify([seasonId, manualBalance.participant_id, manualType, manualAmountValue, manualMethod, note]);
            if (manualRetry.current?.key !== key) {
                manualRetry.current = { key, id: crypto.randomUUID() };
            }
            const result = await supabase.rpc("admin_record_payment", {
                p_season_id: seasonId,
                p_participant_id: manualBalance.participant_id,
                p_payment_type: manualType,
                p_amount: manualAmountValue,
                p_payment_method: manualMethod,
                p_payment_note: note,
                p_request_id: manualRetry.current.id,
            });
            if (result.error) throw new Error(result.error.message);
            if (result.data === null || result.data === undefined) throw new Error("Payment confirmation was not returned. Retry the same details or refresh and check the payment history.");
            manualRetry.current = null;
            setManualAmount(""); setManualNote("");
            setMessage(`Payment recorded and verified: ${money(manualAmountValue)} for ${manualBalance.name}.`);
            await load(seasonId);
        } catch (err) {
            setError(err instanceof Error ? err.message : "Manual payment failed. Check the payment history before retrying.");
        } finally {
            busy.current = false;
            setWorking(false);
        }
    }

    async function verify(payment: Payment, status: "paid" | "rejected") {
        if (busy.current || !ready || seasonId === null || payment.status !== "pending") return;
        if (!window.confirm(`${status === "paid" ? "Confirm actual receipt of" : "Reject"} ${money(payment.amount)} for ${names[payment.participant_id] ?? "participant"}, ${season?.name}?`)) return;
        busy.current = true; setWorking(true); setError(""); setMessage("");
        try {
            const result = await supabase.from("participant_payments").update({ status }).eq("id", payment.id).eq("season_id", seasonId).eq("status", "pending").select("id, status").single();
            if (result.error) throw new Error(result.error.message);
            if (!result.data || result.data.status !== status) throw new Error("Payment was not updated. Refresh and check its status.");
            setMessage(status === "paid" ? "Payment verified." : "Payment rejected.");
            await load(seasonId);
        } catch (err) { setError(err instanceof Error ? err.message : "Payment update failed."); }
        finally { busy.current = false; setWorking(false); }
    }
    const totals = balances.reduce((t, r) => ({ da: t.da+r.dues_assessed, dp:t.dp+r.dues_paid, dn:t.dn+r.dues_pending, db:t.db+r.dues_balance, pa:t.pa+r.penalties_assessed, pp:t.pp+r.penalties_paid, pn:t.pn+r.penalties_pending, pb:t.pb+r.penalty_balance }), { da:0,dp:0,dn:0,db:0,pa:0,pp:0,pn:0,pb:0 });
    const filtered = payments.filter(p => (filter === "all" || p.status === filter) && (!participant || String(p.participant_id) === participant));
    const balanceRows = balances.filter(b => !participant || String(b.participant_id) === participant);
    return <section className="mb-5 space-y-4 rounded-2xl border border-zinc-800 bg-zinc-900 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="text-xl font-black">Payment Management</h2><p className="text-sm text-zinc-400">Annual balances and commissioner verification</p></div><button type="button" disabled={loading || working} onClick={() => { setMessage(""); void load(seasonId ?? undefined); }} className={`${buttonClass} bg-zinc-800`}>Refresh</button></div>
        {error && <p role="alert" className="rounded-xl bg-red-950/40 p-3 text-red-300">{error}</p>}
        {message && <p role="status" className="rounded-xl bg-emerald-950/40 p-3 text-emerald-300">{message}</p>}
        <label className="block text-sm text-zinc-400">Season<select className={inputClass} value={seasonId ?? ""} disabled={loading || working} onChange={e => { setParticipant(""); setFilter("all"); setMessage(""); setManualParticipant(""); setManualAmount(""); setManualNote(""); manualRetry.current = null; void load(Number(e.target.value)); }}>{seasons.map(s => <option key={s.id} value={s.id}>{s.name} — {s.status.toUpperCase()}</option>)}</select></label>
        {loading ? <p className="text-zinc-400">Loading season payments...</p> : !ready ? <p className="text-zinc-400">Balances unavailable. Refresh to retry.</p> : <>
            {season?.status === "upcoming" ? <p className="rounded-xl bg-zinc-950 p-3 text-zinc-400">Upcoming season — payment balances are not yet available.</p> : <>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">{[["Dues assessed",totals.da],["Dues verified",totals.dp],["Dues outstanding",totals.db],["Penalties assessed",totals.pa],["Penalties verified",totals.pp],["Penalties outstanding",totals.pb],["Pending verification",totals.dn+totals.pn],["Total outstanding",totals.db+totals.pb]].map(([label,n]) => <div key={String(label)} className="rounded-xl bg-zinc-950 p-3"><p className="text-xs text-zinc-400">{label}</p><p className="text-lg font-black">{money(Number(n))}</p></div>)}</div>
                <p className="text-xs text-zinc-400">Totals cover eligible season participants. Outstanding balances include pending payments until verified.</p>

                {manualEligible && <section className="rounded-2xl border border-emerald-500/30 bg-zinc-950 p-4 space-y-4">
                    <div>
                        <h3 className="text-lg font-black text-emerald-400">Record Manual Payment</h3>
                        <p className="mt-1 text-sm text-zinc-400">Record money you already received, including cash or payments not submitted by a participant. Applies to {season?.name} only.</p>
                    </div>
                    <div className="grid gap-3 sm:grid-cols-2">
                        <label className="block text-sm text-zinc-400">
                            Participant
                            <select className={inputClass} value={manualParticipant} disabled={working} onChange={e => { setManualParticipant(e.target.value); setManualAmount(""); }}>
                                <option value="">Choose participant</option>
                                {[...balances].sort((a,b) => a.name.localeCompare(b.name)).map(b => <option key={b.participant_id} value={b.participant_id}>{b.name}</option>)}
                            </select>
                        </label>
                        <label className="block text-sm text-zinc-400">
                            Payment type
                            <select className={inputClass} value={manualType} disabled={working} onChange={e => { setManualType(e.target.value as PaymentType); setManualAmount(""); }}>
                                <option value="dues">Participation fee</option>
                                <option value="penalty">Penalty fee</option>
                            </select>
                        </label>
                    </div>
                    {manualBalance && <div className="grid grid-cols-2 gap-2">
                        <div className="rounded-xl bg-zinc-900 p-3">
                            <p className="text-xs text-zinc-400">Outstanding balance</p>
                            <p className="text-xl font-black text-white">{money(outstanding)}</p>
                        </div>
                        <div className="rounded-xl bg-zinc-900 p-3">
                            <p className="text-xs text-zinc-400">Pending verification</p>
                            <p className="text-xl font-black text-yellow-400">{money(pending)}</p>
                        </div>
                    </div>}
                    {pending > 0 && <p className="rounded-xl border border-yellow-500/30 bg-yellow-500/10 p-3 text-sm text-yellow-300">A pending payment already exists for this participant and fee type. Verify or reject it in Payment History before recording a new payment.</p>}
                    {manualBalance && outstanding <= 0 && <p className="text-sm font-semibold text-emerald-400">This balance is already paid in full.</p>}
                    <div className="grid gap-3 sm:grid-cols-2">
                        <label className="block text-sm text-zinc-400">
                            Payment method
                            <select className={inputClass} value={manualMethod} disabled={working} onChange={e => setManualMethod(e.target.value as PaymentMethod)}>
                                {paymentMethods.map(m => <option key={m.value} value={m.value}>{m.label}</option>)}
                            </select>
                        </label>
                        <div>
                            <label className="block text-sm text-zinc-400">
                                Amount received ($)
                                <input className={inputClass} type="text" inputMode="decimal" placeholder="0.00" value={manualAmount} disabled={working} onChange={e => setManualAmount(e.target.value)} />
                            </label>
                            <button type="button" disabled={working || !manualBalance || outstanding <= 0 || pending > 0} onClick={() => setManualAmount(outstanding.toFixed(2))} className="mt-2 text-xs font-bold text-emerald-400 disabled:opacity-40">Use full outstanding balance</button>
                            {manualAmount && (!validManualAmount || manualAmountValue > outstanding) && <p className="mt-1 text-xs text-red-300">Enter a positive amount, up to the outstanding balance, with no more than two decimal places.</p>}
                        </div>
                    </div>
                    <label className="block text-sm text-zinc-400">
                        Payment note (optional)
                        <textarea className={inputClass} rows={2} maxLength={500} value={manualNote} disabled={working} placeholder="Cash received in person" onChange={e => setManualNote(e.target.value)} />
                    </label>
                    <p className="text-xs text-zinc-500">Do not include private account or card details in payment notes.</p>
                    <button type="button" disabled={!canRecord} onClick={() => void recordManualPayment()} className="w-full rounded-xl bg-emerald-500 px-4 py-3 font-black text-black hover:bg-emerald-400 disabled:opacity-40">
                        {working ? "Processing..." : "Record & Verify Payment"}
                    </button>
                </section>}
            </>}
            <div className="grid gap-3 sm:grid-cols-2"><label className="text-sm text-zinc-400">Participant<select className={inputClass} disabled={working} value={participant} onChange={e => setParticipant(e.target.value)}><option value="">All participants</option>{Object.entries(names).sort((a,b)=>a[1].localeCompare(b[1])).map(([id,name]) => <option key={id} value={id}>{name}</option>)}</select></label><label className="text-sm text-zinc-400">Payment status<select className={inputClass} disabled={working} value={filter} onChange={e => setFilter(e.target.value as "all" | Status)}><option value="all">All payments</option><option value="pending">Pending</option><option value="paid">Verified</option><option value="rejected">Rejected</option></select></label></div>
            <details className="rounded-xl border border-zinc-800 p-3" open><summary className="cursor-pointer font-bold">Participant balances ({balanceRows.length})</summary><div className="mt-3 overflow-x-auto"><table className="w-full text-left text-sm"><thead className="text-zinc-400"><tr><th className="p-2">Participant</th><th className="p-2">Dues due</th><th className="p-2">Penalties due</th><th className="p-2">Pending</th><th className="p-2">Total due</th></tr></thead><tbody>{balanceRows.map(b => <tr key={b.participant_id} className="border-t border-zinc-800"><td className="p-2 font-bold">{b.name}</td><td className="p-2">{money(b.dues_balance)}</td><td className="p-2">{money(b.penalty_balance)}</td><td className="p-2 text-yellow-400">{money(b.dues_pending+b.penalties_pending)}</td><td className="p-2">{money(b.dues_balance+b.penalty_balance)}</td></tr>)}</tbody></table>{!balanceRows.length && <p className="p-2 text-zinc-400">No eligible participant balances.</p>}</div></details>
            <h3 className="font-bold">Payment history ({filtered.length})</h3>
            {!filtered.length && <p className="text-sm text-zinc-400">No matching payment submissions.</p>}
            {filtered.map(p => <div key={p.id} className="rounded-xl border border-zinc-800 bg-zinc-950 p-4"><div className="flex flex-wrap justify-between gap-3"><div><p className="font-black">{names[p.participant_id] ?? `Participant ${p.participant_id}`}</p><p className="text-sm text-zinc-400">{p.payment_type === "dues" ? "Participation dues" : "Penalty payment"} · {paymentMethods.find(m => m.value === p.payment_method)?.label ?? p.payment_method ?? "Unknown method"}</p><p className="text-xs text-zinc-500">{new Date(p.submitted_at).toLocaleString()}</p>{p.payment_note && <p className="mt-1 whitespace-pre-wrap break-words text-xs text-zinc-400">Note: {p.payment_note}</p>}</div><div className="text-right"><p className="text-xl font-black">{money(p.amount)}</p><p className={`text-xs font-bold uppercase ${p.status === "paid" ? "text-emerald-400" : p.status === "rejected" ? "text-red-400" : "text-yellow-400"}`}>{p.status}</p></div></div>{p.status === "pending" && <div className="mt-3 grid grid-cols-2 gap-2"><button type="button" disabled={working} onClick={()=>void verify(p,"paid")} className={`${buttonClass} bg-emerald-500 text-black`}>Mark Paid</button><button type="button" disabled={working} onClick={()=>void verify(p,"rejected")} className={`${buttonClass} border border-red-700 text-red-300`}>Reject</button></div>}</div>)}
        </>}
    </section>;
}
