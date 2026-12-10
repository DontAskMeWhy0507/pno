import { useSession } from "next-auth/react";
import { useRouter } from "next/router";
import React from "react";

import { Link } from "@pno/components";
import { api } from "@pno/trpc";

import {
  Button,
  ButtonGroup,
  Center,
  Flex,
  HStack,
  Heading,
  IconButton,
  LinkBox,
  LinkOverlay,
  Menu,
  MenuButton,
  MenuList,
  Stack,
  Tag,
  Text,
  Tooltip,
  useColorModeValue,
} from "@chakra-ui/react";

import {
  IconDotsVertical,
  IconEditCircle,
  IconTrash,
  IconUsersGroup,
} from "@tabler/icons-react";

import { visibilityIcon } from "../../common/visibility-icon";
import { ConfirmModal } from "../../components/confirm-modal";
import { FavoriteToggleButton } from "../../components/favorite-toggle-button";
import { MenuOption } from "../../components/menu-option";
import { SetCreatorOnly } from "../../components/set-creator-only";
import { useSet } from "../../hooks/use-set";
import {
  removeStudySetCache,
  writeRecentCache,
} from "../../lib/local-query-cache";
import { broadcastSync } from "../../lib/sync-bus";
import { plural } from "../../utils/string";

export const HeadingArea = () => {
  const { id, title, description, type, tags, terms, visibility } = useSet();
  const isAnki =
    (Array.isArray(tags) && tags.includes("anki")) ||
    (description?.toLowerCase().includes("anki") ?? false);
  const { data: session } = useSession();
  const router = useRouter();
  const utils = api.useUtils();
  const text = useColorModeValue("gray.600", "gray.400");
  const tagBg = useColorModeValue("gray.200", "gray.750");
  const menuBg = useColorModeValue("white", "gray.800");

  const deleteSet = api.studySets.delete.useMutation({
    onMutate: async () => {
      await utils.recent.get.cancel();
      const prevRecent = utils.recent.get.getData();
      if (prevRecent) {
        const nextRecent = {
          ...prevRecent,
          sets: prevRecent.sets.filter((s) => s.id !== id),
          drafts: prevRecent.drafts.filter((d) => d.id !== id),
          entities: prevRecent.entities.filter((e) => e.id !== id),
        };
        utils.recent.get.setData(undefined, nextRecent);
        if (session?.user?.id) {
          writeRecentCache(session.user.id, nextRecent);
        }
      }
      if (session?.user?.id) {
        removeStudySetCache(session.user.id, id);
      }
      return { prevRecent };
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.prevRecent) {
        utils.recent.get.setData(undefined, ctx.prevRecent);
        if (session?.user?.id) {
          writeRecentCache(session.user.id, ctx.prevRecent);
        }
      }
    },
    onSuccess: async () => {
      broadcastSync("quiz", id);
      await utils.recent.get.invalidate();
      await router.push("/home");
    },
  });
  const [deleteModalOpen, setDeleteModalOpen] = React.useState(false);

  return (
    <>
      <ConfirmModal
        isOpen={deleteModalOpen}
        onClose={() => setDeleteModalOpen(false)}
        heading="Delete this set?"
        body={
          <Text>
            Are you absolutely sure you want to delete this set and all
            associated data? This action cannot be undone.
          </Text>
        }
        actionText="Delete"
        isLoading={deleteSet.isLoading}
        onConfirm={() => {
          deleteSet.mutate({ studySetId: id });
        }}
        destructive
      />
      <Stack spacing={4}>
        {(type == "Collab" || tags.length > 0) && (
          <HStack spacing="4">
            {type == "Collab" && (
              <HStack
                h="32px"
                w="88px"
                borderWidth="1px"
                borderColor="gray.300"
                color="blue.600"
                bg="white"
                _dark={{
                  bg: "gray.800",
                  color: "blue.100",
                  borderColor: "gray.600",
                }}
                shadow="sm"
                rounded="xl"
                spacing="6px"
                justifyContent="center"
                alignItems="center"
              >
                <IconUsersGroup size={14} />
                <Text fontWeight={600} fontSize="sm">
                  Collab
                </Text>
              </HStack>
            )}
            {tags.length > 0 && (
              <HStack spacing={3} flexWrap="wrap">
                {tags.map((t, i) => (
                  <Tag bg={tagBg} key={i} fontWeight={600}>
                    {t}
                  </Tag>
                ))}
              </HStack>
            )}
          </HStack>
        )}
        <Heading size={{ base: "xl", md: "2xl" }}>{title}</Heading>
        <Flex
          justifyContent="space-between"
          alignItems="center"
          flexWrap="wrap"
          gap={2}
          minH="32px"
        >
          <HStack color={text} fontWeight={600} spacing={2}>
            <HStack>
              {visibilityIcon(visibility, 18)}
              <Text>{visibility}</Text>
            </HStack>
            <Text>•</Text>
            <Text>
              {terms?.length ?? 0} term{terms?.length != 1 ? "s" : ""}
            </Text>
          </HStack>
          <HStack spacing={2}>
            <FavoriteToggleButton
              size="sm"
              item={{
                id: `set:${id}`,
                kind: isAnki ? "anki" : "quiz",
                title: title || "Untitled",
                subtitle: plural(terms?.length ?? 0, isAnki ? "card" : "term"),
                href: isAnki ? `/${id}/anki` : `/${id}`,
              }}
            />
            <SetCreatorOnly>
            <Menu placement="bottom-end">
              <ButtonGroup
                isAttached
                variant="outline"
                colorScheme="blue"
                role="group"
                tabIndex={-1}
              >
                <Tooltip label="Edit">
                  <LinkBox
                    as={Button}
                    w="8"
                    h="8"
                    p="0"
                    tabIndex={-1}
                    sx={{
                      "&:has(:focus-visible)": {
                        boxShadow: "outline",
                      },
                    }}
                  >
                    <LinkOverlay
                      w="full"
                      h="full"
                      as={Link}
                      href={`/${id}/edit`}
                      _focusVisible={{
                        outline: "none",
                      }}
                      display="flex"
                      alignItems="center"
                      justifyContent="center"
                      fontSize="sm"
                    >
                      <IconEditCircle size="18" />
                    </LinkOverlay>
                  </LinkBox>
                </Tooltip>
                <MenuButton as={IconButton} w="8" h="8" p="0">
                  <Center h="8">
                    <IconDotsVertical size={18} />
                  </Center>
                </MenuButton>
                <MenuList
                  bg={menuBg}
                  py={0}
                  overflow="hidden"
                  minW="auto"
                  w="40"
                >
                  <MenuOption
                    icon={<IconTrash size={20} />}
                    label="Delete"
                    onClick={() => setDeleteModalOpen(true)}
                  />
                </MenuList>
              </ButtonGroup>
            </Menu>
          </SetCreatorOnly>
          </HStack>
        </Flex>
      </Stack>
    </>
  );
};
