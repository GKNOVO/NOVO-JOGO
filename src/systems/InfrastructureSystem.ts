// Pilar 4 — Infraestrutura Urbana: desgaste, sabotagem, apagões e reparo com orçamento público.

import type { EventBus } from '../core/EventBus.js';
import { clamp, roundTo } from '../core/math.js';
import type { DistrictId, FacilityId, ServiceType } from '../core/events.js';
import { DISTRICTS, SERVICE_LABELS, SERVICE_TYPES } from '../config/portoErebo.js';
import { computeServiceLevel } from '../world/initialState.js';
import { recordWorldEvent } from '../world/schema.js';
import type { FacilityState, WorldState } from '../world/schema.js';

const WEAR_PER_TICK = 0.00035;
const OPERATIONAL_THRESHOLD = 0.15;
const OUTAGE_ENTER = 0.5;
const OUTAGE_EXIT = 0.65;
const DEGRADED_THRESHOLD = 0.5;
const DEGRADED_CLEAR = 0.6;
const SABOTAGE_BASE_DAMAGE = 0.18;
const SABOTAGE_INTENSITY_DAMAGE = 0.17;
/** Créditos necessários para recuperar 1.0 de condição de uma instalação. */
export const REPAIR_COST_PER_POINT = 1800;

type ConditionCause = 'wear' | 'sabotage' | 'collapse' | 'repair';

export class InfrastructureSystem {
  constructor(
    private readonly state: WorldState,
    private readonly bus: EventBus,
  ) {
    bus.subscribe('faction/action', (event) => {
      if (event.kind === 'sabotage' && event.facilityId) {
        this.applySabotage(event.facilityId, event.intensity);
      }
    });
    bus.subscribe('politics/budget-allocated', (event) => {
      if (event.purpose === 'infrastructure') this.applyRepairBudget(event.districtId, event.amount);
    });
  }

  tick(_tick: number): void {
    for (const facility of Object.values(this.state.infrastructure.facilities)) {
      if (facility.destroyed) continue;
      this.setCondition(facility, facility.condition - WEAR_PER_TICK, 'wear');
    }
    for (const district of DISTRICTS) this.recomputeServices(district.id);
  }

  private applySabotage(facilityId: FacilityId, intensity: number): void {
    const facility = this.state.infrastructure.facilities[facilityId];
    if (!facility || facility.destroyed) return;
    const damage = SABOTAGE_BASE_DAMAGE + SABOTAGE_INTENSITY_DAMAGE * clamp(intensity, 0, 1);
    this.setCondition(facility, facility.condition - damage, 'sabotage');
    this.recomputeServices(facility.districtId);
  }

  private applyRepairBudget(districtId: DistrictId, amount: number): void {
    if (amount <= 0) return;
    let pointsRemaining = amount / REPAIR_COST_PER_POINT;
    if (pointsRemaining <= 0) return;
    const candidates = Object.values(this.state.infrastructure.facilities)
      .filter((facility) => facility.districtId === districtId && !facility.destroyed && facility.condition < 1)
      .sort((a, b) => a.condition - b.condition);
    let repairedAny = false;
    for (const facility of candidates) {
      if (pointsRemaining <= 0) break;
      const deficit = 1 - facility.condition;
      const applied = Math.min(deficit, pointsRemaining);
      if (applied <= 0) continue;
      this.setCondition(facility, facility.condition + applied, 'repair');
      pointsRemaining -= applied;
      repairedAny = true;
      this.bus.publish('infra/facility-repaired', {
        facilityId: facility.id,
        districtId,
        condition: facility.condition,
        amountSpent: roundTo(applied * REPAIR_COST_PER_POINT, 2),
      });
    }
    if (repairedAny) this.recomputeServices(districtId);
  }

  private setCondition(facility: FacilityState, nextCondition: number, cause: ConditionCause): void {
    if (facility.destroyed) return;
    const raw = clamp(nextCondition, 0, 1);
    if (raw <= 0) {
      facility.condition = 0;
      facility.destroyed = true;
      facility.operational = false;
      facility.destroyedAtTick = this.state.tick;
      const destroyCause = cause === 'sabotage' ? 'sabotage' : 'collapse';
      this.bus.publish('infra/facility-destroyed', {
        facilityId: facility.id,
        districtId: facility.districtId,
        facilityType: facility.type,
        cause: destroyCause,
      });
      const district = DISTRICTS.find((item) => item.id === facility.districtId);
      recordWorldEvent(this.state, {
        category: 'infrastructure',
        type: 'facility-destroyed',
        description:
          `"${facility.name}" (${district?.name ?? facility.districtId}) foi destruída por ` +
          `${destroyCause === 'sabotage' ? 'sabotagem' : 'colapso estrutural'}.`,
        data: { facilityId: facility.id, districtId: facility.districtId, cause: destroyCause },
      });
      return;
    }

    facility.condition = roundTo(raw, 5);
    facility.operational = facility.condition > OPERATIONAL_THRESHOLD;

    if (cause === 'sabotage') {
      this.bus.publish('infra/facility-damaged', {
        facilityId: facility.id,
        districtId: facility.districtId,
        facilityType: facility.type,
        condition: facility.condition,
        cause: 'sabotage',
      });
    } else if (cause === 'wear' && facility.condition < DEGRADED_THRESHOLD && !facility.degradedReported) {
      facility.degradedReported = true;
      this.bus.publish('infra/facility-damaged', {
        facilityId: facility.id,
        districtId: facility.districtId,
        facilityType: facility.type,
        condition: facility.condition,
        cause: 'wear',
      });
    }
    if (facility.condition > DEGRADED_CLEAR && facility.degradedReported) {
      facility.degradedReported = false;
    }
  }

  private recomputeServices(districtId: DistrictId): void {
    const districtState = this.state.infrastructure.districts[districtId];
    if (!districtState) return;
    const districtFacilities = Object.values(this.state.infrastructure.facilities).filter(
      (facility) => facility.districtId === districtId,
    );
    const districtName = DISTRICTS.find((item) => item.id === districtId)?.name ?? districtId;
    for (const type of SERVICE_TYPES) {
      const serviceLevel = computeServiceLevel(districtFacilities, type);
      districtState.services[type] = serviceLevel;
      const outage = districtState.outageActive[type];
      if (!outage && serviceLevel < OUTAGE_ENTER) {
        districtState.outageActive[type] = true;
        this.bus.publish('infra/outage', { districtId, serviceType: type, serviceLevel });
        recordWorldEvent(this.state, {
          category: 'infrastructure',
          type: 'outage-started',
          description: `Falha no serviço de ${SERVICE_LABELS[type]} em ${districtName} (nível ${Math.round(serviceLevel * 100)}%).`,
          data: { districtId, serviceType: type, serviceLevel },
        });
      } else if (outage && serviceLevel > OUTAGE_EXIT) {
        districtState.outageActive[type] = false;
        this.bus.publish('infra/service-restored', { districtId, serviceType: type, serviceLevel });
      }
    }
  }
}

export type { ServiceType };
