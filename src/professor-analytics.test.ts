import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  buildAnonymizedSummaryForGemini,
  buildDeterministicPedagogicalRecommendations,
  buildProfessorDatasetFromWorkbooks,
  computePeriodAnalytics,
} from "./professor-analytics";

test("Visão do Professor (Marina de Lara · POO) consolida 2026/1 e 2026/2 das planilhas reais sem vazar dados pessoais à IA", () => {
  const notasPath = "C:\\Users\\isaque.j\\Desktop\\ArquivosHackaton\\Notas\\notas_alunos_2026.xlsx";
  const freqPath = "C:\\Users\\isaque.j\\Desktop\\ArquivosHackaton\\Frequencia\\frequencia_alunos_2026.xlsx";
  if (!fs.existsSync(notasPath) || !fs.existsSync(freqPath)) return;

  const ds = buildProfessorDatasetFromWorkbooks({
    notasBuffer: fs.readFileSync(notasPath),
    freqBuffer: fs.readFileSync(freqPath),
    disciplinaAlvo: "Programação Orientada a Objetos",
    professoraNome: "Marina de Lara",
  });

  assert.equal(ds.professora.nome, "Marina de Lara");
  assert.equal(ds.professora.disciplina, "Programação Orientada a Objetos");
  assert.deepEqual(ds.semestresDisponiveis, ["2026/1", "2026/2"]);
  assert.deepEqual(ds.turmasDisponiveis, ["Turma A", "Turma B"]);

  const p1 = computePeriodAnalytics(ds.registros, "2026/1");
  const p2 = computePeriodAnalytics(ds.registros, "2026/2");
  assert.equal(p1.totalAlunos, 40);
  assert.equal(p2.totalAlunos, 40);
  assert.equal(p1.concluido, true);
  assert.equal(p2.concluido, false);
  assert.ok(p2.desempenhoPorRA.length >= 2);
  assert.equal(p2.distribuicaoNotas.length, 5);
  assert.equal(p2.distribuicaoFrequencia.length, 4);

  // LGPD: payload enviado ao Gemini NÃO deve conter nomes nem matrículas de alunos
  const anonJson = JSON.stringify(buildAnonymizedSummaryForGemini(p2, p1));
  assert.equal(anonJson.includes("Isaque dos Reis"), false);
  assert.equal(anonJson.includes("aluno-001"), false);

  const recs = buildDeterministicPedagogicalRecommendations(p2, p1);
  assert.ok(recs.length >= 1 && recs.length <= 4);
});
