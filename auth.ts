import NextAuth from "next-auth";
import { PrismaAdapter } from "@auth/prisma-adapter";
import type { Adapter } from "next-auth/adapters";
import Credentials from "next-auth/providers/credentials";
import { compare } from "bcryptjs";

import { authConfig } from "@/auth.config";
import { prisma } from "@/lib/prisma";
import { checkRateLimit, resetRateLimit } from "@/lib/security/rate-limit";

const LOGIN_RATE_LIMIT = 10;
const LOGIN_RATE_WINDOW_MS = 15 * 60 * 1000;

const adapter = PrismaAdapter(prisma) as unknown as Adapter;

export const { auth, handlers, signIn, signOut } = NextAuth({
  ...authConfig,
  adapter,
  session: {
    strategy: "jwt", // Use JWT for credentials provider
  },
  providers: [
    Credentials({
      credentials: {
        email: { label: "Email", type: "email" },
        password: { label: "Password", type: "password" },
      },
      async authorize(credentials) {
        if (!credentials?.email || !credentials?.password) {
          return null;
        }

        const normalizedEmail = String(credentials.email).trim().toLowerCase();
        const rateLimitKey = `auth:login:${normalizedEmail}`;
        const rateCheck = checkRateLimit(rateLimitKey, LOGIN_RATE_LIMIT, LOGIN_RATE_WINDOW_MS);
        if (!rateCheck.allowed) {
          return null;
        }

        const user = await prisma.user.findUnique({
          where: { email: normalizedEmail },
        });

        if (!user || !user.hashedPassword) {
          return null;
        }

        const isValid = await compare(credentials.password as string, user.hashedPassword);

        if (!isValid) {
          return null;
        }

        resetRateLimit(rateLimitKey);

        return {
          id: user.id,
          email: user.email,
          name: user.name,
          role: user.role,
          isSuperAdmin: user.isSuperAdmin,
          agencyId: user.agencyId,
        };
      },
    }),
  ],
  callbacks: {
    ...authConfig.callbacks,
    async jwt({ token, user, trigger }) {
      if (user) {
        token.id = user.id;
        token.role = user.role;
        token.isSuperAdmin = Boolean(user.isSuperAdmin);
        token.agencyId = user.agencyId ?? null;
      }

      // On update, refresh user data from database
      if (trigger === "update" && typeof token.id === "string") {
        const dbUser = await prisma.user.findUnique({
          where: { id: token.id },
        });
        if (dbUser) {
          token.role = dbUser.role;
          token.isSuperAdmin = dbUser.isSuperAdmin;
          token.agencyId = dbUser.agencyId;
        }
      }

      return token;
    },
    signIn: async ({ user }) => {
      if (!user.email) {
        return false;
      }

      return true;
    },
  },
  events: {
    createUser: async ({ user }) => {
      if (process.env.NODE_ENV === "development") {
        console.info(`[auth] created user ${user.email}`);
      }
    },
  },
});
