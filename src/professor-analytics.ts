import * as XLSX from "xlsx";
import {
  diagnoseDiscipline,
  type AcademicActivity,
  type DisciplineDiagnosis,
} from "./academic-engine";

export interface StudentRecord {
  alunoId: string;
  nome: string;
  turma: string;
  semestre: string;
  disciplinaCodigo: string;
  disciplinaNome: string;
  professor: string;
  avaliacoes: AcademicActivity[];
  horasPrevistas: number | null;
  horasMinistradas: number | null;
  horasAusentes: number | null;
  frequenciaMinima: number;
  frequenciaAtual: number | null;
  diagnostico: DisciplineDiagnosis;
  rasAtencao: string[];
  quadrante: "alto_freq_ok" | "baixo_freq_ok" | "alto_freq_baixa" | "baixo_freq_baixa" | "sem_dados";
}

export interface RaSummary {
  ra: string;
  media: number | null;
  pctAtingiu: number;
  abaixoCriterio: number;
  avaliados: number;
}

export interface EvalAnalysisRow {
  titulo: string;
  data: string | null;
  ra: string;
  pesoPct: number;
  media: number | null;
  mediana: number | null;
  menor: number | null;
  maior: number | null;
  pctAbaixo: number;
  avaliados: number;
}

export interface PeriodAnalytics {
  semestre: string;
  concluido: boolean;
  totalAlunos: number;
  turmas: string[];
  disciplina: string;
  codigo: string;
  professor: string;
  kpis: {
    alunosUnicos: number;
    turmasCount: number;
    favoravelCount: number;
    favoravelPct: number;
    semDadosCount: number;
    riscoCount: number;
    riscoPct: number;
    criticoCount: number;
    freqAbaixoCount: number;
    freqProximoLimiteCount: number;
    freqCriticaCount: number;
    freqAtencaoTotal: number;
  };
  desempenhoPorRA: RaSummary[];
  distribuicaoNotas: Array<{ faixa: string; count: number }>;
  distribuicaoFrequencia: Array<{ faixa: string; count: number; pct: number }>;
  evolucaoAvaliacoes: EvalAnalysisRow[];
  dispersao: Array<{
    alunoId: string;
    nome: string;
    turma: string;
    freq: number;
    nota: number;
    quadrante: StudentRecord["quadrante"];
  }>;
  alunos: StudentRecord[];
}

export interface ProfessorDataset {
  professora: {
    nome: string;
    instituicao: string;
    disciplina: string;
    codigo: string;
  };
  semestresDisponiveis: string[];
  turmasDisponiveis: string[];
  rasDisponiveis: string[];
  atualizadoEm: string;
  registros: StudentRecord[];
}

function round1(val: number): number {
  return Math.round(val * 10) / 10;
}

function normKey(s: string): string {
  return String(s || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function toNum(v: unknown): number | null {
  if (v == null || v === "") return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  const cleaned = String(v).replace(",", ".").replace("%", "").trim();
  if (!cleaned) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

function readSheetRecords(buffer: Buffer, preferredSheetPattern: RegExp): Record<string, string>[] {
  const wb = XLSX.read(buffer, { type: "buffer" });
  if (!wb.SheetNames.length) return [];
  const chosen =
    wb.SheetNames.find((name) => preferredSheetPattern.test(name)) || wb.SheetNames[0];
  const ws = wb.Sheets[chosen];
  if (!ws) return [];
  const raw = XLSX.utils.sheet_to_json<Record<string, unknown>>(ws, { defval: "" });
  return raw.map((row) => {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(row)) {
      out[k.trim().toLowerCase()] = v == null ? "" : String(v).trim();
    }
    return out;
  });
}

function matchesTargetDiscipline(discNome: string, discCod: string, targetDisciplina: string): boolean {
  const kTarget = normKey(targetDisciplina);
  const kNome = normKey(discNome);
  const kCod = normKey(discCod);
  if (!kTarget) return true;
  if (kNome === kTarget || kCod === kTarget) return true;
  if (kTarget.includes("orientada a objetos") && (kCod === "psi159" || kNome.includes("orientada a objetos"))) {
    return true;
  }
  return false;
}

export function buildProfessorDatasetFromWorkbooks(params: {
  notasBuffer: Buffer | null;
  freqBuffer: Buffer | null;
  disciplinaAlvo?: string;
  professoraNome?: string;
}): ProfessorDataset {
  const disciplinaAlvo = params.disciplinaAlvo || "Programação Orientada a Objetos";
  const professoraNome = params.professoraNome || "Marina de Lara";

  const notasRows = params.notasBuffer
    ? readSheetRecords(params.notasBuffer, /consolidado/i)
    : [];
  const freqRows = params.freqBuffer
    ? readSheetRecords(params.freqBuffer, /resumo/i)
    : [];

  type AccStudent = {
    alunoId: string;
    nome: string;
    turma: string;
    semestre: string;
    disciplinaCodigo: string;
    disciplinaNome: string;
    professor: string;
    avaliacoes: AcademicActivity[];
    horasPrevistas: number | null;
    horasMinistradas: number | null;
    horasAusentes: number | null;
    frequenciaMinima: number;
    frequenciaAtual: number | null;
  };

  const map = new Map<string, AccStudent>();

  const ensureStudent = (r: Record<string, string>): AccStudent => {
    const alunoId = r.aluno_id || normKey(r.aluno_nome || "sem-id");
    const semestre = (r.semestre || "2026/2").trim().replace(".", "/");
    const turma = (r.turma || "Turma U").trim();
    const discCod = (r.disciplina_codigo || "PSI159").trim();
    const key = `${alunoId}|${semestre}|${discCod}|${turma}`;
    let rec = map.get(key);
    if (!rec) {
      rec = {
        alunoId,
        nome: r.aluno_nome || alunoId,
        turma,
        semestre,
        disciplinaCodigo: discCod,
        disciplinaNome: r.disciplina_nome || disciplinaAlvo,
        professor: r.professor || professoraNome,
        avaliacoes: [],
        horasPrevistas: null,
        horasMinistradas: null,
        horasAusentes: null,
        frequenciaMinima: 75,
        frequenciaAtual: null,
      };
      map.set(key, rec);
    }
    return rec;
  };

  for (const r of notasRows) {
    if (!matchesTargetDiscipline(r.disciplina_nome || "", r.disciplina_codigo || "", disciplinaAlvo)) continue;
    const stu = ensureStudent(r);
    const peso = toNum(r.peso_fracao) ?? toNum(r.peso_percentual) ?? toNum(r.peso);
    const nota = toNum(r.nota_0_a_10 ?? r.nota);
    const titulo = r.avaliacao_titulo || r.avaliacao_nome || "Avaliação";
    const ra = r.ra_codigos || (titulo.match(/RA\d+/i)?.[0] ?? "");
    stu.avaliacoes.push({
      nome: titulo,
      tipo: (r.avaliacao_tipo || "avaliacao").toLowerCase(),
      peso,
      data: r.data_avaliacao || r.data || null,
      nota,
      ra,
    });
  }

  for (const r of freqRows) {
    if (!matchesTargetDiscipline(r.disciplina_nome || "", r.disciplina_codigo || "", disciplinaAlvo)) continue;
    const stu = ensureStudent(r);
    const chTotal = toNum(r.carga_horaria_total_ha);
    const hMin = toNum(r.horas_ministradas_ha);
    const hAus = toNum(r.horas_ausentes_ha);
    const freqMin = toNum(r.frequencia_minima_pct) ?? 75;
    const freqPct = toNum(r.frequencia_atual_pct);

    if (chTotal != null) stu.horasPrevistas = chTotal;
    stu.frequenciaMinima = freqMin;

    if (hMin != null || freqPct != null) {
      // Formato Resumo_Frequencia
      if (hMin != null) stu.horasMinistradas = hMin;
      if (hAus != null) stu.horasAusentes = hAus;
      if (freqPct != null) stu.frequenciaAtual = freqPct;
    } else {
      // Formato aula a aula
      const ha = toNum(r.horas_aula) ?? 0;
      const aus = toNum(r.horas_ausentes) ?? (r.presenca?.toUpperCase() === "F" ? ha : 0);
      stu.horasMinistradas = (stu.horasMinistradas ?? 0) + ha;
      stu.horasAusentes = (stu.horasAusentes ?? 0) + aus;
    }
  }

  const registros: StudentRecord[] = [];
  const semestresSet = new Set<string>();
  const turmasSet = new Set<string>();
  const rasSet = new Set<string>();

  for (const stu of map.values()) {
    semestresSet.add(stu.semestre);
    turmasSet.add(stu.turma);
    const diagnostico = diagnoseDiscipline({
      nome: stu.disciplinaNome,
      codigo: stu.disciplinaCodigo,
      professor: stu.professor,
      turma: stu.turma,
      mediaParaAprovacao: 7.0,
      frequenciaAtual: stu.frequenciaAtual,
      frequenciaMinima: stu.frequenciaMinima,
      horasPrevistas: stu.horasPrevistas,
      horasMinistradas: stu.horasMinistradas,
      horasAusentes: stu.horasAusentes,
      avaliacoes: stu.avaliacoes,
    });

    const rasAtencao: string[] = [];
    for (const ev of stu.avaliacoes) {
      if (ev.ra) {
        for (const token of ev.ra.split(/[;,/\s]+/).filter(Boolean)) {
          rasSet.add(token.toUpperCase());
          if (ev.nota != null && ev.nota < 7 && !rasAtencao.includes(token.toUpperCase())) {
            rasAtencao.push(token.toUpperCase());
          }
        }
      }
    }

    const notaRef = diagnostico.notas.notaAtual;
    const freqRef = diagnostico.frequencia.frequenciaAtual;
    let quadrante: StudentRecord["quadrante"] = "sem_dados";
    if (notaRef != null && freqRef != null) {
      if (notaRef >= 7 && freqRef >= stu.frequenciaMinima) quadrante = "alto_freq_ok";
      else if (notaRef < 7 && freqRef >= stu.frequenciaMinima) quadrante = "baixo_freq_ok";
      else if (notaRef >= 7 && freqRef < stu.frequenciaMinima) quadrante = "alto_freq_baixa";
      else quadrante = "baixo_freq_baixa";
    }

    registros.push({
      ...stu,
      frequenciaAtual: diagnostico.frequencia.frequenciaAtual,
      diagnostico,
      rasAtencao,
      quadrante,
    });
  }

  registros.sort((a, b) => {
    if (a.diagnostico.prioridade !== b.diagnostico.prioridade) {
      return a.diagnostico.prioridade - b.diagnostico.prioridade;
    }
    return (a.diagnostico.notas.notaAtual ?? 10) - (b.diagnostico.notas.notaAtual ?? 10);
  });

  const sample = registros[0];
  return {
    professora: {
      nome: professoraNome,
      instituicao: "PUCPR",
      disciplina: sample?.disciplinaNome || disciplinaAlvo,
      codigo: sample?.disciplinaCodigo || "PSI159",
    },
    semestresDisponiveis: Array.from(semestresSet).sort(),
    turmasDisponiveis: Array.from(turmasSet).sort(),
    rasDisponiveis: Array.from(rasSet).sort(),
    atualizadoEm: new Date().toISOString(),
    registros,
  };
}

function calcMedian(nums: number[]): number | null {
  if (!nums.length) return null;
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const med = sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
  return round1(med);
}

export function computePeriodAnalytics(
  registros: StudentRecord[],
  semestre: string,
  turmaFilter = "todas",
  raFilter = "todos"
): PeriodAnalytics {
  const filtered = registros.filter(
    (r) =>
      r.semestre === semestre &&
      (turmaFilter === "todas" || r.turma === turmaFilter) &&
      (raFilter === "todos" || r.avaliacoes.some((ev) => (ev.ra || "").toUpperCase().includes(raFilter)))
  );

  const turmas = Array.from(new Set(filtered.map((r) => r.turma))).sort();
  const concluido =
    filtered.length > 0 &&
    filtered.every((r) => r.diagnostico.notas.avaliacoesRestantesComPeso === 0);

  let favoravelCount = 0;
  let semDadosCount = 0;
  let riscoCount = 0;
  let criticoCount = 0;
  let freqAbaixoCount = 0;
  let freqProximoLimiteCount = 0;
  let freqCriticaCount = 0;
  let freqAtencaoTotal = 0;

  for (const r of filtered) {
    const { notas, frequencia } = r.diagnostico;
    const freqCrit = ["critica_inalcancavel", "limite_atingido"].includes(frequencia.status);
    const freqAbaixo = frequencia.status === "abaixo_recuperavel" || freqCrit;
    const freqProx = ["atencao_limite", "alerta_limite"].includes(frequencia.status);

    if (freqCrit) freqCriticaCount++;
    if (freqAbaixo) freqAbaixoCount++;
    if (freqProx) freqProximoLimiteCount++;
    if (freqAbaixo || freqProx) freqAtencaoTotal++;

    if (notas.statusNota === "insuficiente") {
      semDadosCount++;
    } else if (notas.statusNota === "impossivel") {
      riscoCount++;
      criticoCount++;
    } else if (notas.statusNota === "risco") {
      riscoCount++;
    } else if (
      (notas.statusNota === "favoravel" || notas.statusNota === "aprovado" || notas.statusNota === "atencao") &&
      !freqCrit
    ) {
      favoravelCount++;
    }
  }

  const analisaveis = Math.max(0, filtered.length - semDadosCount);
  const favoravelPct = analisaveis > 0 ? round1((favoravelCount / analisaveis) * 100) : 0;
  const riscoPct = analisaveis > 0 ? round1((riscoCount / analisaveis) * 100) : 0;

  // Desempenho por RA
  const raMap = new Map<string, number[]>();
  for (const r of filtered) {
    for (const ev of r.avaliacoes) {
      if (ev.nota == null || !ev.ra) continue;
      for (const ra of ev.ra.split(/[;,/\s]+/).filter(Boolean)) {
        const key = ra.toUpperCase();
        if (!raMap.has(key)) raMap.set(key, []);
        raMap.get(key)!.push(ev.nota);
      }
    }
  }
  const desempenhoPorRA: RaSummary[] = Array.from(raMap.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([ra, notas]) => {
      const media = notas.length ? round1(notas.reduce((s, n) => s + n, 0) / notas.length) : null;
      const atingiu = notas.filter((n) => n >= 7).length;
      return {
        ra,
        media,
        pctAtingiu: notas.length ? round1((atingiu / notas.length) * 100) : 0,
        abaixoCriterio: notas.length - atingiu,
        avaliados: notas.length,
      };
    });

  // Distribuição de notas (5 faixas)
  const gradeBuckets = [
    { faixa: "0 a <4", min: 0, max: 4, count: 0 },
    { faixa: "4 a <6", min: 4, max: 6, count: 0 },
    { faixa: "6 a <7", min: 6, max: 7, count: 0 },
    { faixa: "7 a <9", min: 7, max: 9, count: 0 },
    { faixa: "9 a 10", min: 9, max: 10.01, count: 0 },
  ];
  for (const r of filtered) {
    const n = r.diagnostico.notas.notaAtual;
    if (n == null) continue;
    const b = gradeBuckets.find((bk) => n >= bk.min && n < bk.max);
    if (b) b.count++;
  }

  // Distribuição de frequência (4 faixas)
  const freqBuckets = [
    { faixa: "< 75%", min: 0, max: 75, count: 0 },
    { faixa: "75% a <80%", min: 75, max: 80, count: 0 },
    { faixa: "80% a <90%", min: 80, max: 90, count: 0 },
    { faixa: "90% a 100%", min: 90, max: 100.01, count: 0 },
  ];
  let freqValid = 0;
  for (const r of filtered) {
    const f = r.diagnostico.frequencia.frequenciaAtual;
    if (f == null) continue;
    freqValid++;
    const b = freqBuckets.find((bk) => f >= bk.min && f < bk.max);
    if (b) b.count++;
  }

  // Análise por avaliação (evolução + tabela de dificuldade)
  const evalMap = new Map<
    string,
    { titulo: string; data: string | null; ra: string; pesoPct: number; notas: number[] }
  >();
  for (const r of filtered) {
    for (const ev of r.avaliacoes) {
      const key = `${ev.data || ""}|${ev.nome}`;
      if (!evalMap.has(key)) {
        const w = ev.peso ?? 0;
        evalMap.set(key, {
          titulo: ev.nome,
          data: ev.data,
          ra: ev.ra || "—",
          pesoPct: Math.round(w <= 1 ? w * 100 : w),
          notas: [],
        });
      }
      if (ev.nota != null) evalMap.get(key)!.notas.push(ev.nota);
    }
  }
  const evolucaoAvaliacoes: EvalAnalysisRow[] = Array.from(evalMap.values())
    .sort((a, b) => (a.data || "9999").localeCompare(b.data || "9999"))
    .map((e) => {
      const avaliados = e.notas.length;
      const media = avaliados ? round1(e.notas.reduce((s, n) => s + n, 0) / avaliados) : null;
      const abaixo = e.notas.filter((n) => n < 7).length;
      return {
        titulo: e.titulo,
        data: e.data,
        ra: e.ra,
        pesoPct: e.pesoPct,
        media,
        mediana: calcMedian(e.notas),
        menor: avaliados ? round1(Math.min(...e.notas)) : null,
        maior: avaliados ? round1(Math.max(...e.notas)) : null,
        pctAbaixo: avaliados ? round1((abaixo / avaliados) * 100) : 0,
        avaliados,
      };
    });

  const dispersao = filtered
    .filter((r) => r.diagnostico.notas.notaAtual != null && r.diagnostico.frequencia.frequenciaAtual != null)
    .map((r) => ({
      alunoId: r.alunoId,
      nome: r.nome,
      turma: r.turma,
      freq: r.diagnostico.frequencia.frequenciaAtual!,
      nota: r.diagnostico.notas.notaAtual!,
      quadrante: r.quadrante,
    }));

  const sample = filtered[0];
  return {
    semestre,
    concluido,
    totalAlunos: filtered.length,
    turmas,
    disciplina: sample?.disciplinaNome || "Programação Orientada a Objetos",
    codigo: sample?.disciplinaCodigo || "PSI159",
    professor: sample?.professor || "Marina de Lara",
    kpis: {
      alunosUnicos: filtered.length,
      turmasCount: turmas.length,
      favoravelCount,
      favoravelPct,
      semDadosCount,
      riscoCount,
      riscoPct,
      criticoCount,
      freqAbaixoCount,
      freqProximoLimiteCount,
      freqCriticaCount,
      freqAtencaoTotal,
    },
    desempenhoPorRA,
    distribuicaoNotas: gradeBuckets.map(({ faixa, count }) => ({ faixa, count })),
    distribuicaoFrequencia: freqBuckets.map(({ faixa, count }) => ({
      faixa,
      count,
      pct: freqValid ? round1((count / freqValid) * 100) : 0,
    })),
    evolucaoAvaliacoes,
    dispersao,
    alunos: filtered,
  };
}

export function buildAnonymizedSummaryForGemini(
  analyticsAtual: PeriodAnalytics,
  analyticsAnterior?: PeriodAnalytics | null
): Record<string, unknown> {
  return {
    disciplina: analyticsAtual.disciplina,
    semestre: analyticsAtual.semestre,
    semestreConcluido: analyticsAtual.concluido,
    totalAlunos: analyticsAtual.totalAlunos,
    turmas: analyticsAtual.turmas,
    kpis: analyticsAtual.kpis,
    desempenhoPorRA: analyticsAtual.desempenhoPorRA,
    distribuicaoNotas: analyticsAtual.distribuicaoNotas,
    distribuicaoFrequencia: analyticsAtual.distribuicaoFrequencia,
    avaliacoesResumo: analyticsAtual.evolucaoAvaliacoes.map((e) => ({
      titulo: e.titulo,
      ra: e.ra,
      media: e.media,
      mediana: e.mediana,
      pctAbaixoDe7: e.pctAbaixo,
      avaliados: e.avaliados,
    })),
    quadrantes: {
      bomDesempenhoFreqOk: analyticsAtual.dispersao.filter((p) => p.quadrante === "alto_freq_ok").length,
      baixoDesempenhoFreqOk: analyticsAtual.dispersao.filter((p) => p.quadrante === "baixo_freq_ok").length,
      bomDesempenhoFreqInsuficiente: analyticsAtual.dispersao.filter((p) => p.quadrante === "alto_freq_baixa").length,
      baixoDesempenhoFreqInsuficiente: analyticsAtual.dispersao.filter((p) => p.quadrante === "baixo_freq_baixa").length,
    },
    comparativoSemestreAnterior: analyticsAnterior
      ? {
          semestre: analyticsAnterior.semestre,
          concluido: analyticsAnterior.concluido,
          totalAlunos: analyticsAnterior.totalAlunos,
          favoravelPct: analyticsAnterior.kpis.favoravelPct,
          riscoPct: analyticsAnterior.kpis.riscoPct,
          desempenhoPorRA: analyticsAnterior.desempenhoPorRA,
        }
      : null,
  };
}

export function buildDeterministicPedagogicalRecommendations(
  atual: PeriodAnalytics,
  anterior?: PeriodAnalytics | null
): Array<{ titulo: string; acao: string; prioridade: "alta" | "media" | "baixa" }> {
  const recs: Array<{ titulo: string; acao: string; prioridade: "alta" | "media" | "baixa" }> = [];

  const worstRA = [...atual.desempenhoPorRA]
    .filter((r) => r.avaliados > 0)
    .sort((a, b) => a.pctAtingiu - b.pctAtingiu)[0];
  if (worstRA && worstRA.abaixoCriterio > 0) {
    recs.push({
      titulo: `Maior dificuldade concentrada no ${worstRA.ra}`,
      acao: `${worstRA.abaixoCriterio} de ${worstRA.avaliados} registros no ${worstRA.ra} ficaram abaixo de 7,0 (média ${worstRA.media?.toFixed(1).replace(".", ",")}). Considere uma atividade de revisão direcionada aos conceitos desse RA.`,
      prioridade: "alta",
    });
  }

  if (atual.kpis.riscoCount > 0) {
    recs.push({
      titulo: `${atual.kpis.riscoCount} alunos em risco por desempenho (${atual.kpis.riscoPct.toFixed(1).replace(".", ",")}%)`,
      acao: `Priorize o acompanhamento individual dos alunos listados no filtro "Em risco por desempenho"${atual.kpis.criticoCount > 0 ? `, especialmente os ${atual.kpis.criticoCount} em situação crítica` : ""}.`,
      prioridade: "alta",
    });
  }

  const goodGradeLowFreq = atual.dispersao.filter((p) => p.quadrante === "alto_freq_baixa").length;
  if (goodGradeLowFreq > 0) {
    recs.push({
      titulo: "Desempenho satisfatório com risco de frequência",
      acao: `${goodGradeLowFreq} ${goodGradeLowFreq === 1 ? "aluno apresenta" : "alunos apresentam"} nota acima de 7,0 mas frequência abaixo de 75%. Uma abordagem preventiva pode evitar reprovação por faltas.`,
      prioridade: "media",
    });
  } else if (atual.kpis.freqAtencaoTotal > 0) {
    recs.push({
      titulo: `${atual.kpis.freqAtencaoTotal} alunos com atenção na frequência`,
      acao: `${atual.kpis.freqAbaixoCount} abaixo de 75% e ${atual.kpis.freqProximoLimiteCount} próximos ao limite de faltas. Monitore a presença nas próximas aulas.`,
      prioridade: "media",
    });
  }

  if (anterior && anterior.desempenhoPorRA.length && atual.desempenhoPorRA.length) {
    const ra1Prev = anterior.desempenhoPorRA.find((r) => r.ra === "RA1");
    const ra1Curr = atual.desempenhoPorRA.find((r) => r.ra === "RA1");
    if (ra1Prev && ra1Curr) {
      const diffPP = round1(ra1Curr.pctAtingiu - ra1Prev.pctAtingiu);
      recs.push({
        titulo: `Comparativo RA1 (${anterior.semestre} × ${atual.semestre})`,
        acao: `O percentual de alunos que atingiram 7,0 no RA1 variou ${diffPP >= 0 ? "+" : ""}${diffPP.toFixed(1).replace(".", ",")} p.p. (${ra1Prev.pctAtingiu.toFixed(1).replace(".", ",")}% em ${anterior.semestre} para ${ra1Curr.pctAtingiu.toFixed(1).replace(".", ",")}% em ${atual.semestre}).`,
        prioridade: diffPP < 0 ? "media" : "baixa",
      });
    }
  }

  if (!recs.length) {
    recs.push({
      titulo: "Turma acompanhando o planejamento",
      acao: "Os indicadores coletivos de Programação Orientada a Objetos estão estáveis. Continue monitorando as próximas avaliações.",
      prioridade: "baixa",
    });
  }

  return recs.slice(0, 4);
}
