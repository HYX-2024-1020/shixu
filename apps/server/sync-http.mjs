import { SyncError } from "./sync-store.mjs";

export function sendJson(res, status, value) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(JSON.stringify(value));
}

export async function readBody(req, max) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > max) throw new SyncError(413, "TOO_LARGE", "请求超过大小限制");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export function parseJsonBody(req, bytes) {
  if (!req.headers["content-type"]?.startsWith("application/json"))
    throw new SyncError(415, "JSON_REQUIRED", "请使用 JSON");
  try {
    const value = JSON.parse(bytes);
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw Error();
    return value;
  } catch {
    throw new SyncError(400, "INVALID_JSON", "无效请求");
  }
}

export function buildAccountPayload({
  account,
  service,
  registry,
  credentials,
  readingRoutes,
  reading,
  ai,
  limits,
}) {
  return {
    userId: account.id,
    activation: "active",
    sync: "ready",
    epoch: service.store.epoch,
    ai: {
      enabled: readingRoutes
        ? reading.enabled === true && !registry.aiPaused()
        : !!ai && limits.enabled && !registry.aiPaused(),
      dailyLimit: account.limits.dailyJobs,
      usage: registry.usage(account.id),
      resetTimezone: "UTC",
    },
    limits: account.limits,
    ...(credentials
      ? {
          authentication: {
            passwordChangeRequired: !!credentials.passwordResetState(
              account.id,
            ),
            version: 4,
            username:
              registry.db
                .prepare(
                  "SELECT username FROM account_credentials WHERE user_id=?",
                )
                .get(account.id)?.username || "",
            claimed: !!registry.db
              .prepare("SELECT 1 FROM account_credentials WHERE user_id=?")
              .get(account.id),
          },
        }
      : {}),
    ...(readingRoutes
      ? {
          reading: readingRoutes.capabilities(),
          aiAvailability: (() => {
            try {
              if (!reading.enabled || registry.aiPaused())
                return { available: false, reason: "AI_DISABLED" };
              reading.ledger.dispatchGuard?.(account.id);
              const wallet = reading.ledger.wallet(account.id);
              return {
                available: !wallet.pausedReason && wallet.available > 0,
                reason:
                  wallet.pausedReason ||
                  (wallet.available > 0 ? "" : "PERSONAL_BUDGET"),
              };
            } catch (e) {
              return {
                available: false,
                reason: ["ADMIN_PAUSED", "MAINTENANCE"].includes(e.message)
                  ? e.message
                  : "SERVICE_UNAVAILABLE",
              };
            }
          })(),
          usageSummary: (() => {
            try {
              return reading.ledger.usageSummary(account.id);
            } catch {
              return null;
            }
          })(),
          wallet: (() => {
            try {
              return reading.ledger.wallet(account.id);
            } catch {
              return {
                pausedReason: "RECONCILIATION_REQUIRED",
                available: 0,
              };
            }
          })(),
        }
      : {}),
  };
}

export function wechatCodeExchange(appId, appSecret, fetcher = fetch) {
  return async (code) => {
    const url = new URL("https://api.weixin.qq.com/sns/jscode2session");
    url.search = new URLSearchParams({
      appid: appId,
      secret: appSecret,
      js_code: code,
      grant_type: "authorization_code",
    }).toString();
    // Do not log URL, code, session_key, openid or the upstream response.
    try {
      const response = await fetcher(url, {
        redirect: "error",
        signal: AbortSignal.timeout(10000),
      });
      const value = await response.json();
      if (!response.ok || value.errcode || typeof value.openid !== "string")
        throw Error();
      return value.openid;
    } catch {
      throw new SyncError(401, "INVALID_LOGIN", "微信登录验证失败，请重新登录");
    }
  };
}
