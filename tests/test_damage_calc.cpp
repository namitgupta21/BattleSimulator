#include <gtest/gtest.h>
#include "engine/damage_calc.hpp"
#include "engine/type_chart.hpp"
#include "engine/rng.hpp"

using namespace engine;

class DamageCalcTest : public ::testing::Test {
protected:
    Gen1TypeChart chart;
    Gen1DamageCalculator calc;
};

TEST_F(DamageCalcTest, KnownReferenceDamageCalculation) {
    // Construct test species
    SpeciesDefinition attackerSp;
    attackerSp.id = "snorlax";
    attackerSp.name = "Snorlax";
    attackerSp.types = {Type::Normal};
    // With base Attack 110 at Level 50, DV 15, statExp 0:
    // Stat = floor(((110 + 15) * 2) * 50 / 100) + 5 = 125 * 100 / 100 + 5 = 130
    attackerSp.baseStats = {160, 110, 65, 65, 30};

    SpeciesDefinition defenderSp;
    defenderSp.id = "golem";
    defenderSp.name = "Golem";
    defenderSp.types = {Type::Rock, Type::Ground};
    defenderSp.baseStats = {80, 120, 130, 55, 45};

    PokemonInstance attacker(attackerSp, 50);
    PokemonInstance defender(defenderSp, 50);

    MoveDefinition bodySlam;
    bodySlam.id = "body-slam";
    bodySlam.name = "Body Slam";
    bodySlam.type = Type::Normal;
    bodySlam.category = MoveCategory::Physical;
    bodySlam.basePower = 85;
    bodySlam.accuracy = 100;
    bodySlam.pp = 15;

    // Test with MockRNG: Hit roll = 1 (hits), No crit roll = 255, Max damage roll = 255
    MockRNG rng;
    rng.queueInt(1);   // Accuracy hit check (1 <= 100)
    rng.queueInt(255); // Crit check (255 >= threshold -> no crit)
    rng.queueInt(255); // Random damage factor 255/255

    DamageResult res = calc.calculate(attacker, defender, bodySlam, chart, rng);

    EXPECT_TRUE(res.hit);
    EXPECT_FALSE(res.isCritical);
    EXPECT_TRUE(res.isStab);
    // Rock resists Normal (0.5x), Ground is neutral (1.0x) -> 0.5x total
    EXPECT_DOUBLE_EQ(res.effectiveness, 0.5);
    EXPECT_GT(res.damage, 0);

    // Test minimum damage roll (217)
    MockRNG rngMin;
    rngMin.queueInt(1);
    rngMin.queueInt(255);
    rngMin.queueInt(217);

    DamageResult resMin = calc.calculate(attacker, defender, bodySlam, chart, rngMin);
    EXPECT_LE(resMin.damage, res.damage);
}

TEST_F(DamageCalcTest, SetDamageLevelMoves) {
    SpeciesDefinition attackerSp;
    attackerSp.id = "alakazam";
    attackerSp.types = {Type::Psychic};
    attackerSp.baseStats = {55, 50, 45, 135, 120};

    SpeciesDefinition defenderSp;
    defenderSp.id = "snorlax";
    defenderSp.types = {Type::Normal};
    defenderSp.baseStats = {160, 110, 65, 65, 30};

    PokemonInstance attacker(attackerSp, 50);
    PokemonInstance defender(defenderSp, 50);

    MoveDefinition seismicToss;
    seismicToss.id = "seismic-toss";
    seismicToss.type = Type::Fighting;
    seismicToss.category = MoveCategory::Physical;
    seismicToss.accuracy = 100;
    MoveEffect eff;
    eff.type = EffectType::SetDamageLevel;
    seismicToss.effects.push_back(eff);

    MockRNG rng;
    rng.queueInt(1);

    DamageResult res = calc.calculate(attacker, defender, seismicToss, chart, rng);
    // Seismic Toss deals damage exactly equal to user level (50)
    EXPECT_EQ(res.damage, 50);
}

TEST_F(DamageCalcTest, EstimateMatchesHandComputedGen1Reference) {
    // Jolteon (Lv 50): Electric; Base Stats = {65, 65, 60, 110, 130}
    // Special at Lv 50, DV 15, statExp 0 = floor(((110 + 15) * 2 * 50) / 100) + 5 = 130
    // Speed = floor(((130 + 15) * 2 * 50) / 100) + 5 = 150
    // BaseSpeed 130 -> normal crit threshold = 130 / 2 = 65 -> critChance = 65 / 256
    SpeciesDefinition jolteonSp;
    jolteonSp.id = "jolteon";
    jolteonSp.name = "Jolteon";
    jolteonSp.types = {Type::Electric};
    jolteonSp.baseStats = {65, 65, 60, 110, 130};

    // Charizard (Lv 50): Fire / Flying; Base Stats = {78, 84, 78, 85, 100}
    // HP = floor(((78 + 15) * 2 * 50) / 100) + 50 + 10 = 153
    // Special = floor(((85 + 15) * 2 * 50) / 100) + 5 = 105
    // Speed = floor(((100 + 15) * 2 * 50) / 100) + 5 = 120
    SpeciesDefinition charizardSp;
    charizardSp.id = "charizard";
    charizardSp.name = "Charizard";
    charizardSp.types = {Type::Fire, Type::Flying};
    charizardSp.baseStats = {78, 84, 78, 85, 100};

    PokemonInstance jolteon(jolteonSp, 50);
    PokemonInstance charizard(charizardSp, 50);

    MoveDefinition thunderbolt;
    thunderbolt.id = "thunderbolt";
    thunderbolt.name = "Thunderbolt";
    thunderbolt.type = Type::Electric;
    thunderbolt.category = MoveCategory::Special;
    thunderbolt.basePower = 95;
    thunderbolt.accuracy = 100;
    thunderbolt.pp = 15;

    // Non-crit hand math:
    // levelFactor = (2*50)/5 + 2 = 22
    // baseDmg = ((22 * 95 * 130 / 105) / 50) + 2 = (2587 / 50) + 2 = 51 + 2 = 53
    // STAB = 53 + floor(53/2) = 53 + 26 = 79
    // Effectiveness Electric -> Fire/Flying = 1.0 * 2.0 = 2.0 -> preNormal = 158
    // Rolls: min = floor(158 * 217 / 255) = 134, max = 158
    //
    // Crit hand math:
    // level = 100 -> levelFactor = 42
    // baseDmg = ((42 * 95 * 130 / 105) / 50) + 2 = (4940 / 50) + 2 = 98 + 2 = 100
    // STAB = 150, Effectiveness 2.0x -> preCrit = 300
    // Rolls: min = floor(300 * 217 / 255) = 255, max = 300
    DamageEstimate est = calc.estimate(jolteon, charizard, thunderbolt, chart);
    EXPECT_TRUE(est.isDamaging);
    EXPECT_TRUE(est.isStab);
    EXPECT_DOUBLE_EQ(est.effectiveness, 2.0);
    EXPECT_DOUBLE_EQ(est.hitChance, 1.0);
    EXPECT_DOUBLE_EQ(est.critChance, 65.0 / 256.0);
    EXPECT_EQ(est.defenderMaxHp, 153);
    EXPECT_EQ(est.attackerEffectiveSpeed, 150);
    EXPECT_EQ(est.defenderEffectiveSpeed, 120);
    EXPECT_EQ(est.minDamage, 134);
    EXPECT_EQ(est.maxDamage, 158);
    EXPECT_EQ(est.critMinDamage, 255);
    EXPECT_EQ(est.critMaxDamage, 300);
    EXPECT_GT(est.expectedDamage, 134.0);
    EXPECT_LT(est.expectedDamage, 300.0);

    // High-crit move (Slash on Charizard: min(255, 4*100) = 255/256) + Burn ignores crit but cuts normal Attack
    PokemonInstance physicalAttacker(charizardSp, 50);
    physicalAttacker.applyStatus(StatusEffect::Burn);
    physicalAttacker.getStatStages().modify(StatType::Attack, 2); // +2 -> 2.0x * 0.5 burn = 1.0x normal
    MoveDefinition slash;
    slash.id = "slash";
    slash.type = Type::Normal;
    slash.category = MoveCategory::Physical;
    slash.basePower = 70;
    slash.accuracy = 100;
    slash.highCrit = true;

    DamageEstimate slashEst = calc.estimate(physicalAttacker, jolteon, slash, chart);
    EXPECT_DOUBLE_EQ(slashEst.critChance, 255.0 / 256.0);

    // Paralysis quarters speed (Charizard speed 120 -> 30) and accuracy stage -1 lowers hitChance to 75%
    PokemonInstance paralyzedFoe(charizardSp, 50);
    paralyzedFoe.applyStatus(StatusEffect::Paralysis);
    paralyzedFoe.getStatStages().modify(StatType::Evasion, 1); // netStage = -1 -> 3/4 = 75%
    DamageEstimate paraEst = calc.estimate(jolteon, paralyzedFoe, thunderbolt, chart);
    EXPECT_EQ(paraEst.defenderEffectiveSpeed, 30);
    EXPECT_DOUBLE_EQ(paraEst.hitChance, 0.75);

    // Immunity: Thunderbolt vs Ground type Golem -> 0 damage
    SpeciesDefinition golemSp;
    golemSp.id = "golem";
    golemSp.types = {Type::Rock, Type::Ground};
    golemSp.baseStats = {80, 120, 130, 55, 45};
    PokemonInstance golem(golemSp, 50);
    DamageEstimate immuneEst = calc.estimate(jolteon, golem, thunderbolt, chart);
    EXPECT_FALSE(immuneEst.isDamaging);
    EXPECT_DOUBLE_EQ(immuneEst.effectiveness, 0.0);
    EXPECT_EQ(immuneEst.minDamage, 0);
    EXPECT_DOUBLE_EQ(immuneEst.expectedDamage, 0.0);
}
