import { refreshAccessToken, toOAuthTokens, type OAuthConfig } from "./oauth.js";
import type { TokenKeeper } from "./token-keeper.js";

/** Answers a refused access token with a good one, for the WHOOP client. */
export function createTokenRefresh(
  config: OAuthConfig,
  keeper: Pick<TokenKeeper, "renew">,
  onRefreshed?: () => void
): (rejected: string) => Promise<string> {
  const { reserveRequest, ...credentials } = config;
  return async (rejected) => {
    const renewed = await keeper.renew(
      rejected,
      async (refreshToken) => toOAuthTokens(await refreshAccessToken(refreshToken, credentials)),
      reserveRequest
    );
    onRefreshed?.();
    return renewed.access_token;
  };
}
