# Gestão Acadêmica Inteligente | PUCPR + Google

Plataforma **One Page** de gestão acadêmica inteligente desenvolvida para o **Hackathon PUCPR + Google**, com duas perspectivas integradas (alternáveis pelo menu de perfil no cabeçalho) e identidade visual institucional da PUCPR:

- **Visão do Aluno:** acompanhamento individual de notas, projeção de aprovação, nota necessária, simulador de notas, frequência, plano de ação inteligente com **Google Gemini (Vertex AI)**, calendário de avaliações e seção **Prepare-se para a prova** (transcrição, resumo, plano de estudo e flashcards a partir das revisões gravadas dos professores).
- **Visão do Professor (Learning Analytics — Marina de Lara · Programação Orientada a Objetos `PSI159`):** acompanhamento coletivo das turmas nos semestres **2026.1** e **2026.2**, com indicadores estratégicos, **Diagnóstico Pedagógico com Google Gemini** (dados agregados e anonimizados em conformidade com a LGPD), desempenho por RA, distribuição de notas e frequência, dispersão Frequência × Desempenho, comparativo entre semestres e acompanhamento individual dos alunos.

**Demo online (Vercel):** https://gestao-academica-hackaton.vercel.app

---

## Principais funcionalidades

### 1. Sincronização automática em segundo plano (GitHub API + Gemini API)
- Trigger automático a cada **10 minutos** monitorando `INSERT`, `UPDATE` e `DELETE` nos repositórios configurados (`SYNC_GITHUB_REPOS`):
  - `isaquereis3-ui/Arquivos-HackatonPucPR` (Planos de Ensino em PDF, planilhas `Notas/notas_alunos_2026.xlsx`, `Frequencia/frequencia_alunos_2026.xlsx` e revisões em `Transcrição/`).
  - `isaquereis3-ui/GestaoAcademicaHackaton` (repositório da aplicação).
- Coleta e consolidação totalmente automáticas (sem necessidade de upload manual de arquivos na interface).

### 2. Visão do Aluno
- **Indicadores estratégicos e cards priorizados** por risco acadêmico e de frequência (motor determinístico em `src/academic-engine.ts`).
- **Simulador de notas** e detalhamento por avaliação/RA.
- **Plano de ação com Google Gemini** (`/api/plano-acao`) baseado exclusivamente nos dados calculados, sem inventar notas, datas ou regras.
- **Calendário acadêmico** com datas das avaliações e entregas.
- **Prepare-se para a prova (`/api/revisoes`, `/api/revisoes/media`, `/api/revisoes/gerar`):**
  - Lista automaticamente revisões da pasta `Transcrição/` no GitHub seguindo o padrão `SIGLA_TEMA.extensão` (ex.: `POO_POLIMORFISMO.mp4` → **POO — Polimorfismo**).
  - Player de áudio integrado com streaming direto do GitHub.
  - Geração com Gemini multimodal (`gemini-3.8-flash` via Vertex AI) de **Plano de estudo**, **Flashcards interativos** (com progresso salvo localmente) e **Transcrição**.
  - Reorganização do plano por avaliação/minutos diários sem reprocessar o áudio, com cache vinculado ao `sha` do arquivo no GitHub.

### 3. Visão do Professor (Marina de Lara · POO `PSI159`)
- Alternância de perfil demonstrativa no cabeçalho (**Perfil Aluno** ↔ **Perfil Professor**), com barra lateral dedicada às seções docentes e ocultação de notificações/itens exclusivos do aluno.
- Filtros globais por **Semestre (`2026.1` / `2026.2`)**, **Turma** e **RA**.
- **KPIs reconciliados:** Total de Alunos, Aprovação efetiva / Projeção favorável, Risco por desempenho e Atenção na frequência.
- **Diagnóstico pedagógico com Gemini** (`/api/professor/diagnostico`) usando exclusivamente estatísticas agregadas (sem envio de nomes, matrículas ou dados pessoais à IA).
- **Análises visuais:** Desempenho por RA, Distribuição de notas, Distribuição de frequência, Dispersão Frequência × Desempenho (4 quadrantes), Evolução entre semestres (`2026.1 × 2026.2` com legenda de cores por semestre/turma) e tabela de acompanhamento individual com modal de detalhes.

---

## Stack tecnológica

- **Backend:** Node.js 20+, TypeScript, Express 5 (`src/server.ts`, `api/index.ts` para Vercel Serverless).
- **IA:** Google Gemini via **Vertex AI** (`@google/genai` + `google-auth-library` em `src/ia.ts`), com autenticação via **Application Default Credentials (ADC)** e rótulo obrigatório `participante`.
- **Leitura de dados:** GitHub REST API + `xlsx` (planilhas Excel) + Gemini multimodal (PDFs e áudios `.mp4`).
- **Frontend:** One Page responsivo em `public/index.html` com identidade visual PUCPR (`#850A38`, `#FF0049`, `#914DF5`, `#F7F5F8`) e cabeçalho fixo acompanhando o scroll.

---

## Como rodar localmente

1. Instale **Node.js 20+** e a **Google Cloud CLI (`gcloud`)**.
2. Autentique sua conta do hackathon:
   ```bash
   gcloud auth application-default login
   ```
3. Copie `.env.example` para `.env` e confirme `GOOGLE_CLOUD_PROJECT=hackathon-pucpr-shared` e `GOOGLE_CLOUD_LOCATION=global`.
4. Instale as dependências e inicie o servidor:
   ```powershell
   npm.cmd install
   npm.cmd run dev
   ```
5. Acesse **http://localhost:8000** (confira a autenticação e o rótulo em `http://localhost:8000/api/quem-sou`).

---

## Deploy na Vercel

O projeto já inclui `vercel.json` e `api/index.ts` configurados para deploy serverless (cache em `/tmp` quando `VERCEL=1` e sync sob demanda no cold start).

1. Importe `isaquereis3-ui/GestaoAcademicaHackaton` em **https://vercel.com/new** (Preset: `Other`).
2. Configure as variáveis de ambiente abaixo em **Settings → Environment Variables** e faça o deploy.

---

## Variáveis de ambiente

| Variável | Padrão | Descrição |
|---|---|---|
| `GOOGLE_CLOUD_PROJECT` | `hackathon-pucpr-shared` | Projeto Google Cloud usado nas chamadas ao Vertex AI. |
| `GOOGLE_CLOUD_LOCATION` | `global` | Região/localização do Vertex AI. |
| `GOOGLE_APPLICATION_CREDENTIALS_JSON` | *(obrigatório na Vercel para Vertex AI ao vivo)* | Conteúdo JSON do `application_default_credentials.json` (armazenado apenas como variável secreta na Vercel; gravado em `/tmp` em tempo de execução). |
| `SYNC_GITHUB_REPOS` | `isaquereis3-ui/Arquivos-HackatonPucPR,isaquereis3-ui/GestaoAcademicaHackaton` | Repositórios monitorados pelo trigger automático (separados por vírgula). |
| `SYNC_INTERVAL_MINUTES` | `10` | Intervalo do trigger automático de sincronização (em minutos). |
| `REVISOES_GITHUB_REPO` | `isaquereis3-ui/Arquivos-HackatonPucPR` | Repositório no GitHub (`dono/repo`) que contém a pasta de revisões. |
| `REVISOES_GITHUB_BRANCH` | `main` | Branch usada para listar e baixar as revisões. |
| `REVISOES_GITHUB_PASTA` | `Transcrição` | Pasta das revisões (respeitando maiúscula e acentos). |
| `REVISOES_MODO_SIMULACAO` | `false` | Se `true`, usa os arquivos demonstrativos locais em `data/revisoes-simulado/` para geração de estudo (mantendo o streaming de áudio do GitHub). |
| `GITHUB_TOKEN` | *(opcional)* | Token apenas no backend para repositórios privados ou maior cota da GitHub API. |
| `REVISOES_SIGLAS_JSON` | *(opcional)* | JSON extra para mapear siglas para nomes de disciplinas (ex.: `{"REDES":"Redes de Computadores"}`). |

### Como adicionar novas revisões
1. Envie o arquivo `.mp4` (ou `.m4a`, `.mp3`, `.wav`, `.ogg`, `.webm`) de até **20 MB** para a pasta `Transcrição/` do repositório configurado.
2. Nomeie seguindo o padrão `SIGLA_TEMA.extensao` (ex.: `POO_POLIMORFISMO.mp4`, `BD_NORMALIZACAO_DADOS.mp4`).
3. O trigger automático detecta o arquivo (ou clique em **Atualizar revisões** na seção *Prepare-se para a prova*). O `.mp4` é processado diretamente pelo Gemini multimodal (`gemini-3.8-flash` via Vertex AI), sem exigir `ffmpeg`.

---

## Comandos úteis

- **Build TypeScript:** `npm.cmd run build`
- **Executar todos os testes automatizados (13 testes):**
  ```powershell
  node --test dist/academic-engine.test.js dist/revisoes.test.js dist/sync-service.test.js dist/professor-analytics.test.js
  ```
- **Verificação de codificação UTF-8:** `npm.cmd run check:encoding`

> **Segurança:** nunca versione `.env`, arquivos de credenciais, `node_modules/`, `saida/` ou `dist/`.
