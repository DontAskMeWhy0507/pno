import { AnimatePresence, motion, useAnimationControls } from "framer-motion";
import throttle from "lodash.throttle";
import React from "react";

import type { StudiableTerm } from "@pno/interfaces/studiable-term";
import { api } from "@pno/trpc";

import { Box } from "@chakra-ui/react";

import { useSetFolderUnison } from "../hooks/use-set-folder-unison";
import { useContainerContext } from "../stores/use-container-store";
import { useSetPropertiesStore } from "../stores/use-set-properties-store";
import { useSortFlashcardsContext } from "../stores/use-sort-flashcards-store";
import { Flashcard } from "./flashcard";
import { RootFlashcardContext } from "./root-flashcard-wrapper";
import { SortFlashcardProgress } from "./sort-flashcard-progress";
import { SortableShortcutLayer } from "./sortable-shortcut-layer";

export const SortFlashcardWrapper = () => {
  const { id, container, entityType } = useSetFolderUnison();
  const setIsDirty = useSetPropertiesStore((s) => s.setIsDirty);
  const { h, editTerm, starTerm } = React.useContext(RootFlashcardContext);
  const controls = useAnimationControls();

  const starredTerms = useContainerContext((s) => s.starredTerms);
  const cardsAnswerWith = useContainerContext((s) => s.cardsAnswerWith);
  const shouldFlip = cardsAnswerWith == "Word";

  const termsThisRound = useSortFlashcardsContext((s) => s.termsThisRound);
  const index = useSortFlashcardsContext((s) => s.index);
  const currentRound = useSortFlashcardsContext((s) => s.currentRound);
  const progressView = useSortFlashcardsContext((s) => s.progressView);
  const stateMarkStillLearning = useSortFlashcardsContext(
    (s) => s.markStillLearning,
  );
  const stateMarkKnown = useSortFlashcardsContext((s) => s.markKnown);
  const stateNextRound = useSortFlashcardsContext((s) => s.nextRound);
  const stateGoBack = useSortFlashcardsContext((s) => s.goBack);

  const term = !progressView ? termsThisRound[index] : undefined;

  const put = api.studiableTerms.put.useMutation();
  const apiDelete = api.studiableTerms.delete.useMutation();

  const setDirtyProps = {
    onSuccess: () => {
      setIsDirty(true);
    },
  };

  const apiCompleteCardsRound = api.container.completeCardsRound.useMutation();
  const apiResetCardsProgress =
    api.container.resetCardsProgress.useMutation(setDirtyProps);

  type Flashcard = StudiableTerm & { isFlipped: boolean; index: number };
  const [visibleFlashcards, setVisibleFlashcards] = React.useState<Flashcard[]>(
    !progressView && term ? [{ ...term, isFlipped: shouldFlip, index }] : [],
  );

  const [hasUserEngaged, setHasUserEngaged] = React.useState(false);
  const [state, setState] = React.useState<"stillLearning" | "known">();
  const isFlippingRef = React.useRef(false);

  React.useEffect(() => {
    isFlippingRef.current = false;
  }, [term?.id]);

  const allowAnimation = React.useCallback(() => {
    setHasUserEngaged(true);
    requestAnimationFrame(() => {
      setHasUserEngaged(false);
    });
  }, []);

  const flipCard = async (id: string) => {
    if (isFlippingRef.current) return;
    if (!visibleFlashcards.some((f) => f.id === id)) return;
    isFlippingRef.current = true;

    setVisibleFlashcards((prev) =>
      prev.map((card) =>
        card.id === id ? { ...card, isFlipped: !card.isFlipped } : card,
      ),
    );

    try {
      controls.set({
        rotateX: -90,
      });
      await controls.start({
        rotateX: 0,
        transition: {
          duration: 0.14,
        },
      });
    } finally {
      isFlippingRef.current = false;
    }
  };

  const markCard = (term: StudiableTerm, know: boolean) => {
    if (!term) return;
    isFlippingRef.current = false;
    allowAnimation();
    setState(know ? "known" : "stillLearning");
    controls.set({ zIndex: 105 });

    if (know) stateMarkKnown(term.id);
    else stateMarkStillLearning(term.id);

    put.mutate({
      id: term.id,
      containerId: container.id,
      mode: "Flashcards",
      correctness: know ? 1 : -1,
      appearedInRound: currentRound,
      incorrectCount: term.incorrectCount || 0,
    });
  };

  const markCardRef = React.useRef(markCard);
  markCardRef.current = markCard;

  const markCardCallback = React.useMemo(
    () =>
      throttle(
        (t: StudiableTerm, know: boolean) => markCardRef.current(t, know),
        200,
        { trailing: false },
      ),
    [],
  );

  React.useEffect(() => {
    return () => {
      markCardCallback.cancel();
    };
  }, [markCardCallback]);

  const goBack = () => {
    const newIndex = index - 1;
    const studiableTerm = termsThisRound[newIndex];
    if (!studiableTerm) return;
    setState(studiableTerm.correctness == 1 ? "known" : "stillLearning");

    apiDelete.mutate({
      id: studiableTerm.id,
      containerId: container.id,
      mode: "Flashcards",
    });

    allowAnimation();
    stateGoBack();
  };

  React.useEffect(() => {
    if (!progressView && term)
      setVisibleFlashcards([{ ...term, isFlipped: shouldFlip, index }]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [term, shouldFlip]);

  React.useEffect(() => {
    if (progressView) {
      setHasUserEngaged(false);
      setVisibleFlashcards([]);
    }
  }, [progressView]);

  const onNextRound = () => {
    stateNextRound();

    apiCompleteCardsRound.mutate({
      entityId: id,
      type: entityType == "set" ? "StudySet" : "Folder",
    });
  };

  const onResetProgress = () => {
    apiResetCardsProgress.mutate({
      entityId: id,
      type: entityType == "set" ? "StudySet" : "Folder",
    });
  };

  return (
    <>
      <Box width="100%" height={h} position="relative">
        {progressView ? (
          <SortFlashcardProgress
            h={h}
            onNextRound={onNextRound}
            onResetProgress={onResetProgress}
          />
        ) : (
          <SortableShortcutLayer
            triggerFlip={async () => {
              if (visibleFlashcards.length)
                await flipCard(visibleFlashcards[0]!.id);
            }}
            triggerStillLearning={() => markCardCallback(term!, false)}
            triggerKnow={() => markCardCallback(term!, true)}
          />
        )}
        <AnimatePresence>
          {visibleFlashcards.map((t, i) => (
            <motion.div
              id="sortable-flashcard"
              key={`flashcard-${t.id}-${i}`}
              animate={controls}
              style={{
                position: "absolute",
                top: 0,
                left: 0,
                width: "100%",
                transformPerspective: 1500,
                zIndex: 100,
                borderRadius: "12px",
                outlineWidth: "3px",
                outlineStyle: "solid",
                outlineColor:
                  state == "known"
                    ? "rgba(104, 211, 145, 0)"
                    : "rgba(252, 129, 129, 0)",
                transformOrigin: "center",
                scale: 1,
              }}
              onClick={() => flipCard(t.id)}
              exit={
                hasUserEngaged
                  ? {
                      pointerEvents: "none",
                      outlineColor:
                        state == "known"
                          ? [null, "rgba(104, 211, 145, 1)"]
                          : [null, "rgba(252, 129, 129, 1)"],
                      opacity: [1, 1, 0],
                      scale: [1, 1.05, 0.8],
                      rotateZ: [0, state == "known" ? -5 : 5, 0],
                      translateX:
                        state == "known" ? [0, -50, 200] : [0, 50, -200],
                      transition: {
                        ease: "easeIn",
                        times: [0, 0.3, 1],
                      },
                    }
                  : undefined
              }
            >
              <Flashcard
                h={h}
                term={t}
                index={t.index}
                isFlipped={t.isFlipped}
                numTerms={termsThisRound.length}
                onLeftAction={() => markCardCallback(term!, false)}
                onRightAction={() => markCardCallback(term!, true)}
                onBackAction={goBack}
                starred={starredTerms.includes(t.id)}
                onRequestEdit={() => editTerm(t, t.isFlipped)}
                onRequestStar={() => starTerm(t)}
                variant="sortable"
              />
            </motion.div>
          ))}
        </AnimatePresence>
      </Box>
    </>
  );
};
