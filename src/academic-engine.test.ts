import test from "node:test";
import assert from "node:assert/strict";
import {
  buildDeterministicRecommendations,
  diagnoseAttendance,
  diagnoseDiscipline,
  diagnoseGrades,
  sortDisciplinesByPriority,
  type AcademicDisciplineInput,
} from "./academic-engine";

test("Disciplina com nota atual superior à média e projeção favorável", () => {
  const input: AcademicDisciplineInput = {
    nome: "Métodos e Ferramentas de Engenharia de Software",
    codigo: "PSI143",
    mediaParaAprovacao: 7,
    horasPrevistas: 80,
    horasMinistradas: 56,
    horasAusentes: 4,
    avaliacoes: [
      { nome: "RA1", peso: 0.25, data: "2026-08-22", nota: 8.0 },
      { nome: "RA2", peso: 0.30, data: "2026-09-26", nota: 7.5 },
      { nome: "RA3", peso: 0.20, data: "2026-10-24", nota: 8.5 },
      { nome: "RA4", peso: 0.25, data: "2026-11-28", nota: null },
    ],
  };
  const d = diagnoseDiscipline(input);
  assert.equal(d.statusGeral, "favoravel");
  assert.equal(d.notas.notaAtual, 7.9);
  assert.equal(d.notas.notaNecessaria, 4.2);
  assert.equal(d.frequencia.status, "regular");
  assert.equal(d.frequencia.saldoFaltas, 16);
});

test("Disciplina com nota atual inferior à média e projeção de reprovação (POO)", () => {
  const input: AcademicDisciplineInput = {
    nome: "Programação Orientada a Objetos",
    codigo: "PSI159",
    mediaParaAprovacao: 7,
    horasPrevistas: 120,
    horasMinistradas: 84,
    horasAusentes: 18,
    avaliacoes: [
      { nome: "RA1", peso: 0.30, data: "2026-09-01", nota: 5.6 },
      { nome: "RA2", peso: 0.30, data: "2026-10-27", nota: 6.4 },
      { nome: "RA3", peso: 0.40, data: "2026-11-17", nota: null },
    ],
  };
  const d = diagnoseDiscipline(input);
  assert.equal(d.statusGeral, "risco");
  assert.equal(d.notas.notaAtual, 6.0);
  assert.equal(d.notas.notaNecessaria, 8.5);
  assert.equal(d.frequencia.consumoLimitePct, 60);
  assert.equal(d.frequencia.saldoFaltas, 12);
});

test("Disciplina que necessita nota superior a 10 com possibilidade de recuperação", () => {
  const g = diagnoseGrades({
    nome: "Cálculo",
    mediaParaAprovacao: 7,
    avaliacoes: [
      { nome: "P1", peso: 0.6, data: "2026-09-10", nota: 3.5 },
      { nome: "P2", peso: 0.4, data: "2026-11-20", nota: null },
    ],
  });
  assert.equal(g.statusNota, "impossivel");
  assert.ok((g.notaNecessaria ?? 0) > 10);
  assert.equal(g.recuperacaoPossivel, true);
});

test("Disciplina com nota igual a zero (não confundir com ausência de nota)", () => {
  const g = diagnoseGrades({
    nome: "Algoritmos",
    mediaParaAprovacao: 7,
    avaliacoes: [
      { nome: "P1", peso: 0.2, data: "2026-09-01", nota: 0 },
      { nome: "P2", peso: 0.8, data: "2026-11-01", nota: null },
    ],
  });
  assert.equal(g.notaAtual, 0);
  assert.equal(g.notaNecessaria, 8.8);
  assert.equal(g.statusNota, "risco");
});

test("Disciplina sem notas lançadas e sem avaliações restantes", () => {
  const semNotas = diagnoseGrades({
    nome: "Nova Disciplina",
    avaliacoes: [{ nome: "P1", peso: 1.0, data: "2026-11-20", nota: null }],
  });
  assert.equal(semNotas.statusNota, "insuficiente");

  const aprovada = diagnoseGrades({
    nome: "Concluída",
    mediaParaAprovacao: 7,
    avaliacoes: [{ nome: "Final", peso: 1.0, data: "2026-10-01", nota: 8.5 }],
  });
  assert.equal(aprovada.statusNota, "aprovado");
});

test("Gestão de frequência: abaixo de 75% recuperável, limite atingido e inalcançável", () => {
  // 20h ministradas, 6h faltas => 70% atual, mas carga total 80h => limite 20h, melhor possível 92.5% (recuperável!)
  const rec = diagnoseAttendance({
    nome: "BD",
    horasPrevistas: 80,
    horasMinistradas: 20,
    horasAusentes: 6,
    avaliacoes: [],
  });
  assert.equal(rec.status, "abaixo_recuperavel");
  assert.equal(rec.melhorFrequenciaPossivel, 92.5);

  // Limite atingido exatamente (20h de 20h permitidas)
  const atingido = diagnoseAttendance({
    nome: "Python",
    horasPrevistas: 80,
    horasMinistradas: 60,
    horasAusentes: 20,
    avaliacoes: [],
  });
  assert.equal(atingido.status, "limite_atingido");
  assert.equal(atingido.saldoFaltas, 0);

  // Limite ultrapassado (24h > 20h => melhor possível 70% < 75%)
  const critica = diagnoseAttendance({
    nome: "Redes",
    horasPrevistas: 80,
    horasMinistradas: 60,
    horasAusentes: 24,
    avaliacoes: [],
  });
  assert.equal(critica.status, "critica_inalcancavel");
  assert.equal(critica.melhorFrequenciaPossivel, 70);
});

test("Ordenação por prioridade destaca críticas antes de favoráveis", () => {
  const items = [
    diagnoseDiscipline({
      nome: "Favorável",
      avaliacoes: [
        { nome: "P1", peso: 0.5, data: "2026-09-01", nota: 9.0 },
        { nome: "P2", peso: 0.5, data: "2026-11-20", nota: null },
      ],
    }),
    diagnoseDiscipline({
      nome: "Freq Crítica",
      horasPrevistas: 80,
      horasMinistradas: 60,
      horasAusentes: 24,
      avaliacoes: [{ nome: "P1", peso: 1, data: "2026-09-01", nota: 9.0 }],
    }),
    diagnoseDiscipline({
      nome: "Impossível",
      avaliacoes: [
        { nome: "P1", peso: 0.8, data: "2026-09-01", nota: 2.0 },
        { nome: "P2", peso: 0.2, data: "2026-11-20", nota: null },
      ],
    }),
  ].map((diagnosis) => ({ diagnosis }));

  const sorted = sortDisciplinesByPriority(items);
  assert.deepEqual(
    sorted.map((s) => s.diagnosis.disciplina),
    ["Impossível", "Freq Crítica", "Favorável"]
  );

  const recs = buildDeterministicRecommendations(sorted.map((s) => s.diagnosis));
  assert.ok(recs.length >= 2 && recs.length <= 3);
});
