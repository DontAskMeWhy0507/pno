import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Box,
  Button,
  Card,
  CardBody,
  Divider,
  HStack,
  Input,
  Stack,
  Text,
  Wrap,
  WrapItem,
  useColorMode,
  useColorModeValue,
} from "@chakra-ui/react";
import { IconPlayerPlay } from "@tabler/icons-react";
import {
  computeTypeAnswerDiff,
  stripAnkiHtmlToPlainText,
} from "@pno/lib/src/anki/card-browser";
import {
  extractAnkiAudioSources,
  sanitizeAnkiHtml,
  stripFrontSidePrefix,
} from "@pno/lib/src/anki/template";
import { getAnkiFallbackMediaUrl } from "@pno/lib/src/anki/media-fallback";
import { scopeAnkiCss } from "@pno/lib/src/anki/presets";
import { AnkiAudioPlayer, stopAllAnkiAudio } from "./anki-audio-player";

declare global {
  interface Window {
    MathJax?: {
      tex?: Record<string, unknown>;
      svg?: Record<string, unknown>;
      typesetPromise?: (elements?: HTMLElement[]) => Promise<void>;
    };
  }
}

let mathJaxLoaderPromise: Promise<void> | null = null;

function ensureMathJaxLoaded(): Promise<void> {
  if (typeof window === "undefined") return Promise.resolve();
  if (window.MathJax?.typesetPromise) return Promise.resolve();
  if (mathJaxLoaderPromise) return mathJaxLoaderPromise;

  mathJaxLoaderPromise = new Promise<void>((resolve) => {
    window.MathJax = {
      tex: {
        inlineMath: [["\\(", "\\)"]],
        displayMath: [
          ["\\[", "\\]"],
          ["$$", "$$"],
        ],
      },
      svg: { fontCache: "global" },
    };
    const script = document.createElement("script");
    script.src =
      "https://cdn.jsdelivr.net/npm/mathjax@3.2.2/es5/tex-svg.js";
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => {
      mathJaxLoaderPromise = null;
      resolve();
    };
    document.head.appendChild(script);
  });
  return mathJaxLoaderPromise;
}

export interface AnkiCardProps {
  frontHtml: string;
  backHtml: string;
  assetUrl?: string | null;
  customCss?: string | null;
  isAnswerShown: boolean;
  replaySignal?: number;
  disableAutoPlay?: boolean;
  onFlip?: () => void;
  answerRef?: React.RefObject<HTMLDivElement>;
}

export const AnkiCard: React.FC<AnkiCardProps> = React.memo(
  ({
    frontHtml,
    backHtml,
    assetUrl,
    customCss,
    isAnswerShown,
    replaySignal = 0,
    disableAutoPlay = false,
    onFlip,
    answerRef,
  }) => {
  const { colorMode } = useColorMode();
  const cardBg = useColorModeValue("white", "gray.800");
  const borderColor = useColorModeValue("gray.200", "gray.700");
  const clozeBg = useColorModeValue("orange.100", "orange.900");
  const clozeColor = useColorModeValue("orange.800", "orange.200");
  const hintLinkColor = useColorModeValue("orange.600", "orange.300");

  const safeFrontHtml = useMemo(
    () => sanitizeAnkiHtml(frontHtml).html,
    [frontHtml],
  );
  const { safeBackHtml, didStripFrontSide } = useMemo(() => {
    const cleaned = sanitizeAnkiHtml(backHtml).html;
    const stripped = stripFrontSidePrefix(safeFrontHtml, cleaned);
    return {
      safeBackHtml: stripped,
      didStripFrontSide: stripped !== cleaned.trim(),
    };
  }, [backHtml, safeFrontHtml]);

  const hideBlankedClozeFront = useMemo(
    () =>
      isAnswerShown &&
      !didStripFrontSide &&
      /\banki-cloze\b/.test(safeFrontHtml) &&
      /\banki-cloze\b/.test(safeBackHtml),
    [isAnswerShown, didStripFrontSide, safeFrontHtml, safeBackHtml],
  );

  const typePromptInfo = useMemo(() => {
    const expectedMatch = safeBackHtml.match(
      /<div\b[^>]*class=["'][^"']*anki-type-result[^"']*["'][^>]*>([\s\S]*?)<\/div>/i,
    );
    const expectedAnswer = expectedMatch?.[1]
      ? stripAnkiHtmlToPlainText(expectedMatch[1])
      : "";
    const hasInput =
      expectedAnswer.length > 0 ||
      /<(?:input|span)\b[^>]*anki-type-ans[^>]*>(?:<\/span>)?/i.test(
        safeFrontHtml,
      ) ||
      /\[\[type:[^\]]+\]\]/i.test(safeFrontHtml);
    const cleanedFront = safeFrontHtml
      .replace(
        /<(?:input|span)\b[^>]*anki-type-ans[^>]*>(?:<\/span>)?/gi,
        "",
      )
      .replace(/\[\[type:[^\]]+\]\]/gi, "");
    const cleanedBack = safeBackHtml.replace(
      /<div\b[^>]*class=["'][^"']*anki-type-result[^"']*["'][^>]*>[\s\S]*?<\/div>/gi,
      "",
    );
    return {
      hasTypeInput: hasInput,
      displayFrontHtml: cleanedFront,
      displayBackHtml: cleanedBack,
      expectedAnswer,
    };
  }, [safeFrontHtml, safeBackHtml]);

  const [typedAnswer, setTypedAnswer] = useState("");
  useEffect(() => {
    setTypedAnswer("");
  }, [frontHtml]);

  const typeDiff = useMemo(() => {
    if (!isAnswerShown || !typePromptInfo.hasTypeInput || !typePromptInfo.expectedAnswer) {
      return null;
    }
    return computeTypeAnswerDiff(typedAnswer, typePromptInfo.expectedAnswer);
  }, [
    isAnswerShown,
    typePromptInfo.hasTypeInput,
    typePromptInfo.expectedAnswer,
    typedAnswer,
  ]);

  const needsMath = useMemo(
    () =>
      /\\\(|\\\[|\$\$/.test(safeFrontHtml) ||
      (isAnswerShown && /\\\(|\\\[|\$\$/.test(safeBackHtml)),
    [safeFrontHtml, safeBackHtml, isAnswerShown],
  );

  useEffect(() => {
    if (!needsMath || !cardBodyRef.current) return;
    let cancelled = false;
    void ensureMathJaxLoaded().then(() => {
      if (cancelled || !cardBodyRef.current) return;
      void window.MathJax?.typesetPromise?.([cardBodyRef.current]);
    });
    return () => {
      cancelled = true;
    };
  }, [needsMath, safeFrontHtml, safeBackHtml, isAnswerShown]);

  const scopedCss = useMemo(
    () => (customCss ? scopeAnkiCss(customCss, ".anki-card-surface") : ""),
    [customCss],
  );

  // Extract all audio files in document order on each side
  const frontAudioSources = useMemo(
    () => extractAnkiAudioSources(safeFrontHtml),
    [safeFrontHtml],
  );
  const backAudioSources = useMemo(
    () => extractAnkiAudioSources(safeBackHtml),
    [safeBackHtml],
  );

  // Distinct back audio files (avoid re-playing front pronunciation on answer side)
  const newBackAudioSources = useMemo(() => {
    const frontSet = new Set(frontAudioSources);
    return backAudioSources.filter((src) => !frontSet.has(src));
  }, [frontAudioSources, backAudioSources]);

  const autoQueueRef = useRef<{
    side: "front" | "back";
    index: number;
  } | null>(null);
  const cardBodyRef = useRef<HTMLDivElement | null>(null);
  const [triggers, setTriggers] = useState<Record<string, number>>({});

  useEffect(() => {
    const onSyncComplete = () => {
      const root = cardBodyRef.current;
      if (!root) return;
      const imgs = root.querySelectorAll("img");
      imgs.forEach((img) => {
        if (!img.complete || img.naturalWidth === 0) {
          delete img.dataset.fallbackApplied;
          const attrSrc = img.getAttribute("src");
          if (attrSrc) {
            img.src = attrSrc;
          }
        }
      });
    };
    window.addEventListener("ankiMediaSyncComplete", onSyncComplete);
    return () => {
      window.removeEventListener("ankiMediaSyncComplete", onSyncComplete);
    };
  }, []);

  const triggerClip = useCallback((side: "front" | "back", index: number) => {
    const key = `${side}-${index}`;
    setTriggers((prev) => ({
      ...prev,
      [key]: (prev[key] ?? 0) + 1,
    }));
  }, []);

  const startSideQueue = useCallback(
    (side: "front" | "back", sources: string[]) => {
      if (sources.length === 0) {
        autoQueueRef.current = null;
        return;
      }
      autoQueueRef.current = { side, index: 0 };
      triggerClip(side, 0);
    },
    [triggerClip],
  );

  // Stop active audio and auto-play sequential queue when card/side changes
  useEffect(() => {
    stopAllAnkiAudio();
    if (disableAutoPlay) {
      autoQueueRef.current = null;
      return () => stopAllAnkiAudio();
    }

    if (!isAnswerShown) {
      startSideQueue("front", frontAudioSources);
    } else {
      startSideQueue("back", newBackAudioSources);
    }

    return () => {
      stopAllAnkiAudio();
    };
  }, [
    frontHtml,
    isAnswerShown,
    disableAutoPlay,
    frontAudioSources,
    newBackAudioSources,
    startSideQueue,
  ]);

  const prevReplaySignalRef = useRef(replaySignal);

  // Replay active side's full audio sequence on R hotkey only when replaySignal increments
  useEffect(() => {
    if (replaySignal <= 0 || replaySignal === prevReplaySignalRef.current) {
      prevReplaySignalRef.current = replaySignal;
      return;
    }
    prevReplaySignalRef.current = replaySignal;
    stopAllAnkiAudio();
    if (isAnswerShown) {
      const target =
        newBackAudioSources.length > 0
          ? newBackAudioSources
          : frontAudioSources;
      const side = newBackAudioSources.length > 0 ? "back" : "front";
      startSideQueue(side, target);
    } else {
      startSideQueue("front", frontAudioSources);
    }
  }, [
    replaySignal,
    isAnswerShown,
    frontAudioSources,
    newBackAudioSources,
    startSideQueue,
  ]);

  const handleClipEnded = useCallback(
    (side: "front" | "back", idx: number, totalCount: number) => {
      const prev = autoQueueRef.current;
      if (!prev || prev.side !== side || prev.index !== idx) {
        return;
      }
      const nextIdx = idx + 1;
      if (nextIdx < totalCount) {
        autoQueueRef.current = { side, index: nextIdx };
        triggerClip(side, nextIdx);
      } else {
        autoQueueRef.current = null;
      }
    },
    [triggerClip],
  );

  const handleManualPlay = useCallback(() => {
    autoQueueRef.current = null;
  }, []);

  const frontClipEndHandlers = useMemo(
    () =>
      frontAudioSources.map(
        (_, idx) => () =>
          handleClipEnded("front", idx, frontAudioSources.length),
      ),
    [frontAudioSources, handleClipEnded],
  );

  const backClipEndHandlers = useMemo(
    () =>
      newBackAudioSources.map(
        (_, idx) => () =>
          handleClipEnded("back", idx, newBackAudioSources.length),
      ),
    [newBackAudioSources, handleClipEnded],
  );

  const handlePlayAllFront = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      startSideQueue("front", frontAudioSources);
    },
    [frontAudioSources, startSideQueue],
  );

  const handlePlayAllBack = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      startSideQueue("back", newBackAudioSources);
    },
    [newBackAudioSources, startSideQueue],
  );

  // Interactive click-to-reveal for Anki {{hint:Field}} elements & <details>
  const handleHintInteraction = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    if (!target) return;

    // Allow native <details>/<summary> hints without flipping the card
    if (target.closest("details, summary")) {
      e.stopPropagation();
      return;
    }

    const hintTrigger = target.closest(
      "a.hint, button.hint, [data-anki-hint-toggle]",
    ) as HTMLElement | null;
    if (!hintTrigger) return;

    e.preventDefault();
    e.stopPropagation();

    const root = cardBodyRef.current;
    let revealed = false;

    // 1. Explicit target via data-hint-target or href="#id"
    const targetId =
      hintTrigger.getAttribute("data-hint-target") ??
      (hintTrigger.getAttribute("href")?.startsWith("#")
        ? hintTrigger.getAttribute("href")!.slice(1)
        : null);
    if (targetId && root) {
      const linked = root.querySelector<HTMLElement>(`#${CSS.escape(targetId)}`);
      if (linked) {
        linked.style.display = "block";
        linked.removeAttribute("hidden");
        revealed = true;
      }
    }

    // 2. Adjacent sibling hint container (standard Anki {{hint:Field}} DOM)
    if (!revealed) {
      let sibling = hintTrigger.nextElementSibling as HTMLElement | null;
      while (sibling) {
        if (
          sibling.classList.contains("hint") ||
          sibling.classList.contains("anki-hint-content") ||
          sibling.style.display === "none" ||
          sibling.hasAttribute("hidden")
        ) {
          sibling.style.display = "block";
          sibling.removeAttribute("hidden");
          revealed = true;
          break;
        }
        sibling = sibling.nextElementSibling as HTMLElement | null;
      }
    }

    if (revealed) {
      hintTrigger.style.display = "none";
    }
  }, []);

  const showSeparateAsset =
    !!assetUrl &&
    !safeFrontHtml.includes(assetUrl) &&
    !safeBackHtml.includes(assetUrl);

  return (
    <Card
      bg={cardBg}
      borderWidth="2px"
      borderColor={borderColor}
      rounded="2xl"
      shadow="md"
      w="full"
      minH={{ base: "260px", md: "400px" }}
      display="flex"
      flexDirection="column"
      justifyContent="center"
      position="relative"
      p={{ base: 4, sm: 6, md: 8 }}
      onClick={!isAnswerShown ? onFlip : undefined}
      cursor={!isAnswerShown && onFlip ? "pointer" : "default"}
      userSelect={!isAnswerShown ? "none" : "text"}
      sx={{
        overflowWrap: "anywhere",
        wordBreak: "break-word",
        ".cloze, .anki-cloze": {
          bg: clozeBg,
          color: clozeColor,
          fontWeight: "bold",
          px: 1.5,
          py: 0.5,
          rounded: "md",
        },
        ".anki-img, img": {
          maxW: "100%",
          maxH: { base: "200px", md: "260px" },
          objectFit: "contain",
          mx: "auto",
          my: 2,
          rounded: "lg",
        },
        "a.hint, button.hint, [data-anki-hint-toggle]": {
          color: hintLinkColor,
          textDecoration: "underline",
          cursor: "pointer",
          display: "inline-block",
          mt: 2,
          fontSize: "0.9em",
          fontWeight: 500,
        },
        "div.hint, span.hint, .anki-hint-content": {
          mt: 2,
          fontSize: "0.92em",
        },
      }}
    >
      {scopedCss && <style dangerouslySetInnerHTML={{ __html: scopedCss }} />}
      <CardBody
        ref={cardBodyRef}
        className={
          colorMode === "dark"
            ? "anki-card-surface nightMode night_mode"
            : "anki-card-surface"
        }
        onClick={handleHintInteraction}
        display="flex"
        flexDirection="column"
        alignItems="center"
        justifyContent="center"
        px={{ base: 1, sm: 3 }}
        py={{ base: 2, sm: 4 }}
        onErrorCapture={(e) => {
          const target = e.target;
          if (
            target instanceof HTMLImageElement &&
            !target.dataset.fallbackApplied
          ) {
            const fallbackUrl = getAnkiFallbackMediaUrl(target.src);
            if (fallbackUrl && fallbackUrl !== target.src) {
              target.dataset.fallbackApplied = "1";
              target.src = fallbackUrl;
            }
          }
        }}
      >
        {/* Question Side */}
        {!hideBlankedClozeFront && (
          <Box
            textAlign="center"
            fontSize={{ base: "lg", md: "2xl" }}
            lineHeight="1.6"
            w="full"
          >
            <div
              dangerouslySetInnerHTML={{ __html: typePromptInfo.displayFrontHtml }}
            />
            {typePromptInfo.hasTypeInput && !isAnswerShown && (
              <Box
                mt={4}
                maxW="420px"
                mx="auto"
                onClick={(e) => e.stopPropagation()}
              >
                <Input
                  value={typedAnswer}
                  onChange={(e) => setTypedAnswer(e.target.value)}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === "Enter") {
                      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                      e.preventDefault();
                      onFlip?.();
                    }
                  }}
                  placeholder="Type your answer..."
                  textAlign="center"
                  size="lg"
                  rounded="xl"
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="off"
                  spellCheck={false}
                />
              </Box>
            )}
            {frontAudioSources.length > 0 && (
              <Wrap justify="center" spacing={2} mt={3}>
                {frontAudioSources.map((src, i) => (
                  <WrapItem key={`front-audio-${src}-${i}`}>
                    <AnkiAudioPlayer
                      src={src}
                      label={
                        frontAudioSources.length > 1
                          ? `Audio ${i + 1}`
                          : undefined
                      }
                      playTrigger={triggers[`front-${i}`] ?? 0}
                      onEnded={frontClipEndHandlers[i]}
                      onManualPlay={handleManualPlay}
                    />
                  </WrapItem>
                ))}
                {frontAudioSources.length > 1 && (
                  <WrapItem>
                    <Button
                      size="sm"
                      minH="38px"
                      rounded="full"
                      variant="ghost"
                      colorScheme="gray"
                      leftIcon={<IconPlayerPlay size={15} />}
                      onClick={handlePlayAllFront}
                    >
                      Play All
                    </Button>
                  </WrapItem>
                )}
              </Wrap>
            )}
          </Box>
        )}

        {/* Answer Side */}
        {isAnswerShown && (
          <Stack
            ref={answerRef}
            spacing={4}
            w="full"
            mt={hideBlankedClozeFront ? 0 : { base: 4, md: 6 }}
            align="center"
          >
            {!hideBlankedClozeFront && <Divider borderColor={borderColor} />}
            <Box
              textAlign="center"
              fontSize={{ base: "md", md: "xl" }}
              lineHeight="1.6"
              w="full"
            >
              <div
                dangerouslySetInnerHTML={{ __html: typePromptInfo.displayBackHtml }}
              />
              {typeDiff && (
                <Stack
                  spacing={1.5}
                  mt={3}
                  p={3}
                  rounded="xl"
                  borderWidth="1px"
                  borderColor={typeDiff.isExactMatch ? "green.400" : borderColor}
                  bg={typeDiff.isExactMatch ? "green.50" : undefined}
                  _dark={typeDiff.isExactMatch ? { bg: "green.950" } : undefined}
                  maxW="480px"
                  mx="auto"
                  fontFamily="mono"
                  fontSize="md"
                >
                  {typedAnswer.trim() ? (
                    <Box>
                      {typeDiff.typedTokens.map((tok, idx) => (
                        <Box
                          as="span"
                          key={`t-${idx}`}
                          px="1px"
                          rounded="xs"
                          bg={
                            tok.status === "correct"
                              ? "green.100"
                              : "red.100"
                          }
                          color={
                            tok.status === "correct" ? "green.800" : "red.800"
                          }
                          textDecoration={
                            tok.status !== "correct" ? "line-through" : undefined
                          }
                        >
                          {tok.char}
                        </Box>
                      ))}
                    </Box>
                  ) : (
                    <Text fontSize="xs" color="gray.500">
                      (No answer typed)
                    </Text>
                  )}
                  <Box>
                    {typeDiff.expectedTokens.map((tok, idx) => (
                      <Box
                        as="span"
                        key={`e-${idx}`}
                        px="1px"
                        rounded="xs"
                        bg={tok.status === "correct" ? "green.100" : "gray.200"}
                        color={tok.status === "correct" ? "green.800" : "gray.800"}
                      >
                        {tok.char}
                      </Box>
                    ))}
                  </Box>
                </Stack>
              )}
              {showSeparateAsset && (
                /* eslint-disable-next-line @next/next/no-img-element */
                <img src={assetUrl} alt="Card visual" className="anki-img" />
              )}
              {newBackAudioSources.length > 0 && (
                <Wrap justify="center" spacing={2} mt={3}>
                  {newBackAudioSources.map((src, i) => (
                    <WrapItem key={`back-audio-${src}-${i}`}>
                      <AnkiAudioPlayer
                        src={src}
                        label={
                          newBackAudioSources.length > 1
                            ? `Audio ${i + 1}`
                            : undefined
                        }
                        playTrigger={triggers[`back-${i}`] ?? 0}
                        onEnded={backClipEndHandlers[i]}
                        onManualPlay={handleManualPlay}
                      />
                    </WrapItem>
                  ))}
                  {newBackAudioSources.length > 1 && (
                    <WrapItem>
                      <Button
                        size="sm"
                        minH="38px"
                        rounded="full"
                        variant="ghost"
                        colorScheme="gray"
                        leftIcon={<IconPlayerPlay size={15} />}
                        onClick={handlePlayAllBack}
                      >
                        Play All
                      </Button>
                    </WrapItem>
                  )}
                </Wrap>
              )}
            </Box>
          </Stack>
        )}
      </CardBody>
    </Card>
  );
  },
);

AnkiCard.displayName = "AnkiCard";

export default AnkiCard;
