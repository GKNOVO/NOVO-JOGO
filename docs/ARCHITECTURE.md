# Arquitetura do ZERO-SUM

Documento de referência do ZERO-SUM — simulação persistente de Porto Érebo e camada de jogo web (v0.2.0).

## 1. Princípios

1. **Simulação desacoplada:** `SimulationEngine` roda em Node, sem engine gráfica. O tick é fixo e síncrono dentro de cada passo; FPS e câmera não existem aqui.
2. **Fonte da verdade única:** `WorldState` guarda tudo o que persiste. Sistemas não guardam estado de jogo em atributos privados (só guardam referências ao estado e ao barramento).
3. **Determinismo:** `createRng(seed, ...partes)` (hash FNV-1a + mulberry32) deriva cada rolagem de `seed + contexto + tick`. O estado do RNG não é salvo; carregar um save e continuar produz o mesmo futuro que rodar direto.
4. **Histórico imutável:** toda ocorrência relevante é anexada ao `worldLog` via `recordWorldEvent`. O `SaveManager` bloqueia truncamento ou reescrita.
5. **Sem recursos do nada:** produção consome insumos e serviços na mesma proporção do que entrega; receita do governo vem de imposto sobre consumo; facções só ganham caixa com extorsão, roubo, tráfico (ou perdem com suborno/sabotagem).

## 2. Fluxo de um tick

```
SimulationEngine.tick(n)
  para cada tick:
    state.tick += 1
    bus.publish('world/tick')
    InfrastructureSystem.tick()   desgaste, destruição, serviços, apagões
    EconomySystem.tick()          produção, comércio, consumo, impostos, preços, escassez, inflação
    PoliticsSystem.tick()         aprovação (drift + infraestrutura), corrupção, leis, impostos, orçamento, governo
    FactionSystem.tick()          segurança (leis), ações por distrito/camada, diplomacia, guerra
    PlayerSystem.tick()           procurado (decaimento), saúde (regeneração), contratos (expiração), pressão policial
    autosave a cada N ticks (opcional)
```

Eventos publicados dentro de um tick são entregues imediatamente (barramento síncrono). Os handlers alteram o estado (ou registram efeitos) e podem publicar novos eventos; os sistemas foram desenhados para evitar ciclos de volta ao emissor.

## 3. Eventos e conexões (contrato em `src/core/events.ts`)

| Evento publicado por | Quem reage | Efeito |
| --- | --- | --- |
| `faction/action` (`robbery`) | Economia | Reduz estoque de alimentos e bens do distrito. |
| `faction/action` (`sabotage` + `facilityId`) | Infraestrutura | Dano de sabotagem (18%–35% de condição); pode destruir a instalação. |
| `faction/action` (todos os tipos) | Política | Queda de aprovação, aumento de `recentCrime`; `bribery` aumenta corrupção. |
| `faction/territory-changed` | Política | Pequena queda de aprovação no distrito. |
| `faction/war-declared` | Economia | Todas as rotas ativas entram em disrupção de guerra (volume 40%). |
| `faction/war-declared` | Política | Queda de aprovação e aumento forte de `recentCrime`. |
| `faction/war-ended` | Economia | Se não restar nenhuma guerra, o comércio é normalizado. |
| `faction/leader-killed` | Política | Pequena queda de aprovação (usado também para histórico). |
| `infra/outage` | Política | Queda de aprovação no distrito. |
| `infra/service-restored` | Política | Recuperação parcial de aprovação. |
| `infra/facility-destroyed` | Política | Queda de aprovação; registro no histórico feito pela infraestrutura. |
| `economy/tax-revenue` | Política | Soma ao orçamento público. |
| `economy/shortage-started` | Política | Queda de aprovação proporcional à severidade. |
| `economy/shortage-started` | Facções | Aumento de agressividade (oportunismo). |
| `politics/law-enacted` | Facções | Repressão reduz caixa/influência/agressividade; `lenient` faz o oposto. |
| `politics/budget-allocated` (`infrastructure`) | Infraestrutura | Repara instalações não destruídas do distrito (prioriza as piores). |
| `player/moved` | `ChunkManager` | Recalcula chunks ativos e camadas; emite `chunk/*`. |
| `crime/committed` (`robbery`) | Economia | Saque do jogador reduz estoque de alimentos e bens do distrito. |
| `crime/committed` (`robbery`/`sabotage`) | Política | Queda de aprovação e aumento de `recentCrime` (o crime do jogador conta igual ao das facções). |
| `faction/action` (`sabotage` publicado pelo jogador) | Infraestrutura | Dano real na instalação, podendo gerar apagão e destruição permanente. |
| `player/action` | — (observabilidade) | Registra trabalho, assalto, atendimento, suborno, sabotagem e entrega para HUD e testes. |
| `player/busted`, `player/contract-*` | — (observabilidade) | Resultado da pressão policial e ciclo de vida dos contratos. |

Leitura direta de estado complementa os eventos onde há dependência contínua: a economia lê os níveis de serviço (`world.infrastructure.districts[d].services`) como multiplicadores de produção e de rotas; as facções leem `world.politics.laws`, `world.economy` e `world.infrastructure` para escolher estratégias.

### Camadas de simulação (LOD)

| Camada | Como é definida | Efeito nas facções |
| --- | --- | --- |
| `full` | Chunk do distrito dentro de `fullRadiusChunks` do chunk do jogador | Resolve ação a cada tick, chance x1. |
| `statistical` | Chunk dentro de `statisticalRadiusChunks` | Resolve a cada 4 ticks, chance x2. |
| `dormant` | Nenhum chunk do distrito carregado | Resolve a cada 16 ticks, chance x5 (simulação agregada leve). |

Com o jogador no Centro, o Centro fica em `full` e Porto/Distrito Industrial em `statistical`. O mundo continua evoluindo em qualquer camada.

## 4. Fórmulas principais

- **Serviço de infraestrutura:** `Σ capacidade × condição (operacionais) / Σ capacidade`. `operational = condição > 0.15`. Apagão entra com serviço < 0.5 e sai com > 0.65. Instalação não destruída com condição 0 vira `destroyed` (permanente; não é reparada).
- **Produção:** `saída = nominal × sqrt(∏ serviços exigidos) × respostaDeOferta × limites` (insumos disponíveis e espaço em estoque). `respostaDeOferta = clamp(0.9 + 0.1 × preço/preçoBase, 0.85, 1.2)`. Insumos são consumidos na mesma escala da produção.
- **Rotas:** `volume = volumeNominal × sqrt(transporteOrigem × transporteDestino) × (guerra ? 0.4 : 1)`, limitado ao estoque acima da reserva local (5) e ao espaço no destino.
- **Consumo:** `demanda = nominal × clamp(1.1 − 0.1 × preço/preçoBase, 0.85, 1.15)`. Imposto = `consumido × preço × alíquota` → `economy/tax-revenue`.
- **Preço:** `base × (1 + inflação) × (0.65 / (estoque/capacidade))^0.35`, limitado a `[0.5×base, 4×base]`. Escassez: estoque < 20% (entra) e ≥ 30% (sai).
- **Facções:** `chance = 0.28 × agressividade × multiplicadorDaCamada × (1 − 0.7 × segurança)`. Segurança = `0.35 + 0.2×antiCrime + 0.3×emergencySecurity + 0.4×martialLaw − 0.15×lenient`, limitada a `[0.05, 0.95]`. Pesos de ação mudam com escassez, apagão, caixa baixo, controle territorial, corrupção e guerra.
- **Política:** aprovação converge para 0.55 a `0.3%/tick` do erro e reage a serviços urbanos; corrupção cresce em crise e com subornos, recai com governo apoiado; eleição/golpe a cada 400 ticks (golpe se aprovação média < 0.34 e corrupção > 0.5).

O log do mundo registra eventos-chave: início de escassez, apagões, destruição de instalações, leis, mudanças de imposto, golpes/eleições, sabotagens, mortes de líderes, guerras, fim de guerra/derrota e mudanças de faixa de território (faixas de 25%).

## 5. Persistência

- **Envelope** (`src/world/SaveManager.ts`): `{ format: 'zero-sum-save', schemaVersion, savedAt, checksum, state }`, onde `checksum = SHA-256(stableStringify(state))`.
- **Escrita atômica:** `FileSaveStorage` grava em temporário, faz `fsync` e renomeia sobre o destino. O save anterior é copiado para `<slot>.save.prev.json` antes de cada gravação.
- **Carregamento:** valida JSON, formato, checksum e versão; aplica migrações em sequência; revalida invariantes; confere que o save atual não regrediu em relação ao backup. Qualquer falha lança erro — nunca há fallback silencioso para mundo novo. `load()` retorna `null` somente se o arquivo não existir.
- **Trava anti-regressão** (`assertNoRegression`): recusa tick menor, `worldLog` menor ou com qualquer entrada alterada, outro `worldId`, instalação destruída "reviva", facção derrotada restaurada ou líder morto vivo de novo.
- **Invariantes** (`collectWorldStateProblems` / `assertValidWorldState`): todos os distritos e mercados presentes, estoques em `[0, capacidade]`, preços finitos e positivos, condições em `[0,1]`, coerência de `destroyed`, aprovação/corrupção/territórios/segurança em `[0,1]`, histórico com ids únicos e ticks não decrescentes, jogador dentro da grade, `player.money >= 0`, `health` em `[0,100]`, `wanted` em `[0,5]`, cooldowns inteiros, estatísticas não negativas e contrato bem formado (ou `null`).
- **Schema v2 (jogador):** `PlayerState` ganhou `money` (inicial 120), `health` (100), `wanted` (0), `contract` (`null`), `workReadyAtTick`, `robReadyAtTick` e `stats`. A migração `v1 → v2` (`src/world/migrations.ts`) só adiciona esses campos com padrões e preserva todo o restante — saves v1 antigos carregam sem perda.
- **Novo schema:** incremente `SCHEMA_VERSION`, adicione uma migração contígua `vN → vN+1` em `src/world/migrations.ts`, atualize invariantes e adicione teste com save legado. Migrações não podem descartar histórico nem reiniciar estado.

## 6. Streaming espacial

- `CHUNK_GRID` em `src/config/portoErebo.ts`: chunks de 128 unidades, grade 8×8 (1024×1024 unidades), raio full 1.5 chunks, raio estatístico 4 chunks.
- `ChunkManager` mantém registro de chunks `(districtId, cx, cy)`, calcula distância euclidiana entre o chunk do viewer e cada chunk registrado e aplica: carregar, descarregar ou trocar camada. Emite `chunk/activated`, `chunk/deactivated`, `chunk/layer-changed`.
- `ChunkStreamer` (opcional) permite plugar carregamento/descarregamento assíncrono de arte e entidades; `waitForIdle()` aguarda pendências.
- `getLayerForDistrict` retorna a melhor camada entre os chunks carregados do distrito (`full` > `statistical` > `dormant`).

## 6.1 Camada de jogo (servidor + cliente web)

A apresentação é separada da simulação:

- **`src/config/cityLayout.ts`** (puro, determinístico): deriva da seed e de `DISTRICTS`/`CHUNK_GRID` os quarteirões (16×16 de 64 unidades), prédios, parques, mar costeiro, os 24 pontos de interesse (3 distritos × [Agência de Empregos, Mercado, Hospital, QG] + 4 instalações cada) e funções de colisão (`isBlocked`, `nearestFreePoint`, `districtAt`). É usado pelo servidor (colisão/interação) e pelo cliente (render). Nada disso é estado da simulação.
- **`src/systems/PlayerSystem.ts`**: ações do jogador com origem rastreável de dinheiro — turno pago pela verba pública (`WORK_WAGE`), frete pago pela prefeitura (`DELIVERY_REWARD`), assalto cujo saque é comprado pela facção dominante (sai do caixa dela), suborno (metade vai para a facção local, aumenta corrupção), atendimento hospitalar (vai para o orçamento público), sabotagem contratada por facção (paga pelo caixa da facção e emite o mesmo `faction/action` de sabotagem). Também cuida de procurado, saúde, cooldowns, contratos com prazo e multa policial (paga aos cofres públicos).
- **`src/server/main.ts`** (`npm run play`): processo Node que carrega/cria o save com `SaveManager`, roda o loop de jogo (movimento do jogador a 20 Hz, com colisão; simulação em ticks fixos de 5 Hz, independente do cliente), serve `public/` e `dist/`, envia snapshots por SSE (`/api/stream`, 10 Hz), recebe comandos por `POST /api/command` (`move`, `stop`, `action`) e salva ao encerrar (e a cada 40 ticks). Não existe comando de reset.
- **`public/`** (HTML + CSS + `game.js`): cliente canvas 2D top-down. Importa apenas funções puras de `dist/src/config/cityLayout.js`; todo o estado vem dos snapshots. Renderiza prédios em perspectiva oblíqua, janelas acesas, neons, dia/noite (600 ticks), apagões que apagam as luzes do distrito sem energia, poças de chuva, trânsito ambiente, minimapa, HUD de dinheiro/saúde/procurado e o painel "Cidade ao Vivo" com os 4 pilares. As ações (E/Q ou botões) e o movimento (WASD/setas ou clique) só enviam comandos ao servidor.
- **Regra de ouro:** o cliente nunca calcula economia, crime ou política; e a simulação nunca lê FPS, câmera ou input. O servidor pode rodar de cabeça para baixo que o mundo continua o mesmo.

## 7. Como estender

- **Novo distrito:** adicione um `DistrictBlueprint` em `DISTRICTS` (com chunk dentro da grade), receitas em `PRODUCTION_RECIPES`, consumo em `CONSUMPTION`, rotas em `TRADE_ROUTES` e aprovação inicial em `INITIAL_POLITICS`. Os validadores e o loop do engine usam a lista de distritos automaticamente.
- **Novo evento:** declare o payload em `DomainEventMap` (`src/core/events.ts`), publique no sistema emissor e assine no sistema reagente. Documente a seta na tabela da seção 3.
- **Novo tipo de instalação/serviço:** adicione o tipo em `ServiceType`, o rótulo em `SERVICE_LABELS` e o blueprint no distrito.
- **Novo armazenamento (SQLite/Postgres):** implemente `SaveStorage` (`read`/`write` por nome) e injete no `SaveManager`; o envelope, o checksum e as travas permanecem iguais.
- **Novo ponto de interesse ou ação do jogador:** registre o POI em `createCityLayout` (bloco reservado + `pois`) e trate o tipo em `PlayerSystem.describePoi` (lista de ações) e `PlayerSystem.perform` (regra). Se a ação mexe no mundo, publique um evento de domínio já existente (`faction/action`, `crime/committed`, `player/action`…) em vez de alterar sistemas diretamente. No cliente, `POI_COLORS`/`FACILITY_LABELS` e `drawPoiIcon` cuidam do visual.
- **Nova tela/HUD:** adicione no `public/index.html` + `style.css` e atualize no `updateHud`/`updatePanel` a partir do snapshot. Não coloque regra de jogo no cliente.

## 8. Limitações atuais e próximos passos

**O que esta fatia é:** um jogo 2D top-down jogável no navegador, com mundo persistente e os 4 pilares interligados. **O que ela não é:** um AAA 3D (modelos, texturas, dublagem, física, animação, áudio, missões roteirizadas). Isso exige engine gráfica, equipe, orçamento e anos de produção; o núcleo aqui foi feito para alimentar essa produção, não para substituí-la.

Próximos passos realistas, em ordem:

1. **Mais gameplay no cliente atual:** inventário, lojas de recursos, veículos, NPCs com rotina, tiroteios, mais tipos de contrato e uma linha de missões roteirizada no Centro.
2. **NPCs-chave persistentes:** líderes e políticos com histórico próprio no `WorldState` (hoje só o histórico global e os líderes das facções existem).
3. **`ChunkStreamer` concreto:** carregar assets e entidades detalhadas apenas nos chunks `full`, mantendo os demais em dados agregados.
4. **Engine 3D (Godot ou Unreal):** consumir o mesmo `WorldState`/servidor por uma API (o formato de snapshot já serve de base) e usar o layout determinístico como andaime do mapa; a simulação continua headless em Node.
5. **Banco de dados atrás de `SaveStorage` (SQLite/Postgres) e múltiplos servidores** para mundos grandes e muitos jogadores.
6. **Streaming de assets e build de distribuição** para chegar ao escopo de conteúdo de 100 GB sem colocar assets no repositório.
