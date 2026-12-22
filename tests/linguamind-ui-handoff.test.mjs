// Timestamp: 2026-12-21 15:34
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { selectWebHomePrimaryAction } from "../src/lib/homeResume.ts";
import {
  findYesterdayReencounterMatch,
  getLocalCalendarDayKey
} from "../src/lib/reencounterPilot.ts";

test("P2 selectWebHomePrimaryAction respects 8s / 92% thresholds and picks newest of video vs lectura", () => {
  // 7s video excluded, 8s included
  const excluded7s = selectWebHomePrimaryAction({
    isLoggedIn: true,
    language: "es",
    videoHistory: [
      {
        videoId: "vid7",
        language: "es",
        title: "Too short",
        channelTitle: "Ch",
        thumbnail: null,
        viewedAt: "2026-12-20T10:00:00.000Z",
        position: 7,
        duration: 120
      }
    ],
    lecturaContinue: null,
    videoEncounter: null,
    courseEncounter: null,
    quick5Count: 0
  });
  assert.equal(excluded7s.kind, "starter");
  assert.equal(excluded7s.href, "/lectura/la-tortuga-y-la-liebre?p=0");

  // 92% video excluded
  const excluded92 = selectWebHomePrimaryAction({
    isLoggedIn: true,
    language: "es",
    videoHistory: [
      {
        videoId: "vid92",
        language: "es",
        title: "Almost done",
        channelTitle: "Ch",
        thumbnail: null,
        viewedAt: "2026-12-20T10:00:00.000Z",
        position: 92,
        duration: 100
      }
    ],
    lecturaContinue: null,
    videoEncounter: null,
    courseEncounter: null,
    quick5Count: 3
  });
  assert.equal(excluded92.kind, "quick5");
  assert.equal(excluded92.ctaLabel, "复习 3 张");
  assert.equal(excluded92.href, "/vocab/review?start=quick5");

  // Newer lectura p=3 beats older video 02:16
  const lecturaWins = selectWebHomePrimaryAction({
    isLoggedIn: true,
    language: "es",
    videoHistory: [
      {
        videoId: "vid136",
        language: "es",
        title: "Easy Spanish",
        channelTitle: "Easy Spanish",
        thumbnail: null,
        viewedAt: "2026-12-20T18:00:00.000Z",
        position: 136,
        duration: 600
      }
    ],
    lecturaContinue: {
      slug: "la-tortuga-y-la-liebre",
      language: "es",
      title: "La tortuga y la liebre",
      titleZh: "乌龟与兔子",
      summaryZh: "寓言",
      topic: "寓言",
      level: "A1",
      durationMin: 2,
      contentKind: "story",
      sourceLabel: "Esopo",
      lastParagraphIndex: 3,
      totalParagraphs: 6,
      updatedAt: "2026-12-21T08:00:00.000Z"
    },
    videoEncounter: null,
    courseEncounter: null,
    quick5Count: 5
  });
  assert.equal(lecturaWins.kind, "lectura");
  assert.equal(lecturaWins.eyebrow, "接着读 · 第 4 段");
  assert.equal(lecturaWins.href, "/lectura/la-tortuga-y-la-liebre?p=3");

  // Guest gets public foundation day-1
  const guest = selectWebHomePrimaryAction({
    isLoggedIn: false,
    language: "es",
    videoHistory: [],
    lecturaContinue: null,
    videoEncounter: null,
    courseEncounter: null,
    quick5Count: 0
  });
  assert.equal(guest.kind, "starter");
  assert.equal(guest.href, "/learn/foundation/day-1");
});

test("P8 findYesterdayReencounterMatch triggers only on local calendar yesterday for despacio", () => {
  const now = new Date(2026, 11, 21, 10, 0, 0); // 2026-12-21 10:00 local
  const yesterday = new Date(2026, 11, 20, 21, 30, 0);
  const today = new Date(2026, 11, 21, 9, 0, 0);
  const twoDaysAgo = new Date(2026, 11, 19, 21, 30, 0);

  const makeWord = (createdAt, overrides = {}) => ({
    lemma: "despacio",
    language: "es",
    encounters: [
      {
        sourceType: "lectura",
        sourceUrl: "/lectura/la-tortuga-y-la-liebre#p0",
        originalSentence:
          "Le gustaba burlarse de la tortuga porque caminaba muy despacio.",
        createdAt: createdAt.toISOString(),
        ...overrides
      }
    ]
  });

  // Yesterday matches
  const hit = findYesterdayReencounterMatch({
    language: "es",
    recentWords: [makeWord(yesterday)],
    now
  });
  assert.ok(hit);
  assert.equal(hit.pair.word, "despacio");
  assert.equal(hit.pair.audioPath, "/audio/lectura/la-tortuga-y-la-liebre/p3.mp3");
  assert.equal(hit.todayDateKey, getLocalCalendarDayKey(now));

  // Today does NOT trigger
  assert.equal(
    findYesterdayReencounterMatch({
      language: "es",
      recentWords: [makeWord(today)],
      now
    }),
    null
  );

  // Two days ago does NOT trigger
  assert.equal(
    findYesterdayReencounterMatch({
      language: "es",
      recentWords: [makeWord(twoDaysAgo)],
      now
    }),
    null
  );

  // Wrong language does NOT trigger
  assert.equal(
    findYesterdayReencounterMatch({
      language: "de",
      recentWords: [makeWord(yesterday)],
      now
    }),
    null
  );

  // Disabled flag does NOT trigger
  assert.equal(
    findYesterdayReencounterMatch({
      enabled: false,
      language: "es",
      recentWords: [makeWord(yesterday)],
      now
    }),
    null
  );

  // B2: Saving "liebre" from paragraph 1 (whose sentence contains "despacio") MUST NOT trigger despacio
  assert.equal(
    findYesterdayReencounterMatch({
      language: "es",
      recentWords: [
        {
          lemma: "liebre",
          language: "es",
          encounters: [
            {
              sourceType: "lectura",
              sourceUrl: "/lectura/la-tortuga-y-la-liebre#p0",
              originalSentence:
                "Le gustaba burlarse de la tortuga porque caminaba muy despacio.",
              createdAt: yesterday.toISOString()
            }
          ]
        }
      ],
      now
    }),
    null
  );

  // B2: Saving "despacio" from paragraph 4 (#p3) MUST NOT recommend paragraph 4 again
  assert.equal(
    findYesterdayReencounterMatch({
      language: "es",
      recentWords: [
        {
          lemma: "despacio",
          language: "es",
          encounters: [
            {
              sourceType: "lectura",
              sourceUrl: "/lectura/la-tortuga-y-la-liebre#p3",
              originalSentence:
                "La tortuga siguió caminando despacio, paso a paso. No paró nunca.",
              createdAt: yesterday.toISOString()
            }
          ]
        }
      ],
      now
    }),
    null
  );

  // B2: Legacy record without #p anchor still matches if sentence uniquely confirms paragraph 1
  const legacyHit = findYesterdayReencounterMatch({
    language: "es",
    recentWords: [
      makeWord(yesterday, {
        sourceUrl: "lectura://la-tortuga-y-la-liebre"
      })
    ],
    now
  });
  assert.ok(legacyHit);
  assert.equal(legacyHit.pair.word, "despacio");
});

test("P2/P3/P6/P7 & Review Fix (W1-W3, B1-B3) Web contracts stay intact", async () => {
  const routes = await readFile("src/app/components/shell/routes.ts", "utf8");
  assert.match(routes, /\/import\/local\/\[id\]/);
  assert.match(routes, /\/admin/);

  const reviewClient = await readFile("src/app/vocab/review/ReviewClient.tsx", "utf8");
  assert.match(reviewClient, /startParam === "quick5"/);
  assert.match(reviewClient, /submittingRef/);
  assert.match(reviewClient, /handedOffToSession/);
  assert.match(reviewClient, /if \(!response\.ok\)/);
  assert.match(reviewClient, /response\.status === 403/);
  assert.match(reviewClient, /本轮暂无可练内容/);

  const vocabLib = await readFile("src/lib/vocab.ts", "utf8");
  assert.match(vocabLib, /const fetchWindow = Math\.max\(batchSize, 10\)/);

  const hero = await readFile("src/app/components/web/HomeHero.tsx", "utf8");
  assert.match(hero, /if \(isLoggedIn\)/);
  assert.match(hero, /dark:bg-zinc-950/);

  const appShell = await readFile("src/app/components/shell/AppShell.tsx", "utf8");
  assert.match(appShell, /dark:bg-zinc-950\/88/);
  assert.match(appShell, /dark:bg-zinc-950\/92/);

  const tailwindCfg = await readFile("tailwind.config.ts", "utf8");
  assert.match(tailwindCfg, /88:\s*"0\.88"/);
  assert.match(tailwindCfg, /92:\s*"0\.92"/);

  const transcript = await readFile("src/app/watch/TranscriptPanel.tsx", "utf8");
  assert.match(transcript, /frozenStartSec/);

  const watchClient = await readFile("src/app/watch/WatchClient.tsx", "utf8");
  assert.match(watchClient, /\/api\/watch\/progress/);

  const wave = await readFile("src/app/components/AudioWaterWave.tsx", "utf8");
  assert.match(wave, /prefers-reduced-motion: reduce/);
  assert.match(wave, /visibilitychange/);
  assert.match(wave, /addEventListener\?\.\("change"/);
  assert.match(wave, /const COLS = 78/);
});
