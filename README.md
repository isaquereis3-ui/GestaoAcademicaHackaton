# Gestão Acadêmica PUCPR

Painel One Page inteligente para estudantes da PUCPR acompanharem projeções de aprovação, nota necessária, frequência individual, plano de ação com Google Gemini, calendário de avaliações e revisões gravadas (**Prepare-se para a prova**).

## Rodar localmente

1. Instale Node.js 20+ e Google Cloud CLI.
2. Autentique a conta do hackathon com `gcloud auth application-default login`.
3. Copie `.env.example` para `.env` e configure `GOOGLE_CLOUD_PROJECT` e `GOOGLE_CLOUD_LOCATION=global`.
4. Execute `npm install` e `npm run dev` (no PowerShell: `npm.cmd run dev`).
5. Abra http://localhost:8000.

## Variáveis de ambiente — Prepare-se para a prova

| Variável | Padrão | Descrição |
|---|---|---|
| `REVISOES_GITHUB_REPO` | `isaquereis3-ui/Arquivos-HackatonPucPR` | Repositório no GitHub (`dono/repo`) que contém a pasta de revisões. |
| `REVISOES_GITHUB_BRANCH` | `main` | Branch usada para listar e baixar os arquivos. |
| `REVISOES_GITHUB_PASTA` | `Transcrição` | Pasta das revisões (respeitando maiúscula e acentos). |
| `REVISOES_MODO_SIMULACAO` | `false` | Se `true`, inicia a seção no modo de simulação local (`data/revisoes-simulado/`). |
| `GITHUB_TOKEN` | *(opcional)* | Token apenas no backend para repositórios privados ou maior cota da GitHub API. |
| `REVISOES_SIGLAS_JSON` | *(opcional)* | JSON extra para mapear siglas para nomes de disciplinas (ex.: `{"REDES":"Redes de Computadores"}`). |

### Como adicionar novas revisões
1. Envie o arquivo `.mp4` (ou `.m4a`, `.mp3`, `.wav`, `.ogg`, `.webm`) de até **20 MB** para a pasta `Transcrição/` do repositório configurado.
2. Nomeie seguindo o padrão `SIGLA_TEMA.extensao` (ex.: `POO_POLIMORFISMO.mp4`, `BD_NORMALIZACAO_DADOS.mp4`).
3. No painel, clique em **Atualizar revisões**. O arquivo `.mp4` é enviado diretamente ao Gemini multimodal (`gemini-3.8-flash` via Vertex AI) — não exige `ffmpeg` instalado.
4. Transcrições e materiais gerados ficam salvos localmente em `saida/revisoes-cache/` (não versionado) vinculados ao `sha` do arquivo no GitHub: alterar minutos/dia ou avaliação reorganiza o plano sem transcrever novamente.

## Comandos úteis

- Build TypeScript: `npm.cmd run build`
- Testes automatizados: `node --test dist/academic-engine.test.js dist/revisoes.test.js`
- Verificação de codificação UTF-8: `npm.cmd run check:encoding`

Não versione `.env`, credenciais, `node_modules/`, `saida/` ou arquivos gerados em `dist/`.
