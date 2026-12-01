import type JSZip from "jszip";
import * as fzstd from "fzstd";

import {
  createMediaPackBuilder,
  PACK_TARGET_BYTES,
  type FlushedMediaPack,
} from "@pno/lib/src/anki/media-pack";

export type AnkiMediaSyncPhase = "idle" | "syncing" | "done" | "error";

export interface AnkiMediaSyncState {
  phase: AnkiMediaSyncPhase;
  importId: string | null;
  deckTitle: string;
  filesProcessed: number;
  totalFiles: number;
  packsUploaded: number;
  totalPacks: number;
  bytesUploaded: number;
  totalEstimatedBytes: number;
  mbPerSec: number;
  errorMessage: string | null;
  retryAvailable: boolean;
}

export interface PackUploadPlan {
  importId: string;
  mediaBase: string;
  indexUploadUrl: string;
  packUploadUrls: string[];
}

export interface EnqueueAnkiPackUploadParams {
  zip: JSZip;
  dedupedEntries: Array<[string, string]>;
  packPlan: PackUploadPlan;
  deckTitle: string;
  totalEstimatedBytes: number;
}

const PACK_UPLOAD_CONCURRENCY = 4;

const INITIAL_STATE: AnkiMediaSyncState = {
  phase: "idle",
  importId: null,
  deckTitle: "",
  filesProcessed: 0,
  totalFiles: 0,
  packsUploaded: 0,
  totalPacks: 0,
  bytesUploaded: 0,
  totalEstimatedBytes: 0,
  mbPerSec: 0,
  errorMessage: null,
  retryAvailable: false,
};

let currentState: AnkiMediaSyncState = { ...INITIAL_STATE };
let lastJobParams: EnqueueAnkiPackUploadParams | null = null;
let autoHideTimer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<(state: AnkiMediaSyncState) => void>();

function notify() {
  const snapshot = { ...currentState };
  listeners.forEach((cb) => cb(snapshot));
}

function beforeUnloadHandler(e: BeforeUnloadEvent) {
  if (currentState.phase === "syncing") {
    e.preventDefault();
    e.returnValue = "";
  }
}

function setBeforeUnloadActive(active: boolean) {
  if (typeof window === "undefined") return;
  window.removeEventListener("beforeunload", beforeUnloadHandler);
  if (active) {
    window.addEventListener("beforeunload", beforeUnloadHandler);
  }
}

export function getAnkiMediaSyncState(): AnkiMediaSyncState {
  return { ...currentState };
}

export function subscribeAnkiMediaSync(
  listener: (state: AnkiMediaSyncState) => void,
): () => void {
  listeners.add(listener);
  listener(getAnkiMediaSyncState());
  return () => {
    listeners.delete(listener);
  };
}

export function dismissAnkiMediaSync() {
  if (autoHideTimer) {
    clearTimeout(autoHideTimer);
    autoHideTimer = null;
  }
  lastJobParams = null;
  setBeforeUnloadActive(false);
  currentState = { ...INITIAL_STATE };
  notify();
}

async function fetchWithRetry<T>(
  fn: () => Promise<T>,
  attempts = 3,
  delays = [300, 1000, 2500],
): Promise<T> {
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (i < attempts - 1) {
        await new Promise((r) => setTimeout(r, delays[i] ?? 1500));
      }
    }
  }
  throw lastErr;
}

function maybeDecompressZstd(bytes: Uint8Array): Uint8Array {
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x28 &&
    bytes[1] === 0xb5 &&
    bytes[2] === 0x2f &&
    bytes[3] === 0xfd
  ) {
    try {
      return fzstd.decompress(bytes);
    } catch {
      return bytes;
    }
  }
  return bytes;
}

async function runPackUploadJob(params: EnqueueAnkiPackUploadParams) {
  if (autoHideTimer) {
    clearTimeout(autoHideTimer);
    autoHideTimer = null;
  }

  const { zip, dedupedEntries, packPlan, deckTitle, totalEstimatedBytes } =
    params;
  const estPacks = Math.min(
    packPlan.packUploadUrls.length,
    Math.max(1, Math.ceil(totalEstimatedBytes / PACK_TARGET_BYTES)),
  );
  const startMs = performance.now();

  currentState = {
    phase: "syncing",
    importId: packPlan.importId,
    deckTitle,
    filesProcessed: 0,
    totalFiles: dedupedEntries.length,
    packsUploaded: 0,
    totalPacks: estPacks,
    bytesUploaded: 0,
    totalEstimatedBytes,
    mbPerSec: 0,
    errorMessage: null,
    retryAvailable: false,
  };
  setBeforeUnloadActive(true);
  notify();

  try {
    const builder = createMediaPackBuilder(
      PACK_TARGET_BYTES,
      packPlan.packUploadUrls.length,
    );
    const inFlight = new Set<Promise<void>>();
    let packsDispatched = 0;

    const dispatchPack = async (pack: FlushedMediaPack) => {
      const uploadUrl = packPlan.packUploadUrls[pack.packIdx];
      if (!uploadUrl) {
        throw new Error(`Missing presigned URL for pack #${pack.packIdx}`);
      }
      packsDispatched = Math.max(packsDispatched, pack.packIdx + 1);
      if (packsDispatched > currentState.totalPacks) {
        currentState.totalPacks = packsDispatched;
      }

      const task = (async () => {
        await fetchWithRetry(async () => {
          const resp = await fetch(uploadUrl, {
            method: "PUT",
            headers: { "Content-Type": "application/octet-stream" },
            body: pack.bytes.slice().buffer,
          });
          if (!resp.ok) {
            throw new Error(`Pack #${pack.packIdx} upload failed (${resp.status})`);
          }
        });
        currentState.packsUploaded += 1;
        currentState.bytesUploaded += pack.bytes.byteLength;
        const elapsedSec = Math.max(0.1, (performance.now() - startMs) / 1000);
        currentState.mbPerSec =
          currentState.bytesUploaded / (1024 * 1024) / elapsedSec;
        notify();
      })();

      inFlight.add(task);
      void task.finally(() => inFlight.delete(task));

      if (inFlight.size >= PACK_UPLOAD_CONCURRENCY) {
        await Promise.race(inFlight);
      }
    };

    for (let i = 0; i < dedupedEntries.length; i++) {
      const [entryId, rawName] = dedupedEntries[i]!;
      const entry = zip.file(entryId);
      if (entry) {
        const rawBytes = maybeDecompressZstd(await entry.async("uint8array"));
        const flushed = builder.add(rawName, rawBytes);
        for (const pack of flushed) {
          await dispatchPack(pack);
        }
      }
      currentState.filesProcessed = i + 1;
      if ((i + 1) % 200 === 0 || i + 1 === dedupedEntries.length) {
        notify();
      }
    }

    const finished = builder.finish();
    if (finished.lastPack) {
      await dispatchPack(finished.lastPack);
    }
    currentState.totalPacks = Math.max(1, finished.totalPacks);
    notify();

    await Promise.all(inFlight);

    // Upload index.json LAST so every pack offset it references is guaranteed in R2
    await fetchWithRetry(async () => {
      const idxResp = await fetch(packPlan.indexUploadUrl, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(finished.manifest),
      });
      if (!idxResp.ok) {
        throw new Error(`Index upload failed (${idxResp.status})`);
      }
    });

    const elapsedSec = Math.max(0.1, (performance.now() - startMs) / 1000);
    currentState = {
      ...currentState,
      phase: "done",
      packsUploaded: finished.totalPacks,
      totalPacks: finished.totalPacks,
      mbPerSec: currentState.bytesUploaded / (1024 * 1024) / elapsedSec,
      errorMessage: null,
      retryAvailable: false,
    };
    lastJobParams = null;
    setBeforeUnloadActive(false);
    notify();

    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("ankiMediaSyncComplete", {
          detail: { importId: packPlan.importId },
        }),
      );
    }

    const completedImportId = packPlan.importId;
    autoHideTimer = setTimeout(() => {
      if (
        currentState.phase === "done" &&
        currentState.importId === completedImportId
      ) {
        dismissAnkiMediaSync();
      }
    }, 6000);
  } catch (err) {
    setBeforeUnloadActive(false);
    currentState = {
      ...currentState,
      phase: "error",
      errorMessage:
        err instanceof Error ? err.message : "Media background sync failed.",
      retryAvailable: Boolean(lastJobParams),
    };
    notify();
  }
}

export function enqueueAnkiPackUpload(params: EnqueueAnkiPackUploadParams) {
  lastJobParams = params;
  void runPackUploadJob(params);
}

export function retryLastAnkiPackUpload() {
  if (!lastJobParams || currentState.phase === "syncing") return;
  void runPackUploadJob(lastJobParams);
}
