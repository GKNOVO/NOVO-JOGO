import type { DomainEventMap, DomainEventType, EventMeta } from './events.js';

type AnyHandler = (payload: never, meta: EventMeta) => void;

interface Subscription {
  handler: AnyHandler;
  once: boolean;
}

export type Unsubscribe = () => void;

export interface EventBusOptions {
  /** Recebe erros lançados por inscritos sem interromper os demais. */
  onError?: (error: unknown, type: DomainEventType) => void;
}

/**
 * Barramento de eventos tipado e síncrono.
 * - Publica para uma cópia da lista de inscritos (inscrição/remoção durante o publish é segura).
 * - Um inscrito que lança erro não impede a entrega aos outros.
 */
export class EventBus {
  private readonly handlers = new Map<DomainEventType, Subscription[]>();
  private sequence = 0;
  private readonly onError: (error: unknown, type: DomainEventType) => void;

  constructor(options: EventBusOptions = {}) {
    this.onError =
      options.onError ??
      ((error, type) => {
        console.error(`[EventBus] erro em inscrito de "${type}":`, error);
      });
  }

  subscribe<K extends DomainEventType>(
    type: K,
    handler: (payload: DomainEventMap[K], meta: EventMeta) => void,
  ): Unsubscribe {
    return this.add(type, handler as unknown as AnyHandler, false);
  }

  once<K extends DomainEventType>(
    type: K,
    handler: (payload: DomainEventMap[K], meta: EventMeta) => void,
  ): Unsubscribe {
    return this.add(type, handler as unknown as AnyHandler, true);
  }

  publish<K extends DomainEventType>(type: K, payload: DomainEventMap[K]): void {
    const list = this.handlers.get(type);
    if (!list || list.length === 0) return;
    this.sequence += 1;
    const meta: EventMeta = { type, sequence: this.sequence };
    for (const subscription of [...list]) {
      if (subscription.once) {
        const index = list.indexOf(subscription);
        if (index >= 0) list.splice(index, 1);
      }
      try {
        (subscription.handler as unknown as (p: DomainEventMap[K], m: EventMeta) => void)(payload, meta);
      } catch (error) {
        this.onError(error, type);
      }
    }
  }

  listenerCount(type?: DomainEventType): number {
    if (type !== undefined) return this.handlers.get(type)?.length ?? 0;
    let total = 0;
    for (const list of this.handlers.values()) total += list.length;
    return total;
  }

  clear(): void {
    this.handlers.clear();
  }

  private add(type: DomainEventType, handler: AnyHandler, once: boolean): Unsubscribe {
    const list = this.handlers.get(type) ?? [];
    const subscription: Subscription = { handler, once };
    list.push(subscription);
    this.handlers.set(type, list);
    return () => {
      const current = this.handlers.get(type);
      if (!current) return;
      const index = current.indexOf(subscription);
      if (index >= 0) current.splice(index, 1);
    };
  }
}
