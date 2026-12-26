import { refreshAccessToken, toOAuthTokens, type OAuthConfig } from "./oauth.js";
import { renewTokens, type RenewableTokens } from "./token-keeper.js";

/** Answers a refused access token with a good one, for the WHOOP client. */
export function createTokenRefresh(
  config: OAuthConfig,
  tokens: RenewableTokens,
  onRefreshed?: () => void
): (rejected: string) => Promise<string> {
  return async (rejected) => {
    const renewed = await renewTokens(tokens, rejected, async (refreshToken) =>
      toOAuthTokens(await refreshAccessToken(refreshToken, config))
    );
    onRefreshed?.();
    return renewed.access_token;
  };
}
