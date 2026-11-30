// Timestamp: 2026-11-30 21:26
import { readFile } from "node:fs/promises";
import test from "node:test";
import assert from "node:assert/strict";
import {
  inferAudioExtension,
  inferAudioMimeType,
  isSupportedAudioFile,
  mergeTranscriptWindowCues,
  parseDashScopeAsrTranscriptJson,
  parseSubtitleText,
  sanitizeTranscriptCues
} from "../src/lib/import/audio-parser.ts";

test("audio-subtitles infers audio MIME types and extensions cleanly", () => {
  assert.equal(inferAudioExtension("unidad-01.mp3"), ".mp3");
  assert.equal(inferAudioExtension("pista-02.M4A"), ".m4a");
  assert.equal(inferAudioExtension("clip.wav"), ".wav");
  assert.equal(inferAudioMimeType("pista.m4a", "audio/x-m4a"), "audio/mp4");
  assert.equal(inferAudioMimeType("pista.mp3", ""), "audio/mpeg");
  assert.equal(isSupportedAudioFile("aula-01.mp3"), true);
  assert.equal(isSupportedAudioFile("book.pdf", "application/pdf"), false);
});

test("parseSubtitleText parses SRT, VTT, LRC, and plain text transcripts accurately", () => {
  const srt = [
    "1",
    "00:00:01,000 --> 00:00:04,500",
    "Hola, ¿cómo te llamas?",
    "你好，你叫什么名字？",
    "",
    "2",
    "00:00:05,000 --> 00:00:08,200",
    "Me llamo Lucía.",
    "我叫露西娅。"
  ].join("\n");

  const srtCues = parseSubtitleText(srt);
  assert.equal(srtCues.length, 2);
  assert.equal(srtCues[0].start, 1);
  assert.equal(srtCues[0].text, "Hola, ¿cómo te llamas?");
  assert.equal(srtCues[0].zh, "你好，你叫什么名字？");
  assert.equal(srtCues[1].start, 5);
  assert.equal(srtCues[1].zh, "我叫露西娅。");

  const lrc = "[00:02.50]Buenos días.\n[00:06.00]¿Qué tal estás?";
  const lrcCues = parseSubtitleText(lrc);
  assert.equal(lrcCues.length, 2);
  assert.equal(lrcCues[0].start, 2.5);
  assert.equal(lrcCues[1].start, 6);

  const plain = "Vivo en Madrid.\nTrabajo en una oficina cerca del centro.";
  const plainCues = parseSubtitleText(plain, 20);
  assert.equal(plainCues.length, 2);
  assert.equal(plainCues[0].start, 0);
  assert.ok(plainCues[1].start > 0 && plainCues[1].start < 20);
});

test("mergeTranscriptWindowCues replaces target window without duplicating neighboring cues", () => {
  const existing = sanitizeTranscriptCues([
    { start: 2, dur: 4, text: "Primera frase.", zh: "第一句。" },
    { start: 32, dur: 4, text: "Segunda frase.", zh: "第二句。" }
  ]);
  const incoming = sanitizeTranscriptCues([
    { start: 31, dur: 5, text: "Segunda frase corregida.", zh: "修正后的第二句。" },
    { start: 38, dur: 4, text: "Tercera frase.", zh: "第三句。" }
  ]);
  const merged = mergeTranscriptWindowCues(existing, incoming, 30, 60);
  assert.equal(merged.length, 3);
  assert.equal(merged[0].text, "Primera frase.");
  assert.equal(merged[1].text, "Segunda frase corregida.");
  assert.equal(merged[2].text, "Tercera frase.");
});

test("Prisma schema, migration, and shared import routes support audio with dual auth", async () => {
  const schema = await readFile("prisma/schema.prisma", "utf8");
  const migration = await readFile(
    "prisma/migrations/20261130212000_add_audio_import_fields/migration.sql",
    "utf8"
  );
  const presign = await readFile("src/app/api/import/presign/route.ts", "utf8");
  const docRoute = await readFile("src/app/api/import/document/route.ts", "utf8");
  const fileRoute = await readFile("src/app/api/import/[id]/file/route.ts", "utf8");
  const subRoute = await readFile("src/app/api/import/[id]/subtitles/route.ts", "utf8");

  assert.match(schema, /enum ImportKind \{[\s\S]*audio[\s\S]*\}/);
  assert.match(schema, /folder\s+String\?/);
  assert.match(schema, /mimeType\s+String\?/);
  assert.match(schema, /durationSec\s+Int\?/);
  assert.match(schema, /transcript\s+Json\?/);
  assert.match(migration, /ADD VALUE IF NOT EXISTS 'audio'/);
  assert.match(presign, /getAuthedUserId/);
  assert.match(docRoute, /getAuthedUserId/);
  assert.match(fileRoute, /inferAudioMimeType/);
  assert.match(subRoute, /export async function POST/);
  assert.match(subRoute, /export async function PUT/);
  assert.match(subRoute, /updateImportedDocumentTranscript/);
});

test("listening and audio transcription routes request both startSec and endSec intervals", async () => {
  const listeningRoute = await readFile("src/app/api/listening/subtitles/route.ts", "utf8");
  const audioSubLib = await readFile("src/lib/import/audio-subtitles.ts", "utf8");

  assert.match(listeningRoute, /startSec/);
  assert.match(listeningRoute, /endSec/);
  assert.match(listeningRoute, /listening:sub:v6:/);
  assert.match(audioSubLib, /startSec/);
  assert.match(audioSubLib, /endSec/);
});

test("audio AI subtitles bill credits by duration (0.5/min) and import library collapses large albums", async () => {
  const { calculateAudioSubtitleCostMinor } = await import("../src/lib/credits/config.ts");
  assert.equal(calculateAudioSubtitleCostMinor(18), 25);
  assert.equal(calculateAudioSubtitleCostMinor(30), 25);
  assert.equal(calculateAudioSubtitleCostMinor(58), 50);
  assert.equal(calculateAudioSubtitleCostMinor(104), 100);

  const labels = await readFile("src/lib/credits/labels.ts", "utf8");
  const importSubRoute = await readFile("src/app/api/import/[id]/subtitles/route.ts", "utf8");
  const listeningSubRoute = await readFile("src/app/api/listening/subtitles/route.ts", "utf8");
  const libraryPage = await readFile("src/app/import/library/page.tsx", "utf8");
  const albumShelf = await readFile("src/app/import/library/AudioAlbumShelf.tsx", "utf8");

  assert.match(labels, /audio_subtitle:\s*"音频 AI 字幕"/);
  assert.match(importSubRoute, /requireCredits/);
  assert.match(importSubRoute, /spendCredits/);
  assert.match(listeningSubRoute, /requireCredits/);
  assert.match(listeningSubRoute, /spendCredits/);
  assert.match(libraryPage, /AudioAlbumShelf/);
  assert.match(albumShelf, /COLLAPSE_THRESHOLD/);
  assert.match(albumShelf, /aria-expanded/);
});

test("parseDashScopeAsrTranscriptJson extracts millisecond-aligned cues and duration cleanly", () => {
  const sample = {
    properties: { original_duration_in_milliseconds: 14736 },
    transcripts: [
      {
        channel_id: 0,
        sentences: [
          {
            begin_time: 160,
            end_time: 2880,
            text: "El asado es la comida más típica de Argentina."
          },
          {
            begin_time: 3200,
            end_time: 7450,
            text: "Los fines de semana las familias se reúnen."
          }
        ]
      }
    ]
  };
  const parsed = parseDashScopeAsrTranscriptJson(sample);
  assert.equal(parsed.durationSec, 15);
  assert.equal(parsed.cues.length, 2);
  assert.equal(parsed.cues[0].start, 0.16);
  assert.equal(parsed.cues[0].dur, 2.72);
  assert.equal(parsed.cues[0].text, "El asado es la comida más típica de Argentina.");
  assert.equal(parsed.cues[1].start, 3.2);
  assert.equal(parsed.cues[1].dur, 4.25);
});
