import type {
  OpponentPublicPokemon,
  OpponentPublicState,
  PlayerPokemon,
  StatusEffect,
} from "@pokemon/protocol";
import type { AIDataCatalog } from "@pokemon/ai";
import type { EnginePokemonMember, EngineTeamData } from "@pokemon/engine-binding";

export class BattleSanitizer {
  private static defaultCatalog: AIDataCatalog | null = null;

  static setDefaultCatalog(catalog: AIDataCatalog | null): void {
    BattleSanitizer.defaultCatalog = catalog;
  }

  /**
   * Sanitizes the full engine Pokémon member into a private PlayerPokemon object
   * for the player who owns it, populating public species/move metadata.
   */
  static toPlayerPokemon(
    member: EnginePokemonMember,
    catalog: AIDataCatalog | null = BattleSanitizer.defaultCatalog
  ): PlayerPokemon {
    const spMeta = catalog?.getSpecies(member.speciesId);

    return {
      speciesId: member.speciesId,
      name: member.name,
      level: member.level,
      types: spMeta ? [...spMeta.types] : [],
      currentHp: member.currentHp,
      maxHp: member.maxHp,
      status: member.status as StatusEffect,
      statStages: { ...member.statStages },
      moves: member.moves.map((m) => {
        const mvMeta = catalog?.getMove(m.id);
        return {
          id: m.id,
          name: mvMeta?.name ?? m.id,
          type: mvMeta?.type ?? "",
          currentPp: m.currentPp,
          maxPp: m.maxPp,
          basePower: mvMeta?.power ?? 0,
          accuracy: mvMeta?.accuracy ?? 100,
        };
      }),
    };
  }

  private static toOpponentPublicPokemon(
    member: EnginePokemonMember,
    revealedMoves: Set<string> | Map<string, Set<string>>,
    catalog: AIDataCatalog | null = BattleSanitizer.defaultCatalog
  ): OpponentPublicPokemon {
    const hpPercent = Math.max(
      0,
      Math.min(100, Math.ceil((member.currentHp / member.maxHp) * 100))
    );

    let movesList: string[] = [];
    if (revealedMoves instanceof Map) {
      const pMoves = revealedMoves.get(member.name);
      movesList = pMoves ? Array.from(pMoves) : [];
    } else {
      movesList = Array.from(revealedMoves);
    }

    const spMeta = catalog?.getSpecies(member.speciesId);

    return {
      speciesId: member.speciesId,
      name: member.name,
      level: member.level,
      types: spMeta ? [...spMeta.types] : [],
      hpPercent,
      status: member.status as StatusEffect,
      statStages: { ...member.statStages },
      revealedMoves: movesList,
    };
  }

  /**
   * Transforms an opponent's full team data into a sanitized public view.
   * Strips: exact HP numbers, unrevealed moves, and all unrevealed bench details.
   */
  static getOpponentPublicState(
    team: EngineTeamData,
    revealedMoves: Set<string> | Map<string, Set<string>>,
    seenIndices?: ReadonlySet<number>,
    catalog: AIDataCatalog | null = BattleSanitizer.defaultCatalog
  ): OpponentPublicState {
    const totalTeamSize = team.pokemon.length;
    const aliveCount = team.pokemon.filter((p) => p.currentHp > 0).length;
    const faintedCount = totalTeamSize - aliveCount;

    const activeMember = team.pokemon[team.activeIndex];
    const active: OpponentPublicPokemon | null = activeMember
      ? BattleSanitizer.toOpponentPublicPokemon(activeMember, revealedMoves, catalog)
      : null;

    let revealedBench: OpponentPublicPokemon[] | undefined;
    if (seenIndices) {
      revealedBench = [];
      team.pokemon.forEach((member, idx) => {
        if (idx !== team.activeIndex && seenIndices.has(idx)) {
          revealedBench!.push(
            BattleSanitizer.toOpponentPublicPokemon(member, revealedMoves, catalog)
          );
        }
      });
    }

    return {
      active,
      totalTeamSize,
      aliveCount,
      faintedCount,
      ...(revealedBench !== undefined ? { revealedBench } : {}),
    };
  }
}
