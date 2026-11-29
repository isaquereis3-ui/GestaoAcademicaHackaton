import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { NormalizedAnalise } from "./server";
import { parseRevisaoFilename, readCachedExtraction, SUPPORTED_MEDIA_MIMES, type RevisaoCatalogItem } from "./revisoes";

export interface SyncFileSnapshot {
  key: string;
  repo: string;
  branch: string;
  path: string;
  sha: string;
  size: number;
  kind: "pdf" | "xlsx" | "json" | "csv" | "media";
  updatedAt: string;
  /** Cached parsed analyses for this specific file so DELETE/UPDATE rebuild cleanly without re-calling Gemini */
  analises?: Array<{ fonte: string; analise: NormalizedAnalise }>;
}

export interface SyncChangeEvent {
  tipo: "INSERT" | "UPDATE" | "DELETE";
  arquivo: string;
  repo: string;
  timestamp: string;
}

export interface SyncState {
  status: "idle" | "syncing" | "error";
  repositorios: string[];
  intervaloMinutos: number;
  lastSyncAt: string | null;
  nextSyncAt: string | null;
  lastError: string | null;
  fileSnapshots: Record<string, SyncFileSnapshot>;
  planos: Array<{ fonte: string; analise: NormalizedAnalise }>;
  revisoes: RevisaoCatalogItem[];
  changelog: SyncChangeEvent[];
}

export interface RemoteFileDescriptor {
  repo: string;
  branch: string;
  path: string;
  sha: string;
  size: number;
  kind: "pdf" | "xlsx" | "json" | "csv" | "media";
}

export interface SnapshotDiff {
  inserts: RemoteFileDescriptor[];
  updates: RemoteFileDescriptor[];
  deletes: SyncFileSnapshot[];
  unchanged: SyncFileSnapshot[];
}

const STATE_FILE = process.env.VERCEL
  ? path.join(os.tmpdir(), "gestao-academica-pucpr", "sync-state.json")
  : path.resolve(__dirname, "../saida/sync-state.json");

export function computeSnapshotDiff(
  previous: Record<string, SyncFileSnapshot>,
  remoteFiles: RemoteFileDescriptor[]
): SnapshotDiff {
  const inserts: RemoteFileDescriptor[] = [];
  const updates: RemoteFileDescriptor[] = [];
  const unchanged: SyncFileSnapshot[] = [];
  const remoteKeys = new Set<string>();

  for (const rf of remoteFiles) {
    const key = `${rf.repo}::${rf.path}`;
    remoteKeys.add(key);
    const existing = previous[key];
    if (!existing) {
      inserts.push(rf);
    } else if (existing.sha !== rf.sha) {
      updates.push(rf);
    } else {
      unchanged.push(existing);
    }
  }

  const deletes: SyncFileSnapshot[] = [];
  for (const [key, snap] of Object.entries(previous)) {
    if (!remoteKeys.has(key)) {
      deletes.push(snap);
    }
  }

  return { inserts, updates, deletes, unchanged };
}

export function loadSyncState(repositorios: string[], intervaloMinutos: number): SyncState {
  if (fs.existsSync(STATE_FILE)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(STATE_FILE, "utf8")) as SyncState;
      return {
        ...parsed,
        status: "idle",
        repositorios,
        intervaloMinutos,
      };
    } catch {
      // fall through to fresh state
    }
  }
  return {
    status: "idle",
    repositorios,
    intervaloMinutos,
    lastSyncAt: null,
    nextSyncAt: null,
    lastError: null,
    fileSnapshots: {},
    planos: [],
    revisoes: [],
    changelog: [],
  };
}

export function saveSyncState(state: SyncState): void {
  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), "utf8");
}

export function buildRevisoesFromSnapshots(snapshots: Record<string, SyncFileSnapshot>): RevisaoCatalogItem[] {
  const items: RevisaoCatalogItem[] = [];
  for (const snap of Object.values(snapshots)) {
    if (snap.kind !== "media") continue;
    const parsed = parseRevisaoFilename(snap.path);
    const cached = readCachedExtraction(snap.repo, snap.path);
    const id = Buffer.from(`${snap.repo}|${snap.path}`).toString("base64url").slice(0, 20);
    items.push({
      ...parsed,
      id,
      caminho: snap.path,
      sha: snap.sha,
      tamanhoBytes: snap.size,
      mimeType: SUPPORTED_MEDIA_MIMES[parsed.extensao] || "video/mp4",
      repo: snap.repo,
      branch: snap.branch,
      modo: "real",
      mediaUrl: `/api/revisoes/media?modo=real&repo=${encodeURIComponent(snap.repo)}&branch=${encodeURIComponent(snap.branch)}&caminho=${encodeURIComponent(snap.path)}`,
      possuiCache: Boolean(cached),
      versaoAtualizada: Boolean(cached && snap.sha && cached.sha !== snap.sha),
    });
  }
  return items.sort((a, b) => a.tituloExibicao.localeCompare(b.tituloExibicao));
}
