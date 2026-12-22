// Pilar 3 — Crime e Facções Autônomas: IA estratégica que age mesmo longe do jogador (LOD por camada).

import type { EventBus } from '../core/EventBus.js';
import { clamp, roundTo } from '../core/math.js';
import { createRng } from '../core/random.js';
import type {
  DistrictId,
  FactionActionKind,
  FacilityId,
  SimulationLayer,
} from '../core/events.js';
import {
  ACTION_LABELS,
  DISTRICTS,
  SERVICE_LABELS,
  SERVICE_TYPES,
} from '../config/portoErebo.js';
import type { DistrictBlueprint } from '../config/portoErebo.js';
import { recordWorldEvent } from '../world/schema.js';
import type { FactionState, WorldState } from '../world/schema.js';

/** Intervalo entre resoluções por camada: quanto mais longe do jogador, mais agregada a simulação. */
const ACTION_INTERVAL: Record<SimulationLayer, number> = { full: 1, statistical: 4, dormant: 16 };
/** Compensação estatística: menos rolagens, cada uma resume mais ticks. */
const CHANCE_MULTIPLIER: Record<SimulationLayer, number> = { full: 1, statistical: 2.0, dormant: 5.0 };
const BASE_ACTION_CHANCE = 0.28;
const SECURITY_BASE = 0.35;
const WAR_RELATION_THRESHOLD = -0.45;
const DEFEAT_INFLUENCE_THRESHOLD = 0.1;
const TERRITORY_LOG_BUCKETS = 4;

interface ChosenAction {
  kind: FactionActionKind;
  facilityId?: FacilityId;
}

export class FactionSystem {
  constructor(
    private readonly state: WorldState,
    private readonly bus: EventBus,
    private readonly layerProvider: (districtId: DistrictId) => SimulationLayer = () => 'full',
  ) {
    bus.subscribe('politics/law-enacted', (event) => this.applyLawEffect(event.kind));
    bus.subscribe('economy/shortage-started', () => {
      // Escassez é oportunidade de negócio: facções ficam mais agressivas.
      for (const faction of Object.values(this.state.factions.factions)) {
        if (faction.defeated) continue;
        faction.aggression = roundTo(clamp(faction.aggression + 0.015, 0, 1), 4);
      }
    });
  }

  tick(tick: number): void {
    this.updateSecurity();
    for (const faction of Object.values(this.state.factions.factions)) {
      if (faction.defeated) continue;
      for (const district of DISTRICTS) {
        if ((faction.territory[district.id] ?? 0) <= 0.02) continue;
        const layer = this.layerProvider(district.id);
        if (tick % ACTION_INTERVAL[layer] !== 0) continue;
        this.resolveDistrictAction(faction, district, layer, tick);
      }
    }
    this.resolveDiplomacy(tick);
  }

  /** Segurança pública derivada das leis ativas (repressão x lei branda). */
  private updateSecurity(): void {
    for (const district of DISTRICTS) {
      let security = SECURITY_BASE;
      for (const law of this.state.politics.laws) {
        if (!law.active) continue;
        if (law.districtId !== 'all' && law.districtId !== district.id) continue;
        switch (law.kind) {
          case 'antiCrime':
            security += 0.2;
            break;
          case 'emergencySecurity':
            security += 0.3;
            break;
          case 'martialLaw':
            security += 0.4;
            break;
          case 'lenient':
            security -= 0.15;
            break;
          default:
            break;
        }
      }
      this.state.factions.districtSecurity[district.id] = roundTo(clamp(security, 0.05, 0.95), 4);
    }
  }

  private applyLawEffect(kind: string): void {
    for (const faction of Object.values(this.state.factions.factions)) {
      if (faction.defeated) continue;
      if (kind === 'antiCrime') {
        faction.treasury = roundTo(faction.treasury * 0.92, 4);
        faction.influence = roundTo(clamp(faction.influence - 0.03, 0, 1), 4);
        faction.aggression = roundTo(clamp(faction.aggression - 0.02, 0, 1), 4);
      } else if (kind === 'emergencySecurity') {
        faction.treasury = roundTo(faction.treasury * 0.88, 4);
        faction.influence = roundTo(clamp(faction.influence - 0.05, 0, 1), 4);
      } else if (kind === 'martialLaw') {
        faction.treasury = roundTo(faction.treasury * 0.8, 4);
        faction.influence = roundTo(clamp(faction.influence - 0.08, 0, 1), 4);
        faction.aggression = roundTo(clamp(faction.aggression - 0.05, 0, 1), 4);
      } else if (kind === 'lenient') {
        faction.influence = roundTo(clamp(faction.influence + 0.02, 0, 1), 4);
        faction.aggression = roundTo(clamp(faction.aggression + 0.03, 0, 1), 4);
      }
    }
  }

  private resolveDistrictAction(
    faction: FactionState,
    district: DistrictBlueprint,
    layer: SimulationLayer,
    tick: number,
  ): void {
    const rng = createRng(this.state.seed, 'faction', faction.id, district.id, tick);
    const security = this.state.factions.districtSecurity[district.id] ?? SECURITY_BASE;
    const chance = clamp(
      BASE_ACTION_CHANCE * faction.aggression * CHANCE_MULTIPLIER[layer] * (1 - 0.7 * security),
      0,
      0.9,
    );
    if (rng() > chance) return;

    const action = this.chooseAction(faction, district.id, rng);
    if (!action) return;
    const intensity = roundTo(0.3 + 0.7 * rng(), 4);
    this.executeAction(faction, district, action, intensity, rng);
  }

  private rivalsPresent(faction: FactionState, districtId: DistrictId): FactionState[] {
    const rivals: FactionState[] = [];
    for (const other of Object.values(this.state.factions.factions)) {
      if (other.id === faction.id || other.defeated) continue;
      if ((other.territory[districtId] ?? 0) > 0.03) rivals.push(other);
    }
    return rivals;
  }

  private chooseAction(faction: FactionState, districtId: DistrictId, rng: () => number): ChosenAction | null {
    const markets = this.state.economy.districts[districtId]?.markets;
    const hasShortage = markets ? Object.values(markets).some((market) => market.shortage) : false;
    const infra = this.state.infrastructure.districts[districtId];
    const hasOutage = infra ? Object.values(infra.outageActive).some(Boolean) : false;
    const security = this.state.factions.districtSecurity[districtId] ?? SECURITY_BASE;
    const control = faction.territory[districtId] ?? 0;
    const rivals = this.rivalsPresent(faction, districtId);
    const warRivals = rivals.filter((rival) => faction.atWarWith.includes(rival.id));
    const needy = faction.treasury < 320;

    const weights = new Map<FactionActionKind, number>();
    weights.set('extortion', 2 + (hasShortage ? 1 : 0) + (needy ? 1.5 : 0));
    weights.set('robbery', 1.8 + (hasShortage ? 2 : 0) + (hasOutage ? 1.5 : 0) + (needy ? 1 : 0));
    weights.set('trafficking', 1.6 + (hasShortage ? 2.2 : 0) + (needy ? 1.5 : 0));

    const sabotageTarget = this.pickSabotageTarget(districtId, rng);
    if (sabotageTarget) {
      weights.set('sabotage', 1.2 + (warRivals.length > 0 ? 1 : 0) + (hasOutage ? 0.4 : 0));
    }
    if (control > 0.3 && this.state.politics.corruption < 0.85) {
      weights.set('bribery', (needy ? 0.3 : 1.2) * (control > 0.5 ? 1.4 : 1));
    }
    if (control < 0.9) {
      weights.set('expand', (security < 0.55 ? 1.8 : 0.8) * (0.5 + faction.aggression));
    }
    if (warRivals.length > 0) {
      weights.set('attack', 2.5 + faction.aggression);
    }

    let total = 0;
    for (const weight of weights.values()) total += weight;
    if (total <= 0) return null;
    let roll = rng() * total;
    let chosen: FactionActionKind = 'extortion';
    for (const [kind, weight] of weights) {
      roll -= weight;
      if (roll <= 0) {
        chosen = kind;
        break;
      }
    }
    if (chosen === 'sabotage' && !sabotageTarget) return { kind: 'extortion' };
    return chosen === 'sabotage' ? { kind: 'sabotage', facilityId: sabotageTarget! } : { kind: chosen };
  }

  private pickSabotageTarget(districtId: DistrictId, rng: () => number): FacilityId | null {
    const candidates = Object.values(this.state.infrastructure.facilities)
      .filter((facility) => facility.districtId === districtId && !facility.destroyed)
      .sort((a, b) => b.capacity * b.condition - a.capacity * a.condition);
    if (candidates.length === 0) return null;
    const index = Math.min(candidates.length - 1, Math.floor(rng() * candidates.length));
    return candidates[index].id;
  }

  private executeAction(
    faction: FactionState,
    district: DistrictBlueprint,
    action: ChosenAction,
    intensity: number,
    rng: () => number,
  ): void {
    const districtId = district.id;
    const emit = (kind: FactionActionKind, facilityId?: FacilityId): void => {
      const payload = { factionId: faction.id, kind, districtId, intensity } as {
        factionId: string;
        kind: FactionActionKind;
        districtId: DistrictId;
        intensity: number;
        facilityId?: FacilityId;
      };
      if (facilityId) payload.facilityId = facilityId;
      this.bus.publish('faction/action', payload);
    };

    switch (action.kind) {
      case 'extortion': {
        faction.treasury = roundTo(faction.treasury + 38 * intensity, 4);
        emit('extortion');
        break;
      }
      case 'robbery': {
        faction.treasury = roundTo(faction.treasury + 30 * intensity, 4);
        emit('robbery');
        break;
      }
      case 'trafficking': {
        const markets = this.state.economy.districts[districtId]?.markets;
        const hasShortage = markets ? Object.values(markets).some((market) => market.shortage) : false;
        faction.treasury = roundTo(faction.treasury + (40 + (hasShortage ? 20 : 0)) * intensity, 4);
        emit('trafficking');
        break;
      }
      case 'bribery': {
        faction.treasury = Math.max(0, roundTo(faction.treasury - Math.min(faction.treasury, 28), 4));
        emit('bribery');
        break;
      }
      case 'sabotage': {
        if (!action.facilityId) break;
        const facility = this.state.infrastructure.facilities[action.facilityId];
        if (!facility || facility.destroyed) break;
        faction.treasury = Math.max(0, roundTo(faction.treasury - 15, 4));
        emit('sabotage', action.facilityId);
        recordWorldEvent(this.state, {
          category: 'factions',
          type: 'sabotage',
          description: `${faction.name} sabotou ${facility.name} em ${district.name}.`,
          data: { factionId: faction.id, facilityId: facility.id, districtId, intensity },
        });
        break;
      }
      case 'expand': {
        const security = this.state.factions.districtSecurity[districtId] ?? SECURITY_BASE;
        const delta = (0.015 + 0.03 * rng()) * (1 - security * 0.6);
        this.changeTerritory(faction, districtId, delta, 'expansion');
        // Disputa por território desgasta a relação com facções rivais presentes no distrito.
        for (const rival of this.rivalsPresent(faction, districtId)) {
          const current = faction.relations[rival.id] ?? 0;
          const next = roundTo(clamp(current - 0.03, -1, 1), 4);
          faction.relations[rival.id] = next;
          rival.relations[faction.id] = next;
        }
        emit('expand');
        break;
      }
      case 'attack': {
        const warRival = this.rivalsPresent(faction, districtId).find((rival) => faction.atWarWith.includes(rival.id));
        if (!warRival) {
          // Guerra encerrada no distrito: saqueia em vez de atacar.
          faction.treasury = roundTo(faction.treasury + 30 * intensity, 4);
          emit('robbery');
          break;
        }
        const rivalControl = warRival.territory[districtId] ?? 0;
        const loss = Math.min(rivalControl, 0.03 + 0.06 * intensity);
        this.setTerritory(warRival, districtId, rivalControl - loss, 'war');
        this.changeTerritory(faction, districtId, loss * 0.5, 'war');
        warRival.influence = roundTo(clamp(warRival.influence - 0.05 * intensity, 0, 1), 4);
        warRival.treasury = Math.max(0, roundTo(warRival.treasury - 20 * intensity, 4));
        faction.influence = roundTo(clamp(faction.influence + 0.01 * intensity, 0, 1), 4);
        emit('attack');

        if (warRival.leaderAlive && rng() < 0.05 * intensity) {
          warRival.leaderAlive = false;
          warRival.influence = roundTo(clamp(warRival.influence - 0.15, 0, 1), 4);
          this.bus.publish('faction/leader-killed', {
            factionId: warRival.id,
            leaderName: warRival.leaderName,
            districtId,
            byFactionId: faction.id,
          });
          recordWorldEvent(this.state, {
            category: 'factions',
            type: 'leader-killed',
            description: `${warRival.leaderName}, líder de ${warRival.name}, foi morto em ${district.name} por ${faction.name}.`,
            data: { factionId: warRival.id, byFactionId: faction.id, districtId },
          });
        }
        if (warRival.influence <= DEFEAT_INFLUENCE_THRESHOLD) this.defeatFaction(warRival, faction, districtId);
        break;
      }
    }
  }

  private changeTerritory(
    faction: FactionState,
    districtId: DistrictId,
    delta: number,
    reason: 'expansion' | 'war' | 'collapse',
  ): void {
    const oldControl = faction.territory[districtId] ?? 0;
    this.setTerritory(faction, districtId, oldControl + delta, reason);
  }

  private setTerritory(
    faction: FactionState,
    districtId: DistrictId,
    nextControl: number,
    reason: 'expansion' | 'war' | 'collapse',
  ): void {
    const oldControl = faction.territory[districtId] ?? 0;
    const newControl = roundTo(clamp(nextControl, 0, 1), 4);
    if (newControl === oldControl) return;
    faction.territory[districtId] = newControl;
    this.bus.publish('faction/territory-changed', {
      factionId: faction.id,
      districtId,
      oldControl,
      newControl,
      reason,
    });
    // Registra no histórico quando a fronteira muda de faixa (25%, 50%, 75%, 100%).
    const oldBucket = Math.min(TERRITORY_LOG_BUCKETS, Math.floor(oldControl * TERRITORY_LOG_BUCKETS));
    const newBucket = Math.min(TERRITORY_LOG_BUCKETS, Math.floor(newControl * TERRITORY_LOG_BUCKETS));
    if (oldBucket !== newBucket) {
      const districtName = DISTRICTS.find((item) => item.id === districtId)?.name ?? districtId;
      recordWorldEvent(this.state, {
        category: 'factions',
        type: 'territory-changed',
        description: `${faction.name} passou a controlar ${Math.round(newControl * 100)}% de ${districtName}.`,
        data: { factionId: faction.id, districtId, newControl, reason },
      });
    }
  }

  private defeatFaction(loser: FactionState, winner: FactionState, districtId: DistrictId): void {
    loser.defeated = true;
    loser.defeatedAtTick = this.state.tick;
    loser.atWarWith = [];
    for (const other of Object.values(this.state.factions.factions)) {
      other.atWarWith = other.atWarWith.filter((id) => id !== loser.id);
    }
    for (const district of DISTRICTS) {
      const remaining = loser.territory[district.id] ?? 0;
      if (remaining <= 0) continue;
      loser.territory[district.id] = 0;
      const winnerControl = winner.territory[district.id] ?? 0;
      winner.territory[district.id] = roundTo(clamp(winnerControl + remaining, 0, 1), 4);
    }
    this.bus.publish('faction/war-ended', { winner: winner.id, loser: loser.id, districtId });
    this.bus.publish('faction/defeated', { factionId: loser.id, byFactionId: winner.id });
    recordWorldEvent(this.state, {
      category: 'factions',
      type: 'war-ended',
      description: `${winner.name} derrotou ${loser.name}; seus territórios foram incorporados permanentemente.`,
      data: { winner: winner.id, loser: loser.id, districtId },
    });
  }

  private resolveDiplomacy(tick: number): void {
    if (tick % 16 !== 0) return;
    const factions = Object.values(this.state.factions.factions).filter((faction) => !faction.defeated);
    for (let first = 0; first < factions.length; first += 1) {
      for (let second = first + 1; second < factions.length; second += 1) {
        const a = factions[first];
        const b = factions[second];
        if (a.atWarWith.includes(b.id)) continue;
        const relation = a.relations[b.id] ?? 0;
        if (relation > WAR_RELATION_THRESHOLD) continue;
        const contested = DISTRICTS.find(
          (district) => (a.territory[district.id] ?? 0) > 0.05 && (b.territory[district.id] ?? 0) > 0.05,
        );
        if (!contested) continue;
        const rng = createRng(this.state.seed, 'diplomacy', a.id, b.id, tick);
        if (rng() > 0.25) continue;
        const attacker = a.aggression >= b.aggression ? a : b;
        const defender = attacker.id === a.id ? b : a;
        a.relations[b.id] = -1;
        b.relations[a.id] = -1;
        attacker.atWarWith.push(defender.id);
        defender.atWarWith.push(attacker.id);
        this.bus.publish('faction/war-declared', {
          attacker: attacker.id,
          defender: defender.id,
          districtId: contested.id,
        });
        recordWorldEvent(this.state, {
          category: 'factions',
          type: 'war-declared',
          description: `${attacker.name} declarou guerra a ${defender.name} por controle de ${contested.name}.`,
          data: { attacker: attacker.id, defender: defender.id, districtId: contested.id },
        });
      }
    }
  }
}

export { ACTION_LABELS, SERVICE_LABELS, SERVICE_TYPES };
