# Gestão Acadêmica PUCPR

> O melhor prompt é um documento. Preencham em equipe, mostrem a um mentor antes da primeira fatia
> e peçam ao agente: "Leia o PROJETO.md e implemente só a fatia 1."

## Problema e público
Estudantes precisam interpretar planos de ensino, pesos e datas para entender se o desempenho atual é suficiente para aprovação. A primeira fatia atende o estudante da PUCPR com um painel que transforma essas regras em uma leitura objetiva e uma projeção de nota mínima.

## O que o app faz
1. Exibe média, frequência, disciplinas e próximas atividades em uma visão geral responsiva.
2. Recebe um plano de ensino em PDF e usa o Gemini para extrair pesos, datas, recuperação e critérios.
3. Calcula uma projeção explicável da nota mínima necessária, diferenciando notas lançadas, dados demonstrativos e projeções.

## O que fica de fora
Integração automática com o sistema acadêmico, login institucional, alteração de notas, decisão oficial de aprovação, ranking e geração de vídeo.

## Como testar
Execute `npm install`, `npm run build` e `npm run dev`. Abra http://localhost:8000, confira a visão geral e envie um PDF curto pelo botão “Analisar plano de ensino”. Com ADC configurado, a resposta JSON mostra pesos e nota mínima projetada.

## Fatias e donos
Cada fatia funciona do início ao fim. Se o tempo acabar, ainda há o que mostrar.

| # | Fatia | Dono | Capacidade do Gemini |
|---|---|---|---|
| 1 | Painel de visão geral com desempenho, frequência e agenda | Equipe | Nenhuma, dados demonstrativos |
| 2 | Leitura do plano de ensino em PDF | Equipe | Gemini multimodal |
| 3 | Projeção de nota mínima e situação acadêmica | Equipe | Gemini + regras do domínio |

## Ferramentas e modelos de IA usados
Node.js, TypeScript, Express, HTML/CSS/JavaScript, Lucide e Google GenAI SDK com Vertex AI. Modelo de texto/multimodal liberado: `gemini-3.8-flash`.
