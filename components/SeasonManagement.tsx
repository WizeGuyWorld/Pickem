"use client";

import { useEffect, useRef, useState } from "react";
import { supabase } from "@/lib/supabase";

type Season = {
    id: number;
    season_year: number;
    name: string;
    status: "upcoming" | "active" | "completed";
    participation_fee: number;
    penalty_pool_percentage: number;
};
type Member = { season_id: number; participant_id: number; draft_position: number | null; active: boolean };
type Person = { id: number; name: string };
type SeasonWeek = { id: number; season_id: number; status: string };
type SeasonManagementProps = {
    disabled?: boolean;
    onSeasonChanged?: (message: string) => Promise<void> | void;
    onLifecycleBusyChange?: (busy: boolean) => void;
};

function sortedActiveRoster(rows: Member[]): Member[] {
    return rows.filter((row) => row.active)
        .sort((a, b) => (a.draft_position ?? 0) - (b.draft_position ?? 0) || a.participant_id - b.participant_id);
}

function hasValidDraftOrder(rows: Member[]): boolean {
    const activeRows = sortedActiveRoster(rows);
    return activeRows.length > 0 &&
        activeRows.every((row, index) => row.draft_position === index + 1);
}

function ordersMatch(a: number[], b: number[]): boolean {
    return a.length === b.length && a.every((id, i) => id === b[i]);
}
const button = "rounded-xl border border-zinc-700 bg-zinc-800 px-3 py-2 text-sm font-bold text-white disabled:opacity-40";
const field = "w-full rounded-xl border border-zinc-700 bg-zinc-950 p-3 text-white";
const money = (n: number) => Number(n).toLocaleString("en-US", { style: "currency", currency: "USD" });

export default function SeasonManagement({
    disabled = false,
    onSeasonChanged,
    onLifecycleBusyChange,
}: SeasonManagementProps) {
    const [seasons, setSeasons] = useState<Season[]>([]);
    const [members, setMembers] = useState<Member[]>([]);
    const [weeks, setWeeks] = useState<SeasonWeek[]>([]);
    const [activeClocks, setActiveClocks] = useState(0);
    const [dataReady, setDataReady] = useState(false);
    const actionInFlight = useRef(false);
    const [people, setPeople] = useState<Person[]>([]);
    const [selected, setSelected] = useState<number | null>(null);
    const [source, setSource] = useState("");
    const [order, setOrder] = useState<number[]>([]);
    const [addId, setAddId] = useState("");
    const [name, setName] = useState("");
    const [fee, setFee] = useState("150");
    const [pct, setPct] = useState("75");
    const [year, setYear] = useState("");
    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [message, setMessage] = useState("");

    const target = seasons.find(s => s.id === selected && s.status === "upcoming");
    const active = seasons.find(s => s.status === "active");
    const completed = seasons.filter(s => s.status === "completed")
        .sort((a, b) => b.season_year - a.season_year);
    const activeWeeks = weeks.filter(w => w.season_id === active?.id);
    const incompleteWeeks = activeWeeks.filter(w => w.status !== "complete").length;
    const controlsDisabled = disabled || busy || !dataReady;
    const roster = members.filter(m => m.season_id === selected);
    const sources = seasons.filter(s => s.id !== selected && s.status !== "upcoming");
    const available = people.filter(p => !roster.some(m => m.participant_id === p.id && m.active));
    const displayName = (id: number) => people.find(p => p.id === id)?.name ?? `Participant ${id}`;

    function selectSeason(s: Season | undefined, rows: Member[], all: Season[]) {
        setSelected(s?.id ?? null);
        setName(s?.name ?? "");
        setFee(String(s?.participation_fee ?? 150));
        setPct(String(s?.penalty_pool_percentage ?? 75));
        setOrder(sortedActiveRoster(rows.filter(m => m.season_id === s?.id))
            .map(m => m.participant_id));
        setSource(String(all.filter(x => x.id !== s?.id && x.status !== "upcoming").sort((a,b) => b.season_year-a.season_year)[0]?.id ?? ""));
        setAddId("");
    }

    async function load(preferred?: number | null) {
        setDataReady(false);

        const [s, m, p, w] = await Promise.all([
            supabase.from("seasons").select("id,season_year,name,status,participation_fee,penalty_pool_percentage").order("season_year"),
            supabase.from("season_participants").select("season_id,participant_id,draft_position,active"),
            supabase.from("participants").select("id,name").order("name"),
            supabase.from("weeks").select("id,season_id,status"),
        ]);
        if (s.error || m.error || p.error || w.error) {
            throw new Error(s.error?.message ?? m.error?.message ?? p.error?.message ?? w.error?.message);
        }

        const all = (s.data ?? []) as Season[];
        const rows = (m.data ?? []) as Member[];
        const allWeeks = (w.data ?? []) as SeasonWeek[];

        const currentSeason = all.find(x => x.status === "active");
        const liveWeekIds = allWeeks.filter(x => x.season_id === currentSeason?.id)
            .map(x => x.id);

        let clocks = 0;
        if (liveWeekIds.length > 0) {
            const { count, error: clockError } = await supabase
                .from("draft_turns")
                .select("id", { count: "exact", head: true })
                .in("week_id", liveWeekIds)
                .eq("status", "on_clock");

            if (clockError) throw new Error(clockError.message);
            clocks = count ?? 0;
        }

        setSeasons(all);
        setMembers(rows);
        setPeople((p.data ?? []) as Person[]);
        setWeeks(allWeeks);
        setActiveClocks(clocks);
        selectSeason(all.find(x => x.id === preferred && x.status === "upcoming") ?? all.find(x => x.status === "upcoming"), rows, all);
        setYear(String(Math.max(2026, ...all.map(x => x.season_year)) + 1));
        setDataReady(true);
    }

    useEffect(() => {
        load().catch(e => setError(e instanceof Error ? e.message : String(e))).finally(() => setLoading(false));
    }, []);

    async function run(
        action: string,
        args: Record<string, unknown>,
        success: string,
        newSeason = false,
        lifecycleChange = false
    ) {
        if (controlsDisabled || actionInFlight.current) return;
        actionInFlight.current = true;
        if (lifecycleChange) onLifecycleBusyChange?.(true);
        setBusy(true);
        setError("");
        setMessage("");

        let committed = false;
        try {
            const { data, error: rpcError } = await supabase.rpc(action, args);

            if (rpcError) throw new Error(rpcError.message);
            committed = true;
            setMessage(success);

            // Reload the parent after a committed transition so no old
            // season's week, odds, pick, or payment state remains active.
            if (lifecycleChange && onSeasonChanged) {
                await onSeasonChanged(success);
                return;
            }

            await load(newSeason ? Number(data) : selected);
        } catch (e) {
            setError(committed
                ? "The change was saved, but refreshing failed. Reload before trying again."
                : e instanceof Error ? e.message : String(e));
            if (committed) setDataReady(false);
        } finally {
            actionInFlight.current = false;
            if (lifecycleChange) onLifecycleBusyChange?.(false);
            setBusy(false);
        }
    }

    async function reloadSeasonData() {
        if (busy || disabled || actionInFlight.current) return;
        actionInFlight.current = true;
        setBusy(true);
        setError("");
        try {
            await load(selected);
        } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
        } finally {
            actionInFlight.current = false;
            setBusy(false);
        }
    }

    function move(i: number, direction: number) {
        if (controlsDisabled) return;
        const j = i + direction;
        if (j < 0 || j >= order.length) return;
        const next = [...order];
        [next[i], next[j]] = [next[j], next[i]];
        setOrder(next);
    }
    const validSettings = name.trim() !== "" && fee.trim() !== "" && pct.trim() !== "" && Number.isFinite(Number(fee)) && Number(fee) >= 0 && Number.isFinite(Number(pct)) && Number(pct) >= 0 && Number(pct) <= 100;

    const savedOrder = sortedActiveRoster(roster).map(m => m.participant_id);
    const orderDirty = !ordersMatch(order, savedOrder);
    const settingsDirty = !!target && (
        !validSettings || name.trim() !== target.name ||
        Number(fee) !== Number(target.participation_fee) ||
        Number(pct) !== Number(target.penalty_pool_percentage)
    );
    const canFinalize = !controlsDisabled && !!active &&
        activeWeeks.length > 0 && incompleteWeeks === 0 && activeClocks === 0;

    const activateBlockReason = !target ? "Choose an upcoming season." :
        active ? `Finalize ${active.season_year} before activating another season.` :
        savedOrder.length === 0 ? "Add participants or copy a previous roster." :
        orderDirty || !hasValidDraftOrder(roster) ? "Save a complete draft order first." :
        settingsDirty ? "Save the season settings first." :
        weeks.some(w => w.season_id === target.id) ? "This upcoming season already has weeks. Review before activating." :
        completed.some(s => s.season_year >= target.season_year) ? "Choose a season after the last completed year." :
        null;

    const canActivate = !controlsDisabled && !!target && activateBlockReason === null;

    function finalizeSeason() {
        if (!active || !canFinalize) return;

        const phrase = `FINALIZE ${active.season_year}`;
        const confirmed = window.prompt(
            `Finalize ${active.name}? This closes competition editing for this season and preserves its standings, payments and historical records. Outstanding payments can still be managed.\n\nType ${phrase} to confirm.`
        );
        if (confirmed?.trim() !== phrase) return;

        void run("admin_finalize_season", { p_season_id: active.id },
            `${active.name} finalized. You are now in the offseason.`, false, true);
    }

    function activateSeason() {
        if (!target || !canActivate) return;

        const phrase = `ACTIVATE ${target.season_year}`;
        const confirmed = window.prompt(
            `Activate ${target.name} with ${savedOrder.length} participants? This creates Week 1 in setup mode with fresh standings and payment balances. The draft clock will not begin until you start the draft.\n\nType ${phrase} to confirm.`
        );
        if (confirmed?.trim() !== phrase) return;

        void run("admin_activate_season", { p_season_id: target.id },
            `${target.name} activated. Week 1 is ready for setup.`, false, true);
    }

    return (
        <section className="mb-5 space-y-4 rounded-3xl border border-zinc-800 bg-zinc-900 p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-xl font-black">Season Management</h2>
                <button type="button" className={button} disabled={busy || loading || disabled}
                    onClick={() => void reloadSeasonData()}>Refresh</button>
            </div>
            {loading && <p className="text-zinc-400">Loading seasons...</p>}
            {error && <p role="alert" className="text-red-400">{error}</p>}
            {message && <p role="status" className="text-emerald-400">{message}</p>}
            {!loading && <>
                <div className="rounded-2xl bg-zinc-950 p-4">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                            <p className="text-xs text-zinc-400">Current season</p>
                            <h3 className="text-lg font-bold">{active?.name ?? "Offseason - no active season"}</h3>
                        </div>
                        <span className={`rounded-full px-3 py-1 text-xs font-bold ${active
                            ? "bg-emerald-500/10 text-emerald-400" : "bg-zinc-800 text-zinc-300"}`}>
                            {active ? "ACTIVE" : "OFFSEASON"}
                        </span>
                    </div>
                    {active ? <>
                        <p className="mt-2 text-sm text-zinc-400">
                            {members.filter(m => m.season_id === active.id && m.active).length} active participants
                            {" · "}{activeWeeks.length - incompleteWeeks} of {activeWeeks.length} weeks complete
                        </p>
                        <button type="button" disabled={!canFinalize} onClick={finalizeSeason}
                            className="mt-3 w-full rounded-xl bg-red-700 p-3 font-bold text-white disabled:cursor-not-allowed disabled:opacity-40">
                            Finalize {active.season_year} Season
                        </button>
                        <p className="mt-2 text-xs text-zinc-400">
                            {activeWeeks.length === 0 ? "Season has no competition weeks."
                                : incompleteWeeks > 0 ? "Every week must be complete before finalizing."
                                : activeClocks > 0 ? "Finish all active draft clocks first."
                                : "The database will verify final results before closing this season."}
                        </p>
                    </> : <p className="mt-2 text-sm text-zinc-400">
                        Prepare and activate an upcoming season when you are ready.
                    </p>}
                </div>
                <label className="block text-sm font-bold">Upcoming season</label>
                <select className={field} disabled={controlsDisabled} value={selected ?? ""} onChange={e => selectSeason(seasons.find(s => s.id === Number(e.target.value)), members, seasons)}>
                    <option value="">Choose season</option>
                    {seasons.filter(s => s.status === "upcoming").map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
                {target && <div className="space-y-4 rounded-2xl bg-zinc-950 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <h3 className="font-bold">{target.name}</h3>
                        <span className="rounded-full bg-sky-500/10 px-3 py-1 text-xs font-bold text-sky-400">UPCOMING</span>
                    </div>
                    <p className="text-sm text-zinc-400">{roster.filter(m => m.active).length} registered | {money(target.participation_fee)} dues each</p>
                    <div className="space-y-2">
                        <label className="block text-sm">Copy roster from</label>
                        <select className={field} value={source} disabled={controlsDisabled || roster.length > 0} onChange={e => setSource(e.target.value)}>
                            <option value="">Choose source</option>
                            {sources.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                        </select>
                        <button type="button" className={button} disabled={controlsDisabled || !source || roster.length > 0} onClick={() => run("admin_copy_season_roster", { p_source_season_id: Number(source), p_target_season_id: target.id }, "Roster copied.")}>Copy Previous Season Roster</button>
                    </div>
                    <div className="space-y-2">
                        <h4 className="font-bold">Participants and draft order</h4>
                        {order.map((id,i) => <div key={id} className="flex flex-wrap items-center gap-2 rounded-xl border border-zinc-800 p-2">
                            <span className="mr-auto text-sm">{i+1}. {displayName(id)}</span>
                            <button type="button" aria-label={`Move ${displayName(id)} up`} className={button} disabled={controlsDisabled || i === 0} onClick={() => move(i,-1)}>Up</button>
                            <button type="button" aria-label={`Move ${displayName(id)} down`} className={button} disabled={controlsDisabled || i === order.length-1} onClick={() => move(i,1)}>Down</button>
                            <button type="button" className={button} disabled={controlsDisabled} onClick={() => {if (window.confirm(`Remove ${displayName(id)} from ${target.season_year}? Unsaved order changes will be discarded.`)) void run("admin_update_season_participant", {p_season_id:target.id,p_participant_id:id,p_draft_position:null,p_active:false}, "Participant removed from upcoming season.");}}>Remove</button>
                        </div>)}
                        <button type="button" className={button} disabled={controlsDisabled || !order.length} onClick={() => run("admin_update_season_draft_order", {p_season_id:target.id,p_participant_ids:order}, "Draft order saved.")}>Save Draft Order</button>
                        <select className={field} value={addId} disabled={controlsDisabled} onChange={e => setAddId(e.target.value)}><option value="">Choose existing participant</option>{available.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
                        <button type="button" className={button} disabled={controlsDisabled || !addId} onClick={() => run("admin_update_season_participant", {p_season_id:target.id,p_participant_id:Number(addId),p_draft_position:Math.max(0,...roster.filter(m=>m.active).map(m=>m.draft_position ?? 0))+1,p_active:true}, "Participant added.")}>Add Participant</button>
                        <p className="text-xs text-zinc-500">Save the draft order before adding or removing participants. New accounts must be created separately.</p>
                    </div>
                    <div className="space-y-2 border-t border-zinc-800 pt-4">
                        <h4 className="font-bold">Season settings</h4>
                        <label className="block text-sm">Season name<input className={field} value={name} disabled={controlsDisabled} onChange={e => setName(e.target.value)}/></label>
                        <label className="block text-sm">Participation fee ($)<input className={field} type="number" min="0" step="0.01" value={fee} disabled={controlsDisabled} onChange={e => setFee(e.target.value)}/></label>
                        <label className="block text-sm">Penalty contribution (%)<input className={field} type="number" min="0" max="100" step="0.01" value={pct} disabled={controlsDisabled} onChange={e => setPct(e.target.value)}/></label>
                        <button type="button" className={button} disabled={controlsDisabled || !validSettings} onClick={() => run("admin_update_season_settings", {p_season_id:target.id,p_name:name.trim(),p_participation_fee:Number(fee),p_penalty_pool_percentage:Number(pct)}, "Season settings saved.")}>Save Season Settings</button>
                    </div>
                    <button type="button" disabled={!canActivate} onClick={activateSeason}
                        className="w-full rounded-xl bg-emerald-500 p-3 font-bold text-black disabled:cursor-not-allowed disabled:opacity-40">
                        Activate {target.season_year} - Create Week 1
                    </button>
                    <p className="text-xs text-zinc-400">
                        {activateBlockReason ?? "Week 1 will be created in setup mode. Start the draft separately when ready."}
                    </p>
                </div>}
                <div className="space-y-2 rounded-2xl bg-zinc-950 p-4">
                    <label className="block text-sm font-bold">Create future season (year)</label>
                    <input className={field} type="number" min="2026" value={year} disabled={controlsDisabled} onChange={e => setYear(e.target.value)}/>
                    <button type="button" className={button} disabled={controlsDisabled || !Number.isInteger(Number(year)) || Number(year) < 2026 || seasons.some(s => s.season_year === Number(year))} onClick={() => run("admin_create_season", {p_season_year:Number(year),p_name:`${year} Football Season`,p_participation_fee:150,p_penalty_pool_percentage:75}, "Future season created.", true)}>Create Future Season</button>
                </div>
                {completed.length > 0 && (
                    <div className="space-y-2 rounded-2xl bg-zinc-950 p-4">
                        <h3 className="font-bold">Completed seasons</h3>
                        {completed.map(item => (
                            <div key={item.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-zinc-800 p-3">
                                <div>
                                    <p className="font-semibold">{item.name}</p>
                                    <p className="text-xs text-zinc-400">
                                        {weeks.filter(w => w.season_id === item.id).length} weeks preserved
                                    </p>
                                </div>
                                <span className="rounded-full bg-zinc-800 px-3 py-1 text-xs font-bold text-zinc-300">COMPLETED</span>
                            </div>
                        ))}
                    </div>
                )}
            </>}
        </section>
    );
}
