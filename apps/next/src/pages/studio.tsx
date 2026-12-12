import type { GetServerSideProps } from "next";
import NextLink from "next/link";
import React from "react";

import { HeadSeo } from "@pno/components/head-seo";
import { outfit } from "@pno/lib/chakra-theme";

import {
  Badge,
  Box,
  Button,
  Code,
  Container,
  HStack,
  Heading,
  Icon,
  ListItem,
  OrderedList,
  Stack,
  Text,
  useColorModeValue,
} from "@chakra-ui/react";

import { IconArrowLeft, IconArticle, IconSettings } from "@tabler/icons-react";

import { PageWrapper } from "../common/page-wrapper";
import { WithFooter } from "../components/with-footer";
import { getLayout } from "../layouts/main-layout";

function resolveValidStudioUrl(raw?: string): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return trimmed;
    }
    return null;
  } catch {
    return null;
  }
}

const StudioPage = () => {
  const cardBg = useColorModeValue("white", "gray.800");
  const borderColor = useColorModeValue("gray.200", "gray.700");
  const mutedColor = useColorModeValue("gray.600", "gray.400");
  const stepBg = useColorModeValue("gray.50", "gray.900");

  return (
    <>
      <HeadSeo
        title="Sanity Studio Setup"
        description="Configure NEXT_PUBLIC_SANITY_STUDIO_URL to connect PNO Blog to Sanity Studio."
      />
      <WithFooter>
        <Container maxW="full" px={{ base: 4, md: 8 }} py={{ base: 8, md: 12 }}>
          <Box
            maxW="3xl"
            mx="auto"
            bg={cardBg}
            borderWidth="1.5px"
            borderColor={borderColor}
            rounded="2xl"
            p={{ base: 6, md: 8 }}
            shadow="md"
          >
            <Stack spacing={6}>
              <HStack spacing={2.5} flexWrap="wrap">
                <Badge
                  colorScheme="orange"
                  px={3}
                  py={1}
                  rounded="full"
                  fontSize="xs"
                  fontWeight={700}
                >
                  <HStack spacing={1.5}>
                    <Icon as={IconSettings} boxSize={3.5} />
                    <span>CMS Setup Required</span>
                  </HStack>
                </Badge>
              </HStack>

              <Stack spacing={2}>
                <Heading
                  as="h1"
                  fontFamily={outfit.style.fontFamily}
                  fontSize={{ base: "2xl", md: "3xl" }}
                  fontWeight={800}
                  lineHeight={1.2}
                >
                  Sanity Studio URL is not configured
                </Heading>
                <Text color={mutedColor} fontSize={{ base: "sm", md: "md" }}>
                  <Code>NEXT_PUBLIC_SANITY_STUDIO_URL</Code> is currently unset
                  or invalid. Until Sanity Studio is connected,{" "}
                  <Code>/blog</Code> continues to serve the local Health Guide
                  fallback seamlessly.
                </Text>
              </Stack>

              <Box
                bg={stepBg}
                borderWidth="1px"
                borderColor={borderColor}
                rounded="xl"
                p={{ base: 4, md: 5 }}
              >
                <Stack spacing={3}>
                  <Text fontWeight={700} fontSize="sm">
                    How to connect Sanity Studio
                  </Text>
                  <OrderedList spacing={2.5} fontSize="sm" color={mutedColor}>
                    <ListItem>
                      Launch or deploy the standalone Studio workspace in{" "}
                      <Code>apps/studio</Code> (for example{" "}
                      <Code>bun run --cwd apps/studio dev</Code> locally on{" "}
                      <Code>http://localhost:3333</Code>, or deploy it to Sanity
                      hosted Studio).
                    </ListItem>
                    <ListItem>
                      Set <Code>NEXT_PUBLIC_SANITY_STUDIO_URL</Code> in your
                      environment to that <Code>http://</Code> or{" "}
                      <Code>https://</Code> Studio URL.
                    </ListItem>
                    <ListItem>
                      Restart or redeploy <Code>apps/next</Code> so{" "}
                      <Code>/studio</Code> redirects directly to your Studio
                      workspace.
                    </ListItem>
                  </OrderedList>
                </Stack>
              </Box>

              <HStack spacing={3} flexWrap="wrap">
                <Button
                  as={NextLink}
                  href="/blog"
                  colorScheme="blue"
                  rounded="xl"
                  fontWeight={700}
                  leftIcon={<IconArrowLeft size={16} />}
                >
                  Back to Blog
                </Button>
                <Button
                  as={NextLink}
                  href="/"
                  variant="outline"
                  rounded="xl"
                  fontWeight={700}
                  leftIcon={<IconArticle size={16} />}
                >
                  Portal Home
                </Button>
              </HStack>
            </Stack>
          </Box>
        </Container>
      </WithFooter>
    </>
  );
};

StudioPage.getLayout = getLayout;
StudioPage.PageWrapper = PageWrapper;

export default StudioPage;

export const getServerSideProps: GetServerSideProps = () => {
  const studioUrl = resolveValidStudioUrl(
    process.env.NEXT_PUBLIC_SANITY_STUDIO_URL,
  );

  if (studioUrl) {
    return Promise.resolve({
      redirect: {
        destination: studioUrl,
        permanent: false,
      },
    });
  }

  return Promise.resolve({
    props: {},
  });
};
