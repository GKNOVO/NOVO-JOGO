import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SaveManager } from '../src/world/SaveManager.js';
import { MemorySaveStorage } from '../src/world/storage.js';
import { createInitialWorld } from '../src/world/initialState.js';
import { migrations } from '../src/world/migrations.js';
import { SCHEMA_VERSION, stableStringify } from '../src/world/schema.js';
import { EventBus } from '../src/core/EventBus.js';
import { WorldState } from '../src/world/schema.js';

test('SaveManager salva e carrega preservando o estado exato', async () => {
  const storage = new MemorySaveStorage();
  const manager = new SaveManager({ storage, slot: 'main', migrations });
  const state = createInitialWorld();
  state.tick = 12;
  state.economy.districts.downtown.markets.food.stock = 17.25;
  state.politics.approval.downtown = 0.63;
  await manager.save(state);

  const loaded = await manager.load();
  assert.ok(loaded);
  assert.equal(loaded.tick, 12);
  assert.equal(loaded.economy.districts.downtown.markets.food.stock, 17.25);
  assert.equal(loaded.politics.approval.downtown, 0.63);
  assert.equal(stableStringify(loaded), stableStringify(state));
});

test('SaveManager retorna null quando não existe save (sem inventar estado)', async () => {
  const storage = new MemorySaveStorage();
  const manager = new SaveManager({ storage, slot: 'main', migrations });
  assert.equal(await manager.load(), null);
});

test('SaveManager rejeita save corrompido (checksum inválido)', async () => {
  const storage = new MemorySaveStorage();
  const manager = new SaveManager({ storage, slot: 'main', migrations });
  const state = createInitialWorld();
  await manager.save(state);

  const raw = await storage.read('main.save.json');
  assert.ok(raw);
  const tampered = raw.replace('"tick":0', '"tick":999');
  assert.notEqual(tampered, raw);
  await storage.write('main.save.json', tampered);
  await assert.rejects(() => manager.load(), /checksum|corrompido/i);
});

test('SaveManager grava backup do save anterior antes de sobrescrever', async () => {
  const storage = new MemorySaveStorage();
  const manager = new SaveManager({ storage, slot: 'main', migrations });
  const state = createInitialWorld();
  state.tick = 5;
  await manager.save(state);
  state.tick = 6;
  await manager.save(state);

  const backup = await storage.read('main.save.prev.json');
  assert.ok(backup);
  const previous = JSON.parse(backup);
  assert.equal(previous.state.tick, 5);
  const current = await manager.load();
  assert.equal(current?.tick, 6);
});

test('SaveManager usa backup se o arquivo principal estiver ausente e não perde o estado', async () => {
  const storage = new MemorySaveStorage();
  const manager = new SaveManager({ storage, slot: 'main', migrations });
  const state = createInitialWorld();
  state.tick = 3;
  await manager.save(state);
  state.tick = 4;
  await manager.save(state);
  await storage.remove('main.save.json');

  const recovered = await manager.load();
  assert.ok(recovered);
  assert.equal(recovered.tick, 4);
});

test('SaveManager bloqueia regressão: tick menor que o último save conhecido', async () => {
  const storage = new MemorySaveStorage();
  const manager = new SaveManager({ storage, slot: 'main', migrations });
  const state = createInitialWorld();
  state.tick = 20;
  await manager.save(state);
  state.tick = 10;
  await assert.rejects(() => manager.save(state), /tick|regress/i);
});

test('SaveManager bloqueia truncamento ou reescrita do histórico do mundo', async () => {
  const storage = new MemorySaveStorage();
  const manager = new SaveManager({ storage, slot: 'main', migrations });
  const state = createInitialWorld();
  state.worldLog.push({
    id: 'evt-test',
    tick: 0,
    category: 'system',
    type: 'founding',
    description: 'Porto Érebo fundado.',
    data: {},
  });
  await manager.save(state);

  const truncated = structuredClone(state);
  truncated.worldLog = [];
  await assert.rejects(() => manager.save(truncated), /histórico|worldLog|truncad/i);

  const rewritten = structuredClone(state);
  rewritten.worldLog[0].description = 'Fundação apagada.';
  await assert.rejects(() => manager.save(rewritten), /histórico|worldLog|reescrit/i);
});

test('SaveManager bloqueia save de outra instalação (worldId diferente)', async () => {
  const storage = new MemorySaveStorage();
  const manager = new SaveManager({ storage, slot: 'main', migrations });
  const state = createInitialWorld();
  state.tick = 5;
  await manager.save(state);
  state.worldId = 'another-world';
  state.tick = 6;
  await assert.rejects(() => manager.save(state), /worldId|instalação/i);
});

test('SaveManager detecta save de versão futura e recusa carregar', async () => {
  const storage = new MemorySaveStorage();
  const manager = new SaveManager({ storage, slot: 'main', migrations });
  const state = createInitialWorld();
  await manager.save(state);
  const raw = await storage.read('main.save.json');
  assert.ok(raw);
  const envelope = JSON.parse(raw);
  envelope.schemaVersion = SCHEMA_VERSION + 5;
  await storage.write('main.save.json', JSON.stringify(envelope));
  await assert.rejects(() => manager.load(), /futura|future/i);
});

test('SaveManager bloqueia facção derrotada voltando à ativa e líder morto revivendo', async () => {
  const storage = new MemorySaveStorage();
  const manager = new SaveManager({ storage, slot: 'main', migrations });
  const state = createInitialWorld();
  state.tick = 30;
  state.factions.factions['iron-brotherhood'].defeated = true;
  state.factions.factions['iron-brotherhood'].defeatedAtTick = 30;
  state.factions.factions['dock-syndicate'].leaderAlive = false;
  await manager.save(state);

  const revivedFaction = structuredClone(state);
  revivedFaction.tick = 31;
  revivedFaction.factions.factions['iron-brotherhood'].defeated = false;
  await assert.rejects(() => manager.save(revivedFaction), /derrotada|reviv|defeated/i);

  const revivedLeader = structuredClone(state);
  revivedLeader.tick = 31;
  revivedLeader.factions.factions['dock-syndicate'].leaderAlive = true;
  await assert.rejects(() => manager.save(revivedLeader), /líder|leader/i);
});

test('SaveManager bloqueia instalação destruída reaparecendo', async () => {
  const storage = new MemorySaveStorage();
  const manager = new SaveManager({ storage, slot: 'main', migrations });
  const state = createInitialWorld();
  state.tick = 30;
  const facilityId = 'water-industrial';
  state.infrastructure.facilities[facilityId].destroyed = true;
  state.infrastructure.facilities[facilityId].condition = 0;
  await manager.save(state);

  const rebuilt = structuredClone(state);
  rebuilt.tick = 31;
  rebuilt.infrastructure.facilities[facilityId].destroyed = false;
  rebuilt.infrastructure.facilities[facilityId].condition = 0.5;
  await assert.rejects(() => manager.save(rebuilt), /destruída|destroyed|instalação/i);
});

test('SaveManager aplica cadeia de migrações e preserva saves antigos', async () => {
  const storage = new MemorySaveStorage();
  const legacyState = createInitialWorld() as unknown as Record<string, unknown>;
  const legacyEnvelope = {
    format: 'zero-sum-save',
    schemaVersion: 0,
    savedAt: new Date().toISOString(),
    state: { ...legacyState, legacyMarker: true, lastActionAt: 0 },
  };
  // Save v0 não tinha checksum nem envelope completo: a migração deve preencher os campos.
  await storage.write('main.save.json', JSON.stringify(legacyEnvelope));
  const manager = new SaveManager({ storage, slot: 'main', migrations });
  const loaded = await manager.load();
  assert.ok(loaded);
  assert.equal(loaded.tick, 0);
  assert.equal(loaded.schemaVersion, SCHEMA_VERSION);
  assert.equal(stableStringify(loaded), stableStringify(createInitialWorld()));
});

test('SaveManager rejeita envelope com formato inválido', async () => {
  const storage = new MemorySaveStorage();
  await storage.write('main.save.json', JSON.stringify({ format: 'other', schemaVersion: 1, state: {} }));
  const manager = new SaveManager({ storage, slot: 'main', migrations });
  await assert.rejects(() => manager.load(), /formato/i);
});

// A linha acima testa o caminho de rejeição; o teste seguinte garante que o estado
// continua íntegro após uma falha de save (nada é sobrescrito pela metade).
test('SaveManager não altera o save quando um save inválido é rejeitado', async () => {
  const storage = new MemorySaveStorage();
  const manager = new SaveManager({ storage, slot: 'main', migrations });
  const state = createInitialWorld();
  state.tick = 10;
  await manager.save(state);
  const before = await storage.read('main.save.json');

  const invalid = structuredClone(state);
  invalid.tick = 9;
  await assert.rejects(() => manager.save(invalid));
  const after = await storage.read('main.save.json');
  assert.equal(after, before);
});

void EventBus;
void WorldState;
