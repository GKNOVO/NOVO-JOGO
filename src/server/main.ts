// Servidor do jogo ZERO-SUM — Porto Érebo.
// - Roda a simulação headless (SimulationEngine) em ticks fixos, independentes da renderização.
// - Serve o cliente web (public/) e os módulos puros compilados (dist/).
// - Envia snapshots por SSE e recebe comandos do jogador por HTTP POST.
// - Persiste o mundo no mesmo SaveManager versionado da CLI (nunca reseta um save existente).

import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DISTRICTS,
  RESOURCE_KINDS,
  RESOURCE_LABELS,
  SERVICE_LABELS,
  SERVICE_TYPES,
} from '../config/portoErebo.js';
import {
  INTERACT_RANGE,
  createCityLayout,
  districtAt,
  nearestFreePoint,
  isBlocked,
} from '../config/cityLayout.js';
import { SimulationEngine } from '../systems/SimulationEngine.js';
import type { ActionResult, PoiAction } from '../systems/PlayerSystem.js';
import { SaveManager } from '../world/SaveManager.js';
import { createInitialWorld } from '../world/initialState.js';
import { migrations } from '../world/migrations.js';
import { FileSaveStorage } from '../world/storage.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '../../..');
const PUBLIC_DIR = path.join(PROJECT_ROOT, 'public');
const DIST_DIR = path.join(PROJECT_ROOT, 'dist');
const PORT = Number.parseInt(process.env.PORT ?? '3000', 10);
const HOST = process.env.HOST ?? '0.0.0.0';
const SAVE_DIR = process.env.ZERO_SUM_SAVE_DIR ?? path.join(PROJECT_ROOT, 'saves');

const LOOP_MS = 50; // 20 Hz: movimento do jogador
const SIM_EVERY_LOOPS = 4; // 5 ticks de simulação por segundo
const BROADCAST_MS = 100; // 10 Hz: snapshots para os clientes
const PLAYER_SPEED = 62; // unidades por segundo
const RANGE_SLACK = 2; // margem para o prompt de interação

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

interface SseClient {
  id: number;
  res: http.ServerResponse;
}

interface WorldContext {
  engine: SimulationEngine;
  saveManager: SaveManager;
  moveTarget: { x: number; y: number } | null;
  clientIdCounter: number;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function buildSnapshot(ctx: WorldContext): unknown {
  const state = ctx.engine.state;
  const player = state.player;
  const layout = ctx.engine.layout;
  const districtId = districtAt(layout, player.x, player.y);
  const fps = ctx.engine.chunks.getLayerForDistrict(districtId);

  const districts = DISTRICTS.map((district) => {
    const economy = state.economy.districts[district.id];
    const infra = state.infrastructure.districts[district.id];
    const dominant = ctx.engine.player.dominantFaction(district.id);
    return {
      id: district.id,
      name: district.name,
      approval: round2(state.politics.approval[district.id] ?? 0),
      security: round2(state.factions.districtSecurity[district.id] ?? 0),
      layer: ctx.engine.chunks.getLayerForDistrict(district.id),
      dominantFaction: dominant ? dominant.id : null,
      services: SERVICE_TYPES.map((type) => round2(infra.services[type])),
      outages: SERVICE_TYPES.map((type) => infra.outageActive[type]),
      markets: Object.fromEntries(
        RESOURCE_KINDS.map((resource) => {
          const market = economy.markets[resource];
          return [
            resource,
            {
              price: round2(market.price),
              stockRatio: round2(market.stock / market.capacity),
              shortage: market.shortage,
            },
          ];
        }),
      ),
      facilities: Object.values(state.infrastructure.facilities)
        .filter((facility) => facility.districtId === district.id)
        .map((facility) => ({
          id: facility.id,
          name: facility.name,
          type: facility.type,
          condition: round2(facility.condition),
          operational: facility.operational,
          destroyed: facility.destroyed,
        })),
      hqName: dominant ? `QG: ${dominant.name}` : 'Quartel do Crime',
    };
  });

  const factions = Object.values(state.factions.factions).map((faction) => ({
    id: faction.id,
    name: faction.name,
    leaderName: faction.leaderName,
    leaderAlive: faction.leaderAlive,
    defeated: faction.defeated,
    treasury: round2(faction.treasury),
    influence: round2(faction.influence),
    aggression: round2(faction.aggression),
    atWarWith: [...faction.atWarWith],
    territory: Object.fromEntries(
      DISTRICTS.map((district) => [district.id, round2(faction.territory[district.id] ?? 0)]),
    ),
  }));

  const nearPoi = ctx.engine.player.nearestPoi(INTERACT_RANGE + RANGE_SLACK);
  let near: { poi: unknown; actions: PoiAction[] } | null = null;
  if (nearPoi) {
    const actions = ctx.engine.player.describePoi(nearPoi).map((action) => ({
      ...action,
      enabled: action.enabled && ctx.engine.player.distanceToPoi(nearPoi) <= INTERACT_RANGE,
    }));
    near = {
      poi: {
        id: nearPoi.id,
        type: nearPoi.type,
        name: nearPoi.name,
        districtId: nearPoi.districtId,
        x: nearPoi.x,
        y: nearPoi.y,
      },
      actions,
    };
  }

  return {
    now: Date.now(),
    tick: state.tick,
    layer: fps,
    player: {
      x: round2(player.x),
      y: round2(player.y),
      money: round2(player.money),
      health: round2(player.health),
      wanted: round2(player.wanted),
      districtId,
      contract: player.contract,
      stats: player.stats,
    },
    politics: {
      taxRate: round2(state.politics.taxRate),
      budget: round2(state.politics.budget),
      corruption: round2(state.politics.corruption),
      government: state.politics.government.form,
      governmentMethod: state.politics.government.method,
      laws: state.politics.laws
        .filter((law) => law.active)
        .map((law) => `${law.kind}@${law.districtId}`),
      worldLogLength: state.worldLog.length,
    },
    districts,
    factions,
    near,
    logTotal: state.worldLog.length,
    logTail: state.worldLog.slice(-10).map((entry) => ({
      tick: entry.tick,
      category: entry.category,
      description: entry.description,
    })),
  };
}

async function main(): Promise<void> {
  const storage = new FileSaveStorage(SAVE_DIR);
  const saveManager = new SaveManager({ storage, slot: 'porto-erebo', migrations });

  let state = await saveManager.load();
  if (state === null) {
    state = createInitialWorld();
    await saveManager.save(state);
    console.log(`Novo mundo criado e salvo em ${SAVE_DIR} (tick ${state.tick}).`);
  } else {
    console.log(`Save carregado de ${SAVE_DIR} (tick ${state.tick}).`);
  }

  const layout = createCityLayout();
  // Se um save antigo deixou o jogador dentro de um prédio ou no mar, move para o ponto livre mais próximo.
  const free = nearestFreePoint(layout, state.player.x, state.player.y);
  if (free.x !== state.player.x || free.y !== state.player.y) {
    state.player.x = free.x;
    state.player.y = free.y;
  }

  const engine = new SimulationEngine({ state, saveManager, autosaveEveryTicks: 40, layout });
  const ctx: WorldContext = { engine, saveManager, moveTarget: null, clientIdCounter: 0 };
  const clients = new Set<SseClient>();

  const bootstrap = {
    layout,
    districts: DISTRICTS.map((district) => ({
      id: district.id,
      name: district.name,
      population: district.population,
      chunk: district.chunk,
    })),
    resources: RESOURCE_LABELS,
    services: SERVICE_LABELS,
    resourceKinds: RESOURCE_KINDS,
    serviceTypes: SERVICE_TYPES,
    interactRange: INTERACT_RANGE,
    worldName: 'Porto Érebo',
    saveDirectory: SAVE_DIR,
  };

  const broadcast = (): void => {
    if (clients.size === 0) return;
    const payload = `data: ${JSON.stringify(buildSnapshot(ctx))}\n\n`;
    for (const client of clients) {
      try {
        client.res.write(payload);
      } catch {
        clients.delete(client);
      }
    }
  };

  // Cliente SSE.
  const handleStream = (req: http.IncomingMessage, res: http.ServerResponse): void => {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write('retry: 1000\n\n');
    ctx.clientIdCounter += 1;
    const client: SseClient = { id: ctx.clientIdCounter, res };
    clients.add(client);
    res.write(`data: ${JSON.stringify(buildSnapshot(ctx))}\n\n`);
    req.on('close', () => {
      clients.delete(client);
    });
  };

  const readJsonBody = (req: http.IncomingMessage): Promise<Record<string, unknown>> =>
    new Promise((resolve, reject) => {
      let size = 0;
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > 16384) {
          reject(new Error('corpo grande demais'));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as unknown;
          resolve(typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {});
        } catch (error) {
          reject(error);
        }
      });
      req.on('error', reject);
    });

  const handleCommand = async (req: http.IncomingMessage, res: http.ServerResponse): Promise<void> => {
    try {
      const body = await readJsonBody(req);
      const type = String(body.type ?? '');
      let result: ActionResult = { ok: false, message: 'Comando desconhecido.' };

      if (type === 'move') {
        const x = Number(body.x);
        const y = Number(body.y);
        if (Number.isFinite(x) && Number.isFinite(y)) {
          ctx.moveTarget = {
            x: clamp(x, 3, layout.worldWidth - 3),
            y: clamp(y, 3, layout.worldHeight - 3),
          };
          result = { ok: true, message: '' };
        } else {
          result = { ok: false, message: 'Destino inválido.' };
        }
      } else if (type === 'stop') {
        ctx.moveTarget = null;
        result = { ok: true, message: '' };
      } else if (type === 'action') {
        const poiId = String(body.poiId ?? '');
        const actionId = String(body.actionId ?? '');
        result = engine.player.perform(poiId, actionId);
      }

      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(result));
    } catch (error) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, message: `Comando inválido: ${(error as Error).message}` }));
    }
  };

  const serveStatic = async (pathname: string, res: http.ServerResponse): Promise<void> => {
    let target: string;
    let relative: string;
    if (pathname === '/' || pathname === '/index.html') {
      target = path.join(PUBLIC_DIR, 'index.html');
      relative = 'index.html';
    } else if (pathname.startsWith('/dist/')) {
      relative = pathname.slice('/dist/'.length);
      target = path.join(DIST_DIR, relative);
    } else {
      relative = pathname.slice(1);
      target = path.join(PUBLIC_DIR, relative);
    }
    const resolved = path.resolve(target);
    const allowedRoot = pathname.startsWith('/dist/') ? DIST_DIR : PUBLIC_DIR;
    if (!resolved.startsWith(allowedRoot + path.sep) && resolved !== path.join(PUBLIC_DIR, 'index.html')) {
      res.writeHead(403);
      res.end('Acesso negado');
      return;
    }
    try {
      const data = await readFile(resolved);
      const type = MIME[path.extname(resolved).toLowerCase()] ?? 'application/octet-stream';
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache' });
      res.end(data);
    } catch {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Não encontrado');
    }
  };

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    if (req.method === 'GET' && url.pathname === '/api/bootstrap') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache' });
      res.end(JSON.stringify(bootstrap));
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/stream') {
      handleStream(req, res);
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/command') {
      void handleCommand(req, res);
      return;
    }
    if (req.method === 'GET') {
      void serveStatic(url.pathname, res);
      return;
    }
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Método não permitido');
  });

  // Loop do jogo: movimento do jogador a 20 Hz e simulação em ticks fixos (5 Hz).
  let simCounter = 0;
  let simBusy = false;
  const loop = setInterval(() => {
    const player = state.player;
    const target = ctx.moveTarget;
    if (target) {
      const dx = target.x - player.x;
      const dy = target.y - player.y;
      const distance = Math.hypot(dx, dy);
      const step = (PLAYER_SPEED * LOOP_MS) / 1000;
      if (distance <= step + 0.15) {
        if (!isBlocked(layout, target.x, target.y)) {
          player.x = target.x;
          player.y = target.y;
        }
        ctx.moveTarget = null;
        void engine.movePlayer(player.x, player.y).catch(() => undefined);
      } else {
        const vx = (dx / distance) * step;
        const vy = (dy / distance) * step;
        let nextX = player.x + vx;
        let nextY = player.y + vy;
        if (isBlocked(layout, nextX, player.y)) nextX = player.x;
        if (isBlocked(layout, nextX, nextY)) nextY = player.y;
        if (nextX !== player.x || nextY !== player.y) {
          void engine.movePlayer(nextX, nextY).catch(() => undefined);
        } else if (Math.hypot(player.x - target.x, player.y - target.y) > 1) {
          // Travou contra um obstáculo: cancela o destino.
          ctx.moveTarget = null;
        }
      }
    }

    simCounter += 1;
    if (simCounter % SIM_EVERY_LOOPS === 0 && !simBusy) {
      simBusy = true;
      engine
        .tick(1)
        .catch((error) => console.error('[simulação] erro no tick:', error))
        .finally(() => {
          simBusy = false;
        });
    }
  }, LOOP_MS);

  const broadcaster = setInterval(broadcast, BROADCAST_MS);

  const shutdown = async (): Promise<void> => {
    clearInterval(loop);
    clearInterval(broadcaster);
    for (const client of clients) {
      try {
        client.res.end();
      } catch {
        /* conexão já fechada */
      }
    }
    try {
      await engine.save();
      console.log(`Save gravado em ${saveManager.saveName} (tick ${state.tick}).`);
    } catch (error) {
      console.error('Falha ao salvar na saída:', error);
    }
    engine.dispose();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1500).unref();
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());

  server.listen(PORT, HOST, () => {
    console.log(`ZERO-SUM — Porto Érebo no ar em http://localhost:${PORT} (host ${HOST})`);
    console.log(`Servidor de jogo: ${clients.size} cliente(s) conectado(s). Ctrl+C salva e encerra.`);
  });
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
