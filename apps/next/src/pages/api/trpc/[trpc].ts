import "@pno/lib/src/node-buffer-shim";
import { Handlers } from "@highlight-run/node";
import { withAxiom } from "next-axiom";

import { env as clientEnv } from "@pno/env/client";
import { env } from "@pno/env/server";
import { createNextApiHandler } from "@pno/trpc/server/adapters/next";
import { appRouter } from "@pno/trpc/server/root";
import { createTRPCContext } from "@pno/trpc/server/trpc";

export const config = {
  api: {
    bodyParser: {
      sizeLimit: "150mb",
    },
  },
};

export default withAxiom(
  createNextApiHandler({
    router: appRouter,
    createContext: createTRPCContext,
    onError:
      env.NODE_ENV === "development"
        ? ({ path, error }) => {
            console.error(
              `❌ tRPC failed on ${path ?? "<no-path>"}: ${error.message}`,
            );
          }
        : clientEnv.NEXT_PUBLIC_HIGHLIGHT_PROJECT_ID
          ? async ({ error, req }) => {
              await Handlers.trpcOnError(
                { error, req },
                {
                  projectID: clientEnv.NEXT_PUBLIC_HIGHLIGHT_PROJECT_ID!,
                  serviceName: "quenti-trpc",
                  serviceVersion: "1.0.0",
                },
              );
            }
          : undefined,
  }),
);
