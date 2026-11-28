#include "engine/damage_calc.hpp"
#include <algorithm>
#include <cmath>

namespace engine {

namespace {

int computeHitChancePercent(
    const PokemonInstance& attacker,
    const PokemonInstance& defender,
    const MoveDefinition& move
) {
    if (move.accuracy <= 0) return 100;

    int accStage = attacker.getStatStages().accuracy;
    int evaStage = defender.getStatStages().evasion;
    int netStage = std::clamp(accStage - evaStage, -6, 6);

    double stageMultiplier = 1.0;
    if (netStage >= 0) {
        stageMultiplier = (3.0 + netStage) / 3.0;
    } else {
        stageMultiplier = 3.0 / (3.0 - netStage);
    }

    int hitChance = static_cast<int>(std::floor(move.accuracy * stageMultiplier));
    return std::clamp(hitChance, 1, 100);
}

int computeCritThreshold(const PokemonInstance& attacker, const MoveDefinition& move) {
    int baseSpeed = attacker.getBaseStats().speed;
    int threshold = move.highCrit ? std::min(255, baseSpeed * 4) : (baseSpeed / 2);
    return std::clamp(threshold, 1, 255);
}

bool attackerHasStab(const PokemonInstance& attacker, const MoveDefinition& move) {
    for (Type t : attacker.getTypes()) {
        if (t == move.type) {
            return true;
        }
    }
    return false;
}

bool hasSetDamageLevelEffect(const MoveDefinition& move) {
    for (const auto& effect : move.effects) {
        if (effect.type == EffectType::SetDamageLevel) {
            return true;
        }
    }
    return false;
}

int computePreRollDamage(
    const PokemonInstance& attacker,
    const PokemonInstance& defender,
    const MoveDefinition& move,
    bool isCrit,
    bool isStab,
    double effectiveness
) {
    int level = attacker.getLevel();
    int attackStat = 0;
    int defenseStat = 0;
    bool isPhysical = (move.category == MoveCategory::Physical);

    if (isCrit) {
        level *= 2;
        attackStat = isPhysical ? attacker.getMaxStats().attack : attacker.getMaxStats().special;
        defenseStat = isPhysical ? defender.getMaxStats().defense : defender.getMaxStats().special;
    } else {
        attackStat = isPhysical ? attacker.getEffectiveAttack() : attacker.getEffectiveSpecial();
        defenseStat = isPhysical ? defender.getEffectiveDefense() : defender.getEffectiveSpecial();
    }

    attackStat = std::max(1, attackStat);
    defenseStat = std::max(1, defenseStat);

    int levelFactor = (2 * level) / 5 + 2;
    int baseDmg = ((levelFactor * move.basePower * attackStat / defenseStat) / 50) + 2;

    int damage = isStab ? (baseDmg + (baseDmg / 2)) : baseDmg;
    damage = static_cast<int>(std::floor(damage * effectiveness));
    return std::max(0, damage);
}

int applyRollFactor(int preRollDamage, uint32_t roll) {
    if (preRollDamage <= 0) return 0;
    if (preRollDamage == 1) return 1;
    int rolled = (preRollDamage * static_cast<int>(roll)) / 255;
    return std::max(1, rolled);
}

} // namespace

bool Gen1DamageCalculator::checkAccuracy(
    const PokemonInstance& attacker,
    const PokemonInstance& defender,
    const MoveDefinition& move,
    IRandomGenerator& rng
) const {
    if (move.accuracy <= 0) return true; // Moves that never miss
    int hitChance = computeHitChancePercent(attacker, defender, move);
    return rng.nextInt(1, 100) <= static_cast<uint32_t>(hitChance);
}

bool Gen1DamageCalculator::checkCritical(
    const PokemonInstance& attacker,
    const MoveDefinition& move,
    IRandomGenerator& rng
) const {
    int threshold = computeCritThreshold(attacker, move);
    uint32_t roll = rng.nextInt(0, 255);
    return roll < static_cast<uint32_t>(threshold);
}

DamageResult Gen1DamageCalculator::calculate(
    const PokemonInstance& attacker,
    const PokemonInstance& defender,
    const MoveDefinition& move,
    const ITypeChart& typeChart,
    IRandomGenerator& rng
) const {
    DamageResult result;

    // Check accuracy first
    if (!checkAccuracy(attacker, defender, move, rng)) {
        result.hit = false;
        return result;
    }

    // Check type effectiveness
    result.effectiveness = typeChart.getMultiplier(move.type, defender.getTypes());
    if (result.effectiveness <= 0.0) {
        result.damage = 0;
        return result;
    }

    // Check special move types (e.g. Seismic Toss, Night Shade)
    if (hasSetDamageLevelEffect(move)) {
        result.damage = attacker.getLevel();
        return result;
    }

    // Status-only moves don't deal base damage
    if (move.category == MoveCategory::Status || move.basePower <= 0) {
        result.damage = 0;
        return result;
    }

    // Check critical hit
    result.isCritical = checkCritical(attacker, move, rng);
    result.isStab = attackerHasStab(attacker, move);

    int damage = computePreRollDamage(
        attacker,
        defender,
        move,
        result.isCritical,
        result.isStab,
        result.effectiveness
    );
    if (damage <= 0) {
        result.damage = 0;
        return result;
    }

    // Gen 1 Random Damage Roll: floor(damage * R / 255) where R in [217, 255]
    if (damage > 1) {
        uint32_t r = rng.nextInt(217, 255);
        damage = applyRollFactor(damage, r);
    }

    result.damage = std::max(1, damage);
    return result;
}

DamageEstimate Gen1DamageCalculator::estimate(
    const PokemonInstance& attacker,
    const PokemonInstance& defender,
    const MoveDefinition& move,
    const ITypeChart& typeChart
) const {
    DamageEstimate est;
    est.attackerEffectiveSpeed = attacker.getEffectiveSpeed();
    est.defenderEffectiveSpeed = defender.getEffectiveSpeed();
    est.defenderMaxHp = std::max(1, defender.getMaxHp());
    est.priority = move.priority;
    est.hitChance = computeHitChancePercent(attacker, defender, move) / 100.0;
    est.effectiveness = typeChart.getMultiplier(move.type, defender.getTypes());

    if (est.effectiveness <= 0.0) {
        return est;
    }

    if (hasSetDamageLevelEffect(move)) {
        int lvlDmg = attacker.getLevel();
        est.isDamaging = lvlDmg > 0;
        est.minDamage = lvlDmg;
        est.maxDamage = lvlDmg;
        est.critMinDamage = lvlDmg;
        est.critMaxDamage = lvlDmg;
        est.expectedDamage = lvlDmg * est.hitChance;
        return est;
    }

    if (move.category == MoveCategory::Status || move.basePower <= 0) {
        return est;
    }

    est.isDamaging = true;
    est.isStab = attackerHasStab(attacker, move);
    est.critChance = computeCritThreshold(attacker, move) / 256.0;

    int preNormal = computePreRollDamage(attacker, defender, move, false, est.isStab, est.effectiveness);
    int preCrit = computePreRollDamage(attacker, defender, move, true, est.isStab, est.effectiveness);

    auto summarizeRolls = [](int preRoll) -> std::tuple<int, int, double> {
        if (preRoll <= 0) return {0, 0, 0.0};
        if (preRoll == 1) return {1, 1, 1.0};
        int minD = applyRollFactor(preRoll, 217);
        int maxD = applyRollFactor(preRoll, 255);
        double sum = 0.0;
        for (uint32_t r = 217; r <= 255; ++r) {
            sum += static_cast<double>(applyRollFactor(preRoll, r));
        }
        return {minD, maxD, sum / 39.0};
    };

    auto [nMin, nMax, nMean] = summarizeRolls(preNormal);
    auto [cMin, cMax, cMean] = summarizeRolls(preCrit);

    est.minDamage = nMin;
    est.maxDamage = nMax;
    est.critMinDamage = cMin;
    est.critMaxDamage = cMax;
    est.expectedDamage = est.hitChance * ((1.0 - est.critChance) * nMean + est.critChance * cMean);

    return est;
}

} // namespace engine
