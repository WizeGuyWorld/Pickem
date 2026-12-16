"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { supabase } from "@/lib/supabase";
import AppHeader from "@/components/AppHeader";

type BoardRow = {
    participant_id: number;
    participant_name: string;
    turn_number: number;
    turn_status: string;
    selection_id: number | null;
    display_name: string | null;
    pick_result: string | null;
};

export default function BoardPage() {
    const [rows, setRows] = useState<BoardRow[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const [weekNumber, setWeekNumber] = useState<number | null>(null);
    const [seasonYear, setSeasonYear] = useState<number | null>(null);
    const [weekStatus, setWeekStatus] = useState<string | null>(null);
    const loadingRef = useRef(false);
    const router = useRouter();

    const loadBoard = useCallback(async (quiet = false) => {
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

            const { data: season, error: seasonError } = await supabase
                .from("seasons")
                .select("id, season_year")
                .eq("status", "active")
                .maybeSingle();

            if (seasonError) throw new Error(seasonError.message);

            if (!season) {
                setSeasonYear(null);
                setWeekNumber(null);
                setWeekStatus(null);
                setRows([]);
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
                setWeekNumber(null);
                setWeekStatus(null);
                setRows([]);
                setError("");
                return;
            }

            const { data: boardData, error: boardError } =
                await supabase.rpc("get_week_board", { p_week_id: week.id });

            if (boardError) throw new Error(boardError.message);

            setSeasonYear(season.season_year);
            setWeekNumber(week.week_number);
            setWeekStatus(week.status);
            setRows((boardData as BoardRow[]) ?? []);
            setError("");
        } catch (err) {
            console.error("LOAD BOARD ERROR:", err);
            if (!quiet) {
                setRows([]);
                setSeasonYear(null);
                setWeekNumber(null);
                setWeekStatus(null);
            }
            setError(err instanceof Error ? err.message : "Unable to load the draft board.");
        } finally {
            loadingRef.current = false;
            setLoading(false);
        }
    }, [router]);

    useEffect(() => {
        void loadBoard();
        // Refresh the database view without querying the external odds API.
        const timer = setInterval(() => {
            if (document.visibilityState === "visible") void loadBoard(true);
        }, 30000);
        const refreshOnFocus = () => { void loadBoard(true); };
        window.addEventListener("focus", refreshOnFocus);
        return () => {
            clearInterval(timer);
            window.removeEventListener("focus", refreshOnFocus);
        };
    }, [loadBoard]);

    function statusStyle(status: string) {
        if (status === "picked") {
            return "bg-emerald-500/10 text-emerald-400 border-emerald-500/20";
        }

        if (status === "on_clock") {
            return "bg-yellow-500/10 text-yellow-400 border-yellow-500/20";
        }

        if (status === "skipped") {
            return "bg-red-500/10 text-red-400 border-red-500/20";
        }

        return "bg-zinc-800 text-zinc-400 border-zinc-700";
    }

    function statusLabel(status: string) {
        if (status === "picked") return "PICKED";
        if (status === "on_clock") return "ON CLOCK";
        if (status === "skipped") return "SKIPPED";
        return "WAITING";
    }

    if (loading) {
        return (
            <main className="flex min-h-screen items-center justify-center bg-zinc-950 text-white">
                <p className="text-zinc-400">
                    Loading board...
                </p>
            </main>
        );
    }

    return (
        <main className="min-h-screen bg-zinc-950 pb-24 text-white">
            <div className="mx-auto max-w-md px-4 py-6">
                <AppHeader />

                <header className="mb-6">
                    <p className="text-sm font-semibold uppercase tracking-[0.25em] text-emerald-400">
                        {seasonYear !== null ? `${seasonYear} Season` : "Pickem"}
                        {weekNumber !== null ? ` · Week ${weekNumber}` : ""}
                    </p>

                    <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
                        <h1 className="text-3xl font-bold">Draft Board</h1>
                        <button type="button" onClick={() => void loadBoard(true)}
                            className="rounded-xl border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs font-bold text-zinc-300">
                            Refresh
                        </button>
                    </div>

                    <p className="mt-1 text-sm text-zinc-400">
                        {weekStatus === "complete" ? "Completed week · Pick results"
                            : weekStatus === "setup" ? "Upcoming draft order"
                            : weekStatus === "paused" ? "Draft paused"
                            : weekNumber === null ? "Season and week availability"
                            : "Live order and pick status"}
                    </p>
                </header>

                {error && (
                    <div className="mb-4 rounded-2xl border border-red-500/30 bg-red-500/10 p-4 text-red-300">
                        {error}
                    </div>
                )}

                {!error && weekNumber === null && (
                    <section className="rounded-3xl border border-zinc-800 bg-zinc-900 p-5">
                        <h2 className="font-bold">{seasonYear === null ? "No active season" : "No active week"}</h2>
                        <p className="mt-2 text-sm text-zinc-400">
                            The board will open when the commissioner starts the next competition week.
                        </p>
                        <Link href="/standings" className="mt-4 inline-block text-sm font-bold text-emerald-400">
                            View season standings
                        </Link>
                    </section>
                )}

                {!error && weekNumber !== null && rows.length === 0 && (
                    <p className="rounded-2xl border border-zinc-800 bg-zinc-900 p-4 text-sm text-zinc-400">
                        No draft order has been created yet.
                    </p>
                )}

                <section className="space-y-3">
                    {rows.map((row) => (
                        <div
                            key={row.participant_id}
                            className="rounded-2xl border border-zinc-800 bg-zinc-900 p-4"
                        >
                            <div className="flex items-center justify-between gap-3">
                                <div>
                                    <p className="text-xs text-zinc-500">
                                        Pick #{row.turn_number}
                                    </p>

                                    <p className="font-bold">
                                        {row.participant_name}
                                    </p>
                                </div>

                                <div className="text-right">
                                    <span
                                        className={`inline-block rounded-full border px-2 py-1 text-[10px] font-bold ${statusStyle(
                                            row.turn_status
                                        )}`}
                                    >
                                        {statusLabel(row.turn_status)}
                                    </span>

                                    {row.turn_status === "picked" && row.pick_result && (
                                        <p
                                            className={`mt-2 text-xs font-bold uppercase ${row.pick_result === "win"
                                                    ? "text-emerald-400"
                                                    : row.pick_result === "loss"
                                                        ? "text-red-400"
                                                        : "text-yellow-400"
                                                }`}
                                        >
                                            {row.pick_result}
                                        </p>
                                    )}
                                </div>
                            </div>

                            {row.display_name && (
                                <p className="mt-3 text-sm font-semibold text-emerald-400">
                                    {row.display_name}
                                </p>
                            )}
                        </div>
                    ))}
                </section>
            </div>

            <nav className="fixed bottom-0 left-0 right-0 border-t border-zinc-800 bg-zinc-950/95 backdrop-blur">
                <div className="mx-auto grid max-w-md grid-cols-4">
                    <Link
                        href="/"
                        className="py-4 text-center text-xs font-bold text-zinc-500"
                    >
                        Draft
                    </Link>

                    <Link
                        href="/board"
                        className="py-4 text-center text-xs font-bold text-emerald-400"
                    >
                        Board
                    </Link>

                    <Link
                        href="/standings"
                        className="py-4 text-center text-xs font-bold text-zinc-500"
                    >
                        Standings
                    </Link>

                    <Link
                        href="/my-pick"
                        className="py-4 text-center text-xs font-bold text-zinc-500"
                    >
                        My Pick
                    </Link>
                </div>
            </nav>
        </main>
    );
}
