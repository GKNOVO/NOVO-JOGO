// Agente do jogador: trabalhos, crimes, subornos, contratos e pressão policial.
// Todo dinheiro que entra ou sai do jogador tem origem rastreável (verba pública ou caixa de facção).

import type { EventBus } from '../core/EventBus.js';
import { clamp, roundTo } from '../core/math.js';
import { createRng } from '../core/random.js';
import type { ContractKind, DistrictId, FacilityId } from '../core/events.js';
import { DISTRICTS } from '../config/portoErebo.js';
import {
  INTERACT_RANGE,
  districtAt,
  type CityLayout,
  type CityPoi,
} from '../config/cityLayout.js';
import { recordWorldEvent } from '../world/schema.js';
import type { FactionState, PlayerContract, WorldState } from '../world/schema.js';

export interface ActionResult {
  ok: boolean;
  message: string;
}

export interface PoiAction {
  id: string;
  key: string;
  label: string;
  enabled: boolean;
  reason?: string;
}

export const WORK_WAGE = 16;
export const WORK_COOLDOWN_TICKS = 8;
export const ROB_BASE_PAYOUT = 28;
export const ROB_COOLDOWN_TICKS = 12;
export const HEAL_COST = 30;
export const BRIBE_COST = 45;
export const DELIVERY_REWARD = 60;
export const SABOTAGE_REWARD = 85;
export const CONTRACT_DURATION_TICKS = 180;
const WANTED_MAX = 5;
const WANTED_DECAY_PER_TICK = 0.0045;
const HEALTH_REGEN_PER_TICK = 0.02;
const BRIBE_CORRUPTION = 0.02;

function ok(message: string): ActionResult {
  return { ok: true, message };
}

function fail(message: string): ActionResult {
  return { ok: false, message };
}

function districtName(districtId: DistrictId): string {
  return DISTRICTS.find((district) => district.id === districtId)?.name ?? districtId;
}

export class PlayerSystem {
  constructor(
    private readonly state: WorldState,
    private readonly bus: EventBus,
    private readonly layout: CityLayout,
  ) {}

  tick(tick: number): void {
    const player = this.state.player;
    if (player.wanted > 0) {
      player.wanted = roundTo(Math.max(0, player.wanted - WANTED_DECAY_PER_TICK), 4);
    }
    if (player.health < 100) {
      player.health = roundTo(Math.min(100, player.health + HEALTH_REGEN_PER_TICK), 3);
    }

    const contract = player.contract;
    if (contract && tick > contract.expiresAtTick) {
      player.contract = null;
      this.bus.publish('player/contract-expired', { contractId: contract.id });
    }

    if (player.wanted >= 2.5) this.resolvePolicePressure(tick);
  }

  /** Facção dominante (não derrotada) em um distrito; é quem compra saques e emite contratos. */
  dominantFaction(districtId: DistrictId): FactionState | null {
    let best: FactionState | null = null;
    for (const faction of Object.values(this.state.factions.factions)) {
      if (faction.defeated) continue;
      if ((faction.territory[districtId] ?? 0) <= 0.02) continue;
      if (!best || (faction.territory[districtId] ?? 0) > (best.territory[districtId] ?? 0)) best = faction;
    }
    return best;
  }

  findPoi(poiId: string): CityPoi | null {
    return this.layout.pois.find((poi) => poi.id === poiId) ?? null;
  }

  distanceToPoi(poi: CityPoi): number {
    return Math.hypot(poi.x - this.state.player.x, poi.y - this.state.player.y);
  }

  /** Ações disponíveis em um ponto de interesse, de acordo com o estado atual do mundo. */
  describePoi(poi: CityPoi): PoiAction[] {
    const player = this.state.player;
    const tick = this.state.tick;
    const actions: PoiAction[] = [];

    if (poi.type === 'job') {
      const contract = player.contract;
      if (contract && contract.kind === 'delivery' && contract.districtId === poi.districtId) {
        const canPay = this.state.politics.budget >= contract.reward;
        actions.push({
          id: 'deliver',
          key: 'E',
          label: `Entregar carga — $${contract.reward.toFixed(0)}`,
          enabled: canPay,
          reason: canPay ? undefined : 'A prefeitura está sem verba para pagar o frete.',
        });
      } else {
        const ready = tick >= player.workReadyAtTick;
        const hasBudget = this.state.politics.budget >= WORK_WAGE;
        actions.push({
          id: 'work',
          key: 'E',
          label: `Trabalhar (turno) — $${WORK_WAGE}`,
          enabled: ready && hasBudget,
          reason: !hasBudget ? 'A prefeitura está sem verba para pagar o turno.' : !ready ? 'Você acabou de sair do turno.' : undefined,
        });
        if (!contract) {
          actions.push({
            id: 'accept-delivery',
            key: 'Q',
            label: `Aceitar frete — $${DELIVERY_REWARD}`,
            enabled: true,
          });
        }
      }
    } else if (poi.type === 'market') {
      const ready = tick >= player.robReadyAtTick;
      actions.push({
        id: 'rob',
        key: 'E',
        label: 'Assaltar mercado',
        enabled: ready,
        reason: ready ? undefined : 'O mercado está em alerta; espere um pouco.',
      });
    } else if (poi.type === 'hospital') {
      const injured = player.health < 99.5;
      const hasMoney = player.money >= HEAL_COST;
      actions.push({
        id: 'heal',
        key: 'E',
        label: `Tratar ferimentos — $${HEAL_COST}`,
        enabled: injured && hasMoney,
        reason: !injured ? 'Você está inteiro.' : !hasMoney ? `Faltam $${(HEAL_COST - player.money).toFixed(2)}.` : undefined,
      });
    } else if (poi.type === 'faction') {
      const wanted = player.wanted >= 0.5;
      const hasMoney = player.money >= BRIBE_COST;
      actions.push({
        id: 'bribe',
        key: 'E',
        label: `Subornar — $${BRIBE_COST}`,
        enabled: wanted && hasMoney,
        reason: !wanted ? 'Você não está procurado.' : !hasMoney ? `Faltam $${(BRIBE_COST - player.money).toFixed(2)}.` : undefined,
      });
      if (!player.contract) {
        const faction = this.dominantFaction(poi.districtId);
        const hasIssuer = faction !== null && faction.treasury >= 20;
        actions.push({
          id: 'accept-sabotage',
          key: 'Q',
          label: `Contrato: sabotagem — $${SABOTAGE_REWARD}`,
          enabled: hasIssuer,
          reason: faction === null ? 'Não há facção ativa neste distrito.' : !hasIssuer ? 'A facção está sem caixa.' : undefined,
        });
      }
    } else if (poi.type === 'facility') {
      const contract = player.contract;
      if (contract && contract.kind === 'sabotage' && contract.facilityId === poi.facilityId) {
        actions.push({
          id: 'sabotage',
          key: 'E',
          label: `Sabotar ${poi.name} — $${contract.reward}`,
          enabled: true,
        });
      }
    }
    return actions;
  }

  /** Ponto de interesse ao alcance do jogador (para o prompt de interação). */
  nearestPoi(range = INTERACT_RANGE): CityPoi | null {
    let best: CityPoi | null = null;
    let bestDistance = range;
    for (const poi of this.layout.pois) {
      const distance = this.distanceToPoi(poi);
      if (distance <= bestDistance) {
        bestDistance = distance;
        best = poi;
      }
    }
    return best;
  }

  /** Executa uma ação do jogador em um ponto de interesse. Valida distância, tipo de ação e regras. */
  perform(poiId: string, actionId: string): ActionResult {
    const poi = this.findPoi(poiId);
    if (!poi) return fail('Ponto de interesse desconhecido.');
    if (this.distanceToPoi(poi) > INTERACT_RANGE) return fail('Você está longe demais. Chegue mais perto.');
    const available = this.describePoi(poi).find((action) => action.id === actionId);
    if (!available) return fail('Esta ação não está disponível aqui agora.');
    if (!available.enabled) return fail(available.reason ?? 'Ação indisponível.');

    switch (actionId) {
      case 'work':
        return this.work(poi.districtId);
      case 'accept-delivery':
        return this.acceptDelivery(poi.districtId);
      case 'deliver':
        return this.completeDelivery(poi.districtId);
      case 'rob':
        return this.robMarket(poi.districtId);
      case 'heal':
        return this.heal();
      case 'bribe':
        return this.bribe(poi.districtId);
      case 'accept-sabotage':
        return this.acceptSabotage(poi.districtId);
      case 'sabotage':
        return this.completeSabotage(poi);
      default:
        return fail('Ação desconhecida.');
    }
  }

  private work(districtId: DistrictId): ActionResult {
    const state = this.state;
    const player = state.player;
    if (state.tick < player.workReadyAtTick) return fail('Você acabou de sair do turno.');
    if (state.politics.budget < WORK_WAGE) return fail('A prefeitura está sem verba para pagar o turno.');
    state.politics.budget = roundTo(state.politics.budget - WORK_WAGE, 4);
    player.money = roundTo(player.money + WORK_WAGE, 4);
    player.workReadyAtTick = state.tick + WORK_COOLDOWN_TICKS;
    player.stats.shifts += 1;
    player.stats.moneyEarned = roundTo(player.stats.moneyEarned + WORK_WAGE, 4);
    this.bus.publish('player/action', { kind: 'work', districtId, amount: WORK_WAGE });
    return ok(`Turno concluído: +$${WORK_WAGE} pagos pela prefeitura.`);
  }

  private robMarket(districtId: DistrictId): ActionResult {
    const state = this.state;
    const player = state.player;
    if (state.tick < player.robReadyAtTick) return fail('O mercado está em alerta; espere um pouco.');
    const buyer = this.dominantFaction(districtId);
    if (!buyer) return fail('Não há comprador para o saque neste distrito.');
    const rng = createRng(state.seed, 'rob', districtId, state.tick, player.stats.robberies);
    const payout = roundTo(Math.min(buyer.treasury, ROB_BASE_PAYOUT + rng() * 14), 2);
    if (payout < 5) return fail(`${buyer.name} está sem caixa para comprar o saque.`);

    buyer.treasury = roundTo(buyer.treasury - payout, 4);
    player.money = roundTo(player.money + payout, 4);
    player.wanted = roundTo(clamp(player.wanted + 1.3, 0, WANTED_MAX), 4);
    player.robReadyAtTick = state.tick + ROB_COOLDOWN_TICKS;
    player.stats.robberies += 1;
    player.stats.moneyEarned = roundTo(player.stats.moneyEarned + payout, 4);

    this.bus.publish('crime/committed', { kind: 'robbery', districtId, amount: payout, factionId: buyer.id });
    this.bus.publish('player/action', { kind: 'robbery', districtId, amount: payout });
    recordWorldEvent(state, {
      category: 'player',
      type: 'player-robbery',
      description: `Assalto a mercado em ${districtName(districtId)}: o jogador levou $${payout.toFixed(2)} e ${buyer.name} comprou o saque.`,
      data: { districtId, amount: payout, factionId: buyer.id },
    });
    return ok(`Saque vendido a ${buyer.name}: +$${payout.toFixed(2)}. Procurado: ${player.wanted.toFixed(1)}/5.`);
  }

  private heal(): ActionResult {
    const state = this.state;
    const player = state.player;
    if (player.health >= 99.5) return fail('Você está inteiro.');
    if (player.money < HEAL_COST) return fail(`Faltam $${(HEAL_COST - player.money).toFixed(2)}.`);
    const districtId = districtAt(this.layout, player.x, player.y);
    player.money = roundTo(player.money - HEAL_COST, 4);
    player.health = 100;
    state.politics.budget = roundTo(state.politics.budget + HEAL_COST, 4);
    player.stats.moneySpent = roundTo(player.stats.moneySpent + HEAL_COST, 4);
    this.bus.publish('player/action', { kind: 'heal', districtId, amount: HEAL_COST });
    return ok(`Ferimentos tratados: −$${HEAL_COST}. O valor foi para a rede pública de saúde.`);
  }

  private bribe(districtId: DistrictId): ActionResult {
    const state = this.state;
    const player = state.player;
    if (player.wanted < 0.5) return fail('Você não está procurado.');
    if (player.money < BRIBE_COST) return fail(`Faltam $${(BRIBE_COST - player.money).toFixed(2)}.`);

    player.money = roundTo(player.money - BRIBE_COST, 4);
    player.wanted = roundTo(Math.max(0, player.wanted - 1), 4);
    player.stats.bribesPaid += 1;
    player.stats.moneySpent = roundTo(player.stats.moneySpent + BRIBE_COST, 4);
    state.politics.corruption = roundTo(clamp(state.politics.corruption + BRIBE_CORRUPTION, 0, 1), 5);
    const broker = this.dominantFaction(districtId);
    if (broker) broker.treasury = roundTo(broker.treasury + roundTo(BRIBE_COST * 0.5, 2), 4);

    this.bus.publish('player/action', { kind: 'bribe', districtId, amount: BRIBE_COST });
    recordWorldEvent(state, {
      category: 'player',
      type: 'player-bribe',
      description: `O jogador subornou autoridades em ${districtName(districtId)} (−$${BRIBE_COST}); a corrupção aumentou.`,
      data: { districtId, amount: BRIBE_COST },
    });
    return ok(`Suborno pago: −$${BRIBE_COST}. Procurado reduzido para ${player.wanted.toFixed(1)}/5; corrupção em alta.`);
  }

  private acceptDelivery(fromDistrict: DistrictId): ActionResult {
    const state = this.state;
    const player = state.player;
    if (player.contract) return fail('Você já tem um contrato ativo.');
    const rng = createRng(state.seed, 'contract-delivery', fromDistrict, state.tick, player.stats.contractsCompleted);
    const options = DISTRICTS.filter((district) => district.id !== fromDistrict);
    const target = options[Math.floor(rng() * options.length)];
    const contract: PlayerContract = {
      id: `delivery-${state.tick}-${player.stats.contractsCompleted}`,
      kind: 'delivery',
      issuer: 'city',
      districtId: target.id,
      facilityId: null,
      reward: DELIVERY_REWARD,
      acceptedAtTick: state.tick,
      expiresAtTick: state.tick + CONTRACT_DURATION_TICKS,
    };
    player.contract = contract;
    this.bus.publish('player/contract-accepted', {
      contractId: contract.id,
      kind: contract.kind,
      issuer: contract.issuer,
      reward: contract.reward,
    });
    return ok(`Frete aceito: entregue a carga na Agência de Empregos de ${target.name} e receba $${DELIVERY_REWARD}.`);
  }

  private completeDelivery(districtId: DistrictId): ActionResult {
    const state = this.state;
    const player = state.player;
    const contract = player.contract;
    if (!contract || contract.kind !== 'delivery' || contract.districtId !== districtId) {
      return fail('Você não tem uma entrega para este distrito.');
    }
    if (state.politics.budget < contract.reward) return fail('A prefeitura está sem verba para pagar o frete.');
    state.politics.budget = roundTo(state.politics.budget - contract.reward, 4);
    return this.finishContract(contract, 'delivery', districtId, contract.reward);
  }

  private acceptSabotage(districtId: DistrictId): ActionResult {
    const state = this.state;
    const player = state.player;
    if (player.contract) return fail('Você já tem um contrato ativo.');
    const issuer = this.dominantFaction(districtId);
    if (!issuer) return fail('Não há facção ativa neste distrito.');
    if (issuer.treasury < 20) return fail(`${issuer.name} está sem caixa para contratar.`);

    const rng = createRng(state.seed, 'contract-sabotage', districtId, issuer.id, state.tick, player.stats.contractsCompleted);
    // Alvo: instalação em outro distrito (de preferência onde a facção tem pouca presença).
    const candidates = Object.values(state.infrastructure.facilities).filter(
      (facility) => !facility.destroyed && facility.districtId !== districtId,
    );
    const weakTargets = candidates.filter((facility) => (issuer.territory[facility.districtId] ?? 0) < 0.45);
    const pool = weakTargets.length > 0 ? weakTargets : candidates;
    if (pool.length === 0) return fail('Não há instalações disponíveis para sabotagem.');
    const target = pool[Math.min(pool.length - 1, Math.floor(rng() * pool.length))];

    const contract: PlayerContract = {
      id: `sabotage-${state.tick}-${player.stats.contractsCompleted}`,
      kind: 'sabotage',
      issuer: issuer.id,
      districtId: target.districtId,
      facilityId: target.id,
      reward: SABOTAGE_REWARD,
      acceptedAtTick: state.tick,
      expiresAtTick: state.tick + CONTRACT_DURATION_TICKS,
    };
    player.contract = contract;
    this.bus.publish('player/contract-accepted', {
      contractId: contract.id,
      kind: contract.kind,
      issuer: issuer.id,
      reward: contract.reward,
    });
    return ok(`${issuer.name} contratou você: sabote "${target.name}" em ${districtName(target.districtId)} e receba $${SABOTAGE_REWARD}.`);
  }

  private completeSabotage(poi: CityPoi): ActionResult {
    const state = this.state;
    const player = state.player;
    const contract = player.contract;
    if (!contract || contract.kind !== 'sabotage' || contract.facilityId !== poi.facilityId || !poi.facilityId) {
      return fail('Você não tem contrato para sabotar esta instalação.');
    }
    const issuer = state.factions.factions[contract.issuer];
    if (!issuer || issuer.defeated) return fail('O contratante não existe mais.');
    const facility = state.infrastructure.facilities[poi.facilityId];
    if (!facility || facility.destroyed) return fail('A instalação já foi destruída.');

    const payout = roundTo(Math.min(issuer.treasury, contract.reward), 2);
    issuer.treasury = roundTo(issuer.treasury - payout, 4);
    player.wanted = roundTo(clamp(player.wanted + 1.8, 0, WANTED_MAX), 4);

    // A sabotagem usa exatamente o mesmo caminho de evento das ações de facção.
    this.bus.publish('faction/action', {
      factionId: issuer.id,
      kind: 'sabotage',
      districtId: contract.districtId,
      intensity: 0.85,
      facilityId: poi.facilityId,
    });
    this.bus.publish('crime/committed', {
      kind: 'sabotage',
      districtId: contract.districtId,
      amount: payout,
      factionId: issuer.id,
      facilityId: poi.facilityId,
    });
    return this.finishContract(contract, 'sabotage', contract.districtId, payout, issuer.name, poi.name);
  }

  private finishContract(
    contract: PlayerContract,
    kind: ContractKind,
    districtId: DistrictId,
    payout: number,
    issuerName?: string,
    facilityName?: string,
  ): ActionResult {
    const state = this.state;
    const player = state.player;
    player.money = roundTo(player.money + payout, 4);
    player.stats.contractsCompleted += 1;
    player.stats.moneyEarned = roundTo(player.stats.moneyEarned + payout, 4);
    player.contract = null;
    this.bus.publish('player/contract-completed', { contractId: contract.id, kind, reward: payout });
    this.bus.publish('player/action', { kind, districtId, amount: payout });
    recordWorldEvent(state, {
      category: 'player',
      type: kind === 'delivery' ? 'player-delivery' : 'player-sabotage',
      description:
        kind === 'delivery'
          ? `O jogador entregou uma carga em ${districtName(districtId)} e recebeu $${payout.toFixed(2)} da prefeitura.`
          : `O jogador sabotou "${facilityName ?? 'instalação'}" em ${districtName(districtId)} a mando de ${issuerName ?? 'uma facção'} e recebeu $${payout.toFixed(2)}.`,
      data: { contractId: contract.id, kind, districtId, payout },
    });
    return kind === 'delivery'
      ? ok(`Carga entregue: +$${payout.toFixed(2)} pagos pela prefeitura.`)
      : ok(`Sabotagem concluída: +$${payout.toFixed(2)} pagos por ${issuerName ?? 'a facção'}. Procurado: ${player.wanted.toFixed(1)}/5.`);
  }

  private resolvePolicePressure(tick: number): void {
    const state = this.state;
    const player = state.player;
    const districtId = districtAt(this.layout, player.x, player.y);
    const security = state.factions.districtSecurity[districtId] ?? 0.35;
    const chance = (player.wanted - 2) * 0.0016 * (0.5 + security);
    const rng = createRng(state.seed, 'bust', tick);
    if (rng() >= chance) return;

    const fine = roundTo(Math.min(player.money, 30 + 14 * player.wanted), 2);
    player.money = roundTo(player.money - fine, 4);
    state.politics.budget = roundTo(state.politics.budget + fine, 4);
    player.health = roundTo(Math.max(20, player.health - 20), 3);
    player.wanted = roundTo(Math.max(0, player.wanted - 1.5), 4);
    player.stats.timesBusted += 1;
    player.stats.moneySpent = roundTo(player.stats.moneySpent + fine, 4);

    this.bus.publish('player/busted', { districtId, fine });
    recordWorldEvent(state, {
      category: 'player',
      type: 'player-busted',
      description: `A polícia cercou o jogador em ${districtName(districtId)}: multa de $${fine.toFixed(2)} paga aos cofres públicos.`,
      data: { districtId, fine },
    });
  }
}

export type { FacilityId };
