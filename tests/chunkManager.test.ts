import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventBus } from '../src/core/EventBus.js';
import { CHUNK_GRID, DISTRICTS } from '../src/config/portoErebo.js';
import { ChunkManager } from '../src/world/ChunkManager.js';

function createManager(bus: EventBus, streamer?: { load: (c: unknown) => void; unload: (c: unknown) => void }) {
  const manager = new ChunkManager(bus, CHUNK_GRID, streamer as never);
  for (const district of DISTRICTS) manager.registerChunk(district.id, district.chunk.cx, district.chunk.cy);
  return manager;
}

test('ChunkManager carrega chunks por proximidade e define camadas FULL/STATISTICAL/DORMANT', () => {
  const bus = new EventBus();
  const manager = createManager(bus);
  const center = manager.chunkCenter(3, 3);
  manager.updateViewer(center.x, center.y);

  assert.equal(manager.getLayerForDistrict('downtown'), 'full');
  assert.equal(manager.getLayerForDistrict('harbor'), 'statistical');
  assert.equal(manager.getLayerForDistrict('industrial'), 'statistical');
  assert.equal(manager.getLayerOfChunk('3:3'), 'full');
  assert.equal(manager.getLoadedChunks().length, 3);
});

test('ChunkManager descarrega chunks distantes e emite eventos de ativação/desativação/mudança de camada', () => {
  const bus = new EventBus();
  const manager = createManager(bus);
  const activated: string[] = [];
  const deactivated: string[] = [];
  const layerChanges: string[] = [];
  bus.subscribe('chunk/activated', (event) => activated.push(`${event.chunkKey}:${event.layer}`));
  bus.subscribe('chunk/deactivated', (event) => deactivated.push(event.chunkKey));
  bus.subscribe('chunk/layer-changed', (event) => layerChanges.push(`${event.chunkKey}:${event.from}->${event.to}`));

  // Centro do distrito downtown.
  manager.updateViewer(448, 448);
  assert.deepEqual(activated, ['3:3:full', '2:5:statistical', '5:5:statistical']);

  // Move para o chunk (1,3): downtown sai de FULL para STATISTICAL e industrial sai do raio.
  manager.updateViewer(192, 448);
  assert.ok(layerChanges.includes('3:3:full->statistical'));
  assert.ok(deactivated.includes('5:5'));
  assert.equal(manager.getLayerForDistrict('industrial'), 'dormant');
  assert.equal(manager.getLayerForDistrict('downtown'), 'statistical');

  // Move para o canto (0,0): nada fica carregado.
  manager.updateViewer(64, 64);
  assert.equal(manager.getLoadedChunks().length, 0);
  assert.equal(manager.getLayerForDistrict('downtown'), 'dormant');
});

test('ChunkManager reage ao evento player/moved e aguarda streamer assíncrono', async () => {
  const bus = new EventBus();
  const loaded: string[] = [];
  const unloaded: string[] = [];
  const streamer = {
    load: async (chunk: { key: string }) => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      loaded.push(chunk.key);
    },
    unload: async (chunk: { key: string }) => {
      unloaded.push(chunk.key);
    },
  };
  const manager = createManager(bus, streamer as never);
  bus.publish('player/moved', { x: 448, y: 448 });
  await manager.waitForIdle();
  assert.deepEqual(loaded.sort(), ['2:5', '3:3', '5:5']);

  bus.publish('player/moved', { x: 64, y: 64 });
  await manager.waitForIdle();
  assert.deepEqual(unloaded.sort(), ['2:5', '3:3', '5:5']);
});

test('ChunkManager rejeita chunks fora da grade ou duplicados', () => {
  const bus = new EventBus();
  const manager = createManager(bus);
  assert.throws(() => manager.registerChunk('downtown', 3, 3), /já registrado/);
  assert.throws(() => manager.registerChunk('downtown', -1, 0), /fora da grade/);
  assert.throws(() => manager.registerChunk('downtown', CHUNK_GRID.gridWidth, 0), /fora da grade/);
});
