import { useSession } from "next-auth/react";
import React from "react";

import { Link } from "@pno/components";
import { avatarUrl } from "@pno/lib/avatar";

import {
  Avatar,
  AvatarBadge,
  Badge,
  Box,
  Button,
  Flex,
  HStack,
  IconButton,
  Text,
  useColorModeValue,
  useDisclosure,
} from "@chakra-ui/react";

import { IconMenu, IconStarFilled, IconX } from "@tabler/icons-react";

import { menuEventChannel } from "../events/menu";
import { useFavorites } from "../lib/favorites";
import LeftNav from "./navbar/left-nav";
import MobileMenu from "./navbar/mobile-menu";
import UserMenu from "./navbar/user-menu";

export const Navbar: React.FC = () => {
  const { data: session, status } = useSession();
  const { isOpen: isMobileMenuOpen, onToggle: onMobileMenuToggle } =
    useDisclosure();
  const { favorites } = useFavorites();
  const user = session?.user;

  const cmdBg = useColorModeValue(
    "rgba(255, 255, 255, 0.72)",
    "rgba(26, 32, 44, 0.65)",
  );
  const cmdHoverBg = useColorModeValue(
    "rgba(255, 255, 255, 0.95)",
    "rgba(45, 55, 72, 0.85)",
  );
  const cmdBorder = useColorModeValue("gray.200", "gray.700");

  const openCreateFolder = () => menuEventChannel.emit("createFolder");
  const openImportQuizlet = () =>
    menuEventChannel.emit("openImportDialog", false);
  const openImportAnki = () => menuEventChannel.emit("openAnkiImportDialog");
  const openCreateClass = () => menuEventChannel.emit("createClass");

  return (
    <Flex pos="relative" zIndex={1000} w="full" h="20">
      <HStack
        as="header"
        aria-label="Main navigation"
        w="full"
        mx="auto"
        px={{ base: "4", md: "8" }}
        py="4"
        justify="space-between"
      >
        <LeftNav
          onFolderClick={openCreateFolder}
          onImportClick={openImportQuizlet}
          onAnkiImportClick={openImportAnki}
          onClassClick={openCreateClass}
        />
        <Box display={["block", "block", "none"]}>
          <HStack spacing={2}>
            {user && (
              <IconButton
                aria-label="Open favorites"
                icon={<IconStarFilled size={18} color="#ECC94B" />}
                size="md"
                variant="ghost"
                rounded="xl"
                onClick={() => menuEventChannel.emit("openFavorites")}
              />
            )}
            {user && (
              <Avatar
                src={avatarUrl({
                  ...user,
                  image: user.image!,
                })}
                size="sm"
                className="highlight-block"
              >
                <AvatarBadge boxSize="1em" bg="green.500" />
              </Avatar>
            )}
            <IconButton
              aria-label={"Open menu"}
              icon={
                isMobileMenuOpen ? (
                  <IconX size={21} />
                ) : (
                  <IconMenu size={21} />
                )
              }
              size="md"
              variant="ghost"
              colorScheme="gray"
              rounded="xl"
              onClick={onMobileMenuToggle}
            />
          </HStack>
          <MobileMenu
            isOpen={isMobileMenuOpen}
            onClose={onMobileMenuToggle}
            onFolderClick={openCreateFolder}
            onClassClick={openCreateClass}
            onImportClick={openImportQuizlet}
            onAnkiImportClick={openImportAnki}
          />
        </Box>
        <HStack
          as="nav"
          aria-label="Account"
          display={["none", "none", "flex"]}
          height="12"
          spacing={4}
        >
          {session?.user && (
            <Button
              size="sm"
              variant="outline"
              colorScheme="gray"
              rounded="xl"
              px={3}
              h="36px"
              bg={cmdBg}
              borderWidth="2px"
              borderColor={cmdBorder}
              backdropFilter="blur(12px)"
              _hover={{
                bg: cmdHoverBg,
                borderColor: "yellow.400",
              }}
              transition="background-color 150ms ease, border-color 150ms ease, transform 150ms ease"
              onClick={() => menuEventChannel.emit("openFavorites")}
              leftIcon={<IconStarFilled size={15} color="#ECC94B" />}
            >
              <HStack spacing={2}>
                <Text fontSize="xs" fontWeight={700}>
                  Favorites
                </Text>
                {favorites.length > 0 && (
                  <Badge
                    colorScheme="yellow"
                    rounded="full"
                    px={1.5}
                    fontSize="2xs"
                  >
                    {favorites.length}
                  </Badge>
                )}
              </HStack>
            </Button>
          )}
          {session?.user ? (
            <UserMenu />
          ) : status !== "loading" ? (
            <Button
              as={Link}
              href="/auth/login"
              size="sm"
              colorScheme="blue"
              fontWeight={700}
            >
              Sign in
            </Button>
          ) : null}
        </HStack>
      </HStack>
    </Flex>
  );
};

export default Navbar;
