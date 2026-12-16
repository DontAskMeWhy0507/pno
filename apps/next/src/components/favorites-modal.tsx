import { useRouter } from "next/router";
import React from "react";

import { outfit } from "@pno/lib/chakra-theme";

import {
  Badge,
  Box,
  Button,
  Center,
  Flex,
  HStack,
  Heading,
  Icon,
  IconButton,
  Input,
  InputGroup,
  InputLeftElement,
  Modal,
  ModalBody,
  ModalCloseButton,
  ModalContent,
  ModalHeader,
  ModalOverlay,
  Stack,
  Text,
  Tooltip,
  useColorModeValue,
} from "@chakra-ui/react";

import {
  IconBooks,
  IconBrain,
  IconCode,
  IconFolder,
  IconSchool,
  IconSearch,
  IconStar,
  IconStarFilled,
  IconTrash,
} from "@tabler/icons-react";

import { menuEventChannel } from "../events/menu";
import {
  useFavorites,
  type FavoriteItem,
  type FavoriteKind,
} from "../lib/favorites";

export interface FavoritesModalProps {
  isOpen: boolean;
  onClose: () => void;
}

const KIND_META: Record<
  FavoriteKind,
  {
    label: string;
    colorScheme: string;
    icon: React.ElementType;
  }
> = {
  ielts: { label: "IELTS", colorScheme: "purple", icon: IconSchool },
  anki: { label: "Anki SRS", colorScheme: "purple", icon: IconBrain },
  quiz: { label: "Quiz", colorScheme: "blue", icon: IconBooks },
  folder: { label: "Folder", colorScheme: "orange", icon: IconFolder },
  course: { label: "Course", colorScheme: "teal", icon: IconCode },
};

type KindFilter = "all" | FavoriteKind;

export const FavoritesModal: React.FC<FavoritesModalProps> = ({
  isOpen,
  onClose,
}) => {
  const router = useRouter();
  const { favorites, removeFavorite } = useFavorites();
  const [filterKind, setFilterKind] = React.useState<KindFilter>("all");
  const [query, setQuery] = React.useState("");

  const rowBg = useColorModeValue("gray.50", "gray.800");
  const rowHoverBg = useColorModeValue("blue.50", "gray.750");
  const borderColor = useColorModeValue("gray.200", "gray.700");
  const subTextColor = useColorModeValue("gray.600", "gray.400");

  React.useEffect(() => {
    if (isOpen) {
      setQuery("");
      setFilterKind("all");
    }
  }, [isOpen]);

  const counts = React.useMemo(() => {
    const map: Record<FavoriteKind, number> = {
      ielts: 0,
      anki: 0,
      quiz: 0,
      folder: 0,
      course: 0,
    };
    for (const item of favorites) {
      map[item.kind] += 1;
    }
    return map;
  }, [favorites]);

  const filtered = React.useMemo(() => {
    const q = query.trim().toLowerCase();
    return favorites.filter((item) => {
      if (filterKind !== "all" && item.kind !== filterKind) return false;
      if (!q) return true;
      return (
        item.title.toLowerCase().includes(q) ||
        (item.subtitle || "").toLowerCase().includes(q) ||
        KIND_META[item.kind].label.toLowerCase().includes(q)
      );
    });
  }, [favorites, filterKind, query]);

  const openFavorite = React.useCallback(
    (item: FavoriteItem) => {
      onClose();
      if (item.kind === "ielts" && router.pathname.startsWith("/ielts")) {
        menuEventChannel.emit("ieltsNavigate", item.href);
        return;
      }
      if (item.kind === "course" && router.pathname.startsWith("/courses")) {
        menuEventChannel.emit("coursesNavigate", item.href);
        return;
      }
      void router.push(item.href);
    },
    [onClose, router],
  );

  const filterTabs: Array<{ id: KindFilter; label: string; count: number }> = [
    { id: "all", label: "All", count: favorites.length },
    ...(counts.ielts > 0
      ? [{ id: "ielts" as const, label: "IELTS", count: counts.ielts }]
      : []),
    ...(counts.anki > 0
      ? [{ id: "anki" as const, label: "Anki", count: counts.anki }]
      : []),
    ...(counts.quiz > 0
      ? [{ id: "quiz" as const, label: "Quiz", count: counts.quiz }]
      : []),
    ...(counts.folder > 0
      ? [{ id: "folder" as const, label: "Folders", count: counts.folder }]
      : []),
    ...(counts.course > 0
      ? [{ id: "course" as const, label: "Courses", count: counts.course }]
      : []),
  ];

  return (
    <Modal isOpen={isOpen} onClose={onClose} size="xl" isCentered>
      <ModalOverlay />
      <ModalContent mx={4} maxH="80dvh" overflow="hidden">
        <ModalHeader pb={2}>
          <HStack spacing={2.5}>
            <Icon as={IconStarFilled} color="yellow.400" boxSize={5} />
            <Heading size="md" fontFamily={outfit.style.fontFamily}>
              Favorites
            </Heading>
            <Badge colorScheme="yellow" rounded="full" px={2} fontSize="xs">
              {favorites.length}
            </Badge>
          </HStack>
        </ModalHeader>
        <ModalCloseButton />

        <ModalBody pb={6} overflowY="auto">
          <Stack spacing={4}>
            {favorites.length > 0 && (
              <>
                <InputGroup size="sm">
                  <InputLeftElement pointerEvents="none" color="gray.400">
                    <IconSearch size={15} />
                  </InputLeftElement>
                  <Input
                    autoFocus
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Filter your favorites..."
                    rounded="xl"
                    borderWidth="2px"
                    borderColor={borderColor}
                  />
                </InputGroup>

                {filterTabs.length > 2 && (
                  <HStack spacing={1.5} flexWrap="wrap">
                    {filterTabs.map((tab) => (
                      <Button
                        key={tab.id}
                        size="xs"
                        rounded="lg"
                        variant={filterKind === tab.id ? "solid" : "outline"}
                        colorScheme={filterKind === tab.id ? "blue" : "gray"}
                        onClick={() => setFilterKind(tab.id)}
                      >
                        {tab.label} ({tab.count})
                      </Button>
                    ))}
                  </HStack>
                )}
              </>
            )}

            {favorites.length === 0 ? (
              <Center
                py={10}
                px={6}
                rounded="2xl"
                borderWidth="2px"
                borderStyle="dashed"
                borderColor={borderColor}
                textAlign="center"
              >
                <Stack spacing={2} align="center" maxW="sm">
                  <Icon as={IconStar} boxSize={9} color="yellow.400" />
                  <Text fontWeight={700} fontSize="md">
                    No favorites yet
                  </Text>
                  <Text fontSize="sm" color={subTextColor}>
                    Click the star icon on any Quiz set, Anki deck, IELTS test,
                    or Data Course to save quick shortcuts here.
                  </Text>
                </Stack>
              </Center>
            ) : filtered.length === 0 ? (
              <Center py={8}>
                <Text fontSize="sm" color={subTextColor}>
                  No matching favorites found.
                </Text>
              </Center>
            ) : (
              <Stack spacing={2}>
                {filtered.map((item) => {
                  const meta = KIND_META[item.kind];
                  return (
                    <Flex
                      key={item.id}
                      align="center"
                      justify="space-between"
                      gap={3}
                      px={3.5}
                      py={2.5}
                      rounded="xl"
                      bg={rowBg}
                      borderWidth="1.5px"
                      borderColor={borderColor}
                      _hover={{ bg: rowHoverBg, borderColor: "blue.400" }}
                      _active={{ transform: "scale(0.99)" }}
                      transition="background-color 150ms ease, border-color 150ms ease, transform 150ms ease"
                      cursor="pointer"
                      onClick={() => openFavorite(item)}
                    >
                      <HStack spacing={3} minW={0} flex="1">
                        <Center
                          w={9}
                          h={9}
                          rounded="lg"
                          bg={`${meta.colorScheme}.500`}
                          color="white"
                          flexShrink={0}
                        >
                          <Icon as={meta.icon} boxSize={4} />
                        </Center>
                        <Box minW={0} flex="1">
                          <HStack spacing={2} align="center">
                            <Text fontWeight={700} fontSize="sm" noOfLines={1}>
                              {item.title}
                            </Text>
                            <Badge
                              colorScheme={meta.colorScheme}
                              fontSize="2xs"
                              px={1.5}
                              rounded="md"
                              flexShrink={0}
                            >
                              {meta.label}
                            </Badge>
                          </HStack>
                          {item.subtitle && (
                            <Text
                              fontSize="xs"
                              color={subTextColor}
                              noOfLines={1}
                            >
                              {item.subtitle}
                            </Text>
                          )}
                        </Box>
                      </HStack>

                      <Tooltip label="Remove from favorites">
                        <IconButton
                          aria-label={`Remove ${item.title} from favorites`}
                          icon={<IconTrash size={15} />}
                          size="xs"
                          variant="ghost"
                          colorScheme="gray"
                          onClick={(e) => {
                            e.stopPropagation();
                            removeFavorite(item.id);
                          }}
                        />
                      </Tooltip>
                    </Flex>
                  );
                })}
              </Stack>
            )}
          </Stack>
        </ModalBody>
      </ModalContent>
    </Modal>
  );
};
