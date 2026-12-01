// Timestamp: 2026-12-01 15:40
import { NextResponse, type NextRequest } from "next/server";
import { getToken } from "next-auth/jwt";

const PROTECTED_PREFIXES = [
  "/watch",
  "/talk",
  "/import",
  "/listening",
  "/vocab",
  "/dissect",
  "/lectura",
  "/grammar",
  "/phonics",
  "/account",
  "/admin",
  "/search",
  "/channels",
  "/videos",
  "/review",
  "/settings",
  "/credits",
];

function isProtectedPagePath(pathname: string): boolean {
  return PROTECTED_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)
  );
}

export async function middleware(request: NextRequest) {
  const { pathname, search } = request.nextUrl;

  if (!isProtectedPagePath(pathname)) {
    return NextResponse.next();
  }

  const token = await getToken({
    req: request,
    secret: process.env.NEXTAUTH_SECRET,
  }).catch(() => null);

  if (token?.sub || (token as { id?: string } | null)?.id) {
    return NextResponse.next();
  }

  const signInUrl = new URL("/auth/sign-in", request.url);
  signInUrl.searchParams.set("callbackUrl", `${pathname}${search}`);
  return NextResponse.redirect(signInUrl);
}

export const config = {
  matcher: [
    "/watch/:path*",
    "/talk/:path*",
    "/import/:path*",
    "/listening/:path*",
    "/vocab/:path*",
    "/dissect/:path*",
    "/lectura/:path*",
    "/grammar/:path*",
    "/phonics/:path*",
    "/account/:path*",
    "/admin/:path*",
    "/search/:path*",
    "/channels/:path*",
    "/videos/:path*",
    "/review/:path*",
    "/settings/:path*",
    "/credits/:path*",
  ],
};
