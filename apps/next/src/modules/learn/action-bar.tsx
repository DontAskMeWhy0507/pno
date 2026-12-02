import React from "react";
import { AnimatePresence, motion } from "framer-motion";

import { api } from "@pno/trpc";

import { Box, Button, Container, Flex, Text } from "@chakra-ui/react";

import { useAuthedSet } from "../../hooks/use-set";
import { LearnContext, useLearnContext } from "../../stores/use-learn-store";
import { AnyKeyPressLayer } from "./any-key-press-layer";

export const ActionBar = () => {
  const { container } = useAuthedSet();
  const store = React.useContext(LearnContext)!;
  const status = useLearnContext((s) => s.status);
  const roundSummary = useLearnContext((s) => s.roundSummary);
  const acknowledgeIncorrect = useLearnContext((s) => s.acknowledgeIncorrect);
  const nextRound = useLearnContext((s) => s.nextRound);

  const put = api.studiableTerms.put.useMutation();
  const lastTransitionKeyRef = React.useRef<string | null>(null);

  const handleAcknowledgeIncorrect = (s: ReturnType<typeof store.getState>) => {
    if (s.status !== "incorrect") return;
    const active = s.roundTimeline[s.roundCounter];
    if (!active) return;

    acknowledgeIncorrect();

    if (active.type == "write") {
      put.mutate({
        id: active.term.id,
        containerId: container.id,
        mode: "Learn",
        correctness: -1,
        appearedInRound: active.term.appearedInRound || 0,
        incorrectCount: active.term.incorrectCount,
      });
    }
  };

  const visible = status == "incorrect" || !!roundSummary;

  const handleAction = () => {
    const s = store.getState();
    if (s.status !== "incorrect" && !s.roundSummary) return;

    const transitionKey = `${s.currentRound}:${s.roundCounter}:${s.status ?? ""}:${s.roundSummary ? 1 : 0}`;
    if (lastTransitionKeyRef.current === transitionKey) return;
    lastTransitionKeyRef.current = transitionKey;

    if (s.status === "incorrect") {
      handleAcknowledgeIncorrect(s);
    } else {
      nextRound();
    }
  };

  return (
    <>
      {visible && <AnyKeyPressLayer onSubmit={handleAction} />}
      <AnimatePresence>
        {visible && (
          <motion.div
            style={{ position: "fixed", bottom: 0, left: 0, width: "100%", zIndex: 50 }}
            initial={{ translateY: 80 }}
            animate={{ translateY: 0 }}
            exit={{ translateY: 80 }}
          >
            <Box
              w="full"
              bg="white"
              borderTopWidth="2px"
              borderTopColor="gray.100"
              _dark={{
                bg: "gray.800",
                borderTopColor: "gray.750",
              }}
            >
              <Container maxW="4xl" py="4">
                <Flex alignItems="center" justifyContent="space-between">
                  <Text
                    fontSize="md"
                    color="gray.500"
                    fontWeight={500}
                    display={{ base: "none", md: "flex" }}
                  >
                    Press any key to continue
                  </Text>
                  <Button
                    w={{ base: "full", md: "auto" }}
                    onClick={handleAction}
                    fontSize="sm"
                  >
                    Continue
                    {roundSummary && ` to round ${roundSummary.round + 2}`}
                  </Button>
                </Flex>
              </Container>
            </Box>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
};
