import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSession } from "next-auth/react";

import {
  buildAnkiConnectDueSpec,
  computeDueDaysFromNow,
  computeFsrsStateFromAnkiReviews,
  extractMediaFilenamesFromHtml,
  mapAnkiConnectDeckConfigToOptions,
  normalizeFrontMatchKey,
  shouldPushPnoSchedule,
  type AnkiConnectCardInfo,
  type ComputedFsrsFromReviews,
} from "@pno/lib/src/anki/anki-connect-sync";
import { flattenAnkiDeckTree } from "@pno/lib/src/anki/deck-tree";
import { DEFAULT_DECK_OPTIONS, getAnkiDayStart } from "@pno/lib/src/anki/srs";
import { outfit } from "@pno/lib/chakra-theme";
import { api } from "@pno/trpc";
import { waitForPendingAnkiMutations } from "../lib/anki-pending-mutations";

import {
  Alert,
  AlertDescription,
  AlertIcon,
  AlertTitle,
  Badge,
  Box,
  Button,
  Checkbox,
  Code,
  Collapse,
  FormControl,
  FormLabel,
  HStack,
  IconButton,
  Input,
  InputGroup,
  InputLeftElement,
  Modal,
  ModalBody,
  ModalCloseButton,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalOverlay,
  Progress,
  SimpleGrid,
  Spinner,
  Stack,
  Text,
  useColorModeValue,
  useToast,
} from "@chakra-ui/react";
import {
  IconArrowDown,
  IconArrowsExchange,
  IconArrowUp,
  IconCheck,
  IconPlugConnected,
  IconPlugOff,
  IconRefresh,
  IconSearch,
  IconSettings,
} from "@tabler/icons-react";

import {
  addNotes,
  AnkiConnectError,
  cardsInfo,
  createDeck,
  findCards,
  getAnkiConnectConfig,
  getDeckConfig,
  getDeckNames,
  getDeckStats,
  getReviewsOfCards,
  invokeAnkiConnect,
  modelStyling,
  modelTemplates,
  notesInfo,
  resolveAnkiToday,
  retrieveMediaFile,
  saveAnkiConnectConfig,
  setDueDate,
  setEaseFactors,
  suspendCards,
  testAnkiConnect,
  triggerAnkiWebSync,
  unsuspendCards,
  type AnkiConnectConfig,
  type AnkiConnectDeckStat,
} from "../lib/anki-connect";
import { broadcastSync } from "../lib/sync-bus";

export interface AnkiConnectSyncModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialDeckName?: string;
}

type SyncMode = "two-way" | "pull" | "push";
type ConnectionState = "checking" | "connected" | "error";

interface CombinedDeckRow {
  name: string;
  ankiTotal: number | null;
  ankiDue: number | null;
  pnoTotal: number | null;
  pnoStudySetId: string | null;
}

interface SyncSummary {
  decksProcessed: number;
  cardsCreatedInPno: number;
  cardsUpdatedInPno: number;
  schedulesUpdatedInPno: number;
  mediaUploaded: number;
  progressPushedToAnki: number;
  notesCreatedInAnki: number;
  ankiWebSynced: boolean;
  warnings: string[];
}

function escapeAnkiDeckQuery(deckName: string): string {
  return deckName.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function getDeckWithDescendants(
  deckName: string,
  allDeckNames: string[],
): string[] {
  const prefix = `${deckName}::`;
  const result = [deckName];
  for (const candidate of allDeckNames) {
    if (candidate.startsWith(prefix)) {
      result.push(candidate);
    }
  }
  return result;
}

function parseCardFsrsData(card: AnkiConnectCardInfo): {
  stability: number | null;
  difficulty: number | null;
  desiredRetention: number | null;
  decay: number | null;
} {
  let parsed: Record<string, unknown> | null = null;
  if (typeof card.data === "string" && card.data.trim()) {
    try {
      const obj = JSON.parse(card.data) as unknown;
      if (obj && typeof obj === "object" && !Array.isArray(obj)) {
        parsed = obj as Record<string, unknown>;
      }
    } catch {
      parsed = null;
    }
  } else if (
    card.data &&
    typeof card.data === "object" &&
    !Array.isArray(card.data)
  ) {
    parsed = card.data as Record<string, unknown>;
  }

  const pick = (direct: unknown, fallback: unknown): number | null => {
    if (typeof direct === "number" && Number.isFinite(direct)) return direct;
    if (typeof fallback === "number" && Number.isFinite(fallback)) return fallback;
    return null;
  };

  return {
    stability: pick(card.stability, parsed?.s),
    difficulty: pick(card.difficulty, parsed?.d),
    desiredRetention: pick(card.desiredRetention, parsed?.dr),
    decay: pick(card.decay, parsed?.decay),
  };
}

function pnoActiveQueueToAnkiInt(queue: string): number {
  switch (queue) {
    case "Learning":
      return 1;
    case "Review":
      return 2;
    case "DayLearn":
      return 3;
    case "PreviewRepeat":
      return 4;
    default:
      return 0;
  }
}

function buildFieldDisplayFrontBack(card: AnkiConnectCardInfo): {
  front: string;
  back: string;
  fields: Record<string, string>;
} {
  const orderedEntries = Object.entries(card.fields ?? {}).sort(
    (a, b) => (a[1]?.order ?? 0) - (b[1]?.order ?? 0),
  );
  const fieldsMap: Record<string, string> = {};
  for (const [key, entry] of orderedEntries) {
    fieldsMap[key] = entry?.value ?? "";
  }
  const front = card.question || orderedEntries[0]?.[1]?.value || "";
  const back =
    card.answer ||
    orderedEntries
      .slice(1)
      .map(([, entry]) => entry?.value ?? "")
      .filter(Boolean)
      .join("<hr>") ||
    "";
  return { front, back, fields: fieldsMap };
}

async function resolvePushModelInfo(
  config: AnkiConnectConfig,
): Promise<{ modelName: string; frontField: string; backField: string }> {
  const names = await invokeAnkiConnect<string[]>(
    "modelNames",
    undefined,
    config,
  );
  if (names.includes("Basic")) {
    return { modelName: "Basic", frontField: "Front", backField: "Back" };
  }
  for (const name of names) {
    const fieldNames = await invokeAnkiConnect<string[]>(
      "modelFieldNames",
      { modelName: name },
      config,
    );
    if (fieldNames.length >= 2) {
      return {
        modelName: name,
        frontField: fieldNames[0]!,
        backField: fieldNames[1]!,
      };
    }
  }
  const fallbackName = names[0] ?? "Basic";
  return { modelName: fallbackName, frontField: "Front", backField: "Back" };
}

async function uploadMediaFilesFromAnki(params: {
  filenames: string[];
  config: AnkiConnectConfig;
  importId: string;
  onProgress: (done: number, total: number) => void;
}): Promise<{ mediaBase: string | null; uploadedCount: number }> {
  const { filenames, config, importId, onProgress } = params;
  if (filenames.length === 0) return { mediaBase: null, uploadedCount: 0 };

  const fetched: Array<{ name: string; base64: string }> = [];
  let nextIdx = 0;
  const total = filenames.length;

  const workers = Array.from({ length: Math.min(4, total) }, async () => {
    while (nextIdx < total) {
      const idx = nextIdx++;
      const name = filenames[idx];
      if (!name) continue;
      try {
        const b64 = await retrieveMediaFile(name, config);
        if (typeof b64 === "string" && b64.length > 0) {
          fetched.push({ name, base64: b64 });
        }
      } catch {
        // Skip missing or unreadable media files without blocking text sync
      } finally {
        onProgress(fetched.length, total);
      }
    }
  });
  await Promise.all(workers);

  if (fetched.length === 0) return { mediaBase: null, uploadedCount: 0 };

  let mediaBase: string | null = null;
  let currentBatch: Array<{ name: string; base64: string }> = [];
  let currentBytes = 0;
  let uploadedCount = 0;
  const MAX_BATCH_FILES = 20;
  const MAX_BATCH_BYTES = 1_400_000;

  const flushBatch = async () => {
    if (currentBatch.length === 0) return;
    const batchToSend = currentBatch;
    currentBatch = [];
    currentBytes = 0;
    const resp = await fetch("/api/anki/upload-media-batch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        importId,
        files: batchToSend,
      }),
    });
    if (!resp.ok) {
      const errBody = (await resp.json().catch(() => null)) as {
        error?: string;
      } | null;
      throw new Error(
        errBody?.error || `Media upload failed with HTTP ${resp.status}.`,
      );
    }
    const json = (await resp.json()) as { mediaBase?: string | null };
    if (json.mediaBase) mediaBase = json.mediaBase;
    uploadedCount += batchToSend.length;
  };

  for (const item of fetched) {
    const approxBytes = Math.ceil((item.base64.length * 3) / 4);
    if (
      currentBatch.length > 0 &&
      (currentBatch.length >= MAX_BATCH_FILES ||
        currentBytes + approxBytes > MAX_BATCH_BYTES)
    ) {
      await flushBatch();
    }
    currentBatch.push(item);
    currentBytes += approxBytes;
  }
  await flushBatch();

  return { mediaBase, uploadedCount };
}

export const AnkiConnectSyncModal: React.FC<AnkiConnectSyncModalProps> = ({
  isOpen,
  onClose,
  initialDeckName,
}) => {
  const toast = useToast();
  const utils = api.useUtils();
  const { status: authStatus } = useSession();

  const cardBg = useColorModeValue("gray.50", "gray.700");
  const borderColor = useColorModeValue("gray.200", "gray.600");
  const secondaryText = useColorModeValue("gray.600", "gray.300");
  const selectedRowBg = useColorModeValue("purple.50", "purple.900");

  const [connState, setConnState] = useState<ConnectionState>("checking");
  const [connVersion, setConnVersion] = useState<number | null>(null);
  const [connError, setConnError] = useState<string>("");
  const [showSettings, setShowSettings] = useState(false);
  const [urlInput, setUrlInput] = useState("http://127.0.0.1:8765");
  const [apiKeyInput, setApiKeyInput] = useState("");

  const [syncMode, setSyncMode] = useState<SyncMode>("two-way");
  const [deckSearch, setDeckSearch] = useState("");
  const [ankiDeckNames, setAnkiDeckNames] = useState<string[]>([]);
  const [ankiStatsByName, setAnkiStatsByName] = useState<
    Record<string, AnkiConnectDeckStat>
  >({});
  const [selectedDecks, setSelectedDecks] = useState<Set<string>>(new Set());

  const [syncProgress, setSyncProgress] = useState(true);
  const [forceOverwriteProgress, setForceOverwriteProgress] = useState(false);
  const [syncMedia, setSyncMedia] = useState(true);
  const [syncAnkiWeb, setSyncAnkiWeb] = useState(true);

  const [isSyncing, setIsSyncing] = useState(false);
  const [progressLabel, setProgressLabel] = useState("");
  const [progressPct, setProgressPct] = useState(0);
  const [summary, setSummary] = useState<SyncSummary | null>(null);

  const didInitSelectionRef = useRef(false);

  const timezoneOffsetMinutes = useMemo(
    () => new Date().getTimezoneOffset(),
    [],
  );
  const deckTreeQuery = api.anki.getDeckTree.useQuery(
    { timezoneOffsetMinutes },
    { enabled: isOpen && authStatus === "authenticated" },
  );

  const pullMutation = api.anki.pullFromAnkiConnect.useMutation();
  const linkIdsMutation = api.anki.linkAnkiConnectIds.useMutation();

  const pnoDecks = useMemo(
    () => flattenAnkiDeckTree(deckTreeQuery.data?.tree ?? []),
    [deckTreeQuery.data?.tree],
  );

  const checkConnection = useCallback(
    async (overrideConfig?: AnkiConnectConfig) => {
      const cfg = overrideConfig ?? getAnkiConnectConfig();
      setConnState("checking");
      setConnError("");
      try {
        const version = await testAnkiConnect(cfg);
        setConnVersion(version);
        setConnState("connected");

        const names = await getDeckNames(cfg);
        setAnkiDeckNames(names);

        try {
          const stats = await getDeckStats(names, cfg);
          const byName: Record<string, AnkiConnectDeckStat> = {};
          for (const st of Object.values(stats)) {
            if (st?.name) byName[st.name] = st;
          }
          setAnkiStatsByName(byName);
        } catch {
          // Optional stats enhancement; ignore if AnkiConnect stats call fails
        }
      } catch (err) {
        setConnState("error");
        setConnVersion(null);
        setConnError(
          err instanceof AnkiConnectError
            ? err.message
            : "Could not reach AnkiConnect on 127.0.0.1:8765.",
        );
      }
    },
    [],
  );

  useEffect(() => {
    if (!isOpen) {
      didInitSelectionRef.current = false;
      return;
    }
    const stored = getAnkiConnectConfig();
    setUrlInput(stored.url);
    setApiKeyInput(stored.apiKey ?? "");
    setSummary(null);
    setProgressLabel("");
    setProgressPct(0);
    void checkConnection(stored);
  }, [isOpen, checkConnection]);

  const allKnownDeckNames = useMemo(() => {
    const set = new Set<string>(ankiDeckNames);
    for (const pno of pnoDecks) {
      set.add(pno.title);
    }
    if (initialDeckName) set.add(initialDeckName);
    return Array.from(set);
  }, [ankiDeckNames, pnoDecks, initialDeckName]);

  useEffect(() => {
    if (!isOpen || didInitSelectionRef.current) return;
    if (initialDeckName) {
      setSelectedDecks(
        new Set(getDeckWithDescendants(initialDeckName, allKnownDeckNames)),
      );
      didInitSelectionRef.current = true;
    } else if (ankiDeckNames.length > 0) {
      const firstNonDefault =
        ankiDeckNames.find((d) => d !== "Default") ?? ankiDeckNames[0];
      if (firstNonDefault) {
        setSelectedDecks(
          new Set(getDeckWithDescendants(firstNonDefault, allKnownDeckNames)),
        );
      }
      didInitSelectionRef.current = true;
    }
  }, [isOpen, initialDeckName, ankiDeckNames, allKnownDeckNames]);

  const combinedDecks = useMemo<CombinedDeckRow[]>(() => {
    const map = new Map<string, CombinedDeckRow>();

    for (const name of ankiDeckNames) {
      const st = ankiStatsByName[name];
      const ankiDue = st
        ? (st.new_count ?? 0) + (st.learn_count ?? 0) + (st.review_count ?? 0)
        : null;
      map.set(name, {
        name,
        ankiTotal: st?.total_in_deck ?? null,
        ankiDue,
        pnoTotal: null,
        pnoStudySetId: null,
      });
    }

    if (syncMode !== "pull") {
      for (const pno of pnoDecks) {
        const existing = map.get(pno.title);
        if (existing) {
          existing.pnoTotal = pno.totalOwnCards;
          existing.pnoStudySetId = pno.id;
        } else {
          map.set(pno.title, {
            name: pno.title,
            ankiTotal: null,
            ankiDue: null,
            pnoTotal: pno.totalOwnCards,
            pnoStudySetId: pno.id,
          });
        }
      }
    }

    if (initialDeckName && !map.has(initialDeckName)) {
      map.set(initialDeckName, {
        name: initialDeckName,
        ankiTotal: null,
        ankiDue: null,
        pnoTotal: null,
        pnoStudySetId: null,
      });
    }

    const q = deckSearch.trim().toLowerCase();
    return Array.from(map.values())
      .filter((row) => !q || row.name.toLowerCase().includes(q))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [
    ankiDeckNames,
    ankiStatsByName,
    pnoDecks,
    syncMode,
    deckSearch,
    initialDeckName,
  ]);

  const toggleDeck = (name: string) => {
    const group = getDeckWithDescendants(name, allKnownDeckNames);
    setSelectedDecks((prev) => {
      const next = new Set(prev);
      if (next.has(name)) {
        for (const d of group) next.delete(d);
      } else {
        for (const d of group) next.add(d);
      }
      return next;
    });
  };

  const handleSaveSettings = () => {
    const cfg: AnkiConnectConfig = {
      url: urlInput.trim() || "http://127.0.0.1:8765",
      apiKey: apiKeyInput.trim() || null,
    };
    saveAnkiConnectConfig(cfg);
    void checkConnection(cfg);
  };

  const handleStartSync = async () => {
    const targets = Array.from(selectedDecks);
    if (targets.length === 0) {
      toast({
        title: "Select at least one deck",
        status: "warning",
        duration: 2500,
      });
      return;
    }

    const cfg: AnkiConnectConfig = {
      url: urlInput.trim() || "http://127.0.0.1:8765",
      apiKey: apiKeyInput.trim() || null,
    };

    setIsSyncing(true);
    setSummary(null);
    setProgressPct(5);
    setProgressLabel("Starting AnkiConnect sync...");

    const resultSummary: SyncSummary = {
      decksProcessed: targets.length,
      cardsCreatedInPno: 0,
      cardsUpdatedInPno: 0,
      schedulesUpdatedInPno: 0,
      mediaUploaded: 0,
      progressPushedToAnki: 0,
      notesCreatedInAnki: 0,
      ankiWebSynced: false,
      warnings: [],
    };

    const modelCache = new Map<
      string,
      { css: string; qfmt: string; afmt: string; isCloze: boolean }
    >();
    let cachedPushModel: {
      modelName: string;
      frontField: string;
      backField: string;
    } | null = null;

    try {
      const sessionImportId = `ac_${Date.now().toString(36)}`;

      const matchingDeckIds = pnoDecks
        .filter((d) => targets.includes(d.title))
        .map((d) => d.id);
      if (matchingDeckIds.length > 0) {
        setProgressLabel("Waiting for pending card reviews to finish...");
        await Promise.all(
          matchingDeckIds.map((id) => waitForPendingAnkiMutations(id)),
        );
      }

      if (syncAnkiWeb && (syncMode === "pull" || syncMode === "two-way")) {
        setProgressLabel("Syncing Anki Desktop with AnkiWeb before pull...");
        try {
          await triggerAnkiWebSync(cfg);
          resultSummary.ankiWebSynced = true;
        } catch (err) {
          resultSummary.warnings.push(
            err instanceof Error
              ? `Pre-pull AnkiWeb sync skipped: ${err.message}`
              : "Pre-pull AnkiWeb sync failed (check AnkiWeb login in Anki Desktop).",
          );
        }
      }

      let introducedTodaySet = new Set<number>();
      let ratedTodaySet = new Set<number>();
      let ankiToday: number | null = null;
      let warnedMissingAnkiToday = false;

      if (syncMode === "pull" || syncMode === "two-way") {
        setProgressLabel("Reading today's Anki study status...");
        const [introIds, ratedIds, resolvedToday] = await Promise.all([
          findCards("introduced:1", cfg).catch(() => [] as number[]),
          findCards("rated:1", cfg).catch(() => [] as number[]),
          resolveAnkiToday([], cfg),
        ]);
        introducedTodaySet = new Set(introIds);
        ratedTodaySet = new Set(ratedIds);
        ankiToday = resolvedToday;
      }

      for (let deckIdx = 0; deckIdx < targets.length; deckIdx++) {
        const deckName = targets[deckIdx]!;
        const basePct = Math.round((deckIdx / targets.length) * 85) + 5;
        const deckPrefix = `[${deckIdx + 1}/${targets.length}] ${deckName}`;

        let latestAnkiCards: AnkiConnectCardInfo[] = [];
        const ankiNoteTagsByNoteId = new Map<number, string[]>();
        const ankiCardOrdByCardId = new Map<number, number>();

        const hydrateNoteMetadata = async (cards: AnkiConnectCardInfo[]) => {
          const missingNoteIds = Array.from(
            new Set(
              cards
                .map((c) => c.note)
                .filter(
                  (nid) =>
                    typeof nid === "number" &&
                    Number.isFinite(nid) &&
                    !ankiNoteTagsByNoteId.has(nid),
                ),
            ),
          );
          if (missingNoteIds.length === 0) return;
          try {
            const noteInfos = await notesInfo(missingNoteIds, cfg);
            for (const ni of noteInfos) {
              ankiNoteTagsByNoteId.set(
                ni.noteId,
                Array.isArray(ni.tags) ? ni.tags : [],
              );
              if (Array.isArray(ni.cards)) {
                ni.cards.forEach((cid, idx) => {
                  if (!ankiCardOrdByCardId.has(cid)) {
                    ankiCardOrdByCardId.set(cid, idx);
                  }
                });
              }
            }
          } catch {
            // Optional note tags enhancement; ignore if notesInfo fails
          }
        };

        if (syncMode === "pull" || syncMode === "two-way") {
          setProgressPct(basePct);
          setProgressLabel(`${deckPrefix}: Reading deck options & cards...`);

          const [rawDeckCfg, cardIds] = await Promise.all([
            getDeckConfig(deckName, cfg).catch(() => null),
            findCards(`deck:"${escapeAnkiDeckQuery(deckName)}"`, cfg),
          ]);
          const deckOptions = rawDeckCfg
            ? (mapAnkiConnectDeckConfigToOptions(rawDeckCfg) as Record<
                string,
                unknown
              >)
            : undefined;

          const fetchedInfos = await cardsInfo(cardIds, cfg);
          latestAnkiCards = fetchedInfos.filter((c) => c.deckName === deckName);
          await hydrateNoteMetadata(latestAnkiCards);

          if (latestAnkiCards.length === 0) {
            await pullMutation.mutateAsync({
              deckName,
              deckOptions,
              ankiToday,
              timezoneOffsetMinutes,
              syncProgress,
              forceOverwriteProgress:
                forceOverwriteProgress || syncMode === "pull",
              cards: [],
            });
          } else {
            if (ankiToday === null) {
              ankiToday = await resolveAnkiToday(latestAnkiCards, cfg);
              if (
                ankiToday === null &&
                !warnedMissingAnkiToday &&
                latestAnkiCards.some((c) => c.queue === 2)
              ) {
                warnedMissingAnkiToday = true;
                resultSummary.warnings.push(
                  "Could not resolve Anki Desktop collection day counter (ankiToday); review due dates fell back to modified-time estimation and daily due counts may differ slightly from Anki Desktop.",
                );
              }
            }
            const firstCard = latestAnkiCards[0]!;
            const modelName = firstCard.modelName;
            let tpl = modelCache.get(modelName);
            if (!tpl && modelName) {
              try {
                const [stylingRes, templatesRes] = await Promise.all([
                  modelStyling(modelName, cfg),
                  modelTemplates(modelName, cfg),
                ]);
                const firstTemplate = Object.values(templatesRes)[0];
                const qfmt = firstTemplate?.Front ?? "";
                const afmt = firstTemplate?.Back ?? "";
                tpl = {
                  css: stylingRes.css ?? "",
                  qfmt,
                  afmt,
                  isCloze: /\{\{[^}]*cloze:/i.test(qfmt),
                };
                modelCache.set(modelName, tpl);
              } catch {
                tpl = undefined;
              }
            }

            let mediaBase: string | null = null;
            if (syncMedia) {
              const mediaSet = new Set<string>();
              for (const card of latestAnkiCards) {
                for (const fname of extractMediaFilenamesFromHtml(
                  card.question,
                )) {
                  mediaSet.add(fname);
                }
                for (const fname of extractMediaFilenamesFromHtml(card.answer)) {
                  mediaSet.add(fname);
                }
                for (const f of Object.values(card.fields ?? {})) {
                  for (const fname of extractMediaFilenamesFromHtml(
                    f?.value ?? "",
                  )) {
                    mediaSet.add(fname);
                  }
                }
              }

              const filenames = Array.from(mediaSet);
              if (filenames.length > 0) {
                setProgressLabel(
                  `${deckPrefix}: Syncing ${filenames.length} media files...`,
                );
                const mediaOutcome = await uploadMediaFilesFromAnki({
                  filenames,
                  config: cfg,
                  importId: sessionImportId,
                  onProgress: (done, total) => {
                    setProgressLabel(
                      `${deckPrefix}: Reading Anki media (${done}/${total})...`,
                    );
                  },
                });
                mediaBase = mediaOutcome.mediaBase;
                resultSummary.mediaUploaded += mediaOutcome.uploadedCount;
              }
            }

            const firstFields = Object.entries(firstCard.fields ?? {})
              .sort((a, b) => (a[1]?.order ?? 0) - (b[1]?.order ?? 0))
              .map(([k]) => k);

            const computedFsrsByCardId = new Map<number, ComputedFsrsFromReviews>();
            if (syncProgress && deckOptions?.schedulerAlgorithm === "fsrs") {
              const cardIdsNeedingFsrs = latestAnkiCards
                .filter((c) => {
                  if (c.reps <= 0 && c.queue === 0) return false;
                  const direct = parseCardFsrsData(c);
                  return direct.stability === null || direct.difficulty === null;
                })
                .map((c) => c.cardId);

              if (cardIdsNeedingFsrs.length > 0) {
                setProgressLabel(
                  `${deckPrefix}: Replaying FSRS history (${cardIdsNeedingFsrs.length} cards)...`,
                );
                try {
                  const reviewsByCard = await getReviewsOfCards(
                    cardIdsNeedingFsrs,
                    cfg,
                  );
                  const fsrsWeights = Array.isArray(deckOptions.fsrsWeights)
                    ? (deckOptions.fsrsWeights as number[])
                    : undefined;
                  const fsrsDesiredRetention =
                    typeof deckOptions.fsrsDesiredRetention === "number"
                      ? deckOptions.fsrsDesiredRetention
                      : 0.9;
                  const fsrsHistoricalRetention =
                    typeof deckOptions.fsrsHistoricalRetention === "number"
                      ? deckOptions.fsrsHistoricalRetention
                      : 0.9;

                  for (const c of latestAnkiCards) {
                    if (c.reps <= 0 && c.queue === 0) continue;
                    const reviews = reviewsByCard[String(c.cardId)] ?? [];
                    const cardType =
                      c.type === 1
                        ? "Learning"
                        : c.type === 2
                          ? "Review"
                          : c.type === 3
                            ? "Relearning"
                            : "New";
                    const computed = computeFsrsStateFromAnkiReviews(reviews, {
                      weights: fsrsWeights,
                      desiredRetention: fsrsDesiredRetention,
                      historicalRetention: fsrsHistoricalRetention,
                      rolloverHour: 4,
                      timezoneOffsetMinutes,
                      fallbackCard: {
                        interval: Math.max(0, Math.trunc(c.interval || 0)),
                        easeFactor: c.factor >= 1300 ? c.factor : 2500,
                        cardType,
                      },
                    });
                    if (computed) {
                      computedFsrsByCardId.set(c.cardId, computed);
                    }
                  }
                } catch (err) {
                  resultSummary.warnings.push(
                    err instanceof Error
                      ? `${deckName}: FSRS revlog replay skipped (${err.message}).`
                      : `${deckName}: FSRS revlog replay failed (getReviewsOfCards).`,
                  );
                }
              }
            }

            const PULL_CHUNK_SIZE = 250;
            for (let i = 0; i < latestAnkiCards.length; i += PULL_CHUNK_SIZE) {
              const chunk = latestAnkiCards.slice(i, i + PULL_CHUNK_SIZE);
              setProgressLabel(
                `${deckPrefix}: Saving ${Math.min(
                  i + chunk.length,
                  latestAnkiCards.length,
                )}/${latestAnkiCards.length} cards to PNO...`,
              );
              const pullRes = await pullMutation.mutateAsync({
                deckName,
                css: tpl?.css,
                qfmt: tpl?.qfmt,
                afmt: tpl?.afmt,
                fields: firstFields,
                isCloze: tpl?.isCloze,
                deckOptions,
                ankiToday,
                timezoneOffsetMinutes,
                mediaBase,
                syncProgress,
                forceOverwriteProgress:
                  forceOverwriteProgress || syncMode === "pull",
                cards: chunk.map((c) => {
                  const { front, back, fields } = buildFieldDisplayFrontBack(c);
                  const directFsrs = parseCardFsrsData(c);
                  const replayedFsrs = computedFsrsByCardId.get(c.cardId);
                  const fsrs = {
                    stability: directFsrs.stability ?? replayedFsrs?.stability ?? null,
                    difficulty: directFsrs.difficulty ?? replayedFsrs?.difficulty ?? null,
                    desiredRetention:
                      directFsrs.desiredRetention ?? replayedFsrs?.desiredRetention ?? null,
                    decay: directFsrs.decay ?? replayedFsrs?.decay ?? null,
                  };
                  const resolvedOrd =
                    typeof c.ord === "number" && Number.isFinite(c.ord)
                      ? Math.max(0, Math.trunc(c.ord))
                      : ankiCardOrdByCardId.get(c.cardId);
                  const noteTags = ankiNoteTagsByNoteId.get(c.note);
                  return {
                    ankiCardId: c.cardId,
                    ankiNoteId: c.note,
                    ...(resolvedOrd !== undefined ? { ord: resolvedOrd } : {}),
                    ...(noteTags !== undefined ? { tags: noteTags } : {}),
                    front,
                    back,
                    fields,
                    queue: c.queue,
                    type: c.type,
                    interval: c.interval,
                    easeFactor: c.factor,
                    reps: c.reps,
                    lapses: c.lapses,
                    ...(typeof c.left === "number" && Number.isFinite(c.left)
                      ? { left: Math.trunc(c.left) }
                      : {}),
                    due: c.due,
                    mod: c.mod,
                    stability: fsrs.stability,
                    difficulty: fsrs.difficulty,
                    desiredRetention: fsrs.desiredRetention,
                    decay: fsrs.decay,
                    ...(replayedFsrs?.lastReviewedAtMs
                      ? { lastReviewedAtMs: replayedFsrs.lastReviewedAtMs }
                      : {}),
                    ...(c.data !== undefined ? { data: c.data } : {}),
                    introducedToday: introducedTodaySet.has(c.cardId),
                    ratedToday: ratedTodaySet.has(c.cardId),
                  };
                }),
              });
              resultSummary.cardsCreatedInPno += pullRes.createdCount;
              resultSummary.cardsUpdatedInPno += pullRes.updatedCount;
              resultSummary.schedulesUpdatedInPno += pullRes.schedulesUpdated;
            }
          }
        }

        if (syncMode === "push" || syncMode === "two-way") {
          setProgressLabel(`${deckPrefix}: Checking PNO cards to push...`);
          const snapshot = await utils.anki.getDeckSyncSnapshot.fetch({
            deckName,
          });

          if (snapshot && snapshot.cards.length > 0) {
            await createDeck(deckName, cfg);

            if (syncMode === "push" || latestAnkiCards.length === 0) {
              const cardIds = await findCards(
                `deck:"${escapeAnkiDeckQuery(deckName)}"`,
                cfg,
              );
              const fetched = await cardsInfo(cardIds, cfg);
              latestAnkiCards = fetched.filter((c) => c.deckName === deckName);
            }
            await hydrateNoteMetadata(latestAnkiCards);

            const ankiByCardId = new Map<number, AnkiConnectCardInfo>();
            const ankiByNoteAndOrd = new Map<string, AnkiConnectCardInfo>();
            const ankiByFront = new Map<string, AnkiConnectCardInfo[]>();
            for (const ac of latestAnkiCards) {
              ankiByCardId.set(ac.cardId, ac);
              const ord =
                typeof ac.ord === "number" && Number.isFinite(ac.ord)
                  ? Math.trunc(ac.ord)
                  : ankiCardOrdByCardId.get(ac.cardId);
              if (ord !== undefined) {
                ankiByNoteAndOrd.set(`${ac.note}:${ord}`, ac);
              }
              const { front } = buildFieldDisplayFrontBack(ac);
              const fk = normalizeFrontMatchKey(front);
              if (fk) {
                const list = ankiByFront.get(fk) ?? [];
                list.push(ac);
                ankiByFront.set(fk, list);
              }
            }

            const toSuspend: number[] = [];
            const toUnsuspend: number[] = [];
            const specificCardUpdates: Array<{
              card: number;
              keys: string[];
              newValues: unknown[];
            }> = [];
            const leechNotesToAdd = new Set<number>();
            const leechNotesToRemove = new Set<number>();
            const easeCardIds: number[] = [];
            const easeValues: number[] = [];
            const dueGroups = new Map<string, number[]>();
            const newCardsToAdd: typeof snapshot.cards = [];
            const linksToSave: Array<{
              termId: string;
              ankiCardId: number;
              ankiNoteId: number;
              ord?: number;
            }> = [];

            const nowMs = Date.now();
            const dayStartMs = getAnkiDayStart(
              new Date(nowMs),
              DEFAULT_DECK_OPTIONS.rolloverHour,
              timezoneOffsetMinutes,
            ).getTime();
            const pushedTermIds = new Set<string>();
            for (const card of snapshot.cards) {
              let matched =
                card.ankiCardId !== null
                  ? (ankiByCardId.get(card.ankiCardId) ?? null)
                  : null;
              if (
                !matched &&
                card.ankiNoteId !== null &&
                card.ankiCardOrd !== null
              ) {
                matched =
                  ankiByNoteAndOrd.get(
                    `${card.ankiNoteId}:${card.ankiCardOrd}`,
                  ) ?? null;
              }
              if (
                !matched &&
                card.ankiCardId === null &&
                card.ankiNoteId === null
              ) {
                const fk = normalizeFrontMatchKey(card.word);
                const cands = fk ? (ankiByFront.get(fk) ?? []) : [];
                if (cands.length === 1) {
                  matched = cands[0]!;
                  const matchedOrd =
                    typeof matched.ord === "number"
                      ? Math.trunc(matched.ord)
                      : ankiCardOrdByCardId.get(matched.cardId);
                  linksToSave.push({
                    termId: card.termId,
                    ankiCardId: matched.cardId,
                    ankiNoteId: matched.note,
                    ...(matchedOrd !== undefined ? { ord: matchedOrd } : {}),
                  });
                }
              }

              if (!matched) {
                newCardsToAdd.push(card);
                continue;
              }

              const matchedFsrs = parseCardFsrsData(matched);

              if (
                syncProgress &&
                card.schedule &&
                shouldPushPnoSchedule(
                  {
                    reps: card.schedule.reps,
                    lastReviewedAt: card.schedule.lastReviewedAt,
                    queue: card.schedule.queue,
                    stability: card.schedule.stability,
                    difficulty: card.schedule.difficulty,
                  },
                  {
                    reps: matched.reps,
                    mod: matched.mod,
                    queue: matched.queue,
                    stability: matchedFsrs.stability,
                    difficulty: matchedFsrs.difficulty,
                  },
                )
              ) {
                const pnoSuspended = card.schedule.queue === "Suspended";
                const ankiSuspended = matched.queue === -1;
                if (pnoSuspended && !ankiSuspended) {
                  toSuspend.push(matched.cardId);
                } else if (!pnoSuspended && ankiSuspended) {
                  toUnsuspend.push(matched.cardId);
                }

                const specificKeys: string[] = [];
                const specificValues: unknown[] = [];

                // Sync UserBuried (-3) / SchedBuried (-2) / unbury via setSpecificValueOfCard
                const pnoBuryQueue =
                  card.schedule.queue === "UserBuried"
                    ? -3
                    : card.schedule.queue === "SchedBuried"
                      ? -2
                      : null;
                const ankiIsBuried = matched.queue === -2 || matched.queue === -3;
                if (pnoBuryQueue !== null && matched.queue !== pnoBuryQueue) {
                  specificKeys.push("queue");
                  specificValues.push(pnoBuryQueue);
                } else if (
                  pnoBuryQueue === null &&
                  !pnoSuspended &&
                  ankiIsBuried
                ) {
                  specificKeys.push("queue");
                  specificValues.push(
                    pnoActiveQueueToAnkiInt(card.schedule.queue),
                  );
                }

                // Sync FSRS memory state into cards.data JSON if present on PNO
                if (
                  typeof card.schedule.stability === "number" &&
                  Number.isFinite(card.schedule.stability) &&
                  typeof card.schedule.difficulty === "number" &&
                  Number.isFinite(card.schedule.difficulty)
                ) {
                  let baseData: Record<string, unknown> = {};
                  if (typeof matched.data === "string" && matched.data.trim()) {
                    try {
                      const parsed = JSON.parse(matched.data) as unknown;
                      if (
                        parsed &&
                        typeof parsed === "object" &&
                        !Array.isArray(parsed)
                      ) {
                        baseData = { ...(parsed as Record<string, unknown>) };
                      }
                    } catch {
                      baseData = {};
                    }
                  } else if (
                    matched.data &&
                    typeof matched.data === "object" &&
                    !Array.isArray(matched.data)
                  ) {
                    baseData = { ...(matched.data as Record<string, unknown>) };
                  }
                  baseData.s = Number(card.schedule.stability.toFixed(4));
                  baseData.d = Number(card.schedule.difficulty.toFixed(4));
                  if (
                    typeof card.schedule.desiredRetention === "number" &&
                    Number.isFinite(card.schedule.desiredRetention)
                  ) {
                    baseData.dr = card.schedule.desiredRetention;
                  }
                  if (
                    typeof card.schedule.decay === "number" &&
                    Number.isFinite(card.schedule.decay)
                  ) {
                    baseData.decay = card.schedule.decay;
                  }
                  specificKeys.push("data");
                  specificValues.push(JSON.stringify(baseData));
                }

                if (specificKeys.length > 0) {
                  specificCardUpdates.push({
                    card: matched.cardId,
                    keys: specificKeys,
                    newValues: specificValues,
                  });
                }

                const daysSpec = buildAnkiConnectDueSpec(
                  card.schedule.queue,
                  computeDueDaysFromNow(card.schedule.due, nowMs, {
                    dayStartMs,
                  }),
                  card.schedule.interval,
                );
                if (daysSpec !== null) {
                  const arr = dueGroups.get(daysSpec) ?? [];
                  arr.push(matched.cardId);
                  dueGroups.set(daysSpec, arr);
                }

                if (card.schedule.easeFactor >= 1300) {
                  easeCardIds.push(matched.cardId);
                  easeValues.push(card.schedule.easeFactor);
                }

                // Sync "leech" tag on note when schedule is pushed
                const pnoHasLeech = (card.ankiTags ?? []).some(
                  (t) => t.trim().toLowerCase() === "leech",
                );
                const ankiNoteTags = ankiNoteTagsByNoteId.get(matched.note);
                if (ankiNoteTags !== undefined) {
                  const ankiHasLeech = ankiNoteTags.some(
                    (t) => t.trim().toLowerCase() === "leech",
                  );
                  if (pnoHasLeech && !ankiHasLeech) {
                    leechNotesToAdd.add(matched.note);
                  } else if (!pnoHasLeech && ankiHasLeech) {
                    leechNotesToRemove.add(matched.note);
                  }
                }

                pushedTermIds.add(card.termId);
              }
            }

            let pushSucceeded = false;
            if (toSuspend.length > 0) {
              await suspendCards(toSuspend, cfg);
              pushSucceeded = true;
            }
            if (toUnsuspend.length > 0) {
              await unsuspendCards(toUnsuspend, cfg);
              pushSucceeded = true;
            }
            if (easeCardIds.length > 0) {
              await setEaseFactors(easeCardIds, easeValues, cfg);
              pushSucceeded = true;
            }
            for (const [daysSpec, ids] of dueGroups.entries()) {
              await setDueDate(ids, daysSpec, cfg);
              pushSucceeded = true;
            }
            if (specificCardUpdates.length > 0) {
              let specificWarned = false;
              for (const upd of specificCardUpdates) {
                try {
                  await invokeAnkiConnect(
                    "setSpecificValueOfCard",
                    {
                      card: upd.card,
                      keys: upd.keys,
                      newValues: upd.newValues,
                      warning_check: true,
                    },
                    cfg,
                  );
                  pushSucceeded = true;
                } catch {
                  if (!specificWarned) {
                    specificWarned = true;
                    resultSummary.warnings.push(
                      `${deckName}: AnkiConnect did not accept setSpecificValueOfCard for buried/FSRS fields (fell back to SM-2 due/ease sync).`,
                    );
                  }
                }
              }
            }
            if (pushSucceeded) {
              resultSummary.progressPushedToAnki += pushedTermIds.size;
            }
            if (leechNotesToAdd.size > 0) {
              await invokeAnkiConnect(
                "addTags",
                { notes: Array.from(leechNotesToAdd), tags: "leech" },
                cfg,
              ).catch(() => {
                resultSummary.warnings.push(
                  `${deckName}: Could not push "leech" tag to Anki Desktop.`,
                );
              });
            }
            if (leechNotesToRemove.size > 0) {
              await invokeAnkiConnect(
                "removeTags",
                { notes: Array.from(leechNotesToRemove), tags: "leech" },
                cfg,
              ).catch(() => {
                resultSummary.warnings.push(
                  `${deckName}: Could not remove "leech" tag on Anki Desktop.`,
                );
              });
            }

            if (newCardsToAdd.length > 0) {
              setProgressLabel(
                `${deckPrefix}: Pushing ${newCardsToAdd.length} new cards to Anki...`,
              );
              if (!cachedPushModel) {
                cachedPushModel = await resolvePushModelInfo(cfg);
              }
              const { modelName, frontField, backField } = cachedPushModel;
              const createdNoteIds = await addNotes(
                newCardsToAdd.map((card) => ({
                  deckName,
                  modelName,
                  fields: {
                    [frontField]: card.word,
                    [backField]: card.definition,
                  },
                  tags: ["pno-sync"],
                  options: { allowDuplicate: true },
                })),
                cfg,
              );

              const validPairs: Array<{ termId: string; noteId: number }> = [];
              createdNoteIds.forEach((noteId, idx) => {
                if (typeof noteId === "number" && newCardsToAdd[idx]) {
                  validPairs.push({
                    termId: newCardsToAdd[idx]!.termId,
                    noteId,
                  });
                }
              });

              if (validPairs.length > 0) {
                resultSummary.notesCreatedInAnki += validPairs.length;
                const noteDetails = await notesInfo(
                  validPairs.map((p) => p.noteId),
                  cfg,
                );
                const cardIdByNote = new Map<number, number>();
                for (const nd of noteDetails) {
                  if (nd.cards?.[0] !== undefined) {
                    cardIdByNote.set(nd.noteId, nd.cards[0]);
                  }
                }
                const newSuspendIds: number[] = [];
                const newEaseIds: number[] = [];
                const newEaseVals: number[] = [];
                const newDueGroups = new Map<string, number[]>();
                const cardByTermId = new Map(
                  newCardsToAdd.map((c) => [c.termId, c]),
                );

                for (const pair of validPairs) {
                  const firstCardId = cardIdByNote.get(pair.noteId);
                  if (firstCardId !== undefined) {
                    linksToSave.push({
                      termId: pair.termId,
                      ankiCardId: firstCardId,
                      ankiNoteId: pair.noteId,
                    });
                    const pnoCard = cardByTermId.get(pair.termId);
                    const sched = pnoCard?.schedule;
                    if (
                      syncProgress &&
                      sched &&
                      (sched.reps > 0 || sched.queue !== "New")
                    ) {
                      if (sched.queue === "Suspended") {
                        newSuspendIds.push(firstCardId);
                      }
                      if (sched.easeFactor >= 1300) {
                        newEaseIds.push(firstCardId);
                        newEaseVals.push(sched.easeFactor);
                      }
                      const newDaysSpec = buildAnkiConnectDueSpec(
                        sched.queue,
                        computeDueDaysFromNow(sched.due, nowMs, {
                          dayStartMs,
                        }),
                        sched.interval,
                      );
                      if (newDaysSpec !== null) {
                        const arr = newDueGroups.get(newDaysSpec) ?? [];
                        arr.push(firstCardId);
                        newDueGroups.set(newDaysSpec, arr);
                      }
                      resultSummary.progressPushedToAnki += 1;
                    }
                  }
                }
                if (newSuspendIds.length > 0) {
                  await suspendCards(newSuspendIds, cfg);
                }
                if (newEaseIds.length > 0) {
                  await setEaseFactors(newEaseIds, newEaseVals, cfg);
                }
                for (const [daysSpec, ids] of newDueGroups.entries()) {
                  await setDueDate(ids, daysSpec, cfg);
                }
              }
            }

            if (linksToSave.length > 0) {
              for (let i = 0; i < linksToSave.length; i += 500) {
                await linkIdsMutation.mutateAsync({
                  studySetId: snapshot.studySetId,
                  links: linksToSave.slice(i, i + 500),
                });
              }
            }
          }
        }
      }

      if (syncAnkiWeb) {
        setProgressPct(94);
        setProgressLabel("Syncing Anki Desktop with AnkiWeb...");
        try {
          await triggerAnkiWebSync(cfg);
          resultSummary.ankiWebSynced = true;
        } catch (err) {
          resultSummary.warnings.push(
            err instanceof Error
              ? `AnkiWeb sync skipped: ${err.message}`
              : "AnkiWeb sync failed (check AnkiWeb login in Anki Desktop).",
          );
        }
      }

      setProgressPct(98);
      setProgressLabel("Refreshing PNO decks...");
      await Promise.all([
        utils.anki.getDeckTree.invalidate(),
        utils.anki.getReviewQueue.invalidate(),
        utils.anki.browseCards.invalidate(),
        utils.recent.get.invalidate(),
        utils.studySets.invalidate(),
      ]);
      broadcastSync("all");

      setProgressPct(100);
      setProgressLabel("Sync complete!");
      setSummary(resultSummary);
      toast({
        title: "AnkiConnect sync complete",
        status: "success",
        duration: 3000,
      });
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Unexpected error during sync.";
      toast({
        title: "AnkiConnect sync failed",
        description: msg,
        status: "error",
        duration: 5000,
      });
      setProgressLabel(`Sync failed: ${msg}`);
    } finally {
      setIsSyncing(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={isSyncing ? () => {} : onClose}
      isCentered
      size={{ base: "full", md: "xl" }}
      scrollBehavior="inside"
    >
      <ModalOverlay />
      <ModalContent>
        <ModalHeader fontFamily={outfit.style.fontFamily} fontWeight={800}>
          <HStack justify="space-between" pr={8}>
            <HStack spacing={2.5}>
              <IconArrowsExchange size={22} color="#805ad5" />
              <Text>Sync with Anki Desktop</Text>
            </HStack>
            <IconButton
              aria-label="Connection settings"
              icon={<IconSettings size={16} />}
              size="sm"
              variant="ghost"
              onClick={() => setShowSettings((prev) => !prev)}
            />
          </HStack>
        </ModalHeader>
        <ModalCloseButton rounded="full" top={4} right={4} isDisabled={isSyncing} />

        <ModalBody pb={6}>
          <Stack spacing={5}>
            {/* Connection Status Banner */}
            {connState === "checking" && (
              <HStack
                p={3}
                rounded="xl"
                bg={cardBg}
                borderWidth="1px"
                borderColor={borderColor}
                spacing={3}
              >
                <Spinner size="sm" color="purple.500" />
                <Text fontSize="sm" fontWeight={600}>
                  Connecting to AnkiConnect ({urlInput})...
                </Text>
              </HStack>
            )}

            {connState === "connected" && (
              <Alert status="success" rounded="xl" variant="subtle">
                <IconPlugConnected size={18} />
                <Box ml={3} flex={1}>
                  <AlertTitle fontSize="sm">
                    Connected · AnkiConnect v{connVersion ?? 6}
                  </AlertTitle>
                  <AlertDescription fontSize="xs">
                    {ankiDeckNames.length} deck(s) available on Anki Desktop.
                  </AlertDescription>
                </Box>
                <Button
                  size="xs"
                  variant="outline"
                  colorScheme="green"
                  leftIcon={<IconRefresh size={13} />}
                  onClick={() => void checkConnection()}
                  isDisabled={isSyncing}
                >
                  Refresh
                </Button>
              </Alert>
            )}

            {connState === "error" && (
              <Alert status="error" rounded="xl" alignItems="flex-start">
                <IconPlugOff size={18} style={{ marginTop: 2 }} />
                <Box ml={3} flex={1}>
                  <AlertTitle fontSize="sm">AnkiConnect Not Connected</AlertTitle>
                  <AlertDescription fontSize="xs" mt={1}>
                    <Stack spacing={1.5}>
                      <Text>{connError}</Text>
                      <Text>
                        1. Open <strong>Anki Desktop</strong> and install add-on{" "}
                        <Code fontSize="xs">2055492159</Code>.
                      </Text>
                      <Text>
                        2. In AnkiConnect Config, add{" "}
                        <Code fontSize="xs">
                          {typeof window !== "undefined"
                            ? window.location.origin
                            : "https://pno-app.vercel.app"}
                        </Code>{" "}
                        to <Code fontSize="xs">webCorsOriginList</Code> and restart Anki.
                      </Text>
                      <Text>
                        3. Allow browser &quot;Local network access&quot; if prompted.
                      </Text>
                    </Stack>
                  </AlertDescription>
                  <Button
                    mt={2.5}
                    size="xs"
                    colorScheme="red"
                    leftIcon={<IconRefresh size={13} />}
                    onClick={() => void checkConnection()}
                  >
                    Retry Connection
                  </Button>
                </Box>
              </Alert>
            )}

            {/* Connection Settings */}
            <Collapse in={showSettings} animateOpacity>
              <Stack
                p={3.5}
                rounded="xl"
                bg={cardBg}
                borderWidth="1px"
                borderColor={borderColor}
                spacing={3}
              >
                <FormControl size="sm">
                  <FormLabel fontSize="xs" fontWeight={700}>
                    AnkiConnect URL
                  </FormLabel>
                  <Input
                    size="sm"
                    value={urlInput}
                    onChange={(e) => setUrlInput(e.target.value)}
                    placeholder="http://127.0.0.1:8765"
                  />
                </FormControl>
                <FormControl size="sm">
                  <FormLabel fontSize="xs" fontWeight={700}>
                    API Key (optional)
                  </FormLabel>
                  <Input
                    size="sm"
                    type="password"
                    value={apiKeyInput}
                    onChange={(e) => setApiKeyInput(e.target.value)}
                    placeholder="Leave blank if apiKey is null"
                  />
                </FormControl>
                <HStack justify="flex-end">
                  <Button
                    size="xs"
                    colorScheme="purple"
                    onClick={handleSaveSettings}
                  >
                    Save & Test
                  </Button>
                </HStack>
              </Stack>
            </Collapse>

            {/* Sync Mode */}
            <Stack spacing={2}>
              <Text fontSize="xs" fontWeight={800} textTransform="uppercase" color={secondaryText}>
                Sync Direction
              </Text>
              <SimpleGrid columns={{ base: 1, sm: 3 }} spacing={2}>
                {(
                  [
                    {
                      id: "two-way",
                      label: "2-Way Sync",
                      hint: "Recommended",
                      icon: IconArrowsExchange,
                    },
                    {
                      id: "pull",
                      label: "Pull from Anki",
                      hint: "Anki -> PNO",
                      icon: IconArrowDown,
                    },
                    {
                      id: "push",
                      label: "Push to Anki",
                      hint: "PNO -> Anki",
                      icon: IconArrowUp,
                    },
                  ] as const
                ).map((mode) => {
                  const IconComp = mode.icon;
                  const active = syncMode === mode.id;
                  return (
                    <Button
                      key={mode.id}
                      size="sm"
                      h="auto"
                      py={2.5}
                      px={3}
                      variant={active ? "solid" : "outline"}
                      colorScheme={active ? "purple" : "gray"}
                      onClick={() => {
                        setSyncMode(mode.id);
                        if (mode.id === "pull") {
                          setForceOverwriteProgress(true);
                        } else if (mode.id === "two-way") {
                          setForceOverwriteProgress(false);
                        }
                      }}
                      isDisabled={isSyncing}
                      justifyContent="flex-start"
                    >
                      <HStack spacing={2} align="center">
                        <IconComp size={16} />
                        <Stack spacing={0} align="flex-start">
                          <Text fontSize="xs" fontWeight={700}>
                            {mode.label}
                          </Text>
                          <Text fontSize="2xs" opacity={0.85} fontWeight={500}>
                            {mode.hint}
                          </Text>
                        </Stack>
                      </HStack>
                    </Button>
                  );
                })}
              </SimpleGrid>
            </Stack>

            {/* Deck Selection */}
            <Stack spacing={2}>
              <HStack justify="space-between" align="center" flexWrap="wrap" gap={2}>
                <Text fontSize="xs" fontWeight={800} textTransform="uppercase" color={secondaryText}>
                  Decks ({selectedDecks.size} selected)
                </Text>
                <HStack spacing={2}>
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() =>
                      setSelectedDecks(
                        new Set(combinedDecks.map((d) => d.name)),
                      )
                    }
                    isDisabled={isSyncing || combinedDecks.length === 0}
                  >
                    Select All
                  </Button>
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => setSelectedDecks(new Set())}
                    isDisabled={isSyncing || selectedDecks.size === 0}
                  >
                    Clear
                  </Button>
                </HStack>
              </HStack>

              <InputGroup size="sm">
                <InputLeftElement pointerEvents="none" color="gray.400">
                  <IconSearch size={14} />
                </InputLeftElement>
                <Input
                  value={deckSearch}
                  onChange={(e) => setDeckSearch(e.target.value)}
                  placeholder="Filter decks..."
                  rounded="lg"
                  isDisabled={isSyncing}
                />
              </InputGroup>

              <Box
                maxH="220px"
                overflowY="auto"
                borderWidth="1px"
                borderColor={borderColor}
                rounded="xl"
              >
                {combinedDecks.length === 0 ? (
                  <Text p={4} fontSize="sm" color={secondaryText} textAlign="center">
                    {connState === "connected"
                      ? "No matching decks found."
                      : "Connect Anki Desktop to load your Anki decks."}
                  </Text>
                ) : (
                  combinedDecks.map((deck) => {
                    const checked = selectedDecks.has(deck.name);
                    const depth = deck.name.split("::").length - 1;
                    const shortLabel =
                      depth > 0 ? deck.name.split("::").pop() : deck.name;
                    return (
                      <HStack
                        key={deck.name}
                        pl={3 + Math.min(depth, 4) * 5}
                        pr={3}
                        py={2}
                        spacing={3}
                        cursor={isSyncing ? "default" : "pointer"}
                        bg={checked ? selectedRowBg : "transparent"}
                        borderBottomWidth="1px"
                        borderColor={borderColor}
                        _last={{ borderBottomWidth: 0 }}
                        onClick={() => {
                          if (!isSyncing) toggleDeck(deck.name);
                        }}
                      >
                        <Checkbox
                          isChecked={checked}
                          colorScheme="purple"
                          pointerEvents="none"
                          onChange={() => {}}
                        />
                        <Text
                          fontSize="sm"
                          fontWeight={checked ? 700 : 500}
                          flex={1}
                          noOfLines={1}
                          title={deck.name}
                        >
                          {shortLabel}
                        </Text>
                        <HStack spacing={1.5} flexShrink={0}>
                          {deck.ankiTotal !== null && (
                            <Badge colorScheme="blue" fontSize="2xs">
                              Anki: {deck.ankiTotal}
                            </Badge>
                          )}
                          {deck.pnoTotal !== null && (
                            <Badge colorScheme="purple" fontSize="2xs">
                              PNO: {deck.pnoTotal}
                            </Badge>
                          )}
                        </HStack>
                      </HStack>
                    );
                  })
                )}
              </Box>
            </Stack>

            {/* Sync Options */}
            <Stack
              spacing={2}
              p={3}
              rounded="xl"
              bg={cardBg}
              borderWidth="1px"
              borderColor={borderColor}
            >
              <Checkbox
                size="sm"
                colorScheme="purple"
                isChecked={syncProgress}
                isDisabled={isSyncing}
                onChange={(e) => setSyncProgress(e.target.checked)}
              >
                <Text fontSize="sm" fontWeight={600}>
                  Sync scheduling &amp; review progress
                </Text>
              </Checkbox>
              {syncProgress && syncMode !== "push" && (
                <Checkbox
                  size="sm"
                  pl={5}
                  colorScheme="orange"
                  isChecked={forceOverwriteProgress}
                  isDisabled={isSyncing}
                  onChange={(e) => setForceOverwriteProgress(e.target.checked)}
                >
                  <Text fontSize="xs" color={secondaryText}>
                    Force Anki Desktop scheduling to overwrite PNO on conflicts
                  </Text>
                </Checkbox>
              )}
              {syncMode !== "push" && (
                <Checkbox
                  size="sm"
                  colorScheme="purple"
                  isChecked={syncMedia}
                  isDisabled={isSyncing}
                  onChange={(e) => setSyncMedia(e.target.checked)}
                >
                  <Text fontSize="sm" fontWeight={600}>
                    Sync audio &amp; image media
                  </Text>
                </Checkbox>
              )}
              <Checkbox
                size="sm"
                colorScheme="purple"
                isChecked={syncAnkiWeb}
                isDisabled={isSyncing}
                onChange={(e) => setSyncAnkiWeb(e.target.checked)}
              >
                <Text fontSize="sm" fontWeight={600}>
                  Sync Anki Desktop with AnkiWeb after completion
                </Text>
              </Checkbox>
            </Stack>

            {/* Manual Global Settings Notice */}
            {syncProgress && syncMode !== "push" && (
              <Alert
                status="info"
                rounded="xl"
                variant="subtle"
                alignItems="flex-start"
              >
                <AlertIcon mt={0.5} />
                <Box flex={1}>
                  <AlertTitle fontSize="xs">
                    Global Anki settings not exposed by AnkiConnect
                  </AlertTitle>
                  <AlertDescription fontSize="xs" mt={1}>
                    <Stack spacing={1}>
                      <Text>
                        If changed from defaults, match them manually in{" "}
                        <strong>Deck Options</strong>:
                      </Text>
                      <Text>
                        • <strong>Next day starts at</strong> (default 4h): Anki{" "}
                        <em>Tools → Preferences → Review</em> · Web{" "}
                        <em>Next day starts at (hour)</em>
                      </Text>
                      <Text>
                        • <strong>Learn ahead limit</strong> (default 20m): Anki{" "}
                        <em>Tools → Preferences → Review</em> · Web{" "}
                        <em>Learn ahead limit (minutes)</em>
                      </Text>
                      <Text>
                        • <strong>FSRS short-term with steps</strong> (off by
                        default): Anki <em>Deck Options → FSRS</em> · Web{" "}
                        <em>Enable short-term scheduling with steps</em>
                      </Text>
                    </Stack>
                  </AlertDescription>
                </Box>
              </Alert>
            )}

            {/* Live Progress */}
            {(isSyncing || progressLabel) && !summary && (
              <Stack spacing={1.5}>
                <HStack justify="space-between">
                  <Text fontSize="xs" fontWeight={600} color={secondaryText}>
                    {progressLabel}
                  </Text>
                  <Text fontSize="xs" fontWeight={700}>
                    {progressPct}%
                  </Text>
                </HStack>
                <Progress
                  value={progressPct}
                  size="sm"
                  colorScheme="purple"
                  rounded="full"
                  hasStripe={isSyncing}
                  isAnimated={isSyncing}
                />
              </Stack>
            )}

            {/* Completion Summary */}
            {summary && (
              <Alert status="success" rounded="xl" alignItems="flex-start">
                <IconCheck size={18} style={{ marginTop: 2 }} />
                <Box ml={3} flex={1}>
                  <AlertTitle fontSize="sm">
                    Synced {summary.decksProcessed} deck(s)
                  </AlertTitle>
                  <AlertDescription fontSize="xs" mt={1}>
                    <Stack spacing={0.5}>
                      <Text>
                        Pulled to PNO: {summary.cardsCreatedInPno} created,{" "}
                        {summary.cardsUpdatedInPno} updated,{" "}
                        {summary.schedulesUpdatedInPno} schedule(s) updated
                      </Text>
                      <Text>
                        Media uploaded: {summary.mediaUploaded} file(s)
                      </Text>
                      <Text>
                        Pushed to Anki: {summary.progressPushedToAnki} progress
                        update(s), {summary.notesCreatedInAnki} new note(s)
                      </Text>
                      <Text>
                        AnkiWeb sync:{" "}
                        {summary.ankiWebSynced ? "Completed" : "Not run"}
                      </Text>
                      {summary.warnings.map((w, i) => (
                        <Text key={i} color="orange.600">
                          {w}
                        </Text>
                      ))}
                    </Stack>
                  </AlertDescription>
                </Box>
              </Alert>
            )}
          </Stack>
        </ModalBody>

        <ModalFooter gap={3}>
          <Button variant="ghost" onClick={onClose} isDisabled={isSyncing}>
            {summary ? "Close" : "Cancel"}
          </Button>
          <Button
            colorScheme="purple"
            leftIcon={<IconArrowsExchange size={16} />}
            isLoading={isSyncing}
            loadingText="Syncing..."
            isDisabled={
              connState !== "connected" ||
              selectedDecks.size === 0 ||
              isSyncing
            }
            onClick={() => void handleStartSync()}
          >
            {summary ? "Sync Again" : "Start Sync"}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
};

export default AnkiConnectSyncModal;
