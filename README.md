# ZERO-SUM

Simulador massivo de mundo aberto na metrópole costeira retrofuturista de **Porto Érebo**.
O mundo é uma simulação viva, contínua e **sem reset**: economia, política, crime e infraestrutura evoluem juntos, com ou sem o jogador por perto.

> **Status (v0.1.0):** núcleo headless (simulação + persistência + streaming espacial) com um recorte vertical de 3 distritos de Porto Érebo. Ainda não há engine gráfica; o objetivo desta etapa é a fundação sistêmica.

## Regras do projeto

Antes de qualquer alteração, leia [`REGRAS`](REGRAS) (regras absolutas) e [`AGENTS.md`](AGENTS.md) (guia prático para agentes e desenvolvedores).
Resumo: zero resets silenciosos, zero recursos sem origem, histórico imutável, simulação desacoplada da renderização, saves sempre compatíveis.

## Como rodar

Requisitos: Node.js 22 ou superior (testado no Node 24).

```bash
npm install        # instala apenas o compilador TypeScript e tipos do Node
npm run build      # compila src/ e tests/ para dist/
npm test           # 24 testes: barramento, chunks, save/migração e simulação integrada
npm run sim -- --ticks 120   # cria (ou continua) o save em ./saves e roda N ticks
```

O comando `npm run sim` **nunca** sobrescreve um mundo existente: se houver save, ele é carregado e a simulação continua do tick salvo.
Use `ZERO_SUM_SAVE_DIR=/caminho` para apontar o diretório de saves.

## Os 4 pilares e como se conectam

Todos trocam eventos pelo mesmo `EventBus` (`src/core/EventBus.ts`) e compartilham a fonte da verdade (`WorldState`):

| Pilar | Sistema | O que faz |
| --- | --- | --- |
| Economia | `EconomySystem` | Produção com insumos e serviços rastreáveis, rotas comerciais, preços por oferta/demanda, escassez, inflação e arrecadação de impostos. |
| Política | `PoliticsSystem` | Aprovação por distrito, impostos, orçamento, corrupção, leis dinâmicas, eleições e golpes. |
| Crime e Facções | `FactionSystem` | Facções autônomas com caixa, influência, território, relações e guerras. Agem mesmo longe do jogador (LOD por camada). |
| Infraestrutura | `InfrastructureSystem` | Instalações de energia, água, transporte e comunicações com desgaste, sabotagem, apagões e reparo com orçamento público. |

Cadeias reais já implementadas (e cobertas por testes):

- **Escassez → Crime → Política:** escassez deixa as facções mais agressivas (roubo/tráfico); crime aumenta `recentCrime`; crime persistente promulga lei anticrime; a lei reduz caixa e influência das facções e aumenta a segurança do distrito.
- **Infraestrutura → Economia → Política:** queda de energia/água reduz a produção (serviços multiplicam a produção); apagão derruba a aprovação popular; a política aloca orçamento; o orçamento repara instalações; o reparo restaura serviços e recupera aprovação.
- **Crime → Economia:** roubo reduz estoque de alimentos e bens; sabotagem danifica instalações; guerra de facções reduz o volume de todas as rotas a 40%.
- **Política → Facções:** leis de repressão (`antiCrime`, `emergencySecurity`, `martialLaw`) reduzem o sucesso das ações; a lei branda (`lenient`) enfraquece a repressão.
- **Economia → Política:** consumo gera imposto (`economy/tax-revenue`), que financia o orçamento público.

Detalhes completos em [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

## Arquitetura de pastas

```text
REGRAS                      regras absolutas do projeto
AGENTS.md                   guia prático para agentes/desenvolvedores
docs/ARCHITECTURE.md        arquitetura, eventos, persistência e como estender
src/
  core/
    EventBus.ts             barramento de eventos tipado e síncrono
    events.ts               contrato de eventos de domínio (os 4 pilares)
    random.ts               RNG determinístico derivado de (seed, contexto, tick)
    math.ts                 clamp e arredondamento
    stableStringify.ts      JSON canônico (checksum e comparação de saves)
  config/
    portoErebo.ts           dados estáticos do mundo (distritos, receitas, rotas, facções)
  world/
    schema.ts               WorldState, tipos persistidos, histórico e validação de invariantes
    initialState.ts         criação de um mundo novo (nunca usada para resetar)
    SaveManager.ts          save versionado, checksum, backup, migrações e trava anti-regressão
    migrations.ts           registro de migrações de schema
    storage.ts              armazenamento atômico em arquivo e em memória
    ChunkManager.ts         streaming espacial em chunks com camadas FULL/STATISTICAL/DORMANT
  systems/
    SimulationEngine.ts     orquestra tick fixo, sistemas, chunks e autosave
    EconomySystem.ts
    PoliticsSystem.ts
    FactionSystem.ts
    InfrastructureSystem.ts
  index.ts                  CLI de demonstração headless
tests/                      testes com node:test
```

## Escala e desempenho

- **Headless por construção:** a simulação não conhece engine gráfica, FPS ou câmera. O `SimulationEngine.tick()` roda em qualquer processo Node.
- **Streaming espacial:** `ChunkManager` mantém uma grade 8x8 de chunks de 128 unidades (1024x1024 unidades neste recorte). Chunks perto do jogador ficam em camada `full`; a uma distância média, `statistical`; longe, `dormant`.
- **Simulação em camadas:** as facções resolvem ações a cada 1 tick em `full`, a cada 4 ticks em `statistical` e a cada 16 ticks em `dormant`, com compensação estatística de chance. Nada de loops pesados por frame para o mundo distante.
- **Determinismo:** não há estado de RNG persistido; cada rolagem deriva de `seed + contexto + tick`. Carregar um save e continuar produz exatamente o mesmo mundo que teria rodado direto.
- **Persistência imutável:** o `worldLog` só cresce. O `SaveManager` recusa gravações que reduzam tick, apaguem/reescrevam histórico, ressuscitem instalações destruídas, facções derrotadas ou líderes mortos, ou troquem o mundo no mesmo slot.
- **Compatibilidade de saves:** envelopes versionados com SHA-256 do estado canônico, backup automático do save anterior (`*.prev.json`) e cadeia de migrações obrigatória (`src/world/migrations.ts`).

## Próximo passo para o primeiro distrito jogável

1. **Camada de apresentação** (engine gráfica ou renderizador 2D/web) consumindo apenas o `WorldState` e o `EventBus` — sem lógica de jogo dentro da renderização.
2. **Chunk streamer concreto:** carregar arte, colisão e entidades 3D/FULL por chunk ativo, mantendo os demais em dados agregados.
3. **Agente do jogador:** necessidades (fome, energia), inventário, trabalho e crimes, publicando eventos de facção/economia nas mesmas regras.
4. **Conteúdo do Centro:** quarteirões, NPCs-chave (líderes com histórico persistente), empregos e pontos de comércio.
5. **Banco de dados opcional** atrás da interface `SaveStorage` (SQLite/Postgres) para mundos grandes, mantendo o mesmo envelope versionado.
6. **Streaming de assets e build de distribuição** para aproximar o alvo de conteúdo de 100 GB sem colocar assets no repositório.
