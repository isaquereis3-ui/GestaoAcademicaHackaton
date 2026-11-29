import test from "node:test";
import assert from "node:assert/strict";
import {
  buildStudyPlanDeterministic,
  listarRevisoesSimuladas,
  loadSimulatedExtraction,
  parseRevisaoFilename,
  readCachedExtraction,
  writeCachedExtraction,
} from "./revisoes";

test("parseRevisaoFilename identifica POO_POLIMORFISMO.mp4 corretamente", () => {
  const parsed = parseRevisaoFilename("Transcrição/POO_POLIMORFISMO.mp4");
  assert.equal(parsed.arquivoOriginal, "POO_POLIMORFISMO.mp4");
  assert.equal(parsed.sigla, "POO");
  assert.equal(parsed.disciplina, "Programação Orientada a Objetos");
  assert.equal(parsed.tema, "Polimorfismo");
  assert.equal(parsed.tituloExibicao, "POO — Polimorfismo");
  assert.equal(parsed.reconhecida, true);
  assert.equal(parsed.padraoValido, true);
});

test("parseRevisaoFilename trata múltiplos sublinhados, sigla desconhecida e nome fora do padrão", () => {
  const multi = parseRevisaoFilename("BD_NORMALIZACAO_DE_DADOS.mp4");
  assert.equal(multi.disciplina, "Banco de Dados");
  assert.equal(multi.tema, "Normalizacao de Dados");
  assert.equal(multi.tituloExibicao, "BD — Normalizacao de Dados");
  assert.equal(multi.reconhecida, true);

  const unknown = parseRevisaoFilename("XYZ_ARVORES_BINARIAS.mp4");
  assert.equal(unknown.reconhecida, false);
  assert.equal(unknown.padraoValido, true);
  assert.equal(unknown.tituloExibicao, "XYZ — Arvores Binarias");

  const invalid = parseRevisaoFilename("revisao-geral.mp4");
  assert.equal(invalid.reconhecida, false);
  assert.equal(invalid.padraoValido, false);
});

test("Modo simulação local carrega catálogo, transcrição e reorganiza plano com e sem data", () => {
  const catalog = listarRevisoesSimuladas();
  assert.equal(catalog.modo, "simulado");
  assert.ok(catalog.itens.length >= 1);
  assert.equal(catalog.itens[0].tituloExibicao, "POO — Polimorfismo");

  const extracted = loadSimulatedExtraction(catalog.itens[0].caminho);
  assert.equal(extracted.disciplina, "Programação Orientada a Objetos");
  assert.ok(extracted.flashcards.length >= 4);
  assert.equal(extracted.trechosIncompreensiveis, true);

  // Sem data de avaliação: não deve inventar prazo
  const semPrazo = buildStudyPlanDeterministic(extracted, 45, null, null);
  assert.equal(semPrazo.possuiPrazo, false);
  assert.equal(semPrazo.minutosPorDia, 45);
  assert.ok(semPrazo.etapas.every((e) => e.dataSugerida === null));

  // Com data de avaliação: deve gerar datas sugeridas sem re-transcrever
  const comPrazo = buildStudyPlanDeterministic(extracted, 30, "Prova RA2", "2026-12-05");
  assert.equal(comPrazo.possuiPrazo, true);
  assert.equal(comPrazo.avaliacaoData, "2026-12-05");
  assert.ok(comPrazo.etapas.every((e) => e.dataSugerida !== null));
});

test("Cache local salva e reutiliza conteúdo extraído por repo e caminho", () => {
  const sample = loadSimulatedExtraction("Transcrição/POO_POLIMORFISMO.mp4");
  const testSample = { ...sample, repo: "teste/cache-unit", sha: "sha-v1" };
  writeCachedExtraction(testSample);
  const loaded = readCachedExtraction("teste/cache-unit", sample.caminho);
  assert.ok(loaded);
  assert.equal(loaded?.sha, "sha-v1");
  assert.equal(loaded?.tema, "Polimorfismo");
});
