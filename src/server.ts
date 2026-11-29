import "dotenv/config";
import express from "express";
import multer from "multer";
import { ThinkingLevel } from "@google/genai";
import path from "node:path";
import { gerarTexto, projeto, rotulos } from "./ia";

const app = express();
const upload = multer({ limits: { fileSize: 10 * 1024 * 1024 } });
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

export function extractPlansFromCsv(
  csvText: string,
  fonte: string,
  preferredStudent = "Isaque"
): Array<{ fonte: string; analise: NormalizedAnalise }> {
  const allRows = parseCsvRows(csvText);
  if (!allRows.length) return [];

  const hasStudentCol = "aluno_nome" in allRows[0] || "aluno_id" in allRows[0];
  let rows = allRows;
  if (hasStudentCol) {
    const targetKey = normalizeDisciplineKey(preferredStudent);
    const matched = allRows.filter(
      (r) =>
        normalizeDisciplineKey(r.aluno_nome || "") === targetKey ||
        (r.aluno_id || "").toLowerCase() === "aluno-demo-01"
    );
    if (matched.length) {
      rows = matched;
    } else {
      const firstId = allRows[0].aluno_id || allRows[0].aluno_nome;
      rows = allRows.filter((r) => (r.aluno_id || r.aluno_nome) === firstId);
    }
  }

  const first = rows[0];
  const isNotas = "avaliacao_titulo" in first || "nota_0_a_10" in first || "nota" in first;
  const isFreq = "presenca" in first || "horas_ausentes" in first || "horas_aula" in first || "frequencia_minima_pct" in first;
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
  const mergedEvents: NormalizedActivity[] = [...base.avaliacoes];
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
  const textData: string[] = [];

  for (const item of blobs) {
    const p = item.path!;
    const base = (p.split("/").pop() ?? p).toLowerCase();
    if (base.endsWith(".pdf")) {
      pdfs.push(p);
    } else if (base.endsWith(".json") && !IGNORED_JSON_NAMES.has(base)) {
      jsons.push(p);
    } else if (/\.(csv|txt)$/i.test(base) && DATA_FILE_HINT_RE.test(p)) {
      textData.push(p);
    }
  }

  // If user pointed to a subfolder (e.g. Planos de ensino), also pull sibling Notas/Frequencia CSV/JSON files from the repo
  if (prefix && !jsons.length && !textData.length) {
    for (const item of allBlobs) {
      const p = item.path!;
      const base = (p.split("/").pop() ?? p).toLowerCase();
      if (base.endsWith(".json") && !IGNORED_JSON_NAMES.has(base) && DATA_FILE_HINT_RE.test(p)) {
        jsons.push(p);
      } else if (/\.(csv|txt)$/i.test(base) && DATA_FILE_HINT_RE.test(p)) {
        textData.push(p);
      }
    }
  }

  return { branch, pdfs, jsons, textData };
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

app.post("/api/analisar-plano", upload.single("plano"), async (req, res) => {
  if (!req.file) return res.status(400).json({ detail: "Envie um PDF do plano de ensino." });
  if (req.file.mimetype !== "application/pdf") {
    return res.status(400).json({ detail: "O arquivo precisa ser um PDF." });
  }

  const dataAtual = new Intl.DateTimeFormat("pt-BR", {
    dateStyle: "long",
    timeZone: "America/Sao_Paulo",
  }).format(new Date());

  try {
    const analise = await analisarPdfBuffer(req.file.buffer, dataAtual, req.file.originalname);
    res.json({ analise, fonte: req.file.originalname, dataAnalise: dataAtual });
  } catch (error) {
    res.status(502).json({
      detail: error instanceof Error ? error.message : "Não foi possível analisar o plano.",
    });
  }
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
    const { branch, pdfs, jsons, textData } = await listarArquivosGithub(target);
    if (!pdfs.length && !jsons.length && !textData.length) {
      return res.status(404).json({
        detail: "Nenhum arquivo de plano de ensino, notas ou frequência (PDF, JSON ou CSV) foi encontrado nesse repositório.",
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

    // 3) Process CSV/TXT files (deterministic CSV parser first, Gemini fallback for free-form TXT)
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
      totalEncontrados: pdfs.length + jsons.length + textData.length,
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

app.get("*splat", (_req, res) => res.sendFile(path.join(publicDir, "index.html")));

const port = Number(process.env.PORT ?? 8000);
if (require.main === module) {
  app.listen(port, () => console.log(`Gestão Acadêmica PUCPR em http://localhost:${port}`));
}
