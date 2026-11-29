import test from "node:test";
import assert from "node:assert/strict";
import { computeSnapshotDiff, type RemoteFileDescriptor, type SyncFileSnapshot } from "./sync-service";

test("computeSnapshotDiff detecta INSERT, UPDATE, DELETE e arquivos inalterados corretamente", () => {
  const previous: Record<string, SyncFileSnapshot> = {
    "isaquereis3-ui/Arquivos-HackatonPucPR::Planos de Ensino/POO.pdf": {
      key: "isaquereis3-ui/Arquivos-HackatonPucPR::Planos de Ensino/POO.pdf",
      repo: "isaquereis3-ui/Arquivos-HackatonPucPR",
      branch: "main",
      path: "Planos de Ensino/POO.pdf",
      sha: "sha-1",
      size: 1000,
      kind: "pdf",
      updatedAt: "2026-11-29T00:00:00.000Z",
    },
    "isaquereis3-ui/Arquivos-HackatonPucPR::Notas/notas_alunos_2026.xlsx": {
      key: "isaquereis3-ui/Arquivos-HackatonPucPR::Notas/notas_alunos_2026.xlsx",
      repo: "isaquereis3-ui/Arquivos-HackatonPucPR",
      branch: "main",
      path: "Notas/notas_alunos_2026.xlsx",
      sha: "sha-old",
      size: 2000,
      kind: "xlsx",
      updatedAt: "2026-11-29T00:00:00.000Z",
    },
    "isaquereis3-ui/Arquivos-HackatonPucPR::Planos de Ensino/Removido.pdf": {
      key: "isaquereis3-ui/Arquivos-HackatonPucPR::Planos de Ensino/Removido.pdf",
      repo: "isaquereis3-ui/Arquivos-HackatonPucPR",
      branch: "main",
      path: "Planos de Ensino/Removido.pdf",
      sha: "sha-del",
      size: 500,
      kind: "pdf",
      updatedAt: "2026-11-29T00:00:00.000Z",
    },
  };

  const remote: RemoteFileDescriptor[] = [
    {
      repo: "isaquereis3-ui/Arquivos-HackatonPucPR",
      branch: "main",
      path: "Planos de Ensino/POO.pdf",
      sha: "sha-1", // inalterado
      size: 1000,
      kind: "pdf",
    },
    {
      repo: "isaquereis3-ui/Arquivos-HackatonPucPR",
      branch: "main",
      path: "Notas/notas_alunos_2026.xlsx",
      sha: "sha-new", // UPDATE
      size: 2100,
      kind: "xlsx",
    },
    {
      repo: "isaquereis3-ui/Arquivos-HackatonPucPR",
      branch: "main",
      path: "Transcrição/POO_POLIMORFISMO.mp4",
      sha: "sha-ins", // INSERT
      size: 1500000,
      kind: "media",
    },
  ];

  const diff = computeSnapshotDiff(previous, remote);
  assert.equal(diff.unchanged.length, 1);
  assert.equal(diff.inserts.length, 1);
  assert.equal(diff.inserts[0].path, "Transcrição/POO_POLIMORFISMO.mp4");
  assert.equal(diff.updates.length, 1);
  assert.equal(diff.updates[0].path, "Notas/notas_alunos_2026.xlsx");
  assert.equal(diff.deletes.length, 1);
  assert.equal(diff.deletes[0].path, "Planos de Ensino/Removido.pdf");
});
