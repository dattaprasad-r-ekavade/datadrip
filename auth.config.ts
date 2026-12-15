import type { NextAuthConfig } from "next-auth";
import type { Role } from "@prisma/client";

// Edge-compatible auth config (no Node.js runtime dependencies)
// Used by middleware which runs in Edge runtime
export const authConfig = {
  session: {
    strategy: "jwt", // JWT for edge compatibility
  },
  pages: {
    signIn: "/login",
    verifyRequest: "/login/verify",
  },
  callbacks: {
    jwt({ token, user }) {
      if (user) {
        token.id = user.id;
        token.role = user.role;
        token.isSuperAdmin = Boolean(user.isSuperAdmin);
        token.agencyId = user.agencyId ?? null;
      }

      return token;
    },
    session({ session, token }) {
      if (session.user && token) {
        session.user.id = token.id as string;
        session.user.role = token.role as Role;
        session.user.isSuperAdmin = Boolean(token.isSuperAdmin);
        session.user.agencyId = (token.agencyId as string | null) ?? null;
      }

      return session;
    },
    authorized({ auth, request: { nextUrl } }) {
      const isLoggedIn = !!auth?.user;
      const isOnProtected =
        nextUrl.pathname.startsWith("/dashboard") || 
        nextUrl.pathname.startsWith("/admin");
      const isOnAuth = nextUrl.pathname.startsWith("/login");

      if (isOnProtected) {
        if (isLoggedIn) return true;
        return false; // Redirect unauthenticated users to login
      }

      if (isLoggedIn && isOnAuth) {
        return Response.redirect(new URL("/dashboard", nextUrl));
      }

      return true;
    },
  },
  providers: [], // Providers will be added in the full config
} satisfies NextAuthConfig;
