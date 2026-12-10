import { ankiRouter } from "./routers/anki/_router";
import { assignmentsRouter } from "./routers/assignments/_router";
import { classesRouter } from "./routers/classes/_router";
import { collabRouter } from "./routers/collab/_router";
import { containerRouter } from "./routers/container/_router";
import { cortexRouter } from "./routers/cortex/_router";
import { coursesRouter } from "./routers/courses/_router";
import { devRouter } from "./routers/dev";
import { discoverableRouter } from "./routers/discoverable";
import { favoritesRouter } from "./routers/favorites/_router";
import { foldersRouter } from "./routers/folders/_router";
import { ieltsRouter } from "./routers/ielts/_router";
import { imagesRouter } from "./routers/images/_router";
import { importRouter } from "./routers/import/_router";
import { leaderboardRouter } from "./routers/leaderboard/_router";
import { organizationsRouter } from "./routers/organizations/_router";
import { profileRouter } from "./routers/profile/_router";
import { recentRouter } from "./routers/recent";
import { shareResolverRouter } from "./routers/share-resolver";
import { studiableTermsRouter } from "./routers/studiable-terms";
import { studySetsRouter } from "./routers/study-sets/_router";
import { syncRouter } from "./routers/sync";
import { termsRouter } from "./routers/terms/_router";
import { trackerRouter } from "./routers/tracker/_router";
import { userRouter } from "./routers/user/_router";
import { createTRPCRouter } from "./trpc";

/**
 * This is the primary router for your server.
 *
 * All routers added in /api/routers should be manually added here
 */
export const appRouter = createTRPCRouter({
  user: userRouter,
  profile: profileRouter,
  studySets: studySetsRouter,
  folders: foldersRouter,
  terms: termsRouter,
  container: containerRouter,
  studiableTerms: studiableTermsRouter,
  cortex: cortexRouter,
  leaderboard: leaderboardRouter,
  recent: recentRouter,
  import: importRouter,
  anki: ankiRouter,
  images: imagesRouter,
  classes: classesRouter,
  assignments: assignmentsRouter,
  collab: collabRouter,
  organizations: organizationsRouter,
  disoverable: discoverableRouter,
  shareResolver: shareResolverRouter,
  ielts: ieltsRouter,
  courses: coursesRouter,
  tracker: trackerRouter,
  favorites: favoritesRouter,
  sync: syncRouter,
  dev: devRouter,
});

// export type definition of API
export type AppRouter = typeof appRouter;
