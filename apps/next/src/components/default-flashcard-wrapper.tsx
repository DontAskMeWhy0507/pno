import { motion, useAnimationControls } from "framer-motion";
import React from "react";

import { useContainerContext } from "../stores/use-container-store";
import { Flashcard } from "./flashcard";
import { FlashcardShorcutLayer } from "./flashcard-shortcut-layer";
import { RootFlashcardContext } from "./root-flashcard-wrapper";

export const DefaultFlashcardWrapper = () => {
  const { terms, termOrder, h, editTerm, starTerm } =
    React.useContext(RootFlashcardContext);

  const controls = useAnimationControls();

  const cardsAnswerWith = useContainerContext((s) => s.cardsAnswerWith);
  const autoplayFlashcards = useContainerContext((s) => s.autoplayFlashcards);
  const cardsStudyStarred = useContainerContext((s) => s.cardsStudyStarred);
  const shouldFlip = cardsAnswerWith == "Word";

  const starredTerms = useContainerContext((s) => s.starredTerms);

  const sortedTerms = React.useMemo(() => {
    const termMap = new Map(terms.map((t) => [t.id, t]));
    const ordered = termOrder
      .map((id) => termMap.get(id))
      .filter((t): t is NonNullable<typeof t> => !!t);
    if (!cardsStudyStarred) return ordered;
    const starredOnly = ordered.filter((t) => starredTerms.includes(t.id));
    return starredOnly.length > 0 ? starredOnly : ordered;
  }, [terms, termOrder, cardsStudyStarred, starredTerms]);

  const [index, setIndex] = React.useState(0);
  const indexRef = React.useRef(index);
  indexRef.current = index;

  React.useEffect(() => {
    setIndex(0);
  }, [termOrder]);

  React.useEffect(() => {
    if (sortedTerms.length > 0 && index >= sortedTerms.length) {
      setIndex(sortedTerms.length - 1);
    }
  }, [sortedTerms.length, index]);

  const sortedLenRef = React.useRef(sortedTerms.length);
  sortedLenRef.current = sortedTerms.length;
  const shouldFlipRef = React.useRef(shouldFlip);
  shouldFlipRef.current = shouldFlip;

  const [isFlipped, setIsFlipped] = React.useState(shouldFlip);
  const flippedRef = React.useRef(isFlipped);
  flippedRef.current = isFlipped;
  const isFlippingRef = React.useRef(false);

  React.useEffect(() => {
    setIsFlipped(shouldFlip);
  }, [shouldFlip]);

  const term = sortedTerms[index];
  const starred = term ? starredTerms.includes(term.id) : false;

  React.useEffect(() => {
    isFlippingRef.current = false;
  }, [term?.id]);

  const onPrev = async () => {
    if (sortedTerms.length === 0 || index === 0) return;

    isFlippingRef.current = false;
    controls.stop();
    setIsFlipped(shouldFlip);
    setIndex((i) => (i - 1 + sortedTerms.length) % sortedTerms.length);
    await animateTransition(false);
  };

  const onNext = async () => {
    if (sortedTerms.length === 0 || index >= sortedTerms.length - 1) return;

    isFlippingRef.current = false;
    controls.stop();
    setIsFlipped(shouldFlip);
    setIndex((i) => (i + 1) % sortedTerms.length);
    await animateTransition();
  };

  const flipCard = async () => {
    if (isFlippingRef.current) return;
    isFlippingRef.current = true;
    setIsFlipped((f) => !f);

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

  React.useEffect(() => {
    if (!autoplayFlashcards) return;

    const interval = setInterval(() => {
      void (async () => {
        if (sortedLenRef.current === 0) return;
        if (flippedRef.current !== shouldFlipRef.current) {
          setIsFlipped(shouldFlipRef.current);

          if (indexRef.current >= sortedLenRef.current - 1) {
            setIndex(0);
            await animateTransition();
          } else {
            setIndex((i) => (i + 1) % sortedLenRef.current);
            await animateTransition();
          }
        } else {
          await flipCard();
        }
      })();
    }, 3000);

    return () => clearInterval(interval);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoplayFlashcards]);

  const animateTransition = async (next = true) => {
    controls.set({ rotateY: next ? 20 : -20, translateX: next ? -50 : 50 });
    await controls.start({
      rotateY: 0,
      translateX: 0,
      transition: {
        ease: "easeOut",
      },
    });
  };

  return (
    <motion.div
      animate={controls}
      style={{
        width: "100%",
        transformPerspective: 1500,
        zIndex: 100,
      }}
      onClick={flipCard}
    >
      <FlashcardShorcutLayer
        triggerFlip={flipCard}
        triggerPrev={onPrev}
        triggerNext={onNext}
      />
      {term && (
        <Flashcard
          h={h}
          term={term}
          index={index}
          isFlipped={isFlipped}
          numTerms={sortedTerms.length}
          onLeftAction={onPrev}
          onRightAction={onNext}
          starred={starred}
          onRequestEdit={() => editTerm(term, isFlipped)}
          onRequestStar={() => starTerm(term)}
        />
      )}
    </motion.div>
  );
};
