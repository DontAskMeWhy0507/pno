import React from "react";

import { GenericLabel } from "@pno/components";
import { EvaluationResult, evaluate } from "@pno/core/evaluator";
import { placeholderLanguage } from "@pno/core/language";
import type { Question } from "@pno/interfaces";
import { api } from "@pno/trpc";

import {
  Box,
  Button,
  ButtonGroup,
  Flex,
  Input,
  Stack,
  useColorModeValue,
} from "@chakra-ui/react";

import { CharacterButtonWrapper } from "../../../../components/special-characters";
import { useAuthedSet } from "../../../../hooks/use-set";
import { useContainerContext } from "../../../../stores/use-container-store";
import { useLearnContext } from "../../../../stores/use-learn-store";
import { word } from "../../../../utils/terms";

export interface InputStateProps {
  active: Question;
  onSubmit: (guess?: string) => void;
}

export const InputState: React.FC<InputStateProps> = ({ active, onSubmit }) => {
  const { container, wordLanguage, definitionLanguage } = useAuthedSet();
  const mutlipleAnswerMode = useContainerContext((s) => s.multipleAnswerMode);
  const answerCorrectly = useLearnContext((s) => s.answerCorrectly);
  const answerIncorrectly = useLearnContext((s) => s.answerIncorrectly);
  const answerUnknownPartial = useLearnContext((s) => s.answerUnknownPartial);
  const specialCharacters = useLearnContext((s) => s.specialCharacters);
  const answered = useLearnContext((s) => s.answered);
  const status = useLearnContext((s) => s.status);

  const inputBg = useColorModeValue("gray.100", "gray.800");
  const placeholderColor = useColorModeValue("gray.600", "gray.200");

  const [answer, setAnswer] = React.useState("");

  const inputRef = React.useRef<HTMLInputElement>(null);
  const submittingRef = React.useRef(false);

  React.useEffect(() => {
    submittingRef.current = false;
  }, [active.term.id]);

  const put = api.studiableTerms.put.useMutation();

  const handleSubmit = (skip = false) => {
    if (submittingRef.current || answered || status === "unknownPartial") {
      return;
    }
    if (!skip && !answer.trim().length) return;
    submittingRef.current = true;

    if (skip) {
      onSubmit();
      answerIncorrectly(active.term.id);
      return;
    }

    onSubmit(answer.trim());

    const evaluation = evaluate(
      active.answerMode == "Definition" ? definitionLanguage : wordLanguage,
      mutlipleAnswerMode,
      answer,
      word(active.answerMode, active.term, "answer"),
    );

    if (evaluation === EvaluationResult.Correct) {
      answerCorrectly(active.term.id);

      void (async () =>
        await put.mutateAsync({
          id: active.term.id,
          containerId: container.id,
          mode: "Learn",
          correctness: 2,
          appearedInRound: active.term.appearedInRound || 0,
          incorrectCount: active.term.incorrectCount,
        }))();
    } else if (evaluation === EvaluationResult.Incorrect) {
      answerIncorrectly(active.term.id);
    } else {
      answerUnknownPartial();
    }
  };

  const handleClick = (c: string) => {
    const cursorPosition = inputRef.current?.selectionStart ?? answer.length;
    const textBeforeCursor = answer.substring(0, cursorPosition);
    const textAfterCursor = answer.substring(cursorPosition);
    setAnswer(textBeforeCursor + c + textAfterCursor);

    inputRef.current?.focus();
    requestAnimationFrame(() => {
      inputRef.current?.setSelectionRange(
        cursorPosition + 1,
        cursorPosition + 1,
      );
    });
  };

  return (
    <Stack spacing={6}>
      <Stack spacing="2">
        <GenericLabel>Your answer</GenericLabel>
        <Stack spacing="3">
          {!!specialCharacters.length && (
            <Box>
              <div style={{ margin: -4, maxHeight: 128, overflowY: "auto" }}>
                {specialCharacters.toSorted().map((c, i) => (
                  <CharacterButtonWrapper
                    key={i}
                    character={c}
                    handler={handleClick}
                  />
                ))}
              </div>
            </Box>
          )}
          <Input
            ref={inputRef}
            placeholder={`Type the ${placeholderLanguage(
              wordLanguage,
              definitionLanguage,
              active.answerMode,
            )}`}
            autoComplete="off"
            py="6"
            px="4"
            rounded="lg"
            fontWeight={700}
            bg={inputBg}
            variant="flushed"
            borderColor="transparent"
            _placeholder={{
              color: placeholderColor,
            }}
            autoFocus
            value={answer}
            onChange={(e) => setAnswer(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.repeat) {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                e.preventDefault();
                handleSubmit();
              }
            }}
          />
        </Stack>
      </Stack>
      <Flex justifyContent="end">
        <ButtonGroup>
          <Button
            variant="ghost"
            isDisabled={!!answered || status === "unknownPartial"}
            onClick={() => handleSubmit(true)}
          >
            Don&apos;t know?
          </Button>
          <Button
            isDisabled={!!answered || status === "unknownPartial"}
            onClick={() => handleSubmit()}
          >
            Answer
          </Button>
        </ButtonGroup>
      </Flex>
    </Stack>
  );
};
