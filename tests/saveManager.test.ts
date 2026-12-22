import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SAVE_FORMAT,
  SaveCorruptionError,
  SaveManager,
  SaveRegressionError,
  SaveVersionError,
  saveChecksum,
  type Migration,
  type SaveEnvelope,
} from '../src/world/SaveManager.js';
import { MemorySaveStorage } from '../src/world/storage.js';
import { createInitialWorld } from '../src/world/initialState.js';
import { recordWorldEvent } from '../src/world/schema.js';
import { stableStringify } from '../src/core/stableStringify.js';
import { migrations as realMigrations } from '../src/world/migrations.js';
import { SCHEMA_VERSION } from '../src/world/schema.js';

const fixedNow = () => '2026-12-22T00:00:00.000Z';

test('SaveManager salva e carrega o mundo preservando o estado exato', async () => {
  const storage = new MemorySaveStorage();
  const manager = new SaveManager({ storage, now: fixedNow });
  const world = createInitialWorld(42);
  await manager.save(world);
  const loaded = await manager.load();
  assert.ok(loaded);
  assert.equal(stableStringify(loaded), stableStringify(world));
  assert.equal(await manager.hasSave(), true);
});

test('SaveManager retorna null apenas quando não existe save', async () => {
  const manager = new SaveManager({ storage: new MemorySaveStorage() });
  assert.equal(await manager.load(), null);
});

test('SaveManager bloqueia regressão de tick, de histórico e de mundo (anti-reset)', async () => {
  const storage = new MemorySaveStorage();
  const manager = new SaveManager({ storage, now: fixedNow });
  const world = createInitialWorld(7);
  world.tick = 10;
  recordWorldEvent(world, { category: 'world', type: 'test', description: 'evento 1' });
  await manager.save(world);

  // Save inicial "zerado" depois de progresso.
  await assert.rejects(manager.save(createInitialWorld(7)), SaveRegressionError);

  // Tick menor.
  const backwards = structuredClone(world);
  backwards.tick = 5;
  // A validação de invariantes ou a trava anti-regressão rejeitam o tick menor.
  await assert.rejects(manager.save(backwards), /tick|Tick/);

  // Histórico truncado.
  const truncated = structuredClone(world);
  truncated.tick = 11;
  truncated.worldLog = [];
  await assert.rejects(manager.save(truncated), SaveRegressionError);

  // Histórico reescrito.
  const rewritten = structuredClone(world);
  rewritten.tick = 11;
  rewritten.worldLog[0].description = 'outra história';
  await assert.rejects(manager.save(rewritten), SaveRegressionError);

  // Outro mundo no mesmo slot.
  const otherWorld = createInitialWorld(8);
  otherWorld.tick = 11;
  await assert.rejects(manager.save(otherWorld), SaveRegressionError);

  // O save original continua intacto.
  const loaded = await manager.load();
  assert.equal(loaded?.tick, 10);
  assert.equal(loaded?.worldLog.length, 1);
});

test('SaveManager bloqueia ressurreição de instalação destruída, facção derrotada e líder morto', async () => {
  const storage = new MemorySaveStorage();
  const manager = new SaveManager({ storage, now: fixedNow });
  const world = createInitialWorld(9);
  world.tick = 20;
  const facility = world.infrastructure.facilities['plant-industrial'];
  facility.destroyed = true;
  facility.operational = false;
  facility.condition = 0;
  facility.destroyedAtTick = 15;
  world.factions.factions['iron-brotherhood'].leaderAlive = false;
  world.factions.factions['dock-syndicate'].defeated = true;
  world.factions.factions['dock-syndicate'].defeatedAtTick = 18;
  world.factions.factions['dock-syndicate'].atWarWith = [];
  await manager.save(world);

  const revivedFacility = structuredClone(world);
  revivedFacility.tick = 21;
  revivedFacility.infrastructure.facilities['plant-industrial'] = {
    ...facility,
    destroyed: false,
    condition: 0.8,
    operational: true,
    destroyedAtTick: null,
  };
  await assert.rejects(manager.save(revivedFacility), SaveRegressionError);

  const revivedFaction = structuredClone(world);
  revivedFaction.tick = 21;
  revivedFaction.factions.factions['dock-syndicate'].defeated = false;
  await assert.rejects(manager.save(revivedFaction), SaveRegressionError);

  const revivedLeader = structuredClone(world);
  revivedLeader.tick = 21;
  revivedLeader.factions.factions['iron-brotherhood'].leaderAlive = true;
  await assert.rejects(manager.save(revivedLeader), SaveRegressionError);
});

test('SaveManager mantém backup do save anterior e keeps progresso em saves sequenciais', async () => {
  const storage = new MemorySaveStorage();
  const manager = new SaveManager({ storage, now: fixedNow });
  const world = createInitialWorld(11);
  world.tick = 5;
  await manager.save(world);
  world.tick = 10;
  recordWorldEvent(world, { category: 'world', type: 'test', description: 'evento' });
  await manager.save(world);

  assert.ok(storage.files.has('world.save.prev.json'));
  const loaded = await manager.load();
  assert.equal(loaded?.tick, 10);
  assert.equal(loaded?.worldLog.length, 1);
});

test('SaveManager detecta arquivo adulterado (checksum) e não faz fallback silencioso', async () => {
  const storage = new MemorySaveStorage();
  const manager = new SaveManager({ storage, now: fixedNow });
  const world = createInitialWorld(13);
  world.tick = 3;
  await manager.save(world);

  const raw = storage.files.get('world.save.json')!;
  const envelope = JSON.parse(raw) as SaveEnvelope;
  (envelope.state as { politics: { budget: number } }).politics.budget = 999999;
  storage.files.set('world.save.json', JSON.stringify(envelope));

  await assert.rejects(manager.load(), SaveCorruptionError);
});

test('SaveManager rejeita save de versão mais nova que a suportada', async () => {
  const storage = new MemorySaveStorage();
  const world = createInitialWorld(14);
  const envelope = {
    format: SAVE_FORMAT,
    schemaVersion: 99,
    savedAt: fixedNow(),
    checksum: saveChecksum(world),
    state: world,
  };
  storage.files.set('world.save.json', JSON.stringify(envelope));
  const manager = new SaveManager({ storage });
  await assert.rejects(manager.load(), SaveVersionError);
});

test('SaveManager aplica migrações de schema em sequência e preserva o histórico', async () => {
  const storage = new MemorySaveStorage();
  const worldV1 = createInitialWorld(15);
  worldV1.tick = 4;
  recordWorldEvent(worldV1, { category: 'world', type: 'test', description: 'história preservada' });

  // Simula um save gravado na v0 (sem o campo schemaVersion).
  const stateV0 = structuredClone(worldV1) as unknown as Record<string, unknown>;
  delete (stateV0 as { schemaVersion?: number }).schemaVersion;
  const legacyEnvelope = {
    format: SAVE_FORMAT,
    schemaVersion: 0,
    savedAt: fixedNow(),
    checksum: saveChecksum(stateV0),
    state: stateV0,
  };
  storage.files.set('world.save.json', JSON.stringify(legacyEnvelope));

  // O estado v0 também não tem o estado do jogador (introduzido na v2): as migrações reais completam a cadeia.
  const stateWithoutPlayer = { ...stateV0 };
  delete (stateWithoutPlayer as { player?: unknown }).player;
  const legacyV0 = {
    format: SAVE_FORMAT,
    schemaVersion: 0,
    savedAt: fixedNow(),
    checksum: saveChecksum(stateWithoutPlayer),
    state: stateWithoutPlayer,
  };
  storage.files.set('world.save.json', JSON.stringify(legacyV0));

  const migrations: Migration[] = [
    {
      from: 0,
      to: 1,
      // A v0 não tinha estado do jogador; a v1 tinha apenas posição (a v1 -> v2 real adiciona o resto).
      migrate: (state) => ({ ...state, schemaVersion: 1, player: { x: 448, y: 448 } }),
    },
    ...realMigrations,
  ];
  const manager = new SaveManager({ storage, migrations });
  const loaded = await manager.load();
  assert.ok(loaded);
  assert.equal(loaded.schemaVersion, SCHEMA_VERSION);
  assert.equal(loaded.tick, 4);
  assert.equal(loaded.player.money, 120);
  assert.equal(loaded.player.health, 100);
  assert.equal(loaded.player.wanted, 0);
  assert.equal(loaded.player.contract, null);
  assert.equal(loaded.player.stats.shifts, 0);
  assert.equal(loaded.worldLog[0].description, 'história preservada');

  // Sem migração registrada, o carregamento falha explicitamente.
  const noMigrationManager = new SaveManager({ storage, migrations: [] });
  await assert.rejects(noMigrationManager.load(), SaveVersionError);
});
