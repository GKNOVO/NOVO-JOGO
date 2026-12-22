# Arquitetura do ZERO-SUM

Documento de referência do núcleo headless de Porto Érebo (v0.1.0).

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
- **Invariantes** (`collectWorldStateProblems` / `assertValidWorldState`): todos os distritos e mercados presentes, estoques em `[0, capacidade]`, preços finitos e positivos, condições em `[0,1]`, coerência de `destroyed`, aprovação/corrupção/territórios/segurança em `[0,1]`, histórico com ids únicos e ticks não decrescentes, jogador dentro da grade.
- **Novo schema:** incremente `SCHEMA_VERSION`, adicione uma migração contígua `vN → vN+1` em `src/world/migrations.ts`, atualize invariantes e adicione teste com save legado. Migrações não podem descartar histórico nem reiniciar estado.

## 6. Streaming espacial

- `CHUNK_GRID` em `src/config/portoErebo.ts`: chunks de 128 unidades, grade 8×8 (1024×1024 unidades), raio full 1.5 chunks, raio estatístico 4 chunks.
- `ChunkManager` mantém registro de chunks `(districtId, cx, cy)`, calcula distância euclidiana entre o chunk do viewer e cada chunk registrado e aplica: carregar, descarregar ou trocar camada. Emite `chunk/activated`, `chunk/deactivated`, `chunk/layer-changed`.
- `ChunkStreamer` (opcional) permite plugar carregamento/descarregamento assíncrono de arte e entidades; `waitForIdle()` aguarda pendências.
- `getLayerForDistrict` retorna a melhor camada entre os chunks carregados do distrito (`full` > `statistical` > `dormant`).

## 7. Como estender

- **Novo distrito:** adicione um `DistrictBlueprint` em `DISTRICTS` (com chunk dentro da grade), receitas em `PRODUCTION_RECIPES`, consumo em `CONSUMPTION`, rotas em `TRADE_ROUTES` e aprovação inicial em `INITIAL_POLITICS`. Os validadores e o loop do engine usam a lista de distritos automaticamente.
- **Novo evento:** declare o payload em `DomainEventMap` (`src/core/events.ts`), publique no sistema emissor e assine no sistema reagente. Documente a seta na tabela da seção 3.
- **Novo tipo de instalação/serviço:** adicione o tipo em `ServiceType`, o rótulo em `SERVICE_LABELS` e o blueprint no distrito.
- **Novo armazenamento (SQLite/Postgres):** implemente `SaveStorage` (`read`/`write` por nome) e injete no `SaveManager`; o envelope, o checksum e as travas permanecem iguais.

## 8. Próximos passos (fatias verticais)

1. Renderizador/engine gráfica consumindo `WorldState` + `EventBus` (sem lógica macro dentro da renderização).
2. `ChunkStreamer` concreto para assets e entidades `FULL` por chunk.
3. Agente do jogador (necessidades, inventário, trabalho, crimes) usando os mesmos eventos e regras.
4. Conteúdo do Centro: quarteirões, NPCs-chave com história persistente, empregos, comércio.
5. Backend de banco de dados atrás de `SaveStorage` e ferramentas de balanceamento/telemetria headless.
