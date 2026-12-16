"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { supabase } from "@/lib/supabase";
import AppHeader from "@/components/AppHeader";
import Link from "next/link";

type MyPick = {
    id: number;
    pick_status: string;
    picked_at: string;
    selections: {
        display_name: string;
        games: {
            away_team: string;
            home_team: string;
            game_time: string | null;
            league: string;
        } | null;
    } | null;
};

type BoardResult = {
    participant_id: number;
    pick_result: string | null;
};

export default function MyPickPage() {
    const router = useRouter();

    const [pick, setPick] = useState<MyPick | null>(null);
    const [participantName, setParticipantName] = useState("");
    const [weekNumber, setWeekNumber] = useState<number | null>(null);
    const [seasonYear, setSeasonYear] = useState<number | null>(null);
    const [weekStatus, setWeekStatus] = useState<string | null>(null);
    const [pickResult, setPickResult] = useState<string | null>(null);
    const [resultUnavailable, setResultUnavailable] = useState(false);
    const loadingRef = useRef(false);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");

    const loadMyPick = useCallback(async (quiet = false) => {
        if (loadingRef.current) return;
        loadingRef.current = true;
        if (!quiet) {
            setLoading(true);
            setError("");
        }

        try {
            const { data: { user }, error: userError } = await supabase.auth.getUser();

            if (userError || !user) {
                router.replace("/login");
                return;
            }

            const { data: participant, error: participantError } =
                await supabase
                    .from("participants")
                    .select("id, name")
                    .eq("auth_user_id", user.id)
                    .single();

            if (participantError || !participant) {
                throw new Error("Participant account not found.");
            }

            setParticipantName(participant.name);

            const { data: season, error: seasonError } = await supabase
                .from("seasons")
                .select("id, season_year")
                .eq("status", "active")
                .maybeSingle();

            if (seasonError) throw new Error(seasonError.message);

            const clearPick = () => {
                setWeekNumber(null);
                setWeekStatus(null);
                setPick(null);
                setPickResult(null);
                setResultUnavailable(false);
            };

            if (!season) {
                setSeasonYear(null);
                clearPick();
                setError("");
                return;
            }

            const { data: week, error: weekError } = await supabase
                .from("weeks")
                .select("id, week_number, status")
                .eq("season_id", season.id)
                .eq("is_active", true)
                .maybeSingle();

            if (weekError) throw new Error(weekError.message);

            if (!week) {
                setSeasonYear(season.season_year);
                clearPick();
                setError("");
                return;
            }

            const { data: pickData, error: pickError } = await supabase
                .from("picks")
                .select(`
                    id,
                    pick_status,
                    picked_at,
                    selections (
                        display_name,
                        games (
                            away_team,
                            home_team,
                            game_time,
                            league
                        )
                    )
                `)
                .eq("week_id", week.id)
                .eq("participant_id", participant.id)
                .maybeSingle();

            if (pickError) throw new Error(pickError.message);

            let result: string | null = null;
            let unavailable = false;

            // Reuse the existing protected board RPC for the user's own grade.
            if (pickData) {
                const { data: boardData, error: resultError } = await supabase
                    .rpc("get_week_board", { p_week_id: week.id });

                if (resultError) {
                    unavailable = true;
                } else {
                    const row = ((boardData ?? []) as BoardResult[])
                        .find(item => Number(item.participant_id) === Number(participant.id));
                    result = row?.pick_result ?? null;
                    unavailable = !row;
                }
            }

            setSeasonYear(season.season_year);
            setWeekNumber(week.week_number);
            setWeekStatus(week.status);
            setPick((pickData as unknown as MyPick | null) ?? null);
            setPickResult(result);
            setResultUnavailable(unavailable);
            setError("");
        } catch (err) {
            if (!quiet) {
                setSeasonYear(null);
                setWeekNumber(null);
                setWeekStatus(null);
                setPick(null);
                setPickResult(null);
                setResultUnavailable(false);
            }

            setError(err instanceof Error ? err.message : "Unable to load your pick.");
        } finally {
            loadingRef.current = false;
            setLoading(false);
        }
    }, [router]);

    useEffect(() => {
        void loadMyPick();
        const timer = setInterval(() => {
            if (document.visibilityState === "visible") void loadMyPick(true);
        }, 30000);
        const refreshOnFocus = () => { void loadMyPick(true); };
        window.addEventListener("focus", refreshOnFocus);
        return () => {
            clearInterval(timer);
            window.removeEventListener("focus", refreshOnFocus);
        };
    }, [loadMyPick]);

    const settledResult = pickResult === "win" || pickResult === "loss" || pickResult === "push"
        ? pickResult : null;
    const selection = pick?.selections;
    const game = selection?.games;

    return (
        <main className="min-h-screen bg-zinc-950 text-white">
            <AppHeader />

            <div className="mx-auto max-w-xl px-4 py-6 pb-24">
                <p className="text-xs font-bold uppercase tracking-[0.2em] text-emerald-400">
                    {seasonYear !== null ? `${seasonYear} Season` : "Pickem"}
                    {weekNumber !== null ? ` · Week ${weekNumber}` : ""}
                </p>

                <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
                    <h1 className="text-3xl font-bold">My Pick</h1>
                    <button type="button" disabled={loading} onClick={() => void loadMyPick(true)}
                        className="rounded-xl border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs font-bold text-zinc-300 disabled:opacity-40">
                        Refresh
                    </button>
                </div>

                <p className="mt-1 text-sm text-zinc-500">
                    {participantName}
                </p>

                {loading && (
                    <p className="mt-6 text-zinc-400">
                        Loading your pick...
                    </p>
                )}

                {error && (
                    <div className="mt-6 rounded-2xl border border-red-500/30 bg-red-500/10 p-4 text-red-300">
                        {error}
                    </div>
                )}

                {!loading && !error && weekNumber === null && (
                    <div className="mt-6 rounded-3xl border border-zinc-800 bg-zinc-900 p-5">
                        <p className="font-bold">{seasonYear === null ? "No active season" : "No active week"}</p>
                        <p className="mt-2 text-sm text-zinc-400">
                            Your next pick will appear here when a new competition week opens.
                        </p>
                        <Link href="/standings" className="mt-4 inline-block text-sm font-bold text-emerald-400">
                            View season standings
                        </Link>
                    </div>
                )}

                {!loading && !error && weekNumber !== null && !pick && (
                    <div className="mt-6 rounded-3xl border border-zinc-800 bg-zinc-900 p-5">
                        <p className="font-bold">
                            No pick locked yet.
                        </p>

                        <p className="mt-2 text-sm text-zinc-500">
                            {weekStatus === "complete"
                                ? "This week has ended without a recorded pick for your account."
                                : `Your Week ${weekNumber} selection will appear here after you make your pick.`}
                        </p>
                    </div>
                )}

                {!loading && pick && weekNumber !== null && (
                    <div className="mt-6 rounded-3xl border border-emerald-500/30 bg-zinc-900 p-5">
                        <div className="flex items-center justify-between gap-3">
                            <span className="rounded-full bg-zinc-800 px-2 py-1 text-xs font-bold text-emerald-400">
                                {game?.league ?? "Football"}
                            </span>

                            <span className="text-xs font-bold uppercase text-zinc-500">
                                {pick.pick_status}
                            </span>
                        </div>

                        <h2 className="mt-4 text-xl font-bold">
                            {selection?.display_name ?? "Selection unavailable"}
                        </h2>

                        {game && (
                            <p className="mt-2 text-sm text-zinc-400">
                                {game.away_team} @ {game.home_team}
                            </p>
                        )}

                        {game?.game_time && (
                            <p className="mt-2 text-sm text-zinc-500">
                                {new Date(game.game_time).toLocaleString("en-US", {
                                    weekday: "short",
                                    month: "short",
                                    day: "numeric",
                                    hour: "numeric",
                                    minute: "2-digit",
                                    timeZone: "America/Chicago",
                                    timeZoneName: "short",
                                })}
                            </p>
                        )}

                        <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-zinc-800 pt-4">
                            <div>
                                <p className="text-xs font-bold uppercase tracking-[0.2em] text-zinc-500">Pick result</p>
                                <p className="mt-1 text-sm text-zinc-400">
                                    {settledResult === "push" ? "Push counts as a loss under competition rules."
                                        : settledResult ? "Result recorded."
                                        : resultUnavailable ? "Unable to refresh result."
                                        : "Awaiting grading."}
                                </p>
                            </div>
                            <span className={`rounded-xl border px-3 py-2 text-sm font-bold uppercase ${settledResult === "win"
                                ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-400"
                                : settledResult === "loss" ? "border-red-500/30 bg-red-500/10 text-red-400"
                                : settledResult === "push" ? "border-yellow-500/30 bg-yellow-500/10 text-yellow-400"
                                : "border-zinc-700 bg-zinc-800 text-zinc-400"}`}>
                                {settledResult ?? (resultUnavailable ? "Unavailable" : "Pending")}
                            </span>
                        </div>
                    </div>
                )}
            </div>
            <nav className="fixed bottom-0 left-0 right-0 border-t border-zinc-800 bg-zinc-950/95 backdrop-blur">
                <div className="mx-auto grid max-w-xl grid-cols-4">
                    <Link
                        href="/"
                        className="px-3 py-4 text-center text-xs font-bold text-zinc-400"
                    >
                        Draft
                    </Link>

                    <Link
                        href="/board"
                        className="px-3 py-4 text-center text-xs font-bold text-zinc-400"
                    >
                        Board
                    </Link>

                    <Link
                        href="/standings"
                        className="px-3 py-4 text-center text-xs font-bold text-zinc-400"
                    >
                        Standings
                    </Link>

                    <Link
                        href="/my-pick"
                        className="border-t-2 border-emerald-500 px-3 py-4 text-center text-xs font-bold text-emerald-400"
                    >
                        My Pick
                    </Link>
                </div>
            </nav>
        </main>
    );
}
