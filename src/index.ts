// Demonstração headless do núcleo: carrega ou cria o save, roda N ticks e imprime um resumo em PT-BR.

import path from 'node:path';
import { DISTRICTS, RESOURCE_KINDS, SERVICE_TYPES } from './config/portoErebo.js';
import { SimulationEngine } from './systems/SimulationEngine.js';
import { SaveManager } from './world/SaveManager.js';
import { createInitialWorld } from './world/initialState.js';
import { migrations } from './world/migrations.js';
import { FileSaveStorage } from './world/storage.js';

function parseTicks(argv: string[]): number {
  const index = argv.indexOf('--ticks');
  if (index >= 0 && argv[index + 1]) {
    const value = Number.parseInt(argv[index + 1], 10);
    if (Number.isInteger(value) && value > 0) return value;
  }
  return 60;
}

function formatNumber(value: number, decimals = 2): string {
  return value.toLocaleString('pt-BR', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

async function main(): Promise<void> {
  const ticks = parseTicks(process.argv.slice(2));
  const saveDirectory = process.env.ZERO_SUM_SAVE_DIR ?? path.resolve(process.cwd(), 'saves');
  const storage = new FileSaveStorage(saveDirectory);
  const saveManager = new SaveManager({ storage, slot: 'porto-erebo', migrations });

  let state = await saveManager.load();
  if (state === null) {
    state = createInitialWorld();
    await saveManager.save(state);
    console.log(`Novo mundo criado e salvo em ${saveDirectory} (tick ${state.tick}).`);
  } else {
    console.log(`Save carregado de ${saveDirectory} (tick ${state.tick}).`);
  }

  const engine = new SimulationEngine({ state, saveManager, autosaveEveryTicks: 50 });
  engine.bus.subscribe('infra/outage', (event) => {
    console.log(`  [tick ${state.tick}] apagão: ${event.serviceType} em ${event.districtId} (nível ${formatNumber(event.serviceLevel * 100, 0)}%)`);
  });
  engine.bus.subscribe('economy/shortage-started', (event) => {
    console.log(`  [tick ${state.tick}] escassez de ${event.resource} em ${event.districtId}`);
  });
  engine.bus.subscribe('politics/government-changed', (event) => {
    console.log(`  [tick ${state.tick}] governo alterado: ${event.method} -> ${event.form}`);
  });

  await engine.tick(ticks);
  await engine.save();

  console.log(`\n=== ZERO-SUM — resumo do estado (tick ${state.tick}) ===`);
  console.log('\nDistritos:');
  for (const district of DISTRICTS) {
    const economy = state.economy.districts[district.id];
    const infra = state.infrastructure.districts[district.id];
    const approval = state.politics.approval[district.id];
    console.log(`- ${district.name}`);
    console.log(
      `  aprovação ${formatNumber(approval * 100, 0)}% | serviços: ` +
        SERVICE_TYPES.map((type) => `${type} ${formatNumber(infra.services[type] * 100, 0)}%`).join(', '),
    );
    console.log(
      '  mercados: ' +
        RESOURCE_KINDS.map((resource) => {
          const market = economy.markets[resource];
          const ratio = Math.round((market.stock / market.capacity) * 100);
          return `${resource} ${formatNumber(market.stock, 0)}/${market.capacity} (${ratio}%, $${formatNumber(market.price, 2)}${market.shortage ? ', ESCASSEZ' : ''})`;
        }).join(' | '),
    );
    const sizes = engine.chunks.getRegisteredChunks().filter((chunk) => chunk.districtId === district.id);
    const layer = engine.chunks.getLayerForDistrict(district.id);
    console.log(`  chunk ${sizes.map((chunk) => chunk.key).join(',')} | camada de simulação: ${layer}`);
  }

  console.log('\nPolítica:');
  console.log(
    `  imposto ${formatNumber(state.politics.taxRate * 100, 1)}% | orçamento ${formatNumber(state.politics.budget, 0)} | ` +
      `corrupção ${formatNumber(state.politics.corruption * 100, 0)}% | governo: ${state.politics.government.form} (${state.politics.government.method})`,
  );
  console.log(`  leis ativas: ${state.politics.laws.filter((law) => law.active).map((law) => `${law.kind}@${law.districtId}`).join(', ') || 'nenhuma'}`);

  console.log('\nFacções:');
  for (const faction of Object.values(state.factions.factions)) {
    console.log(
      `- ${faction.name} (líder ${faction.leaderName}${faction.leaderAlive ? '' : ', MORTO'}${faction.defeated ? ', DERROTADA' : ''}) ` +
        `caixa ${formatNumber(faction.treasury, 0)} | influência ${formatNumber(faction.influence * 100, 0)}% | ` +
        `agressividade ${formatNumber(faction.aggression * 100, 0)}% | território: ` +
        Object.entries(faction.territory).map(([id, value]) => `${id} ${Math.round(value * 100)}%`).join(', '),
    );
  }
  console.log(`  segurança por distrito: ${Object.entries(state.factions.districtSecurity).map(([id, value]) => `${id} ${Math.round(value * 100)}%`).join(', ')}`);

  const destroyed = Object.values(state.infrastructure.facilities).filter((facility) => facility.destroyed);
  console.log(`\nInstalações destruídas: ${destroyed.length > 0 ? destroyed.map((facility) => facility.name).join(', ') : 'nenhuma'}`);
  const logCounts = state.worldLog.reduce<Record<string, number>>((acc, entry) => {
    acc[entry.category] = (acc[entry.category] ?? 0) + 1;
    return acc;
  }, {});
  console.log(`Histórico do mundo: ${state.worldLog.length} entradas (${Object.entries(logCounts).map(([category, count]) => `${category}: ${count}`).join(', ') || 'vazio'})`);
  const recent = state.worldLog.slice(-6);
  if (recent.length > 0) {
    console.log('Últimos registros:');
    for (const entry of recent) console.log(`  [tick ${entry.tick}] ${entry.description}`);
  }
  engine.dispose();
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
