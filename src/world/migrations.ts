// Registro de migrações de schema do save.
// Ao mudar o schema persistente, adicione uma migração contígua (vN -> vN+1) aqui.
// Uma migração NUNCA pode descartar histórico (worldLog) nem reiniciar estado do mundo.

import type { Migration } from './SaveManager.js';

export const migrations: Migration[] = [];

/** Valida se as migrações cobrem todas as versões entre `fromVersion` e `toVersion`. */
export function validateMigrationChain(migrationList: Migration[], fromVersion: number, toVersion: number): void {
  for (let version = fromVersion; version < toVersion; version += 1) {
    const next = migrationList.find((migration) => migration.from === version);
    if (!next) throw new Error(`Migração ausente: v${version} -> v${version + 1}`);
    if (next.to !== version + 1) throw new Error(`Migração inválida: v${version} deve apontar para v${version + 1}`);
  }
}
