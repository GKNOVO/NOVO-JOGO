# ZERO-SUM

Jogo e simulador massivo de mundo aberto na metrópole costeira retrofuturista de **Porto Érebo**.
O mundo é uma simulação viva, contínua e **sem reset**: economia, política, crime e infraestrutura evoluem juntos, com ou sem o jogador por perto.

> **Status (v0.2.0):** núcleo headless + **jogo jogável no navegador** (camada 2D top-down). Você anda pela cidade, trabalha, aceita fretes, assalta mercados, suborna, sabota instalações e vê os 4 pilares reagirem ao vivo. Ainda não é um jogo 3D AAA — veja "Limites e caminho até o nível AAA" no fim.

## Regras do projeto

Antes de qualquer alteração, leia [`REGRAS`](REGRAS) (regras absolutas) e [`AGENTS.md`](AGENTS.md) (guia prático para agentes e desenvolvedores).
Resumo: zero resets silenciosos, zero recursos sem origem, histórico imutável, simulação desacoplada da renderização, saves sempre compatíveis.

## Como jogar

Requisitos: Node.js 22 ou superior (testado no Node 24).

```bash
npm install
npm run play        # compila e abre o servidor de jogo em http://localhost:3000
```

Abra `http://localhost:3000`, clique em **ENTRAR NA CIDADE** e jogue. O mundo é salvo em `./saves` (a cada 40 ticks e ao encerrar com Ctrl+C). Se já existir save, ele é carregado e continua do tick salvo — nunca é resetado. Use `PORT=3000` e `ZERO_SUM_SAVE_DIR=/caminho` para mudar porta e diretório.

Controles: **WASD / setas** ou **clique** para mover · **E** ação principal do local · **Q** ação secundária (contratos).

O que dá para fazer:

| Local | Ação (E / Q) | Efeito no mundo |
| --- | --- | --- |
| Agência de Empregos | **E** Trabalhar ($16) · **Q** Aceitar frete ($60) | Turno pago pela verba pública. O frete manda você entregar carga em outro distrito; ao entregar, a prefeitura paga. |
| Mercado | **E** Assaltar mercado | A facção dominante compra o saque (dinheiro sai do caixa dela), o estoque do mercado cai, a aprovação local cai e você fica procurado. |
| Hospital | **E** Tratar ferimentos ($30) | Recupera a saúde; o valor vai para o orçamento público. |
| QG do crime | **E** Subornar ($45) · **Q** Contrato de sabotagem ($85) | Suborno reduz o nível de procurado e aumenta a corrupção. A sabotagem manda você danificar uma instalação real de outro distrito. |
| Instalação (energia, água, transporte, comunicações) | **E** Sabotar (com contrato) | Usa o mesmo evento das facções: danifica a instalação, pode causar apagão, derruba a produção e a aprovação. |

Pressione **E** várias vezes: a cidade reage, surgem leis, escassez, guerras, eleições e golpes. À noite, os distritos sem energia ficam às escuras de verdade.

## Outros comandos

```bash
npm test                     # 32 testes: barramento, chunks, save/migração, jogador e simulação integrada
npm run sim -- --ticks 120   # CLI headless: cria (ou continua) o save em ./saves e roda N ticks
```

## Os 4 pilares e como se conectam

Todos trocam eventos pelo mesmo `EventBus` (`src/core/EventBus.ts`) e compartilham a fonte da verdade (`WorldState`):

| Pilar | Sistema | O que faz |
| --- | --- | --- |
| Economia | `EconomySystem` | Produção com insumos e serviços rastreáveis, rotas comerciais, preços por oferta/demanda, escassez, inflação e arrecadação de impostos. |
| Política | `PoliticsSystem` | Aprovação por distrito, impostos, orçamento, corrupção, leis dinâmicas, eleições e golpes. |
| Crime e Facções | `FactionSystem` + `PlayerSystem` | Facções autônomas com caixa, influência, território, relações e guerras (agem mesmo longe do jogador, com LOD). O jogador comete crimes pelas mesmas regras. |
| Infraestrutura | `InfrastructureSystem` | Instalações de energia, água, transporte e comunicações com desgaste, sabotagem, apagões e reparo com orçamento público. |

Cadeias reais já implementadas (e cobertas por testes):

- **Jogador → Crime → Economia → Política:** assalto compra saque do caixa da facção, reduz estoque do mercado e aprovação, aumenta `recentCrime`; crime persistente promulga lei anticrime; a lei enfraquece as facções.
- **Jogador → Infraestrutura → Economia → Política:** sabotagem contratada danifica a instalação (podendo destruí-la), derruba produção/rotas, gera apagão visual no cliente e queda de aprovação; a política aloca orçamento e repara.
- **Escassez → Crime → Política:** escassez deixa as facções mais agressivas; roubo/tráfico aumentam; leis de repressão ou brandas mudam o poder das facções.
- **Crime → Economia:** roubo reduz estoque; guerra de facções reduz todas as rotas a 40%.
- **Economia → Política:** consumo gera imposto, que financia o orçamento público (empregos, frete, reparos e hospital).
- **Política → Facções:** leis de repressão (`antiCrime`, `emergencySecurity`, `martialLaw`) reduzem caixa, influência e agressividade; `lenient` faz o oposto.

Detalhes completos em [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

## Arquitetura de pastas

```text
REGRAS                      regras absolutas do projeto
AGENTS.md                   guia prático para agentes/desenvolvedores
docs/ARCHITECTURE.md        arquitetura, eventos, persistência e como estender
public/
  index.html, style.css     HUD e tela inicial
  game.js                   cliente canvas 2D (render + input + HUD); não decide regras
src/
  core/
    EventBus.ts             barramento de eventos tipado e síncrono
    events.ts               contrato de eventos de domínio (os 4 pilares + jogador)
    random.ts               RNG determinístico derivado de (seed, contexto, tick)
    math.ts                 clamp e arredondamento
    stableStringify.ts      JSON canônico (checksum e comparação de saves)
  config/
    portoErebo.ts           dados estáticos do mundo (distritos, receitas, rotas, facções)
    cityLayout.ts           layout urbano determinístico (blocos, prédios, POIs, colisão)
  world/
    schema.ts               WorldState, tipos persistidos, histórico e validação de invariantes
    initialState.ts         criação de um mundo novo (nunca usada para resetar)
    SaveManager.ts          save versionado, checksum, backup, migrações e trava anti-regressão
    migrations.ts           registro de migrações (v1 -> v2: estado do jogador)
    storage.ts              armazenamento atômico em arquivo e em memória
    ChunkManager.ts         streaming espacial em chunks com camadas FULL/STATISTICAL/DORMANT
  systems/
    SimulationEngine.ts     orquestra tick fixo, sistemas, chunks, jogador e autosave
    EconomySystem.ts
    PoliticsSystem.ts
    FactionSystem.ts
    InfrastructureSystem.ts
    PlayerSystem.ts         trabalho, crimes, suborno, contratos, procurado e pressão policial
  server/
    main.ts                 servidor de jogo: SSE, comandos HTTP, estáticos, save e loop
  index.ts                  CLI de demonstração headless
saves/                      save do mundo (fora do git)
tests/                      testes com node:test (32)
```

## Escala e desempenho

- **Headless por construção:** a simulação não conhece engine gráfica, FPS ou câmera. O `SimulationEngine.tick()` roda em qualquer processo Node; o servidor só lê snapshots e envia comandos.
- **Streaming espacial:** `ChunkManager` mantém uma grade 8x8 de chunks de 128 unidades (1024x1024 unidades neste recorte). Chunks perto do jogador ficam em camada `full`; a uma distância média, `statistical`; longe, `dormant`.
- **Simulação em camadas:** as facções resolvem ações a cada 1 tick em `full`, a cada 4 ticks em `statistical` e a cada 16 ticks em `dormant`, com compensação estatística de chance.
- **Determinismo:** não há estado de RNG persistido; cada rolagem deriva de `seed + contexto + tick`.
- **Persistência imutável:** o `worldLog` só cresce. O `SaveManager` recusa gravações que reduzam tick, apaguem/reescrevam histórico, ressuscitem instalações destruídas, facções derrotadas ou líderes mortos, ou troquem o mundo no mesmo slot.
- **Compatibilidade de saves:** envelopes versionados com SHA-256 do estado canônico, backup automático do save anterior (`*.prev.json`) e cadeia de migrações obrigatória (`src/world/migrations.ts`). Saves v1 (sem o jogador) migram para v2 automaticamente.

## Limites e caminho até o nível AAA

Este projeto entrega um **jogo 2D top-down jogável e um núcleo de simulação persistente** — não um AAA 3D como GTA, Red Dead Redemption, Cyberpunk ou PUBG. Um AAA exige engine 3D (Unreal/Godot), arte, animação, dublagem, áudio, física, direção de missões, equipe e anos de produção; isso não sai de um repositório de código puro.

O caminho honesto, em cima do que já existe:

1. **Conteúdo e gameplay no cliente atual:** mais contratos, inventário, lojas, veículos, NPCs com rotina, tiroteios e missões roteirizadas.
2. **Engine 3D (Godot é o caminho livre e direto):** consumir o mesmo servidor/snapshots (ou embutir o núcleo) e usar o layout determinístico como andaime do mapa; a simulação continua headless em Node.
3. **Assets e streaming:** `ChunkStreamer` concreto com modelos/texturas por chunk; o alvo de 100 GB é de conteúdo, não de código no repositório.
4. **Banco de dados e servidor dedicado:** `SaveStorage` em SQLite/Postgres e API para muitos jogadores.
