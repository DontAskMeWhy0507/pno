import React, { useMemo, useRef, useState } from "react";
import JSZip from "jszip";
import * as fzstd from "fzstd";
import {
  Badge,
  Box,
  Button,
  Card,
  CardBody,
  Checkbox,
  Container,
  Flex,
  FormControl,
  FormLabel,
  Heading,
  HStack,
  Icon,
  Progress,
  Select,
  SimpleGrid,
  Stack,
  Stat,
  StatHelpText,
  StatLabel,
  StatNumber,
  Table,
  Tbody,
  Td,
  Text,
  Th,
  Thead,
  Tr,
  useColorModeValue,
  useToast,
} from "@chakra-ui/react";
import {
  IconBolt,
  IconCheck,
  IconFileZip,
  IconPlayerPlay,
  IconPlayerStop,
  IconTrash,
  IconUpload,
} from "@tabler/icons-react";

import { HeadSeo } from "@pno/components/head-seo";
import { decodeProtobufMedia } from "@pno/lib/src/anki/protobuf-media";
import {
  detectAnkiMediaContentType,
  packWorkerMediaBatch,
  type WorkerBatchFileInput,
} from "@pno/lib/src/anki/worker-batch";

import { PageWrapper } from "../common/page-wrapper";
import { AuthedPage } from "../components/authed-page";
import { getLayout } from "../layouts/main-layout";

type UploadMode = "worker" | "presigned";
type SampleOption = "400" | "2000" | "5000" | "all";
type PresignStrategy = "pipelined" | "sequential";

interface LoadedArchive {
  fileName: string;
  fileSizeBytes: number;
  zip: JSZip;
  entries: Array<[string, string]>;
}

interface LatencySummary {
  min: number;
  median: number;
  p95: number;
  max: number;
}

interface LiveStats {
  uploadedFiles: number;
  targetFiles: number;
  uploadedBytes: number;
  elapsedSec: number;
  mbPerSec: number;
  filesPerSec: number;
  etaSec: number | null;
  projectedFullSec: number | null;
  errors: number;
  retries: number;
  statusText: string;
  latency: LatencySummary | null;
}

interface RunHistoryItem {
  id: string;
  mode: UploadMode;
  presignStrategy?: PresignStrategy;
  concurrency: number;
  batchSize: number;
  filesUploaded: number;
  totalMB: number;
  elapsedSec: number;
  mbPerSec: number;
  filesPerSec: number;
  projectedFullSec: number;
  errors: number;
  retries: number;
  latency: LatencySummary | null;
  cleanedUpCount: number | null;
  cancelled: boolean;
}

function summarizeLatencies(samples: number[]): LatencySummary | null {
  if (samples.length === 0) return null;
  const sorted = [...samples].sort((a, b) => a - b);
  return {
    min: sorted[0] ?? 0,
    median: sorted[Math.floor(sorted.length / 2)] ?? 0,
    p95: sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0,
    max: sorted[sorted.length - 1] ?? 0,
  };
}

function formatSec(sec: number | null): string {
  if (sec === null || !Number.isFinite(sec)) return "—";
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const mins = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  return `${mins}m ${rem}s`;
}

async function decompressZipEntry(
  zip: JSZip,
  entryId: string,
): Promise<Uint8Array | null> {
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
      // Keep original bytes if frame is non-standard
    }
  }
  return bytes;
}

const AnkiSpeedTestPage = () => {
  const toast = useToast();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const cancelledRef = useRef(false);

  const cardBg = useColorModeValue("white", "gray.800");
  const borderColor = useColorModeValue("gray.200", "gray.700");
  const mutedText = useColorModeValue("gray.600", "gray.400");
  const dropBg = useColorModeValue("gray.50", "gray.900");

  const [archive, setArchive] = useState<LoadedArchive | null>(null);
  const [parsingFile, setParsingFile] = useState(false);

  const [mode, setMode] = useState<UploadMode>("worker");
  const [presignStrategy, setPresignStrategy] =
    useState<PresignStrategy>("pipelined");
  const [sampleOption, setSampleOption] = useState<SampleOption>("2000");
  const [concurrency, setConcurrency] = useState<number>(8);
  const [workerBatchSize, setWorkerBatchSize] = useState<number>(40);
  const [autoCleanup, setAutoCleanup] = useState<boolean>(true);

  const [running, setRunning] = useState(false);
  const [cleaningUp, setCleaningUp] = useState(false);
  const [lastTestId, setLastTestId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string>("");
  const [live, setLive] = useState<LiveStats | null>(null);
  const [history, setHistory] = useState<RunHistoryItem[]>([]);

  const targetCount = useMemo(() => {
    if (!archive) return 0;
    if (sampleOption === "all") return archive.entries.length;
    return Math.min(archive.entries.length, Number(sampleOption));
  }, [archive, sampleOption]);

  const handleSelectFile = async (file?: File | null) => {
    if (!file) return;
    const lower = file.name.toLowerCase();
    if (!lower.endsWith(".apkg") && !lower.endsWith(".colpkg")) {
      setErrorMsg("Please select a valid .apkg or .colpkg file.");
      return;
    }

    setErrorMsg("");
    setParsingFile(true);
    try {
      const zip = await JSZip.loadAsync(file);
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

      const deduped: Array<[string, string]> = [];
      const seen = new Set<string>();
      for (const [entryId, rawName] of Object.entries(mediaMap)) {
        const clean =
          rawName
            .replace(/\\/g, "/")
            .split("/")
            .pop()
            ?.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
            .slice(0, 180) || "media";
        if (!seen.has(clean)) {
          seen.add(clean);
          deduped.push([entryId, rawName]);
        }
      }

      if (deduped.length === 0) {
        setErrorMsg("No media entries found inside this Anki package.");
      }
      setArchive({
        fileName: file.name,
        fileSizeBytes: file.size,
        zip,
        entries: deduped,
      });
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to inspect archive.",
      );
    } finally {
      setParsingFile(false);
    }
  };

  const callCleanup = async (testId: string): Promise<number | null> => {
    setCleaningUp(true);
    try {
      const resp = await fetch("/api/anki/speed-test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "cleanup", testId }),
      });
      if (!resp.ok) return null;
      const data = (await resp.json()) as { deletedCount?: number };
      return data.deletedCount ?? 0;
    } catch {
      return null;
    } finally {
      setCleaningUp(false);
    }
  };

  const handleStop = () => {
    cancelledRef.current = true;
    abortRef.current?.abort();
  };

  const handleManualCleanup = async () => {
    if (!lastTestId) return;
    const deleted = await callCleanup(lastTestId);
    if (deleted === null) {
      toast({
        title: "Cleanup failed",
        status: "error",
        duration: 2500,
      });
    } else {
      toast({
        title: `Deleted ${deleted} temporary objects from R2`,
        status: "success",
        duration: 2500,
      });
      setHistory((prev) =>
        prev.map((row) =>
          row.id === lastTestId && row.cleanedUpCount === null
            ? { ...row, cleanedUpCount: deleted }
            : row,
        ),
      );
    }
  };

  const runTest = async () => {
    if (!archive || archive.entries.length === 0) return;

    const testEntries = archive.entries.slice(0, targetCount);
    const totalFullCount = archive.entries.length;
    const testId = `${Date.now().toString(36)}_${Math.random()
      .toString(36)
      .slice(2, 7)}`;

    setLastTestId(testId);
    setErrorMsg("");
    setRunning(true);
    cancelledRef.current = false;
    const ac = new AbortController();
    abortRef.current = ac;

    let uploadedFiles = 0;
    let uploadedBytes = 0;
    let errors = 0;
    let retries = 0;
    const latencies: number[] = [];
    const startMs = performance.now();

    const updateProgress = (statusText: string) => {
      const elapsedSec = Math.max(0.05, (performance.now() - startMs) / 1000);
      const mbPerSec = uploadedBytes / (1024 * 1024) / elapsedSec;
      const filesPerSec = uploadedFiles / elapsedSec;
      const remaining = Math.max(0, testEntries.length - uploadedFiles);
      const etaSec = filesPerSec > 0 ? remaining / filesPerSec : null;
      const projectedFullSec =
        filesPerSec > 0 ? totalFullCount / filesPerSec : null;

      setLive({
        uploadedFiles,
        targetFiles: testEntries.length,
        uploadedBytes,
        elapsedSec,
        mbPerSec,
        filesPerSec,
        etaSec,
        projectedFullSec,
        errors,
        retries,
        statusText,
        latency: summarizeLatencies(latencies),
      });
    };

    const withRetry = async (fn: () => Promise<void>) => {
      const delays = [250, 800, 2000];
      for (let attempt = 0; attempt < 3; attempt++) {
        if (cancelledRef.current) return;
        try {
          await fn();
          return;
        } catch (err) {
          if (cancelledRef.current) return;
          if (attempt < 2) {
            retries += 1;
            await new Promise((r) => setTimeout(r, delays[attempt]));
          } else {
            errors += 1;
            throw err;
          }
        }
      }
    };

    try {
      updateProgress("Initializing upload session...");

      if (mode === "worker") {
        const initResp = await fetch("/api/anki/speed-test", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "init",
            mode: "worker",
            testId,
          }),
          signal: ac.signal,
        });
        const initData = (await initResp.json()) as
          | {
              mode: "worker";
              workerUrl: string;
              token: string;
              maxBatchFiles: number;
              maxBatchBytes: number;
            }
          | {
              mode: "batch" | "presigned";
              reason?: string;
              workerConfigured?: boolean;
              error?: string;
            };

        if (!initResp.ok || initData.mode !== "worker") {
          const reason =
            "reason" in initData && initData.reason
              ? initData.reason
              : "error" in initData && initData.error
                ? initData.error
                : `mode=${initData.mode}`;
          throw new Error(
            `Cloudflare Worker is not active in this environment (${reason}). Deploy to Vercel or configure MEDIA_WORKER_URL + MEDIA_WORKER_SECRET + R2 keys locally.`,
          );
        }

        const effectiveBatchSize = Math.min(
          workerBatchSize,
          Math.max(1, initData.maxBatchFiles || 40),
        );
        const maxBatchBytes = Math.max(
          100_000,
          initData.maxBatchBytes || 2_500_000,
        );

        const slices: Array<Array<[string, string]>> = [];
        for (let i = 0; i < testEntries.length; i += effectiveBatchSize) {
          slices.push(testEntries.slice(i, i + effectiveBatchSize));
        }

        let nextSlice = 0;
        const workers = Array.from(
          { length: Math.min(concurrency, slices.length) },
          async () => {
            while (nextSlice < slices.length && !cancelledRef.current) {
              const idx = nextSlice++;
              const slice = slices[idx];
              if (!slice) continue;

              const items: WorkerBatchFileInput[] = [];
              for (const [entryId, rawName] of slice) {
                if (cancelledRef.current) return;
                const bytes = await decompressZipEntry(archive.zip, entryId);
                if (!bytes) continue;
                items.push({
                  name: rawName,
                  contentType: detectAnkiMediaContentType(rawName),
                  bytes,
                });
              }
              if (items.length === 0) continue;

              const subBatches: WorkerBatchFileInput[][] = [];
              let cur: WorkerBatchFileInput[] = [];
              let curBytes = 0;
              for (const item of items) {
                if (
                  cur.length > 0 &&
                  curBytes + item.bytes.byteLength > maxBatchBytes
                ) {
                  subBatches.push(cur);
                  cur = [];
                  curBytes = 0;
                }
                cur.push(item);
                curBytes += item.bytes.byteLength;
              }
              if (cur.length > 0) subBatches.push(cur);

              for (const sub of subBatches) {
                if (cancelledRef.current) return;
                const packed = packWorkerMediaBatch(initData.token, sub);
                try {
                  await withRetry(async () => {
                    const t0 = performance.now();
                    const postResp = await fetch(initData.workerUrl, {
                      method: "POST",
                      headers: { "Content-Type": "text/plain" },
                      body: packed.slice().buffer,
                      signal: ac.signal,
                    });
                    if (!postResp.ok) {
                      throw new Error(`Worker HTTP ${postResp.status}`);
                    }
                    await postResp.arrayBuffer();
                    latencies.push(performance.now() - t0);
                  });
                  uploadedFiles += sub.length;
                  uploadedBytes += sub.reduce(
                    (s, item) => s + item.bytes.byteLength,
                    0,
                  );
                  updateProgress("Uploading batches via Cloudflare R2 Worker...");
                } catch {
                  // errors counted in withRetry
                }
              }
            }
          },
        );
        await Promise.all(workers);
      } else {
        const PRESIGN_CHUNK = 400;
        const requestPresignChunk = async (filenames: string[]) => {
          const resp = await fetch("/api/anki/speed-test", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              action: "init",
              mode: "presigned",
              testId,
              filenames,
            }),
            signal: ac.signal,
          });
          const data = (await resp.json()) as
            | {
                mode: "presigned";
                uploads: {
                  name: string;
                  safeName: string;
                  url: string;
                  contentType: string;
                }[];
              }
            | { mode: "batch"; reason?: string; error?: string };
          if (!resp.ok || data.mode !== "presigned") {
            const reason =
              "reason" in data && data.reason
                ? data.reason
                : "error" in data && data.error
                  ? data.error
                  : `HTTP ${resp.status}`;
            throw new Error(`Presign unavailable (${reason}).`);
          }
          return data.uploads;
        };

        const chunks: Array<Array<[string, string]>> = [];
        for (let i = 0; i < testEntries.length; i += PRESIGN_CHUNK) {
          chunks.push(testEntries.slice(i, i + PRESIGN_CHUNK));
        }

        if (presignStrategy === "sequential") {
          updateProgress(
            `Requesting ${chunks.length} sequential presigned chunks (simulating current path)...`,
          );
          const allTargets: Array<{
            entryId: string;
            url: string;
            contentType: string;
          }> = [];
          for (let cIdx = 0; cIdx < chunks.length; cIdx++) {
            if (cancelledRef.current) break;
            const ch = chunks[cIdx]!;
            const ups = await requestPresignChunk(ch.map(([, name]) => name));
            for (let i = 0; i < ch.length; i++) {
              const target = ups[i];
              if (target) {
                allTargets.push({
                  entryId: ch[i]![0],
                  url: target.url,
                  contentType: target.contentType,
                });
              }
            }
            updateProgress(
              `Presigned ${allTargets.length}/${testEntries.length} URLs (chunk ${cIdx + 1}/${chunks.length})...`,
            );
          }

          let nextIdx = 0;
          const workers = Array.from(
            { length: Math.min(concurrency, allTargets.length) },
            async () => {
              while (nextIdx < allTargets.length && !cancelledRef.current) {
                const idx = nextIdx++;
                const target = allTargets[idx];
                if (!target) continue;
                const rawBytes = await decompressZipEntry(
                  archive.zip,
                  target.entryId,
                );
                if (rawBytes) {
                  try {
                    await withRetry(async () => {
                      const t0 = performance.now();
                      const putResp = await fetch(target.url, {
                        method: "PUT",
                        headers: { "Content-Type": target.contentType },
                        body: rawBytes.slice().buffer,
                        signal: ac.signal,
                      });
                      if (!putResp.ok) {
                        throw new Error(`PUT HTTP ${putResp.status}`);
                      }
                      latencies.push(performance.now() - t0);
                    });
                    uploadedBytes += rawBytes.byteLength;
                  } catch {
                    // counted in withRetry
                  }
                }
                uploadedFiles += 1;
                if (
                  uploadedFiles % 10 === 0 ||
                  uploadedFiles === testEntries.length
                ) {
                  updateProgress("Uploading individual files via Presigned PUT...");
                }
              }
            },
          );
          await Promise.all(workers);
        } else {
          for (let cIdx = 0; cIdx < chunks.length; cIdx++) {
            if (cancelledRef.current) break;
            const ch = chunks[cIdx]!;
            updateProgress(
              `Presigning chunk ${cIdx + 1}/${chunks.length} and uploading...`,
            );
            const ups = await requestPresignChunk(ch.map(([, name]) => name));

            let nextIdx = 0;
            const workers = Array.from(
              { length: Math.min(concurrency, ch.length) },
              async () => {
                while (nextIdx < ch.length && !cancelledRef.current) {
                  const idx = nextIdx++;
                  const entryId = ch[idx]?.[0];
                  const target = ups[idx];
                  if (!entryId || !target) continue;
                  const rawBytes = await decompressZipEntry(
                    archive.zip,
                    entryId,
                  );
                  if (rawBytes) {
                    try {
                      await withRetry(async () => {
                        const t0 = performance.now();
                        const putResp = await fetch(target.url, {
                          method: "PUT",
                          headers: { "Content-Type": target.contentType },
                          body: rawBytes.slice().buffer,
                          signal: ac.signal,
                        });
                        if (!putResp.ok) {
                          throw new Error(`PUT HTTP ${putResp.status}`);
                        }
                        latencies.push(performance.now() - t0);
                      });
                      uploadedBytes += rawBytes.byteLength;
                    } catch {
                      // counted in withRetry
                    }
                  }
                  uploadedFiles += 1;
                  if (
                    uploadedFiles % 10 === 0 ||
                    uploadedFiles === testEntries.length
                  ) {
                    updateProgress(
                      `Uploading chunk ${cIdx + 1}/${chunks.length} via Presigned PUT...`,
                    );
                  }
                }
              },
            );
            await Promise.all(workers);
          }
        }
      }

      const finalElapsed = Math.max(0.05, (performance.now() - startMs) / 1000);
      const finalMbPerSec = uploadedBytes / (1024 * 1024) / finalElapsed;
      const finalFilesPerSec = uploadedFiles / finalElapsed;
      const projectedFullSec =
        finalFilesPerSec > 0 ? totalFullCount / finalFilesPerSec : 0;
      const finalLatency = summarizeLatencies(latencies);

      let cleanedUpCount: number | null = null;
      if (autoCleanup && uploadedFiles > 0) {
        updateProgress("Cleaning up temporary test objects from R2...");
        cleanedUpCount = await callCleanup(testId);
      }

      const statusLabel = cancelledRef.current
        ? "Stopped by user"
        : "Benchmark complete";
      setLive({
        uploadedFiles,
        targetFiles: testEntries.length,
        uploadedBytes,
        elapsedSec: finalElapsed,
        mbPerSec: finalMbPerSec,
        filesPerSec: finalFilesPerSec,
        etaSec: 0,
        projectedFullSec,
        errors,
        retries,
        statusText: statusLabel,
        latency: finalLatency,
      });

      setHistory((prev) => [
        {
          id: testId,
          mode,
          presignStrategy: mode === "presigned" ? presignStrategy : undefined,
          concurrency,
          batchSize: mode === "worker" ? workerBatchSize : 1,
          filesUploaded: uploadedFiles,
          totalMB: uploadedBytes / (1024 * 1024),
          elapsedSec: finalElapsed,
          mbPerSec: finalMbPerSec,
          filesPerSec: finalFilesPerSec,
          projectedFullSec,
          errors,
          retries,
          latency: finalLatency,
          cleanedUpCount,
          cancelled: cancelledRef.current,
        },
        ...prev,
      ]);
    } catch (err) {
      if (!cancelledRef.current) {
        setErrorMsg(
          err instanceof Error ? err.message : "Speed test failed.",
        );
      }
      if (autoCleanup && uploadedFiles > 0) {
        await callCleanup(testId);
      }
    } finally {
      setRunning(false);
      abortRef.current = null;
    }
  };

  return (
    <AuthedPage>
      <HeadSeo title="Anki Upload Speed Test" />
      <Container maxW="5xl" py={8}>
        <Stack spacing={6}>
          <Stack spacing={1}>
            <HStack>
              <Icon as={IconBolt} boxSize={6} color="orange.400" />
              <Heading size="lg">Anki Media Upload Speed Test</Heading>
              <Badge colorScheme="orange" variant="subtle">
                Lab / Benchmark
              </Badge>
            </HStack>
            <Text color={mutedText} fontSize="sm">
              Đo trực tiếp tốc độ upload thực tế lên Cloudflare R2 từ trình duyệt của bạn
              (so sánh <b>Cloudflare R2 Batch Worker</b> vs <b>Presigned PUT</b>) và tự động
              dọn sạch file test sau khi chạy xong.
            </Text>
          </Stack>

          {/* File Picker */}
          <Card bg={cardBg} borderWidth="1px" borderColor={borderColor} rounded="xl">
            <CardBody>
              <Box
                border="2px dashed"
                borderColor={borderColor}
                rounded="xl"
                p={6}
                bg={dropBg}
                textAlign="center"
                cursor={running ? "not-allowed" : "pointer"}
                onClick={() => !running && fileInputRef.current?.click()}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  if (!running) void handleSelectFile(e.dataTransfer.files?.[0]);
                }}
                _hover={{ borderColor: "orange.400" }}
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".apkg,.colpkg"
                  style={{ display: "none" }}
                  onChange={(e) => void handleSelectFile(e.target.files?.[0])}
                  disabled={running}
                />
                <Stack align="center" spacing={1.5}>
                  <Icon
                    as={archive ? IconFileZip : IconUpload}
                    boxSize={9}
                    color={archive ? "orange.400" : "gray.400"}
                  />
                  {parsingFile ? (
                    <Text fontWeight={600}>Reading archive media manifest...</Text>
                  ) : archive ? (
                    <>
                      <Text fontWeight={700}>{archive.fileName}</Text>
                      <Text fontSize="xs" color={mutedText}>
                        {(archive.fileSizeBytes / (1024 * 1024)).toFixed(2)} MB •{" "}
                        <b>{archive.entries.length.toLocaleString()}</b> deduped media
                        files ready for benchmark
                      </Text>
                    </>
                  ) : (
                    <>
                      <Text fontWeight={600}>
                        Chọn hoặc kéo thả file .apkg / .colpkg để đo tốc độ
                      </Text>
                      <Text fontSize="xs" color={mutedText}>
                        Không tạo deck trong database — chỉ test giải nén &amp; upload media
                      </Text>
                    </>
                  )}
                </Stack>
              </Box>
            </CardBody>
          </Card>

          {/* Controls */}
          <Card bg={cardBg} borderWidth="1px" borderColor={borderColor} rounded="xl">
            <CardBody>
              <Stack spacing={4}>
                <SimpleGrid columns={{ base: 1, sm: 2, md: 4 }} spacing={4}>
                  <FormControl>
                    <FormLabel fontSize="xs" fontWeight={700}>
                      Upload Mode
                    </FormLabel>
                    <Select
                      size="sm"
                      value={mode}
                      onChange={(e) => {
                        const next = e.target.value as UploadMode;
                        setMode(next);
                        setConcurrency(next === "worker" ? 8 : 24);
                      }}
                      isDisabled={running}
                    >
                      <option value="worker">Cloudflare R2 Worker (Batch)</option>
                      <option value="presigned">Presigned PUT (Individual)</option>
                    </Select>
                  </FormControl>

                  <FormControl>
                    <FormLabel fontSize="xs" fontWeight={700}>
                      Sample Size
                    </FormLabel>
                    <Select
                      size="sm"
                      value={sampleOption}
                      onChange={(e) =>
                        setSampleOption(e.target.value as SampleOption)
                      }
                      isDisabled={running}
                    >
                      <option value="400">400 files (Quick)</option>
                      <option value="2000">2,000 files (Recommended)</option>
                      <option value="5000">5,000 files (Stress)</option>
                      <option value="all">All files (Full deck)</option>
                    </Select>
                  </FormControl>

                  <FormControl>
                    <FormLabel fontSize="xs" fontWeight={700}>
                      Concurrency
                    </FormLabel>
                    <Select
                      size="sm"
                      value={concurrency}
                      onChange={(e) => setConcurrency(Number(e.target.value))}
                      isDisabled={running}
                    >
                      {[4, 6, 8, 12, 16, 24].map((c) => (
                        <option key={c} value={c}>
                          {c} parallel workers
                        </option>
                      ))}
                    </Select>
                  </FormControl>

                  {mode === "worker" ? (
                    <FormControl>
                      <FormLabel fontSize="xs" fontWeight={700}>
                        Worker Batch Size
                      </FormLabel>
                      <Select
                        size="sm"
                        value={workerBatchSize}
                        onChange={(e) =>
                          setWorkerBatchSize(Number(e.target.value))
                        }
                        isDisabled={running}
                      >
                        <option value={20}>20 files / req</option>
                        <option value={30}>30 files / req</option>
                        <option value={40}>40 files / req (max)</option>
                      </Select>
                    </FormControl>
                  ) : (
                    <FormControl>
                      <FormLabel fontSize="xs" fontWeight={700}>
                        Presign Strategy
                      </FormLabel>
                      <Select
                        size="sm"
                        value={presignStrategy}
                        onChange={(e) =>
                          setPresignStrategy(e.target.value as PresignStrategy)
                        }
                        isDisabled={running}
                      >
                        <option value="pipelined">Pipelined (400/chunk)</option>
                        <option value="sequential">
                          Sequential upfront (current bug)
                        </option>
                      </Select>
                    </FormControl>
                  )}
                </SimpleGrid>

                <Flex
                  justify="space-between"
                  align={{ base: "start", md: "center" }}
                  direction={{ base: "column", md: "row" }}
                  gap={3}
                >
                  <Checkbox
                    colorScheme="orange"
                    isChecked={autoCleanup}
                    onChange={(e) => setAutoCleanup(e.target.checked)}
                    isDisabled={running}
                  >
                    <Text fontSize="sm">
                      Tự động xóa file test khỏi R2 ngay sau khi đo xong
                    </Text>
                  </Checkbox>

                  <HStack>
                    {lastTestId && !running && (
                      <Button
                        size="sm"
                        variant="outline"
                        leftIcon={<Icon as={IconTrash} />}
                        onClick={() => void handleManualCleanup()}
                        isLoading={cleaningUp}
                      >
                        Cleanup R2
                      </Button>
                    )}
                    {running ? (
                      <Button
                        size="sm"
                        colorScheme="red"
                        leftIcon={<Icon as={IconPlayerStop} />}
                        onClick={handleStop}
                      >
                        Stop
                      </Button>
                    ) : (
                      <Button
                        size="sm"
                        colorScheme="orange"
                        leftIcon={<Icon as={IconPlayerPlay} />}
                        onClick={() => void runTest()}
                        isDisabled={!archive || archive.entries.length === 0 || parsingFile}
                      >
                        Run Speed Test ({targetCount.toLocaleString()} files)
                      </Button>
                    )}
                  </HStack>
                </Flex>

                {errorMsg && (
                  <Text fontSize="sm" color="red.500">
                    {errorMsg}
                  </Text>
                )}
              </Stack>
            </CardBody>
          </Card>

          {/* Live Metrics */}
          {live && (
            <Card bg={cardBg} borderWidth="1px" borderColor={borderColor} rounded="xl">
              <CardBody>
                <Stack spacing={4}>
                  <Flex justify="space-between" align="center" flexWrap="wrap" gap={2}>
                    <Text fontSize="sm" fontWeight={700}>
                      {live.statusText}
                    </Text>
                    <Text fontSize="xs" color={mutedText}>
                      {live.uploadedFiles.toLocaleString()} /{" "}
                      {live.targetFiles.toLocaleString()} files (
                      {(live.uploadedBytes / (1024 * 1024)).toFixed(2)} MB)
                    </Text>
                  </Flex>

                  <Progress
                    value={
                      live.targetFiles > 0
                        ? (live.uploadedFiles / live.targetFiles) * 100
                        : 0
                    }
                    colorScheme="orange"
                    size="sm"
                    rounded="full"
                  />

                  <SimpleGrid columns={{ base: 2, md: 5 }} spacing={4}>
                    <Stat size="sm">
                      <StatLabel>Throughput</StatLabel>
                      <StatNumber>{live.mbPerSec.toFixed(2)} MB/s</StatNumber>
                      <StatHelpText>
                        {live.filesPerSec.toFixed(1)} files/s
                      </StatHelpText>
                    </Stat>
                    <Stat size="sm">
                      <StatLabel>Elapsed / ETA</StatLabel>
                      <StatNumber>{formatSec(live.elapsedSec)}</StatNumber>
                      <StatHelpText>ETA: {formatSec(live.etaSec)}</StatHelpText>
                    </Stat>
                    <Stat size="sm">
                      <StatLabel>Projected Full Deck</StatLabel>
                      <StatNumber>{formatSec(live.projectedFullSec)}</StatNumber>
                      <StatHelpText>
                        {archive?.entries.length.toLocaleString()} files
                      </StatHelpText>
                    </Stat>
                    <Stat size="sm">
                      <StatLabel>Req Latency (med / p95)</StatLabel>
                      <StatNumber>
                        {live.latency
                          ? `${Math.round(live.latency.median)} / ${Math.round(live.latency.p95)}ms`
                          : "—"}
                      </StatNumber>
                      <StatHelpText>
                        {live.latency
                          ? `min ${Math.round(live.latency.min)}ms · max ${Math.round(live.latency.max)}ms`
                          : "Measuring..."}
                      </StatHelpText>
                    </Stat>
                    <Stat size="sm">
                      <StatLabel>Stability</StatLabel>
                      <StatNumber color={live.errors > 0 ? "red.500" : "green.500"}>
                        {live.errors} err
                      </StatNumber>
                      <StatHelpText>{live.retries} retries</StatHelpText>
                    </Stat>
                  </SimpleGrid>
                </Stack>
              </CardBody>
            </Card>
          )}

          {/* Run Comparison History */}
          {history.length > 0 && (
            <Card bg={cardBg} borderWidth="1px" borderColor={borderColor} rounded="xl">
              <CardBody>
                <Heading size="sm" mb={3}>
                  Run History
                </Heading>
                <Box overflowX="auto">
                  <Table size="sm">
                    <Thead>
                      <Tr>
                        <Th>Mode</Th>
                        <Th isNumeric>Conc.</Th>
                        <Th isNumeric>Batch</Th>
                        <Th isNumeric>Files</Th>
                        <Th isNumeric>MB</Th>
                        <Th isNumeric>Time</Th>
                        <Th isNumeric>Speed</Th>
                        <Th isNumeric>Est. Full</Th>
                        <Th isNumeric>Med / p95</Th>
                        <Th isNumeric>Err (Retry)</Th>
                        <Th>Cleanup</Th>
                      </Tr>
                    </Thead>
                    <Tbody>
                      {history.map((r) => (
                        <Tr key={r.id}>
                          <Td>
                            <Badge
                              colorScheme={r.mode === "worker" ? "green" : "blue"}
                            >
                              {r.mode === "worker"
                                ? "Worker"
                                : `Presign (${r.presignStrategy})`}
                            </Badge>
                            {r.cancelled && (
                              <Badge ml={1} colorScheme="yellow">
                                Stopped
                              </Badge>
                            )}
                          </Td>
                          <Td isNumeric>{r.concurrency}</Td>
                          <Td isNumeric>{r.batchSize}</Td>
                          <Td isNumeric>{r.filesUploaded.toLocaleString()}</Td>
                          <Td isNumeric>{r.totalMB.toFixed(1)}</Td>
                          <Td isNumeric>{formatSec(r.elapsedSec)}</Td>
                          <Td isNumeric fontWeight={700}>
                            {r.mbPerSec.toFixed(2)} MB/s ({r.filesPerSec.toFixed(0)}/s)
                          </Td>
                          <Td isNumeric fontWeight={700}>
                            {formatSec(r.projectedFullSec)}
                          </Td>
                          <Td isNumeric>
                            {r.latency
                              ? `${Math.round(r.latency.median)} / ${Math.round(r.latency.p95)}ms`
                              : "—"}
                          </Td>
                          <Td isNumeric>
                            {r.errors} ({r.retries})
                          </Td>
                          <Td>
                            {r.cleanedUpCount !== null ? (
                              <HStack spacing={1} color="green.500">
                                <Icon as={IconCheck} boxSize={3.5} />
                                <Text fontSize="xs">{r.cleanedUpCount}</Text>
                              </HStack>
                            ) : (
                              <Text fontSize="xs" color={mutedText}>
                                Kept
                              </Text>
                            )}
                          </Td>
                        </Tr>
                      ))}
                    </Tbody>
                  </Table>
                </Box>
              </CardBody>
            </Card>
          )}
        </Stack>
      </Container>
    </AuthedPage>
  );
};

AnkiSpeedTestPage.PageWrapper = PageWrapper;
AnkiSpeedTestPage.getLayout = getLayout;

export default AnkiSpeedTestPage;
