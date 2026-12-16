import { Center, Spinner } from "@chakra-ui/react";

interface LoadingProps {
  fullHeight?: boolean;
}

export const Loading: React.FC<LoadingProps> = ({ fullHeight = false }) => {
  return (
    <Center height={!fullHeight ? "calc(100dvh - 160px)" : "100dvh"}>
      <Spinner color="blue.200" />
    </Center>
  );
};
