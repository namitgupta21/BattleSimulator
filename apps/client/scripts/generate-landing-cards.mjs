#!/usr/bin/env node
/**
 * Writes src/landing/pokemonCards.json from data/pokemon.json.
 * The copy lives inside apps/client because the web image build does not include data/.
 * Run after changing data/pokemon.json:  node apps/client/scripts/generate-landing-cards.mjs
 */
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const source = fileURLToPath(new URL("../../../data/pokemon.json", import.meta.url));
const target = fileURLToPath(new URL("../src/landing/pokemonCards.json", import.meta.url));

const { pokemon } = JSON.parse(fs.readFileSync(source, "utf8"));
const rows = pokemon.map(({ id, name, types, baseStats }) =>
  JSON.stringify({ id, name, types, baseStats })
);
fs.writeFileSync(target, `[\n${rows.join(",\n")}\n]\n`);
console.log(`Wrote ${rows.length} species to ${target}`);
