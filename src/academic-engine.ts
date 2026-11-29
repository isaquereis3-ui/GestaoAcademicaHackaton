export interface AcademicActivity {
  nome: string;
  tipo?: string;
  peso: number | null;
  data: string | null;
  nota: number | null;
  ra?: string;
}

export interface AcademicDisciplineInput {
  nome: string;
  codigo?: string;
  professor?: string;
  turma?: string;
  fonte?: string;
  mediaParaAprovacao?: number | null;
  mediaAtual?: number | null;
  frequenciaAtual?: number | null;
  frequenciaMinima?: number | null;
  horasPrevistas?: number | null;
  horasMinistradas?: number | null;
  horasAusentes?: number | null;
  avaliacoes: AcademicActivity[];
}

export type AcademicStatusCode =
  | "impossivel"
  | "freq_critica"
  | "risco"
  | "atencao"
  | "favoravel"
  | "aprovado"
  | "insuficiente";

export type AttendanceStatusCode =
  | "regular"
  | "atencao_limite"
  | "alerta_limite"
  | "limite_atingido"
  | "abaixo_recuperavel"
  | "critica_inalcancavel"
  | "sem_dados";

export interface AttendanceDiagnosis {
  frequenciaAtual: number | null;
  frequenciaMinima: number;
  cargaHorariaTotal: number | null;
  horasMinistradas: number | null;
  horasAusentes: number | null;
  limiteFaltas: number | null;
  saldoFaltas: number | null;
  consumoLimitePct: number | null;
  melhorFrequenciaPossivel: number | null;
  status: AttendanceStatusCode;
  nivelCor: "green" | "amber" | "orange" | "danger" | "neutral";
  label: string;
  alerta: string | null;
}

export interface GradeDiagnosis {
  meta: number;
  notaAtual: number | null;
  pesoRealizado: number;
  pesoRestante: number;
  pesoTotal: number;
  pontosObtidos: number;
  projecaoConservadora: number | null;
  projecaoManutencao: number | null;
  projecaoOtimista: number | null;
  notaNecessaria: number | null;
  statusNota:
    | "aprovado"
    | "favoravel"
    | "atencao"
    | "risco"
    | "impossivel"
    | "insuficiente";
  recuperacaoPossivel: boolean;
  avaliacoesComNota: number;
  avaliacoesRestantesComPeso: number;
}

export interface DisciplineDiagnosis {
  disciplina: string;
  codigo: string;
  professor: string;
  statusGeral: AcademicStatusCode;
  prioridade: number;
  statusLabel: string;
  statusCor: "green" | "amber" | "orange" | "danger" | "neutral";
  notas: GradeDiagnosis;
  frequencia: AttendanceDiagnosis;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function normalizeWeight(peso: number | null | undefined): number {
  if (peso == null || !Number.isFinite(peso) || peso <= 0) return 0;
  return peso > 1 ? peso / 100 : peso;
}

export function diagnoseAttendance(input: AcademicDisciplineInput): AttendanceDiagnosis {
  const frequenciaMinima = input.frequenciaMinima ?? 75;
  const cargaHorariaTotal =
    input.horasPrevistas != null && input.horasPrevistas > 0 ? input.horasPrevistas : null;
  const horasMinistradas =
    input.horasMinistradas != null && input.horasMinistradas > 0 ? input.horasMinistradas : null;
  const horasAusentes =
    input.horasAusentes != null && input.horasAusentes >= 0 ? input.horasAusentes : null;

  let frequenciaAtual: number | null =
    input.frequenciaAtual != null && Number.isFinite(input.frequenciaAtual)
      ? round1(Math.max(0, Math.min(100, input.frequenciaAtual)))
      : null;

  if (frequenciaAtual == null && horasMinistradas != null && horasAusentes != null) {
    frequenciaAtual = round1(
      Math.max(0, Math.min(100, ((horasMinistradas - horasAusentes) / horasMinistradas) * 100))
    );
  }

  const limiteFaltas =
    cargaHorariaTotal != null ? round1(cargaHorariaTotal * ((100 - frequenciaMinima) / 100)) : null;

  const saldoFaltas =
    limiteFaltas != null && horasAusentes != null ? round1(limiteFaltas - horasAusentes) : null;

  const consumoLimitePct =
    limiteFaltas != null && limiteFaltas > 0 && horasAusentes != null
      ? round1(Math.max(0, (horasAusentes / limiteFaltas) * 100))
      : null;

  const melhorFrequenciaPossivel =
    cargaHorariaTotal != null && horasAusentes != null
      ? round1(Math.max(0, Math.min(100, ((cargaHorariaTotal - horasAusentes) / cargaHorariaTotal) * 100)))
      : null;

  if (frequenciaAtual == null && consumoLimitePct == null) {
    return {
      frequenciaAtual: null,
      frequenciaMinima,
      cargaHorariaTotal,
      horasMinistradas,
      horasAusentes,
      limiteFaltas,
      saldoFaltas,
      consumoLimitePct,
      melhorFrequenciaPossivel,
      status: "sem_dados",
      nivelCor: "neutral",
      label: "Sem dados de frequência",
      alerta: null,
    };
  }

  if (
    (melhorFrequenciaPossivel != null && melhorFrequenciaPossivel < frequenciaMinima) ||
    (saldoFaltas != null && saldoFaltas < 0)
  ) {
    return {
      frequenciaAtual,
      frequenciaMinima,
      cargaHorariaTotal,
      horasMinistradas,
      horasAusentes,
      limiteFaltas,
      saldoFaltas,
      consumoLimitePct,
      melhorFrequenciaPossivel,
      status: "critica_inalcancavel",
      nivelCor: "danger",
      label: "Frequência crítica",
      alerta: "Limite de faltas ultrapassado — frequência mínima final matematicamente inalcançável.",
    };
  }

  if (saldoFaltas != null && saldoFaltas === 0) {
    return {
      frequenciaAtual,
      frequenciaMinima,
      cargaHorariaTotal,
      horasMinistradas,
      horasAusentes,
      limiteFaltas,
      saldoFaltas,
      consumoLimitePct,
      melhorFrequenciaPossivel,
      status: "limite_atingido",
      nivelCor: "danger",
      label: "Limite atingido",
      alerta: "Limite de faltas atingido (0h disponíveis). Qualquer nova falta compromete a aprovação.",
    };
  }

  if (frequenciaAtual != null && frequenciaAtual < frequenciaMinima) {
    return {
      frequenciaAtual,
      frequenciaMinima,
      cargaHorariaTotal,
      horasMinistradas,
      horasAusentes,
      limiteFaltas,
      saldoFaltas,
      consumoLimitePct,
      melhorFrequenciaPossivel,
      status: "abaixo_recuperavel",
      nivelCor: "orange",
      label: "Abaixo do mínimo (recuperável)",
      alerta: `Frequência atual abaixo de ${frequenciaMinima}%, ainda recuperável com presença nas próximas aulas.`,
    };
  }

  if (consumoLimitePct != null && consumoLimitePct >= 80) {
    return {
      frequenciaAtual,
      frequenciaMinima,
      cargaHorariaTotal,
      horasMinistradas,
      horasAusentes,
      limiteFaltas,
      saldoFaltas,
      consumoLimitePct,
      melhorFrequenciaPossivel,
      status: "alerta_limite",
      nivelCor: "orange",
      label: "Próxima do limite",
      alerta: `Consumo elevado (${consumoLimitePct}% do limite de faltas).`,
    };
  }

  if (consumoLimitePct != null && consumoLimitePct >= 60) {
    return {
      frequenciaAtual,
      frequenciaMinima,
      cargaHorariaTotal,
      horasMinistradas,
      horasAusentes,
      limiteFaltas,
      saldoFaltas,
      consumoLimitePct,
      melhorFrequenciaPossivel,
      status: "atencao_limite",
      nivelCor: "amber",
      label: "Atenção na frequência",
      alerta: `Você já utilizou ${consumoLimitePct}% do limite de faltas.`,
    };
  }

  return {
    frequenciaAtual,
    frequenciaMinima,
    cargaHorariaTotal,
    horasMinistradas,
    horasAusentes,
    limiteFaltas,
    saldoFaltas,
    consumoLimitePct,
    melhorFrequenciaPossivel,
    status: "regular",
    nivelCor: "green",
    label: "Frequência regular",
    alerta: null,
  };
}

export function diagnoseGrades(
  input: AcademicDisciplineInput,
  config = { conservativeDelta: -1.0, optimisticDelta: 1.0 }
): GradeDiagnosis {
  const meta = input.mediaParaAprovacao ?? 7.0;
  const weightedItems = (input.avaliacoes ?? []).filter((ev) => normalizeWeight(ev.peso) > 0);
  const gradedWeighted = weightedItems.filter((ev) => ev.nota != null && Number.isFinite(ev.nota));
  const remainingWeighted = weightedItems.filter((ev) => ev.nota == null);

  const pesoRealizado = gradedWeighted.reduce((sum, ev) => sum + normalizeWeight(ev.peso), 0);
  const pesoRestante = remainingWeighted.reduce((sum, ev) => sum + normalizeWeight(ev.peso), 0);
  const pesoTotal = pesoRealizado + pesoRestante;
  const pontosObtidos = gradedWeighted.reduce(
    (sum, ev) => sum + (ev.nota as number) * normalizeWeight(ev.peso),
    0
  );

  // Nota atual (respeita nota 0 explicitamente: nota != null)
  let notaAtual: number | null = null;
  if (pesoRealizado > 0) {
    notaAtual = round1(pontosObtidos / pesoRealizado);
  } else {
    const anyGraded = (input.avaliacoes ?? []).filter((ev) => ev.nota != null && Number.isFinite(ev.nota));
    if (anyGraded.length) {
      notaAtual = round1(anyGraded.reduce((sum, ev) => sum + (ev.nota as number), 0) / anyGraded.length);
    } else if (input.mediaAtual != null && Number.isFinite(input.mediaAtual)) {
      notaAtual = round1(input.mediaAtual);
    }
  }

  if (notaAtual == null || pesoTotal <= 0) {
    return {
      meta,
      notaAtual,
      pesoRealizado: round1(pesoRealizado * 100) / 100,
      pesoRestante: round1(pesoRestante * 100) / 100,
      pesoTotal: round1(pesoTotal * 100) / 100,
      pontosObtidos: round1(pontosObtidos * 100) / 100,
      projecaoConservadora: null,
      projecaoManutencao: null,
      projecaoOtimista: null,
      notaNecessaria: null,
      statusNota: "insuficiente",
      recuperacaoPossivel: false,
      avaliacoesComNota: gradedWeighted.length,
      avaliacoesRestantesComPeso: remainingWeighted.length,
    };
  }

  if (pesoRestante <= 0) {
    const finalGrade = round1(pontosObtidos / pesoTotal);
    const statusNota = finalGrade >= meta ? "aprovado" : "impossivel";
    return {
      meta,
      notaAtual: finalGrade,
      pesoRealizado: round1(pesoRealizado * 100) / 100,
      pesoRestante: 0,
      pesoTotal: round1(pesoTotal * 100) / 100,
      pontosObtidos: round1(pontosObtidos * 100) / 100,
      projecaoConservadora: finalGrade,
      projecaoManutencao: finalGrade,
      projecaoOtimista: finalGrade,
      notaNecessaria: finalGrade >= meta ? 0 : null,
      statusNota,
      recuperacaoPossivel: finalGrade >= 4 && finalGrade < meta,
      avaliacoesComNota: gradedWeighted.length,
      avaliacoesRestantesComPeso: 0,
    };
  }

  const clampGrade = (v: number) => Math.max(0, Math.min(10, v));
  const futureCons = clampGrade(notaAtual + config.conservativeDelta);
  const futureMaint = clampGrade(notaAtual);
  const futureOpt = clampGrade(notaAtual + config.optimisticDelta);

  const projecaoConservadora = round1((pontosObtidos + futureCons * pesoRestante) / pesoTotal);
  const projecaoManutencao = round1((pontosObtidos + futureMaint * pesoRestante) / pesoTotal);
  const projecaoOtimista = round1((pontosObtidos + futureOpt * pesoRestante) / pesoTotal);

  const rawNeeded = (meta * pesoTotal - pontosObtidos) / pesoRestante;
  const notaNecessaria = round1(rawNeeded);
  const maxPossibleFinal = (pontosObtidos + 10 * pesoRestante) / pesoTotal;

  let statusNota: GradeDiagnosis["statusNota"];
  if (notaNecessaria <= 0) {
    statusNota = "aprovado";
  } else if (notaNecessaria > 10) {
    statusNota = "impossivel";
  } else if (projecaoManutencao < meta || notaNecessaria >= 8.5) {
    statusNota = "risco";
  } else if (notaNecessaria >= 7.0 || projecaoConservadora < meta) {
    statusNota = "atencao";
  } else {
    statusNota = "favoravel";
  }

  return {
    meta,
    notaAtual,
    pesoRealizado: round1(pesoRealizado * 100) / 100,
    pesoRestante: round1(pesoRestante * 100) / 100,
    pesoTotal: round1(pesoTotal * 100) / 100,
    pontosObtidos: round1(pontosObtidos * 100) / 100,
    projecaoConservadora,
    projecaoManutencao,
    projecaoOtimista,
    notaNecessaria,
    statusNota,
    recuperacaoPossivel: notaNecessaria > 10 && maxPossibleFinal >= 4,
    avaliacoesComNota: gradedWeighted.length,
    avaliacoesRestantesComPeso: remainingWeighted.length,
  };
}

export function diagnoseDiscipline(input: AcademicDisciplineInput): DisciplineDiagnosis {
  const notas = diagnoseGrades(input);
  const frequencia = diagnoseAttendance(input);

  let statusGeral: AcademicStatusCode;
  let prioridade: number;
  let statusLabel: string;
  let statusCor: DisciplineDiagnosis["statusCor"];

  if (notas.statusNota === "impossivel") {
    statusGeral = "impossivel";
    prioridade = 1;
    statusLabel = "Crítico · Recuperação";
    statusCor = "danger";
  } else if (
    frequencia.status === "critica_inalcancavel" ||
    frequencia.status === "limite_atingido"
  ) {
    statusGeral = "freq_critica";
    prioridade = 2;
    statusLabel = "Frequência crítica";
    statusCor = "danger";
  } else if (notas.statusNota === "risco") {
    statusGeral = "risco";
    prioridade = 3;
    statusLabel = "Em risco";
    statusCor = "orange";
  } else if (
    notas.statusNota === "atencao" ||
    frequencia.status === "abaixo_recuperavel" ||
    frequencia.status === "alerta_limite" ||
    frequencia.status === "atencao_limite"
  ) {
    statusGeral = "atencao";
    prioridade = 4;
    statusLabel = "Atenção";
    statusCor = "amber";
  } else if (notas.statusNota === "favoravel") {
    statusGeral = "favoravel";
    prioridade = 5;
    statusLabel = "Projeção favorável";
    statusCor = "green";
  } else if (notas.statusNota === "aprovado") {
    statusGeral = "aprovado";
    prioridade = 6;
    statusLabel = "Aprovação confirmada";
    statusCor = "green";
  } else {
    statusGeral = "insuficiente";
    prioridade = 7;
    statusLabel = "Dados insuficientes";
    statusCor = "neutral";
  }

  return {
    disciplina: input.nome,
    codigo: input.codigo || "",
    professor: input.professor || "",
    statusGeral,
    prioridade,
    statusLabel,
    statusCor,
    notas,
    frequencia,
  };
}

export function sortDisciplinesByPriority<T extends { diagnosis: DisciplineDiagnosis }>(items: T[]): T[] {
  return [...items].sort((a, b) => {
    if (a.diagnosis.prioridade !== b.diagnosis.prioridade) {
      return a.diagnosis.prioridade - b.diagnosis.prioridade;
    }
    const gapA = (a.diagnosis.notas.meta ?? 7) - (a.diagnosis.notas.projecaoManutencao ?? 10);
    const gapB = (b.diagnosis.notas.meta ?? 7) - (b.diagnosis.notas.projecaoManutencao ?? 10);
    if (gapA !== gapB) return gapB - gapA;
    const freqA = a.diagnosis.frequencia.consumoLimitePct ?? 0;
    const freqB = b.diagnosis.frequencia.consumoLimitePct ?? 0;
    return freqB - freqA;
  });
}

export function buildDeterministicRecommendations(diagnoses: DisciplineDiagnosis[]): string[] {
  const recs: string[] = [];
  const sorted = [...diagnoses].sort((a, b) => a.prioridade - b.prioridade);

  for (const d of sorted) {
    if (recs.length >= 3) break;
    if (d.statusGeral === "impossivel") {
      recs.push(
        `Atenção máxima em ${d.disciplina}: não é possível atingir a meta ${d.notas.meta.toFixed(1).replace(".", ",")} apenas com as avaliações restantes${d.notas.recuperacaoPossivel ? " — consulte as datas de recuperação no plano de ensino." : "."}`
      );
    } else if (d.statusGeral === "freq_critica") {
      recs.push(
        `Risco crítico de frequência em ${d.disciplina}: ${d.frequencia.alerta || "não há margem para novas faltas."}`
      );
    } else if (d.notas.statusNota === "risco" && d.notas.notaNecessaria != null) {
      recs.push(
        `Priorize ${d.disciplina}: sua projeção atual (${d.notas.projecaoManutencao?.toFixed(1).replace(".", ",")}) está abaixo da meta e você precisa tirar média ${d.notas.notaNecessaria.toFixed(1).replace(".", ",")} nas avaliações restantes.`
      );
    } else if (d.frequencia.consumoLimitePct != null && d.frequencia.consumoLimitePct >= 60) {
      recs.push(
        `Controle suas faltas em ${d.disciplina}: você já consumiu ${d.frequencia.consumoLimitePct.toFixed(0)}% do limite e tem ${d.frequencia.saldoFaltas}h disponíveis.`
      );
    } else if (d.notas.statusNota === "atencao" && d.notas.notaNecessaria != null) {
      recs.push(
        `Reforce os estudos em ${d.disciplina} para garantir pelo menos ${d.notas.notaNecessaria.toFixed(1).replace(".", ",")} nas próximas avaliações e manter margem segura.`
      );
    }
  }

  if (!recs.length && diagnoses.length) {
    recs.push(
      "Seu cenário atual é favorável nas disciplinas avaliadas. Mantenha a constância nas entregas e acompanhe as próximas datas no calendário abaixo."
    );
  }

  return recs.slice(0, 3);
}
