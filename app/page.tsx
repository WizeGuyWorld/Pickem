"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { supabase } from "@/lib/supabase";
import AppHeader from "@/components/AppHeader";
import Link from "next/link";

type Selection = {
    id: number;
    display_name: string;
};

type Game = {
    id: number;
    league: string;
    away_team: string;
    home_team: string;
    selections: Selection[];
    game_time: string | null;
};

type Pick = {
    selection_id: number;
    taken_by: string | null;
};

type Turn = {
    participant_id: number;
    turn_number: number;
    status: string;
    expires_at: string | null;
    participants: {
        name: string;
    } | null;
};

type CurrentParticipant = {
  id: number;
  name: string;
};

function timestampMs(value: string | null | undefined): number | null {
    if (!value) return null;
    const result = Date.parse(value);
    return Number.isFinite(result) ? result : null;
}

function formatClock(milliseconds: number): string {
    const seconds = Math.max(0, Math.ceil(milliseconds / 1000));
    return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

function formatCountdown(milliseconds: number): string {
    const seconds = Math.max(0, Math.ceil(milliseconds / 1000));
    const days = Math.floor(seconds / 86400);
    const hours = Math.floor((seconds % 86400) / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const remainder = seconds % 60;

    return `${days > 0 ? `${days}d ` : ""}${String(hours).padStart(2, "0")}h ${String(minutes).padStart(2, "0")}m ${String(remainder).padStart(2, "0")}s`;
}

function isGameOpen(game: Game, now: number): boolean {
    const kickoff = timestampMs(game.game_time);
    return kickoff !== null && kickoff > now;
}

export default function Home() {
    const [games, setGames] = useState<Game[]>([]);
    const [picks, setPicks] = useState<Pick[]>([]);
    const [turns, setTurns] = useState<Turn[]>([]);
    const [loading, setLoading] = useState(true);
    const [filter, setFilter] = useState("All");
    const [error, setError] = useState("");
    const [submittingPick, setSubmittingPick] = useState(false);
    const processingExpiration = useRef<string | null>(null);
    const lastExpirationAttempt = useRef<{ key: string; at: number } | null>(null);
    const [currentParticipant, setCurrentParticipant] =
        useState<CurrentParticipant | null>(null);
    const [weekId, setWeekId] = useState<number | null>(null);
    const [weekNumber, setWeekNumber] = useState<number | null>(null);
    const [seasonYear, setSeasonYear] = useState<number | null>(null);
    const [weekStatus, setWeekStatus] = useState<string | null>(null);
    const [makeupDeadlineAt, setMakeupDeadlineAt] = useState<string | null>(null);
    const [now, setNow] = useState(Date.now());

    const loadDraft = useCallback(async () => {
        setLoading(true);
        setError("");

        try {
            const {
                data: { user },
                error: userError,
            } = await supabase.auth.getUser();

            if (userError || !user) {
                window.location.href = "/login";
                return;
            }

            const { data: participantData, error: participantError } =
                await supabase
                    .from("participants")
                    .select("id, name")
                    .eq("auth_user_id", user.id)
                    .single();

            if (participantError || !participantData) {
                throw new Error(
                    "Your login is not linked to a participant."
                );
            }

            setCurrentParticipant(
                participantData as CurrentParticipant
            );

            const clearWeek = () => {
                setWeekId(null);
                setWeekNumber(null);
                setWeekStatus(null);
                setMakeupDeadlineAt(null);
                setGames([]);
                setPicks([]);
                setTurns([]);
            };

            const { data: season, error: seasonError } = await supabase
                .from("seasons")
                .select("id, season_year")
                .eq("status", "active")
                .maybeSingle();

            if (seasonError) {
                throw new Error(`Season error: ${seasonError.message}`);
            }

            setSeasonYear(season?.season_year ?? null);

            if (!season) {
                clearWeek();
                return;
            }

            const { data: week, error: weekError } = await supabase
                .from("weeks")
                .select("id, week_number, status, makeup_deadline_at")
                .eq("season_id", season.id)
                .eq("is_active", true)
                .maybeSingle();

            if (weekError) {
                throw new Error(`Week error: ${weekError.message}`);
            }

            if (!week) {
                clearWeek();
                return;
            }

            setWeekId(week.id);
            setWeekNumber(week.week_number);
            setWeekStatus(week.status);
            setMakeupDeadlineAt(week.makeup_deadline_at);

            const { data: gamesData, error: gamesError } = await supabase
                .from("games")
                .select(`
    id,
    week_id,
    league,
    away_team,
    home_team,
    game_time,
    selections (
      id,
      selection_type,
      team,
      line,
      display_name
    )
  `)
                .eq("week_id", week.id)
                .order("game_time", { ascending: true });

            if (gamesError) {
                throw new Error(`Games error: ${gamesError.message}`);
            }

            const { data: picksData, error: picksError } = await supabase.rpc(
                "get_week_taken_selections",
                {
                    p_week_id: week.id,
                }
            );

            if (picksError) {
                throw new Error(`Picks error: ${picksError.message}`);
            }

            const { data: turnsData, error: turnsError } = await supabase
                .from("draft_turns")
                .select(`
          participant_id,  
          turn_number,
          status,
          expires_at,
          participants (
            name
          )
        `)
                .eq("week_id", week.id)
                .order("turn_number");

            if (turnsError) {
                throw new Error(`Turns error: ${turnsError.message}`);
            }

            setGames((gamesData as Game[]) ?? []);
            setPicks((picksData as Pick[]) ?? []);
            setTurns((turnsData as unknown as Turn[]) ?? []);
        } catch (err) {
            console.error("LOAD DRAFT ERROR:", err);
            setWeekStatus(null);
            setWeekId(null);
            setWeekNumber(null);
            setSeasonYear(null);
            setMakeupDeadlineAt(null);
            setGames([]);
            setPicks([]);
            setTurns([]);

            setError(
                err instanceof Error
                    ? err.message
                    : "Unknown error loading draft."
            );
        } finally {
            setNow(Date.now());
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        void loadDraft();
    }, [loadDraft]);

    useEffect(() => {
        const interval = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(interval);
    }, []);

    const onClock = turns.find(
        (turn) => turn.status === "on_clock"
    );

    const myTurn = currentParticipant
        ? turns.find(
            (turn) =>
                turn.participant_id === currentParticipant.id
        )
        : undefined;

    const isDrafting = weekId !== null && weekStatus === "drafting";
    const deadlineMs = timestampMs(makeupDeadlineAt);
    const myExpiryMs = timestampMs(myTurn?.expires_at);
    const clockExpiryMs = timestampMs(onClock?.expires_at);
    const timeRemaining = clockExpiryMs === null ? "00:00" : formatClock(clockExpiryMs - now);

    const makeupWindowOpen =
        isDrafting && deadlineMs !== null && now < deadlineMs;

    const canMakeNormalPick =
        isDrafting && myTurn?.status === "on_clock" &&
        myExpiryMs !== null && now < myExpiryMs;

    const canMakeMakeupPick =
        makeupWindowOpen && myTurn?.status === "skipped";

    const canMakePick = canMakeNormalPick || canMakeMakeupPick;
    const makeupClosed = weekStatus === "complete" ||
        (deadlineMs !== null && now >= deadlineMs);
    const deadlineLabel = deadlineMs === null ? null :
        new Intl.DateTimeFormat("en-US", {
            timeZone: "America/Chicago",
            weekday: "long",
            month: "short",
            day: "numeric",
            hour: "numeric",
            minute: "2-digit",
            timeZoneName: "short",
        }).format(new Date(deadlineMs));

    const clockKey = onClock && weekId !== null
        ? `${weekId}:${onClock.participant_id}:${onClock.expires_at}`
        : null;

    useEffect(() => {
        if (!isDrafting || weekId === null || clockExpiryMs === null ||
            now < clockExpiryMs || clockKey === null ||
            processingExpiration.current !== null) {
            return;
        }

        const previousAttempt = lastExpirationAttempt.current;
        if (previousAttempt?.key === clockKey && now - previousAttempt.at < 10000) {
            return;
        }

        processingExpiration.current = clockKey;
        lastExpirationAttempt.current = { key: clockKey, at: now };

        async function expireTurn() {
            try {
                const { error: timeoutError } = await supabase.rpc(
                    "process_expired_turn",
                    { p_week_id: weekId }
                );

                if (timeoutError) {
                    throw new Error(timeoutError.message);
                }

                await loadDraft();
            } catch (err) {
                console.error("TIMEOUT ERROR:", err);
                setError(`Timeout error: ${err instanceof Error ? err.message : "Unable to process expired turn."}`);
            } finally {
                processingExpiration.current = null;
            }
        }

        void expireTurn();
    }, [isDrafting, weekId, clockExpiryMs, clockKey, now, loadDraft]);

    const nextTurn = turns.find(
        (turn) =>
            turn.status === "waiting" &&
            turn.turn_number >
            (onClock?.turn_number ?? 0)
    );

    const completedCount = turns.filter(
        (turn) => turn.status === "picked"
    ).length;

    const filteredGames = useMemo(() => {
        if (filter === "NFL") {
            return games.filter(
                (game) => game.league === "NFL"
            );
        }

        if (filter === "College") {
            return games.filter(
                (game) => game.league === "COLLEGE"
            );
        }

        if (filter === "Available") {
            return games.filter((game) => {
                if (!isGameOpen(game, now)) {
                    return false;
                }

                return game.selections.some(
                    (selection) =>
                        !picks.some(
                            (pick) =>
                                pick.selection_id === selection.id
                        )
                );
            });
        }

        return games;
    }, [games, picks, filter, now]);

    function getTakenBy(selectionId: number) {
        const pick = picks.find(
            (pick) => pick.selection_id === selectionId
        );

        if (!pick) {
            return null;
        }

        return pick.taken_by ?? "Taken";
    }

    if (loading) {
        return (
            <main className="flex min-h-screen items-center justify-center bg-zinc-950 text-white">
                <p className="text-zinc-400">
                    Loading draft...
                </p>
            </main>
        );
    }

    const gamesByDay = filteredGames.reduce<Record<string, Game[]>>(
        (groups, game) => {
            const key = game.game_time
                ? new Date(game.game_time).toLocaleDateString([], {
                    weekday: "long",
                    month: "short",
                    day: "numeric",
                    timeZone: "America/Chicago",
                })
                : "Time TBD";

            if (!groups[key]) {
                groups[key] = [];
            }

            groups[key].push(game);
            return groups;
        },
        {}
    );

    return (
        <main className="min-h-screen bg-zinc-950 pb-24 text-white">
            <div className="mx-auto max-w-7xl px-4 py-6">
                <AppHeader />
                <header className="mb-6">
                    <p className="text-sm font-semibold uppercase tracking-[0.25em] text-emerald-400">
                        {seasonYear !== null ? `${seasonYear} Season` : "Pickem"}
                        {weekNumber !== null ? ` · Week ${weekNumber}` : ""}
                    </p>

                    <div className="mt-2 flex items-end justify-between">
                        <div>
                            <h1 className="text-3xl font-bold">
                                Pick Draft
                            </h1>

                            <p className="mt-1 text-sm text-zinc-400">
                                {weekId !== null
                                    ? `${completedCount} of ${turns.length} picks complete`
                                    : "Waiting for the next competition week"}
                            </p>
                        </div>

                        <div className={`rounded-full border px-3 py-1 text-sm font-semibold ${isDrafting
                            ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-400"
                            : "border-zinc-700 bg-zinc-900 text-zinc-400"}`}>
                            {isDrafting ? "LIVE" : weekStatus === "complete" ? "COMPLETE"
                                : weekStatus === "paused" ? "PAUSED"
                                : weekStatus === "setup" ? "SETUP"
                                    : error && weekId === null ? "UNAVAILABLE"
                                    : seasonYear !== null ? "WAITING" : "OFFSEASON"}
                        </div>
                    </div>
                </header>

                {error && (
                    <div className="mb-5 rounded-2xl border border-red-500/30 bg-red-500/10 p-4 text-sm text-red-300">
                        {error}
                    </div>
                )}

                {weekId === null && !error && (
                    <section className="mb-6 rounded-3xl border border-zinc-800 bg-zinc-900 p-5">
                        <h2 className="text-lg font-bold">
                            {seasonYear === null ? "No active season" : "No active week"}
                        </h2>
                        <p className="mt-2 text-sm text-zinc-400">
                            The commissioner will open the next draft when it is ready.
                        </p>
                    </section>
                )}

                {weekId !== null && (
                    <section className="mb-6 rounded-3xl border border-emerald-500/20 bg-zinc-900 p-5 shadow-2xl">
                        <p className="text-xs font-bold uppercase tracking-[0.2em] text-zinc-500">
                            On the clock
                        </p>

                        {onClock && isDrafting ? (
                            <>
                                <div className="mt-3 flex items-center justify-between">
                                    <div>
                                        <h2 className="text-2xl font-bold">
                                            {onClock.participants?.name}
                                        </h2>

                                        <p className="text-sm text-zinc-400">
                                            Pick #{onClock.turn_number}
                                        </p>
                                    </div>

                                    <div className="text-right">
                                        <p
                                            className={`font-mono text-3xl font-bold ${timeRemaining === "00:00"
                                                    ? "text-red-500"
                                                    : "text-emerald-400"
                                                }`}
                                        >
                                            {timeRemaining}
                                        </p>

                                        <p className="text-xs text-zinc-500">
                                            remaining
                                        </p>
                                    </div>
                                </div>

                                <div className="mt-4 border-t border-zinc-800 pt-4">
                                    <p className="text-xs uppercase tracking-wider text-zinc-500">
                                        Up next
                                    </p>

                                    <p className="mt-1 font-semibold">
                                        {nextTurn?.participants?.name ??
                                            "No one"}
                                    </p>
                                </div>
                            </>
                        ) : (
                            <p className="mt-3 text-zinc-400">
                                {weekStatus === "complete"
                                    ? "This draft is complete."
                                    : weekStatus === "setup"
                                        ? "The draft has not started."
                                        : weekStatus === "paused"
                                            ? "The draft is paused."
                                            : "No participant is currently on the clock."}
                            </p>
                        )}
                    </section>
                )}

                {weekId !== null && (
                    <section className={`mb-5 rounded-3xl border bg-zinc-900 p-5 ${makeupClosed
                        ? "border-red-500/30"
                        : makeupWindowOpen
                            ? "border-emerald-500/30"
                            : "border-zinc-800"}`}>
                        <div className="flex flex-wrap items-start justify-between gap-3">
                            <div>
                                <p className="text-xs font-bold uppercase tracking-[0.2em] text-zinc-500">
                                    Makeup pick deadline
                                </p>
                                <p className="mt-2 text-lg font-bold">
                                    {deadlineLabel ?? (weekStatus === "setup"
                                        ? "Sunday · 11:59 AM CT (default)"
                                        : "No deadline configured")}
                                </p>
                            </div>

                            <span className={`rounded-full border px-3 py-1 text-xs font-bold ${makeupClosed
                                ? "border-red-500/30 bg-red-500/10 text-red-400"
                                : makeupWindowOpen
                                    ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-400"
                                    : "border-zinc-700 text-zinc-400"}`}>
                                {makeupClosed ? "CLOSED" : makeupWindowOpen ? "OPEN" : "NOT OPEN"}
                            </span>
                        </div>

                        {makeupWindowOpen && deadlineMs !== null ? (
                            <>
                                <p className="mt-3 font-mono text-xl font-bold text-emerald-400 tabular-nums">
                                    {formatCountdown(deadlineMs - now)}
                                </p>
                                <p className="mt-1 text-sm text-zinc-400">
                                    {myTurn?.status === "skipped"
                                        ? "You can make a makeup pick from the available games."
                                        : "Skipped participants may make a pick until this deadline."}
                                </p>
                            </>
                        ) : (
                            <p className={`mt-3 text-sm ${makeupClosed ? "font-semibold text-red-400" : "text-zinc-400"}`}>
                                {makeupClosed
                                    ? "Makeup Picks Closed"
                                    : weekStatus === "setup"
                                        ? "Makeup picks open when the draft starts."
                                        : weekStatus === "paused"
                                            ? "The draft is paused."
                                            : "Makeup picks are not available right now."}
                            </p>
                        )}
                    </section>
                )}

                <div className="mb-5 grid grid-cols-4 gap-2 text-sm">
                    {[
                        "All",
                        "NFL",
                        "College",
                        "Available",
                    ].map((item) => (
                        <button
                            key={item}
                            onClick={() => setFilter(item)}
                            className={`rounded-xl px-3 py-2 font-semibold ${filter === item
                                    ? "bg-emerald-500 text-black"
                                    : "bg-zinc-900 text-zinc-300"
                                }`}
                        >
                            {item}
                        </button>
                    ))}
                </div>

                <div className="space-y-8">
                    {Object.entries(gamesByDay).map(([day, dayGames]) => (
                        <section key={day}>
                            <div className="mb-3 flex items-center gap-3">
                                <h2 className="text-lg font-bold text-white">
                                    {day}
                                </h2>

                                <div className="h-px flex-1 bg-zinc-800" />

                                <span className="text-xs text-zinc-500">
                                    {dayGames.length} game{dayGames.length === 1 ? "" : "s"}
                                </span>
                            </div>

                            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                                {dayGames.map((game) => {
                                    const kickoff = timestampMs(game.game_time);
                                    const gameStarted = kickoff !== null && kickoff <= now;
                                    const gameUnavailable = !isGameOpen(game, now);

                                    return (
                                        <article
                                            key={game.id}
                                            className={`rounded-3xl border border-zinc-800 bg-zinc-900 p-4 ${gameStarted ? "opacity-60" : ""
                                                }`}
                                        >
                                            <div className="mb-4">
                                                <div className="flex items-center justify-between gap-3">
                                                    <span className="rounded-full bg-zinc-800 px-2 py-1 text-[10px] font-bold tracking-widest text-zinc-400">
                                                        {game.league}
                                                    </span>

                                                    <span className="text-xs font-semibold text-zinc-400">
                                                        {game.game_time
                                                            ? new Date(game.game_time).toLocaleTimeString("en-US", {
                                                                hour: "numeric",
                                                                minute: "2-digit",
                                                                timeZone: "America/Chicago",
                                                            })
                                                            : "Time TBD"}
                                                    </span>
                                                </div>

                                                <h3 className="mt-3 text-lg font-bold">
                                                    {game.away_team} @ {game.home_team}
                                                </h3>
                                            </div>

                                            {gameStarted && (
                                                <div className="mt-3 rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-center text-xs font-bold text-red-400">
                                                    GAME STARTED - PICKS CLOSED
                                                </div>
                                            )}

                                            <div className="grid grid-cols-2 gap-3">
                                                {game.selections.map((selection) => {
                                                    const takenBy = getTakenBy(selection.id);

                                                    return (
                                                        <button
                                                            key={selection.id}
                                                            onClick={() => submitPick(selection)}
                                                            disabled={
                                                                gameUnavailable ||
                                                                Boolean(takenBy) ||
                                                                submittingPick ||
                                                                !canMakePick
                                                            }
                                                            className={`min-h-20 rounded-2xl border p-3 text-left disabled:cursor-not-allowed ${gameUnavailable
                                                                    ? "cursor-not-allowed border-zinc-800 bg-zinc-950 text-zinc-600"
                                                                    : takenBy
                                                                        ? "cursor-not-allowed border-zinc-800 bg-zinc-950 text-zinc-600"
                                                                        : "border-zinc-700 bg-zinc-800 text-white hover:border-emerald-500"
                                                                }`}
                                                        >
                                                            <p className="font-bold">
                                                                {selection.display_name}
                                                            </p>

                                                            {gameStarted ? (
                                                                <p className="mt-1 text-xs font-bold text-red-400">
                                                                    Closed
                                                                </p>
                                                            ) : kickoff === null ? (
                                                                <p className="mt-1 text-xs text-zinc-500">
                                                                    Kickoff time TBD
                                                                </p>
                                                            ) : takenBy ? (
                                                                <p className="mt-1 text-xs text-zinc-600">
                                                                    {takenBy !== "Taken"
                                                                        ? `Taken by ${takenBy}`
                                                                        : "Taken"}
                                                                </p>
                                                            ) : myTurn?.status === "skipped" && makeupClosed ? (
                                                                <p className="mt-1 text-xs font-semibold text-red-400">
                                                                    Makeup closed
                                                                </p>
                                                            ) : canMakePick ? (
                                                                <p className="mt-1 text-xs text-emerald-400">
                                                                    {canMakeMakeupPick
                                                                        ? "Tap for makeup pick"
                                                                        : "Tap to select"}
                                                                </p>
                                                            ) : (
                                                                <p className="mt-1 text-xs text-zinc-500">
                                                                    Available
                                                                </p>
                                                            )}
                                                        </button>
                                                    );
                                                })}
                                            </div>
                                        </article>
                                    );
                                })}
                            </div>
                        </section>
                    ))}
                </div>

                {filteredGames.length === 0 && (
                    <p className="mt-10 text-center text-zinc-500">
                        No games found.
                    </p>
                )}
            </div>

            <nav className="fixed bottom-0 left-0 right-0 border-t border-zinc-800 bg-zinc-950/95 backdrop-blur">
                <div className="mx-auto grid max-w-md grid-cols-4">
                    <Link
                        href="/"
                        className="py-4 text-center text-xs font-bold text-emerald-400"
                    >
                        Draft
                    </Link>

                    <Link
                        href="/board"
                        className="py-4 text-center text-xs font-bold text-zinc-500"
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
    async function submitPick(selection: Selection) {
        if (!currentParticipant) {
            setError("Your account is not linked to a participant.");
            return;
        }

        if (weekId === null || !canMakePick || submittingPick) {
            setError(
                myTurn?.status === "skipped" && makeupClosed
                    ? "The makeup pick deadline has passed."
                    : "You cannot make a pick right now."
            );
            return;
        }

        const isMakeup = canMakeMakeupPick;

        const confirmed = window.confirm(
            `${currentParticipant.name}, confirm your pick:\n\n` +
            `${selection.display_name}\n\n` +
            `${isMakeup ? "MAKEUP PICK" : "REGULAR PICK"}\n\n` +
            `This pick will be locked.`
        );

        if (!confirmed) return;

        // Recheck times after the confirmation dialog; the database
        // remains the authoritative source for all pick validation.
        const submittedAt = Date.now();
        const selectedGame = games.find((game) =>
            game.selections.some((item) => item.id === selection.id)
        );

        if (!selectedGame || !isGameOpen(selectedGame, submittedAt)) {
            setError("This game is no longer available.");
            return;
        }

        if (isMakeup && (deadlineMs === null || submittedAt >= deadlineMs)) {
            setError("The makeup pick deadline has passed.");
            return;
        }

        if (!isMakeup && (myExpiryMs === null || submittedAt >= myExpiryMs)) {
            setError("Your draft clock has expired.");
            return;
        }

        setSubmittingPick(true);
        setError("");

        const { error: pickError } = await supabase.rpc(
            "lock_pick",
            {
                p_week_id: weekId,
                p_participant_id: currentParticipant.id,
                p_selection_id: selection.id,
                p_is_makeup: isMakeup,
            }
        );

        if (pickError) {
            setError(`Pick error: ${pickError.message}`);
            setSubmittingPick(false);
            return;
        }

        await loadDraft();
        setSubmittingPick(false);
    }
}
