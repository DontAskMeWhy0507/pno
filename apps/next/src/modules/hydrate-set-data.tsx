import { useSession } from "next-auth/react";
import Head from "next/head";
import { useRouter } from "next/router";
import React from "react";

import { EnabledFeature } from "@pno/lib/feature";
import type { Widen } from "@pno/lib/widen";
import { type RouterOutputs, api } from "@pno/trpc";

import { Button, Center, Heading, Text, VStack } from "@chakra-ui/react";

import { Loading } from "../components/loading";
import { queryEventChannel } from "../events/query";
import { useFeature } from "../hooks/use-feature";
import {
  readStudySetCache,
  writeStudySetCache,
} from "../lib/local-query-cache";
import {
  ContainerContext,
  type ContainerStore,
  type ContainerStoreProps,
  createContainerStore,
} from "../stores/use-container-store";
import { useSetPropertiesStore } from "../stores/use-set-properties-store";
import { Set404 } from "./main/set-404";
import { SetPrivate } from "./main/set-private";

type AuthedReturn = RouterOutputs["studySets"]["byId"];
type BaseReturn = Widen<AuthedReturn | RouterOutputs["studySets"]["getPublic"]>;
type StudiableType = AuthedReturn["container"]["studiableTerms"][number];
export type SetData = BaseReturn & {
  authed: boolean;
  injected?: {
    studiableLearnTerms: StudiableType[];
    studiableFlashcardTerms: StudiableType[];
  };
};
export type AuthedData = AuthedReturn & {
  authed: boolean;
  injected: {
    studiableLearnTerms: StudiableType[];
    studiableFlashcardTerms: StudiableType[];
  };
};

export interface HydrateSetDataProps {
  isPublic?: boolean;
  withDistractors?: boolean;
  withCollab?: boolean;
  disallowDirty?: boolean;
  requireFresh?: boolean;
  placeholder?: React.ReactNode;
}

export const HydrateSetData: React.FC<
  React.PropsWithChildren<HydrateSetDataProps>
> = ({
  isPublic,
  withDistractors = false,
  withCollab = false,
  disallowDirty = false,
  requireFresh,
  placeholder,
  children,
}) => {
  const router = useRouter();
  const { data: session, status } = useSession();
  const id = router.query.id as string;
  const utils = api.useContext();

  const [isDirty, setIsDirty] = useSetPropertiesStore((s) => [
    s.isDirty,
    s.setIsDirty,
  ]);

  React.useEffect(() => {
    if (
      status !== "authenticated" ||
      !session?.user?.id ||
      !id ||
      withDistractors ||
      requireFresh
    ) {
      return;
    }
    const input = { studySetId: id, withDistractors, withCollab };
    if (!utils.studySets.byId.getData(input)) {
      const cached = readStudySetCache<AuthedReturn>(session.user.id, id);
      if (cached?.data) {
        utils.studySets.byId.setData(input, cached.data);
        void utils.studySets.byId.invalidate(input);
      }
    }
  }, [
    id,
    requireFresh,
    session?.user?.id,
    status,
    utils,
    withCollab,
    withDistractors,
  ]);

  const queryKey = status == "authenticated" ? "byId" : "getPublic";
  const { data, error, refetch, isFetchedAfterMount } = (
    api.studySets[queryKey] as typeof api.studySets.byId
  ).useQuery(
    { studySetId: id, withDistractors, withCollab },
    {
      enabled: status !== "loading" && !!id && !isDirty,
      onSuccess: (data) => {
        if (isDirty) setIsDirty(false);
        const isAnkiSet =
          Array.isArray(data.tags) && data.tags.includes("anki");
        if (
          status === "authenticated" &&
          session?.user?.id &&
          !withDistractors &&
          !isAnkiSet
        ) {
          const uid = session.user.id;
          setTimeout(() => {
            writeStudySetCache(uid, id, data);
          }, 0);
        }
        queryEventChannel.emit("setQueryRefetched", createInjectedData(data));
      },
      onError: (err) => {
        if (err.data?.httpStatus == 412) {
          void router.push(`/${id}/create`);
        }
      },
    },
  );

  React.useEffect(() => {
    if (isDirty) void refetch();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isDirty]);

  const createInjectedData = React.useCallback((data: BaseReturn): SetData => {
    const terms = data.collaborators
      ? data.terms.map((t) => ({
          ...t,
          ...(t.authorId
            ? { author: data.collaborators!.find((c) => c.id == t.authorId) }
            : {}),
        }))
      : data.terms;

    if (!data.container) return { ...data, terms, authed: false };

    const studiableLearnTerms = data.container.studiableTerms.filter(
      (t) => t.mode == "Learn",
    );
    const studiableFlashcardTerms = data.container.studiableTerms.filter(
      (t) => t.mode == "Flashcards",
    );
    return {
      ...data,
      terms,
      authed: true,
      injected: {
        studiableLearnTerms,
        studiableFlashcardTerms,
      },
    };
  }, []);

  const injectedData = React.useMemo(
    () => (data ? createInjectedData(data) : null),
    [data, createInjectedData],
  );

  if (error?.data?.httpStatus == 404) return <Set404 />;
  if ([401, 403].includes(error?.data?.httpStatus || 0)) return <SetPrivate />;
  if (error && error.data?.httpStatus !== 412) {
    return (
      <Center h="60dvh" px="4">
        <VStack spacing="4" textAlign="center">
          <Heading size="md">Unable to load study set</Heading>
          <Text color="gray.500" maxW="md">
            {error.message ||
              "An unexpected network or server error occurred while loading this study set."}
          </Text>
          <Button colorScheme="blue" onClick={() => void refetch()}>
            Retry
          </Button>
        </VStack>
      </Center>
    );
  }
  if (
    status == "loading" ||
    (!isPublic && !session) ||
    !data ||
    !injectedData ||
    (disallowDirty && isDirty) ||
    (!isFetchedAfterMount && requireFresh)
  )
    return placeholder || <Loading />;

  return (
    <ContextLayer key={data.id} data={injectedData}>
      <Head>
        <title>{data.title} | PNO</title>
      </Head>
      {children}
    </ContextLayer>
  );
};

interface ContextLayerProps {
  data: SetData;
}

interface SetContextProps {
  data: SetData;
}

export const SetContext = React.createContext<SetContextProps | undefined>(
  undefined,
);

const ContextLayer: React.FC<React.PropsWithChildren<ContextLayerProps>> = ({
  data,
  children,
}) => {
  const { status } = useSession();
  const extendedFeedbackBank = useFeature(EnabledFeature.ExtendedFeedbackBank);
  const statusRef = React.useRef(status);
  statusRef.current = status;
  const extendedFeedbackBankRef = React.useRef(extendedFeedbackBank);
  extendedFeedbackBankRef.current = extendedFeedbackBank;

  const getVal = React.useCallback(
    (d: AuthedData): Partial<ContainerStoreProps> => ({
      shuffleFlashcards: d.container.shuffleFlashcards,
      shuffleLearn: d.container.shuffleLearn,
      studyStarred: d.container.studyStarred,
      answerWith: d.container.answerWith,
      starredTerms: d.container.starredTerms,
      multipleAnswerMode: d.container.multipleAnswerMode,
      extendedFeedbackBank:
        d.container.extendedFeedbackBank && extendedFeedbackBankRef.current,
      enableCardsSorting: d.container.enableCardsSorting,
      cardsStudyStarred: d.container.cardsStudyStarred,
      cardsAnswerWith: d.container.cardsAnswerWith,
      matchStudyStarred: d.container.matchStudyStarred,
    }),
    [],
  );

  const storeRef = React.useRef<ContainerStore>();
  if (!storeRef.current) {
    storeRef.current = createContainerStore(
      status == "authenticated" && data.container
        ? getVal(data as AuthedData)
        : undefined,
    );
  }

  React.useEffect(() => {
    const trigger = (nextData: SetData) => {
      if (statusRef.current == "authenticated" && nextData.container)
        storeRef.current?.setState(getVal(nextData as AuthedData));
    };

    queryEventChannel.on("setQueryRefetched", trigger);
    return () => {
      queryEventChannel.off("setQueryRefetched", trigger);
    };
  }, [getVal]);

  React.useEffect(() => {
    if (status == "authenticated" && data.container) {
      storeRef.current?.setState(getVal(data as AuthedData));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, extendedFeedbackBank, getVal]);

  const setContextValue = React.useMemo(() => ({ data }), [data]);

  return (
    <SetContext.Provider value={setContextValue}>
      <ContainerContext.Provider value={storeRef.current}>
        {children}
      </ContainerContext.Provider>
    </SetContext.Provider>
  );
};

export default HydrateSetData;
