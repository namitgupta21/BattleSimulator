#include <napi.h>
#include <string>
#include <vector>
#include <memory>
#include <optional>

#include "engine/engine.hpp"
#include "engine/damage_calc.hpp"
#include "engine/data_loader.hpp"
#include "engine/team_generator.hpp"
#include "engine/serializer.hpp"
#include "engine/rng.hpp"
#include "nlohmann/json.hpp"

namespace {

engine::BattleAction parseAction(const Napi::Value& val) {
    engine::BattleAction act;
    if (val.IsObject()) {
        Napi::Object obj = val.As<Napi::Object>();
        std::string typeStr = obj.Get("type").As<Napi::String>().Utf8Value();
        int idx = obj.Get("index").As<Napi::Number>().Int32Value();
        act.type = (typeStr == "Switch") ? engine::ActionType::Switch : engine::ActionType::Move;
        act.index = idx;
    }
    return act;
}

Napi::Array actionsToArray(napi_env env, const std::vector<engine::BattleAction>& actions) {
    Napi::Array arr = Napi::Array::New(env, actions.size());
    for (size_t i = 0; i < actions.size(); ++i) {
        Napi::Object obj = Napi::Object::New(env);
        obj.Set("type", Napi::String::New(env, actions[i].type == engine::ActionType::Switch ? "Switch" : "Move"));
        obj.Set("index", Napi::Number::New(env, actions[i].index));
        arr.Set(i, obj);
    }
    return arr;
}

class BattleSessionWrap : public Napi::ObjectWrap<BattleSessionWrap> {
public:
    static Napi::Object Init(Napi::Env env, Napi::Object exports);
    BattleSessionWrap(const Napi::CallbackInfo& info);

private:
    Napi::Value GetState(const Napi::CallbackInfo& info);
    Napi::Value GetLegalActions(const Napi::CallbackInfo& info);
    Napi::Value GetLegalSwitches(const Napi::CallbackInfo& info);
    Napi::Value Step(const Napi::CallbackInfo& info);
    Napi::Value ResolveForcedSwitches(const Napi::CallbackInfo& info);
    Napi::Value IsEngineTimerEnabled(const Napi::CallbackInfo& info);
    Napi::Value IsGameOver(const Napi::CallbackInfo& info);
    Napi::Value GetWinner(const Napi::CallbackInfo& info);

    engine::BattleEngine m_engine;
    engine::BattleState m_state;
    engine::MersenneTwisterRNG m_rng;
};

Napi::Object BattleSessionWrap::Init(Napi::Env env, Napi::Object exports) {
    Napi::Function func = DefineClass(env, "BattleSessionWrap", {
        InstanceMethod("getState", &BattleSessionWrap::GetState),
        InstanceMethod("getLegalActions", &BattleSessionWrap::GetLegalActions),
        InstanceMethod("getLegalSwitches", &BattleSessionWrap::GetLegalSwitches),
        InstanceMethod("step", &BattleSessionWrap::Step),
        InstanceMethod("resolveForcedSwitches", &BattleSessionWrap::ResolveForcedSwitches),
        InstanceMethod("isEngineTimerEnabled", &BattleSessionWrap::IsEngineTimerEnabled),
        InstanceMethod("isGameOver", &BattleSessionWrap::IsGameOver),
        InstanceMethod("getWinner", &BattleSessionWrap::GetWinner),
    });

    Napi::FunctionReference* constructor = new Napi::FunctionReference();
    *constructor = Napi::Persistent(func);
    env.SetInstanceData(constructor);

    return exports;
}

BattleSessionWrap::BattleSessionWrap(const Napi::CallbackInfo& info)
    : Napi::ObjectWrap<BattleSessionWrap>(info) {
    Napi::Env env = info.Env();

    if (info.Length() < 3) {
        Napi::TypeError::New(env, "Expected (seed: number, team1Json: string, team2Json: string)").ThrowAsJavaScriptException();
        return;
    }

    uint64_t seed = static_cast<uint64_t>(info[0].As<Napi::Number>().Int64Value());
    std::string team1Json = info[1].As<Napi::String>().Utf8Value();
    std::string team2Json = info[2].As<Napi::String>().Utf8Value();

    m_rng.reseed(seed);
    m_state.turnNumber = 1;
    m_state.phase = engine::BattlePhase::ActionSelection;
    m_state.p1Team = engine::BattleSerializer::jsonToTeam(team1Json, engine::GameDataRegistry::instance());
    m_state.p2Team = engine::BattleSerializer::jsonToTeam(team2Json, engine::GameDataRegistry::instance());
}

Napi::Value BattleSessionWrap::GetState(const Napi::CallbackInfo& info) {
    std::string jsonStr = engine::BattleSerializer::stateToJson(m_state);
    return Napi::String::New(info.Env(), jsonStr);
}

Napi::Value BattleSessionWrap::GetLegalActions(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    if (info.Length() < 1) {
        return Napi::Array::New(env, 0);
    }
    std::string sideStr = info[0].As<Napi::String>().Utf8Value();
    engine::PlayerSide side = (sideStr == "Player2") ? engine::PlayerSide::Player2 : engine::PlayerSide::Player1;
    auto actions = m_engine.getLegalActions(m_state, side);
    return actionsToArray(env, actions);
}

Napi::Value BattleSessionWrap::GetLegalSwitches(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    if (info.Length() < 1) {
        return Napi::Array::New(env, 0);
    }
    std::string sideStr = info[0].As<Napi::String>().Utf8Value();
    engine::PlayerSide side = (sideStr == "Player2") ? engine::PlayerSide::Player2 : engine::PlayerSide::Player1;
    auto actions = m_engine.getLegalSwitches(m_state, side);
    return actionsToArray(env, actions);
}

Napi::Value BattleSessionWrap::Step(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    if (info.Length() < 2) {
        Napi::TypeError::New(env, "Expected action1 and action2").ThrowAsJavaScriptException();
        return env.Null();
    }

    engine::BattleAction a1 = parseAction(info[0]);
    engine::BattleAction a2 = parseAction(info[1]);

    auto result = m_engine.step(m_state, a1, a2, m_rng);
    m_state = result.nextState;

    Napi::Object out = Napi::Object::New(env);
    out.Set("nextStateJson", Napi::String::New(env, engine::BattleSerializer::stateToJson(m_state)));
    out.Set("eventsJson", Napi::String::New(env, engine::BattleSerializer::eventsToJson(result.events)));
    return out;
}

Napi::Value BattleSessionWrap::ResolveForcedSwitches(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();

    std::optional<engine::BattleAction> optP1 = std::nullopt;
    std::optional<engine::BattleAction> optP2 = std::nullopt;

    if (info.Length() > 0 && !info[0].IsNull() && !info[0].IsUndefined()) {
        optP1 = parseAction(info[0]);
    }
    if (info.Length() > 1 && !info[1].IsNull() && !info[1].IsUndefined()) {
        optP2 = parseAction(info[1]);
    }

    auto result = m_engine.resolveForcedSwitches(m_state, optP1, optP2, m_rng);
    m_state = result.nextState;

    Napi::Object out = Napi::Object::New(env);
    out.Set("nextStateJson", Napi::String::New(env, engine::BattleSerializer::stateToJson(m_state)));
    out.Set("eventsJson", Napi::String::New(env, engine::BattleSerializer::eventsToJson(result.events)));
    return out;
}

Napi::Value BattleSessionWrap::IsEngineTimerEnabled(const Napi::CallbackInfo& info) {
    // By architecture and contract, the engine created through the adapter factory
    // never enables or executes any wall-clock timer. The server owns the clock.
    return Napi::Boolean::New(info.Env(), false);
}

Napi::Value BattleSessionWrap::IsGameOver(const Napi::CallbackInfo& info) {
    return Napi::Boolean::New(info.Env(), m_state.isGameOver());
}

Napi::Value BattleSessionWrap::GetWinner(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    if (m_state.winner.has_value()) {
        std::string win = (m_state.winner.value() == engine::PlayerSide::Player1) ? "Player1" : "Player2";
        return Napi::String::New(env, win);
    }
    return env.Null();
}

Napi::Value LoadData(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    std::string dataDir = "./data";
    if (info.Length() > 0 && info[0].IsString()) {
        dataDir = info[0].As<Napi::String>().Utf8Value();
    }
    bool success = engine::GameDataRegistry::instance().loadAll(dataDir);
    return Napi::Boolean::New(env, success);
}

Napi::Value GenerateTeam(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    if (info.Length() < 2) {
        Napi::TypeError::New(env, "Expected (seed: number, teamSize: number, [level: number])").ThrowAsJavaScriptException();
        return env.Null();
    }

    uint64_t seed = static_cast<uint64_t>(info[0].As<Napi::Number>().Int64Value());
    size_t teamSize = static_cast<size_t>(info[1].As<Napi::Number>().Int32Value());
    int level = (info.Length() >= 3 && info[2].IsNumber()) ? info[2].As<Napi::Number>().Int32Value() : 50;

    auto team = engine::TeamGenerator::generate(seed, teamSize, engine::GameDataRegistry::instance(), level);
    std::string teamJson = engine::BattleSerializer::teamToJson(team);
    return Napi::String::New(env, teamJson);
}

Napi::Value CreateBattle(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    if (info.Length() < 3) {
        Napi::TypeError::New(env, "Expected (seed: number, team1Json: string, team2Json: string)").ThrowAsJavaScriptException();
        return env.Null();
    }

    Napi::FunctionReference* constructor = env.GetInstanceData<Napi::FunctionReference>();
    if (!constructor) {
        Napi::Error::New(env, "BattleSession constructor not initialized").ThrowAsJavaScriptException();
        return env.Null();
    }

    Napi::Object instance = constructor->New({ info[0], info[1], info[2] });
    return instance;
}

engine::PokemonInstance buildEstimatePokemon(
    const nlohmann::json& j,
    const engine::SpeciesDefinition& sp
) {
    int level = 50;
    if (j.contains("level") && j["level"].is_number_integer()) {
        level = std::clamp(j["level"].get<int>(), 1, 100);
    }
    engine::PokemonInstance mon(sp, level);

    if (j.contains("status") && j["status"].is_string()) {
        std::string st = j["status"].get<std::string>();
        mon.setStatus(engine::stringToStatus(st), 0);
    }

    if (j.contains("statStages") && j["statStages"].is_object()) {
        const auto& s = j["statStages"];
        auto clampStage = [&](const char* key) -> int {
            if (s.contains(key) && s[key].is_number_integer()) {
                return std::clamp(s[key].get<int>(), -6, 6);
            }
            return 0;
        };
        mon.getStatStages().attack = clampStage("attack");
        mon.getStatStages().defense = clampStage("defense");
        mon.getStatStages().special = clampStage("special");
        mon.getStatStages().speed = clampStage("speed");
        mon.getStatStages().accuracy = clampStage("accuracy");
        mon.getStatStages().evasion = clampStage("evasion");
    }

    return mon;
}

Napi::Value EstimateDamage(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    if (info.Length() < 1 || !info[0].IsString()) {
        Napi::TypeError::New(env, "Expected queryJson string").ThrowAsJavaScriptException();
        return env.Null();
    }

    const auto& registry = engine::GameDataRegistry::instance();
    auto typeChart = registry.getTypeChart();
    if (!typeChart) {
        Napi::Error::New(env, "Engine data not loaded; call loadData() first").ThrowAsJavaScriptException();
        return env.Null();
    }

    auto q = nlohmann::json::parse(info[0].As<Napi::String>().Utf8Value(), nullptr, false);
    if (q.is_discarded() || !q.is_object()) {
        Napi::Error::New(env, "Invalid JSON in estimateDamage query").ThrowAsJavaScriptException();
        return env.Null();
    }

    if (!q.contains("attacker") || !q["attacker"].is_object() ||
        !q.contains("defender") || !q["defender"].is_object() ||
        !q.contains("moveId") || !q["moveId"].is_string()) {
        Napi::Error::New(env, "estimateDamage requires attacker, defender, and moveId").ThrowAsJavaScriptException();
        return env.Null();
    }

    const auto& atkObj = q["attacker"];
    const auto& defObj = q["defender"];
    if (!atkObj.contains("speciesId") || !atkObj["speciesId"].is_string() ||
        !defObj.contains("speciesId") || !defObj["speciesId"].is_string()) {
        Napi::Error::New(env, "attacker.speciesId and defender.speciesId are required strings").ThrowAsJavaScriptException();
        return env.Null();
    }

    std::string atkId = atkObj["speciesId"].get<std::string>();
    std::string defId = defObj["speciesId"].get<std::string>();
    std::string moveId = q["moveId"].get<std::string>();

    const auto* atkSp = registry.getSpecies(atkId);
    if (!atkSp) {
        Napi::Error::New(env, "Unknown attacker speciesId: " + atkId).ThrowAsJavaScriptException();
        return env.Null();
    }
    const auto* defSp = registry.getSpecies(defId);
    if (!defSp) {
        Napi::Error::New(env, "Unknown defender speciesId: " + defId).ThrowAsJavaScriptException();
        return env.Null();
    }
    const auto* moveDef = registry.getMove(moveId);
    if (!moveDef) {
        Napi::Error::New(env, "Unknown moveId: " + moveId).ThrowAsJavaScriptException();
        return env.Null();
    }

    engine::PokemonInstance attacker = buildEstimatePokemon(atkObj, *atkSp);
    engine::PokemonInstance defender = buildEstimatePokemon(defObj, *defSp);

    engine::Gen1DamageCalculator calc;
    engine::DamageEstimate est = calc.estimate(attacker, defender, *moveDef, *typeChart);

    nlohmann::json out;
    out["minDamage"] = est.minDamage;
    out["maxDamage"] = est.maxDamage;
    out["critMinDamage"] = est.critMinDamage;
    out["critMaxDamage"] = est.critMaxDamage;
    out["expectedDamage"] = est.expectedDamage;
    out["critChance"] = est.critChance;
    out["hitChance"] = est.hitChance;
    out["effectiveness"] = est.effectiveness;
    out["isStab"] = est.isStab;
    out["attackerEffectiveSpeed"] = est.attackerEffectiveSpeed;
    out["defenderEffectiveSpeed"] = est.defenderEffectiveSpeed;
    out["defenderMaxHp"] = est.defenderMaxHp;
    out["priority"] = est.priority;
    out["isDamaging"] = est.isDamaging;

    return Napi::String::New(env, out.dump());
}

Napi::Value BuildTeam(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    if (info.Length() < 1 || !info[0].IsString()) {
        Napi::TypeError::New(env, "Expected teamSpecJson string").ThrowAsJavaScriptException();
        return env.Null();
    }

    const auto& registry = engine::GameDataRegistry::instance();
    if (registry.getAllSpeciesIds().empty()) {
        Napi::Error::New(env, "Engine data not loaded; call loadData() first").ThrowAsJavaScriptException();
        return env.Null();
    }

    auto j = nlohmann::json::parse(info[0].As<Napi::String>().Utf8Value(), nullptr, false);
    if (j.is_discarded() || !j.is_object() || !j.contains("pokemon") || !j["pokemon"].is_array()) {
        Napi::Error::New(env, "buildTeam requires a JSON object with a pokemon array").ThrowAsJavaScriptException();
        return env.Null();
    }

    const auto& members = j["pokemon"];
    if (members.empty() || members.size() > 6) {
        Napi::Error::New(env, "Team must contain between 1 and 6 Pokemon").ThrowAsJavaScriptException();
        return env.Null();
    }

    engine::Team team;
    for (size_t i = 0; i < members.size(); ++i) {
        const auto& m = members[i];
        if (!m.is_object() || !m.contains("speciesId") || !m["speciesId"].is_string()) {
            Napi::Error::New(env, "Team member missing string speciesId").ThrowAsJavaScriptException();
            return env.Null();
        }
        std::string speciesId = m["speciesId"].get<std::string>();
        const auto* sp = registry.getSpecies(speciesId);
        if (!sp) {
            Napi::Error::New(env, "Unknown speciesId in team: " + speciesId).ThrowAsJavaScriptException();
            return env.Null();
        }

        int level = 50;
        if (m.contains("level")) {
            if (!m["level"].is_number_integer()) {
                Napi::Error::New(env, "Invalid level for species: " + speciesId).ThrowAsJavaScriptException();
                return env.Null();
            }
            level = m["level"].get<int>();
            if (level < 1 || level > 100) {
                Napi::Error::New(env, "Level out of range [1..100] for species: " + speciesId).ThrowAsJavaScriptException();
                return env.Null();
            }
        }

        if (!m.contains("moves") || !m["moves"].is_array() || m["moves"].empty() || m["moves"].size() > 4) {
            Napi::Error::New(env, "Pokemon " + speciesId + " must specify 1 to 4 moves").ThrowAsJavaScriptException();
            return env.Null();
        }

        engine::PokemonInstance mon(*sp, level);
        std::vector<std::string> seenMoves;
        for (const auto& moveEntry : m["moves"]) {
            std::string moveId;
            if (moveEntry.is_string()) {
                moveId = moveEntry.get<std::string>();
            } else if (moveEntry.is_object() && moveEntry.contains("id") && moveEntry["id"].is_string()) {
                moveId = moveEntry["id"].get<std::string>();
            } else {
                Napi::Error::New(env, "Invalid move entry for species: " + speciesId).ThrowAsJavaScriptException();
                return env.Null();
            }

            if (std::find(seenMoves.begin(), seenMoves.end(), moveId) != seenMoves.end()) {
                Napi::Error::New(env, "Duplicate move " + moveId + " on species " + speciesId).ThrowAsJavaScriptException();
                return env.Null();
            }
            const auto* moveDef = registry.getMove(moveId);
            if (!moveDef) {
                Napi::Error::New(env, "Unknown moveId '" + moveId + "' on species " + speciesId).ThrowAsJavaScriptException();
                return env.Null();
            }
            seenMoves.push_back(moveId);
            mon.addMove(moveDef);
        }

        team.addPokemon(std::move(mon));
    }

    int activeIndex = 0;
    if (j.contains("activeIndex") && j["activeIndex"].is_number_integer()) {
        activeIndex = j["activeIndex"].get<int>();
    }
    if (activeIndex < 0 || activeIndex >= static_cast<int>(team.size())) {
        Napi::Error::New(env, "activeIndex out of bounds for team").ThrowAsJavaScriptException();
        return env.Null();
    }
    team.setActiveIndex(activeIndex);

    return Napi::String::New(env, engine::BattleSerializer::teamToJson(team));
}

Napi::Value GetCatalog(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    const auto& registry = engine::GameDataRegistry::instance();

    nlohmann::json speciesArr = nlohmann::json::array();
    for (const auto& spId : registry.getAllSpeciesIds()) {
        const auto* sp = registry.getSpecies(spId);
        if (!sp) continue;
        nlohmann::json typesArr = nlohmann::json::array();
        for (const auto& t : sp->types) {
            typesArr.push_back(std::string(engine::typeToString(t)));
        }
        nlohmann::json spObj;
        spObj["id"] = sp->id;
        spObj["name"] = sp->name;
        spObj["types"] = typesArr;
        spObj["baseStats"] = {
            {"hp", sp->baseStats.hp},
            {"attack", sp->baseStats.attack},
            {"defense", sp->baseStats.defense},
            {"special", sp->baseStats.special},
            {"speed", sp->baseStats.speed}
        };
        speciesArr.push_back(spObj);
    }

    nlohmann::json movesArr = nlohmann::json::array();
    for (const auto& mvId : registry.getAllMoveIds()) {
        const auto* mv = registry.getMove(mvId);
        if (!mv) continue;
        nlohmann::json mvObj;
        mvObj["id"] = mv->id;
        mvObj["name"] = mv->name;
        mvObj["type"] = std::string(engine::typeToString(mv->type));
        mvObj["category"] = mv->category == engine::MoveCategory::Physical
            ? "Physical"
            : (mv->category == engine::MoveCategory::Special ? "Special" : "Status");
        mvObj["power"] = mv->basePower;
        mvObj["accuracy"] = mv->accuracy;
        mvObj["pp"] = mv->pp;
        mvObj["priority"] = mv->priority;
        mvObj["highCrit"] = mv->highCrit;
        nlohmann::json effArr = nlohmann::json::array();
        for (const auto& ef : mv->effects) {
            std::string efType = "Damage";
            switch (ef.type) {
                case engine::EffectType::Damage: efType = "Damage"; break;
                case engine::EffectType::ApplyStatus: efType = "ApplyStatus"; break;
                case engine::EffectType::ChangeStatStage: efType = "ChangeStatStage"; break;
                case engine::EffectType::HealFraction: efType = "HealFraction"; break;
                case engine::EffectType::RecoilFraction: efType = "RecoilFraction"; break;
                case engine::EffectType::SetDamageLevel: efType = "SetDamageLevel"; break;
                case engine::EffectType::SelfFaint: efType = "SelfFaint"; break;
            }
            effArr.push_back({
                {"type", efType},
                {"value", ef.value},
                {"status", std::string(engine::statusToString(ef.status))},
                {"chancePercent", ef.chancePercent},
                {"targetStat", std::string(engine::statTypeToString(ef.targetStat))},
                {"targetSelf", ef.targetSelf}
            });
        }
        mvObj["effects"] = effArr;
        movesArr.push_back(mvObj);
    }

    nlohmann::json out;
    out["species"] = speciesArr;
    out["moves"] = movesArr;
    return Napi::String::New(env, out.dump());
}

} // anonymous namespace

Napi::Object InitAll(Napi::Env env, Napi::Object exports) {
    BattleSessionWrap::Init(env, exports);
    exports.Set("loadData", Napi::Function::New(env, LoadData));
    exports.Set("generateTeam", Napi::Function::New(env, GenerateTeam));
    exports.Set("createBattle", Napi::Function::New(env, CreateBattle));
    exports.Set("estimateDamage", Napi::Function::New(env, EstimateDamage));
    exports.Set("buildTeam", Napi::Function::New(env, BuildTeam));
    exports.Set("getCatalog", Napi::Function::New(env, GetCatalog));
    return exports;
}

NODE_API_MODULE(pokemon_engine_binding, InitAll)
