// Persistência versionada do mundo com proteção contra resets e regressões.

import { createHash } from 'node:crypto';
import { stableStringify } from '../core/stableStringify.js';
import { assertValidWorldState, SCHEMA_VERSION } from './schema.js';
import type { WorldState } from './schema.js';
import type { SaveStorage } from './storage.js';

export const SAVE_FORMAT = 'zero-sum-save';

export class SaveError extends Error {
  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}

/** Arquivo de save corrompido ou com checksum inválido. */
export class SaveCorruptionError extends SaveError {}
/** Tentativa de gravar um estado que apaga progresso, histórico ou infraestrutura destruída. */
export class SaveRegressionError extends SaveError {}
/** Versão de schema não suportada ou sem migração. */
export class SaveVersionError extends SaveError {}

export interface Migration {
  from: number;
  to: number;
  migrate(state: Record<string, unknown>): Record<string, unknown>;
}

export interface SaveEnvelope {
  format: typeof SAVE_FORMAT;
  schemaVersion: number;
  savedAt: string;
  checksum: string;
  state: unknown;
}

export interface SaveManagerOptions {
  storage: SaveStorage;
  /** Nome do slot (padrão: "world"). */
  slot?: string;
  /** Versão de schema que este código grava/lê (padrão: SCHEMA_VERSION). */
  schemaVersion?: number;
  /** Migrações registradas. */
  migrations?: Migration[];
  /** Relógio injetável (testes). */
  now?: () => string;
}

/** Checksum determinístico do estado (SHA-256 do JSON canônico). */
export function saveChecksum(state: unknown): string {
  return createHash('sha256').update(stableStringify(state)).digest('hex');
}

export class SaveManager {
  private readonly storage: SaveStorage;
  private readonly slot: string;
  private readonly schemaVersion: number;
  private readonly migrations: Migration[];
  private readonly now: () => string;

  constructor(options: SaveManagerOptions) {
    this.storage = options.storage;
    this.slot = options.slot ?? 'world';
    this.schemaVersion = options.schemaVersion ?? SCHEMA_VERSION;
    this.migrations = [...(options.migrations ?? [])].sort((a, b) => a.from - b.from);
    this.now = options.now ?? (() => new Date().toISOString());
  }

  get saveName(): string {
    return `${this.slot}.save.json`;
  }

  get backupName(): string {
    return `${this.slot}.save.prev.json`;
  }

  async hasSave(): Promise<boolean> {
    return (await this.storage.read(this.saveName)) !== null;
  }

  /**
   * Salva o estado com escrita atômica.
   * Antes de gravar: valida invariantes e bloqueia qualquer regressão em relação ao save existente.
   * O save anterior é copiado para backup.
   */
  async save(state: WorldState): Promise<SaveEnvelope> {
    assertValidWorldState(state);
    if (state.schemaVersion !== this.schemaVersion) {
      throw new SaveVersionError(
        `Estado na v${state.schemaVersion} não pode ser gravado pelo código na v${this.schemaVersion}`,
      );
    }

    const previousRaw = await this.storage.read(this.saveName);
    if (previousRaw !== null) {
      const previous = this.decodeEnvelope(previousRaw);
      this.assertNoRegression(previous.state as WorldState, state);
      await this.storage.write(this.backupName, previousRaw);
    }

    const envelope: SaveEnvelope = {
      format: SAVE_FORMAT,
      schemaVersion: state.schemaVersion,
      savedAt: this.now(),
      checksum: saveChecksum(state),
      state,
    };
    await this.storage.write(this.saveName, `${JSON.stringify(envelope)}\n`);
    return envelope;
  }

  /**
   * Carrega o save do slot. Retorna null SOMENTE se o arquivo não existir.
   * Save corrompido, regressivo ou sem migração lança erro — nunca faz fallback silencioso para mundo novo.
   */
  async load(): Promise<WorldState | null> {
    const raw = await this.storage.read(this.saveName);
    if (raw === null) return null;
    const envelope = this.decodeEnvelope(raw);
    if (envelope.schemaVersion > this.schemaVersion) {
      throw new SaveVersionError(
        `Save na v${envelope.schemaVersion} é mais novo que o suportado (v${this.schemaVersion})`,
      );
    }

    let state = envelope.state as Record<string, unknown>;
    let version = envelope.schemaVersion;
    while (version < this.schemaVersion) {
      const migration = this.migrations.find((item) => item.from === version);
      if (!migration) {
        throw new SaveVersionError(`Sem migração de v${version} para v${version + 1}`);
      }
      state = migration.migrate(state);
      version = migration.to;
    }
    state = { ...state, schemaVersion: this.schemaVersion };

    try {
      assertValidWorldState(state);
    } catch (error) {
      throw new SaveCorruptionError(`Save inválido após carregamento/migração: ${(error as Error).message}`);
    }

    const previousRaw = await this.storage.read(this.backupName);
    if (previousRaw !== null) {
      try {
        const backup = this.decodeEnvelope(previousRaw);
        this.assertNoRegression(backup.state as WorldState, state as WorldState);
      } catch (error) {
        throw new SaveCorruptionError(`Save atual regrediu em relação ao backup: ${(error as Error).message}`);
      }
    }
    return state as WorldState;
  }

  private decodeEnvelope(raw: string): SaveEnvelope {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      throw new SaveCorruptionError(`JSON inválido no save: ${(error as Error).message}`);
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new SaveCorruptionError('Save não é um objeto JSON');
    }
    const envelope = parsed as Partial<SaveEnvelope>;
    if (envelope.format !== SAVE_FORMAT) throw new SaveCorruptionError('Formato de save desconhecido');
    if (!Number.isInteger(envelope.schemaVersion) || (envelope.schemaVersion as number) < 0) {
      throw new SaveCorruptionError('schemaVersion inválido no save');
    }
    if (typeof envelope.checksum !== 'string') throw new SaveCorruptionError('Checksum ausente no save');
    if (typeof envelope.state !== 'object' || envelope.state === null) {
      throw new SaveCorruptionError('Estado ausente no save');
    }
    const actual = saveChecksum(envelope.state);
    if (actual !== envelope.checksum) {
      throw new SaveCorruptionError('Checksum do save não confere (arquivo alterado ou corrompido)');
    }
    return envelope as SaveEnvelope;
  }

  /** Garante que o estado novo preserva tudo o que já existia no save anterior. */
  private assertNoRegression(existing: WorldState, next: WorldState): void {
    if (existing.worldId !== next.worldId) {
      throw new SaveRegressionError(`Save é de outro mundo ("${existing.worldId}" != "${next.worldId}")`);
    }
    if (next.tick < existing.tick) {
      throw new SaveRegressionError(`Tick regrediu: ${existing.tick} -> ${next.tick}`);
    }
    if (next.schemaVersion !== existing.schemaVersion && next.schemaVersion < existing.schemaVersion) {
      throw new SaveRegressionError('Versão de schema regrediu');
    }
    if (next.worldLog.length < existing.worldLog.length) {
      throw new SaveRegressionError('Histórico do mundo foi apagado ou truncado');
    }
    for (let index = 0; index < existing.worldLog.length; index += 1) {
      if (stableStringify(existing.worldLog[index]) !== stableStringify(next.worldLog[index])) {
        throw new SaveRegressionError(`Histórico do mundo foi reescrito na entrada ${index + 1}`);
      }
    }

    // Infraestrutura destruída não pode "voltar a existir" por reset.
    for (const [facilityId, facility] of Object.entries(existing.infrastructure.facilities)) {
      if (!facility.destroyed) continue;
      const candidate = next.infrastructure.facilities[facilityId];
      if (!candidate || !candidate.destroyed) {
        throw new SaveRegressionError(`Instalação destruída "${facilityId}" reapareceu no estado novo`);
      }
    }
    // Facção derrotada não pode ser ressuscitada.
    for (const [factionId, faction] of Object.entries(existing.factions.factions)) {
      if (!faction.defeated) continue;
      const candidate = next.factions.factions[factionId];
      if (!candidate || !candidate.defeated) {
        throw new SaveRegressionError(`Facção derrotada "${factionId}" foi restaurada no estado novo`);
      }
    }
    // Líder morto não pode voltar à vida.
    for (const [factionId, faction] of Object.entries(existing.factions.factions)) {
      if (faction.leaderAlive) continue;
      const candidate = next.factions.factions[factionId];
      if (!candidate || candidate.leaderAlive) {
        throw new SaveRegressionError(`Líder morto da facção "${factionId}" reapareceu vivo no estado novo`);
      }
    }
  }
}
