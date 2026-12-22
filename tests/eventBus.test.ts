import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventBus } from '../src/core/EventBus.js';

test('EventBus entrega payload e meta aos inscritos e permite cancelar inscrição', () => {
  const bus = new EventBus();
  const received: Array<{ tick: number; sequence: number; type: string }> = [];
  const unsubscribe = bus.subscribe('world/tick', (payload, meta) => {
    received.push({ tick: payload.tick, sequence: meta.sequence, type: meta.type });
  });

  bus.publish('world/tick', { tick: 1 });
  bus.publish('world/tick', { tick: 2 });
  unsubscribe();
  bus.publish('world/tick', { tick: 3 });

  assert.deepEqual(received, [
    { tick: 1, sequence: 1, type: 'world/tick' },
    { tick: 2, sequence: 2, type: 'world/tick' },
  ]);
  assert.equal(bus.listenerCount('world/tick'), 0);
});

test('EventBus once dispara apenas uma vez', () => {
  const bus = new EventBus();
  let calls = 0;
  bus.once('player/moved', () => {
    calls += 1;
  });
  bus.publish('player/moved', { x: 1, y: 1 });
  bus.publish('player/moved', { x: 2, y: 2 });
  assert.equal(calls, 1);
  assert.equal(bus.listenerCount('player/moved'), 0);
});

test('EventBus isola erro de um inscrito sem interromper os demais', () => {
  const errors: string[] = [];
  const bus = new EventBus({
    onError: (error, type) => errors.push(`${type}:${(error as Error).message}`),
  });
  const delivered: number[] = [];
  bus.subscribe('world/tick', () => {
    throw new Error('falha proposital');
  });
  bus.subscribe('world/tick', (payload) => delivered.push(payload.tick));

  bus.publish('world/tick', { tick: 7 });

  assert.deepEqual(delivered, [7]);
  assert.deepEqual(errors, ['world/tick:falha proposital']);
});

test('EventBus suporta publicação em cascata (um inscrito publica outro evento)', () => {
  const bus = new EventBus();
  const order: string[] = [];
  bus.subscribe('world/tick', (payload) => {
    order.push(`tick:${payload.tick}`);
    bus.publish('economy/tax-revenue', { districtId: 'downtown', amount: 5 });
  });
  bus.subscribe('economy/tax-revenue', (payload) => order.push(`tax:${payload.amount}`));

  bus.publish('world/tick', { tick: 10 });
  assert.deepEqual(order, ['tick:10', 'tax:5']);
});
