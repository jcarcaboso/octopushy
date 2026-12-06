import { useQuery } from "@tanstack/react-query";
import { api, unwrap } from "../../api/client";

export const tokensKey = ["operator-tokens"] as const;

export function useOperatorTokens() {
  return useQuery({ queryKey: tokensKey, queryFn: () => unwrap(api.GET("/api/auth/operator-tokens")) });
}

export interface TokenDates {
  createdAt: string;
  expiresAt: string;
  revokedAt: string | null;
}

export type TokenState = "active" | "expiring" | "expired" | "revoked";

/** Under this much life left, a token reads as expiring soon. */
const soon = 7 * 86_400_000;

export function tokenState(token: TokenDates, now: number): TokenState {
  if (token.revokedAt) return "revoked";
  const left = new Date(token.expiresAt).getTime() - now;
  if (left <= 0) return "expired";
  return left < soon ? "expiring" : "active";
}

/** Each state as its mark: a status from components/status.ts and the word for it. */
export const tokenStates: Record<TokenState, { status: string; label: string }> = {
  active: { status: "active", label: "Active" },
  expiring: { status: "slow", label: "Expires soon" },
  expired: { status: "retired", label: "Expired" },
  revoked: { status: "revoked", label: "Revoked" },
};

/** The share of a token's life still ahead of it, from 0 to 1; none for a revoked one. */
export function lifeLeft(token: TokenDates, now: number): number {
  if (token.revokedAt) return 0;
  const start = new Date(token.createdAt).getTime();
  const end = new Date(token.expiresAt).getTime();
  if (!(end > start)) return 0;
  return Math.min(1, Math.max(0, (end - now) / (end - start)));
}

/** A token that still works: neither revoked nor expired. */
export function usable(token: TokenDates, now: number): boolean {
  const state = tokenState(token, now);
  return state === "active" || state === "expiring";
}
