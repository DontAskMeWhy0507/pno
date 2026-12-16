import React, { useState, useRef } from "react";
import { useRouter } from "next/router";
import { signIn } from "next-auth/react";
import JSZip from "jszip";
import * as fzstd from "fzstd";
import { Modal } from "@pno/components/modal";
import { MAX_PACK_COUNT, PACK_TARGET_BYTES } from "@pno/lib/src/anki/media-pack";
import { decodeProtobufMedia } from "@pno/lib/src/anki/protobuf-media";
import {
  detectAnkiMediaContentType,
  packWorkerMediaBatch,
  type WorkerBatchFileInput,
} from "@pno/lib/src/anki/worker-batch";
import { api } from "@pno/trpc";
import {
  enqueueAnkiPackUpload,
  type EnqueueAnkiPackUploadParams,
  type PackUploadPlan,
} from "../lib/anki-media-pack-uploader";
import {
  Button,
  ButtonGroup,
  Checkbox,
  Stack,
  Text,
  Progress,
  Box,
  HStack,
  Icon,
  Divider,
  useColorModeValue,
  useToast,
} from "@chakra-ui/react";
import {
  IconUpload,
  IconFileZip,
  IconAlertCircle,
  IconBrandGoogleDrive,
} from "@tabler/icons-react";
import { effectChannel } from "../events/effects";
import { broadcastSync } from "../lib/sync-bus";

const MAX_BROWSER_APKG_MB = 500;
const MAX_DRIVE_APKG_MB = 150;
const INLINE_PAYLOAD_THRESHOLD_BYTES = 2.5 * 1024 * 1024;

function uint8ArrayToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return window.btoa(binary);
}

async function fetchWithRetry<T>(
  fn: () => Promise<T>,
  attempts = 3,
  delays = [500, 1500, 3000],
): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (attempt < attempts - 1) {
        await new Promise((r) => setTimeout(r, delays[attempt] ?? 1500));
      }
    }
  }
  throw lastErr;
}

export interface ImportFromAnkiModalProps {
  isOpen: boolean;
  onClose: () => void;
}

interface DriveFileItem {
  id: string;
  name: string;
  sizeBytes: number;
  modifiedTime: string;
}

export const ImportFromAnkiModal: React.FC<ImportFromAnkiModalProps> = ({
  isOpen,
  onClose,
}) => {
  const router = useRouter();
  const toast = useToast();
  const utils = api.useUtils();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const pendingPackUploadRef = useRef<EnqueueAnkiPackUploadParams | null>(null);
  const importInFlightRef = useRef(false);

  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [importProgress, setImportProgress] = useState(true);
  const [error, setError] = useState<string>("");
  const [loading, setLoading] = useState(false);
  const [progressMsg, setProgressMsg] = useState("");
  const [driveFiles, setDriveFiles] = useState<DriveFileItem[] | null>(null);
  const [driveLoading, setDriveLoading] = useState(false);
  const [driveNeedsConsent, setDriveNeedsConsent] = useState(false);

  const dropzoneBg = useColorModeValue("gray.50", "gray.900");
  const borderColor = useColorModeValue("gray.300", "gray.700");
  const secondaryText = useColorModeValue("gray.600", "gray.400");
  const driveRowHoverBg = useColorModeValue("gray.100", "gray.800");

  const onImportSuccess = async (data: {
    createdSetId?: string;
    termsCount?: number;
    schedulesImported?: number;
    revlogsImported?: number;
  }) => {
    const queuedPackJob = pendingPackUploadRef.current;
    pendingPackUploadRef.current = null;
    if (queuedPackJob) {
      enqueueAnkiPackUpload(queuedPackJob);
    }

    importInFlightRef.current = false;
    setLoading(false);
    setProgressMsg("Import complete!");
    effectChannel.emit("prepareConfetti");
    effectChannel.emit("confetti");

    if (typeof data.termsCount === "number") {
      const progressSummary =
        (data.schedulesImported ?? 0) > 0 || (data.revlogsImported ?? 0) > 0
          ? ` (${data.schedulesImported ?? 0} scheduled cards, ${data.revlogsImported ?? 0} review logs)`
          : "";
      toast({
        title: `Imported ${data.termsCount} cards${progressSummary}`,
        description: queuedPackJob
          ? "You can start studying now — audio & images are syncing in the background at the bottom right."
          : undefined,
        status: "success",
        duration: 5000,
      });
    }

    broadcastSync("quiz", data.createdSetId);
    await Promise.all([
      utils.anki.getDeckTree.invalidate(),
      utils.recent.get.invalidate(),
    ]);
    resetState();
    onClose();
    if (data.createdSetId) {
      await router.push(`/${data.createdSetId}`);
    }
  };
  const onImportError = (err: { message?: string }) => {
    pendingPackUploadRef.current = null;
    importInFlightRef.current = false;
    setLoading(false);
    const msg = err.message || "";
    if (msg.includes("DRIVE_NEEDS_CONSENT") || msg.includes("DRIVE_NO_ACCOUNT")) {
      setDriveFiles(null);
      setDriveNeedsConsent(true);
      setError("");
      return;
    }
    setError(msg || "Failed to import Anki package. Please try again.");
  };

  const importMutation = api.anki.importPackage.useMutation({
    onSuccess: onImportSuccess,
    onError: onImportError,
  });

  const driveImportMutation = api.anki.importFromDrive.useMutation({
    onSuccess: onImportSuccess,
    onError: onImportError,
  });

  const driveListQuery = api.anki.listDriveDecks.useQuery(
    {},
    { enabled: false, retry: false },
  );

  const handleLoadDriveFiles = async () => {
    setError("");
    setDriveNeedsConsent(false);
    setDriveLoading(true);
    const res = await driveListQuery.refetch();
    setDriveLoading(false);
    if (res.error) {
      const msg = res.error.message || "";
      if (msg.includes("DRIVE_NEEDS_CONSENT") || msg.includes("DRIVE_NO_ACCOUNT")) {
        setDriveNeedsConsent(true);
      } else {
        setError(msg || "Could not load your Google Drive files.");
      }
      return;
    }
    setDriveFiles(res.data?.files ?? []);
  };

  const handleDriveImport = (file: DriveFileItem) => {
    if (loading || importInFlightRef.current) return;
    const sizeMb = file.sizeBytes / (1024 * 1024);
    if (sizeMb > MAX_DRIVE_APKG_MB) {
      setError(
        `This file is ${sizeMb.toFixed(1)}MB. Google Drive import supports packages up to ${MAX_DRIVE_APKG_MB}MB (use device upload above for files up to ${MAX_BROWSER_APKG_MB}MB).`,
      );
      return;
    }
    importInFlightRef.current = true;
    setError("");
    setLoading(true);
    setProgressMsg(`Downloading "${file.name}" from Google Drive...`);
    driveImportMutation.mutate({
      fileId: file.id,
      fileName: file.name,
      importProgress,
    });
  };

  const acceptApkgFile = (file?: File | null) => {
    if (!file) return;
    setError("");
    const lower = file.name.toLowerCase();
    if (!lower.endsWith(".apkg") && !lower.endsWith(".colpkg")) {
      setError("Please select a valid Anki package (.apkg or .colpkg) file.");
      return;
    }
    setSelectedFile(file);
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    acceptApkgFile(e.target.files?.[0]);
  };

  const handleImport = async () => {
    if (!selectedFile || loading || importInFlightRef.current) return;

    const sizeMb = selectedFile.size / (1024 * 1024);
    if (sizeMb > MAX_BROWSER_APKG_MB) {
      setError(
        `This file is ${sizeMb.toFixed(1)}MB. Please select an Anki package under ${MAX_BROWSER_APKG_MB}MB.`,
      );
      return;
    }

    importInFlightRef.current = true;
    setLoading(true);
    setError("");
    setProgressMsg("Reading Anki package...");

    try {
      // Fast direct path for small packages (<= 2.5 MB)
      if (selectedFile.size <= INLINE_PAYLOAD_THRESHOLD_BYTES) {
        const bytes = new Uint8Array(await selectedFile.arrayBuffer());
        const base64 = uint8ArrayToBase64(bytes);
        setProgressMsg("Parsing decks, cards, and media...");
        importMutation.mutate({
          fileBase64: base64,
          fileName: selectedFile.name,
          importProgress,
        });
        return;
      }

      // Smart client-side split for large packages (> 2.5 MB up to 500 MB)
      setProgressMsg("Unpacking large Anki archive in browser...");
      const zip = await JSZip.loadAsync(selectedFile);

      // Parse media manifest (JSON or Anki 2.1.50+ Zstd/Protobuf)
      let mediaMap: Record<string, string> = {};
      const mediaEntry = zip.file("media");
      if (mediaEntry) {
        let mediaBytes = await mediaEntry.async("uint8array");
        if (
          mediaBytes.length >= 4 &&
          mediaBytes[0] === 0x28 &&
          mediaBytes[1] === 0xb5 &&
          mediaBytes[2] === 0x2f &&
          mediaBytes[3] === 0xfd
        ) {
          mediaBytes = fzstd.decompress(mediaBytes);
        }
        const text = new TextDecoder("utf-8", { fatal: false }).decode(
          mediaBytes,
        );
        if (text.trim().startsWith("{")) {
          try {
            mediaMap = JSON.parse(text) as Record<string, string>;
          } catch {
            mediaMap = decodeProtobufMedia(mediaBytes);
          }
        } else {
          mediaMap = decodeProtobufMedia(mediaBytes);
        }
      }

      // Upload media files in parallel batches (3 concurrent workers, <= 45 files or 2 MB per batch)
      const importId = `${Date.now().toString(36)}${Math.random()
        .toString(36)
        .slice(2, 8)}`;
      let resolvedMediaBase: string | undefined;

      // Deduplicate by sanitized filename so identical media aren't uploaded repeatedly
      const dedupedEntries: Array<[string, string]> = [];
      const seenNames = new Set<string>();
      for (const [entryId, rawName] of Object.entries(mediaMap)) {
        const clean =
          rawName
            .replace(/\\/g, "/")
            .split("/")
            .pop()
            ?.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
            .slice(0, 180) || "media";
        if (!seenNames.has(clean)) {
          seenNames.add(clean);
          dedupedEntries.push([entryId, rawName]);
        }
      }

      if (dedupedEntries.length > 0) {
        const estimatedTotalBytes = Math.max(
          selectedFile.size,
          dedupedEntries.length * 1024,
        );

        // Fast Pack-Archive path: create deck + progress (~5s) first, then sync ~9 pack blobs in background
        try {
          const estPackCount = Math.min(
            MAX_PACK_COUNT,
            Math.max(
              2,
              Math.ceil(estimatedTotalBytes / PACK_TARGET_BYTES) + 4,
            ),
          );
          const packResp = await fetch("/api/anki/presign-pack", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              importId,
              estimatedTotalBytes,
              packCount: estPackCount,
            }),
          });
          if (packResp.ok) {
            const packData = (await packResp.json()) as
              | ({ mode: "pack" } & PackUploadPlan)
              | { mode: "legacy"; reason?: string };

            if (packData.mode === "pack") {
              setProgressMsg("Preparing Anki database & learning progress...");
              const miniZip = new JSZip();
              for (const colName of [
                "collection.anki21b",
                "collection.anki21",
                "collection.anki2",
              ]) {
                const entry = zip.file(colName);
                if (entry) {
                  miniZip.file(colName, await entry.async("uint8array"));
                }
              }

              const miniZipBytes = await miniZip.generateAsync({
                type: "uint8array",
                compression: "DEFLATE",
                compressionOptions: { level: 6 },
              });

              pendingPackUploadRef.current = {
                zip,
                dedupedEntries,
                packPlan: {
                  importId: packData.importId,
                  mediaBase: packData.mediaBase,
                  indexUploadUrl: packData.indexUploadUrl,
                  packUploadUrls: packData.packUploadUrls,
                },
                deckTitle: selectedFile.name,
                totalEstimatedBytes: estimatedTotalBytes,
              };

              if (miniZipBytes.byteLength > INLINE_PAYLOAD_THRESHOLD_BYTES) {
                setProgressMsg("Uploading collection database...");
                const presignResp = await fetch("/api/anki/presign-collection", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ importId }),
                });
                if (presignResp.ok) {
                  const presignData = (await presignResp.json()) as
                    | { mode: "presigned"; uploadUrl: string; objectKey: string }
                    | { mode: "inline" };
                  if (presignData.mode === "presigned") {
                    await fetchWithRetry(async () => {
                      const putResp = await fetch(presignData.uploadUrl, {
                        method: "PUT",
                        headers: { "Content-Type": "application/zip" },
                        body: miniZipBytes.slice().buffer,
                      });
                      if (!putResp.ok) {
                        throw new Error(
                          `Collection upload failed (${putResp.status}).`,
                        );
                      }
                    });
                    setProgressMsg(
                      "Importing decks, cards, and learning progress...",
                    );
                    importMutation.mutate({
                      collectionObjectKey: presignData.objectKey,
                      fileName: selectedFile.name,
                      mediaBaseOverride: packData.mediaBase,
                      importProgress,
                    });
                    return;
                  }
                }
              }

              setProgressMsg("Importing decks, cards, and learning progress...");
              importMutation.mutate({
                fileBase64: uint8ArrayToBase64(miniZipBytes),
                fileName: selectedFile.name,
                mediaBaseOverride: packData.mediaBase,
                importProgress,
              });
              return;
            }
          }
        } catch {
          pendingPackUploadRef.current = null;
          // Fall back seamlessly to legacy upload path below
        }

        const uploadStartMs = performance.now();
        let uploadedFilesCount = 0;
        let uploadedRawBytes = 0;
        const totalFilesToUpload = dedupedEntries.length;

        const formatProgress = () => {
          const elapsedSec = Math.max(
            0.1,
            (performance.now() - uploadStartMs) / 1000,
          );
          const mbPerSec = uploadedRawBytes / (1024 * 1024) / elapsedSec;
          return `Uploading media (${uploadedFilesCount}/${totalFilesToUpload} files · ${mbPerSec.toFixed(1)} MB/s · ${elapsedSec.toFixed(1)}s)...`;
        };

        const decompressEntryBytes = async (entryId: string) => {
          const entry = zip.file(entryId);
          if (!entry) return null;
          let bytes = await entry.async("uint8array");
          if (
            bytes.length >= 4 &&
            bytes[0] === 0x28 &&
            bytes[1] === 0xb5 &&
            bytes[2] === 0x2f &&
            bytes[3] === 0xfd
          ) {
            try {
              bytes = fzstd.decompress(bytes);
            } catch {
              // Keep original bytes if zstd frame is non-standard
            }
          }
          return bytes;
        };

        type PresignResponse =
          | {
              mode: "worker";
              workerUrl: string;
              token: string;
              mediaBase: string;
              maxBatchFiles: number;
              maxBatchBytes: number;
            }
          | {
              mode: "presigned";
              mediaBase: string;
              uploads: {
                name: string;
                safeName: string;
                url: string;
                contentType: string;
              }[];
            }
          | {
              mode: "batch";
              forceBackup: boolean;
              reason: string;
              errorMessage?: string;
            };

        const requestPresignChunk = async (
          filenames: string[],
          skipQuotaCheck: boolean,
          forcePresigned = false,
        ): Promise<PresignResponse> => {
          const resp = await fetch("/api/anki/presign-media", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              importId,
              filenames,
              estimatedTotalBytes,
              estimatedTotalObjects: dedupedEntries.length,
              skipQuotaCheck,
              forcePresigned,
            }),
          });
          if (!resp.ok) {
            return {
              mode: "batch",
              forceBackup: false,
              reason: `PRESIGN_HTTP_${resp.status}`,
            };
          }
          return (await resp.json()) as PresignResponse;
        };

        setProgressMsg(
          `Preparing ${totalFilesToUpload} media files for fast upload...`,
        );

        let directSucceeded = false;
        let forceBatchBackup = false;

        try {
          const PRESIGN_CHUNK = 400;
          const firstNames = dedupedEntries
            .slice(0, PRESIGN_CHUNK)
            .map(([, realName]) => realName);
          let activePlan = await requestPresignChunk(firstNames, false);

          if (activePlan.mode === "worker") {
            const workerUrl = activePlan.workerUrl;
            const workerToken = activePlan.token;
            const workerMediaBase = activePlan.mediaBase;
            const maxFiles = Math.max(1, activePlan.maxBatchFiles || 40);
            const maxBytes = Math.max(100_000, activePlan.maxBatchBytes || 2_500_000);

            const slices: Array<Array<[string, string]>> = [];
            for (let i = 0; i < dedupedEntries.length; i += maxFiles) {
              slices.push(dedupedEntries.slice(i, i + maxFiles));
            }

            const uploadWorkerSlice = async (slice: Array<[string, string]>) => {
              const items: WorkerBatchFileInput[] = [];
              for (const [entryId, rawName] of slice) {
                const rawBytes = await decompressEntryBytes(entryId);
                if (!rawBytes) continue;
                items.push({
                  name: rawName,
                  contentType: detectAnkiMediaContentType(rawName),
                  bytes: rawBytes,
                });
              }
              if (items.length === 0) return;

              const subBatches: WorkerBatchFileInput[][] = [];
              let currentSub: WorkerBatchFileInput[] = [];
              let currentSubBytes = 0;
              for (const item of items) {
                if (
                  currentSub.length > 0 &&
                  currentSubBytes + item.bytes.byteLength > maxBytes
                ) {
                  subBatches.push(currentSub);
                  currentSub = [];
                  currentSubBytes = 0;
                }
                currentSub.push(item);
                currentSubBytes += item.bytes.byteLength;
              }
              if (currentSub.length > 0) subBatches.push(currentSub);

              for (const sub of subBatches) {
                const packed = packWorkerMediaBatch(workerToken, sub);
                await fetchWithRetry(
                  async () => {
                    const postResp = await fetch(workerUrl, {
                      method: "POST",
                      headers: { "Content-Type": "text/plain" },
                      body: packed.slice().buffer,
                    });
                    if (!postResp.ok) {
                      throw new Error(`Worker batch failed (${postResp.status})`);
                    }
                  },
                  3,
                  [300, 1000, 2500],
                );
                const subBytes = sub.reduce(
                  (sum, item) => sum + item.bytes.byteLength,
                  0,
                );
                uploadedFilesCount += sub.length;
                uploadedRawBytes += subBytes;
                setProgressMsg(formatProgress());
              }
            };

            let workerProbeOk = false;
            try {
              if (slices.length > 0) {
                await uploadWorkerSlice(slices[0]!);
              }
              workerProbeOk = true;
            } catch {
              workerProbeOk = false;
              uploadedFilesCount = 0;
              uploadedRawBytes = 0;
            }

            if (workerProbeOk) {
              const WORKER_CONCURRENCY = 6;
              const remainingSlices = slices.slice(1);
              let nextSliceIdx = 0;
              const workers = Array.from(
                { length: Math.min(WORKER_CONCURRENCY, remainingSlices.length) },
                async () => {
                  while (nextSliceIdx < remainingSlices.length) {
                    const idx = nextSliceIdx++;
                    const slice = remainingSlices[idx];
                    if (slice) {
                      await uploadWorkerSlice(slice);
                    }
                  }
                },
              );
              await Promise.all(workers);
              resolvedMediaBase = workerMediaBase;
              directSucceeded = true;
            } else {
              // Fall back seamlessly to Presigned PUT -> Server Batch if Worker probe fails
              activePlan = await requestPresignChunk(firstNames, true, true);
            }
          }

          if (!directSucceeded && activePlan.mode === "batch") {
            forceBatchBackup = Boolean(activePlan.forceBackup);
          } else if (
            !directSucceeded &&
            activePlan.mode === "presigned" &&
            activePlan.uploads.length > 0
          ) {
            const firstEntry = dedupedEntries[0]!;
            const firstUpload = activePlan.uploads[0]!;
            const firstBytes = await decompressEntryBytes(firstEntry[0]);

            // Probe entry #0 directly against R2 before fanning out all chunks
            let probeOk = false;
            if (firstBytes) {
              try {
                const probeResp = await fetch(firstUpload.url, {
                  method: "PUT",
                  headers: { "Content-Type": firstUpload.contentType },
                  body: firstBytes.slice().buffer,
                });
                probeOk = probeResp.ok;
              } catch {
                probeOk = false;
              }
            } else {
              probeOk = true;
            }

            if (probeOk) {
              resolvedMediaBase = activePlan.mediaBase;
              uploadedFilesCount = 1;
              uploadedRawBytes += firstBytes?.byteLength ?? 0;
              setProgressMsg(formatProgress());

              type PresignedTarget = (typeof activePlan.uploads)[number];
              const totalChunks = Math.ceil(
                dedupedEntries.length / PRESIGN_CHUNK,
              );
              const chunkPromises = new Map<number, Promise<PresignedTarget[]>>();
              chunkPromises.set(0, Promise.resolve(activePlan.uploads));

              const getChunkTargets = (
                chunkIdx: number,
              ): Promise<PresignedTarget[]> => {
                const existing = chunkPromises.get(chunkIdx);
                if (existing) return existing;

                const offset = chunkIdx * PRESIGN_CHUNK;
                const chunkNames = dedupedEntries
                  .slice(offset, offset + PRESIGN_CHUNK)
                  .map(([, realName]) => realName);

                const p = fetchWithRetry(
                  async () => {
                    const chunkRes = await requestPresignChunk(
                      chunkNames,
                      true,
                      true,
                    );
                    if (chunkRes.mode !== "presigned") {
                      throw new Error(
                        chunkRes.mode === "batch"
                          ? chunkRes.errorMessage || "Presign failed mid-stream"
                          : "Presign failed mid-stream",
                      );
                    }
                    return chunkRes.uploads;
                  },
                  3,
                  [300, 1000, 2500],
                );
                chunkPromises.set(chunkIdx, p);
                return p;
              };

              // Prefetch remaining presigned chunks in the background (3 concurrent)
              // while upload workers immediately start on chunk 0.
              let nextPrefetchChunk = 1;
              const PREFETCH_CONCURRENCY = 3;
              const prefetchPromise = Promise.all(
                Array.from(
                  {
                    length: Math.min(
                      PREFETCH_CONCURRENCY,
                      Math.max(0, totalChunks - 1),
                    ),
                  },
                  async () => {
                    while (nextPrefetchChunk < totalChunks) {
                      const cIdx = nextPrefetchChunk++;
                      await getChunkTargets(cIdx);
                    }
                  },
                ),
              );

              const DIRECT_CONCURRENCY = 48;
              let nextIdx = 1;
              const workers = Array.from(
                {
                  length: Math.min(
                    DIRECT_CONCURRENCY,
                    Math.max(0, dedupedEntries.length - 1),
                  ),
                },
                async () => {
                  while (nextIdx < dedupedEntries.length) {
                    const idx = nextIdx++;
                    const entryPair = dedupedEntries[idx];
                    if (!entryPair) continue;

                    const chunkIdx = Math.floor(idx / PRESIGN_CHUNK);
                    const inChunkIdx = idx % PRESIGN_CHUNK;
                    const chunkTargets = await getChunkTargets(chunkIdx);
                    const uploadTarget = chunkTargets[inChunkIdx];
                    if (!uploadTarget) continue;

                    const rawBytes = await decompressEntryBytes(entryPair[0]);
                    if (rawBytes) {
                      await fetchWithRetry(
                        async () => {
                          const putResp = await fetch(uploadTarget.url, {
                            method: "PUT",
                            headers: {
                              "Content-Type": uploadTarget.contentType,
                            },
                            body: rawBytes.slice().buffer,
                          });
                          if (!putResp.ok) {
                            throw new Error(
                              `Direct upload failed (${putResp.status}) for ${uploadTarget.safeName}`,
                            );
                          }
                        },
                        3,
                        [250, 800, 2000],
                      );
                      uploadedRawBytes += rawBytes.byteLength;
                    }
                    uploadedFilesCount += 1;
                    if (
                      uploadedFilesCount % 25 === 0 ||
                      uploadedFilesCount === totalFilesToUpload
                    ) {
                      setProgressMsg(formatProgress());
                    }
                  }
                },
              );
              await Promise.all([prefetchPromise, ...workers]);
              directSucceeded = true;
            }
          }
        } catch {
          // Probe or presigned direct upload failed -> fall back cleanly to server batch upload
          directSucceeded = false;
          uploadedFilesCount = 0;
          uploadedRawBytes = 0;
        }

        if (!directSucceeded) {
          type UploadBatchItem = { name: string; base64: string };
          const maxBatchBytes = 2.0 * 1024 * 1024;
          const maxBatchFiles = 45;
          const SLICE_SIZE = 35;

          const entrySlices: Array<Array<[string, string]>> = [];
          for (let i = 0; i < dedupedEntries.length; i += SLICE_SIZE) {
            entrySlices.push(dedupedEntries.slice(i, i + SLICE_SIZE));
          }

          if (entrySlices.length > 0) {
            const batchStartMs = performance.now();
            uploadedFilesCount = 0;
            let batchUploadedBytes = 0;

            const postBatch = async (
              batch: UploadBatchItem[],
              opts: {
                estimatedBytes?: number;
                estimatedObjects?: number;
                skipQuotaCheck?: boolean;
                forceBackup?: boolean;
              },
            ) =>
              fetchWithRetry(async () => {
                const resp = await fetch("/api/anki/upload-media-batch", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({
                    importId,
                    files: batch,
                    estimatedTotalBytes: opts.estimatedBytes,
                    estimatedTotalObjects: opts.estimatedObjects,
                    skipQuotaCheck: opts.skipQuotaCheck,
                    forceBackup: opts.forceBackup,
                  }),
                });
                if (!resp.ok) {
                  const errBody = (await resp.json().catch(() => null)) as {
                    error?: string;
                  } | null;
                  throw new Error(
                    errBody?.error
                      ? `Media batch upload failed (${resp.status}): ${errBody.error}`
                      : `Media batch upload failed (${resp.status}). Please retry or check storage settings.`,
                  );
                }
                const data = (await resp.json()) as {
                  mediaBase?: string | null;
                  provider?: "s3" | "github" | "local";
                };
                if (data.mediaBase) resolvedMediaBase = data.mediaBase;
                uploadedFilesCount += batch.length;
                batchUploadedBytes += batch.reduce(
                  (sum, item) => sum + Math.floor((item.base64.length * 3) / 4),
                  0,
                );
                const elapsedSec = Math.max(
                  0.1,
                  (performance.now() - batchStartMs) / 1000,
                );
                const mbPerSec = batchUploadedBytes / (1024 * 1024) / elapsedSec;
                setProgressMsg(
                  `Uploading media (${uploadedFilesCount}/${totalFilesToUpload} files · ${mbPerSec.toFixed(1)} MB/s · ${elapsedSec.toFixed(1)}s)...`,
                );
                return data;
              });

            const encodeAndPostSlice = async (
              slice: Array<[string, string]>,
              opts: {
                estimatedBytes?: number;
                estimatedObjects?: number;
                skipQuotaCheck?: boolean;
                forceBackup?: boolean;
              },
            ) => {
              const subBatches: UploadBatchItem[][] = [];
              let currentSub: UploadBatchItem[] = [];
              let currentSubBytes = 0;

              for (const [entryId, realName] of slice) {
                const entry = zip.file(entryId);
                if (!entry) continue;
                const base64 = await entry.async("base64");
                const approxBytes = base64.length;
                if (approxBytes > 2.8 * 1024 * 1024) continue;

                if (
                  currentSub.length > 0 &&
                  (currentSub.length >= maxBatchFiles ||
                    currentSubBytes + approxBytes > maxBatchBytes)
                ) {
                  subBatches.push(currentSub);
                  currentSub = [];
                  currentSubBytes = 0;
                }
                currentSub.push({ name: realName, base64 });
                currentSubBytes += approxBytes;
              }
              if (currentSub.length > 0) subBatches.push(currentSub);

              let firstResult: {
                mediaBase?: string | null;
                provider?: "s3" | "github" | "local";
              } | null = null;
              for (let sIdx = 0; sIdx < subBatches.length; sIdx++) {
                const res = await postBatch(
                  subBatches[sIdx]!,
                  sIdx === 0
                    ? opts
                    : {
                        forceBackup: opts.forceBackup,
                        skipQuotaCheck: true,
                      },
                );
                if (!firstResult) firstResult = res;
              }
              return firstResult;
            };

            setProgressMsg(
              `Uploading media (0/${totalFilesToUpload} files)...`,
            );
            let firstRes: {
              mediaBase?: string | null;
              provider?: "s3" | "github" | "local";
            } | null = null;
            let nextSliceIdx = 0;
            while (nextSliceIdx < entrySlices.length && !firstRes) {
              firstRes = await encodeAndPostSlice(entrySlices[nextSliceIdx++]!, {
                estimatedBytes: estimatedTotalBytes,
                estimatedObjects: totalFilesToUpload,
                forceBackup: forceBatchBackup,
              });
            }
            const useBackupForRest =
              forceBatchBackup || firstRes?.provider === "github";

            // GitHub updates heads/main sequentially (1 worker) to prevent 409/422 conflicts; S3 uses 4 workers
            const remainingSlices = entrySlices.slice(nextSliceIdx);
            const CONCURRENCY = useBackupForRest ? 1 : 4;
            let workerIdx = 0;
            const workers = Array.from(
              { length: Math.min(CONCURRENCY, remainingSlices.length) },
              async () => {
                while (workerIdx < remainingSlices.length) {
                  const idx = workerIdx++;
                  const slice = remainingSlices[idx];
                  if (slice) {
                    await encodeAndPostSlice(slice, {
                      forceBackup: useBackupForRest,
                      skipQuotaCheck: !useBackupForRest,
                    });
                  }
                }
              },
            );
            await Promise.all(workers);
          }
        }
      }

      // Build lightweight collection-only .apkg zip
      setProgressMsg("Preparing Anki database & progress...");
      const miniZip = new JSZip();
      const colNames = [
        "collection.anki21b",
        "collection.anki21",
        "collection.anki2",
        ...(resolvedMediaBase ? [] : ["media"]),
      ];
      for (const colName of colNames) {
        const entry = zip.file(colName);
        if (entry) {
          miniZip.file(colName, await entry.async("uint8array"));
        }
      }

      const miniZipBytes = await miniZip.generateAsync({
        type: "uint8array",
        compression: "DEFLATE",
        compressionOptions: { level: 6 },
      });

      if (miniZipBytes.byteLength > INLINE_PAYLOAD_THRESHOLD_BYTES) {
        setProgressMsg("Uploading collection database...");
        const presignResp = await fetch("/api/anki/presign-collection", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ importId }),
        });
        if (presignResp.ok) {
          const presignData = (await presignResp.json()) as
            | { mode: "presigned"; uploadUrl: string; objectKey: string }
            | { mode: "inline" };
          if (presignData.mode === "presigned") {
            await fetchWithRetry(async () => {
              const putResp = await fetch(presignData.uploadUrl, {
                method: "PUT",
                headers: { "Content-Type": "application/zip" },
                body: miniZipBytes.slice().buffer,
              });
              if (!putResp.ok) {
                throw new Error(
                  `Collection upload failed (${putResp.status}).`,
                );
              }
            });
            setProgressMsg("Importing decks, cards, and learning progress...");
            importMutation.mutate({
              collectionObjectKey: presignData.objectKey,
              fileName: selectedFile.name,
              mediaBaseOverride: resolvedMediaBase,
              importProgress,
            });
            return;
          }
        }
      }

      setProgressMsg("Importing decks, cards, and learning progress...");
      importMutation.mutate({
        fileBase64: uint8ArrayToBase64(miniZipBytes),
        fileName: selectedFile.name,
        mediaBaseOverride: resolvedMediaBase,
        importProgress,
      });
    } catch (err: unknown) {
      importInFlightRef.current = false;
      setLoading(false);
      setError(err instanceof Error ? err.message : "Error processing file.");
    }
  };

  const resetState = () => {
    importInFlightRef.current = false;
    pendingPackUploadRef.current = null;
    setSelectedFile(null);
    setError("");
    setLoading(false);
    setProgressMsg("");
    setDriveFiles(null);
    setDriveNeedsConsent(false);
  };

  return (
    <Modal
      onClose={() => {
        if (!loading) {
          resetState();
          onClose();
        }
      }}
      isOpen={isOpen}
      size="xl"
    >
      <Modal.Overlay />
      <Modal.Content>
        <Modal.Body>
          <Modal.Heading>Import from Anki</Modal.Heading>
          <Stack spacing={4} mt={2}>
            <Text color={secondaryText} fontSize="sm">
              Upload an Anki deck package (<code>.apkg</code> or <code>.colpkg</code>, up to{" "}
              {MAX_BROWSER_APKG_MB} MB). Sub-decks, card templates, embedded audio, images,
              cloze deletions, and learning progress will be automatically preserved.
            </Text>

            <Box
              border="2px dashed"
              borderColor={borderColor}
              rounded="xl"
              p={6}
              bg={dropzoneBg}
              textAlign="center"
              cursor={loading ? "not-allowed" : "pointer"}
              onClick={() => !loading && fileInputRef.current?.click()}
              onDragOver={(e) => {
                e.preventDefault();
              }}
              onDrop={(e) => {
                e.preventDefault();
                if (!loading) acceptApkgFile(e.dataTransfer.files?.[0]);
              }}
              _hover={{ borderColor: "orange.400" }}
              transition="border-color 200ms ease, background-color 200ms ease"
            >
              <input
                ref={fileInputRef}
                type="file"
                accept=".apkg,.colpkg"
                style={{ display: "none" }}
                onChange={handleFileChange}
                disabled={loading}
              />
              <Stack align="center" spacing={2}>
                <Icon
                  as={selectedFile ? IconFileZip : IconUpload}
                  boxSize={10}
                  color={selectedFile ? "orange.400" : "gray.400"}
                />
                {selectedFile ? (
                  <>
                    <Text fontWeight={700}>{selectedFile.name}</Text>
                    <Text fontSize="xs" color={secondaryText}>
                      {(selectedFile.size / (1024 * 1024)).toFixed(2)} MB
                    </Text>
                  </>
                ) : (
                  <>
                    <Text fontWeight={600}>
                      Click or drag to select an .apkg or .colpkg file
                    </Text>
                    <Text fontSize="xs" color={secondaryText}>
                      Supports Anki 2.1 (Zstd), legacy packages, and heavy decks up to{" "}
                      {MAX_BROWSER_APKG_MB} MB
                    </Text>
                  </>
                )}
              </Stack>
            </Box>

            <Box>
              <Checkbox
                colorScheme="orange"
                isChecked={importProgress}
                onChange={(e) => setImportProgress(e.target.checked)}
                isDisabled={loading}
              >
                <Text fontSize="sm" fontWeight={600}>
                  Include scheduling &amp; review history
                </Text>
              </Checkbox>
              <Text fontSize="xs" color={secondaryText} pl={6} mt={0.5}>
                Preserves due dates, intervals, ease, suspended cards, and statistics
                charts when the file was exported with &ldquo;Include scheduling
                information&rdquo; or as a <code>.colpkg</code> backup.
              </Text>
            </Box>

            {!selectedFile && (
              <>
                <HStack>
                  <Divider />
                  <Text fontSize="xs" color={secondaryText} whiteSpace="nowrap">
                    or
                  </Text>
                  <Divider />
                </HStack>

                {driveFiles === null && !driveNeedsConsent && (
                  <Button
                    variant="outline"
                    leftIcon={<Icon as={IconBrandGoogleDrive} />}
                    onClick={handleLoadDriveFiles}
                    isLoading={driveLoading}
                    loadingText="Loading your Drive files..."
                    isDisabled={loading}
                  >
                    Import from Google Drive
                  </Button>
                )}

                {driveNeedsConsent && (
                  <Stack spacing={2}>
                    <Text fontSize="sm" color={secondaryText}>
                      To import from Google Drive, reconnect your Google account
                      and grant read-only Drive access.
                    </Text>
                    <Button
                      colorScheme="orange"
                      variant="outline"
                      leftIcon={<Icon as={IconBrandGoogleDrive} />}
                      onClick={() =>
                        void signIn(
                          "google",
                          {
                            callbackUrl: window.location.pathname,
                          },
                          {
                            scope:
                              "openid email profile https://www.googleapis.com/auth/drive.readonly",
                            access_type: "offline",
                            prompt: "consent",
                            include_granted_scopes: "true",
                          },
                        )
                      }
                    >
                      Reconnect Google
                    </Button>
                  </Stack>
                )}

                {driveFiles !== null && (
                  <Stack spacing={1}>
                    {driveFiles.length === 0 ? (
                      <Text fontSize="sm" color={secondaryText}>
                        No .apkg or .colpkg files found in your Google Drive.
                      </Text>
                    ) : (
                      driveFiles.map((f) => (
                        <Box
                          key={f.id}
                          px={3}
                          py={2}
                          rounded="lg"
                          border="1px solid"
                          borderColor={borderColor}
                          cursor={loading ? "not-allowed" : "pointer"}
                          _hover={{ bg: driveRowHoverBg }}
                          onClick={() => !loading && handleDriveImport(f)}
                        >
                          <HStack justify="space-between">
                            <Text fontSize="sm" fontWeight={600} noOfLines={1}>
                              {f.name}
                            </Text>
                            <Text
                              fontSize="xs"
                              color={secondaryText}
                              whiteSpace="nowrap"
                            >
                              {(f.sizeBytes / (1024 * 1024)).toFixed(1)} MB
                            </Text>
                          </HStack>
                          <Text fontSize="xs" color={secondaryText}>
                            {new Date(f.modifiedTime).toLocaleDateString()}
                          </Text>
                        </Box>
                      ))
                    )}
                    <Text fontSize="xs" color={secondaryText}>
                      Google Drive import supports up to {MAX_DRIVE_APKG_MB} MB. For
                      larger files (up to {MAX_BROWSER_APKG_MB} MB), upload directly from
                      your device above.
                    </Text>
                  </Stack>
                )}
              </>
            )}

            {loading && (
              <Stack spacing={2} py={2}>
                <Progress size="xs" isIndeterminate colorScheme="orange" rounded="full" />
                <Text fontSize="xs" color={secondaryText} textAlign="center">
                  {progressMsg}
                </Text>
              </Stack>
            )}

            {error && (
              <HStack color="red.500" fontSize="sm" align="start">
                <Icon as={IconAlertCircle} mt={0.5} />
                <Text>{error}</Text>
              </HStack>
            )}

            <ButtonGroup justifyContent="flex-end" pt={2}>
              <Button
                variant="ghost"
                onClick={() => {
                  resetState();
                  onClose();
                }}
                isDisabled={loading}
              >
                Cancel
              </Button>
              <Button
                colorScheme="orange"
                onClick={handleImport}
                isDisabled={!selectedFile || loading}
                isLoading={loading}
              >
                Import Deck
              </Button>
            </ButtonGroup>
          </Stack>
        </Modal.Body>
      </Modal.Content>
    </Modal>
  );
};

export default ImportFromAnkiModal;
