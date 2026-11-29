import "dotenv/config";
import express from "express";
import { ThinkingLevel } from "@google/genai";
import path from "node:path";
import * as XLSX from "xlsx";
import { gerarTexto, projeto, rotulos } from "./ia";
import {
  buildDeterministicRecommendations,
  diagnoseDiscipline,
  type AcademicDisciplineInput,
} from "./academic-engine";
import {
  baixarMidiaGithub,
  buildStudyPlanDeterministic,
  extrairConteudoRevisaoComGemini,
  getRevisoesConfig,
  listarRevisoesGithub,
  listarRevisoesSimuladas,
  loadSimulatedExtraction,
  readCachedExtraction,
  SUPPORTED_MEDIA_MIMES,
  writeCachedExtraction,
} from "./revisoes";
import {
  buildRevisoesFromSnapshots,
  computeSnapshotDiff,
  loadSyncState,
  saveSyncState,
  type RemoteFileDescriptor,
  type SyncChangeEvent,
  type SyncFileSnapshot,
  type SyncState,
} from "./sync-service";
import {
  buildAnonymizedSummaryForGemini,
  buildDeterministicPedagogicalRecommendations,
  buildProfessorDatasetFromWorkbooks,
  computePeriodAnalytics,
  type ProfessorDataset,
} from "./professor-analytics";

const app = express();
const publicDir = path.resolve(__dirname, "../public");

const MAX_GITHUB_PDFS = 10;
const MAX_GITHUB_DATA_FILES = 6;
const MAX_PDF_BYTES = 10 * 1024 * 1024;
const GITHUB_HEADERS = {
  "User-Agent": "gestao-academica-pucpr",
  Accept: "application/vnd.github+json",
};

const IGNORED_JSON_NAMES = new Set([
  "package.json",
  "package-lock.json",
  "tsconfig.json",
  "jsconfig.json",
  ".eslintrc.json",
  "vercel.json",
  "components.json",
  "manifest.json",
]);

const DATA_FILE_HINT_RE = /(nota|freq|falta|presen|boletim|academ|desempenho|grade|plano|disciplin|aluno|hist)/i;

const PT_MONTHS: Record<string, number> = {
  jan: 1, janeiro: 1,
  fev: 2, fevereiro: 2,
  mar: 3, marco: 3, "março": 3,
  abr: 4, abril: 4,
  mai: 5, maio: 5,
  jun: 6, junho: 6,
  jul: 7, julho: 7,
  ago: 8, agosto: 8,
  set: 9, setembro: 9,
  out: 10, outubro: 10,
  nov: 11, novembro: 11,
  dez: 12, dezembro: 12,
};

app.use(express.json({ limit: "1mb" }));
app.use(express.static(publicDir));

function buildInstrucoes(dataAtual: string): string {
  return `Você é o motor de análise acadêmica do painel PUCPR. Leia o documento anexado de ponta a ponta (incluindo tabela de avaliações, cronograma de aulas/encontros, entregas formativas, TDEs, laboratórios, oficinas, seminários, projetos, revisões, recuperação, notas e frequência/faltas se existirem) e extraia TODAS as datas, notas e dados de frequência presentes. Considere a data atual ${dataAtual}, mas NÃO filtre nem omita datas passadas — inclua todos os meses do semestre (ex.: fevereiro a junho ou agosto a dezembro). Retorne SOMENTE JSON válido com esta estrutura: {"disciplina": string, "anoLetivo": number|null, "mediaParaAprovacao": number|null, "mediaAtual": number|null, "frequenciaAtual": number|null, "frequenciaMinima": number|null, "horasPrevistas": number|null, "horasMinistradas": number|null, "horasAusentes": number|null, "avaliacoes": [{"nome": string, "tipo": "avaliacao"|"atividade"|"aula"|"recuperacao", "peso": number|null, "data": "YYYY-MM-DD"|null, "datas": string[], "nota": number|null}], "projecao": {"status": "positiva"|"atencao"|"critica"|"neutra", "mensagem": string, "notaMinimaProxima": number|null}, "alertas": string[]}. Regras obrigatórias: 1) Inclua TODAS as atividades e eventos com data, mesmo os que NÃO valem nota (use "tipo": "atividade" ou "aula" e "peso": null). 2) Se uma linha do cronograma tiver mais de uma data, liste todas em "datas" no formato "YYYY-MM-DD". 3) Formate TODAS as datas obrigatoriamente em "YYYY-MM-DD" (ex.: "2026-08-18"); quando o plano mostrar só DD/MM (ex.: 18/08), complete com o ano letivo do plano. 4) Inclua também datas de recuperação / exame final. 5) Extraia notas e frequência/faltas somente se estiverem no documento; não invente valores ausentes (use null).`;
}

function parseGeminiJson(texto: string): Record<string, unknown> {
  const limpo = texto.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  return JSON.parse(limpo) as Record<string, unknown>;
}

function asString(value: unknown, fallback = ""): string {
  if (value == null) return fallback;
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed && !/^\[object\s+[^\]]+\]$/i.test(trimmed) ? trimmed : fallback;
  }
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    for (const key of ["nome", "titulo", "name", "label", "descricao", "disciplina", "codigo"]) {
      const candidate = asString(obj[key], "");
      if (candidate) return candidate;
    }
  }
  return fallback;
}

export function normalizeDisciplineKey(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\b20\d{2}(?:[/-]\d{1,2})?\b/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function normalizeSourceKey(fonte: string): string {
  const base = fonte.split("/").pop() ?? fonte;
  return base
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

function asNumberOrNull(value: unknown): number | null {
  if (value == null) return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") {
    const cleaned = value.replace(",", ".").replace("%", "").trim();
    if (!cleaned) return null;
    const num = Number(cleaned);
    return Number.isFinite(num) ? num : null;
  }
  return null;
}

function buildIso(year: number, month: number, day: number): string | null {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
  if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const check = new Date(year, month - 1, day);
  if (check.getFullYear() !== year || check.getMonth() !== month - 1 || check.getDate() !== day) return null;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function extractAllIsoDates(text: string, fallbackYear: number): string[] {
  if (!text) return [];
  const found = new Set<string>();
  let remaining = text;

  remaining = remaining.replace(/\b(\d{4})[-/](\d{1,2})[-/](\d{1,2})\b/g, (_m, y, mo, d) => {
    const iso = buildIso(Number(y), Number(mo), Number(d));
    if (iso) found.add(iso);
    return " ";
  });

  remaining = remaining.replace(/\b(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})\b/g, (_m, d, mo, y) => {
    const fullYear = y.length === 2 ? Number(`20${y}`) : Number(y);
    const iso = buildIso(fullYear, Number(mo), Number(d));
    if (iso) found.add(iso);
    return " ";
  });

  remaining = remaining.replace(
    /\b(\d{1,2})\s*(?:de\s+|\/|-)?\s*([A-Za-zçÇ]+)\.?(?:\s*(?:de\s+|\/|-)\s*(\d{4}))?\b/g,
    (match, d, monthName, y) => {
      const m = PT_MONTHS[monthName.toLowerCase()];
      if (!m) return match;
      const iso = buildIso(y ? Number(y) : fallbackYear, m, Number(d));
      if (iso) {
        found.add(iso);
        return " ";
      }
      return match;
    }
  );

  remaining.replace(/\b(\d{1,2})\/(\d{1,2})\b/g, (_m, d, mo) => {
    const iso = buildIso(fallbackYear, Number(mo), Number(d));
    if (iso) found.add(iso);
    return " ";
  });

  return Array.from(found).sort();
}

export interface NormalizedActivity {
  nome: string;
  tipo: string;
  peso: number | null;
  data: string | null;
  nota: number | null;
  ra?: string;
}

export interface NormalizedAnalise {
  disciplina: string;
  codigo?: string;
  professor?: string;
  turma?: string;
  anoLetivo: number;
  corBanner?: string;
  planoOrigem?: string;
  mediaParaAprovacao: number | null;
  mediaAtual: number | null;
  frequenciaAtual: number | null;
  frequenciaMinima: number | null;
  horasPrevistas: number | null;
  horasMinistradas: number | null;
  horasAusentes: number | null;
  avaliacoes: NormalizedActivity[];
  alertas?: string[];
  [key: string]: unknown;
}

function parseCsvRows(csvText: string): Record<string, string>[] {
  const text = csvText.replace(/^\uFEFF/, "").trim();
  if (!text) return [];
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field.trim());
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field.trim());
      if (row.some((cell) => cell !== "")) rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }
  if (field.length || row.length) {
    row.push(field.trim());
    if (row.some((cell) => cell !== "")) rows.push(row);
  }
  if (rows.length < 2) return [];

  const headers = rows[0].map((h) => h.trim().toLowerCase());
  return rows.slice(1).map((cols) => {
    const rec: Record<string, string> = {};
    headers.forEach((h, idx) => {
      rec[h] = (cols[idx] ?? "").trim();
    });
    return rec;
  });
}

export function extractPlansFromRecords(
  allRows: Record<string, string>[],
  fonte: string,
  preferredStudent = "Isaque"
): Array<{ fonte: string; analise: NormalizedAnalise }> {
  if (!allRows.length) return [];

  const hasStudentCol = "aluno_nome" in allRows[0] || "aluno_id" in allRows[0];
  let rows = allRows;
  if (hasStudentCol) {
    const targetKey = normalizeDisciplineKey(preferredStudent);
    const matched = allRows.filter((r) => {
      const rKey = normalizeDisciplineKey(r.aluno_nome || "");
      const rId = (r.aluno_id || "").toLowerCase();
      return (
        rKey === targetKey ||
        rKey.startsWith(`${targetKey} `) ||
        targetKey.startsWith(`${rKey} `) ||
        rId === "aluno-demo-01" ||
        rId === "aluno-001"
      );
    });
    if (matched.length) {
      rows = matched;
    } else {
      const firstId = allRows[0].aluno_id || allRows[0].aluno_nome;
      rows = allRows.filter((r) => (r.aluno_id || r.aluno_nome) === firstId);
    }
  }

  // If multiple semesters are present (e.g. 2026/1 and 2026/2), use the most recent semester for active metrics
  const semesters = Array.from(new Set(rows.map((r) => (r.semestre || "").trim()).filter(Boolean))).sort();
  if (semesters.length > 1) {
    const latestSemester = semesters[semesters.length - 1];
    rows = rows.filter((r) => (r.semestre || "").trim() === latestSemester);
  }

  const first = rows[0];
  if (!first) return [];
  const isNotas = "avaliacao_titulo" in first || "nota_0_a_10" in first || "nota" in first;
  const isFreqResumo = "frequencia_atual_pct" in first || "horas_ministradas_ha" in first;
  const isFreq =
    isFreqResumo ||
    "presenca" in first ||
    "horas_ausentes" in first ||
    "horas_aula" in first ||
    "frequencia_minima_pct" in first;
  if (!isNotas && !isFreq) return [];

  const grouped = new Map<string, Record<string, string>[]>();
  for (const r of rows) {
    const discName = r.disciplina_nome || r.disciplina || "Disciplina";
    const key = normalizeDisciplineKey(discName);
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key)!.push(r);
  }

  const results: Array<{ fonte: string; analise: NormalizedAnalise }> = [];
  for (const [, group] of grouped) {
    const sample = group[0];
    const disciplina = sample.disciplina_nome || sample.disciplina || "Disciplina";
    const codigo = sample.disciplina_codigo || undefined;
    const professor = sample.professor || undefined;
    const turma = sample.turma || undefined;
    const planoOrigem = sample.plano_ensino_origem || undefined;
    const fallbackYear = inferFallbackYear({ anoLetivo: (sample.semestre || "").match(/20\d{2}/)?.[0] }, fonte);

    if (isNotas) {
      const avaliacoes: NormalizedActivity[] = group.map((r) => {
        const nome = r.avaliacao_titulo || r.avaliacao_nome || "Avaliação";
        const peso = asNumberOrNull(r.peso_fracao) ?? asNumberOrNull(r.peso_percentual) ?? asNumberOrNull(r.peso);
        const nota = asNumberOrNull(r.nota_0_a_10 ?? r.nota);
        const data = extractAllIsoDates(r.data_avaliacao || r.data || "", fallbackYear)[0] ?? null;
        const tipo = (r.avaliacao_tipo || "avaliacao").toLowerCase();
        const ra = r.ra_codigos || undefined;
        return { nome, tipo, peso, data, nota, ra };
      });
      const meta = asNumberOrNull(sample.meta_aprovacao) ?? 7;
      const mediaAtual = computeWeightedAverage(avaliacoes);
      results.push({
        fonte: planoOrigem || fonte,
        analise: {
          disciplina,
          codigo,
          professor,
          turma,
          anoLetivo: fallbackYear,
          planoOrigem,
          mediaParaAprovacao: meta,
          mediaAtual,
          frequenciaAtual: null,
          frequenciaMinima: 75,
          horasPrevistas: null,
          horasMinistradas: null,
          horasAusentes: null,
          avaliacoes,
        },
      });
    } else if (isFreqResumo) {
      const horasPrevistas = asNumberOrNull(sample.carga_horaria_total_ha);
      const horasMinistradas = asNumberOrNull(sample.horas_ministradas_ha);
      const horasAusentes = asNumberOrNull(sample.horas_ausentes_ha);
      const frequenciaMinima = asNumberOrNull(sample.frequencia_minima_pct) ?? 75;
      const frequenciaAtual = computeAttendancePercent(
        asNumberOrNull(sample.frequencia_atual_pct),
        horasMinistradas,
        horasAusentes
      );
      results.push({
        fonte: planoOrigem || fonte,
        analise: {
          disciplina,
          codigo,
          professor,
          turma,
          anoLetivo: fallbackYear,
          planoOrigem,
          mediaParaAprovacao: 7,
          mediaAtual: null,
          frequenciaAtual,
          frequenciaMinima,
          horasPrevistas,
          horasMinistradas,
          horasAusentes,
          avaliacoes: [],
        },
      });
    } else if (isFreq) {
      const horasPrevistas = asNumberOrNull(sample.carga_horaria_total_ha);
      const frequenciaMinima = asNumberOrNull(sample.frequencia_minima_pct) ?? 75;
      let horasMinistradas = 0;
      let horasAusentes = 0;
      for (const r of group) {
        const hAula = asNumberOrNull(r.horas_aula) ?? 0;
        const hAus = asNumberOrNull(r.horas_ausentes) ?? (r.presenca?.toUpperCase() === "F" ? hAula : 0);
        horasMinistradas += hAula;
        horasAusentes += hAus;
      }
      const frequenciaAtual = computeAttendancePercent(null, horasMinistradas, horasAusentes);
      results.push({
        fonte: planoOrigem || fonte,
        analise: {
          disciplina,
          codigo,
          professor,
          turma,
          anoLetivo: fallbackYear,
          planoOrigem,
          mediaParaAprovacao: 7,
          mediaAtual: null,
          frequenciaAtual,
          frequenciaMinima,
          horasPrevistas,
          horasMinistradas,
          horasAusentes,
          avaliacoes: [],
        },
      });
    }
  }

  return results;
}

export function extractPlansFromCsv(
  csvText: string,
  fonte: string,
  preferredStudent = "Isaque"
): Array<{ fonte: string; analise: NormalizedAnalise }> {
  return extractPlansFromRecords(parseCsvRows(csvText), fonte, preferredStudent);
}

export function extractPlansFromXlsx(
  buffer: Buffer,
  fonte: string,
  preferredStudent = "Isaque"
): Array<{ fonte: string; analise: NormalizedAnalise }> {
  const wb = XLSX.read(buffer, { type: "buffer" });
  if (!wb.SheetNames.length) return [];

  // Prefer summary/consolidated sheets when present to avoid duplicate rows across sheets
  const preferredOrder = [
    ...wb.SheetNames.filter((n) => /resumo|consolidado/i.test(n)),
    ...wb.SheetNames.filter((n) => !/resumo|consolidado/i.test(n)),
  ];

  const allRecords: Record<string, string>[] = [];
  for (const sheetName of preferredOrder) {
    const ws = wb.Sheets[sheetName];
    if (!ws) continue;
    const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(ws, { defval: "" });
    const normalizedRows = rawRows.map((row) => {
      const rec: Record<string, string> = {};
      for (const [k, v] of Object.entries(row)) {
        rec[k.trim().toLowerCase()] = v == null ? "" : String(v).trim();
      }
      return rec;
    });
    const parsed = extractPlansFromRecords(normalizedRows, fonte, preferredStudent);
    if (parsed.length) return parsed;
    allRecords.push(...normalizedRows);
  }

  return extractPlansFromRecords(allRecords, fonte, preferredStudent);
}

function inferFallbackYear(raw: Record<string, unknown>, fonte: string): number {
  const anoRaw = asNumberOrNull(raw.anoLetivo);
  if (anoRaw && anoRaw >= 2000 && anoRaw <= 2100) return Math.round(anoRaw);
  const fonteYear = fonte.match(/\b(20\d{2})\b/);
  if (fonteYear) return Number(fonteYear[1]);
  return new Date().getFullYear();
}

function computeWeightedAverage(avaliacoes: NormalizedActivity[]): number | null {
  const graded = avaliacoes.filter((ev) => ev.nota != null);
  if (!graded.length) return null;

  let weightedSum = 0;
  let weightTotal = 0;
  for (const ev of graded) {
    if (ev.peso != null && ev.peso > 0) {
      const w = ev.peso > 1 ? ev.peso / 100 : ev.peso;
      weightedSum += ev.nota! * w;
      weightTotal += w;
    }
  }
  if (weightTotal > 0) {
    return Math.round((weightedSum / weightTotal) * 10) / 10;
  }
  const avg = graded.reduce((acc, ev) => acc + ev.nota!, 0) / graded.length;
  return Math.round(avg * 10) / 10;
}

function computeAttendancePercent(
  explicitFreq: number | null,
  horasMinistradas: number | null,
  horasAusentes: number | null
): number | null {
  if (explicitFreq != null) {
    const pct = explicitFreq <= 1 && explicitFreq > 0 ? explicitFreq * 100 : explicitFreq;
    return Math.round(Math.max(0, Math.min(100, pct)) * 10) / 10;
  }
  if (horasMinistradas != null && horasMinistradas > 0 && horasAusentes != null) {
    const pct = ((horasMinistradas - horasAusentes) / horasMinistradas) * 100;
    return Math.round(Math.max(0, Math.min(100, pct)) * 10) / 10;
  }
  return null;
}

function normalizeAnalise(raw: Record<string, unknown>, fonte: string): NormalizedAnalise {
  const fallbackYear = inferFallbackYear(raw, fonte);
  const disciplina = asString(raw.disciplina ?? raw.nome, fonte.replace(/\.(pdf|json|csv|txt|md)$/i, "") || "Disciplina sem nome");

  const rawLists: unknown[] = [];
  for (const key of ["avaliacoes", "atividades", "cronograma", "eventos", "aulasFuturas"]) {
    if (Array.isArray(raw[key])) rawLists.push(...(raw[key] as unknown[]));
  }

  const normalized: NormalizedActivity[] = [];
  const seen = new Set<string>();

  const pushActivity = (item: NormalizedActivity) => {
    const key = `${item.data ?? "sem-data"}|${normalizeDisciplineKey(item.nome)}`;
    if (seen.has(key)) return;
    seen.add(key);
    normalized.push(item);
  };

  for (const entry of rawLists) {
    if (!entry || typeof entry !== "object") continue;
    const obj = entry as Record<string, unknown>;
    const nome = asString(obj.nome ?? obj.titulo ?? obj.atividade ?? obj.descricao, "Atividade");
    const peso = asNumberOrNull(obj.peso);
    const nota = asNumberOrNull(obj.nota);
    const tipo = asString(obj.tipo, peso && peso > 0 ? "avaliacao" : "atividade").toLowerCase();
    const ra = asString(obj.ra, "") || undefined;

    const dates = new Set<string>();
    if (Array.isArray(obj.datas)) {
      for (const d of obj.datas) {
        for (const iso of extractAllIsoDates(asString(d, ""), fallbackYear)) dates.add(iso);
      }
    }
    for (const iso of extractAllIsoDates(asString(obj.data ?? obj.dataISO, ""), fallbackYear)) {
      dates.add(iso);
    }
    if (!dates.size) {
      for (const iso of extractAllIsoDates(nome, fallbackYear)) dates.add(iso);
      for (const iso of extractAllIsoDates(asString(obj.descricao, ""), fallbackYear)) dates.add(iso);
    }

    if (dates.size) {
      for (const iso of Array.from(dates).sort()) {
        pushActivity({ nome, tipo, peso, data: iso, nota, ra });
      }
    } else {
      pushActivity({ nome, tipo, peso, data: null, nota, ra });
    }
  }

  const extraTexts: string[] = [];
  if (Array.isArray(raw.alertas)) {
    for (const a of raw.alertas) extraTexts.push(asString(a, ""));
  }
  const existingDates = new Set(normalized.map((item) => item.data).filter(Boolean));
  for (const text of extraTexts) {
    if (!text) continue;
    const lower = text.toLowerCase();
    if (!/(recupera|exame|prova|entrega|avalia|atividade|semin|apresenta|tde|sprint|projeto)/.test(lower)) {
      continue;
    }
    const dates = extractAllIsoDates(text, fallbackYear);
    for (const iso of dates) {
      if (existingDates.has(iso)) continue;
      const label = lower.includes("recupera")
        ? "Recuperação Estendida"
        : lower.includes("exame")
          ? "Exame Final"
          : text.slice(0, 72);
      pushActivity({
        nome: label,
        tipo: lower.includes("recupera") || lower.includes("exame") ? "recuperacao" : "atividade",
        peso: null,
        data: iso,
        nota: null,
      });
      existingDates.add(iso);
    }
  }

  normalized.sort((a, b) => {
    if (a.data && b.data) return a.data.localeCompare(b.data);
    if (a.data) return -1;
    if (b.data) return 1;
    return a.nome.localeCompare(b.nome);
  });

  // Compute attendance from faltas array if present (e.g. data/academic.json)
  let horasAusentes = asNumberOrNull(raw.horasAusentes);
  if (horasAusentes == null && Array.isArray(raw.faltas)) {
    horasAusentes = (raw.faltas as unknown[]).reduce<number>((sum, item) => {
      if (!item || typeof item !== "object") return sum;
      const h = asNumberOrNull((item as Record<string, unknown>).horasAusentes ?? (item as Record<string, unknown>).horas);
      return sum + (h ?? 0);
    }, 0);
  }

  const horasPrevistas = asNumberOrNull(raw.horasPrevistas);
  const horasMinistradas = asNumberOrNull(raw.horasMinistradas);
  const frequenciaMinima = asNumberOrNull(raw.frequenciaMinima) ?? 75;
  const frequenciaAtual = computeAttendancePercent(
    asNumberOrNull(raw.frequenciaAtual ?? raw.frequencia),
    horasMinistradas,
    horasAusentes
  );
  const mediaParaAprovacao = asNumberOrNull(raw.mediaParaAprovacao ?? raw.metaNota) ?? 7;
  const mediaAtual = asNumberOrNull(raw.mediaAtual ?? raw.media) ?? computeWeightedAverage(normalized);

  return {
    ...raw,
    disciplina,
    anoLetivo: fallbackYear,
    corBanner: asString(raw.corBanner, "") || undefined,
    mediaParaAprovacao,
    mediaAtual,
    frequenciaAtual,
    frequenciaMinima,
    horasPrevistas,
    horasMinistradas,
    horasAusentes,
    avaliacoes: normalized,
  };
}

export function extractPlansFromAcademicJson(
  jsonData: unknown,
  fonte: string
): Array<{ fonte: string; analise: NormalizedAnalise }> {
  if (!jsonData || typeof jsonData !== "object") return [];
  const results: Array<{ fonte: string; analise: NormalizedAnalise }> = [];
  const obj = jsonData as Record<string, unknown>;

  if (Array.isArray(obj.disciplinas)) {
    for (const disc of obj.disciplinas) {
      if (!disc || typeof disc !== "object") continue;
      const d = disc as Record<string, unknown>;
      const analise = normalizeAnalise(d, fonte);
      results.push({ fonte, analise });
    }
    return results;
  }

  if (Array.isArray(jsonData)) {
    for (const item of jsonData) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      if (rec.disciplina || rec.nome) {
        results.push({ fonte, analise: normalizeAnalise(rec, fonte) });
      }
    }
    return results;
  }

  if (obj.analise && typeof obj.analise === "object") {
    results.push({
      fonte,
      analise: normalizeAnalise(obj.analise as Record<string, unknown>, fonte),
    });
    return results;
  }

  if (obj.disciplina || (obj.nome && (obj.avaliacoes || obj.notas || obj.frequenciaAtual != null))) {
    results.push({ fonte, analise: normalizeAnalise(obj, fonte) });
  }

  return results;
}

function mergeAnalises(base: NormalizedAnalise, incoming: NormalizedAnalise): NormalizedAnalise {
  const incomingHasStructuredGrades =
    incoming.avaliacoes.length > 0 &&
    incoming.avaliacoes.every((ev) => ev.peso != null && ev.peso > 0) &&
    incoming.avaliacoes.some((ev) => ev.nota != null || Boolean(ev.ra));

  const baseEvents = incomingHasStructuredGrades
    ? base.avaliacoes.filter((ev) => ev.peso == null || ev.peso <= 0)
    : base.avaliacoes;

  const mergedEvents: NormalizedActivity[] = [...baseEvents];
  const indexByKey = new Map<string, number>();
  mergedEvents.forEach((ev, i) => {
    indexByKey.set(`${ev.data ?? "sem-data"}|${normalizeDisciplineKey(ev.nome)}`, i);
  });

  for (const ev of incoming.avaliacoes) {
    const key = `${ev.data ?? "sem-data"}|${normalizeDisciplineKey(ev.nome)}`;
    if (indexByKey.has(key)) {
      const idx = indexByKey.get(key)!;
      mergedEvents[idx] = {
        ...mergedEvents[idx],
        nota: ev.nota ?? mergedEvents[idx].nota,
        peso: ev.peso ?? mergedEvents[idx].peso,
        data: ev.data ?? mergedEvents[idx].data,
        ra: ev.ra ?? mergedEvents[idx].ra,
      };
    } else {
      indexByKey.set(key, mergedEvents.length);
      mergedEvents.push(ev);
    }
  }

  mergedEvents.sort((a, b) => {
    if (a.data && b.data) return a.data.localeCompare(b.data);
    if (a.data) return -1;
    if (b.data) return 1;
    return a.nome.localeCompare(b.nome);
  });

  const horasMinistradas = incoming.horasMinistradas ?? base.horasMinistradas;
  const horasAusentes = incoming.horasAusentes ?? base.horasAusentes;
  const frequenciaAtual =
    incoming.frequenciaAtual ??
    base.frequenciaAtual ??
    computeAttendancePercent(null, horasMinistradas, horasAusentes);
  const mediaAtual = incoming.mediaAtual ?? base.mediaAtual ?? computeWeightedAverage(mergedEvents);

  return {
    ...base,
    ...incoming,
    disciplina: base.disciplina || incoming.disciplina,
    codigo: incoming.codigo || base.codigo,
    professor: incoming.professor || base.professor,
    turma: incoming.turma || base.turma,
    planoOrigem: incoming.planoOrigem || base.planoOrigem,
    corBanner: incoming.corBanner || base.corBanner,
    mediaParaAprovacao: incoming.mediaParaAprovacao ?? base.mediaParaAprovacao ?? 7,
    mediaAtual,
    frequenciaAtual,
    frequenciaMinima: incoming.frequenciaMinima ?? base.frequenciaMinima ?? 75,
    horasPrevistas: incoming.horasPrevistas ?? base.horasPrevistas,
    horasMinistradas,
    horasAusentes,
    avaliacoes: mergedEvents,
  };
}

async function analisarPdfBuffer(
  buffer: Buffer,
  dataAtual: string,
  fonte: string
): Promise<NormalizedAnalise> {
  const texto = await gerarTexto(
    [
      { inlineData: { data: buffer.toString("base64"), mimeType: "application/pdf" } },
      buildInstrucoes(dataAtual),
    ],
    {
      responseMimeType: "application/json",
      maxOutputTokens: 6144,
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
    }
  );
  const raw = parseGeminiJson(texto);
  return normalizeAnalise(raw, fonte);
}

async function analisarTextoAcademico(
  conteudo: string,
  dataAtual: string,
  fonte: string
): Promise<NormalizedAnalise[]> {
  const instrucoes = `${buildInstrucoes(dataAtual)} Se o arquivo listar mais de uma disciplina (ex.: boletim ou planilha CSV), retorne {"disciplinas": [ ...mesmo formato de disciplina... ]}.`;
  const texto = await gerarTexto([`Arquivo: ${fonte}\n\n${conteudo.slice(0, 30000)}`, instrucoes], {
    responseMimeType: "application/json",
    maxOutputTokens: 6144,
    thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
  });
  const raw = parseGeminiJson(texto);
  return extractPlansFromAcademicJson(raw, fonte).map((p) => p.analise);
}

interface ParsedGithubTarget {
  owner: string;
  repo: string;
  branch?: string;
  subpath?: string;
  isBlob?: boolean;
}

function parseGithubUrl(input: string): ParsedGithubTarget | null {
  const raw = input.trim().replace(/\.git$/i, "").replace(/\/+$/, "");
  if (!raw) return null;

  const shortMatch = raw.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/);
  if (shortMatch) {
    return { owner: shortMatch[1], repo: shortMatch[2] };
  }

  let url: URL;
  try {
    url = new URL(raw.startsWith("http") ? raw : `https://${raw}`);
  } catch {
    return null;
  }

  if (!/^(www\.)?github\.com$/i.test(url.hostname)) return null;
  const parts = url.pathname.split("/").filter(Boolean);
  if (parts.length < 2) return null;

  const owner = parts[0];
  const repo = parts[1].replace(/\.git$/i, "");

  if (parts.length >= 4 && (parts[2] === "tree" || parts[2] === "blob")) {
    return {
      owner,
      repo,
      branch: decodeURIComponent(parts[3]),
      subpath: parts.slice(4).map(decodeURIComponent).join("/"),
      isBlob: parts[2] === "blob",
    };
  }

  return { owner, repo };
}

interface GithubListedFiles {
  branch: string;
  pdfs: string[];
  jsons: string[];
  excels: string[];
  textData: string[];
}

async function listarArquivosGithub(target: ParsedGithubTarget): Promise<GithubListedFiles> {
  let branch = target.branch;
  if (!branch) {
    const repoResp = await fetch(`https://api.github.com/repos/${target.owner}/${target.repo}`, {
      headers: GITHUB_HEADERS,
    });
    if (!repoResp.ok) {
      throw new Error(`Repositório não encontrado ou inacessível no GitHub (HTTP ${repoResp.status}).`);
    }
    const repoData = (await repoResp.json()) as { default_branch?: string };
    branch = repoData.default_branch || "main";
  }

  if (target.isBlob && target.subpath) {
    const lower = target.subpath.toLowerCase();
    return {
      branch,
      pdfs: lower.endsWith(".pdf") ? [target.subpath] : [],
      jsons: lower.endsWith(".json") ? [target.subpath] : [],
      excels: /\.(xlsx|xls)$/i.test(lower) ? [target.subpath] : [],
      textData: /\.(csv|txt|md)$/i.test(lower) ? [target.subpath] : [],
    };
  }

  const treeResp = await fetch(
    `https://api.github.com/repos/${target.owner}/${target.repo}/git/trees/${encodeURIComponent(branch)}?recursive=1`,
    { headers: GITHUB_HEADERS }
  );
  if (!treeResp.ok) {
    throw new Error(`Não foi possível listar os arquivos da branch "${branch}" (HTTP ${treeResp.status}).`);
  }

  const treeData = (await treeResp.json()) as {
    tree?: Array<{ path?: string; type?: string; size?: number }>;
  };
  const prefix = target.subpath ? `${target.subpath.replace(/\/+$/, "")}/` : "";

  const allBlobs = (treeData.tree ?? [])
    .filter((item) => item.type === "blob" && typeof item.path === "string")
    .filter((item) => !/(^|\/)(node_modules|dist|\.next|\.git|tests?|__tests__|fixtures?|mocks?)\//.test(item.path!))
    .filter((item) => (item.size ?? 0) <= MAX_PDF_BYTES);

  const blobs = allBlobs.filter(
    (item) => !prefix || item.path === target.subpath || item.path!.startsWith(prefix)
  );

  const pdfs: string[] = [];
  const jsons: string[] = [];
  const excels: string[] = [];
  const textData: string[] = [];

  for (const item of blobs) {
    const p = item.path!;
    const base = (p.split("/").pop() ?? p).toLowerCase();
    if (base.endsWith(".pdf")) {
      pdfs.push(p);
    } else if (base.endsWith(".json") && !IGNORED_JSON_NAMES.has(base)) {
      jsons.push(p);
    } else if (/\.(xlsx|xls)$/i.test(base)) {
      excels.push(p);
    } else if (/\.(csv|txt)$/i.test(base) && DATA_FILE_HINT_RE.test(p)) {
      textData.push(p);
    }
  }

  // If user pointed to a subfolder (e.g. Planos de ensino), also pull sibling Notas/Frequencia files from the repo
  if (prefix && !jsons.length && !excels.length && !textData.length) {
    for (const item of allBlobs) {
      const p = item.path!;
      const base = (p.split("/").pop() ?? p).toLowerCase();
      if (base.endsWith(".json") && !IGNORED_JSON_NAMES.has(base) && DATA_FILE_HINT_RE.test(p)) {
        jsons.push(p);
      } else if (/\.(xlsx|xls)$/i.test(base)) {
        excels.push(p);
      } else if (/\.(csv|txt)$/i.test(base) && DATA_FILE_HINT_RE.test(p)) {
        textData.push(p);
      }
    }
  }

  return { branch, pdfs, jsons, excels, textData };
}

app.get("/api/quem-sou", async (_req, res) => {
  try {
    res.json({ projeto: projeto(), rotulos: await rotulos() });
  } catch (error) {
    res.status(503).json({
      detail: error instanceof Error ? error.message : "Conta ADC indisponível.",
    });
  }
});

// === SINCRONIZAÇÃO AUTOMÁTICA EM SEGUNDO PLANO (TRIGGER A CADA 10 MIN — INSERT / UPDATE / DELETE) ===
const SYNC_REPOS = (
  process.env.SYNC_GITHUB_REPOS ||
  "isaquereis3-ui/Arquivos-HackatonPucPR,isaquereis3-ui/GestaoAcademicaHackaton"
)
  .split(",")
  .map((r) => r.trim())
  .filter(Boolean);

const SYNC_INTERVAL_MINUTES = Math.max(1, Number(process.env.SYNC_INTERVAL_MINUTES ?? 10));
const syncState: SyncState = loadSyncState(SYNC_REPOS, SYNC_INTERVAL_MINUTES);
let syncRunning = false;

function rebuildConsolidatedPlanos(
  snapshots: Record<string, SyncFileSnapshot>
): Array<{ fonte: string; analise: NormalizedAnalise }> {
  const planos: Array<{ fonte: string; analise: NormalizedAnalise }> = [];
  const seenDiscKeys = new Map<string, number>();

  const upsert = (fonte: string, analise: NormalizedAnalise) => {
    const discKey = normalizeDisciplineKey(analise.disciplina || fonte);
    const originKey = normalizeSourceKey(analise.planoOrigem || fonte);
    let existingIdx = discKey && seenDiscKeys.has(discKey) ? seenDiscKeys.get(discKey)! : -1;
    if (existingIdx < 0 && originKey) {
      existingIdx = planos.findIndex(
        (p) =>
          normalizeSourceKey(p.fonte) === originKey ||
          (p.analise.planoOrigem && normalizeSourceKey(p.analise.planoOrigem) === originKey)
      );
    }
    if (existingIdx >= 0) {
      planos[existingIdx] = {
        fonte: planos[existingIdx].fonte,
        analise: mergeAnalises(planos[existingIdx].analise, analise),
      };
      if (discKey) seenDiscKeys.set(discKey, existingIdx);
    } else {
      if (discKey) seenDiscKeys.set(discKey, planos.length);
      planos.push({ fonte, analise });
    }
  };

  // Ordenar: PDFs primeiro (base do plano), depois Excel/JSON/CSV (notas e frequências)
  const order: Record<string, number> = { pdf: 1, xlsx: 2, json: 3, csv: 4, media: 5 };
  const sortedSnaps = Object.values(snapshots).sort((a, b) => (order[a.kind] ?? 9) - (order[b.kind] ?? 9));
  for (const snap of sortedSnaps) {
    if (!snap.analises?.length) continue;
    for (const item of snap.analises) {
      upsert(item.fonte, item.analise);
    }
  }
  return planos;
}

async function listarArquivosRemotosParaSync(repoSlug: string): Promise<RemoteFileDescriptor[]> {
  const target = parseGithubUrl(repoSlug);
  if (!target) return [];
  const cfg = getRevisoesConfig();
  const headers: Record<string, string> = { ...GITHUB_HEADERS };
  if (cfg.githubToken) headers.Authorization = `Bearer ${cfg.githubToken}`;

  const repoResp = await fetch(`https://api.github.com/repos/${target.owner}/${target.repo}`, { headers });
  if (!repoResp.ok) return [];
  const repoData = (await repoResp.json()) as { default_branch?: string };
  const branch = repoData.default_branch || "main";

  const treeResp = await fetch(
    `https://api.github.com/repos/${target.owner}/${target.repo}/git/trees/${encodeURIComponent(branch)}?recursive=1`,
    { headers }
  );
  if (!treeResp.ok) return [];
  const treeData = (await treeResp.json()) as {
    tree?: Array<{ path?: string; type?: string; size?: number; sha?: string }>;
  };

  const results: RemoteFileDescriptor[] = [];
  const revPasta = cfg.pasta.toLowerCase();

  for (const item of treeData.tree ?? []) {
    if (item.type !== "blob" || !item.path || !item.sha) continue;
    if (/(^|\/)(node_modules|dist|\.next|\.git|tests?|__tests__|fixtures?|mocks?|saida)\//.test(item.path)) continue;
    if ((item.size ?? 0) > 20 * 1024 * 1024) continue;

    const p = item.path;
    const base = (p.split("/").pop() ?? p).toLowerCase();
    const ext = path.extname(base);
    const fullRepo = `${target.owner}/${target.repo}`;

    if (base.endsWith(".pdf")) {
      results.push({ repo: fullRepo, branch, path: p, sha: item.sha, size: item.size ?? 0, kind: "pdf" });
    } else if (/\.(xlsx|xls)$/i.test(base)) {
      results.push({ repo: fullRepo, branch, path: p, sha: item.sha, size: item.size ?? 0, kind: "xlsx" });
    } else if (base.endsWith(".json") && !IGNORED_JSON_NAMES.has(base) && !p.toLowerCase().startsWith("data/revisoes-simulado/")) {
      if (DATA_FILE_HINT_RE.test(p) || p.toLowerCase().startsWith("data/")) {
        results.push({ repo: fullRepo, branch, path: p, sha: item.sha, size: item.size ?? 0, kind: "json" });
      }
    } else if (base.endsWith(".csv") && DATA_FILE_HINT_RE.test(p)) {
      results.push({ repo: fullRepo, branch, path: p, sha: item.sha, size: item.size ?? 0, kind: "csv" });
    } else if (SUPPORTED_MEDIA_MIMES[ext] && p.toLowerCase().startsWith(`${revPasta}/`)) {
      results.push({ repo: fullRepo, branch, path: p, sha: item.sha, size: item.size ?? 0, kind: "media" });
    }
  }
  return results;
}

export async function executarSincronizacaoBackground(): Promise<SyncState> {
  if (syncRunning) return syncState;
  syncRunning = true;
  syncState.status = "syncing";
  syncState.lastError = null;

  const dataAtual = new Intl.DateTimeFormat("pt-BR", {
    dateStyle: "long",
    timeZone: "America/Sao_Paulo",
  }).format(new Date());

  try {
    const allRemote: RemoteFileDescriptor[] = [];
    for (const repoSlug of SYNC_REPOS) {
      const files = await listarArquivosRemotosParaSync(repoSlug);
      allRemote.push(...files);
    }

    const diff = computeSnapshotDiff(syncState.fileSnapshots, allRemote);
    const nowIso = new Date().toISOString();
    const newEvents: SyncChangeEvent[] = [];

    // 1) DELETE — remover arquivos que saíram do GitHub
    for (const del of diff.deletes) {
      delete syncState.fileSnapshots[del.key];
      newEvents.push({ tipo: "DELETE", arquivo: del.path, repo: del.repo, timestamp: nowIso });
    }

    // 2) INSERT e UPDATE — processar somente arquivos novos ou com SHA alterado
    const toProcess: Array<{ tipo: "INSERT" | "UPDATE"; file: RemoteFileDescriptor }> = [
      ...diff.inserts.map((file) => ({ tipo: "INSERT" as const, file })),
      ...diff.updates.map((file) => ({ tipo: "UPDATE" as const, file })),
    ];

    const cfg = getRevisoesConfig();
    const rawHeaders: Record<string, string> = { "User-Agent": "gestao-academica-pucpr" };
    if (cfg.githubToken) rawHeaders.Authorization = `Bearer ${cfg.githubToken}`;

    for (const { tipo, file } of toProcess) {
      const key = `${file.repo}::${file.path}`;
      try {
        if (file.kind === "media") {
          syncState.fileSnapshots[key] = { ...file, key, updatedAt: nowIso };
          newEvents.push({ tipo, arquivo: file.path, repo: file.repo, timestamp: nowIso });
          continue;
        }

        const encodedPath = file.path.split("/").map(encodeURIComponent).join("/");
        const rawUrl = `https://raw.githubusercontent.com/${file.repo}/${encodeURIComponent(file.branch)}/${encodedPath}`;
        const resp = await fetch(rawUrl, { headers: rawHeaders });
        if (!resp.ok) continue;

        let analises: Array<{ fonte: string; analise: NormalizedAnalise }> = [];
        if (file.kind === "pdf") {
          const buffer = Buffer.from(await resp.arrayBuffer());
          if (buffer.length <= MAX_PDF_BYTES) {
            const analise = await analisarPdfBuffer(buffer, dataAtual, file.path);
            analises = [{ fonte: file.path, analise }];
          }
        } else if (file.kind === "xlsx") {
          const buffer = Buffer.from(await resp.arrayBuffer());
          analises = extractPlansFromXlsx(buffer, file.path);
        } else if (file.kind === "json") {
          const parsed = JSON.parse(await resp.text());
          analises = extractPlansFromAcademicJson(parsed, file.path);
        } else if (file.kind === "csv") {
          analises = extractPlansFromCsv(await resp.text(), file.path);
        }

        syncState.fileSnapshots[key] = { ...file, key, updatedAt: nowIso, analises };
        newEvents.push({ tipo, arquivo: file.path, repo: file.repo, timestamp: nowIso });
      } catch (err) {
        console.warn(`[SYNC] Falha ao processar ${file.path}:`, err instanceof Error ? err.message : err);
      }
    }

    syncState.planos = rebuildConsolidatedPlanos(syncState.fileSnapshots);
    syncState.revisoes = buildRevisoesFromSnapshots(syncState.fileSnapshots);
    if (newEvents.length) {
      syncState.changelog = [...newEvents, ...syncState.changelog].slice(0, 20);
      console.log(
        `[SYNC] Trigger concluído: +${diff.inserts.length} INSERT, ~${diff.updates.length} UPDATE, -${diff.deletes.length} DELETE (${syncState.planos.length} disciplinas, ${syncState.revisoes.length} revisões).`
      );
    }

    const finished = new Date();
    syncState.lastSyncAt = finished.toISOString();
    syncState.nextSyncAt = new Date(finished.getTime() + SYNC_INTERVAL_MINUTES * 60 * 1000).toISOString();
    syncState.status = "idle";
    saveSyncState(syncState);
  } catch (error) {
    syncState.status = "error";
    syncState.lastError = error instanceof Error ? error.message : "Erro na sincronização em segundo plano.";
    const now = new Date();
    syncState.nextSyncAt = new Date(now.getTime() + SYNC_INTERVAL_MINUTES * 60 * 1000).toISOString();
    saveSyncState(syncState);
  } finally {
    syncRunning = false;
  }

  return syncState;
}

app.get("/api/dados-sincronizados", async (_req, res) => {
  const needsInitialSync = syncState.planos.length === 0 && !syncState.lastSyncAt;
  const isStale = syncState.nextSyncAt ? Date.now() >= new Date(syncState.nextSyncAt).getTime() : false;
  if (needsInitialSync) {
    try {
      await executarSincronizacaoBackground();
    } catch {
      // erro já registrado em syncState.lastError
    }
  } else if (isStale && !syncRunning) {
    void executarSincronizacaoBackground();
  }
  res.json({
    status: syncState.status,
    repositorios: syncState.repositorios,
    intervaloMinutos: syncState.intervaloMinutos,
    lastSyncAt: syncState.lastSyncAt,
    nextSyncAt: syncState.nextSyncAt,
    lastError: syncState.lastError,
    planos: syncState.planos,
    revisoes: syncState.revisoes,
    changelog: syncState.changelog.slice(0, 10),
  });
});

app.post("/api/analisar-github", async (req, res) => {
  const repoUrl = typeof req.body?.repoUrl === "string" ? req.body.repoUrl : "";
  const target = parseGithubUrl(repoUrl);
  if (!target) {
    return res.status(400).json({
      detail: "Informe uma URL válida de repositório público do GitHub (ex.: https://github.com/usuario/repositorio).",
    });
  }

  const dataAtual = new Intl.DateTimeFormat("pt-BR", {
    dateStyle: "long",
    timeZone: "America/Sao_Paulo",
  }).format(new Date());

  try {
    const { branch, pdfs, jsons, excels, textData } = await listarArquivosGithub(target);
    if (!pdfs.length && !jsons.length && !excels.length && !textData.length) {
      return res.status(404).json({
        detail: "Nenhum arquivo de plano de ensino, notas ou frequência (PDF, Excel, JSON ou CSV) foi encontrado nesse repositório.",
      });
    }

    const avisos: string[] = [];
    const planos: Array<{ fonte: string; analise: NormalizedAnalise }> = [];
    const seenDiscKeys = new Map<string, number>();
    const seenSourceKeys = new Set<string>();

    const upsertResultado = (fonte: string, analise: NormalizedAnalise) => {
      const discKey = normalizeDisciplineKey(analise.disciplina || fonte);
      const originKey = normalizeSourceKey(analise.planoOrigem || fonte);
      let existingIdx = discKey && seenDiscKeys.has(discKey) ? seenDiscKeys.get(discKey)! : -1;
      if (existingIdx < 0 && originKey) {
        existingIdx = planos.findIndex(
          (p) =>
            normalizeSourceKey(p.fonte) === originKey ||
            (p.analise.planoOrigem && normalizeSourceKey(p.analise.planoOrigem) === originKey)
        );
      }
      if (existingIdx >= 0) {
        planos[existingIdx] = {
          fonte: planos[existingIdx].fonte,
          analise: mergeAnalises(planos[existingIdx].analise, analise),
        };
        if (discKey) seenDiscKeys.set(discKey, existingIdx);
      } else {
        if (discKey) seenDiscKeys.set(discKey, planos.length);
        planos.push({ fonte, analise });
      }
    };

    const fetchRaw = async (filePath: string) => {
      const encodedPath = filePath.split("/").map(encodeURIComponent).join("/");
      const rawUrl = `https://raw.githubusercontent.com/${target.owner}/${target.repo}/${encodeURIComponent(branch)}/${encodedPath}`;
      return fetch(rawUrl, { headers: { "User-Agent": "gestao-academica-pucpr" } });
    };

    // 1) Process PDFs via Gemini
    const selectedPdfs = pdfs.slice(0, MAX_GITHUB_PDFS);
    if (pdfs.length > MAX_GITHUB_PDFS) {
      avisos.push(`Encontrados ${pdfs.length} PDFs; processados os primeiros ${MAX_GITHUB_PDFS}.`);
    }

    for (const filePath of selectedPdfs) {
      const sourceKey = normalizeSourceKey(filePath);
      if (sourceKey && seenSourceKeys.has(sourceKey)) {
        avisos.push(`Arquivo duplicado ignorado: "${filePath}".`);
        continue;
      }

      const fileResp = await fetchRaw(filePath);
      if (!fileResp.ok) {
        avisos.push(`Não foi possível baixar "${filePath}" (HTTP ${fileResp.status}).`);
        continue;
      }

      const buffer = Buffer.from(await fileResp.arrayBuffer());
      if (buffer.length > MAX_PDF_BYTES) {
        avisos.push(`Arquivo "${filePath}" excede 10 MB e foi ignorado.`);
        continue;
      }

      try {
        const analise = await analisarPdfBuffer(buffer, dataAtual, filePath);
        seenSourceKeys.add(sourceKey);
        upsertResultado(filePath, analise);
      } catch (err) {
        avisos.push(
          `Erro ao analisar "${filePath}" com Gemini: ${err instanceof Error ? err.message : "falha inesperada"}.`
        );
      }
    }

    // 2) Process structured JSON files (e.g. data/academic.json with grades & attendance)
    for (const filePath of jsons.slice(0, MAX_GITHUB_DATA_FILES)) {
      const fileResp = await fetchRaw(filePath);
      if (!fileResp.ok) continue;
      try {
        const parsed = JSON.parse(await fileResp.text());
        const extracted = extractPlansFromAcademicJson(parsed, filePath);
        for (const item of extracted) {
          upsertResultado(item.fonte, item.analise);
        }
      } catch {
        avisos.push(`Não foi possível interpretar o JSON "${filePath}".`);
      }
    }

    // 3) Process Excel (.xlsx/.xls) files deterministically
    for (const filePath of excels.slice(0, MAX_GITHUB_DATA_FILES)) {
      const fileResp = await fetchRaw(filePath);
      if (!fileResp.ok) continue;
      try {
        const buffer = Buffer.from(await fileResp.arrayBuffer());
        const extracted = extractPlansFromXlsx(buffer, filePath);
        for (const item of extracted) {
          upsertResultado(item.fonte, item.analise);
        }
      } catch (err) {
        avisos.push(
          `Não foi possível ler a planilha "${filePath}": ${err instanceof Error ? err.message : "falha inesperada"}.`
        );
      }
    }

    // 4) Process CSV/TXT files (deterministic CSV parser first, Gemini fallback for free-form TXT)
    for (const filePath of textData.slice(0, MAX_GITHUB_DATA_FILES)) {
      const fileResp = await fetchRaw(filePath);
      if (!fileResp.ok) continue;
      try {
        const content = await fileResp.text();
        if (!content.trim()) continue;
        if (filePath.toLowerCase().endsWith(".csv")) {
          const parsedCsv = extractPlansFromCsv(content, filePath);
          if (parsedCsv.length) {
            for (const item of parsedCsv) {
              upsertResultado(item.fonte, item.analise);
            }
            continue;
          }
        }
        const analises = await analisarTextoAcademico(content, dataAtual, filePath);
        for (const analise of analises) {
          upsertResultado(filePath, analise);
        }
      } catch (err) {
        avisos.push(
          `Erro ao analisar "${filePath}": ${err instanceof Error ? err.message : "falha inesperada"}.`
        );
      }
    }

    if (!planos.length) {
      return res.status(502).json({
        detail: avisos[0] || "Não foi possível extrair disciplinas, notas ou frequências do repositório.",
        avisos,
      });
    }

    res.json({
      repositorio: `${target.owner}/${target.repo}`,
      branch,
      totalEncontrados: pdfs.length + jsons.length + excels.length + textData.length,
      arquivosProcessados: planos.length,
      planos,
      avisos,
      dataAnalise: dataAtual,
    });
  } catch (error) {
    res.status(502).json({
      detail: error instanceof Error ? error.message : "Não foi possível consultar o repositório do GitHub.",
    });
  }
});

app.post("/api/plano-acao", async (req, res) => {
  const rawDisciplinas = Array.isArray(req.body?.disciplinas)
    ? (req.body.disciplinas as AcademicDisciplineInput[])
    : [];
  const proximasAvaliacoes = Array.isArray(req.body?.proximasAvaliacoes)
    ? req.body.proximasAvaliacoes.slice(0, 8)
    : [];

  if (!rawDisciplinas.length) {
    return res.json({
      fonte: "deterministico",
      recomendacoes: [
        "Importe os planos de ensino, notas e frequências de um repositório GitHub para gerar seu plano de ação personalizado.",
      ],
    });
  }

  const diagnosticos = rawDisciplinas.map((d) => diagnoseDiscipline(d));
  const fallbackRecs = buildDeterministicRecommendations(diagnosticos);

  const resumoParaIa = diagnosticos.map((d) => ({
    disciplina: d.disciplina,
    codigo: d.codigo,
    status: d.statusLabel,
    notaAtual: d.notas.notaAtual,
    projecaoFinal: d.notas.projecaoManutencao,
    notaNecessaria: d.notas.notaNecessaria,
    meta: d.notas.meta,
    recuperacaoPossivel: d.notas.recuperacaoPossivel,
    frequenciaAtual: d.frequencia.frequenciaAtual,
    consumoLimiteFaltasPct: d.frequencia.consumoLimitePct,
    saldoFaltasHoras: d.frequencia.saldoFaltas,
    alertaFrequencia: d.frequencia.alerta,
  }));

  const dataAtual = new Intl.DateTimeFormat("pt-BR", {
    dateStyle: "long",
    timeZone: "America/Sao_Paulo",
  }).format(new Date());

  const prompt = `Você é o consultor acadêmico da PUCPR falando diretamente com o aluno. Hoje é ${dataAtual}. Com base EXCLUSIVAMENTE nos dados já calculados abaixo (NUNCA invente notas, datas, pesos ou regras), gere até 3 dicas curtas, simples, diretas e fáceis de entender (sem jargões técnicos) explicando o que o aluno deve priorizar agora para ser aprovado. Retorne SOMENTE JSON válido no formato: {"recomendacoes": [{"titulo": string, "acao": string, "prioridade": "alta"|"media"|"baixa", "disciplina": string|null}]}.\n\nDiagnósticos:\n${JSON.stringify(resumoParaIa)}\n\nPróximas avaliações:\n${JSON.stringify(proximasAvaliacoes)}`;

  try {
    const texto = await gerarTexto([prompt], {
      responseMimeType: "application/json",
      maxOutputTokens: 900,
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
    });
    const parsed = parseGeminiJson(texto) as {
      recomendacoes?: Array<{ titulo?: string; acao?: string; prioridade?: string; disciplina?: string | null }>;
    };
    const recs = (Array.isArray(parsed.recomendacoes) ? parsed.recomendacoes : [])
      .filter((r) => r && (r.acao || r.titulo))
      .slice(0, 3)
      .map((r) => ({
        titulo: asString(r.titulo, "Prioridade acadêmica"),
        acao: asString(r.acao, ""),
        prioridade: ["alta", "media", "baixa"].includes(String(r.prioridade)) ? String(r.prioridade) : "media",
        disciplina: asString(r.disciplina, "") || null,
      }));

    if (!recs.length) {
      return res.json({
        fonte: "deterministico",
        recomendacoes: fallbackRecs.map((acao) => ({
          titulo: "Orientação prioritária",
          acao,
          prioridade: "alta",
          disciplina: null,
        })),
      });
    }

    return res.json({ fonte: "gemini", recomendacoes: recs, dataAnalise: dataAtual });
  } catch {
    return res.json({
      fonte: "deterministico",
      recomendacoes: fallbackRecs.map((acao) => ({
        titulo: "Orientação prioritária",
        acao,
        prioridade: "alta",
        disciplina: null,
      })),
    });
  }
});

const revisoesEmProcessamento = new Set<string>();

app.get("/api/revisoes", async (req, res) => {
  const cfg = getRevisoesConfig();
  const modoParam = String(req.query.modo || "").toLowerCase();
  const useSim = modoParam === "simulado" || (!modoParam && cfg.modoSimulacaoPadrao);

  if (useSim) {
    try {
      return res.json(listarRevisoesSimuladas());
    } catch (error) {
      return res.status(500).json({
        detail: error instanceof Error ? error.message : "Erro ao carregar catálogo de simulação local.",
      });
    }
  }

  try {
    const repoOverride = typeof req.query.repo === "string" && req.query.repo.trim() ? req.query.repo.trim() : undefined;
    const branchOverride = typeof req.query.branch === "string" && req.query.branch.trim() ? req.query.branch.trim() : undefined;
    const pastaOverride = typeof req.query.pasta === "string" && req.query.pasta.trim() ? req.query.pasta.trim() : undefined;
    const result = await listarRevisoesGithub({
      ...(repoOverride ? { repo: repoOverride } : {}),
      ...(branchOverride ? { branch: branchOverride } : {}),
      ...(pastaOverride ? { pasta: pastaOverride } : {}),
    });
    return res.json(result);
  } catch (error) {
    return res.status(502).json({
      detail: error instanceof Error ? error.message : "Não foi possível listar as revisões no GitHub.",
    });
  }
});

app.get("/api/revisoes/media", async (req, res) => {
  const caminho = typeof req.query.caminho === "string" ? req.query.caminho : "";
  if (!caminho) return res.status(400).json({ detail: "Caminho do arquivo não informado." });

  const cfg = getRevisoesConfig();
  const repoParam = typeof req.query.repo === "string" && req.query.repo.trim() ? req.query.repo.trim() : "";
  const repo = repoParam && repoParam !== "simulado/local" ? repoParam : cfg.repo;
  const branch = typeof req.query.branch === "string" && req.query.branch.trim() ? req.query.branch.trim() : cfg.branch;
  const encodedPath = caminho.split("/").map(encodeURIComponent).join("/");
  const rawUrl = `https://raw.githubusercontent.com/${repo}/${encodeURIComponent(branch)}/${encodedPath}`;

  try {
    const headers: Record<string, string> = { "User-Agent": "gestao-academica-pucpr" };
    if (cfg.githubToken) headers.Authorization = `Bearer ${cfg.githubToken}`;
    if (req.headers.range) headers.Range = req.headers.range;

    const upstream = await fetch(rawUrl, { headers });
    if (!upstream.ok && upstream.status !== 206) {
      return res.status(upstream.status).json({ detail: `Falha ao carregar mídia (HTTP ${upstream.status}).` });
    }

    res.status(upstream.status);
    const ext = path.extname(caminho).toLowerCase();
    const inferredMime =
      ext === ".mp4" ? "video/mp4" : ext === ".m4a" ? "audio/mp4" : ext === ".mp3" ? "audio/mpeg" : ext === ".wav" ? "audio/wav" : ext === ".ogg" ? "audio/ogg" : null;
    for (const h of ["content-type", "content-length", "content-range", "accept-ranges"]) {
      const val = upstream.headers.get(h);
      if (h === "content-type" && inferredMime && (!val || val.includes("octet-stream"))) {
        res.setHeader(h, inferredMime);
      } else if (val) {
        res.setHeader(h, val);
      }
    }
    const buf = Buffer.from(await upstream.arrayBuffer());
    return res.send(buf);
  } catch (error) {
    return res.status(502).json({
      detail: error instanceof Error ? error.message : "Erro ao transmitir mídia do GitHub.",
    });
  }
});

app.post("/api/revisoes/gerar", async (req, res) => {
  const modo = String(req.body?.modo || "real").toLowerCase();
  const cfg = getRevisoesConfig();
  const repo = typeof req.body?.repo === "string" && req.body.repo.trim() ? req.body.repo.trim() : cfg.repo;
  const branch = typeof req.body?.branch === "string" && req.body.branch.trim() ? req.body.branch.trim() : cfg.branch;
  const caminho = typeof req.body?.caminho === "string" ? req.body.caminho.trim() : "";
  const sha = typeof req.body?.sha === "string" ? req.body.sha.trim() : "";
  const disciplina = typeof req.body?.disciplina === "string" ? req.body.disciplina.trim() : "";
  const tema = typeof req.body?.tema === "string" ? req.body.tema.trim() : "";
  const minutosPorDia = Number(req.body?.minutosPorDia) || 30;
  const avaliacaoNome = typeof req.body?.avaliacaoNome === "string" && req.body.avaliacaoNome.trim() ? req.body.avaliacaoNome.trim() : null;
  const avaliacaoData = typeof req.body?.avaliacaoData === "string" && req.body.avaliacaoData.trim() ? req.body.avaliacaoData.trim() : null;
  const forcarReprocessamento = Boolean(req.body?.forcarReprocessamento);

  if (!caminho) {
    return res.status(400).json({ detail: "Selecione uma revisão para gerar o material de estudo." });
  }

  const lockKey = `${modo}|${repo}|${caminho}`;
  if (revisoesEmProcessamento.has(lockKey)) {
    return res.status(409).json({ detail: "Esta revisão já está sendo processada. Aguarde a conclusão." });
  }

  revisoesEmProcessamento.add(lockKey);
  try {
    if (modo === "simulado" || cfg.modoSimulacaoPadrao) {
      const extracted = loadSimulatedExtraction(caminho);
      const atualizado = {
        ...extracted,
        repo: repo || extracted.repo,
        branch: branch || extracted.branch,
        caminho: caminho || extracted.caminho,
        sha: sha || extracted.sha,
        disciplina: disciplina || extracted.disciplina,
        tema: tema || extracted.tema,
      };
      writeCachedExtraction(atualizado);
      const planoEstudo = buildStudyPlanDeterministic(atualizado, minutosPorDia, avaliacaoNome, avaliacaoData);
      return res.json({
        modo: "simulado",
        reutilizadoCache: false,
        conteudo: atualizado,
        planoEstudo,
      });
    }

    const cached = readCachedExtraction(repo, caminho);
    if (cached && !forcarReprocessamento && (!sha || cached.sha === sha)) {
      const atualizado = {
        ...cached,
        disciplina: disciplina || cached.disciplina,
        tema: tema || cached.tema,
      };
      const planoEstudo = buildStudyPlanDeterministic(atualizado, minutosPorDia, avaliacaoNome, avaliacaoData);
      return res.json({
        modo: "real",
        reutilizadoCache: true,
        conteudo: atualizado,
        planoEstudo,
      });
    }

    const { buffer, mimeType } = await baixarMidiaGithub(repo, branch, caminho, cfg.githubToken);
    const arquivoOriginal = path.basename(caminho);
    const extracted = await extrairConteudoRevisaoComGemini({
      buffer,
      mimeType,
      repo,
      branch,
      caminho,
      sha,
      arquivoOriginal,
      disciplina,
      tema,
    });
    writeCachedExtraction(extracted);

    const planoEstudo = buildStudyPlanDeterministic(extracted, minutosPorDia, avaliacaoNome, avaliacaoData);
    return res.json({
      modo: "real",
      reutilizadoCache: false,
      conteudo: extracted,
      planoEstudo,
    });
  } catch (error) {
    return res.status(502).json({
      detail: error instanceof Error ? error.message : "Não foi possível gerar o material de estudo.",
    });
  } finally {
    revisoesEmProcessamento.delete(lockKey);
  }
});

app.post("/api/revisoes/reorganizar", (req, res) => {
  const cfg = getRevisoesConfig();
  const modo = String(req.body?.modo || "real").toLowerCase();
  const repo = typeof req.body?.repo === "string" && req.body.repo.trim()
    ? req.body.repo.trim()
    : modo === "simulado"
      ? "simulado/local"
      : cfg.repo;
  const caminho = typeof req.body?.caminho === "string" ? req.body.caminho.trim() : "";
  const minutosPorDia = Number(req.body?.minutosPorDia) || 30;
  const avaliacaoNome = typeof req.body?.avaliacaoNome === "string" && req.body.avaliacaoNome.trim() ? req.body.avaliacaoNome.trim() : null;
  const avaliacaoData = typeof req.body?.avaliacaoData === "string" && req.body.avaliacaoData.trim() ? req.body.avaliacaoData.trim() : null;

  if (!caminho) return res.status(400).json({ detail: "Caminho da revisão não informado." });

  const cached = readCachedExtraction(repo, caminho) || (modo === "simulado" ? loadSimulatedExtraction(caminho) : null);
  if (!cached) {
    return res.status(404).json({ detail: "Transcrição ainda não encontrada em cache. Gere o material primeiro." });
  }

  const planoEstudo = buildStudyPlanDeterministic(cached, minutosPorDia, avaliacaoNome, avaliacaoData);
  return res.json({ reutilizadoCache: true, planoEstudo });
});

// === VISÃO DO PROFESSOR (MARINA DE LARA — PROGRAMAÇÃO ORIENTADA A OBJETOS / PSI159) ===
let professorDatasetCache: { shaSig: string; dataset: ProfessorDataset } | null = null;

async function getProfessorDataset(): Promise<ProfessorDataset> {
  const cfg = getRevisoesConfig();
  const rawHeaders: Record<string, string> = { "User-Agent": "gestao-academica-pucpr" };
  if (cfg.githubToken) rawHeaders.Authorization = `Bearer ${cfg.githubToken}`;

  const snaps = Object.values(syncState.fileSnapshots);
  const notasSnap = snaps.find((s) => s.kind === "xlsx" && /nota/i.test(s.path));
  const freqSnap = snaps.find((s) => s.kind === "xlsx" && /freq/i.test(s.path));

  const repoFallback = SYNC_REPOS[0] || "isaquereis3-ui/Arquivos-HackatonPucPR";
  const notasRepo = notasSnap?.repo || repoFallback;
  const notasBranch = notasSnap?.branch || "main";
  const notasPath = notasSnap?.path || "Notas/notas_alunos_2026.xlsx";
  const freqRepo = freqSnap?.repo || repoFallback;
  const freqBranch = freqSnap?.branch || "main";
  const freqPath = freqSnap?.path || "Frequencia/frequencia_alunos_2026.xlsx";

  const shaSig = `${notasSnap?.sha || "live"}|${freqSnap?.sha || "live"}`;
  if (professorDatasetCache && professorDatasetCache.shaSig === shaSig) {
    return professorDatasetCache.dataset;
  }

  const fetchBuf = async (repo: string, branch: string, filePath: string): Promise<Buffer | null> => {
    const encodedPath = filePath.split("/").map(encodeURIComponent).join("/");
    const url = `https://raw.githubusercontent.com/${repo}/${encodeURIComponent(branch)}/${encodedPath}`;
    const resp = await fetch(url, { headers: rawHeaders });
    if (!resp.ok) return null;
    return Buffer.from(await resp.arrayBuffer());
  };

  const [notasBuffer, freqBuffer] = await Promise.all([
    fetchBuf(notasRepo, notasBranch, notasPath),
    fetchBuf(freqRepo, freqBranch, freqPath),
  ]);

  const dataset = buildProfessorDatasetFromWorkbooks({
    notasBuffer,
    freqBuffer,
    disciplinaAlvo: "Programação Orientada a Objetos",
    professoraNome: "Marina de Lara",
  });
  professorDatasetCache = { shaSig, dataset };
  return dataset;
}

app.get("/api/professor/dados", async (_req, res) => {
  try {
    const dataset = await getProfessorDataset();
    return res.json(dataset);
  } catch (error) {
    return res.status(502).json({
      detail: error instanceof Error ? error.message : "Não foi possível carregar os dados da visão docente.",
    });
  }
});

app.post("/api/professor/diagnostico", async (req, res) => {
  try {
    const dataset = await getProfessorDataset();
    const semestre =
      typeof req.body?.semestre === "string" && req.body.semestre.trim()
        ? req.body.semestre.trim().replace(".", "/")
        : dataset.semestresDisponiveis[dataset.semestresDisponiveis.length - 1] || "2026/2";
    const turma = typeof req.body?.turma === "string" && req.body.turma.trim() ? req.body.turma.trim() : "todas";
    const ra = typeof req.body?.ra === "string" && req.body.ra.trim() ? req.body.ra.trim() : "todos";

    const atual = computePeriodAnalytics(dataset.registros, semestre, turma, ra);
    const anterior =
      semestre === "2026/2" && dataset.semestresDisponiveis.includes("2026/1")
        ? computePeriodAnalytics(dataset.registros, "2026/1", turma, ra)
        : null;

    const fallbackRecs = buildDeterministicPedagogicalRecommendations(atual, anterior);
    const anonSummary = buildAnonymizedSummaryForGemini(atual, anterior);

    const dataAtual = new Intl.DateTimeFormat("pt-BR", {
      dateStyle: "long",
      timeZone: "America/Sao_Paulo",
    }).format(new Date());

    const prompt = `Você é um especialista em Learning Analytics da PUCPR auxiliando a professora Marina de Lara na disciplina Programação Orientada a Objetos (PSI159). Hoje é ${dataAtual}. Com base EXCLUSIVAMENTE nos indicadores agregados e anonimizados abaixo (NUNCA invente notas, conteúdos, alunos ou relações causais, e NÃO julgue a competência docente), gere até 4 recomendações pedagógicas curtas, claras e acionáveis. Retorne SOMENTE JSON válido: {"recomendacoes": [{"titulo": string, "acao": string, "prioridade": "alta"|"media"|"baixa"}]}.\n\nDados agregados (sem identificação de alunos):\n${JSON.stringify(anonSummary)}`;

    try {
      const texto = await gerarTexto([prompt], {
        responseMimeType: "application/json",
        maxOutputTokens: 1000,
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
      });
      const parsed = parseGeminiJson(texto) as {
        recomendacoes?: Array<{ titulo?: string; acao?: string; prioridade?: string }>;
      };
      const recs = (Array.isArray(parsed.recomendacoes) ? parsed.recomendacoes : [])
        .filter((r) => r && (r.titulo || r.acao))
        .slice(0, 4)
        .map((r) => ({
          titulo: asString(r.titulo, "Recomendação pedagógica"),
          acao: asString(r.acao, ""),
          prioridade: ["alta", "media", "baixa"].includes(String(r.prioridade)) ? String(r.prioridade) : "media",
        }));

      if (!recs.length) {
        return res.json({ fonte: "deterministico", recomendacoes: fallbackRecs });
      }
      return res.json({ fonte: "gemini", recomendacoes: recs, dataAnalise: dataAtual });
    } catch {
      return res.json({ fonte: "deterministico", recomendacoes: fallbackRecs });
    }
  } catch (error) {
    return res.status(502).json({
      detail: error instanceof Error ? error.message : "Erro ao gerar diagnóstico pedagógico.",
    });
  }
});

app.get("*splat", (_req, res) => res.sendFile(path.join(publicDir, "index.html")));

const port = Number(process.env.PORT ?? 8000);
if (require.main === module) {
  app.listen(port, () => {
    console.log(`Gestão Acadêmica PUCPR em http://localhost:${port}`);
    console.log(
      `[SYNC] Trigger automático ativo a cada ${SYNC_INTERVAL_MINUTES} min para: ${SYNC_REPOS.join(", ")}`
    );
    void executarSincronizacaoBackground();
    setInterval(() => {
      void executarSincronizacaoBackground();
    }, SYNC_INTERVAL_MINUTES * 60 * 1000);
  });
}

export default app;
