# Gestão Acadêmica PUCPR

Painel demonstrativo para estudantes acompanharem médias, frequência, agenda e projeções de nota a partir do plano de ensino em PDF.

## Rodar localmente

1. Instale Node.js 20+ e Google Cloud CLI.
2. Autentique a conta do hackathon com `gcloud auth application-default login`.
3. Copie `.env.example` para `.env` (se disponível) e configure `GOOGLE_CLOUD_PROJECT` e `GOOGLE_CLOUD_LOCATION=global`.
4. Execute `npm install` e `npm run dev`.
5. Abra http://localhost:8000.

O build de produção é validado com `npm run build` e executado com `npm start`.

## Arquitetura

- [`src/ia.ts`](./src/ia.ts) é o único módulo que cria e chama o cliente Gemini. Usa Vertex AI, ADC e o rótulo `participante` derivado da mesma credencial.
- [`src/server.ts`](./src/server.ts) expõe as rotas do servidor e recebe PDFs sem expor Gemini ao navegador.
- [`public/index.html`](./public/index.html) contém a visão geral responsiva com a identidade visual PUCPR.
- [`PROJETO.md`](./PROJETO.md) descreve o escopo, as fatias e o que fica de fora.

Não versione `.env`, credenciais, `node_modules/` ou arquivos gerados em `dist/`.
