// Pilar 1 — Economia Sistêmica: produção com origem rastreável, comércio, preços, escassez e impostos.

import type { EventBus } from '../core/EventBus.js';
import { clamp, roundTo } from '../core/math.js';
import type { DistrictId, ResourceKind } from '../core/events.js';
import {
  CONSUMPTION,
  DISTRICTS,
  PRODUCTION_RECIPES,
  RESOURCE_KINDS,
  RESOURCE_LABELS,
} from '../config/portoErebo.js';
import { recordWorldEvent } from '../world/schema.js';
import type { WorldState } from '../world/schema.js';

const PRICE_ELASTICITY = 0.35;
const TARGET_STOCK_RATIO = 0.65;
const SHORTAGE_ENTER = 0.2;
const SHORTAGE_EXIT = 0.3;
const ROB_STOCK_LOSS = 0.08;
const PRICE_EVENT_THRESHOLD = 0.01;
const LOCAL_RESERVE = 5;
const WAR_TRADE_FACTOR = 0.4;

export class EconomySystem {
  constructor(
    private readonly state: WorldState,
    private readonly bus: EventBus,
  ) {
    bus.subscribe('faction/action', (event) => {
      if (event.kind === 'robbery') this.applyRobbery(event.districtId, event.intensity);
    });
    bus.subscribe('crime/committed', (event) => {
      // Crime do jogador também tira mercadoria de circulação: o saque sai do estoque do mercado.
      if (event.kind === 'robbery') this.applyRobbery(event.districtId, 0.4);
    });
    bus.subscribe('faction/war-declared', () => this.setWarDisruption(true));
    bus.subscribe('faction/war-ended', () => this.setWarDisruption(false));
  }

  tick(_tick: number): void {
    for (const district of DISTRICTS) this.produce(district.id);
    this.moveTrade();
    for (const district of DISTRICTS) this.consume(district.id);
    this.updatePricesAndShortages();
    this.updateInflation();
  }

  private produce(districtId: DistrictId): void {
    const economy = this.state.economy.districts[districtId];
    const infra = this.state.infrastructure.districts[districtId];
    const recipes = PRODUCTION_RECIPES[districtId] ?? [];
    for (const recipe of recipes) {
      // Serviços de infraestrutura: sem energia/água/transporte a produção cai proporcionalmente.
      let infraMultiplier = 1;
      for (const service of recipe.services ?? []) infraMultiplier *= infra?.services[service] ?? 0;
      if (infraMultiplier <= 0.02) continue;
      // Atenuação (raiz quadrada): serviços em ~80% ainda permitem operação quase normal;
      // abaixo de 50% (apagão) a produção desaba.
      infraMultiplier = Math.sqrt(infraMultiplier);

      const outputMarket = economy.markets[recipe.resource];
      const priceRatio = outputMarket.price / outputMarket.basePrice;
      // Resposta de oferta: preço alto estimula produção; preço baixo reduz.
      const supplyFactor = clamp(0.9 + 0.1 * priceRatio, 0.85, 1.2);
      let scale = infraMultiplier * supplyFactor;

      // Limite por insumos disponíveis (cada insumo consumido na mesma proporção da produção).
      for (const [inputResource, need] of Object.entries(recipe.consumes ?? {})) {
        if (!need) continue;
        const inputMarket = economy.markets[inputResource as ResourceKind];
        scale = Math.min(scale, inputMarket.stock / need);
      }
      // Limite pelo espaço em estoque.
      const room = outputMarket.capacity - outputMarket.stock;
      scale = Math.min(scale, room / recipe.outputPerTick);
      if (!Number.isFinite(scale) || scale <= 0) continue;

      for (const [inputResource, need] of Object.entries(recipe.consumes ?? {})) {
        if (!need) continue;
        const inputMarket = economy.markets[inputResource as ResourceKind];
        inputMarket.stock = Math.max(0, roundTo(inputMarket.stock - need * scale, 4));
      }
      outputMarket.stock = Math.min(outputMarket.capacity, roundTo(outputMarket.stock + recipe.outputPerTick * scale, 4));
    }
  }

  private moveTrade(): void {
    for (const route of this.state.economy.routes) {
      if (!route.active) continue;
      const fromInfra = this.state.infrastructure.districts[route.from];
      const toInfra = this.state.infrastructure.districts[route.to];
      // Rotas dependem do serviço de transporte nos dois distritos.
      const rawTransport =
        clamp(fromInfra?.services.transport ?? 0, 0, 1) * clamp(toInfra?.services.transport ?? 0, 0, 1);
      if (rawTransport <= 0.02) continue;
      const transportFactor = Math.sqrt(rawTransport);
      const fromMarket = this.state.economy.districts[route.from].markets[route.resource];
      const toMarket = this.state.economy.districts[route.to].markets[route.resource];
      const warFactor = route.disruption === 'war' ? WAR_TRADE_FACTOR : 1;
      const wanted = route.volumePerTick * transportFactor * warFactor;
      const available = Math.max(0, fromMarket.stock - LOCAL_RESERVE);
      const room = Math.max(0, toMarket.capacity - toMarket.stock);
      const moved = Math.min(wanted, available, room);
      if (moved <= 0) continue;
      fromMarket.stock = roundTo(fromMarket.stock - moved, 4);
      toMarket.stock = roundTo(toMarket.stock + moved, 4);
    }
  }

  private consume(districtId: DistrictId): void {
    const economy = this.state.economy.districts[districtId];
    const needs = CONSUMPTION[districtId] ?? {};
    for (const [key, need] of Object.entries(needs)) {
      if (!need) continue;
      const resource = key as ResourceKind;
      const market = economy.markets[resource];
      const priceRatio = market.price / market.basePrice;
      // Demanda: preço alto reduz consumo; preço baixo aumenta.
      const demandFactor = clamp(1.1 - 0.1 * priceRatio, 0.85, 1.15);
      const consumed = Math.min(need * demandFactor, market.stock);
      if (consumed <= 0) continue;
      market.stock = Math.max(0, roundTo(market.stock - consumed, 4));
      // Imposto sobre consumo: toda receita do governo tem origem rastreável aqui.
      const tax = consumed * market.price * this.state.politics.taxRate;
      if (tax > 0) this.bus.publish('economy/tax-revenue', { districtId, amount: roundTo(tax, 4) });
    }
  }

  private updatePricesAndShortages(): void {
    for (const district of DISTRICTS) {
      const markets = this.state.economy.districts[district.id].markets;
      for (const resource of RESOURCE_KINDS) {
        const market = markets[resource];
        const ratio = market.stock / market.capacity;
        const rawPrice =
          market.basePrice *
          (1 + this.state.economy.inflation) *
          Math.pow(TARGET_STOCK_RATIO / Math.max(ratio, 0.01), PRICE_ELASTICITY);
        const newPrice = roundTo(clamp(rawPrice, market.basePrice * 0.5, market.basePrice * 4), 4);
        const oldPrice = market.price;
        market.price = newPrice;
        if (oldPrice > 0 && Math.abs(newPrice - oldPrice) / oldPrice >= PRICE_EVENT_THRESHOLD) {
          this.bus.publish('economy/price-changed', {
            districtId: district.id,
            resource,
            oldPrice,
            newPrice,
            reason: 'market',
          });
        }

        if (!market.shortage && ratio < SHORTAGE_ENTER) {
          market.shortage = true;
          const severity = roundTo(clamp(1 - ratio / SHORTAGE_ENTER, 0, 1), 4);
          this.bus.publish('economy/shortage-started', { districtId: district.id, resource, severity });
          recordWorldEvent(this.state, {
            category: 'economy',
            type: 'shortage-started',
            description: `Escassez de ${RESOURCE_LABELS[resource]} em ${district.name} (estoque em ${Math.round(ratio * 100)}% da capacidade).`,
            data: { districtId: district.id, resource, severity },
          });
        } else if (market.shortage && ratio >= SHORTAGE_EXIT) {
          market.shortage = false;
          this.bus.publish('economy/shortage-ended', { districtId: district.id, resource });
        }
      }
    }
  }

  private updateInflation(): void {
    let shortages = 0;
    let totalMarkets = 0;
    for (const district of Object.values(this.state.economy.districts)) {
      for (const market of Object.values(district.markets)) {
        totalMarkets += 1;
        if (market.shortage) shortages += 1;
      }
    }
    const pressure = totalMarkets > 0 ? shortages / totalMarkets : 0;
    this.state.economy.inflation = roundTo(
      clamp(this.state.economy.inflation + 0.0004 * pressure - 0.0002, 0, 0.5),
      5,
    );
  }

  /** Roubo de facção: saqueia estoque de bens e alimentos do distrito. */
  private applyRobbery(districtId: DistrictId, intensity: number): void {
    const markets = this.state.economy.districts[districtId]?.markets;
    if (!markets) return;
    const lossRatio = clamp(ROB_STOCK_LOSS * (0.5 + intensity), 0, 0.3);
    for (const resource of ['goods', 'food'] as ResourceKind[]) {
      const market = markets[resource];
      market.stock = Math.max(0, roundTo(market.stock * (1 - lossRatio), 4));
    }
  }

  /**
   * Guerra de facções reduz o volume de todas as rotas comerciais a 40%; com o fim da última guerra
   * o fluxo é normalizado. O comércio não zera: o custo aparece em escassez e preço.
   */
  private setWarDisruption(atWar: boolean): void {
    if (!atWar) {
      const anyWar = Object.values(this.state.factions.factions).some((faction) => faction.atWarWith.length > 0);
      if (anyWar) return;
    }
    for (const route of this.state.economy.routes) {
      if (!route.active) continue;
      if (atWar && route.disruption === null) {
        route.disruption = 'war';
        this.bus.publish('economy/trade-disrupted', {
          routeId: route.id,
          from: route.from,
          to: route.to,
          reason: 'war',
        });
      } else if (!atWar && route.disruption === 'war') {
        route.disruption = null;
        this.bus.publish('economy/trade-restored', { routeId: route.id, from: route.from, to: route.to });
      }
    }
  }
}
