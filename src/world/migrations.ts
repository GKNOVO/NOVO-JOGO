// Registro de migrações de schema do save.
// Ao mudar o schema persistente, adicione uma migração contígua (vN -> vN+1) aqui.
// Uma migração NUNCA pode descartar histórico (worldLog) nem reiniciar estado do mundo.

import type { Migration } from './SaveManager.js';

/** v1 -> v2: adiciona o estado do jogador (dinheiro, saúde, procurado, contrato e estatísticas). */
const migrationV1ToV2: Migration = {
  from: 1,
  to: 2,
  migrate: (state) => {
    const previousPlayer = (state.player ?? {}) as Record<string, unknown>;
    const player = {
      ...previousPlayer,
      money: 120,
      health: 100,
      wanted: 0,
      contract: null,
      workReadyAtTick: 0,
      robReadyAtTick: 0,
      stats: {
        shifts: 0,
        robberies: 0,
        contractsCompleted: 0,
        bribesPaid: 0,
        timesBusted: 0,
        moneyEarned: 0,
        moneySpent: 0,
      },
    };
    return { ...state, player, schemaVersion: 2 };
  },
};

export const migrations: Migration[] = [migrationV1ToV2];

/** Valida se as migrações cobrem todas as versões entre `fromVersion` e `toVersion`. */
export function validateMigrationChain(migrationList: Migration[], fromVersion: number, toVersion: number): void {
  for (let version = fromVersion; version < toVersion; version += 1) {
    const next = migrationList.find((migration) => migration.from === version);
    if (!next) throw new Error(`Migração ausente: v${version} -> v${version + 1}`);
    if (next.to !== version + 1) throw new Error(`Migração inválida: v${version} deve apontar para v${version + 1}`);
  }
}
