import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SimulationEngine } from '../src/systems/SimulationEngine.js';
import { createInitialWorld } from '../src/world/initialState.js';
import { SaveManager, SAVE_FORMAT, saveChecksum } from '../src/world/SaveManager.js';
import { MemorySaveStorage } from '../src/world/storage.js';
import { migrations } from '../src/world/migrations.js';
import { SCHEMA_VERSION, collectWorldStateProblems } from '../src/world/schema.js';
import { createCityLayout, isBlocked } from '../src/config/cityLayout.js';
import {
  BRIBE_COST,
  DELIVERY_REWARD,
  HEAL_COST,
  SABOTAGE_REWARD,
  WORK_COOLDOWN_TICKS,
  WORK_WAGE,
  type ActionResult,
} from '../src/systems/PlayerSystem.js';

function placeAt(engine: SimulationEngine, poiId: string): void {
  const poi = engine.player.findPoi(poiId);
  assert.ok(poi, `POI ${poiId} deve existir`);
  engine.state.player.x = poi.x;
  engine.state.player.y = poi.y;
}

test('Layout urbano é determinístico, os POIs existem e o spawn fica livre', () => {
  const a = createCityLayout(20261222);
  const b = createCityLayout(20261222);
  assert.deepEqual(a, b);
  assert.equal(a.pois.length, 24, '3 distritos x (4 civis + 4 instalações)');
  assert.ok(a.buildings.length > 100);
  assert.equal(isBlocked(a, 448, 448), false, 'o jogador nasce em uma interseção livre');
  const building = a.buildings[0];
  assert.equal(isBlocked(a, building.x + building.w / 2, building.y + building.h / 2), true);
  assert.equal(isBlocked(a, 4, 700), true, 'o mar bloqueia a passagem');
});

test('Trabalho paga da verba pública, respeita cooldown e não cria dinheiro', async () => {
  const state = createInitialWorld(31);
  const engine = new SimulationEngine({ state });
  placeAt(engine, 'job-downtown');
  const budgetBefore = state.politics.budget;
  const moneyBefore = state.player.money;

  const first = engine.player.perform('job-downtown', 'work') as ActionResult;
  assert.equal(first.ok, true, first.message);
  assert.equal(state.politics.budget, budgetBefore - WORK_WAGE);
  assert.equal(state.player.money, moneyBefore + WORK_WAGE);

  const fast = engine.player.perform('job-downtown', 'work');
  assert.equal(fast.ok, false, 'cooldown bloqueia turno seguido');
  await engine.tick(WORK_COOLDOWN_TICKS);
  const second = engine.player.perform('job-downtown', 'work');
  assert.equal(second.ok, true, second.message);
  assert.equal(state.player.stats.shifts, 2);
  assert.deepEqual(collectWorldStateProblems(state), []);
  engine.dispose();
});

test('Assalto: o dinheiro sai do caixa da facção, o crime derruba aprovação e fica no histórico', async () => {
  const state = createInitialWorld(32);
  const engine = new SimulationEngine({ state });
  placeAt(engine, 'market-downtown');
  const buyer = engine.player.dominantFaction('downtown');
  assert.ok(buyer);
  const treasuryBefore = buyer.treasury;
  const moneyBefore = state.player.money;
  const approvalBefore = state.politics.approval.downtown;
  const logBefore = state.worldLog.length;
  const moneySupplyBefore = state.player.money + state.politics.budget + buyer.treasury;

  const result = engine.player.perform('market-downtown', 'rob');
  assert.equal(result.ok, true, result.message);
  assert.ok(state.player.money > moneyBefore);
  assert.ok(buyer.treasury < treasuryBefore, 'a facção compradora paga o saque');
  assert.ok(state.player.wanted > 1, 'crime aumenta o nível de procurado');
  assert.ok(state.politics.approval.downtown < approvalBefore, 'crime derruba a aprovação');
  assert.ok(state.politics.recentCrime.downtown >= 1.2);
  assert.equal(state.worldLog.length, logBefore + 1);
  assert.equal(state.worldLog[state.worldLog.length - 1].category, 'player');
  // O dinheiro do saque veio do caixa da facção (sem criação de dinheiro).
  const moneySupplyAfter = state.player.money + state.politics.budget + buyer.treasury;
  assert.ok(Math.abs(moneySupplyAfter - moneySupplyBefore) < 0.01);

  await engine.tick(1);
  assert.equal(engine.player.perform('market-downtown', 'rob').ok, false, 'cooldown do mercado');
  engine.dispose();
});

test('Ferimento, atendimento hospitalar e suborno têm custo e destino rastreáveis', async () => {
  const state = createInitialWorld(33);
  const engine = new SimulationEngine({ state });
  placeAt(engine, 'hospital-downtown');
  state.player.health = 40;
  state.player.money = 100;
  const budgetBefore = state.politics.budget;
  const heal = engine.player.perform('hospital-downtown', 'heal');
  assert.equal(heal.ok, true, heal.message);
  assert.equal(state.player.health, 100);
  assert.equal(state.player.money, 100 - HEAL_COST);
  assert.equal(state.politics.budget, budgetBefore + HEAL_COST);

  placeAt(engine, 'faction-downtown');
  state.player.wanted = 2;
  const corruptionBefore = state.politics.corruption;
  const bribe = engine.player.perform('faction-downtown', 'bribe');
  assert.equal(bribe.ok, true, bribe.message);
  assert.equal(state.player.wanted, 1);
  assert.equal(state.player.money, 100 - HEAL_COST - BRIBE_COST);
  assert.ok(state.politics.corruption > corruptionBefore);
  assert.deepEqual(collectWorldStateProblems(state), []);
  engine.dispose();
});

test('Contrato de entrega: aceitar, viajar até o destino e receber da prefeitura', async () => {
  const state = createInitialWorld(34);
  const engine = new SimulationEngine({ state });
  placeAt(engine, 'job-downtown');
  const accepted = engine.player.perform('job-downtown', 'accept-delivery');
  assert.equal(accepted.ok, true, accepted.message);
  const contract = state.player.contract;
  assert.ok(contract && contract.kind === 'delivery');
  assert.notEqual(contract.districtId, 'downtown');

  const moneyBefore = state.player.money;
  const budgetBefore = state.politics.budget;
  placeAt(engine, `job-${contract.districtId}`);
  const delivered = engine.player.perform(`job-${contract.districtId}`, 'deliver');
  assert.equal(delivered.ok, true, delivered.message);
  assert.equal(state.player.contract, null);
  assert.equal(state.player.money, moneyBefore + DELIVERY_REWARD);
  assert.equal(state.politics.budget, budgetBefore - DELIVERY_REWARD);
  assert.ok(state.worldLog.some((entry) => entry.type === 'player-delivery'));

  // Contrato expira se o jogador demorar demais.
  placeAt(engine, 'job-downtown');
  engine.player.perform('job-downtown', 'accept-delivery');
  assert.ok(state.player.contract);
  await engine.tick(181);
  assert.equal(state.player.contract, null, 'contrato expirado é limpo');
  engine.dispose();
});

test('Contrato de sabotagem: a facção paga, a instalação é danificada pelo mesmo evento das facções', async () => {
  const state = createInitialWorld(35);
  const engine = new SimulationEngine({ state });
  placeAt(engine, 'faction-downtown');
  const accepted = engine.player.perform('faction-downtown', 'accept-sabotage');
  assert.equal(accepted.ok, true, accepted.message);
  const contract = state.player.contract;
  assert.ok(contract && contract.kind === 'sabotage' && contract.facilityId);
  const issuer = state.factions.factions[contract.issuer];
  assert.ok(issuer);
  const facility = state.infrastructure.facilities[contract.facilityId];
  const conditionBefore = facility.condition;
  const treasuryBefore = issuer.treasury;
  const moneyBefore = state.player.money;
  const approvalBefore = state.politics.approval[facility.districtId];

  placeAt(engine, `facility-${contract.facilityId}`);
  const done = engine.player.perform(`facility-${contract.facilityId}`, 'sabotage');
  assert.equal(done.ok, true, done.message);
  assert.ok(facility.condition < conditionBefore, 'instalação danificada');
  assert.equal(state.player.contract, null);
  assert.equal(state.player.money, moneyBefore + SABOTAGE_REWARD);
  assert.equal(issuer.treasury, treasuryBefore - SABOTAGE_REWARD);
  assert.ok(state.player.wanted > 1.5);
  assert.ok(state.politics.approval[facility.districtId] < approvalBefore);
  assert.ok(state.worldLog.some((entry) => entry.type === 'player-sabotage'));
  assert.deepEqual(collectWorldStateProblems(state), []);
  engine.dispose();
});

test('Ação à distância é recusada', () => {
  const state = createInitialWorld(36);
  const engine = new SimulationEngine({ state });
  // Jogador no spawn do Centro (448, 448); o mercado fica no quarteirão diagonal, longe.
  const result = engine.player.perform('market-downtown', 'rob');
  assert.equal(result.ok, false);
  assert.match(result.message, /longe/);
  engine.dispose();
});

test('Migração real v1 -> v2 preserva o mundo e adiciona o estado do jogador com padrões', async () => {
  const storage = new MemorySaveStorage();
  const legacy = createInitialWorld(37) as unknown as Record<string, unknown>;
  legacy.tick = 12;
  const legacyPlayer = legacy.player as Record<string, unknown>;
  delete legacyPlayer.money;
  delete legacyPlayer.health;
  delete legacyPlayer.wanted;
  delete legacyPlayer.contract;
  delete legacyPlayer.workReadyAtTick;
  delete legacyPlayer.robReadyAtTick;
  delete legacyPlayer.stats;
  legacy.schemaVersion = 1;
  const envelope = {
    format: SAVE_FORMAT,
    schemaVersion: 1,
    savedAt: '2026-12-22T00:00:00.000Z',
    checksum: saveChecksum(legacy),
    state: legacy,
  };
  storage.files.set('world.save.json', JSON.stringify(envelope));

  const manager = new SaveManager({ storage, migrations });
  const loaded = await manager.load();
  assert.ok(loaded);
  assert.equal(loaded.schemaVersion, SCHEMA_VERSION);
  assert.equal(loaded.tick, 12);
  assert.equal(loaded.player.x, 448);
  assert.equal(loaded.player.money, 120);
  assert.equal(loaded.player.health, 100);
  assert.equal(loaded.player.wanted, 0);
  assert.equal(loaded.player.contract, null);
  assert.deepEqual(collectWorldStateProblems(loaded), []);
});
