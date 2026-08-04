// Unit tests for classification profile detection and category ordering.
//
// These use synthetic comments rather than the output/ fixtures, so they keep
// passing when fixtures are regenerated.

import test from "node:test";
import assert from "node:assert/strict";

import { categorizeComments } from "./youtube-comments-tool.mjs";

function classify(title, texts) {
  const comments = texts.map((t, i) =>
    typeof t === "string"
      ? { id: `c${i}`, text: t, isCreator: false }
      : { id: `c${i}`, isCreator: false, ...t }
  );
  return categorizeComments({ video: { title }, comments });
}

const FR_TITLE = "Immigrer au Canada/ Québec avec une famille";

function categoryOf(title, text) {
  return classify(title, [text]).comments[0].evaluation.category;
}

test("a French immigration corpus selects the quebec-immigration profile", () => {
  const out = classify(FR_TITLE, [
    "Merci pour cette vidéo, on prépare notre PVT",
    "Comment ça marche pour la garderie et l'école ?",
  ]);
  assert.equal(out.classification.profile, "quebec-immigration");
});

test("the French profile cannot win an English land-clearing video", () => {
  // Regression guard for the bug this profile exists to fix, in reverse: adding a
  // domain profile must not let it capture unrelated videos.
  const out = classify("Clearing the homesite with a dozer", [
    "That excavator made short work of the brush and trails",
    "Are you going to grade the homesite before the build?",
  ]);
  assert.equal(out.classification.profile, "homestead-build");
});

test("an English video about Canada no longer falls to a French profile", () => {
  const out = classify("We moved back home to Canada", [
    "Great house build, love the plans for the cottage",
  ]);
  assert.notEqual(out.classification.profile, "quebec-immigration");
});

test("Montreal-vs-Quebec nuance is detected", () => {
  assert.equal(
    categoryOf(FR_TITLE, "Tu décris une réalité surtout Montrealaise, les regions sont differentes"),
    "Montreal is not all of Quebec"
  );
  assert.equal(
    categoryOf(FR_TITLE, "Faut spécifier que tu parles de Montréal, très différent du reste du Québec"),
    "Montreal is not all of Quebec"
  );
});

test("nuance outranks praise when a comment carries both", () => {
  // "Bonjour, très belle vidéo 😊 Le seul point que je voudrais nuancer..." is a
  // correction, not a compliment. Only category ORDER gets this right.
  assert.equal(
    categoryOf(FR_TITLE, "Bonjour, très belle vidéo 😊 le seul point que je voudrais nuancer c'est le pédiatre"),
    "Montreal is not all of Quebec"
  );
});

test("racism outranks the other themes a comment also mentions", () => {
  // The real comment mentions blizzards and would otherwise be filed as weather.
  assert.equal(
    categoryOf(FR_TITLE, "le Québec est le pire de blizzard province au canada, j'ai vécu le pire Racisme"),
    "Racism or discrimination"
  );
});

test("accented terms match without a leading word boundary", () => {
  // \b is ASCII-only in JS, so /\bécole\b/ never matches " école ". If these
  // patterns regain a \b prefix, this test fails.
  assert.equal(
    categoryOf(FR_TITLE, "pour les autobus jaunes l'enfant doit habiter à 2km de son école"),
    "School, daycare, or child rules"
  );
  assert.equal(
    categoryOf(FR_TITLE, "il n'est pas possible d'avoir un pédiatre facilement"),
    "Healthcare access"
  );
});

test("unaccented spellings match too", () => {
  assert.equal(categoryOf(FR_TITLE, "impossible de trouver un pediatre"), "Healthcare access");
  assert.equal(categoryOf(FR_TITLE, "les regions sont differentes"), "Montreal is not all of Quebec");
});

test("cost-of-living reactions are captured", () => {
  assert.equal(
    categoryOf(FR_TITLE, "aujourd'hui c'est la vie d'esclave, du lait à 8$"),
    "Cost of living or disillusionment"
  );
});

test("arrival testimony is captured", () => {
  assert.equal(
    categoryOf(FR_TITLE, "SUIS ARRIVÉ EN 1996 A 46 ANS CELA FAIT 30 ANS"),
    "Arrival or lived-experience testimony"
  );
});

test("integration difficulty is captured", () => {
  assert.equal(
    categoryOf(FR_TITLE, "très difficile d'établir un contact suivi avec des québécois"),
    "Social integration or making friends"
  );
});

test("emoji-only and bare greetings are reactions, not general comments", () => {
  assert.equal(categoryOf(FR_TITLE, "❤❤❤❤❤"), "Greeting or reaction only");
  assert.equal(categoryOf(FR_TITLE, "Coucou Daphnée"), "Greeting or reaction only");
  assert.equal(categoryOf(FR_TITLE, "Avec plaisir 🙂"), "Greeting or reaction only");
});

test("praise is still praise", () => {
  assert.equal(categoryOf(FR_TITLE, "Merci beaucoup pour cette vidéo!"), "Praise or thanks");
  assert.equal(categoryOf(FR_TITLE, "Bravo, belle présentation"), "Praise or thanks");
  assert.equal(categoryOf(FR_TITLE, "Vidéo très intéressante !"), "Praise or thanks");
});

test("creator comments are still classified before any profile pattern", () => {
  const out = classify(FR_TITLE, [{ text: "merci pour ton commentaire", isCreator: true }]);
  assert.equal(out.comments[0].evaluation.category, "Creator reply");
});
