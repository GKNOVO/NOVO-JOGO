// Pilar 2 — Política e Governança: impostos, aprovação, corrupção, leis dinâmicas, eleições e golpes.

import type { EventBus } from '../core/EventBus.js';
import { clamp, roundTo } from '../core/math.js';
import type { DistrictId, GovernmentForm, LawKind } from '../core/events.js';
import { DISTRICTS, SERVICE_TYPES } from '../config/portoErebo.js';
import { recordWorldEvent } from '../world/schema.js';
import type { WorldState } from '../world/schema.js';

const ELECTION_PERIOD = 400;
const BUDGET_RESERVE = 250;
const APPROVAL_BASELINE = 0.55;
const APPROVAL_RECOVERY = 0.003;
const APPROVAL_INFRA_WEIGHT = 0.0025;
const CORRUPTION_DECAY = 0.0004;
const CORRUPTION_CRISIS_GROWTH = 0.0006;
const LAW_COSTS: Record<LawKind, number> = {
  antiCrime: 120,
  emergencySecurity: 200,
  martialLaw: 300,
  lenient: 0,
  taxCut: 0,
};
const LAW_LABELS: Record<LawKind, string> = {
  antiCrime: 'Lei Anticrime',
  emergencySecurity: 'Lei de Segurança Emergencial',
  martialLaw: 'Lei Marcial',
  lenient: 'Lei Branda (pressão das facções)',
  taxCut: 'Redução de Impostos',
};

export class PoliticsSystem {
  constructor(
    private readonly state: WorldState,
    private readonly bus: EventBus,
  ) {
    bus.subscribe('economy/tax-revenue', (event) => {
      this.state.politics.budget = roundTo(this.state.politics.budget + event.amount, 4);
    });
    bus.subscribe('economy/shortage-started', (event) => {
      this.adjustApproval(event.districtId, -0.05 * (0.5 + event.severity * 0.5), 'shortage');
    });
    bus.subscribe('infra/outage', (event) => {
      this.adjustApproval(event.districtId, -0.04, 'outage:' + event.serviceType);
    });
    bus.subscribe('infra/service-restored', (event) => {
      this.adjustApproval(event.districtId, 0.015, 'service-restored:' + event.serviceType);
    });
    bus.subscribe('infra/facility-destroyed', (event) => {
      this.adjustApproval(event.districtId, -0.03, 'facility-destroyed');
    });
    bus.subscribe('faction/action', (event) => {
      const politics = this.state.politics;
      const intensity = event.intensity;
      switch (event.kind) {
        case 'extortion':
          this.adjustApproval(event.districtId, -0.008 * intensity, 'extortion');
          this.addCrime(event.districtId, 1);
          break;
        case 'robbery':
          this.adjustApproval(event.districtId, -0.01 * intensity, 'robbery');
          this.addCrime(event.districtId, 1.2);
          break;
        case 'trafficking':
          this.adjustApproval(event.districtId, -0.006 * intensity, 'trafficking');
          this.addCrime(event.districtId, 0.8);
          break;
        case 'sabotage':
          this.adjustApproval(event.districtId, -0.01 * intensity, 'sabotage');
          this.addCrime(event.districtId, 1);
          break;
        case 'attack':
          this.adjustApproval(event.districtId, -0.02 * intensity, 'attack');
          this.addCrime(event.districtId, 1.5);
          break;
        case 'expand':
          this.adjustApproval(event.districtId, -0.003 * intensity, 'faction-expansion');
          this.addCrime(event.districtId, 0.4);
          break;
        case 'bribery':
          politics.corruption = roundTo(clamp(politics.corruption + 0.03 * intensity, 0, 1), 5);
          break;
      }
    });
    bus.subscribe('faction/territory-changed', (event) => {
      this.adjustApproval(event.districtId, -0.002, 'faction-territory');
    });
    bus.subscribe('faction/war-declared', (event) => {
      this.adjustApproval(event.districtId, -0.04, 'war-declared');
      this.addCrime(event.districtId, 2);
    });
    bus.subscribe('faction/leader-killed', (event) => {
      this.adjustApproval(event.districtId, -0.01, 'leader-killed');
    });
    bus.subscribe('crime/committed', (event) => {
      // Crime do jogador entra nas mesmas estatísticas que o crime das facções.
      if (event.kind === 'robbery') {
        this.adjustApproval(event.districtId, -0.012, 'player-robbery');
        this.addCrime(event.districtId, 1.2);
      } else {
        this.adjustApproval(event.districtId, -0.02, 'player-sabotage');
        this.addCrime(event.districtId, 1.6);
      }
    });
  }

  tick(tick: number): void {
    const politics = this.state.politics;

    for (const district of DISTRICTS) {
      const id = district.id;
      const infra = this.state.infrastructure.districts[id];
      const serviceAverage = infra
        ? SERVICE_TYPES.reduce((sum, type) => sum + infra.services[type], 0) / SERVICE_TYPES.length
        : 0;
      // Aprovação converge devagar para a base e reage à qualidade dos serviços urbanos.
      const recovery = (APPROVAL_BASELINE - politics.approval[id]) * APPROVAL_RECOVERY;
      const infraEffect = (serviceAverage - 0.8) * APPROVAL_INFRA_WEIGHT;
      this.adjustApproval(id, recovery + infraEffect, 'drift');
      politics.recentCrime[id] = Math.max(0, roundTo(politics.recentCrime[id] - 0.06, 4));
    }

    const approvalAverage = this.averageApproval();
    // Corrupção: cresce em crise, recua com governo apoiado (e sobe com subornos de facções).
    if (approvalAverage > 0.5) politics.corruption -= CORRUPTION_DECAY;
    else if (approvalAverage < 0.3) politics.corruption += CORRUPTION_CRISIS_GROWTH;
    politics.corruption = roundTo(clamp(politics.corruption, 0, 1), 5);

    this.enactDynamicLaws(tick);
    this.manageTaxes(tick);
    this.allocateBudget();
    if (tick - politics.lastElectionTick >= ELECTION_PERIOD) this.resolveGovernment(tick);
  }

  private averageApproval(): number {
    const values = DISTRICTS.map((district) => this.state.politics.approval[district.id] ?? 0);
    return values.reduce((sum, value) => sum + value, 0) / values.length;
  }

  private addCrime(districtId: DistrictId, amount: number): void {
    const politics = this.state.politics;
    politics.recentCrime[districtId] = roundTo((politics.recentCrime[districtId] ?? 0) + amount, 4);
  }

  private adjustApproval(districtId: DistrictId, delta: number, reason: string): void {
    const politics = this.state.politics;
    const oldValue = politics.approval[districtId];
    if (oldValue === undefined) return;
    const newValue = roundTo(clamp(oldValue + delta, 0, 1), 4);
    if (newValue === oldValue) return;
    politics.approval[districtId] = newValue;
    if (Math.abs(newValue - oldValue) >= 0.004) {
      this.bus.publish('politics/approval-changed', {
        districtId,
        oldApproval: oldValue,
        newApproval: newValue,
        reason,
      });
    }
  }

  private hasLaw(kind: LawKind, districtId: DistrictId | 'all'): boolean {
    return this.state.politics.laws.some(
      (law) => law.active && law.kind === kind && (law.districtId === districtId || law.districtId === 'all'),
    );
  }

  private enactLaw(kind: LawKind, target: DistrictId | 'all', tick: number): void {
    if (this.hasLaw(kind, target)) return;
    const politics = this.state.politics;
    const cost = LAW_COSTS[kind];
    if (cost > 0) politics.budget = Math.max(0, roundTo(politics.budget - cost, 4));
    const lawId = `law-${kind}-${target}-${tick}`;
    politics.laws.push({ id: lawId, kind, districtId: target, enactedAtTick: tick, active: true });
    this.bus.publish('politics/law-enacted', { lawId, kind, districtId: target });
    const targetName = target === 'all' ? 'Porto Érebo' : (DISTRICTS.find((item) => item.id === target)?.name ?? target);
    recordWorldEvent(this.state, {
      category: 'politics',
      type: 'law-enacted',
      description: `${LAW_LABELS[kind]} promulgada em ${targetName}.`,
      data: { lawId, kind, districtId: target, cost },
    });
  }

  private enactDynamicLaws(tick: number): void {
    const politics = this.state.politics;

    // Crime alto e persistente gera lei de repressão no distrito.
    for (const district of DISTRICTS) {
      const id = district.id;
      const hasSecurityLaw =
        this.hasLaw('antiCrime', id) || this.hasLaw('emergencySecurity', id) || this.hasLaw('martialLaw', id);
      if (politics.recentCrime[id] >= 3 && !hasSecurityLaw) {
        this.enactLaw('antiCrime', id, tick);
      }
    }

    // Guerra ativa em um distrito gera lei de segurança emergencial.
    const warDistricts = new Set<DistrictId>();
    for (const faction of Object.values(this.state.factions.factions)) {
      if (faction.atWarWith.length === 0) continue;
      for (const [districtId, control] of Object.entries(faction.territory)) {
        if (control > 0.05) warDistricts.add(districtId);
      }
    }
    for (const districtId of warDistricts) {
      if (!this.hasLaw('emergencySecurity', districtId) && !this.hasLaw('martialLaw', districtId)) {
        this.enactLaw('emergencySecurity', districtId, tick);
      }
    }

    // Facções fortes e corrompidas pressionam por uma lei branda.
    if (politics.corruption > 0.65 && !this.hasLaw('lenient', 'all')) {
      this.enactLaw('lenient', 'all', tick);
    }
  }

  private lastTaxChangeTick(): number {
    const log = this.state.worldLog;
    for (let index = log.length - 1; index >= 0; index -= 1) {
      if (log[index].type === 'tax-changed') return log[index].tick;
    }
    return -Infinity;
  }

  private manageTaxes(tick: number): void {
    const politics = this.state.politics;
    // Evita oscilações diárias: uma mudança a cada 30 ticks, no máximo.
    if (tick - this.lastTaxChangeTick() < 30) return;
    const approvalAverage = this.averageApproval();
    if (approvalAverage < 0.34 && politics.taxRate > 0.08 && politics.budget > 100) {
      // Revolta popular: corte de impostos como válvula de escape.
      this.changeTaxRate(-0.02, 'popular-unrest', tick);
      this.enactLaw('taxCut', 'all', tick);
    } else if (politics.budget < 150 && approvalAverage > 0.42 && politics.taxRate < 0.35) {
      // Caixa apertado: aumento gradual de imposto.
      this.changeTaxRate(0.01, 'budget-pressure', tick);
    } else if (politics.budget > 2500 && politics.taxRate > 0.08 && approvalAverage < 0.6) {
      // Superávit: devolução parcial via corte.
      this.changeTaxRate(-0.01, 'surplus', tick);
    }
  }

  private changeTaxRate(delta: number, reason: 'popular-unrest' | 'budget-pressure' | 'surplus' | 'coup' | 'election', tick: number): void {
    const politics = this.state.politics;
    const oldRate = politics.taxRate;
    const newRate = roundTo(clamp(oldRate + delta, 0.02, 0.5), 4);
    if (newRate === oldRate) return;
    politics.taxRate = newRate;
    this.bus.publish('politics/tax-changed', { districtId: 'all', oldRate, newRate, reason });
    recordWorldEvent(this.state, {
      category: 'politics',
      type: 'tax-changed',
      description: `Alíquota de impostos alterada de ${(oldRate * 100).toFixed(1)}% para ${(newRate * 100).toFixed(1)}% (${reason}).`,
      data: { oldRate, newRate, reason, tick },
    });
  }

  private allocateBudget(): void {
    const politics = this.state.politics;
    if (politics.budget <= BUDGET_RESERVE) return;

    let worstDistrict: DistrictId | null = null;
    let worstScore = Number.POSITIVE_INFINITY;
    for (const district of DISTRICTS) {
      const infra = this.state.infrastructure.districts[district.id];
      const score = infra
        ? SERVICE_TYPES.reduce((sum, type) => sum + infra.services[type], 0) / SERVICE_TYPES.length
        : 0;
      if (score < worstScore) {
        worstScore = score;
        worstDistrict = district.id;
      }
    }
    if (!worstDistrict) return;

    const worstHasDamage = Object.values(this.state.infrastructure.facilities).some(
      (facility) => facility.districtId === worstDistrict && !facility.destroyed && facility.condition < 0.85,
    );
    if (worstScore >= 0.92 || !worstHasDamage) return;

    const available = politics.budget - BUDGET_RESERVE;
    const amount = roundTo(Math.min(available, 45 + available * 0.12), 2);
    if (amount < 10) return;
    politics.budget = roundTo(politics.budget - amount, 4);
    this.bus.publish('politics/budget-allocated', {
      districtId: worstDistrict,
      amount,
      purpose: 'infrastructure',
    });
  }

  private resolveGovernment(tick: number): void {
    const politics = this.state.politics;
    politics.lastElectionTick = tick;
    const approvalAverage = roundTo(this.averageApproval(), 4);
    const corruption = roundTo(politics.corruption, 4);
    const government = politics.government;
    const wasJunta = government.form === 'junta';

    if (approvalAverage < 0.34 && corruption > 0.5 && government.form !== 'junta') {
      // Golpe: o conselho é dissolvido e uma junta assume (sem resetar economia, territórios ou histórico).
      politics.government = { form: 'junta', method: 'coup', sinceTick: tick };
      this.changeTaxRate(0.03, 'coup', tick);
      this.bus.publish('politics/government-changed', { method: 'coup', form: 'junta', approval: approvalAverage, corruption });
      recordWorldEvent(this.state, {
        category: 'politics',
        type: 'coup',
        description: `Golpe de estado em Porto Érebo: o conselho foi dissolvido e uma junta assumiu o poder (aprovação ${Math.round(approvalAverage * 100)}%, corrupção ${Math.round(corruption * 100)}%).`,
        data: { approval: approvalAverage, corruption, tick },
      });
      return;
    }

    // Sem golpe, a eleição sempre resulta em um conselho (o governo anterior pode ter sido uma junta).
    const newForm: GovernmentForm = 'council';
    const changedForm = wasJunta;
    politics.government = { form: newForm, method: 'election', sinceTick: tick };
    if (approvalAverage < 0.45) {
      // Novo governo busca apoio: corte de imposto e leve recuperação de aprovação.
      this.changeTaxRate(-0.01, 'election', tick);
      for (const district of DISTRICTS) this.adjustApproval(district.id, 0.06, 'election');
    }
    this.bus.publish('politics/government-changed', { method: 'election', form: newForm, approval: approvalAverage, corruption });
    recordWorldEvent(this.state, {
      category: 'politics',
      type: 'election',
      description:
        approvalAverage >= 0.45
          ? `Eleições realizadas: o conselho foi confirmado nas urnas (aprovação ${Math.round(approvalAverage * 100)}%).`
          : `Eleições realizadas: novo conselho eleito em meio à insatisfação popular (aprovação ${Math.round(approvalAverage * 100)}%).`,
      data: { approval: approvalAverage, corruption, changedForm, tick },
    });
  }
}
