# Diário da equipe

Uma linha por decisão, teste ou mudança de rumo. Vira base do material de apoio.

| Hora | Quem | O quê |
|---|---|---|
| 28/11/2026 | Codex + equipe | Migração do exemplo Python para Node.js + TypeScript, com Express e `src/ia.ts` como único módulo do Gemini. |
| 28/11/2026 | Codex + equipe | Rótulo `participante` mantido via Application Default Credentials, com normalização conforme contrato do hackathon. |
| 28/11/2026 | Codex + equipe | Primeira fatia entregue: painel responsivo com identidade PUCPR, dados demonstrativos identificados e upload de PDF para análise multimodal. |
| 28/11/2026 20:15 | Codex + equipe | Visão demonstrativa reduzida para a disciplina Programação Orientada a Objetos e estudante Isaque dos Reis. |
| 28/11/2026 20:30 | Codex + equipe | Após a análise do plano, as avaliações com datas são renderizadas em um calendário no final da página; atividades sem data não são inventadas. |
| 28/11/2026 21:00 | Codex + equipe | Calendário mensal desktop implementado com navegação, botão Hoje, detalhes por clique, persistência local e sidebar fixa inspirada na identidade visual enviada. |
| 28/11/2026 21:20 | Codex + equipe | Resumo acadêmico restaurado no painel e item "Importar planos (PDF)" removido da barra lateral; análise continua disponível no conteúdo. |
| 28/11/2026 21:35 | Codex + equipe | Validação real do plano de Banco de Dados: Gemini identificou a disciplina e 7 avaliações com datas/pesos; frontend atualizado para persistir disciplina ativa, manter resumo e renderizar calendário por último. |
| 28/11/2026 21:50 | Codex + equipe | Cadastro multi-disciplina implementado: planos analisados são acumulados por disciplina, avaliações são consolidadas no calendário e o resumo renderiza uma linha por disciplina; build validado. |
| 28/11/2026 22:05 | Codex + equipe | Revisão de erros da interface: corrigidos conflitos entre scripts antigos e o cadastro multi-disciplina, normalização de textos e renderização estável de POO/Banco de Dados; navegador sem page errors e build aprovado. |
| 28/11/2026 22:20 | Codex + equipe | Card de avaliações ajustado para exibir somente a quantidade pendente, sem listar RA1/RA2/RA3; validação visual concluída. |
| 28/11/2026 22:40 | Codex + equipe | Identidade visual alinhada ao repositório de referência: tokens oficiais PUCPR, sidebar de 256px, superfície `#F7F5F8`, tipografia system local e logos transparentes oficiais adicionados em `public/images`. |
| 28/11/2026 21:47 | Antigravity + equipe | Identidade visual completa do repositório `Hackaton-google-pucpr` aplicada em `public/index.html`: tokens PUCPR (`#850A38`, `#FF0049`, `#914DF5`, `#F7F5F8`), logo institucional branco invertido + favicon, sidebar recolhível/responsiva com círculos geométricos e indicador rosa, header fixo com breadcrumb + título, banner hero institucional, cards de resumo e disciplinas com marcador de 75%, destaques roxos para IA (Gemini) e consolidação do script sem conflitos nem mojibake. |
| 28/11/2026 21:57 | Antigravity + equipe | Correção de codificação UTF-8 (mojibake) em `DIARIO.md` e adição de proteções permanentes (`.editorconfig`, `.vscode/settings.json` e script `check:encoding`). |
