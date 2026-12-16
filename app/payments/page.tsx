"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import AppHeader from "@/components/AppHeader";
import { supabase } from "@/lib/supabase";

type PaymentType = "dues" | "penalty";
type PaymentMethod = "cashapp" | "zelle" | "paypal";

type Season = {
    id: number;
    season_year: number;
    name: string;
    status: "upcoming" | "active" | "completed";
};

type Balance = {
    season_id: number;
    participant_id: number;
    dues_assessed: number;
    dues_paid: number;
    dues_pending: number;
    dues_balance: number;
    penalties_assessed: number;
    penalties_paid: number;
    penalties_pending: number;
    penalty_balance: number;
};

type Payment = {
    id: number;
    payment_type: PaymentType;
    amount: number;
    payment_method: string | null;
    status: "pending" | "paid" | "rejected";
    submitted_at: string;
};

type PaymentSelection = {
    seasonId: number;
    participantId: number;
    type: PaymentType;
    method: PaymentMethod;
    amount: number;
};

type Amounts = Record<PaymentType, string>;

const methods: { id: PaymentMethod; label: string }[] = [
    { id: "cashapp", label: "Cash App" },
    { id: "zelle", label: "Zelle" },
    { id: "paypal", label: "PayPal" },
];

const cashAppTag = (process.env.NEXT_PUBLIC_CASHAPP_TAG ?? "").trim();
const zelleName = (process.env.NEXT_PUBLIC_ZELLE_NAME ?? "").trim();
const zelleContact = (process.env.NEXT_PUBLIC_ZELLE_CONTACT ?? "").trim();
const paypalLink = (process.env.NEXT_PUBLIC_PAYPAL_LINK ?? "").trim();

function money(amount: number) {
    return amount.toLocaleString("en-US", {
        style: "currency",
        currency: "USD",
    });
}

function paymentLabel(method: string | null) {
    return methods.find((item) => item.id === method)?.label ?? method ?? "Unknown method";
}

function checkedMoney(value: unknown): number {
    if (
        (typeof value !== "number" && typeof value !== "string") ||
        (typeof value === "string" && value.trim() === "")
    ) {
        throw new Error("The server returned an invalid payment balance.");
    }
    const amount = Number(value);
    if (!Number.isFinite(amount) || amount < 0) {
        throw new Error("The server returned an invalid payment balance.");
    }
    return amount;
}

function normalizeBalance(row: Balance): Balance {
    return {
        season_id: Number(row.season_id),
        participant_id: Number(row.participant_id),
        dues_assessed: checkedMoney(row.dues_assessed),
        dues_paid: checkedMoney(row.dues_paid),
        dues_pending: checkedMoney(row.dues_pending),
        dues_balance: checkedMoney(row.dues_balance),
        penalties_assessed: checkedMoney(row.penalties_assessed),
        penalties_paid: checkedMoney(row.penalties_paid),
        penalties_pending: checkedMoney(row.penalties_pending),
        penalty_balance: checkedMoney(row.penalty_balance),
    };
}

function parsePaymentAmount(value: string, balance: number): number | null {
    // Compare whole cents so that floating-point rounding does not affect limits.
    if (!/^\d+(?:\.\d{0,2})?$/.test(value.trim())) return null;
    const cents = Math.round(Number(value) * 100);
    if (!Number.isSafeInteger(cents) || cents <= 0 || cents > Math.round(balance * 100)) {
        return null;
    }
    return cents / 100;
}

export default function PaymentsPage() {
    const router = useRouter();
    const [participantId, setParticipantId] = useState<number | null>(null);
    const [participantName, setParticipantName] = useState("");
    const [seasons, setSeasons] = useState<Season[]>([]);
    const [selectedSeasonId, setSelectedSeasonId] = useState<number | null>(null);
    const [balance, setBalance] = useState<Balance | null>(null);
    const [payments, setPayments] = useState<Payment[]>([]);
    const [amounts, setAmounts] = useState<Amounts>({ dues: "", penalty: "" });
    const [selection, setSelection] = useState<PaymentSelection | null>(null);
    const [loading, setLoading] = useState(true);
    const [submitting, setSubmitting] = useState(false);
    const [message, setMessage] = useState("");
    const [error, setError] = useState("");

    const selectedSeason = seasons.find((item) => item.id === selectedSeasonId);

    const loadPayments = useCallback(async (requestedSeasonId?: number) => {
        setLoading(true);
        setError("");
        setSelection(null);
        setBalance(null);
        setPayments([]);
        setAmounts({ dues: "", penalty: "" });

        try {
            const { data: { user }, error: userError } = await supabase.auth.getUser();
            if (userError || !user) {
                setParticipantId(null);
                router.replace("/login");
                return;
            }

            const { data: participant, error: participantError } = await supabase
                .from("participants")
                .select("id, name")
                .eq("auth_user_id", user.id)
                .single();

            if (participantError || !participant) {
                throw new Error("Participant account could not be found.");
            }

            const ownId = Number(participant.id);
            setParticipantId(ownId);
            setParticipantName(participant.name);

            const [seasonsResult, balancesResult] = await Promise.all([
                supabase
                    .from("seasons")
                    .select("id, season_year, name, status")
                    .order("season_year", { ascending: false }),
                supabase.rpc("get_season_payment_balances", { p_season_id: null }),
            ]);

            if (seasonsResult.error) throw new Error(seasonsResult.error.message);
            if (balancesResult.error) throw new Error(balancesResult.error.message);

            const availableSeasons = ((seasonsResult.data ?? []) as Season[]).map((item) => ({
                ...item,
                id: Number(item.id),
                season_year: Number(item.season_year),
            }));

            // The RPC also permits commissioner access to all participants.
            // This personal page must display ONLY the signed-in participant's rows.
            const ownBalances = ((balancesResult.data ?? []) as Balance[])
                .filter((row) => Number(row.participant_id) === ownId)
                .map(normalizeBalance);

            setSeasons(availableSeasons);

            const isMember = (season: Season) =>
                ownBalances.some((row) => row.season_id === season.id);

            const chosen =
                availableSeasons.find((item) => item.id === requestedSeasonId) ??
                availableSeasons.find((item) => item.status === "active" && isMember(item)) ??
                availableSeasons.find((item) => item.status === "completed" && isMember(item)) ??
                availableSeasons.find((item) => item.status === "active") ??
                availableSeasons[0];

            if (!chosen) {
                setSelectedSeasonId(null);
                return;
            }

            setSelectedSeasonId(chosen.id);
            if (chosen.status === "upcoming") return;

            const ownBalance = ownBalances.find((row) => row.season_id === chosen.id);
            if (!ownBalance) return;

            const { data: paymentData, error: paymentError } = await supabase
                .from("participant_payments")
                .select("id, payment_type, amount, payment_method, status, submitted_at")
                .eq("participant_id", ownId)
                .eq("season_id", chosen.id)
                .order("submitted_at", { ascending: false });

            if (paymentError) throw new Error(paymentError.message);

            setPayments(((paymentData ?? []) as Payment[]).map((payment) => ({
                ...payment,
                amount: checkedMoney(payment.amount),
            })));
            setBalance(ownBalance);
            setAmounts({
                dues: ownBalance.dues_balance.toFixed(2),
                penalty: ownBalance.penalty_balance.toFixed(2),
            });
        } catch (err) {
            setBalance(null);
            setPayments([]);
            setError(err instanceof Error ? err.message : "Unable to load payments.");
        } finally {
            setLoading(false);
        }
    }, [router]);

    useEffect(() => {
        void loadPayments();
    }, [loadPayments]);

    function getBalance(type: PaymentType) {
        if (!balance) return 0;
        return type === "dues" ? balance.dues_balance : balance.penalty_balance;
    }

    function hasPending(type: PaymentType) {
        if (!balance) return false;
        const pendingAmount = type === "dues" ? balance.dues_pending : balance.penalties_pending;
        return pendingAmount > 0 || payments.some((payment) =>
            payment.payment_type === type && payment.status === "pending"
        );
    }

    function changeAmount(type: PaymentType, value: string) {
        setAmounts((current) => ({ ...current, [type]: value }));
        setSelection(null);
        setMessage("");
        setError("");
    }

    async function choosePaymentMethod(type: PaymentType, method: PaymentMethod) {
        if (loading || submitting || !balance || !selectedSeason || participantId === null) return;
        setSelection(null);
        setError("");
        setMessage("");

        if (hasPending(type)) {
            setError("You already have a payment waiting for commissioner verification.");
            return;
        }

        const amount = parsePaymentAmount(amounts[type], getBalance(type));
        if (amount === null) {
            setError("Enter a valid payment amount that does not exceed your balance.");
            return;
        }

        const snapshot: PaymentSelection = {
            seasonId: selectedSeason.id,
            participantId,
            type,
            method,
            amount,
        };

        if (method === "cashapp") {
            if (!cashAppTag) {
                setError("Cash App payment information is not configured.");
                return;
            }
            window.open(`https://cash.app/${cashAppTag}`, "_blank", "noopener,noreferrer");
            setMessage(`Cash App: send exactly ${money(amount)} for ${selectedSeason.name}. Return here only after sending the payment.`);
        } else if (method === "paypal") {
            if (!paypalLink) {
                setError("PayPal payment information is not configured.");
                return;
            }
            const cleanLink = paypalLink.replace(/\/+$/, "");
            window.open(`${cleanLink}/${amount.toFixed(2)}`, "_blank", "noopener,noreferrer");
            setMessage(`PayPal: confirm the recipient and amount of ${money(amount)} before sending. Return here after sending the payment.`);
        } else {
            if (!zelleContact) {
                setError("Zelle payment information is not configured.");
                return;
            }
            // Set the selection immediately; clipboard access is optional.
            // No payment is made by this button.
            setMessage(`Send ${money(amount)} by Zelle to ${zelleContact} for ${selectedSeason.name}.`);
        }

        setSelection(snapshot);
    }

    async function copyZelleContact() {
        try {
            await navigator.clipboard.writeText(zelleContact);
            setMessage(`Zelle contact copied: ${zelleContact}`);
        } catch {
            setMessage(`Zelle contact: ${zelleContact}`);
        }
    }

    async function submitPayment() {
        if (submitting || loading || !selection || !balance || !selectedSeason) return;
        if (selection.seasonId !== selectedSeason.id || selection.participantId !== participantId) {
            setError("Your payment selection changed. Please select the payment again.");
            setSelection(null);
            return;
        }
        if (hasPending(selection.type)) {
            setError("A payment is already pending verification for this balance.");
            return;
        }
        if (parsePaymentAmount(selection.amount.toFixed(2), getBalance(selection.type)) === null) {
            setError("Your outstanding balance has changed. Please refresh your payments.");
            return;
        }

        const purpose = selection.type === "dues" ? "participation dues" : "penalties";
        if (!window.confirm(`Confirm that you already sent ${money(selection.amount)} by ${paymentLabel(selection.method)} for ${selectedSeason.name} ${purpose}?`)) return;

        setSubmitting(true);
        setError("");
        setMessage("");

        try {
            const { error: insertError } = await supabase
                .from("participant_payments")
                .insert({
                    participant_id: selection.participantId,
                    season_id: selection.seasonId,
                    payment_type: selection.type,
                    amount: selection.amount,
                    payment_method: selection.method,
                    status: "pending",
                });

            if (insertError) {
                if (insertError.code === "23505") {
                    throw new Error("A payment is already pending for this balance. Refresh before trying again.");
                }
                throw new Error(insertError.message);
            }

            setSelection(null);
            await loadPayments(selection.seasonId);
            setMessage("Payment submitted. Waiting for commissioner verification.");
        } catch (err) {
            setError(err instanceof Error ? err.message : "Unable to submit payment. Check your payment history before retrying.");
        } finally {
            setSubmitting(false);
        }
    }

    return (
        <main className="min-h-screen bg-zinc-950 pb-24 text-white">
            <AppHeader />
            <div className="mx-auto max-w-3xl space-y-6 px-4 py-8">
                <div>
                    <h1 className="text-3xl font-black">My Payments</h1>
                    <p className="mt-1 text-sm text-zinc-400">{participantName}</p>
                </div>

                {seasons.length > 0 && (
                    <div className="rounded-2xl border border-zinc-800 bg-zinc-900 p-4">
                        <label htmlFor="payment-season" className="text-xs font-bold uppercase tracking-wider text-zinc-400">Competition season</label>
                        <select
                            id="payment-season"
                            value={selectedSeasonId ?? ""}
                            disabled={loading || submitting}
                            onChange={(e) => {
                                setMessage("");
                                void loadPayments(Number(e.target.value));
                            }}
                            className="mt-2 w-full rounded-xl border border-zinc-700 bg-zinc-950 px-4 py-3 font-bold text-white disabled:opacity-50"
                        >
                            {selectedSeasonId === null && <option value="" disabled>Select season</option>}
                            {seasons.map((season) => (
                                <option key={season.id} value={season.id}>
                                    {season.name} - {season.status.toUpperCase()}
                                </option>
                            ))}
                        </select>
                        <p className="mt-2 text-xs text-zinc-500">Each season has its own dues, penalties, and payment history.</p>
                    </div>
                )}

                {error && <div role="alert" className="rounded-2xl border border-red-800 bg-red-950/40 p-4 text-sm text-red-300">{error}</div>}
                {message && <div role="status" className="rounded-2xl border border-emerald-800 bg-emerald-950/40 p-4 text-sm text-emerald-300">{message}</div>}

                {loading ? (
                    <p className="py-8 text-zinc-400">Loading payments...</p>
                ) : balance && selectedSeason ? (
                    <>
                        <PaymentCard
                            title="Participation Dues"
                            type="dues"
                            assessed={balance.dues_assessed}
                            paid={balance.dues_paid}
                            pending={balance.dues_pending}
                            balance={balance.dues_balance}
                            amount={amounts.dues}
                            selection={selection}
                            blocked={hasPending("dues")}
                            disabled={submitting}
                            onAmountChange={changeAmount}
                            onSelect={choosePaymentMethod}
                        />
                        <PaymentCard
                            title="Penalty Balance"
                            type="penalty"
                            assessed={balance.penalties_assessed}
                            paid={balance.penalties_paid}
                            pending={balance.penalties_pending}
                            balance={balance.penalty_balance}
                            amount={amounts.penalty}
                            selection={selection}
                            blocked={hasPending("penalty")}
                            disabled={submitting}
                            onAmountChange={changeAmount}
                            onSelect={choosePaymentMethod}
                        />

                        {selection && (
                            <section className="rounded-2xl border border-emerald-700 bg-emerald-950/20 p-5">
                                <p className="text-sm text-zinc-400">Payment confirmation - {selectedSeason.name}</p>
                                <h2 className="mt-1 text-xl font-black">{selection.type === "dues" ? "Participation Dues" : "Penalty Payment"}</h2>
                                <p className="mt-3 text-3xl font-black text-emerald-400">{money(selection.amount)}</p>
                                <p className="mt-2 text-sm text-zinc-400">Method: {paymentLabel(selection.method)}</p>
                                {selection.method === "cashapp" && <p className="mt-2 break-all text-sm text-zinc-300">Recipient: {cashAppTag}</p>}
                                {selection.method === "zelle" && (
                                    <div className="mt-3 rounded-xl bg-zinc-950 p-3 text-sm">
                                        <p>Recipient: {zelleName || "Zelle recipient"}</p>
                                        <p className="mt-1 break-all text-zinc-300">{zelleContact}</p>
                                        <button type="button" onClick={copyZelleContact} disabled={submitting} className="mt-3 rounded-xl bg-zinc-800 px-3 py-2 font-bold disabled:opacity-50">Copy Zelle Contact</button>
                                    </div>
                                )}
                                <p className="mt-3 text-xs text-zinc-400">Only confirm after you actually send this amount. This button reports your payment for review; it does not transfer money.</p>
                                <button type="button" disabled={submitting} onClick={submitPayment} className="mt-5 w-full rounded-2xl bg-emerald-500 px-4 py-3 font-black text-black disabled:opacity-50">
                                    {submitting ? "Submitting..." : `I Paid ${money(selection.amount)}`}
                                </button>
                                <button type="button" disabled={submitting} onClick={() => { setSelection(null); setMessage(""); }} className="mt-2 w-full rounded-xl border border-zinc-700 px-4 py-2 text-sm font-bold text-zinc-300 disabled:opacity-50">Cancel confirmation</button>
                            </section>
                        )}

                        <section className="rounded-2xl border border-zinc-800 bg-zinc-900 p-5">
                            <h2 className="text-lg font-bold">Payment History</h2>
                            <p className="mt-1 text-sm text-zinc-400">{selectedSeason.name}</p>
                            {payments.length === 0 ? (
                                <p className="mt-3 text-sm text-zinc-500">No payments submitted for this season.</p>
                            ) : (
                                <div className="mt-4 space-y-3">
                                    {payments.map((payment) => (
                                        <div key={payment.id} className="flex items-center justify-between gap-3 rounded-xl border border-zinc-800 bg-zinc-950 p-3">
                                            <div>
                                                <p className="font-bold">{payment.payment_type === "dues" ? "Participation Dues" : "Penalty Payment"}</p>
                                                <p className="text-xs text-zinc-500">{paymentLabel(payment.payment_method)}</p>
                                                <p className="mt-1 text-xs text-zinc-500">{new Date(payment.submitted_at).toLocaleDateString("en-US")}</p>
                                            </div>
                                            <div className="text-right">
                                                <p className="font-bold">{money(payment.amount)}</p>
                                                <p className={`text-xs font-bold uppercase ${payment.status === "paid" ? "text-emerald-400" : payment.status === "rejected" ? "text-red-400" : "text-yellow-400"}`}>{payment.status}</p>
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </section>
                    </>
                ) : !error ? (
                    <section className="rounded-2xl border border-zinc-800 bg-zinc-900 p-5">
                        <h2 className="text-lg font-bold">{selectedSeason?.status === "upcoming" ? "Season Coming Soon" : "No Payment Balance Available"}</h2>
                        <p className="mt-2 text-sm text-zinc-400">
                            {selectedSeason?.status === "upcoming"
                                ? "Payments become available once the season is active and you are registered to participate."
                                : "No eligible payment record was found for your account in this season."}
                        </p>
                    </section>
                ) : null}

                {!loading && (
                    <button type="button" disabled={submitting} onClick={() => { setMessage(""); void loadPayments(selectedSeasonId ?? undefined); }} className="w-full rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-3 text-sm font-bold text-zinc-300 disabled:opacity-50">
                        Refresh Payments
                    </button>
                )}
            </div>

            <nav className="fixed bottom-0 left-0 right-0 border-t border-zinc-800 bg-zinc-950/95 backdrop-blur">
                <div className="mx-auto grid max-w-md grid-cols-4">
                    <Link href="/" className="py-4 text-center text-xs font-bold text-zinc-500">Draft</Link>
                    <Link href="/board" className="py-4 text-center text-xs font-bold text-zinc-500">Board</Link>
                    <Link href="/standings" className="py-4 text-center text-xs font-bold text-zinc-500">Standings</Link>
                    <Link href="/my-pick" className="py-4 text-center text-xs font-bold text-zinc-500">My Pick</Link>
                </div>
            </nav>
        </main>
    );
}

function PaymentCard({
    title,
    type,
    assessed,
    paid,
    pending,
    balance,
    amount,
    selection,
    blocked,
    disabled,
    onAmountChange,
    onSelect,
}: {
    title: string;
    type: PaymentType;
    assessed: number;
    paid: number;
    pending: number;
    balance: number;
    amount: string;
    selection: PaymentSelection | null;
    blocked: boolean;
    disabled: boolean;
    onAmountChange: (type: PaymentType, value: string) => void;
    onSelect: (type: PaymentType, method: PaymentMethod) => void;
}) {
    const paidInFull = balance <= 0;
    const amountValid = parsePaymentAmount(amount, balance) !== null;
    const status = blocked ? "PENDING" : paidInFull ? (assessed > 0 ? "PAID" : "NO BALANCE") : "DUE";
    const statusClass = blocked ? "bg-yellow-500/20 text-yellow-400" : paidInFull ? "bg-emerald-500/20 text-emerald-400" : "bg-red-500/20 text-red-400";

    return (
        <section className="rounded-2xl border border-zinc-800 bg-zinc-900 p-5">
            <div className="flex items-start justify-between gap-4">
                <div>
                    <p className="text-sm text-zinc-400">{title}</p>
                    <p className="mt-1 text-3xl font-black">{money(balance)}</p>
                    <p className="text-xs text-zinc-500">Amount due</p>
                </div>
                <span className={`rounded-full px-3 py-1 text-xs font-black ${statusClass}`}>{status}</span>
            </div>
            <div className="mt-5 grid grid-cols-3 gap-2 text-center text-sm">
                <div className="rounded-xl bg-zinc-950 p-3">
                    <p className="text-zinc-500">Assessed</p>
                    <p className="mt-1 font-bold">{money(assessed)}</p>
                </div>
                <div className="rounded-xl bg-zinc-950 p-3">
                    <p className="text-zinc-500">Verified</p>
                    <p className="mt-1 font-bold text-emerald-400">{money(paid)}</p>
                </div>
                <div className="rounded-xl bg-zinc-950 p-3">
                    <p className="text-zinc-500">Pending</p>
                    <p className="mt-1 font-bold text-yellow-400">{money(pending)}</p>
                </div>
            </div>

            {blocked ? (
                <p className="mt-4 rounded-xl border border-yellow-700/40 bg-yellow-950/20 p-3 text-sm text-yellow-300">A payment is awaiting commissioner verification. Please wait before submitting another payment for this balance.</p>
            ) : !paidInFull ? (
                <>
                    <div className="mt-5">
                        <label htmlFor={`payment-amount-${type}`} className="text-sm font-bold">Payment amount ($)</label>
                        <input
                            id={`payment-amount-${type}`}
                            type="number"
                            inputMode="decimal"
                            min="0.01"
                            max={balance.toFixed(2)}
                            step="0.01"
                            value={amount}
                            disabled={disabled}
                            onChange={(e) => onAmountChange(type, e.target.value)}
                            className="mt-2 w-full rounded-xl border border-zinc-700 bg-zinc-950 px-4 py-3 font-bold text-white disabled:opacity-50"
                        />
                        <p className="mt-2 text-xs text-zinc-400">Pay the full balance or enter a smaller amount, up to {money(balance)}.</p>
                        {!amountValid && <p className="mt-1 text-xs text-red-400">Enter an amount greater than $0 and no more than the balance, with up to two decimal places.</p>}
                    </div>
                    <p className="mt-5 text-sm font-bold">Choose payment method</p>
                    <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
                        {methods.map((method) => (
                            <button
                                key={method.id}
                                type="button"
                                disabled={disabled || !amountValid}
                                onClick={() => onSelect(type, method.id)}
                                className={`rounded-xl border px-4 py-3 font-bold disabled:opacity-50 ${selection?.type === type && selection.method === method.id ? "border-emerald-500 bg-emerald-500/10 text-emerald-400" : "border-zinc-700 bg-zinc-950"}`}
                            >
                                {method.label}
                            </button>
                        ))}
                    </div>
                </>
            ) : null}
        </section>
    );
}
