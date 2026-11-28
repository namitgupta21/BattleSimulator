import { NativeEngineAdapter } from "@pokemon/engine-binding";
import {
  AIDataCatalog,
  GreedyDamageAI,
  HeuristicAI,
  RandomAI,
  createAIFromProfile,
  loadAndValidateTrainerRoster,
} from "@pokemon/ai";
import { runPairedArenaMatchup, type MatchupStats } from "./runner.js";
import { parseCompetitorSpec, runMatchup, type CompetitorSpec } from "./parallel.js";
import { JsonlArenaLogger, resolveArenaMetadataVersions } from "./logger.js";

function getArg(args: string[], flag: string, fallback: string): string {
  const idx = args.indexOf(flag);
  return idx !== -1 && idx + 1 < args.length ? args[idx + 1] : fallback;
}

function assertHealthyStats(stats: MatchupStats): void {
  if (stats.fallbacks > 0) {
    throw new Error(`Arena detected ${stats.fallbacks} fallback triggers in ${stats.labelA} vs ${stats.labelB}`);
  }
  if (stats.illegalActions > 0) {
    throw new Error(`Arena detected ${stats.illegalActions} illegal actions in ${stats.labelA} vs ${stats.labelB}`);
  }
  if (stats.errors > 0) {
    throw new Error(`Arena detected ${stats.errors} AI errors in ${stats.labelA} vs ${stats.labelB}`);
  }
  if (!stats.determinismVerified) {
    throw new Error(`Determinism verification failed for ${stats.labelA} vs ${stats.labelB}`);
  }
}

function formatStatsLine(s: MatchupStats): string {
  const pct = (s.winRateA * 100).toFixed(1);
  const lo = (s.wilson95Low * 100).toFixed(1);
  const hi = (s.wilson95High * 100).toFixed(1);
  return `${s.labelA} vs ${s.labelB} (${s.totalGames} games): ${s.winsA}-${s.winsB}-${s.draws} | ${pct}% [95% CI: ${lo}%..${hi}%] | avgTurns=${s.avgTurns.toFixed(1)} | fallbacks=${s.fallbacks} | illegal=${s.illegalActions} | det=${s.determinismVerified}`;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const isSmoke = args.includes("--smoke");
  const mode = getArg(args, "--mode", isSmoke ? "smoke" : "ladder");
  const games = Number(getArg(args, "--games", isSmoke ? "10" : "100"));
  const baseSeed = Number(getArg(args, "--seed", "1000"));
  const teamSize = Number(getArg(args, "--team-size", isSmoke ? "3" : "6"));
  const jobs = Number(getArg(args, "--jobs", "1"));
  const logJsonlPath = getArg(args, "--log-jsonl", "");
  const epsilon = Number(getArg(args, "--epsilon", "0"));
  const temperature = Number(getArg(args, "--temp", "0"));

  const adapter = new NativeEngineAdapter();
  if (!adapter.loadData()) {
    throw new Error("Failed to load Gen 1 engine data");
  }
  const catalog = new AIDataCatalog(adapter.getDataCatalog());
  const roster = loadAndValidateTrainerRoster(adapter);
  const versions = resolveArenaMetadataVersions(roster.version);

  const logger = logJsonlPath
    ? new JsonlArenaLogger(logJsonlPath, {
        ...versions,
        seedBase: baseSeed,
        epsilon,
        temperature,
      })
    : undefined;

  try {
    if (mode === "smoke") {
      const rVsG = await runMatchup({
        adapter,
        catalog,
        trainers: roster.trainers,
        specA: { kind: "greedy" },
        specB: { kind: "random" },
        pairedSeeds: games,
        baseSeed,
        teamSize,
        jobs,
        logger,
        epsilon,
        temperature,
      });
      const gVsH = await runMatchup({
        adapter,
        catalog,
        trainers: roster.trainers,
        specA: { kind: "heuristic" },
        specB: { kind: "greedy" },
        pairedSeeds: games,
        baseSeed: baseSeed + 500,
        teamSize,
        jobs,
        logger,
        epsilon,
        temperature,
      });
      const smokeBrock = await runPairedArenaMatchup({
        adapter,
        catalog,
        competitorA: {
          name: "Typical Player (Greedy)",
          createAI: () => new GreedyDamageAI(),
        },
        competitorB: {
          name: "Brock (Tier 1)",
          createAI: () => createAIFromProfile("brock", roster.trainers[0].aiProfile, "Brock"),
          fixedTeam: adapter.buildTeam(roster.trainers[0].team),
        },
        pairedSeeds: games,
        baseSeed: baseSeed + 900,
        teamSize: roster.trainers[0].teamSize,
        logger,
        epsilon,
        temperature,
      });

      assertHealthyStats(rVsG);
      assertHealthyStats(gVsH);
      assertHealthyStats(smokeBrock);
      console.log("[ARENA SMOKE OK]");
      console.log(formatStatsLine(rVsG));
      console.log(formatStatsLine(gVsH));
      console.log(formatStatsLine(smokeBrock));
      return;
    }

    if (mode === "matchup") {
      const p1Tok = getArg(args, "--p1", "heuristic");
      const p2Tok = getArg(args, "--p2", "greedy");
      const stats = await runMatchup({
        adapter,
        catalog,
        trainers: roster.trainers,
        specA: parseCompetitorSpec(p1Tok, roster.trainers),
        specB: parseCompetitorSpec(p2Tok, roster.trainers),
        pairedSeeds: games,
        baseSeed,
        teamSize,
        jobs,
        logger,
        epsilon,
        temperature,
      });
      assertHealthyStats(stats);
      console.log(formatStatsLine(stats));
      return;
    }

    if (mode === "ladder") {
      const pairs: Array<[CompetitorSpec, CompetitorSpec]> = [
        [{ kind: "greedy" }, { kind: "random" }],
        [{ kind: "heuristic" }, { kind: "random" }],
        [{ kind: "heuristic" }, { kind: "greedy" }],
      ];
      for (let i = 0; i < pairs.length; i++) {
        const [specA, specB] = pairs[i];
        const stats = await runMatchup({
          adapter,
          catalog,
          trainers: roster.trainers,
          specA,
          specB,
          pairedSeeds: games,
          baseSeed: baseSeed + i * 1000,
          teamSize,
          jobs,
          logger,
          epsilon,
          temperature,
        });
        assertHealthyStats(stats);
        console.log(formatStatsLine(stats));
      }
      return;
    }

    if (mode === "trainers") {
      console.log(`=== Arena Metadata: engine=${versions.engineVersion} dataset=${versions.datasetVersion} roster=${versions.rosterVersion} ===`);
      if (!args.includes("--table-b-only")) {
        console.log("=== Table A: AI Profile Strength on Equal Random Teams ===");
        for (let i = 0; i < roster.trainers.length; i++) {
          const tr = roster.trainers[i];
          const stats = await runMatchup({
            adapter,
            catalog,
            trainers: roster.trainers,
            specA: { kind: "trainer", trainerId: tr.id, profileOnly: true },
            specB: { kind: "random" },
            pairedSeeds: games,
            baseSeed: baseSeed + i * 200,
            teamSize: 4,
            jobs,
            logger,
            epsilon,
            temperature,
          });
          assertHealthyStats(stats);
          console.log(formatStatsLine(stats));
        }
      }

      console.log("=== Table B: Trainer Real Team vs Reference Players (SinglePlayerTeamPolicy Matching Size) ===");
      for (let i = 0; i < roster.trainers.length; i++) {
        const tr = roster.trainers[i];
        const greedyStats = await runMatchup({
          adapter,
          catalog,
          trainers: roster.trainers,
          specA: { kind: "greedy", spPolicyTier: tr.tier },
          specB: { kind: "trainer", trainerId: tr.id, profileOnly: false },
          pairedSeeds: games,
          baseSeed: baseSeed + 5000 + i * 200,
          teamSize: tr.teamSize,
          jobs,
          logger,
          epsilon,
          temperature,
        });
        assertHealthyStats(greedyStats);
        console.log(formatStatsLine(greedyStats));

        const heuristicStats = await runMatchup({
          adapter,
          catalog,
          trainers: roster.trainers,
          specA: { kind: "heuristic", spPolicyTier: tr.tier },
          specB: { kind: "trainer", trainerId: tr.id, profileOnly: false },
          pairedSeeds: games,
          baseSeed: baseSeed + 5000 + i * 200,
          teamSize: tr.teamSize,
          jobs,
          logger,
          epsilon,
          temperature,
        });
        assertHealthyStats(heuristicStats);
        console.log(formatStatsLine(heuristicStats));
      }
      return;
    }

    throw new Error(`Unsupported mode '${mode}'. Use smoke|matchup|ladder|trainers`);
  } finally {
    if (logger) {
      logger.close();
      console.log(`[ARENA LOG] Wrote ${logger.recordsWritten} decision records to ${logger.filePath}`);
    }
  }
}

void main();
