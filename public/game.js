// Cliente de ZERO-SUM — Porto Érebo.
// Renderiza o mundo a partir dos snapshots do servidor (SSE) e envia comandos por HTTP.
// A renderização não decide regras: toda a simulação (economia, política, crime, infraestrutura,
// jogador) roda no servidor headless em ticks fixos.

import { coastX, isWater, districtAt, INTERACT_RANGE } from '/dist/src/config/cityLayout.js';

const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
const $ = (id) => document.getElementById(id);

const DAY_TICKS = 600;
const CYAN = '#4de3ff';
const AMBER = '#ffd166';
const RED = '#ff5d73';
const GREEN = '#52e0a0';
const VIOLET = '#b07cff';
const MAGENTA = '#ff4fa3';
const POI_COLORS = { job: '#52e0a0', market: '#ffb84d', hospital: '#ff5d73', faction: '#b07cff', facility: '#45c8ff' };
const FACILITY_LABELS = { power: 'ENERGIA', water: 'ÁGUA', transport: 'TRANSPORTE', comms: 'COMUNS' };

const THEMES = {
  downtown: { hue: 222, sat: 24, light: 43, block: '#20283a', blockAlt: '#273145', window: [255, 216, 150], accents: ['#3fe8ff', '#ff4fae', '#ffd166'] },
  harbor: { hue: 204, sat: 18, light: 40, block: '#23303b', blockAlt: '#293742', window: [255, 210, 140], accents: ['#5ad1ff'] },
  industrial: { hue: 25, sat: 20, light: 35, block: '#2c2624', blockAlt: '#322b28', window: [255, 190, 120], accents: ['#ff9d4d'] },
  outskirts: { hue: 140, sat: 14, light: 31, block: '#1d2820', blockAlt: '#212d24', window: [255, 204, 140], accents: ['#a7f3d0'] },
};

let bootstrap = null;
let layout = null;
let snapshot = null;
let ready = false;
let entered = false;
let vw = window.innerWidth;
let vh = window.innerHeight;
let dpr = 1;

const view = { zoom: 5.4 };
const playerView = { x: 448, y: 448, rx: 448, ry: 448, fx: 0, fy: -1, moving: false };
const camera = { x: 448, y: 448 };
const S = {
  keys: new Set(),
  wasKeyMoving: false,
  lastMoveSend: 0,
  lastLogTotal: -1,
  lastFrame: performance.now(),
  time: 0,
  ticker: [],
  clickMarker: null,
  promptSignature: '',
  connected: false,
  facilityState: new Map(),
  panelAt: 0,
  hudAt: 0,
  mapAt: 0,
};

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function hash01(a, b, c = 0) {
  let h = (Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263) + Math.imul(c | 0, 1440662683)) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function districtName(id) {
  const district = snapshot?.districts.find((item) => item.id === id);
  return district ? district.name : id;
}

function getDistrict(id) {
  return snapshot?.districts.find((item) => item.id === id) || null;
}

function powerOn(districtId) {
  const district = getDistrict(districtId);
  if (!district) return true;
  return !district.outages[0] && district.services[0] >= 0.5;
}

function nightFactor() {
  if (!snapshot) return 0;
  const phase = (snapshot.tick % DAY_TICKS) / DAY_TICKS;
  const daylight = 0.5 + 0.5 * Math.cos(phase * Math.PI * 2);
  return clamp((0.38 - daylight) / 0.3, 0, 1);
}

function drawPlaza(c, block, t) {
  const x = block.x;
  const y = block.y;
  // piso radial
  c.strokeStyle = 'rgba(190,210,240,0.09)';
  c.lineWidth = 0.4;
  for (let radius = 6; radius <= 22; radius += 5.3) {
    c.beginPath();
    c.arc(x, y, radius, 0, Math.PI * 2);
    c.stroke();
  }
  for (let i = 0; i < 8; i += 1) {
    const angle = (i * Math.PI) / 4;
    c.beginPath();
    c.moveTo(x + Math.cos(angle) * 6, y + Math.sin(angle) * 6);
    c.lineTo(x + Math.cos(angle) * 23, y + Math.sin(angle) * 23);
    c.stroke();
  }
  // fonte central
  c.fillStyle = '#1a2a40';
  c.beginPath();
  c.arc(x, y, 6, 0, Math.PI * 2);
  c.fill();
  c.strokeStyle = 'rgba(140,220,255,0.45)';
  c.lineWidth = 0.5;
  c.stroke();
  c.fillStyle = 'rgba(90,190,255,0.35)';
  c.beginPath();
  c.arc(x, y, 4.2 + Math.sin(t * 2.2) * 0.35, 0, Math.PI * 2);
  c.fill();
  c.fillStyle = 'rgba(210,240,255,0.65)';
  c.beginPath();
  c.arc(x, y, 1.5, 0, Math.PI * 2);
  c.fill();
  // árvores nos cantos
  for (const [ox, oy] of [[-19, -19], [19, -19], [-19, 19], [19, 19]]) {
    c.fillStyle = 'rgba(0,0,0,0.3)';
    c.beginPath();
    c.arc(x + ox + 0.8, y + oy + 1, 3.4, 0, Math.PI * 2);
    c.fill();
    c.fillStyle = '#2b6847';
    c.beginPath();
    c.arc(x + ox, y + oy, 3.4, 0, Math.PI * 2);
    c.fill();
    c.fillStyle = 'rgba(160,240,190,0.18)';
    c.beginPath();
    c.arc(x + ox - 1, y + oy - 1, 1.5, 0, Math.PI * 2);
    c.fill();
  }
}

// ---------------------------------------------------------------------------
// Preparação do layout (dados estáticos)
// ---------------------------------------------------------------------------
function prepareLayout() {
  for (const building of layout.buildings) {
    const theme = THEMES[building.theme] || THEMES.outskirts;
    const hue = theme.hue + (building.tint - 0.5) * 16;
    const light = theme.light + building.tint * 9;
    building._col = {
      roof: `hsl(${hue} ${theme.sat}% ${light}%)`,
      south: `hsl(${hue} ${theme.sat + 5}% ${light - 12}%)`,
      east: `hsl(${hue} ${theme.sat + 3}% ${light - 6}%)`,
      edge: `hsl(${hue} ${theme.sat}% ${light + 13}%)`,
      accent: theme.accents[Math.floor(building.tint * theme.accents.length) % theme.accents.length],
      window: theme.window,
      districtId: districtAt(layout, building.x + building.w / 2, building.y + building.h / 2),
    };
    building._e = { x: -building.floors * 0.85, y: -building.floors * 1.15 };
  }
  layout._sortedBuildings = [...layout.buildings].sort((a, b) => a.y + a.h - (b.y + b.h));

  for (const block of layout.blocks) {
    block._water = isWater(block.x, block.y);
    const theme = THEMES[block.theme] || THEMES.outskirts;
    const roll = hash01(block.bx, block.by, 3);
    if (block.kind === 'plaza') block._fill = '#2d3648';
    else if (block.kind === 'park') block._fill = '#1c3a2b';
    else if (block.kind === 'reserved') block._fill = '#2a3244';
    else block._fill = roll > 0.5 ? theme.block : theme.blockAlt;
  }

  // Trânsito ambiente (apenas apresentação; não interfere na simulação).
  const carColors = ['#c9584f', '#4f86c9', '#d9b04f', '#8a90a8', '#4fc99a', '#a86bd1', '#d0d6e2'];
  layout._cars = [];
  for (let line = 1; line < layout.blocksPerSide; line += 1) {
    for (let k = 0; k < 2; k += 1) {
      if ((line * 7 + k * 13) % 5 === 0) continue;
      const a = hash01(line, k, 5);
      const b = hash01(line, k, 9);
      layout._cars.push({
        axis: 'h', line: line * 64, dir: (line + k) % 2 === 0 ? 1 : -1,
        speed: 20 + a * 16, offset: a * 1024, color: carColors[Math.floor(a * carColors.length)],
      });
      layout._cars.push({
        axis: 'v', line: line * 64, dir: (line + k) % 2 === 1 ? -1 : 1,
        speed: 20 + b * 16, offset: b * 1024, color: carColors[Math.floor(b * carColors.length)],
      });
    }
  }
}

// ---------------------------------------------------------------------------
// Conexão, comandos e entrada
// ---------------------------------------------------------------------------
function applySnapshot(data) {
  snapshot = data;
  S.facilityState.clear();
  for (const district of data.districts) {
    for (const facility of district.facilities) S.facilityState.set(facility.id, facility);
  }
  if (S.lastLogTotal < 0) {
    S.lastLogTotal = data.logTotal;
  } else if (data.logTotal > S.lastLogTotal) {
    const fresh = data.logTail.slice(-(data.logTotal - S.lastLogTotal));
    for (const entry of fresh) S.ticker.push({ tick: entry.tick, category: entry.category, description: entry.description });
    if (S.ticker.length > 3) S.ticker = S.ticker.slice(-3);
    S.lastLogTotal = data.logTotal;
  } else if (data.logTotal < S.lastLogTotal) {
    S.lastLogTotal = data.logTotal;
  }

  const p = data.player;
  const jump = Math.hypot(p.x - playerView.rx, p.y - playerView.ry);
  if (!entered || jump > 120) {
    playerView.x = playerView.rx = p.x;
    playerView.y = playerView.ry = p.y;
    camera.x = p.x;
    camera.y = p.y;
  }
}

function connectStream() {
  const source = new EventSource('/api/stream');
  source.onopen = () => {
    S.connected = true;
    updateLiveDot();
  };
  source.onmessage = (event) => {
    try {
      applySnapshot(JSON.parse(event.data));
    } catch (error) {
      console.error('snapshot inválido', error);
    }
  };
  source.onerror = () => {
    S.connected = false;
    updateLiveDot();
  };
}

async function sendCommand(payload) {
  try {
    const res = await fetch('/api/command', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return await res.json();
  } catch {
    return { ok: false, message: 'Sem conexão com o servidor de jogo.' };
  }
}

function keyDirection() {
  const keys = S.keys;
  let x = 0;
  let y = 0;
  if (keys.has('KeyA') || keys.has('ArrowLeft')) x -= 1;
  if (keys.has('KeyD') || keys.has('ArrowRight')) x += 1;
  if (keys.has('KeyW') || keys.has('ArrowUp')) y -= 1;
  if (keys.has('KeyS') || keys.has('ArrowDown')) y += 1;
  if (x !== 0 && y !== 0) {
    x *= 0.7071;
    y *= 0.7071;
  }
  return { x, y };
}

function triggerAction(key) {
  if (!entered || !snapshot || !snapshot.near) return;
  const action = snapshot.near.actions.find((item) => item.key === key && item.enabled);
  if (!action) {
    const disabled = snapshot.near.actions.find((item) => item.key === key);
    if (disabled) toast(disabled.reason || 'Ação indisponível agora.', 'err');
    return;
  }
  void sendCommand({ type: 'action', poiId: snapshot.near.poi.id, actionId: action.id }).then((result) => {
    if (result && result.message) toast(result.message, result.ok ? 'ok' : 'err');
  });
}

function setupInput() {
  window.addEventListener('keydown', (event) => {
    const code = event.code;
    const isMove = ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(code);
    if (isMove) {
      event.preventDefault();
      S.keys.add(code);
      return;
    }
    if (event.repeat) return;
    if (code === 'KeyE') triggerAction('E');
    if (code === 'KeyQ') triggerAction('Q');
  });
  window.addEventListener('keyup', (event) => {
    S.keys.delete(event.code);
  });
  window.addEventListener('blur', () => S.keys.clear());

  canvas.addEventListener('pointerdown', (event) => {
    if (!entered || !snapshot) return;
    const world = screenToWorld(event.clientX, event.clientY);
    void sendCommand({ type: 'move', x: world.x, y: world.y });
    S.clickMarker = { x: world.x, y: world.y, at: performance.now() };
  });

  $('enter').addEventListener('click', () => {
    entered = true;
    $('intro').classList.add('hidden');
    $('hud').classList.remove('hidden');
  });
}

function screenToWorld(clientX, clientY) {
  return {
    x: camera.x + (clientX - vw / 2) / view.zoom,
    y: camera.y + (clientY - vh / 2) / view.zoom,
  };
}

// ---------------------------------------------------------------------------
// HUD
// ---------------------------------------------------------------------------
function toast(message, kind = 'ok') {
  const box = document.createElement('div');
  box.className = `toast ${kind === 'err' ? 'err' : kind === 'info' ? 'info' : ''}`;
  box.textContent = message;
  $('toasts').appendChild(box);
  setTimeout(() => box.remove(), 3500);
}

function updateLiveDot() {
  const dot = $('live-dot');
  if (!dot) return;
  dot.classList.toggle('off', !S.connected);
  dot.innerHTML = `<i></i>${S.connected ? 'AO VIVO' : 'RECONECTANDO'}`;
}

function updatePrompt() {
  const near = snapshot?.near;
  const box = $('prompt');
  if (!near || near.actions.length === 0) {
    if (S.promptSignature !== '') {
      S.promptSignature = '';
      box.classList.add('hidden');
      box.innerHTML = '';
    }
    return;
  }
  const signature = `${near.poi.id}|${near.actions.map((a) => `${a.id}:${a.enabled}`).join(',')}`;
  if (signature === S.promptSignature) return;
  S.promptSignature = signature;

  let title = near.poi.name;
  if (near.poi.type === 'faction') {
    const district = getDistrict(near.poi.districtId);
    if (district) title = `${district.hqName} — ${district.name}`;
  }
  const buttons = near.actions
    .map(
      (action) =>
        `<button class="act ${action.enabled ? '' : 'disabled'}" data-action="${action.id}" ${action.enabled ? '' : 'disabled'}>` +
        `<kbd>${action.key}</kbd>${action.label}</button>`,
    )
    .join('');
  const reason = near.actions.find((action) => !action.enabled && action.reason);
  box.innerHTML =
    `<div class="prompt-title">${title}</div><div class="prompt-actions">${buttons}</div>` +
    (reason ? `<div class="prompt-reason">${reason.reason}</div>` : '');
  box.classList.remove('hidden');
  box.querySelectorAll('button[data-action]').forEach((button) => {
    button.addEventListener('click', () => {
      const action = near.actions.find((item) => item.id === button.dataset.action);
      if (action && action.enabled) triggerAction(action.key);
    });
  });
}

function renderTicker() {
  const box = $('ticker');
  if (S.ticker.length === 0) {
    box.innerHTML = '<div class="tick-line"><span class="tt">—</span><span>Porto Érebo está em silêncio… por enquanto.</span></div>';
    return;
  }
  box.innerHTML = S.ticker
    .map(
      (entry) =>
        `<div class="tick-line cat-${entry.category}"><span class="tt">T${entry.tick}</span><span>${entry.description}</span></div>`,
    )
    .join('');
}

function bar(value, color) {
  const pct = Math.round(clamp(value, 0, 1) * 100);
  return `<div class="mini-bar"><i style="width:${pct}%;background:${color}"></i></div>`;
}

function updatePanel() {
  if (!snapshot) return;
  const p = snapshot.player;
  const politics = snapshot.politics;
  const districts = snapshot.districts
    .map((district) => {
      const serviceBars = ['ENERGIA', 'ÁGUA', 'TRANS.', 'COMUNS']
        .map((label, index) => {
          const value = district.services[index];
          const color = district.outages[index] ? RED : value > 0.75 ? GREEN : value > 0.5 ? AMBER : RED;
          return `<div class="svc">${label}${bar(value, color)}</div>`;
        })
        .join('');
      const marketRows = ['food', 'goods', 'rawMaterials']
        .map((resource) => {
          const market = district.markets[resource];
          const name = { food: 'Alim.', goods: 'Bens', rawMaterials: 'Mat.-prima' }[resource];
          return `<span class="${market.shortage ? 'shortage' : ''}">${name} <b>$${market.price.toFixed(2)}</b>${market.shortage ? ' <span class="tag-short">ESCASSEZ</span>' : ''}</span>`;
        })
        .join('');
      const approvalColor = district.approval > 0.55 ? GREEN : district.approval > 0.38 ? AMBER : RED;
      return (
        `<div class="district-card ${district.id === p.districtId ? 'active' : ''}">` +
        `<div class="dc-head"><span>${district.name}</span><span class="dc-layer ${district.layer}">${district.layer.toUpperCase()}</span></div>` +
        `<div class="mini-row"><span>Aprovação ${Math.round(district.approval * 100)}%</span>${bar(district.approval, approvalColor)}</div>` +
        `<div class="svc-row">${serviceBars}</div>` +
        `<div class="mkt-row">${marketRows}</div>` +
        `</div>`
      );
    })
    .join('');

  const factions = snapshot.factions
    .map((faction) => {
      const territory = Object.entries(faction.territory)
        .filter(([, value]) => value > 0.02)
        .map(([id, value]) => `${districtName(id)} ${Math.round(value * 100)}%`)
        .join(' · ');
      const status = faction.defeated
        ? 'DERROTADA'
        : faction.atWarWith.length > 0
          ? `<span class="fr-war">⚔ EM GUERRA</span>`
          : faction.leaderAlive
            ? 'ativa'
            : 'líder morto';
      return (
        `<div class="faction-row">` +
        `<div class="fr-head"><span class="fr-name">${faction.name}</span>${status}</div>` +
        `<div class="fr-sub">${faction.leaderAlive ? faction.leaderName : 'sem líder'} · caixa $${Math.round(faction.treasury)}</div>` +
        `<div class="mini-row"><span>Influência ${Math.round(faction.influence * 100)}%</span>${bar(faction.influence, VIOLET)}</div>` +
        `<div class="fr-sub">${territory || 'sem território'}</div>` +
        `</div>`
      );
    })
    .join('');

  const government = politics.government === 'junta' ? 'JUNTA MILITAR' : 'CONSELHO';
  $('panel-body').innerHTML =
    `<div class="panel-section"><h3>GOVERNO</h3>` +
    `<div class="gov-line"><span>Situação</span><b>${government}</b></div>` +
    `<div class="gov-line"><span>Imposto</span><b>${(politics.taxRate * 100).toFixed(1)}%</b></div>` +
    `<div class="gov-line"><span>Caixa público</span><b>$${Math.round(politics.budget)}</b></div>` +
    `<div class="gov-line"><span>Corrupção</span><b>${Math.round(politics.corruption * 100)}%</b></div>` +
    `<div class="gov-line"><span>Leis ativas</span><b>${politics.laws.length}</b></div>` +
    `</div>` +
    `<div class="panel-section"><h3>DISTRITOS · OS 4 PILARES</h3>${districts}</div>` +
    `<div class="panel-section"><h3>FACÇÕES</h3>${factions}</div>`;
  $('live-dot').title = `Tick ${snapshot.tick}`;
}

function updateHud() {
  if (!snapshot) return;
  const p = snapshot.player;
  $('hud-money').textContent = `$${p.money.toFixed(2)}`;
  $('hud-health').style.width = `${clamp(p.health, 0, 100)}%`;
  const district = getDistrict(p.districtId);
  $('hud-district').textContent = district ? district.name : p.districtId;

  let stars = '';
  for (let index = 0; index < 5; index += 1) {
    const level = clamp(p.wanted - index, 0, 1);
    stars += `<b class="${level >= 0.5 ? 'on' : ''}" style="opacity:${(0.3 + level * 0.7).toFixed(2)}">★</b>`;
  }
  $('hud-wanted').innerHTML = stars;
  $('hud-status').innerHTML = p.wanted >= 2.5 ? '<b>POLÍCIA EM ALERTA</b> — risco de multa' : '';

  const phase = (snapshot.tick % DAY_TICKS) / DAY_TICKS;
  const hours = (phase * 24 + 12) % 24;
  const hh = String(Math.floor(hours)).padStart(2, '0');
  const mm = String(Math.floor((hours % 1) * 60)).padStart(2, '0');
  $('clock').textContent = `${hh}:${mm}`;
  $('dayinfo').textContent = `DIA ${Math.floor(snapshot.tick / DAY_TICKS) + 1} · TICK ${snapshot.tick}`;

  const banner = $('contract');
  const contract = p.contract;
  if (contract) {
    const remaining = Math.max(0, Math.ceil((contract.expiresAtTick - snapshot.tick) / 5));
    let title;
    if (contract.kind === 'delivery') {
      title = `Entregar carga na Agência de Empregos de ${districtName(contract.districtId)}`;
    } else {
      const facility = S.facilityState.get(contract.facilityId);
      title = `Sabotar ${facility ? facility.name : 'instalação'} em ${districtName(contract.districtId)}`;
    }
    banner.innerHTML =
      `<div class="contract-tag">CONTRATO ATIVO</div>` +
      `<div class="contract-title">${title}</div>` +
      `<div class="contract-meta">Recompensa <b>$${contract.reward.toFixed(0)}</b> · tempo restante ${remaining}s</div>`;
    banner.classList.remove('hidden');
  } else {
    banner.classList.add('hidden');
  }

  updatePrompt();
  renderTicker();
}

function contractTargetPoi() {
  const contract = snapshot?.player?.contract;
  if (!contract) return null;
  if (contract.kind === 'delivery') return layout.pois.find((poi) => poi.id === `job-${contract.districtId}`) || null;
  return layout.pois.find((poi) => poi.facilityId === contract.facilityId) || null;
}

// ---------------------------------------------------------------------------
// Minimapa
// ---------------------------------------------------------------------------
const mapCanvas = $('minimap');
const mapCtx = mapCanvas.getContext('2d');

function drawMinimap(time) {
  if (!layout || !snapshot) return;
  const size = mapCanvas.width;
  const s = size / layout.worldWidth;
  const m = mapCtx;
  m.clearRect(0, 0, size, size);
  m.fillStyle = '#09131f';
  m.fillRect(0, 0, size, size);

  m.beginPath();
  m.moveTo(0, 470 * s);
  for (let y = 470; y <= layout.worldHeight; y += 16) m.lineTo(coastX(y) * s, y * s);
  m.lineTo(0, size);
  m.closePath();
  m.fillStyle = '#0c2c47';
  m.fill();

  // Território de cada distrito (facção dominante e aprovação).
  for (const district of snapshot.districts) {
    const hub = layout.districtHubs[district.id];
    const faction = snapshot.factions.find((item) => item.id === district.dominantFaction);
    const color = faction
      ? faction.id === 'dock-syndicate'
        ? '63,184,255'
        : '255,122,63'
      : '150,170,190';
    const gradient = m.createRadialGradient(hub.x * s, hub.y * s, 4, hub.x * s, hub.y * s, 86 * s);
    gradient.addColorStop(0, `rgba(${color}, 0.42)`);
    gradient.addColorStop(1, `rgba(${color}, 0)`);
    m.fillStyle = gradient;
    m.beginPath();
    m.arc(hub.x * s, hub.y * s, 86 * s, 0, Math.PI * 2);
    m.fill();
  }

  for (const poi of layout.pois) {
    m.fillStyle = POI_COLORS[poi.type];
    m.globalAlpha = poi.type === 'facility' ? 0.75 : 1;
    m.beginPath();
    m.arc(poi.x * s, poi.y * s, poi.type === 'facility' ? 3.2 : 4.4, 0, Math.PI * 2);
    m.fill();
  }
  m.globalAlpha = 1;

  m.font = '600 15px "Segoe UI", system-ui, sans-serif';
  m.textAlign = 'center';
  m.fillStyle = 'rgba(226,240,255,0.72)';
  for (const district of snapshot.districts) {
    const hub = layout.districtHubs[district.id];
    m.fillText(district.name, hub.x * s, hub.y * s + 30);
  }

  const target = contractTargetPoi();
  if (target) {
    const pulse = 7 + Math.sin(time * 5) * 2.5;
    m.save();
    m.translate(target.x * s, target.y * s);
    m.rotate(Math.PI / 4);
    m.strokeStyle = AMBER;
    m.lineWidth = 3;
    m.strokeRect(-pulse, -pulse, pulse * 2, pulse * 2);
    m.restore();
  }

  const px = playerView.rx * s;
  const py = playerView.ry * s;
  m.strokeStyle = 'rgba(77,227,255,0.75)';
  m.lineWidth = 2.5;
  m.beginPath();
  m.arc(px, py, 9 + Math.sin(time * 5) * 3, 0, Math.PI * 2);
  m.stroke();
  m.fillStyle = '#ffffff';
  m.beginPath();
  m.arc(px, py, 5.5, 0, Math.PI * 2);
  m.fill();

  m.strokeStyle = 'rgba(120,180,255,0.25)';
  m.lineWidth = 2;
  m.strokeRect(1, 1, size - 2, size - 2);
}

// ---------------------------------------------------------------------------
// Helpers de desenho
// ---------------------------------------------------------------------------
function roundRect(c, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  c.beginPath();
  c.moveTo(x + radius, y);
  c.arcTo(x + w, y, x + w, y + h, radius);
  c.arcTo(x + w, y + h, x, y + h, radius);
  c.arcTo(x, y + h, x, y, radius);
  c.arcTo(x, y, x + w, y, radius);
  c.closePath();
}

function drawPoiIcon(c, type, x, y, size, tone = '#06121c') {
  c.save();
  c.translate(x, y);
  c.strokeStyle = tone;
  c.fillStyle = tone;
  c.lineWidth = size * 0.2;
  c.lineCap = 'round';
  const s = size;
  if (type === 'hospital') {
    c.fillRect(-s * 0.16, -s * 0.5, s * 0.32, s);
    c.fillRect(-s * 0.5, -s * 0.16, s, s * 0.32);
  } else if (type === 'job') {
    c.font = `900 ${s * 1.35}px "Segoe UI", system-ui, sans-serif`;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText('$', 0, 1);
  } else if (type === 'market') {
    c.beginPath();
    c.moveTo(0, -s * 0.55);
    c.lineTo(s * 0.55, 0);
    c.lineTo(0, s * 0.55);
    c.lineTo(-s * 0.55, 0);
    c.closePath();
    c.fill();
    c.fillStyle = 'rgba(6,18,28,0.85)';
    c.beginPath();
    c.arc(0, 0, s * 0.2, 0, Math.PI * 2);
    c.fill();
  } else if (type === 'faction') {
    c.beginPath();
    for (let i = 0; i < 10; i += 1) {
      const radius = i % 2 === 0 ? s * 0.58 : s * 0.26;
      const angle = -Math.PI / 2 + (i * Math.PI) / 5;
      const px = Math.cos(angle) * radius;
      const py = Math.sin(angle) * radius;
      if (i === 0) c.moveTo(px, py);
      else c.lineTo(px, py);
    }
    c.closePath();
    c.fill();
  } else {
    // Raio (infraestrutura)
    c.beginPath();
    c.moveTo(s * 0.1, -s * 0.62);
    c.lineTo(-s * 0.42, s * 0.08);
    c.lineTo(-s * 0.04, s * 0.08);
    c.lineTo(-s * 0.16, s * 0.62);
    c.lineTo(s * 0.42, -s * 0.14);
    c.lineTo(s * 0.04, -s * 0.14);
    c.closePath();
    c.fill();
  }
  c.restore();
}

function drawWater(c, t, vl, vt, vr, vb) {
  c.save();
  c.beginPath();
  let started = false;
  const top = Math.min(vt, 470);
  if (top < 470) {
    c.moveTo(vl, top);
  }
  for (let y = Math.max(470, Math.floor(vt / 8) * 8); y <= vb + 8; y += 8) {
    const x = Math.min(vr + 4, coastX(y));
    if (!started) {
      c.moveTo(vl, y);
      c.lineTo(x, y);
      started = true;
    } else {
      c.lineTo(x, y);
    }
  }
  c.lineTo(vl, vb + 8);
  c.closePath();
  const gradient = c.createLinearGradient(vl, vt, vl + Math.max(0, coastX(vb) - vl), vb);
  gradient.addColorStop(0, '#061a2e');
  gradient.addColorStop(1, '#08263d');
  c.fillStyle = gradient;
  c.fill();
  c.clip();

  // Ondas
  c.lineWidth = 0.35;
  for (let y = Math.floor(vt / 8) * 8; y <= vb; y += 8) {
    for (let k = 0; k < 5; k += 1) {
      const sx = vl + ((k * 38 + y * 1.7 + t * 4) % (vr - vl + 40)) - 12;
      if (!isWater(sx, y)) continue;
      c.strokeStyle = `rgba(120,200,255,${0.06 + 0.06 * Math.sin(t * 1.7 + y * 0.4 + k)})`;
      c.beginPath();
      c.moveTo(sx, y);
      c.quadraticCurveTo(sx + 3, y - 0.6, sx + 6, y);
      c.stroke();
    }
  }
  c.restore();

  // Espuma da costa
  c.beginPath();
  for (let y = 470; y <= vb + 8; y += 8) {
    if (y < vt - 8) continue;
    const x = coastX(y);
    if (y === 470 || x < vl - 4) c.moveTo(x, y);
    else c.lineTo(x, y);
  }
  c.strokeStyle = `rgba(130,210,255,${0.18 + 0.08 * Math.sin(t * 1.3)})`;
  c.lineWidth = 0.5;
  c.stroke();
}

function drawLamp(c, x, y, radius, alpha) {
  if (alpha <= 0.01) return;
  const gradient = c.createRadialGradient(x, y, 0, x, y, radius);
  gradient.addColorStop(0, `rgba(255,224,160,${0.34 * alpha})`);
  gradient.addColorStop(0.45, `rgba(255,196,120,${0.12 * alpha})`);
  gradient.addColorStop(1, 'rgba(255,180,90,0)');
  c.fillStyle = gradient;
  c.beginPath();
  c.arc(x, y, radius, 0, Math.PI * 2);
  c.fill();
}

// ---------------------------------------------------------------------------
// Render principal
// ---------------------------------------------------------------------------
function frame(now) {
  const dt = Math.min(0.05, Math.max(0.001, (now - S.lastFrame) / 1000));
  S.lastFrame = now;
  S.time += dt;
  if (!ready || !layout) {
    requestAnimationFrame(frame);
    return;
  }
  update(dt, now);
  render(S.time);
  if (entered && snapshot) {
    if (now - S.hudAt > 180) {
      S.hudAt = now;
      updateHud();
    }
    if (now - S.mapAt > 120) {
      S.mapAt = now;
      drawMinimap(S.time);
    }
    if (now - S.panelAt > 500) {
      S.panelAt = now;
      updatePanel();
      updateLiveDot();
    }
  }
  requestAnimationFrame(frame);
}

function update(dt, now) {
  if (snapshot) {
    playerView.x = snapshot.player.x;
    playerView.y = snapshot.player.y;
  }
  const k = 1 - Math.exp(-dt * 14);
  playerView.rx += (playerView.x - playerView.rx) * k;
  playerView.ry += (playerView.y - playerView.ry) * k;

  const camK = 1 - Math.exp(-dt * 5);
  camera.x += (playerView.rx - camera.x) * camK;
  camera.y += (playerView.ry - camera.y) * camK;

  if (entered && snapshot) {
    const dir = keyDirection();
    if (dir.x !== 0 || dir.y !== 0) {
      playerView.fx = dir.x;
      playerView.fy = dir.y;
      playerView.moving = true;
      S.wasKeyMoving = true;
      if (now - S.lastMoveSend > 90) {
        S.lastMoveSend = now;
        void sendCommand({
          type: 'move',
          x: snapshot.player.x + dir.x * 26,
          y: snapshot.player.y + dir.y * 26,
        });
      }
    } else {
      playerView.moving = false;
      if (S.wasKeyMoving) {
        S.wasKeyMoving = false;
        void sendCommand({ type: 'stop' });
      }
    }
  } else {
    playerView.moving = false;
  }
}

function render(t) {
  dpr = window.devicePixelRatio || 1;
  vw = window.innerWidth;
  vh = window.innerHeight;
  const zoom = view.zoom;
  const cam = camera;

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#05080f';
  ctx.fillRect(0, 0, vw, vh);

  ctx.setTransform(dpr * zoom, 0, 0, dpr * zoom, dpr * (vw / 2 - cam.x * zoom), dpr * (vh / 2 - cam.y * zoom));
  const halfW = vw / (2 * zoom);
  const halfH = vh / (2 * zoom);
  const vl = cam.x - halfW - 14;
  const vr = cam.x + halfW + 14;
  const vt = cam.y - halfH - 14;
  const vb = cam.y + halfH + 14;

  const night = nightFactor();
  const powerCache = new Map();

  // 1. Chão
  ctx.fillStyle = '#0d1118';
  ctx.fillRect(vl, vt, vr - vl, vb - vt);

  // 2. Quarteirões
  const step = layout.blockSize;
  const bx0 = clamp(Math.floor(vl / step), 0, layout.blocksPerSide - 1);
  const bx1 = clamp(Math.ceil(vr / step), 0, layout.blocksPerSide - 1);
  const by0 = clamp(Math.floor(vt / step), 0, layout.blocksPerSide - 1);
  const by1 = clamp(Math.ceil(vb / step), 0, layout.blocksPerSide - 1);
  const inset = 8;
  for (let by = by0; by <= by1; by += 1) {
    for (let bx = bx0; bx <= bx1; bx += 1) {
      const block = layout.blocks[by * layout.blocksPerSide + bx];
      if (!block || block._water) continue;
      ctx.fillStyle = block._fill;
      roundRect(ctx, block.x - 25, block.y - 25, 50, 50, 1.4);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.028)';
      ctx.lineWidth = 0.3;
      ctx.stroke();
      if (block.kind === 'plaza') drawPlaza(ctx, block, t);
    }
  }

  // 3. Ruas (faixas centrais tracejadas)
  ctx.strokeStyle = 'rgba(190,205,230,0.13)';
  ctx.lineWidth = 0.32;
  ctx.setLineDash([2.6, 3.6]);
  ctx.beginPath();
  for (let x = Math.ceil((vl - 8) / step) * step; x <= vr + 8; x += step) {
    ctx.moveTo(x, vt);
    ctx.lineTo(x, vb);
  }
  for (let y = Math.ceil((vt - 8) / step) * step; y <= vb + 8; y += step) {
    ctx.moveTo(vl, y);
    ctx.lineTo(vr, y);
  }
  ctx.stroke();
  ctx.setLineDash([]);

  // 4. Mar por cima das ruas (a costa fecha as vias)
  drawWater(ctx, t, vl, vt, vr, vb);

  // 5. Parques
  for (const park of layout.parks) {
    if (park.x < vl - 40 || park.x > vr + 40 || park.y < vt - 40 || park.y > vb + 40) continue;
    roundRect(ctx, park.x - 23, park.y - 23, 46, 46, 5);
    ctx.fillStyle = '#18382a';
    ctx.fill();
    ctx.strokeStyle = 'rgba(120,220,160,0.16)';
    ctx.lineWidth = 0.4;
    ctx.stroke();
    // trilhas
    ctx.strokeStyle = 'rgba(210,220,190,0.12)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(park.x - 23, park.y);
    ctx.lineTo(park.x + 23, park.y);
    ctx.moveTo(park.x, park.y - 23);
    ctx.lineTo(park.x, park.y + 23);
    ctx.stroke();
    // árvores
    for (let i = 0; i < 7; i += 1) {
      const a = hash01(park.x, i, 1) * 40 - 20;
      const b = hash01(park.y, i, 2) * 40 - 20;
      if (Math.abs(a) < 4 || Math.abs(b) < 4) continue;
      const radius = 1.8 + hash01(park.x + i, park.y, 3) * 1.7;
      ctx.fillStyle = 'rgba(0,0,0,0.25)';
      ctx.beginPath();
      ctx.arc(park.x + a + 0.8, park.y + b + 1, radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = i % 3 === 0 ? '#2c6a48' : '#235c3c';
      ctx.beginPath();
      ctx.arc(park.x + a, park.y + b, radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(160,240,190,0.16)';
      ctx.beginPath();
      ctx.arc(park.x + a - radius * 0.3, park.y + b - radius * 0.3, radius * 0.45, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // 6. Anéis dos pontos de interesse
  const visiblePois = [];
  for (const poi of layout.pois) {
    if (poi.x < vl - 20 || poi.x > vr + 20 || poi.y < vt - 24 || poi.y > vb + 20) continue;
    visiblePois.push(poi);
    const color = POI_COLORS[poi.type];
    const destroyed = poi.facilityId && S.facilityState.get(poi.facilityId)?.destroyed;
    ctx.strokeStyle = destroyed ? 'rgba(140,150,170,0.35)' : color;
    ctx.globalAlpha = 0.55;
    ctx.lineWidth = 0.45;
    ctx.beginPath();
    ctx.arc(poi.x, poi.y, 7.5 + Math.sin(t * 2.4 + poi.x) * 0.6, 0, Math.PI * 2);
    ctx.stroke();
    ctx.globalAlpha = 0.14;
    ctx.fillStyle = destroyed ? '#8792a8' : color;
    ctx.beginPath();
    ctx.arc(poi.x, poi.y, 8.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;
  }

  // 7. Prédios visíveis
  const visibleBuildings = [];
  for (const building of layout._sortedBuildings) {
    const e = building._e;
    if (
      building.x + building.w + 2 < vl || building.x + e.x - 2 > vr ||
      building.y - e.y + building.h + 2 < vt || building.y > vb
    ) {
      continue;
    }
    visibleBuildings.push(building);
  }

  // 7a. Sombras
  ctx.fillStyle = 'rgba(0,0,0,0.3)';
  for (const building of visibleBuildings) {
    const e = building._e;
    ctx.fillRect(building.x + 1.4, building.y + 2, building.w + e.x * 0.3, building.h);
  }

  const litWindows = [];
  for (const building of visibleBuildings) {
    drawBuilding(building, t, night, powerCache, litWindows);
  }

  // 8. Badges dos POIs
  const contractTarget = contractTargetPoi();
  for (const poi of visiblePois) drawPoiBadge(poi, t, contractTarget);

  // 9. Trânsito ambiente
  drawCars(t, vl, vt, vr, vb, night);

  // 10. Marcador de clique
  if (S.clickMarker) {
    const age = (performance.now() - S.clickMarker.at) / 1000;
    if (age > 0.7) S.clickMarker = null;
    else {
      ctx.strokeStyle = `rgba(77,227,255,${0.7 - age})`;
      ctx.lineWidth = 0.5;
      ctx.beginPath();
      ctx.arc(S.clickMarker.x, S.clickMarker.y, 2 + age * 9, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  // 11. Jogador
  drawPlayer(t, night);

  // 12. Noite
  if (night > 0.02) {
    ctx.fillStyle = `rgba(8, 13, 34, ${(night * 0.5).toFixed(3)})`;
    ctx.fillRect(vl, vt, vr - vl, vb - vt);

    ctx.globalCompositeOperation = 'lighter';

    // Janelas acesas, neons e detalhes iluminados
    for (const building of visibleBuildings) drawBuildingLights(building, t, night, powerCache, litWindows);

    // Postes de rua nos cruzamentos
    const gx0 = Math.ceil((vl - 12) / step);
    const gx1 = Math.floor((vr + 12) / step);
    const gy0 = Math.ceil((vt - 12) / step);
    const gy1 = Math.floor((vb + 12) / step);
    for (let gx = gx0; gx <= gx1; gx += 1) {
      for (let gy = gy0; gy <= gy1; gy += 1) {
        if ((gx + gy) % 2 !== 0) continue;
        const lx = gx * step + 10;
        const ly = gy * step + 10;
        if (isWater(lx, ly)) continue;
        const districtId = districtAt(layout, lx, ly);
        let powered = powerCache.get(districtId);
        if (powered === undefined) {
          powered = powerOn(districtId);
          powerCache.set(districtId, powered);
        }
        if (!powered) continue;
        drawLamp(ctx, lx, ly, 15, night);
        ctx.fillStyle = 'rgba(255,236,190,0.85)';
        ctx.beginPath();
        ctx.arc(lx, ly, 0.75, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Brilho dos POIs
    for (const poi of visiblePois) {
      const gradient = ctx.createRadialGradient(poi.x, poi.y, 0, poi.x, poi.y, 12);
      const rgb = poi.type === 'job' ? '82,224,160' : poi.type === 'market' ? '255,184,77' : poi.type === 'hospital' ? '255,93,115' : poi.type === 'faction' ? '176,124,255' : '69,200,255';
      gradient.addColorStop(0, `rgba(${rgb},${0.22 * night})`);
      gradient.addColorStop(1, `rgba(${rgb},0)`);
      ctx.fillStyle = gradient;
      ctx.beginPath();
      ctx.arc(poi.x, poi.y, 12, 0, Math.PI * 2);
      ctx.fill();
    }

    drawPlayerLight(t, night);
    ctx.globalCompositeOperation = 'source-over';
  }

  // 13. Chuva e vinheta em espaço de tela
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  drawRain(t);
}

function drawBuilding(building, t, night, powerCache, litWindows) {
  const e = building._e;
  const col = building._col;
  const x = building.x;
  const y = building.y;
  const w = building.w;
  const h = building.h;
  const topY = y + e.y;
  const topX = x + e.x;

  // Fachada sul
  ctx.fillStyle = col.south;
  ctx.beginPath();
  ctx.moveTo(x, y + h);
  ctx.lineTo(x + w, y + h);
  ctx.lineTo(x + w + e.x, y + h + e.y);
  ctx.lineTo(x + e.x, y + h + e.y);
  ctx.closePath();
  ctx.fill();

  // Fachada leste
  ctx.fillStyle = col.east;
  ctx.beginPath();
  ctx.moveTo(x + w, y);
  ctx.lineTo(x + w, y + h);
  ctx.lineTo(x + w + e.x, y + h + e.y);
  ctx.lineTo(x + w + e.x, y + e.y);
  ctx.closePath();
  ctx.fill();

  // Telhado
  ctx.fillStyle = col.roof;
  ctx.fillRect(topX, topY, w, h);
  ctx.strokeStyle = 'rgba(0,0,0,0.4)';
  ctx.lineWidth = 0.28;
  ctx.strokeRect(topX, topY, w, h);
  ctx.strokeStyle = 'rgba(255,255,255,0.09)';
  ctx.lineWidth = 0.3;
  ctx.beginPath();
  ctx.moveTo(topX + 0.3, topY + h - 0.3);
  ctx.lineTo(topX + 0.3, topY + 0.3);
  ctx.lineTo(topX + w - 0.3, topY + 0.3);
  ctx.stroke();

  // Detalhes do telhado
  if (building.theme === 'downtown' && building.floors >= 6) {
    // ar-condicionado / caixa d'água
    ctx.fillStyle = 'rgba(0,0,0,0.28)';
    ctx.fillRect(topX + w * 0.22, topY + h * 0.25, w * 0.22, h * 0.2);
    ctx.fillStyle = col.edge;
    ctx.fillRect(topX + w * 0.22, topY + h * 0.25 - 0.6, w * 0.22, h * 0.2);
  } else if (building.theme === 'industrial' && building.tint > 0.55) {
    // chaminé com fumaça
    const cx = topX + w * 0.3;
    const cy = topY + h * 0.35;
    ctx.fillStyle = '#3a3532';
    ctx.beginPath();
    ctx.arc(cx, cy, 2.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#151312';
    ctx.beginPath();
    ctx.arc(cx, cy, 1.3, 0, Math.PI * 2);
    ctx.fill();
    for (let i = 0; i < 4; i += 1) {
      const puff = (t * 0.35 + i * 0.25 + building.tint) % 1;
      ctx.fillStyle = `rgba(190,190,200,${0.16 * (1 - puff)})`;
      ctx.beginPath();
      ctx.arc(cx - puff * 5, cy - 1.5 - puff * 11, 1.2 + puff * 2.6, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (building.theme === 'outskirts' && building.tint > 0.4) {
    // telhado inclinado simples
    ctx.strokeStyle = 'rgba(0,0,0,0.25)';
    ctx.lineWidth = 0.35;
    ctx.beginPath();
    ctx.moveTo(topX + w * 0.5, topY);
    ctx.lineTo(topX + w * 0.5, topY + h);
    ctx.stroke();
  }

  // Janelas (molduras escuras no dia; acesas à noite na passagem aditiva)
  let powered = powerCache.get(col.districtId);
  if (powered === undefined) {
    powered = powerOn(col.districtId);
    powerCache.set(col.districtId, powered);
  }
  const cols = Math.max(1, Math.floor(w / 7));
  const rows = Math.min(building.floors, 6);
  const ww = (w / cols) * 0.52;
  const wh = Math.min(1.25, (Math.abs(e.y) / rows) * 0.46);

  ctx.fillStyle = 'rgba(8,12,22,0.55)';
  for (let floor = 0; floor < rows; floor += 1) {
    const ty = (floor + 0.55) / rows;
    for (let c = 0; c < cols; c += 1) {
      const tx = (c + 0.5) / cols;
      // sul
      const sx = x + tx * w + e.x * ty;
      const sy = y + h + e.y * ty;
      ctx.fillRect(sx - ww / 2, sy - wh / 2, ww, wh);
    }
  }
  const colsEast = Math.max(1, Math.floor(h / 7));
  for (let floor = 0; floor < rows; floor += 1) {
    const ty = (floor + 0.55) / rows;
    for (let c = 0; c < colsEast; c += 1) {
      const tx = (c + 0.5) / colsEast;
      const sx = x + w + tx * 0 + e.x * ty;
      const sy = y + tx * h + e.y * ty;
      ctx.fillStyle = 'rgba(8,12,22,0.5)';
      ctx.fillRect(sx - 0.45, sy - wh / 2, 0.9, wh);
    }
  }

  // Guarda dados para a passagem de luz
  building._lit = { powered, cols, colsEast, rows, ww, wh };
}

function drawBuildingLights(building, t, night, powerCache, litWindows) {
  const e = building._e;
  const col = building._col;
  const x = building.x;
  const y = building.y;
  const w = building.w;
  const h = building.h;
  const lit = building._lit || { powered: false, cols: 1, colsEast: 1, rows: 1, ww: 1, wh: 1 };
  const rgb = col.window;

  if (lit.powered) {
    const threshold = 0.12 + 0.56 * night;
    ctx.fillStyle = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${0.72 * night})`;
    for (let floor = 0; floor < lit.rows; floor += 1) {
      const ty = (floor + 0.55) / lit.rows;
      for (let c = 0; c < lit.cols; c += 1) {
        if (hash01(building.id, floor * 17 + c, 7) > threshold) continue;
        const tx = (c + 0.5) / lit.cols;
        const sx = x + tx * w + e.x * ty;
        const sy = y + h + e.y * ty;
        ctx.fillRect(sx - lit.ww / 2, sy - lit.wh / 2, lit.ww, lit.wh);
      }
      for (let c = 0; c < lit.colsEast; c += 1) {
        if (hash01(building.id, floor * 31 + c, 11) > threshold * 0.85) continue;
        const tx = (c + 0.5) / lit.colsEast;
        const sy = y + tx * h + e.y * ty;
        ctx.fillRect(x + w + e.x * ty - 0.45, sy - lit.wh / 2, 0.9, lit.wh);
      }
    }
    // Neon no topo dos arranha-céus
    if (building.theme === 'downtown' && building.floors >= 5) {
      ctx.strokeStyle = col.accent;
      ctx.globalAlpha = (0.35 + 0.35 * Math.sin(t * 2 + building.id)) * night;
      ctx.lineWidth = 0.5;
      ctx.beginPath();
      ctx.moveTo(x + e.x + 0.5, y + e.y + h - 0.5);
      ctx.lineTo(x + e.x + 0.5, y + e.y + 0.5);
      ctx.lineTo(x + e.x + w - 0.5, y + e.y + 0.5);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
  }
}

function drawPoiBadge(poi, t, contractTarget) {
  const color = POI_COLORS[poi.type];
  const destroyed = poi.facilityId && S.facilityState.get(poi.facilityId)?.destroyed;
  const tone = destroyed ? '#8792a8' : color;
  const badgeY = poi.y - 11 - Math.sin(t * 2 + poi.x * 0.1) * 0.6;
  const size = 8.4;

  // haste
  ctx.strokeStyle = destroyed ? 'rgba(135,146,168,0.5)' : 'rgba(255,255,255,0.28)';
  ctx.lineWidth = 0.35;
  ctx.beginPath();
  ctx.moveTo(poi.x, poi.y);
  ctx.lineTo(poi.x, badgeY + size / 2);
  ctx.stroke();

  // badge
  roundRect(ctx, poi.x - size / 2, badgeY - size / 2, size, size, 2.2);
  ctx.fillStyle = 'rgba(8,14,24,0.95)';
  ctx.fill();
  ctx.strokeStyle = tone;
  ctx.lineWidth = 0.6;
  ctx.stroke();
  ctx.save();
  ctx.fillStyle = tone;
  ctx.strokeStyle = tone;
  drawPoiIcon(ctx, poi.type, poi.x, badgeY, size * 0.72, tone);
  ctx.restore();

  // rótulo
  let label;
  if (poi.type === 'facility') label = FACILITY_LABELS[poi.facilityType] || 'INFRA';
  else if (poi.type === 'job') label = 'EMPREGOS';
  else if (poi.type === 'market') label = 'MERCADO';
  else if (poi.type === 'hospital') label = 'HOSPITAL';
  else {
    const district = getDistrict(poi.districtId);
    label = district && district.hqName ? district.hqName.replace('QG: ', 'QG ') : 'QG';
  }
  if (destroyed) label += ' · DESTRUÍDA';
  ctx.font = '700 3.4px "Segoe UI", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const textWidth = ctx.measureText(label).width + 4;
  roundRect(ctx, poi.x - textWidth / 2, badgeY - size / 2 - 6, textWidth, 4.6, 1.4);
  ctx.fillStyle = 'rgba(6,10,18,0.82)';
  ctx.fill();
  ctx.fillStyle = destroyed ? '#9aa5ba' : '#e9f1fb';
  ctx.fillText(label, poi.x, badgeY - size / 2 - 3.6);

  // farol de contrato
  if (contractTarget && contractTarget.id === poi.id) {
    const pulse = 13 + Math.sin(t * 4) * 1.6;
    ctx.strokeStyle = AMBER;
    ctx.lineWidth = 0.55;
    ctx.globalAlpha = 0.85;
    ctx.beginPath();
    ctx.arc(poi.x, poi.y, pulse, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(poi.x, poi.y - pulse - 5);
    ctx.lineTo(poi.x + 2.6, poi.y - pulse - 1.4);
    ctx.lineTo(poi.x, poi.y - pulse + 1.6);
    ctx.lineTo(poi.x - 2.6, poi.y - pulse - 1.4);
    ctx.closePath();
    ctx.fillStyle = AMBER;
    ctx.fill();
    ctx.globalAlpha = 1;
  }
}

function drawCars(t, vl, vt, vr, vb, night) {
  const size = layout.worldWidth;
  for (const car of layout._cars) {
    const raw = car.offset + car.dir * car.speed * t;
    const pos = ((raw % size) + size) % size;
    let x;
    let y;
    let angle;
    let fx;
    let fy;
    if (car.axis === 'h') {
      x = pos;
      y = car.line + car.dir * 2.9;
      angle = car.dir > 0 ? 0 : Math.PI;
      fx = car.dir;
      fy = 0;
    } else {
      x = car.line - car.dir * 2.9;
      y = pos;
      angle = car.dir > 0 ? Math.PI / 2 : -Math.PI / 2;
      fx = 0;
      fy = car.dir;
    }
    if (x < vl - 8 || x > vr + 8 || y < vt - 8 || y > vb + 8) continue;
    if (isWater(x, y)) continue;

    ctx.save();
    ctx.translate(x, y);
    // sombra
    roundRect(ctx, -2.9 + 0.5, -1.5 + 0.8, 5.8, 3, 1);
    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    ctx.fill();
    ctx.rotate(angle);
    roundRect(ctx, -3, -1.5, 6, 3, 1.1);
    ctx.fillStyle = car.color;
    ctx.fill();
    // para-brisa / teto
    roundRect(ctx, -1.4, -1.05, 2.6, 2.1, 0.6);
    ctx.fillStyle = 'rgba(12,20,34,0.85)';
    ctx.fill();
    ctx.restore();

    if (night > 0.2) {
      ctx.globalCompositeOperation = 'lighter';
      const hx = x + fx * 3.4;
      const hy = y + fy * 3.4;
      const gradient = ctx.createRadialGradient(hx, hy, 0, hx, hy, 9);
      gradient.addColorStop(0, `rgba(255,236,180,${0.3 * night})`);
      gradient.addColorStop(1, 'rgba(255,220,140,0)');
      ctx.fillStyle = gradient;
      ctx.beginPath();
      ctx.arc(hx, hy, 9, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = `rgba(255,70,70,${0.55 * night})`;
      ctx.beginPath();
      ctx.arc(x - fx * 3.1, y - fy * 3.1, 0.55, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalCompositeOperation = 'source-over';
    }
  }
}

function drawPlayer(t, night) {
  const p = playerView;
  const x = p.rx;
  const y = p.ry;
  const wanted = snapshot?.player?.wanted ?? 0;

  // anel no chão
  ctx.strokeStyle = 'rgba(77,227,255,0.55)';
  ctx.lineWidth = 0.32;
  ctx.beginPath();
  ctx.arc(x, y + 0.4, 2.9 + Math.sin(t * 3) * 0.15, 0, Math.PI * 2);
  ctx.stroke();

  // alerta policial
  if (wanted >= 2.5) {
    const flash = (Math.sin(t * 9) + 1) / 2;
    ctx.strokeStyle = `rgba(${flash > 0.5 ? '255,70,90' : '70,140,255'},${0.7})`;
    ctx.lineWidth = 0.55;
    ctx.beginPath();
    ctx.arc(x, y + 0.4, 5 + (wanted - 2.5) * 1.2, 0, Math.PI * 2);
    ctx.stroke();
  }

  // sombra
  ctx.fillStyle = 'rgba(0,0,0,0.42)';
  ctx.beginPath();
  ctx.ellipse(x + 0.5, y + 1.2, 2.1, 1.2, 0, 0, Math.PI * 2);
  ctx.fill();

  const bob = p.moving ? Math.sin(t * 14) * 0.28 : 0;
  ctx.save();
  ctx.translate(x, y - 0.5 + bob);
  ctx.rotate(Math.atan2(p.fy, p.fx) + Math.PI / 2);

  // casaco
  roundRect(ctx, -1.65, -2.3, 3.3, 4.6, 1.5);
  ctx.fillStyle = '#ffd23f';
  ctx.fill();
  ctx.strokeStyle = '#1a1408';
  ctx.lineWidth = 0.38;
  ctx.stroke();
  // faixa das costas
  ctx.fillStyle = 'rgba(20,18,10,0.55)';
  ctx.fillRect(-1.55, 0.5, 3.1, 0.55);
  // cabeça
  ctx.beginPath();
  ctx.arc(0, -1.5, 1.2, 0, Math.PI * 2);
  ctx.fillStyle = '#f1c9a5';
  ctx.fill();
  ctx.strokeStyle = '#1a1408';
  ctx.lineWidth = 0.3;
  ctx.stroke();
  // cabelo / capuz
  ctx.beginPath();
  ctx.arc(0, -1.75, 1.12, Math.PI * 1.05, Math.PI * 1.95);
  ctx.lineTo(0, -1.6);
  ctx.closePath();
  ctx.fillStyle = '#201812';
  ctx.fill();
  // braços
  ctx.fillStyle = '#e3b62f';
  ctx.beginPath();
  ctx.arc(-1.7, -0.4 + (p.moving ? Math.sin(t * 14) * 0.5 : 0), 0.55, 0, Math.PI * 2);
  ctx.arc(1.7, -0.4 - (p.moving ? Math.sin(t * 14) * 0.5 : 0), 0.55, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawPlayerLight(t, night) {
  const p = playerView;
  const angle = Math.atan2(p.fy, p.fx);
  const x = p.rx;
  const y = p.ry - 0.8;
  const reach = 24;
  const spread = 0.42;
  const gradient = ctx.createRadialGradient(x, y, 1, x, y, reach);
  gradient.addColorStop(0, `rgba(255,240,200,${0.2 * night})`);
  gradient.addColorStop(0.5, `rgba(255,230,180,${0.07 * night})`);
  gradient.addColorStop(1, 'rgba(255,220,160,0)');
  ctx.fillStyle = gradient;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.arc(x, y, reach, angle - spread, angle + spread);
  ctx.closePath();
  ctx.fill();

  // halo imediato
  const halo = ctx.createRadialGradient(x, y, 0, x, y, 6);
  halo.addColorStop(0, `rgba(255,236,190,${0.22 * night})`);
  halo.addColorStop(1, 'rgba(255,236,190,0)');
  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.arc(x, y, 6, 0, Math.PI * 2);
  ctx.fill();
}

const rainDrops = Array.from({ length: 130 }, (_, index) => ({
  x: (hash01(index, 1, 1)),
  y: (hash01(index, 2, 2)),
  len: 8 + hash01(index, 3, 3) * 16,
  speed: 0.55 + hash01(index, 4, 4) * 0.5,
  alpha: 0.05 + hash01(index, 5, 5) * 0.1,
}));

function drawRain(t) {
  ctx.lineWidth = 1;
  ctx.strokeStyle = 'rgba(170,205,255,0.1)';
  ctx.beginPath();
  for (const drop of rainDrops) {
    const x = ((drop.x + t * 0.02) % 1) * vw;
    const y = ((drop.y + t * drop.speed) % 1) * vh;
    ctx.moveTo(x, y);
    ctx.lineTo(x - drop.len * 0.35, y + drop.len);
  }
  ctx.globalAlpha = 0.75;
  ctx.stroke();
  ctx.globalAlpha = 1;
}

// ---------------------------------------------------------------------------
// Início
// ---------------------------------------------------------------------------
function resize() {
  dpr = window.devicePixelRatio || 1;
  vw = window.innerWidth;
  vh = window.innerHeight;
  canvas.width = Math.round(vw * dpr);
  canvas.height = Math.round(vh * dpr);
  view.zoom = clamp(Math.min(vw / 250, vh / 145), 3.3, 5.8);
}

async function boot() {
  setupInput();
  try {
    const res = await fetch('/api/bootstrap');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    bootstrap = await res.json();
    layout = bootstrap.layout;
    prepareLayout();
    resize();
    window.addEventListener('resize', resize);
    connectStream();
    ready = true;
    $('enter').disabled = false;
    $('loading').textContent = 'Cidade carregada. Pronto para entrar.';
    requestAnimationFrame(frame);
  } catch (error) {
    $('loading').textContent = `Falha ao conectar: ${error.message}. Recarregue a página.`;
    console.error(error);
  }
}

void boot();
