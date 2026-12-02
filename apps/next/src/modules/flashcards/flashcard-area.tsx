import React from "react";

import { shuffleArray } from "@pno/lib/array";

import { RootFlashcardWrapper } from "../../components/root-flashcard-wrapper";
import { useSetFolderUnison } from "../../hooks/use-set-folder-unison";
import { useContainerContext } from "../../stores/use-container-store";

export const FlashcardArea = () => {
  const { terms } = useSetFolderUnison();
  if (!terms) throw new Error("Terms data is missing in unison!");

  const _termOrder = React.useMemo(
    () => [...terms].sort((a, b) => a.rank - b.rank).map((t) => t.id),
    [terms],
  );
  const termOrderKey = React.useMemo(
    () => _termOrder.join("\0"),
    [_termOrder],
  );

  const shuffle = useContainerContext((s) => s.shuffleFlashcards);
  const [termOrder, setTermOrder] = React.useState<string[]>(() =>
    shuffle ? shuffleArray(Array.from(_termOrder)) : _termOrder,
  );
  const prevDepsRef = React.useRef({ shuffle, termOrderKey });

  React.useEffect(() => {
    if (
      prevDepsRef.current.shuffle === shuffle &&
      prevDepsRef.current.termOrderKey === termOrderKey
    ) {
      return;
    }
    prevDepsRef.current = { shuffle, termOrderKey };
    setTermOrder(shuffle ? shuffleArray(Array.from(_termOrder)) : _termOrder);
  }, [shuffle, termOrderKey, _termOrder]);

  return (
    <RootFlashcardWrapper
      h={{ base: "min(62dvh, 420px)", md: "max(calc(100vh - 240px), 560px)" }}
      terms={terms}
      termOrder={termOrder}
    />
  );
};
