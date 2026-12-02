import { useRouter } from "next/router";
import React from "react";
import LoadingBar, { type LoadingBarRef } from "react-top-loading-bar";

const HOME_PATH_REGEX = /^\/home$/;
const SET_PATH_REGEX =
  /^\/c[a-zA-Z0-9_-]{20,32}(?:\/(?:anki|learn|test|flashcards|match(?:\/leaderboard)?|edit|create|collab|blocks|crossword|gravity))?$/;
const PROFILE_PATH_REGEX = /^\/@[a-zA-Z0-9-_]+$/;
const FOLDER_PATH_REGEX =
  /^\/@[a-zA-Z0-9-_]+\/folders\/[^/]+(?:\/(?:flashcards|match(?:\/leaderboard)?))?$/;

export function shouldShowTopLoadingBar(url: string): boolean {
  const path = url.split(/[?#]/)[0] ?? url;
  return (
    HOME_PATH_REGEX.test(path) ||
    SET_PATH_REGEX.test(path) ||
    PROFILE_PATH_REGEX.test(path) ||
    FOLDER_PATH_REGEX.test(path)
  );
}

export const TopLoadingBar = () => {
  const router = useRouter();

  const barRef = React.useRef<LoadingBarRef>(null);
  const startedRef = React.useRef(false);

  React.useEffect(() => {
    const routeChangeStart = (url: string) => {
      if (shouldShowTopLoadingBar(url)) {
        startedRef.current = true;
        barRef.current?.continuousStart(20, 750);
      }
    };
    const routeChangeFinish = () => {
      if (startedRef.current) {
        startedRef.current = false;
        barRef.current?.complete();
      }
    };

    router.events.on("routeChangeStart", routeChangeStart);
    router.events.on("routeChangeComplete", routeChangeFinish);
    router.events.on("routeChangeError", routeChangeFinish);

    return () => {
      router.events.off("routeChangeStart", routeChangeStart);
      router.events.off("routeChangeComplete", routeChangeFinish);
      router.events.off("routeChangeError", routeChangeFinish);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <LoadingBar
      ref={barRef}
      color="#ffa54c"
      height={3}
      waitingTime={500}
      transitionTime={500}
    />
  );
};

export default TopLoadingBar;
