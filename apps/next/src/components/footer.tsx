import { FrameLogo, Link } from "@pno/components";

import {
  Box,
  Button,
  Container,
  Flex,
  HStack,
  Heading,
  IconButton,
  Stack,
  Text,
  useColorMode,
  useColorModeValue,
} from "@chakra-ui/react";

import {
  IconCopyright,
  IconMinusVertical,
  IconMoon,
  IconStarFilled,
  IconSun,
} from "@tabler/icons-react";

import pjson from "../../package.json";
import { menuEventChannel } from "../events/menu";
import { Authed } from "./authed";

const { version } = pjson;

export const Footer = () => {
  const textColor = useColorModeValue("gray.900", "whiteAlpha.900");

  return (
    <Container
      maxW="full"
      px="0"
      as="footer"
      bg="white"
      _dark={{
        bg: "gray.850",
      }}
      borderTop="1px"
      borderTopColor={useColorModeValue("gray.200", "gray.750")}
    >
      <Container maxW="full" px={{ base: 4, md: 8 }} py={{ base: "8", md: "10" }}>
        <Stack spacing="6">
          <Flex
            justifyContent="space-between"
            alignItems="center"
            flexWrap="wrap"
            gap="4"
          >
            <HStack spacing="3">
              <Link href="/">
                <HStack>
                  <FrameLogo width="18px" height="18px" />
                  <Heading size="md" className="notranslate">
                    PNO
                  </Heading>
                </HStack>
              </Link>
              <HStack
                spacing="1"
                color="gray.600"
                _dark={{
                  color: "gray.400",
                }}
              >
                <IconCopyright size={12} />
                <Text fontSize="sm">2026 PNO</Text>
              </HStack>
              <Box
                color="gray.300"
                _dark={{
                  color: "gray.600",
                }}
                mx="-2"
              >
                <IconMinusVertical strokeWidth={1.5} />
              </Box>
              <Text fontSize="xs" color="gray.500" fontWeight={500}>
                v{version}
              </Text>
            </HStack>
            <HStack spacing="4">
              <Authed nullOnLoad>
                <Button
                  variant="outline"
                  size="sm"
                  color="gray.500"
                  colorScheme="gray"
                  display={{ base: "none", md: "flex" }}
                  leftIcon={<IconStarFilled size={14} color="#ECC94B" />}
                  onClick={() => {
                    menuEventChannel.emit("openFavorites");
                  }}
                >
                  <Text color={textColor}>Favorites</Text>
                </Button>
              </Authed>
              <ThemeSwitcher />
            </HStack>
          </Flex>
          <Flex
            w="full"
            gap={{ base: "4", md: "8" }}
            flexWrap="wrap"
            alignItems="center"
          >
            <FooterLink href="/" text="Home" />
            <FooterLink href="/tracker" text="Tracker" />
            <FooterLink href="/home" text="Quiz" />
            <FooterLink href="/ielts" text="IELTS" />
            <FooterLink href="/courses" text="Data Courses" />
            <FooterLink href="/privacy" text="Privacy Policy" />
            <FooterLink href="/terms" text="Terms of Service" />
          </Flex>
        </Stack>
      </Container>
    </Container>
  );
};

const ThemeSwitcher = () => {
  return (
    <HStack color="gray.500" spacing="0">
      <ThemeButton mode="light" />
      <ThemeButton mode="dark" />
    </HStack>
  );
};

const ThemeButton = ({ mode }: { mode: "light" | "dark" }) => {
  const { colorMode, setColorMode } = useColorMode();
  const Icon = mode == "dark" ? IconMoon : IconSun;

  const selected = colorMode == mode;

  return (
    <IconButton
      aria-label={`Switch to ${mode} mode`}
      aria-pressed={selected}
      icon={<Icon size={18} />}
      size="sm"
      variant="ghost"
      color={selected ? "gray.900" : "gray.400"}
      bg={selected ? "gray.100" : "transparent"}
      _hover={{
        color: "gray.900",
        bg: selected ? "gray.100" : "gray.50",
      }}
      _dark={{
        color: selected ? "gray.50" : "gray.500",
        bg: selected ? "gray.750" : "transparent",
        _hover: {
          color: "gray.50",
          bg: selected ? "gray.750" : "gray.800",
        },
      }}
      transition="color 0.15s ease-in-out"
      rounded="full"
      onClick={() => setColorMode(mode)}
    />
  );
};

interface FooterLinkProps {
  href: string;
  text: string;
}

const FooterLink: React.FC<FooterLinkProps> = ({ href, text }) => {
  return (
    <Link href={href} w="max">
      <Text
        color="gray.500"
        transition="color 150ms ease, opacity 150ms ease"
        fontSize="sm"
        fontWeight={500}
        _hover={{
          color: "gray.900",
        }}
        _dark={{
          _hover: {
            color: "gray.50",
          },
        }}
      >
        {text}
      </Text>
    </Link>
  );
};
