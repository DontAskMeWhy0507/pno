import { createTRPCRouter, protectedProcedure } from "../../trpc";
import {
  addCardHandler,
  deleteCardHandler,
  setCardSuspendedHandler,
  updateCardHandler,
} from "./card-mutations.handler";
import { browseCardsHandler } from "./browse-cards.handler";
import { ZBrowseAnkiCardsSchema } from "./browse-cards.schema";
import { bulkCardActionHandler } from "./bulk-card-action.handler";
import { ZBulkAnkiCardActionSchema } from "./bulk-card-action.schema";
import {
  ZAddAnkiCardSchema,
  ZDeleteAnkiCardSchema,
  ZSetCardSuspendedSchema,
  ZUpdateAnkiCardSchema,
} from "./card-mutations.schema";
import {
  createDeckHandler,
  deleteDeckHandler,
  updateDeckHandler,
  updateDeckOptionsHandler,
  updateTemplateHandler,
} from "./deck-mutations.handler";
import {
  ZCreateAnkiDeckSchema,
  ZDeleteAnkiDeckSchema,
  ZUpdateAnkiDeckOptionsSchema,
  ZUpdateAnkiDeckSchema,
  ZUpdateAnkiTemplateSchema,
} from "./deck-mutations.schema";
import { getDeckTreeHandler } from "./get-deck-tree.handler";
import { ZGetDeckTreeSchema } from "./get-deck-tree.schema";
import { getReviewQueueHandler } from "./get-review-queue.handler";
import { ZGetReviewQueueSchema } from "./get-review-queue.schema";
import { getStatsHandler } from "./get-stats.handler";
import { ZGetAnkiStatsSchema } from "./get-stats.schema";
import { importFromDriveHandler } from "./import-from-drive.handler";
import { ZImportFromDriveSchema } from "./import-from-drive.schema";
import { importPackageHandler } from "./import-package.handler";
import { ZImportPackageSchema } from "./import-package.schema";
import { listDriveDecksHandler } from "./list-drive-decks.handler";
import { ZListDriveDecksSchema } from "./list-drive-decks.schema";
import { submitReviewHandler } from "./submit-review.handler";
import { ZSubmitReviewSchema } from "./submit-review.schema";
import {
  getDeckSyncSnapshotHandler,
  linkAnkiConnectIdsHandler,
  pullFromAnkiConnectHandler,
} from "./sync-anki-connect.handler";
import {
  ZGetDeckSyncSnapshotSchema,
  ZLinkAnkiConnectIdsSchema,
  ZPullFromAnkiConnectSchema,
} from "./sync-anki-connect.schema";
import { undoReviewHandler } from "./undo-review.handler";
import { ZUndoAnkiReviewSchema } from "./undo-review.schema";

export const ankiRouter = createTRPCRouter({
  getDeckTree: protectedProcedure
    .input(ZGetDeckTreeSchema)
    .query(async ({ ctx, input }) => {
      return getDeckTreeHandler({ ctx, input });
    }),

  browseCards: protectedProcedure
    .input(ZBrowseAnkiCardsSchema)
    .query(async ({ ctx, input }) => {
      return browseCardsHandler({ ctx, input });
    }),

  getReviewQueue: protectedProcedure
    .input(ZGetReviewQueueSchema)
    .query(async ({ ctx, input }) => {
      return getReviewQueueHandler({ ctx, input });
    }),

  getStats: protectedProcedure
    .input(ZGetAnkiStatsSchema)
    .query(async ({ ctx, input }) => {
      return getStatsHandler({ ctx, input });
    }),

  submitReview: protectedProcedure
    .input(ZSubmitReviewSchema)
    .mutation(async ({ ctx, input }) => {
      return submitReviewHandler({ ctx, input });
    }),

  undoReview: protectedProcedure
    .input(ZUndoAnkiReviewSchema)
    .mutation(async ({ ctx, input }) => {
      return undoReviewHandler({ ctx, input });
    }),

  importPackage: protectedProcedure
    .input(ZImportPackageSchema)
    .mutation(async ({ ctx, input }) => {
      return importPackageHandler({ ctx, input });
    }),

  listDriveDecks: protectedProcedure
    .input(ZListDriveDecksSchema)
    .query(async ({ ctx, input }) => {
      return listDriveDecksHandler({ ctx, input });
    }),

  importFromDrive: protectedProcedure
    .input(ZImportFromDriveSchema)
    .mutation(async ({ ctx, input }) => {
      return importFromDriveHandler({ ctx, input });
    }),

  createDeck: protectedProcedure
    .input(ZCreateAnkiDeckSchema)
    .mutation(async ({ ctx, input }) => {
      return createDeckHandler({ ctx, input });
    }),

  updateDeck: protectedProcedure
    .input(ZUpdateAnkiDeckSchema)
    .mutation(async ({ ctx, input }) => {
      return updateDeckHandler({ ctx, input });
    }),

  updateTemplate: protectedProcedure
    .input(ZUpdateAnkiTemplateSchema)
    .mutation(async ({ ctx, input }) => {
      return updateTemplateHandler({ ctx, input });
    }),

  updateDeckOptions: protectedProcedure
    .input(ZUpdateAnkiDeckOptionsSchema)
    .mutation(async ({ ctx, input }) => {
      return updateDeckOptionsHandler({ ctx, input });
    }),

  deleteDeck: protectedProcedure
    .input(ZDeleteAnkiDeckSchema)
    .mutation(async ({ ctx, input }) => {
      return deleteDeckHandler({ ctx, input });
    }),

  setCardSuspended: protectedProcedure
    .input(ZSetCardSuspendedSchema)
    .mutation(async ({ ctx, input }) => {
      return setCardSuspendedHandler({ ctx, input });
    }),

  addCard: protectedProcedure
    .input(ZAddAnkiCardSchema)
    .mutation(async ({ ctx, input }) => {
      return addCardHandler({ ctx, input });
    }),

  updateCard: protectedProcedure
    .input(ZUpdateAnkiCardSchema)
    .mutation(async ({ ctx, input }) => {
      return updateCardHandler({ ctx, input });
    }),

  deleteCard: protectedProcedure
    .input(ZDeleteAnkiCardSchema)
    .mutation(async ({ ctx, input }) => {
      return deleteCardHandler({ ctx, input });
    }),

  bulkCardAction: protectedProcedure
    .input(ZBulkAnkiCardActionSchema)
    .mutation(async ({ ctx, input }) => {
      return bulkCardActionHandler({ ctx, input });
    }),

  pullFromAnkiConnect: protectedProcedure
    .input(ZPullFromAnkiConnectSchema)
    .mutation(async ({ ctx, input }) => {
      return pullFromAnkiConnectHandler({ ctx, input });
    }),

  getDeckSyncSnapshot: protectedProcedure
    .input(ZGetDeckSyncSnapshotSchema)
    .query(async ({ ctx, input }) => {
      return getDeckSyncSnapshotHandler({ ctx, input });
    }),

  linkAnkiConnectIds: protectedProcedure
    .input(ZLinkAnkiConnectIdsSchema)
    .mutation(async ({ ctx, input }) => {
      return linkAnkiConnectIdsHandler({ ctx, input });
    }),
});

export default ankiRouter;
