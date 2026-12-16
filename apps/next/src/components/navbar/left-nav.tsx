import { useRouter } from "next/router";
import React from "react";

import { Link } from "@pno/components";
import { outfit } from "@pno/lib/chakra-theme";

import {
  Button,
  Flex,
  HStack,
  Heading,
  Input,
  InputGroup,
  InputLeftElement,
  useColorModeValue,
} from "@chakra-ui/react";

import {
  IconArticle,
  IconBooks,
  IconChecklist,
  IconCode,
  IconHome,
  IconSchool,
  IconSearch,
} from "@tabler/icons-react";

import { Logo } from "../../../../../packages/components/logo";
import { menuEventChannel } from "../../events/menu";

export interface LeftNavProps {
  onFolderClick: () => void;
  onImportClick: () => void;
  onAnkiImportClick?: () => void;
  onClassClick: () => void;
}

export const LeftNav: React.FC<LeftNavProps> = () => {
  const router = useRouter();
  const [ieltsSearch, setIeltsSearch] = React.useState("");
  const [coursesSearch, setCoursesSearch] = React.useState("");
  const searchBg = useColorModeValue("white", "gray.800");
  const searchBorder = useColorModeValue("gray.200", "gray.700");
  const switcherBg = useColorModeValue(
    "rgba(255, 255, 255, 0.72)",
    "rgba(26, 32, 44, 0.65)",
  );
  const switcherActiveBg = useColorModeValue("white", "gray.750");
  const switcherInactiveColor = useColorModeValue("gray.600", "gray.400");
  const switcherHoverColor = useColorModeValue("gray.900", "white");
  const trackerActiveColor = useColorModeValue("green.600", "green.300");
  const quizActiveColor = useColorModeValue("blue.600", "blue.300");
  const ieltsActiveColor = useColorModeValue("purple.600", "purple.300");
  const coursesActiveColor = useColorModeValue("teal.600", "teal.300");
  const blogActiveColor = useColorModeValue("orange.600", "orange.300");

  const isPortal = router.pathname === "/";
  const isTracker = router.pathname.startsWith("/tracker");
  const isIelts = router.pathname.startsWith("/ielts");
  const isCourses = router.pathname.startsWith("/courses");
  const isBlog = router.pathname.startsWith("/blog");
  const isStudio = router.pathname.startsWith("/studio");
  const isQuiz =
    !isPortal && !isTracker && !isIelts && !isCourses && !isBlog && !isStudio;

  const workspaces = [
    {
      label: "Tracker",
      href: "/tracker",
      active: isTracker,
      activeColor: trackerActiveColor,
      icon: IconChecklist,
    },
    {
      label: "Quiz",
      href: "/home",
      active: isQuiz,
      activeColor: quizActiveColor,
      icon: IconBooks,
    },
    {
      label: "IELTS",
      href: "/ielts",
      active: isIelts,
      activeColor: ieltsActiveColor,
      icon: IconSchool,
      onActiveClick: () => menuEventChannel.emit("ieltsNavigate", "/ielts"),
    },
    {
      label: "Courses",
      href: "/courses",
      active: isCourses,
      activeColor: coursesActiveColor,
      icon: IconCode,
      onActiveClick: () => menuEventChannel.emit("coursesNavigate", "/courses"),
    },
    {
      label: "Blog",
      href: "/blog",
      active: isBlog,
      activeColor: blogActiveColor,
      icon: IconArticle,
    },
  ];

  React.useEffect(() => {
    const syncSearch = (q: string) => setIeltsSearch(q);
    const syncCoursesSearch = (q: string) => setCoursesSearch(q);
    menuEventChannel.on("ieltsSearchChange", syncSearch);
    menuEventChannel.on("coursesSearchChange", syncCoursesSearch);
    return () => {
      menuEventChannel.off("ieltsSearchChange", syncSearch);
      menuEventChannel.off("coursesSearchChange", syncCoursesSearch);
    };
  }, []);

  return (
    <HStack as="nav" aria-label="Primary" spacing="4" height="12">
      <Flex
        align="center"
        justify="space-between"
        className="nav-content__mobile"
      >
        <HStack
          as={Link}
          href="/"
          rel="home"
          aria-label="PNO Home"
          ml="2"
          rounded="lg"
          px={1.5}
          py={1}
          transition="opacity 150ms ease"
          _hover={{ opacity: 0.85, textDecoration: "none" }}
        >
          <Logo boxSize="24px" />
          <Heading
            as="p"
            fontSize="2xl"
            color="black"
            _dark={{
              color: "white",
            }}
            className="notranslate"
            fontFamily={outfit.style.fontFamily}
            fontWeight={700}
            lineHeight={1.33}
          >
            PNO
          </Heading>
        </HStack>
      </Flex>

      {/* Desktop Workspace Switcher */}
      <HStack
        display={{ base: "none", lg: "flex" }}
        spacing={1}
        p={1}
        rounded="xl"
        bg={switcherBg}
        borderWidth="2px"
        borderColor={searchBorder}
        backdropFilter="blur(12px)"
      >
        {workspaces.map((ws) => {
          const WsIcon = ws.icon;
          const commonProps = {
            size: "xs" as const,
            h: "26px",
            px: 2.5,
            rounded: "lg",
            variant: "ghost" as const,
            fontWeight: 700,
            fontSize: "xs",
            leftIcon: <WsIcon size={14} />,
            bg: ws.active ? switcherActiveBg : "transparent",
            color: ws.active ? ws.activeColor : switcherInactiveColor,
            shadow: ws.active ? "sm" : "none",
            "aria-current": ws.active ? ("page" as const) : undefined,
            _hover: {
              bg: ws.active ? switcherActiveBg : "blackAlpha.50",
              color: ws.active ? ws.activeColor : switcherHoverColor,
            },
            _dark: {
              _hover: {
                bg: ws.active ? switcherActiveBg : "whiteAlpha.100",
                color: ws.active ? ws.activeColor : switcherHoverColor,
              },
            },
          };

          if (ws.active && ws.onActiveClick) {
            return (
              <Button key={ws.href} {...commonProps} onClick={ws.onActiveClick}>
                {ws.label}
              </Button>
            );
          }

          return (
            <Button key={ws.href} as={Link} href={ws.href} {...commonProps}>
              {ws.label}
            </Button>
          );
        })}
      </HStack>

      {/* Context-aware Home button & Search bar */}
      {isQuiz && (
        <HStack display={["none", "none", "flex"]}>
          <Button
            as={Link}
            href="/home"
            fontWeight={700}
            fontSize="sm"
            leftIcon={<IconHome size={17} />}
          >
            Home
          </Button>
        </HStack>
      )}

      {isIelts && (
        <HStack display={["none", "none", "flex"]} spacing="3">
          <Button
            fontWeight={700}
            fontSize="sm"
            leftIcon={<IconHome size={17} />}
            onClick={() => menuEventChannel.emit("ieltsNavigate", "/ielts")}
          >
            Home
          </Button>

          <InputGroup size="sm" w={{ md: "200px", xl: "240px" }}>
            <InputLeftElement pointerEvents="none" color="gray.400">
              <IconSearch size={15} />
            </InputLeftElement>
            <Input
              value={ieltsSearch}
              onChange={(e) => {
                setIeltsSearch(e.target.value);
                menuEventChannel.emit("ieltsSearchChange", e.target.value);
              }}
              placeholder="Search IELTS tests..."
              rounded="xl"
              bg={searchBg}
              borderWidth="2px"
              borderColor={searchBorder}
              fontWeight={500}
              _focus={{
                borderColor: "blue.400",
                boxShadow: "none",
              }}
            />
          </InputGroup>
        </HStack>
      )}

      {isCourses && (
        <HStack display={["none", "none", "flex"]} spacing="3">
          <Button
            fontWeight={700}
            fontSize="sm"
            leftIcon={<IconBooks size={17} />}
            onClick={() => menuEventChannel.emit("coursesNavigate", "/courses")}
          >
            Courses
          </Button>

          <InputGroup size="sm" w={{ md: "200px", xl: "240px" }}>
            <InputLeftElement pointerEvents="none" color="gray.400">
              <IconSearch size={15} />
            </InputLeftElement>
            <Input
              value={coursesSearch}
              onChange={(e) => {
                setCoursesSearch(e.target.value);
                menuEventChannel.emit("coursesSearchChange", e.target.value);
              }}
              placeholder="Search Data Courses..."
              rounded="xl"
              bg={searchBg}
              borderWidth="2px"
              borderColor={searchBorder}
              fontWeight={500}
              _focus={{
                borderColor: "teal.400",
                boxShadow: "none",
              }}
            />
          </InputGroup>
        </HStack>
      )}
    </HStack>
  );
};

export default LeftNav;
