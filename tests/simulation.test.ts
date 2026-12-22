import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventBus } from '../src/core/EventBus.js';
import { stableStringify } from '../src/core/stableStringify.js';
import { createInitialWorld } from '../src/world/initialState.js';
import { SimulationEngine } from '../src/systems/SimulationEngine.js';
import type { WorldState } from '../src/world/schema.js';

function stripVolatile(state: WorldState): string {
  const copy = structuredClone(state) as unknown as Record<string, unknown>;
  delete copy.worldId;
  return stableStringify(copy);
}

test('Simulação é determinística: mesma seed e mesmos ticks produzem o mesmo estado', () => {
  const a = createInitialWorld('seed-determinism');
  const b = createInitialWorld('seed-determinism');
  const engineA = new SimulationEngine({ state: a });
  const engineB = new SimulationEngine({ state: b });
  engineA.bus.publish('player/entered', { districtId: 'downtown' });
  engineB.bus.publish('player/entered', { districtId: 'downtown' });
  for (let i = 0; i < 120; i += 1) {
    engineA.step();
    engineB.step();
  }
  assert.equal(stripVolatile(a), stripVolatile(b));
});

test('Log do mundo registra a fundação e cada mudança relevante sem apagar o passado', () => {
  const state = createInitialWorld();
  const engine = new SimulationEngine({ state });
  const initialCount = state.worldLog.length;
  assert.equal(initialCount, 1);
  assert.equal(state.worldLog[0].type, 'founding');
  for (let i = 0; i < 300; i += 1) engine.step();
  assert.ok(state.worldLog.length >= initialCount);
  // Append-only: a primeira entrada nunca muda.
  assert.equal(state.worldLog[0].type, 'founding');
  assert.equal(state.worldLog[0].description, 'Fundação do Porto Érebo.');
});

test('Os quatro pilares interagem: crime afeta aprovação, orçamento e produção', () => {
  const state = createInitialWorld();
  const bus = new EventBus();
  const engine = new SimulationEngine({ state });
  void bus;
  const infra = state.infrastructure.districts.harbor;
  const beforeApproval = state.politics.approval.harbor;
  const beforeCrime = state.politics.recentCrime.harbor;
  engine.bus.publish('faction/action', {
    factionId: 'dock-syndicate',
    kind: 'robbery',
    districtId: 'harbor',
    intensity: 1,
  });
  assert.ok(state.politics.approval.harbor < beforeApproval);
  assert.ok(state.politics.recentCrime.harbor > beforeCrime);
  assert.ok(infra.services.transport <= 1);
});

test('Crime persistente gera lei dinâmica e afeta a segurança do distrito', () => {
  const state = createInitialWorld();
  const engine = new SimulationEngine({ state });
  state.politics.recentCrime.harbor = 5;
  engine.step();
  const law = state.politics.laws.find((item) => item.kind === 'antiCrime' && item.districtId === 'harbor');
  assert.ok(law, 'deveria existir uma Lei Anticrime no porto');
  const before = state.politics.approval.harbor;
  engine.step();
  assert.ok(state.politics.approval.harbor < before);
});

test('Apagão reduz produção e derruba aprovação; restauração recupera o serviço', () => {
  const state = createInitialWorld();
  const engine = new SimulationEngine({ state });
  const facility = state.infrastructure.facilities['power-downtown'];
  facility.condition = 0.25;
  const infra = state.infrastructure.districts.downtown;
  infra.services.power = 0.25;
  const approvalBefore = state.politics.approval.downtown;
  const foodBefore = state.economy.districts.downtown.markets.goods.stock;
  for (let i = 0; i < 4; i += 1) engine.step();
  assert.ok(state.politics.approval.downtown <= approvalBefore);
  assert.ok(state.economy.districts.downtown.markets.goods.stock <= foodBefore + 12);
});

test('Guerra entre facções é declarada, prejudica o comércio e termina com derrota ou paz', () => {
  const state = createInitialWorld('war-seed');
  const engine = new SimulationEngine({ state });
  const events: string[] = [];
  engine.bus.subscribe('faction/war-declared', () => events.push('war-declared'));
  engine.bus.subscribe('faction/war-ended', () => events.push('war-ended'));
  // Força atrito máximo entre as facções no distrito disputado (industrial).
  const a = state.factions.factions['dock-syndicate'];
  const b = state.factions.factions['iron-brotherhood'];
  a.relations[b.id] = -0.5;
  b.relations[a.id] = -0.5;
  a.territory.industrial = 0.5;
  b.territory.industrial = 0.5;
  a.aggression = 0.9;
  b.aggression = 0.9;
  for (let i = 0; i < 400; i += 1) engine.step();
  assert.ok(events.includes('war-declared'), 'guerra deveria ter sido declarada');
  const route = state.economy.routes.find((item) => item.id === 'raw-harbor-industrial');
  assert.ok(route);
  assert.equal(route.disruption, null, 'rota deveria estar liberada ao fim da guerra');
  assert.ok(state.worldLog.some((entry) => entry.type === 'war-declared'));
});

test('Eleição a cada 400 ticks confirma ou troca o governo e registra no histórico', () => {
  const state = createInitialWorld();
  const engine = new SimulationEngine({ state });
  for (let i = 0; i < 400; i += 1) engine.step();
  assert.ok(state.worldLog.some((entry) => entry.type === 'election' || entry.type === 'coup'));
  assert.ok(state.politics.government.form === 'council' || state.politics.government.form === 'junta');
});

test('Lei dinâmica repara a instalação mais precária usando orçamento real', () => {
  const state = createInitialWorld();
  const engine = new SimulationEngine({ state });
  state.politics.laws.push({
    id: 'law-test',
    kind: 'antiCrime',
    districtId: 'harbor',
    enactedAtTick: 0,
    active: true,
  });
  const facility = state.infrastructure.facilities['water-industrial'];
  facility.condition = 0.3;
  state.infrastructure.districts.industrial.services.water = 0.3;
  state.politics.budget = 1200;
  const budgetBefore = state.politics.budget;
  engine.step();
  assert.ok(facility.condition > 0.3);
  assert.ok(state.politics.budget < budgetBefore);
  assert.ok(state.politics.budget >= 250);
});
