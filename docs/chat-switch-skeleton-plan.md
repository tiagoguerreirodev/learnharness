# Esqueleto na troca de chat — plano de implementação

> **Para agentes:** SUB-SKILL OBRIGATÓRIA: use superpowers:subagent-driven-development ou superpowers:executing-plans para executar tarefa a tarefa. Passos usam checkbox (`- [ ]`).

**Objetivo:** no clique de um chat no sidebar, a área principal troca na hora por um esqueleto com o título do chat clicado, em vez de ficar congelada no chat anterior.

**Arquitetura:** `app/chat/[id]/loading.tsx` (componente cliente) envolve a página num `<Suspense>`. O esqueleto lê o chat em abertura num contexto pequeno, `OpeningChatProvider`, que o sidebar preenche no clique. A doc do Next 16 instalada (`node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/loading.md`) diz que o fallback só aparece na hora se a rota tiver sido pré-carregada; as linhas do sidebar são botões, não `<Link>`, então o sidebar chama `router.prefetch` no `pointerenter`/`focus` da linha. Para rota dinâmica, isso pré-carrega só até o `loading.tsx`.

**Stack:** Next.js 16 (App Router), React, TypeScript, `node:test` com linkedom.

**Spec (decisões do dono, 2026-12-10):** "Esqueleto imediato": no clique, a área principal troca na hora por um esqueleto com o título do chat clicado, blocos cinza de mensagens e compositor desabilitado. Usa o título que o sidebar já conhece. O spinner da linha do sidebar (PR recente) continua.

## Restrições globais

- Em `app/layout.tsx`, a única mudança é envolver a árvore com o `OpeningChatProvider`; a leitura de dados (`connection()`, `readThemeBoot()`) não muda. O layout raiz é compartilhado e não renderiza de novo entre `/chat/a` e `/chat/b`, então não bloqueia o fallback.
- Navegação que não vem do sidebar (link direto, Enter na busca, redirecionamento de nova sessão) mostra o mesmo esqueleto sem título.
- O esqueleto reaproveita as classes do cabeçalho, do transcript e do compositor do `Chat`, para a troca não "pular" o layout.
- Comentários e identificadores em inglês.

## Review Focus

1. **Clique duplo em chats diferentes:** o esqueleto mostra o título do último clicado. Teste na Task 1.
2. **Abrir o chat já aberto:** sem esqueleto, sem prefetch. Teste na Task 1.
3. **Contexto que não é limpo:** depois que a rota chega, outra navegação vinda de fora do sidebar não mostra o título antigo. Teste na Task 1.
4. **Tema escuro e fontes:** o esqueleto usa tokens de cor do tema, sem cores fixas. Revisão visual na Task 2.
5. **Sem prefetch (`pointerenter` não ocorreu, ex.: teclado):** o esqueleto aparece assim que o servidor começa a responder. Medido na Task 2.

---

### Task 1: contexto, prefetch e `loading.tsx`

**Arquivos:**
- Criar: `components/opening-chat.tsx`
- Criar: `components/chat-skeleton.tsx`
- Criar: `app/chat/[id]/loading.tsx`
- Modificar: `app/layout.tsx` só para envolver o `<AppShell>` em `<OpeningChatProvider>` (ou dentro de `SidebarProvider`, mesma posição na árvore).
- Modificar: `components/sidebar.tsx` (`openChat` :456 e `SessionRow`)
- Teste: `tests/chat-switch-skeleton.test.tsx`

**Interfaces:**
- Produz: `OpeningChatProvider`, `useOpeningChat(): { opening: { id: string; title: string } | null; setOpening(next: { id: string; title: string } | null): void }`. `opening` não depende do `pathname` (a rota nova e o fallback renderizam juntos): ele só volta a `null` quando `ClearOpeningChat`, renderizado pela página `app/chat/[id]/page.tsx`, monta; e limpa apenas o próprio id.
- Produz: `ChatSkeleton({ title }: { title?: string })`: cabeçalho com o título (ou uma barra cinza), 4 blocos de mensagem com `animate-pulse`, compositor com `aria-disabled="true"`, `data-testid="chat-skeleton"`.
- `loading.tsx`: `"use client"`, renderiza `<ChatSkeleton title=… />`, usando `opening.title` só quando `opening.id` é igual ao `id` da rota (`useParams()`); navegação interrompida nunca mostra o título de outro chat. O Enter na busca do sidebar também passa a linha, então também mostra o título.

- [ ] **Passo 1: testes que falham** em `tests/chat-switch-skeleton.test.tsx`:
  - `ChatSkeleton` com `title="Revisão"` tem o texto "Revisão" e `data-testid="chat-skeleton"`; sem `title`, não tem texto de título.
  - Com o provider montado: `setOpening({id:"a",title:"A"})` e depois `setOpening({id:"b",title:"B"})` → `opening.title === "B"`; com o `pathname` já em `/chat/b` o título continua disponível; `ClearOpeningChat` com o próprio id → `opening === null`, com outro id não limpa; `loading.tsx` com `opening.id` diferente da rota → sem título.
  - `openChat` no sidebar chama `setOpening` com o título da linha e `router.push`; com o `pathname` já em `/chat/<id>`, não chama nada.
  - `pointerenter`/`focus` numa linha chama `router.prefetch("/chat/<id>")` a cada vez (sem dedupe local; o cache do Next deduplica e renova entradas vencidas); a linha destacada pelo teclado (↑/↓) também é pré-carregada.
- [ ] **Passo 2:** `NODE_ENV=test npx tsx --test tests/chat-switch-skeleton.test.tsx` → FAIL.
- [ ] **Passo 3: implementar** conforme **Interfaces**. Olhar o JSX de cabeçalho, transcript e compositor em `components/chat.tsx` (procurar `ChatSessionComposer` e o cabeçalho com o título) para copiar as classes de layout, não o comportamento.
- [ ] **Passo 4:** mesmo comando → PASS; depois `npm test`, `npm run typecheck`, `npm run lint` (ignorar `.claude/worktrees/`).
- [ ] **Passo 5: commit** `feat(chat): show a titled skeleton while switching sessions`

### Task 2: verificação no navegador

Executada pelo controlador.

- [ ] `npm run build`; `LH_DATA_DIR=<cópia> npx next start -p 3456`.
- [ ] Passar o mouse e clicar numa linha: o esqueleto com o título aparece no primeiro quadro depois do clique (medir com `requestAnimationFrame`, como em 2026-12-10).
- [ ] Navegar pelo teclado (busca + Enter, sem `pointerenter`): medir em quanto tempo o esqueleto aparece.
- [ ] Conferir tema claro e escuro por captura de tela.
