import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { createHmac, timingSafeEqual } from "node:crypto";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type PendingGame = {
    game_id: number;
    week_id: number;
    season_id: number;
    league: string;
    external_id: string;
    home_team: string;
    away_team: string;
    game_time: string;
};

type ScoreEvent = {
    id: string;
    sport_key: string;
    completed: boolean;
    home_team: string;
    away_team: string;
    scores: {
        name: string;
        score: string;
    }[] | null;
};

const sports = [
    {
        key: "americanfootball_nfl",
        leagues: ["NFL"],
    },
    {
        key: "americanfootball_ncaaf",
        leagues: ["COLLEGE", "NCAAF"],
    },
];

function parseScore(value: unknown): number | null {
    if (
        typeof value !== "string" ||
        !/^\d+$/.test(value)
    ) {
        return null;
    }

    const score = Number(value);

    return Number.isSafeInteger(score) &&
        score >= 0 &&
        score <= 2147483647
        ? score
        : null;
}

export async function GET(request: NextRequest) {
    const secret = process.env.CRON_SECRET;

    const timestamp =
        request.headers.get("x-timestamp") ?? "";

    const signature =
        request.headers.get("x-signature") ?? "";

    if (
        !secret ||
        !/^\d{10}$/.test(timestamp) ||
        !/^[a-f0-9]{64}$/.test(signature)
    ) {
        return NextResponse.json(
            { error: "Unauthorized scheduler." },
            { status: 401 }
        );
    }

    const currentTime = Math.floor(Date.now() / 1000);

    if (
        Math.abs(currentTime - Number(timestamp)) > 300
    ) {
        return NextResponse.json(
            { error: "Scheduler request expired." },
            { status: 401 }
        );
    }

    const expectedSignature = createHmac(
        "sha256",
        secret
    )
        .update(`${timestamp}.grade-picks`)
        .digest("hex");

    const validSignature = timingSafeEqual(
        Buffer.from(signature, "hex"),
        Buffer.from(expectedSignature, "hex")
    );

    if (!validSignature) {
        return NextResponse.json(
            { error: "Unauthorized scheduler." },
            { status: 401 }
        );
    }

    return await runAutomaticGrading(true);
}

export async function POST(request: NextRequest) {
    try {
        // Require an authenticated commissioner
        const authorization =
            request.headers.get("authorization");

        if (!authorization?.startsWith("Bearer ")) {
            return NextResponse.json(
                { error: "Not signed in." },
                { status: 401 }
            );
        }

        const accessToken = authorization.slice(7);

        const {
            data: { user },
            error: userError,
        } = await supabaseAdmin.auth.getUser(accessToken);

        if (userError || !user) {
            return NextResponse.json(
                { error: "Invalid login session." },
                { status: 401 }
            );
        }

        const {
            data: adminParticipant,
            error: adminError,
        } = await supabaseAdmin
            .from("participants")
            .select("id")
            .eq("auth_user_id", user.id)
            .eq("is_admin", true)
            .maybeSingle();

        if (adminError || !adminParticipant) {
            return NextResponse.json(
                { error: "Admin access required." },
                { status: 403 }
            );
        }

                return await runAutomaticGrading(false);

    } catch {
        return NextResponse.json(
            { error: "Unable to authorize grading." },
            { status: 500 }
        );
    }
}

async function runAutomaticGrading(scheduled = false) {
    try {
        // Find games containing ungraded picks
        const {
            data: pendingData,
            error: pendingError,
        } = await supabaseAdmin.rpc(
            "get_ungraded_score_games"
        );

        if (pendingError) {
            throw new Error(
                "Unable to load ungraded games."
            );
        }

        const allPendingGames =
    (pendingData ?? []) as PendingGame[];

const pendingGames = scheduled
    ? allPendingGames.filter((game) => {
        const kickoff =
            new Date(game.game_time).getTime();

        const hoursSinceKickoff =
            (Date.now() - kickoff) / 3600000;

        return (
            Number.isFinite(hoursSinceKickoff) &&
            hoursSinceKickoff >= 3 &&
            hoursSinceKickoff <= 96
        );
    })
    : allPendingGames;

        const summary = {
            pendingGames: pendingGames.length,
            gradedGames: 0,
            gradedPicks: 0,
            skippedPicks: 0,
            waitingGames: 0,
            reviewGames: 0,
            apiRequests: 0,
            issues: [] as string[],
        };

        // Avoid unnecessary API calls
        if (pendingGames.length === 0) {
            return NextResponse.json({
                ...summary,
                message: "All eligible picks are already graded.",
            });
        }

        const apiKey = process.env.ODDS_API_KEY;

        if (!apiKey) {
            return NextResponse.json(
                { error: "ODDS_API_KEY is not configured." },
                { status: 500 }
            );
        }

        // Report unsupported leagues
        for (const game of pendingGames) {
            const supported = sports.some((sport) =>
                sport.leagues.includes(game.league.toUpperCase())
            );

            if (!supported) {
                summary.reviewGames++;

                summary.issues.push(
                    `Unsupported league: ${game.league}`
                );
            }
        }

        // Retrieve scores for each required league
        for (const sport of sports) {
            const leagueGames = pendingGames.filter((game) =>
                sport.leagues.includes(game.league.toUpperCase())
            );

            if (leagueGames.length === 0) {
                continue;
            }

            const url = new URL(
                `https://api.the-odds-api.com/v4/sports/${sport.key}/scores/`
            );

            url.searchParams.set("apiKey", apiKey);
            url.searchParams.set("daysFrom", "3");
            url.searchParams.set("dateFormat", "iso");

            let events: ScoreEvent[];

            try {
                summary.apiRequests++;

                const response = await fetch(url, {
                    cache: "no-store",
                    signal: AbortSignal.timeout(15000),
                });

                if (!response.ok) {
                    throw new Error(
                        `Scores API returned ${response.status}`
                    );
                }

                const data: unknown = await response.json();

                if (!Array.isArray(data)) {
                    throw new Error("Invalid scores response");
                }

                events = data as ScoreEvent[];
            } catch {
                summary.reviewGames += leagueGames.length;

                summary.issues.push(
                    `Unable to retrieve scores for ${sport.key}.`
                );

                continue;
            }

            for (const game of leagueGames) {
                const matchup =
                    `${game.away_team} @ ${game.home_team}`;

                const matches = events.filter(
                    (event) =>
                        event &&
                        event.id === game.external_id
                );

                const event = matches[0];

                if (matches.length !== 1 || !event) {
                    summary.reviewGames++;

                    summary.issues.push(
                        `${matchup}: Matching score unavailable.`
                    );

                    continue;
                }

                // Verify game identity
                if (
                    event.sport_key !== sport.key ||
                    event.home_team !== game.home_team ||
                    event.away_team !== game.away_team
                ) {
                    summary.reviewGames++;

                    summary.issues.push(
                        `${matchup}: Game identity mismatch.`
                    );

                    continue;
                }

                // NEVER grade an unfinished game
                if (event.completed !== true) {
                    summary.waitingGames++;
                    continue;
                }

                if (
                    !Array.isArray(event.scores) ||
                    event.scores.length !== 2 ||
                    event.scores.some(
                        (entry) =>
                            !entry ||
                            typeof entry.name !== "string"
                    )
                ) {
                    summary.reviewGames++;
                    summary.issues.push(
                        `${matchup}: Invalid final score data.`
                    );
                    continue;
                }

                const homeEntries = event.scores.filter(
                    (entry) => entry.name === game.home_team
                );

                const awayEntries = event.scores.filter(
                    (entry) => entry.name === game.away_team
                );

                const homeScore = parseScore(
                    homeEntries[0]?.score
                );

                const awayScore = parseScore(
                    awayEntries[0]?.score
                );

                if (
                    homeEntries.length !== 1 ||
                    awayEntries.length !== 1 ||
                    homeScore === null ||
                    awayScore === null
                ) {
                    summary.reviewGames++;

                    summary.issues.push(
                        `${matchup}: Final score could not be verified.`
                    );

                    continue;
                }

                // Grade using the original locked selection
                const {
                    data: result,
                    error: gradeError,
                } = await supabaseAdmin.rpc(
                    "auto_grade_completed_game",
                    {
                        p_game_id: game.game_id,
                        p_external_id: game.external_id,
                        p_home_team: game.home_team,
                        p_away_team: game.away_team,
                        p_home_score: homeScore,
                        p_away_score: awayScore,
                    }
                );

                if (gradeError) {
                    summary.reviewGames++;

                    summary.issues.push(
                        `${matchup}: ${gradeError.message}`
                    );

                    continue;
                }

                const graded = Number(
                    result?.graded_picks ?? 0
                );

                const skipped = Number(
                    result?.skipped_picks ?? 0
                );

                if (graded > 0) {
                    summary.gradedGames++;
                }

                summary.gradedPicks += graded;
                summary.skippedPicks += skipped;

                if (skipped > 0) {
                    summary.reviewGames++;

                    summary.issues.push(
                        `${matchup}: ${skipped} picks require manual review.`
                    );
                }
            }
        }

        return NextResponse.json({
            ...summary,
            message:
                summary.reviewGames > 0
                    ? "Score check completed. Some games require review."
                    : `Score check completed. ${summary.gradedPicks} picks graded.`,
        });

    } catch {
        return NextResponse.json(
            { error: "Unable to complete automatic grading." },
            { status: 500 }
        );
    }
}