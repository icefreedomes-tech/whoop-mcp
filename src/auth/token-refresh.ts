import { refreshAccessToken, toOAuthTokens, type OAuthConfig } from "./oauth.js";
import type { TokenKeeper } from "./token-keeper.js";

/** Exchanges the stored refresh token for new tokens and answers with the access token. */
export function createTokenRefresh(
  config: OAuthConfig,
  tokens: Pick<TokenKeeper, "load" | "keep">,
  onRefreshed?: () => void
): () => Promise<string> {
  return async () => {
    const stored = await tokens.load();
    if (!stored) {
      throw new Error(
        "Token refresh failed: no stored tokens found. Re-authentication may be required."
      );
    }
    const renewed = toOAuthTokens(await refreshAccessToken(stored.refresh_token, config));
    await tokens.keep(renewed);
    onRefreshed?.();
    return renewed.access_token;
  };
}
