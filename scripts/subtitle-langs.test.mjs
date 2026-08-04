// Unit tests for subtitle language preference (pure, env-driven).

import test from "node:test";
import assert from "node:assert/strict";

import { baseLanguage, captionLangRank, subtitleLangs } from "./subtitle-langs.mjs";

test("baseLanguage normalises yt-dlp language tags", () => {
  assert.equal(baseLanguage("fr-FR"), "fr");
  assert.equal(baseLanguage("pt_BR"), "pt");
  assert.equal(baseLanguage("EN"), "en");
  assert.equal(baseLanguage("fil"), "fil");
});

test("baseLanguage rejects junk rather than building a bad --sub-langs", () => {
  assert.equal(baseLanguage(null), null);
  assert.equal(baseLanguage(""), null);
  assert.equal(baseLanguage("  "), null);
  assert.equal(baseLanguage(42), null);
  assert.equal(baseLanguage("a"), null);
  assert.equal(baseLanguage("english!"), null);
});

test("unknown language keeps the previous English-only behaviour", () => {
  assert.equal(subtitleLangs({}), "en.*,en,en-orig");
  assert.equal(subtitleLangs({ language: null }), "en.*,en,en-orig");
});

test("an English video is unchanged", () => {
  assert.equal(subtitleLangs({ language: "en" }), "en.*,en,en-orig");
  assert.equal(subtitleLangs({ language: "en-US" }), "en.*,en,en-orig");
});

test("a known non-English language is requested WITHOUT an English fallback", () => {
  // Two bugs in one assertion. The tools hardcoded English, so a fr-FR video got
  // a machine translation of a machine transcription. And asking for the English
  // variants too cost extra requests that returned HTTP 429, failing a build
  // whose French captions had already downloaded.
  assert.equal(subtitleLangs({ language: "fr-FR" }), "fr.*,fr,fr-orig");
  assert.ok(!subtitleLangs({ language: "fr-FR" }).includes("en"));
});

test("YCA_SUB_LANGS overrides everything", () => {
  assert.equal(
    subtitleLangs({ language: "fr-FR", env: { YCA_SUB_LANGS: "es,es-orig" } }),
    "es,es-orig"
  );
  // whitespace-only is not an override
  assert.equal(subtitleLangs({ language: "fr-FR", env: { YCA_SUB_LANGS: "   " } }), "fr.*,fr,fr-orig");
});

test("caption ranking prefers the video's own language over English", () => {
  const langs = ["en", "fr", "fr-orig", "de", "en-GB"];
  const sorted = [...langs].sort((a, b) => captionLangRank(a, "fr") - captionLangRank(b, "fr"));
  assert.equal(sorted[0], "fr");
  assert.ok(sorted.indexOf("fr-orig") < sorted.indexOf("en"));
  assert.ok(sorted.indexOf("en") < sorted.indexOf("de"));
});

test("caption ranking still works when English is the preference", () => {
  const sorted = ["de", "en-GB", "en"].sort((a, b) => captionLangRank(a, "en") - captionLangRank(b, "en"));
  assert.deepEqual(sorted, ["en", "en-GB", "de"]);
});
