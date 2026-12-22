# AGENTS.md — ZERO-SUM

Este arquivo orienta agentes de IA e desenvolvedores humanos. As regras **absolutas** estão em [`REGRAS`](REGRAS); em caso de conflito, `REGRAS` vence.

## Antes de qualquer alteração

1. Leia `REGRAS` por completo e confirme as restrições abaixo.
2. Leia os arquivos que vai alterar (não presuma conteúdo nem duplique lógica).
3. Valide a mudança contra o checklist obrigatório da seção 4 de `REGRAS`.

## Restrições que nunca podem ser violadas

- Não implementar reset de economia, territórios, infraestrutura, facções ou reputação.
- Não criar dinheiro, itens ou recursos sem origem rastreável (produção com insumos/serviços ou arrecadação real).
- Não apagar nem reescrever o histórico (`WorldState.worldLog` é append-only).
- Não reescrever sistemas inteiros sem pedido explícito; altere só o necessário.
- Não fixar no código dados que são estado dinâmico (preços, leis, territórios, taxas, status de infraestrutura).
- Não acoplar simulação macro a renderização, FPS ou câmera.
- Não quebrar saves antigos: qualquer mudança de schema exige migração contígua em `src/world/migrations.ts`.

## Padrões do repositório

- **Código em inglês** (variáveis, funções, classes, arquivos, commits). **Documentação, log do mundo e mensagens ao usuário em português (BR).**
- Simulação headless em TypeScript (Node 22+, sem dependências de runtime). Só `typescript` e `@types/node` como dependências de desenvolvimento.
- Comunicação entre pilares por eventos em `src/core/events.ts` + `EventBus`. Antes de adicionar um evento, verifique se um existente já cobre o caso.
- Todo estado persistente mora em `WorldState` (`src/world/schema.ts`). Estado solto em sistema/classe não sobrevive a save/load — não use.
- RNG sempre determinístico: `createRng(seed, ...contexto)`; nunca `Math.random()`.
- Ações do jogo publicam eventos; sistemas reagem a eventos e leem `WorldState`. Evite ciclos síncronos de eventos.
- Nada de `TODO`, placeholder ou stub silencioso: ou implemente, ou registre a limitação explicitamente em documentação.

## Comandos

```bash
npm install
npm run build
npm test
npm run sim -- --ticks 120
npm run play   # servidor + cliente web em http://localhost:3000
```

## Checklist de conclusão

- [ ] Li `REGRAS` e o código existente afetado.
- [ ] A mudança preserva persistência (sem resets, sem perda de histórico).
- [ ] Se o schema mudou: `SCHEMA_VERSION` foi incrementada e a migração correspondente foi adicionada e testada.
- [ ] Não há código incompleto sem aviso.
- [ ] O escopo é exatamente o solicitado.
- [ ] `npm test` passa (incluindo os testes de anti-regressão do `SaveManager` e de integração dos 4 pilares).
- [ ] Nomes de código em inglês; textos e documentação em PT-BR.
