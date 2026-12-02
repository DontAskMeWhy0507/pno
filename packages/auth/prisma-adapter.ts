import { PrismaAdapter } from "@next-auth/prisma-adapter";
import type { Adapter } from "next-auth/adapters";

import { env as clientEnv } from "@pno/env/client";
import { env } from "@pno/env/server";
import { USERNAME_REPLACE_REGEXP } from "@pno/lib/constants/characters";
import type { PrismaClient, UserType } from "@pno/prisma/client";

const SESSION_CACHE_TTL_MS = 60_000;
const SESSION_CACHE_MAX_ENTRIES = 500;

export function CustomPrismaAdapter(p: PrismaClient): Adapter {
  const baseAdapter = PrismaAdapter(p);
  const sessionCache = new Map<
    string,
    {
      value: Awaited<ReturnType<NonNullable<Adapter["getSessionAndUser"]>>>;
      cachedAt: number;
    }
  >();

  return {
    ...baseAdapter,
    getSessionAndUser: async (sessionToken) => {
      const now = Date.now();
      const cached = sessionCache.get(sessionToken);
      if (cached && now - cached.cachedAt < SESSION_CACHE_TTL_MS) {
        if (cached.value && cached.value.session.expires.getTime() > now) {
          return cached.value;
        }
        sessionCache.delete(sessionToken);
      }

      const result = await baseAdapter.getSessionAndUser!(sessionToken);
      if (result && result.session.expires.getTime() > now) {
        if (sessionCache.size >= SESSION_CACHE_MAX_ENTRIES) {
          const oldestKey = sessionCache.keys().next().value;
          if (oldestKey !== undefined) sessionCache.delete(oldestKey);
        }
        sessionCache.set(sessionToken, { value: result, cachedAt: now });
      }
      return result;
    },
    updateSession: async (data) => {
      sessionCache.delete(data.sessionToken);
      return baseAdapter.updateSession!(data);
    },
    deleteSession: async (sessionToken) => {
      sessionCache.delete(sessionToken);
      await baseAdapter.deleteSession!(sessionToken);
    },
    updateUser: async (data) => {
      for (const [token, entry] of Array.from(sessionCache.entries())) {
        if (entry.value?.user?.id === data.id) {
          sessionCache.delete(token);
        }
      }
      return baseAdapter.updateUser!(data);
    },
    createUser: async (data) => {
      const name = data.name;

      let uniqueUsername = null;
      if (name) {
        const sanitized = name.replace(USERNAME_REPLACE_REGEXP, "").slice(0, 32);
        if (sanitized.length >= 3) {
          const existing = (
            await p.user.findMany({
              where: {
                username: {
                  not: null,
                  startsWith: sanitized,
                },
              },
              select: { username: true },
              take: 1000,
            })
          ).map((user) => user.username?.toLowerCase());

          const existingSet = new Set(existing);
          if (!existingSet.has(sanitized.toLowerCase())) {
            uniqueUsername = sanitized;
          } else {
            let suffix = 1;
            while (existingSet.has(`${sanitized}${suffix}`.toLowerCase())) {
              suffix++;
            }
            uniqueUsername = `${sanitized}${suffix}`;
          }
        }
      }

      const [base, domain] = data.email.split("@");
      const all =
        env.BYPASS_ORG_DOMAIN_BLACKLIST === "true"
          ? []
          : Array.from(await import("email-providers/all.json"));
      const isOrgEligible = !all.find((d) => d == domain);

      const associatedDomain = isOrgEligible
        ? await p.organizationDomain.findFirst({
            where: {
              domain,
              AND: {
                organization: {
                  published: true,
                },
              },
            },
          })
        : undefined;

      let userType: UserType = "Student";
      if (associatedDomain?.type == "Base") {
        if (associatedDomain.filter) {
          try {
            const regex = new RegExp(associatedDomain.filter);
            if (regex.test(base!)) {
              userType = "Teacher";
            }
          } catch {}
        } else {
          userType = "Teacher";
        }
      }

      let image = data.image;
      if (!image) {
        const index = Math.floor(Math.random() * 5);
        image = `${clientEnv.NEXT_PUBLIC_APP_URL}/avatars/default/${index}.png`;
      }

      const user = await p.user.create({
        data: {
          ...data,
          username: uniqueUsername,
          organizationId: associatedDomain?.orgId,
          displayName: !!data.name,
          isOrgEligible,
          type: userType,
          image,
        },
      });

      if (isOrgEligible) {
        await p.pendingOrganizationInvite.updateMany({
          where: {
            email: data.email,
          },
          data: {
            userId: user.id,
          },
        });
      }

      return user;
    },
  };
}
