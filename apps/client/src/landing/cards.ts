import { getPokemonId } from "../battle/pokedexNumbers.js";
import { getTypeStyle } from "../battle/typeColors.js";
import rows from "./pokemonCards.json";

export interface PokemonCard {
  id: string;
  name: string;
  dex: number;
  types: string[];
  baseStats: { hp: number; attack: number; defense: number; special: number; speed: number };
}

export const POKEMON_CARDS: PokemonCard[] = rows
  .map((row) => ({ ...row, dex: getPokemonId(row.id) }))
  .sort((a, b) => a.dex - b.dex);

/** Hex colour of a type, taken from the app's existing type styles. */
export function typeColor(type: string): string {
  return /#[0-9a-fA-F]{6}/.exec(getTypeStyle(type).border)?.[0] ?? "#94a3b8";
}

export function dexLabel(dex: number): string {
  return `#${String(dex).padStart(3, "0")}`;
}
