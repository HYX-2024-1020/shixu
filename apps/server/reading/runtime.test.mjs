import test from "node:test";
import assert from "node:assert/strict";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createReadingRuntime } from "../reading-runtime.mjs";
import { AccountRegistry } from "../sync-accounts.mjs";
import { AccountsV4 } from "../accounts-v4.mjs";
import { SyncStore } from "../sync-store.mjs";
import { createAttachmentStore } from "../sync-files.mjs";
import { OriginalStore } from "../originals.mjs";
import { ReadingLedger } from "./ledger.mjs";
test("P1-05 opt-in runtime exposes v4 accounts and all task capabilities without enabling AI, then closes and reopens its external ledger", async () => {
  const directory = mkdtempSync(join(tmpdir(), "shixu-runtime-"));
  let runtime;
  try {
    const config = {
      directory: join(directory, "data"),
      ledgerPath: join(directory, "billing", "ledger.sqlite"),
      brokerSocket: "/run/shixu-test/reader.sock",
      enabled: false,
      pdfVisual: true,
      tariff: {
        id: "deepseek-flash-1017-20261028-peak",
        verifiedAt: 1000,
        validUntil: 2000,
      },
    };
    let calls = 0;
    const options = {
      secret: "synthetic-runtime-secret-more-than-32-chars",
      now: () => 1500,
      fetcher: () => {
        calls++;
        assert.fail("must not call provider");
      },
    };
    runtime = createReadingRuntime(config, options);
    const address = await runtime.listen(0);
    assert.equal(address.address, "127.0.0.1");
    const result = await fetch(
      `http://127.0.0.1:${address.port}/api/v4/capabilities`,
    ).then((r) => r.json());
    assert.equal(result.features.submissionManifest, true);
    assert.equal(result.features.readingEnabled, false);
    assert.equal(result.materialUseNotice.version, 3);
    assert.ok(runtime.service.credentials);
    const [invitation] = runtime.service.registry.generate(1);
    assert.throws(
      () => runtime.ledger.wallet(invitation.userId),
      /RECONCILIATION_REQUIRED/,
    );
    assert.equal(calls, 0);
    await runtime.close();
    // P1-05. Force failure after the tenant, lease and admin DB have opened.
    assert.throws(() => createReadingRuntime(config, {
      ...options, admin: { statePath: join(directory, "admin.sqlite"), username: "", passwordHash: "" },
    }), /ADMIN/);
    // A fresh runtime must immediately acquire the same exclusive registration.
    runtime = createReadingRuntime(
      {
        ...config,
        tariff: { ...config.tariff, verifiedAt: 1200, validUntil: 2200 },
      },
      options,
    );
    assert.equal(
      JSON.parse(
        runtime.ledger.db
          .prepare("SELECT body FROM reading_prices WHERE id=?")
          .get(config.tariff.id).body,
      ).verifiedAt,
      1000,
    );
    await runtime.close();
    runtime = null;
  } finally { await runtime?.close(); rmSync(directory, { recursive: true, force: true }); }
});

test("runtime starts with expired prices but rejects invalid isolation, missing keys and unsafe billing paths", async () => {
  const directory = mkdtempSync(join(tmpdir(), "shixu-runtime-config-"));
  try {
    const config = {
      directory: join(directory, "data"),
      ledgerPath: join(directory, "billing", "ledger.sqlite"),
      brokerSocket: "/run/shixu-test/reader.sock",
      enabled: true,
      pdfVisual: false,
      tariff: {
        id: "deepseek-flash-1017-20261028-peak",
        verifiedAt: 1000,
        validUntil: 2000,
      },
    };
    const options = {
      secret: "synthetic-runtime-secret-more-than-32-chars",
      apiKey: "synthetic-not-live",
      now: () => 1500,
    };
    for (const change of [
      { brokerSocket: "/tmp/anything" },
      { ledgerPath: join(config.directory, "ledger.sqlite") },
      { enabled: "true" },
      { arbitraryOption: true },
    ])
      assert.throws(() =>
        createReadingRuntime({ ...config, ...change }, options),
      );
    const runtime = createReadingRuntime(config, { ...options, now: () => 2000 });
    try {
      const { port } = await runtime.listen(0);
      const response = await fetch(`http://127.0.0.1:${port}/api/v4/capabilities`);
      assert.equal(response.status, 200);
    } finally {
      await runtime.close();
    }
    assert.throws(
      () => createReadingRuntime(config, { ...options, apiKey: undefined }),
      /CONFIGURATION/,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
