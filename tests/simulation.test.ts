import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SimulationEngine } from '../src/systems/SimulationEngine.js';
import { createInitialWorld } from '../src/world/initialState.js';
import { assertValidWorldState, collectWorldStateProblems } from '../src/world/schema.js';
import { SaveManager } from '../src/world/SaveManager.js';
import { MemorySaveStorage } from '../src/world/storage.js';
import { stableStringify } from '../src/core/stableStringify.js';

test('Os 4 pilares se conectam pelo EventBus e o mundo permanece íntegro por 200 ticks', async () => {
  const state = createInitialWorld(20261222);
  const engine = new SimulationEngine({ state });
  const seen = new Set<string>();
  const track = (type: string) => {
    engine.bus.subscribe(type as never, () => seen.add(type));
  };
  for (const type of [
    'economy/price-changed',
    'economy/tax-revenue',
    'politics/approval-changed',
    'faction/action',
    'faction/territory-changed',
    'infra/facility-damaged',
  ]) {
    track(type);
  }

  let previousLogLength = 0;
  for (let step = 0; step < 200; step += 1) {
    await engine.tick(1);
    assert.ok(state.worldLog.length >= previousLogLength, 'histórico nunca pode encolher');
    previousLogLength = state.worldLog.length;
  }

  assert.deepEqual(collectWorldStateProblems(state), []);
  assert.equal(state.tick, 200);
  assert.ok(state.worldLog.length > 0, 'o mundo deve gerar história');
  assert.ok(seen.has('economy/price-changed'));
  assert.ok(seen.has('economy/tax-revenue'));
  assert.ok(seen.has('politics/approval-changed'));
  assert.ok(seen.has('faction/action'));
  for (const district of Object.values(state.economy.districts)) {
    for (const market of Object.values(district.markets)) {
      assert.ok(market.stock >= 0 && market.stock <= market.capacity);
      assert.ok(Number.isFinite(market.price) && market.price > 0);
    }
  }
  engine.dispose();
});

test('A simulação é determinística: mesma seed + mesmos ticks = mesmo estado', async () => {
  const stateA = createInitialWorld(777);
  const stateB = createInitialWorld(777);
  const engineA = new SimulationEngine({ state: stateA });
  const engineB = new SimulationEngine({ state: stateB });
  await engineA.tick(150);
  await engineB.tick(150);
  assert.equal(stableStringify(stateA), stableStringify(stateB));
  engineA.dispose();
  engineB.dispose();
});

test('Salvar, carregar e continuar produz o mesmo mundo que rodar direto (zero reset)', async () => {
  const original = createInitialWorld(4242);
  const engineA = new SimulationEngine({ state: original });
  await engineA.tick(90);

  const storage = new MemorySaveStorage();
  const saveManager = new SaveManager({ storage });
  await saveManager.save(original);
  const loaded = await saveManager.load();
  assert.ok(loaded);

  const resumedEngine = new SimulationEngine({ state: loaded });
  await resumedEngine.tick(60);
  await engineA.tick(60);

  assert.equal(stableStringify(loaded), stableStringify(original));
  assert.equal(loaded.worldLog.length, original.worldLog.length);
  engineA.dispose();
  resumedEngine.dispose();
});

test('Tentativa de resetar o mundo depois de progresso é bloqueada pelo SaveManager', async () => {
  const storage = new MemorySaveStorage();
  const saveManager = new SaveManager({ storage });
  const state = createInitialWorld(99);
  const engine = new SimulationEngine({ state, saveManager, autosaveEveryTicks: 50 });
  await engine.tick(120);
  const saved = await saveManager.load();
  assert.ok(saved);
  assert.equal(saved.tick, 100, 'autosave gravou no tick 100');

  // Alguém tenta salvar o mundo recém-criado por cima do progresso.
  await assert.rejects(saveManager.save(createInitialWorld(99)), /histórico|Tick/i);
  engine.dispose();
});

test('Reação em cadeia: sabotagem danifica infraestrutura, derruba aprovação e destrói permanentemente', async () => {
  const state = createInitialWorld(5);
  const engine = new SimulationEngine({ state });
  const harborApprovalBefore = state.politics.approval.harbor;

  // Política: sabotagem em facility de energia do Porto.
  engine.bus.publish('faction/action', {
    factionId: 'dock-syndicate',
    kind: 'sabotage',
    districtId: 'harbor',
    intensity: 1,
    facilityId: 'grid-harbor',
  });
  assert.ok(state.infrastructure.facilities['grid-harbor'].condition < 0.9, 'facility deve ser danificada');
  assert.ok(state.politics.approval.harbor < harborApprovalBefore, 'aprovação deve cair após sabotagem');

  // Sabotagens repetidas destroem a instalação, registram histórico e derrubam o serviço.
  for (let index = 0; index < 6; index += 1) {
    engine.bus.publish('faction/action', {
      factionId: 'iron-brotherhood',
      kind: 'sabotage',
      districtId: 'harbor',
      intensity: 1,
      facilityId: 'grid-harbor',
    });
  }
  const facility = state.infrastructure.facilities['grid-harbor'];
  assert.equal(facility.destroyed, true);
  assert.equal(facility.condition, 0);
  assert.equal(facility.operational, false);
  assert.ok(state.infrastructure.districts.harbor.services.power < 0.5, 'serviço de energia deve cair');
  assert.equal(state.infrastructure.districts.harbor.outageActive.power, true);
  assert.ok(state.worldLog.some((entry) => entry.type === 'facility-destroyed'));
  assert.ok(state.worldLog.some((entry) => entry.type === 'outage-started'));

  // Orçamento de reparo não traz instalação destruída de volta (destruição permanente).
  engine.bus.publish('politics/budget-allocated', { districtId: 'harbor', amount: 100000, purpose: 'infrastructure' });
  assert.equal(state.infrastructure.facilities['grid-harbor'].destroyed, true);
  assert.equal(state.infrastructure.facilities['grid-harbor'].condition, 0);
  assertValidWorldState(state);
  engine.dispose();
});

test('Reação em cadeia: roubo reduz estoque, guerra interrompe comércio e lei anticrime enfraquece facções', async () => {
  const state = createInitialWorld(6);
  const engine = new SimulationEngine({ state });

  const goodsBefore = state.economy.districts.downtown.markets.goods.stock;
  engine.bus.publish('faction/action', {
    factionId: 'dock-syndicate',
    kind: 'robbery',
    districtId: 'downtown',
    intensity: 1,
  });
  assert.ok(state.economy.districts.downtown.markets.goods.stock < goodsBefore, 'roubo deve reduzir estoque');

  // Guerra declarada: rotas entram em disrupção; o fim da guerra normaliza.
  engine.bus.publish('faction/war-declared', {
    attacker: 'dock-syndicate',
    defender: 'iron-brotherhood',
    districtId: 'harbor',
  });
  state.factions.factions['dock-syndicate'].atWarWith.push('iron-brotherhood');
  state.factions.factions['iron-brotherhood'].atWarWith.push('dock-syndicate');
  assert.ok(state.economy.routes.every((route) => route.disruption === 'war'));

  state.factions.factions['dock-syndicate'].atWarWith = [];
  state.factions.factions['iron-brotherhood'].atWarWith = [];
  engine.bus.publish('faction/war-ended', {
    winner: 'dock-syndicate',
    loser: 'iron-brotherhood',
    districtId: 'harbor',
  });
  assert.ok(state.economy.routes.every((route) => route.disruption === null));

  // Lei anticrime: facções perdem caixa e influência.
  const faction = state.factions.factions['dock-syndicate'];
  const treasuryBefore = faction.treasury;
  const influenceBefore = faction.influence;
  engine.bus.publish('politics/law-enacted', {
    lawId: 'law-antiCrime-downtown-1',
    kind: 'antiCrime',
    districtId: 'downtown',
  });
  assert.ok(faction.treasury < treasuryBefore);
  assert.ok(faction.influence < influenceBefore);
  engine.dispose();
});

test('Crime persistente gera lei dinâmica de repressão e orçamento financia reparo', async () => {
  const state = createInitialWorld(8);
  const engine = new SimulationEngine({ state });
  state.politics.recentCrime.downtown = 5;
  state.politics.budget = 5000;
  state.infrastructure.facilities['water-industrial'].condition = 0.3;
  state.infrastructure.districts.industrial.services.water = 0.3;
  await engine.tick(1);
  assert.ok(
    state.politics.laws.some((law) => law.kind === 'antiCrime' && law.districtId === 'downtown'),
    'lei anticrime deve ser promulgada',
  );
  assert.ok(state.politics.laws.some((law) => law.kind === 'antiCrime'));
  // O orçamento público é alocado e a infraestrutura é reparada pelo sistema de infraestrutura.
  assert.ok(state.infrastructure.facilities['water-industrial'].condition > 0.3, 'instalação danificada deve ser reparada');
  assert.ok(state.politics.budget < 5000, 'orçamento deve ser gasto no reparo');
  engine.dispose();
});

test('Streaming: mover o jogador muda a camada de simulação dos distritos', async () => {
  const state = createInitialWorld(10);
  const engine = new SimulationEngine({ state });
  assert.equal(engine.chunks.getLayerForDistrict('downtown'), 'full');
  assert.equal(engine.chunks.getLayerForDistrict('industrial'), 'statistical');

  await engine.movePlayer(64, 64);
  assert.equal(engine.chunks.getLayerForDistrict('downtown'), 'dormant');
  assert.equal(engine.chunks.getLayerForDistrict('industrial'), 'dormant');
  assert.equal(engine.chunks.getLayerForDistrict('harbor'), 'dormant');

  // A simulação continua rodando mesmo com tudo em camada DORMANT (facções agem longe do jogador).
  const logBefore = state.worldLog.length;
  await engine.tick(160);
  assert.ok(state.worldLog.length >= logBefore);
  assert.deepEqual(collectWorldStateProblems(state), []);
  engine.dispose();
});
