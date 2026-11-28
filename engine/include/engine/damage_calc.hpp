#pragma once

#include "types.hpp"
#include "pokemon.hpp"
#include "move.hpp"
#include "type_chart.hpp"
#include "rng.hpp"

namespace engine {

struct DamageResult {
    int damage{0};
    bool isCritical{false};
    double effectiveness{1.0};
    bool isStab{false};
    bool hit{true};
};

struct DamageEstimate {
    int minDamage{0};
    int maxDamage{0};
    int critMinDamage{0};
    int critMaxDamage{0};
    double expectedDamage{0.0};
    double critChance{0.0};
    double hitChance{1.0};
    double effectiveness{1.0};
    bool isStab{false};
    int attackerEffectiveSpeed{0};
    int defenderEffectiveSpeed{0};
    int defenderMaxHp{1};
    int priority{0};
    bool isDamaging{false};
};

class IDamageCalculator {
public:
    virtual ~IDamageCalculator() = default;

    virtual DamageResult calculate(
        const PokemonInstance& attacker,
        const PokemonInstance& defender,
        const MoveDefinition& move,
        const ITypeChart& typeChart,
        IRandomGenerator& rng
    ) const = 0;

    virtual DamageEstimate estimate(
        const PokemonInstance& attacker,
        const PokemonInstance& defender,
        const MoveDefinition& move,
        const ITypeChart& typeChart
    ) const = 0;

    virtual bool checkAccuracy(
        const PokemonInstance& attacker,
        const PokemonInstance& defender,
        const MoveDefinition& move,
        IRandomGenerator& rng
    ) const = 0;

    virtual bool checkCritical(
        const PokemonInstance& attacker,
        const MoveDefinition& move,
        IRandomGenerator& rng
    ) const = 0;
};

class Gen1DamageCalculator : public IDamageCalculator {
public:
    DamageResult calculate(
        const PokemonInstance& attacker,
        const PokemonInstance& defender,
        const MoveDefinition& move,
        const ITypeChart& typeChart,
        IRandomGenerator& rng
    ) const override;

    DamageEstimate estimate(
        const PokemonInstance& attacker,
        const PokemonInstance& defender,
        const MoveDefinition& move,
        const ITypeChart& typeChart
    ) const override;

    bool checkAccuracy(
        const PokemonInstance& attacker,
        const PokemonInstance& defender,
        const MoveDefinition& move,
        IRandomGenerator& rng
    ) const override;

    bool checkCritical(
        const PokemonInstance& attacker,
        const MoveDefinition& move,
        IRandomGenerator& rng
    ) const override;
};

} // namespace engine
