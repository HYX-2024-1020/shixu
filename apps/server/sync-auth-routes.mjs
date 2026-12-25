import { createPublicKey } from "node:crypto";
import { digest, verifyWindowsProof } from "./sync-accounts.mjs";
import { SyncError } from "./sync-store.mjs";
import { sendJson as send, readBody as body, parseJsonBody as parse } from "./sync-http.mjs";

export async function handlePublicSyncRoute(
  req,
  res,
  { registry, credentials, readingRoutes, reading, wechat, ai, limits, tenant, assertLive },
) {
  if (
    req.url === "/api/v4/capabilities" &&
    req.method === "GET" &&
    readingRoutes
  ) {
    send(res, 200, readingRoutes.capabilities());
    return true;
  }
  if (
    credentials &&
    req.method === "POST" &&
    /^\/api\/v4\/auth\/(register|login|replace-device|wechat)$/.test(req.url)
  ) {
    const bytes = await body(req, 8000),
      value = parse(req, bytes);
    assertLive();
    if (value.contractVersion !== 1)
      throw new SyncError(426, "CLIENT_UPGRADE_REQUIRED", "请更新客户端");
    const identity = {
      kind: value.platform,
      name: value.deviceName || "新设备",
    };
    registry.rate(
      "v4-auth-network:" + req.socket.remoteAddress,
      5,
      credentials.now(),
    );
    if (req.url.endsWith("/wechat") || value.platform === "wechat") {
      if (
        !wechat ||
        typeof value.code !== "string" ||
        !value.code ||
        value.code.length > 256
      )
        throw new SyncError(401, "UNAUTHORIZED", "请重新登录");
      identity.kind = "wechat";
      const openid = await wechat(value.code);
      assertLive();
      if (typeof openid !== "string" || !openid || openid.length > 256)
        throw new SyncError(401, "UNAUTHORIZED", "请重新登录");
      identity.identity = digest(openid);
    } else {
      if (
        value.platform !== "windows" ||
        typeof value.publicKey !== "string" ||
        value.publicKey.length > 1000
      )
        throw new SyncError(401, "UNAUTHORIZED", "请重新登录");
      verifyWindowsProof(
        value.publicKey,
        req.method,
        req.url,
        bytes,
        req.headers,
      );
      identity.publicKey = createPublicKey(value.publicKey)
        .export({ type: "spki", format: "pem" })
        .toString();
      identity.identity = digest(identity.publicKey);
      registry.db.exec(
        "CREATE TABLE IF NOT EXISTS account_public_nonces(identity TEXT NOT NULL,nonce TEXT NOT NULL,expires INTEGER NOT NULL,PRIMARY KEY(identity,nonce))",
      );
      registry.db
        .prepare("DELETE FROM account_public_nonces WHERE expires<?")
        .run(Date.now());
      try {
        registry.db
          .prepare("INSERT INTO account_public_nonces VALUES(?,?,?)")
          .run(
            identity.identity,
            req.headers["x-shixu-nonce"],
            Date.now() + 120000,
          );
      } catch {
        throw new SyncError(401, "REPLAYED_REQUEST", "请重新发起登录");
      }
    }
    const result = req.url.endsWith("/wechat")
      ? credentials.wechat(identity.identity, req.socket.remoteAddress)
      : req.url.endsWith("/register")
        ? await credentials.register(value, identity, req.socket.remoteAddress)
        : await credentials.login(value, identity, req.socket.remoteAddress);
    const binding = result.binding;
    assertLive();
    registry.authenticate(binding.token);
    if (result.newAccount) reading.ledger.grantInitial(binding.user_id);
    const service = tenant(binding.user_id);
    if (!service.store.authenticate(binding.token))
      service.store.createDevice(binding.kind, Date.now(), {
        id: binding.id,
        token: binding.token,
        expiresAt: binding.expires,
      });
    send(res, 200, {
      contractVersion: 1,
      protocolVersion: 3,
      userId: binding.user_id,
      deviceId: binding.id,
      token: binding.token,
      expiresAt: binding.expires,
      epoch: service.store.epoch,
    });
    return true;
  }
  if (req.url === "/api/v3/status" && req.method === "GET") {
    send(res, 200, {
      application: "shixu-sync",
      version: "0.3.0",
      protocolVersion: 3,
      schemaVersion: 1,
      capabilities: {
        accounts: true,
        wechatLogin: !!wechat,
        attachments: true,
        aiOrganize: readingRoutes
          ? reading.enabled === true && !registry.aiPaused()
          : !!ai?.organize && limits.enabled && !registry.aiPaused(),
        readingTasks: !!readingRoutes,
        resultItemPatches: !!readingRoutes,
        itemChat: readingRoutes
          ? typeof reading.provider.chat === "function" &&
            reading.enabled === true &&
            !registry.aiPaused()
          : !!ai?.chat && limits.enabled && !registry.aiPaused(),
      },
    });
    return true;
  }
  const activation =
    req.url === "/api/v3/activate/windows" ||
    req.url === "/api/v3/activate/wechat";
  if (activation && req.method === "POST") {
    if (credentials)
      throw new SyncError(
        426,
        "CLIENT_UPGRADE_REQUIRED",
        "请使用账号密码注册或登录；旧账号先补设密码",
      );
    // Do not trust X-Forwarded-For. The reverse proxy must preserve a trusted
    // loopback boundary; this conservative limit is shared behind a proxy.
    registry.rate("activation:" + req.socket.remoteAddress, 20);
    const bytes = await body(req, 8000),
      value = parse(req, bytes);
    assertLive();
    let binding;
    if (req.url.endsWith("/windows")) {
      if (
        typeof value.publicKey !== "string" ||
        value.publicKey.length > 1000
      )
        throw new SyncError(400, "INVALID_KEY", "设备公钥无效");
      verifyWindowsProof(
        value.publicKey,
        req.method,
        req.url,
        bytes,
        req.headers,
      );
      const key = createPublicKey(value.publicKey)
        .export({ type: "spki", format: "pem" })
        .toString();
      binding = registry.bind(value.invite, "windows", digest(key), key);
    } else {
      if (!wechat)
        throw new SyncError(503, "WECHAT_NOT_READY", "微信登录尚未配置");
      if (
        typeof value.code !== "string" ||
        !value.code ||
        value.code.length > 256
      )
        throw new SyncError(400, "INVALID_LOGIN", "请重新微信登录");
      // The adapter must exchange wx.login's code on the server. Never accept
      // an openid, platform label or AppSecret supplied by a client.
      const openid = await wechat(value.code);
      assertLive();
      if (typeof openid !== "string" || !openid || openid.length > 256)
        throw new SyncError(401, "INVALID_LOGIN", "微信身份验证失败");
      binding = registry.bind(value.invite, "wechat", digest(openid));
    }
    const service = tenant(binding.user_id);
    if (!service.store.authenticate(binding.token))
      service.store.createDevice(binding.kind, Date.now(), {
        id: binding.id,
        token: binding.token,
        expiresAt: binding.expires,
      });
    send(res, 201, {
      userId: binding.user_id,
      deviceId: binding.id,
      token: binding.token,
      expiresAt: binding.expires,
      epoch: service.store.epoch,
      protocolVersion: 3,
    });
    return true;
  }
  return false;
}
