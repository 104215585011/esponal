// Timestamp: 2026-12-01 15:46
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

async function read(path) {
  return readFile(path, "utf8");
}

test("SECURITY email-guard: blocks disposable domains, + aliases, and canonicalizes Gmail dots", async () => {
  const {
    canonicalizeEmail,
    hasPlusAlias,
    isDisposableEmailDomain,
  } = await import("../src/lib/security/email-guard.ts");

  assert.equal(isDisposableEmailDomain("bot@tempmail.com"), true);
  assert.equal(isDisposableEmailDomain("bot@sub.yopmail.com"), true);
  assert.equal(isDisposableEmailDomain("learner@gmail.com"), false);
  assert.equal(isDisposableEmailDomain("learner@qq.com"), false);

  assert.equal(hasPlusAlias("alice+1@gmail.com"), true);
  assert.equal(hasPlusAlias("alice@gmail.com"), false);

  assert.equal(canonicalizeEmail("A.Li.Ce+test@gmail.com"), "alice@gmail.com");
  assert.equal(canonicalizeEmail("alice@googlemail.com"), "alice@gmail.com");
  assert.equal(canonicalizeEmail("bob+99@outlook.com"), "bob@outlook.com");
});

test("STORAGE Aliyun OSS presign: signs GET/PUT/DELETE with OSS query auth and normalizes region", async () => {
  const prev = {
    OSS_BUCKET: process.env.OSS_BUCKET,
    OSS_REGION: process.env.OSS_REGION,
    OSS_ACCESS_KEY_ID: process.env.OSS_ACCESS_KEY_ID,
    OSS_ACCESS_KEY_SECRET: process.env.OSS_ACCESS_KEY_SECRET,
    OSS_CUSTOM_DOMAIN: process.env.OSS_CUSTOM_DOMAIN,
  };

  try {
    process.env.OSS_BUCKET = "esponal-hk";
    process.env.OSS_REGION = "cn-hongkong";
    process.env.OSS_ACCESS_KEY_ID = "LTAI5tTestKey";
    process.env.OSS_ACCESS_KEY_SECRET = "TestSecret123456";
    delete process.env.OSS_CUSTOM_DOMAIN;

    const { getActiveStorageProvider, presignDelete, presignGet, presignPut } =
      await import("../src/lib/storage/cos.ts");

    assert.equal(getActiveStorageProvider(), "aliyun-oss");

    const putUrl = new URL(
      await presignPut({ key: "imports/u1/track.mp3", contentType: "audio/mpeg" })
    );
    assert.equal(putUrl.hostname, "esponal-hk.oss-cn-hongkong.aliyuncs.com");
    assert.equal(putUrl.pathname, "/imports/u1/track.mp3");
    assert.equal(putUrl.searchParams.get("OSSAccessKeyId"), "LTAI5tTestKey");
    assert.ok(putUrl.searchParams.get("Expires"));
    assert.ok(putUrl.searchParams.get("Signature"));

    const getUrl = new URL(
      await presignGet({
        key: "imports/u1/track.mp3",
        responseContentType: "audio/mpeg",
      })
    );
    assert.equal(getUrl.searchParams.get("response-content-type"), "audio/mpeg");
    assert.ok(getUrl.searchParams.get("Signature"));

    const delUrl = new URL(await presignDelete({ key: "imports/u1/track.mp3" }));
    assert.equal(delUrl.hostname, "esponal-hk.oss-cn-hongkong.aliyuncs.com");
    assert.ok(delUrl.searchParams.get("Signature"));
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test("SECURITY routes: AI, translation, TTS, audio proxy, and register routes enforce auth, rate limit, and guards", async () => {
  const requiredAuthRoutes = [
    "src/app/api/dissect/analyze/route.ts",
    "src/app/api/translate/route.ts",
    "src/app/api/lectura/translate/route.ts",
    "src/app/api/tts/route.ts",
    "src/app/api/listening/subtitles/route.ts",
    "src/app/api/listening/audio/route.ts",
    "src/app/api/subtitle/route.ts",
    "src/app/api/vocab/lookup/route.ts",
    "src/app/api/lemmatize/route.ts",
    "src/app/api/youtube/search/route.ts",
    "src/app/api/youtube/channel/route.ts",
    "src/app/api/videos/feed/route.ts",
    "src/app/api/listening/podcasts/route.ts",
    "src/app/api/lectura/stories/route.ts",
  ];

  for (const routePath of requiredAuthRoutes) {
    const src = await read(routePath);
    assert.match(src, /getAuthedUserId/, `${routePath} must require login via getAuthedUserId`);
    assert.match(src, /status:\s*401/, `${routePath} must reject anonymous users with 401`);
  }

  const registerSrc = await read("src/app/api/auth/register/route.ts");
  assert.match(registerSrc, /registerLimiter/);
  assert.match(registerSrc, /isDisposableEmailDomain/);
  assert.match(registerSrc, /hasPlusAlias/);
  assert.match(registerSrc, /canonicalizeEmail/);

  const ratelimitSrc = await read("src/lib/ratelimit.ts");
  assert.match(ratelimitSrc, /createIoRedisLimiter/);
  assert.match(ratelimitSrc, /limitInMemory/);
  assert.match(ratelimitSrc, /registerLimiter/);

  const middlewareSrc = await read("src/middleware.ts");
  assert.match(middlewareSrc, /getToken/);
  assert.match(middlewareSrc, /\/auth\/sign-in/);

  const presignSrc = await read("src/app/api/import/presign/route.ts");
  const uploadSrc = await read("src/app/api/import/upload/route.ts");
  const docSrc = await read("src/app/api/import/document/route.ts");
  for (const src of [presignSrc, uploadSrc, docSrc]) {
    assert.match(src, /checkUserImportStorageQuota/);
  }
});

test("IMPORT folder-filter: accepts only single-level folder files and skips nested sub-folders", async () => {
  const { filterSingleLevelFolderFiles } = await import("../src/lib/import/folder-filter.ts");

  const result = filterSingleLevelFolderFiles([
    { name: "01.mp3", type: "audio/mpeg", webkitRelativePath: "Aula A1/01.mp3" },
    { name: "课本.pdf", type: "application/pdf", webkitRelativePath: "Aula A1/课本.pdf" },
    { name: "小说.epub", type: "application/epub+zip", webkitRelativePath: "Aula A1/小说.epub" },
    { name: "nested.mp3", type: "audio/mpeg", webkitRelativePath: "Aula A1/Unidad 2/nested.mp3" },
    { name: "deep.pdf", type: "application/pdf", webkitRelativePath: "Aula A1/a/b/deep.pdf" },
    { name: "readme.txt", type: "text/plain", webkitRelativePath: "Aula A1/readme.txt" },
  ]);

  assert.equal(result.folderName, "Aula A1");
  assert.equal(result.accepted.length, 3);
  assert.deepEqual(
    result.accepted.map((item) => [item.file.name, item.kind]),
    [
      ["01.mp3", "audio"],
      ["课本.pdf", "pdf"],
      ["小说.epub", "epub"],
    ]
  );
  assert.equal(result.skippedNested, 2);
  assert.equal(result.skippedUnsupported, 1);
});

test("IMPORT storage quota tiers and local-first bookshelf / temp ASR wiring", async () => {
  const quotaSrc = await read("src/lib/import/quota.ts");
  assert.match(quotaSrc, /IMPORT_QUOTA_FREE_MB",\s*300/);
  assert.match(quotaSrc, /IMPORT_QUOTA_FREE_FILES",\s*200/);
  assert.match(quotaSrc, /IMPORT_QUOTA_PREMIUM_MB",\s*2048/);
  assert.match(quotaSrc, /IMPORT_QUOTA_PREMIUM_FILES",\s*1000/);
  assert.match(quotaSrc, /IMPORT_QUOTA_ULTRA_MB",\s*5120/);
  assert.match(quotaSrc, /maxFiles:\s*null/);

  const tempAsrSrc = await read("src/app/api/import/local-subtitles/route.ts");
  assert.match(tempAsrSrc, /tmp-asr\/\$\{userId\}\//);
  assert.match(tempAsrSrc, /presignDelete/);
  assert.match(tempAsrSrc, /calculateAudioSubtitleCostMinor/);
  assert.match(tempAsrSrc, /acquireUserAiLock/);

  const shelfSrc = await read("src/app/import/library/UnifiedFolderBookshelf.tsx");
  assert.match(shelfSrc, /加入云端/);
  assert.match(shelfSrc, /移出云端/);
  assert.match(shelfSrc, /filterSingleLevelFolderFiles/);

  const adminDataSrc = await read("src/lib/admin-data.ts");
  assert.match(adminDataSrc, /storageUsedBytes/);
  assert.match(adminDataSrc, /storageTotals/);
});
