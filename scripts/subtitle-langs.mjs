// Build the --sub-langs preference list for yt-dlp.
//
// Both document-tool and transcript-tool previously hardcoded "en.*,en,en-orig".
// YouTube auto-translates automatic captions into ~157 languages, so that string
// "works" on a French video — it just returns a machine translation of a machine
// transcription. Preferring the video's own language first gives the original
// captions, and only falls back to English when the language is unknown.

const ENGLISH_FALLBACK = ["en.*", "en", "en-orig"];

/**
 * Normalise a yt-dlp `language` value ("fr-FR", "en", "pt-BR") to its base tag.
 * Returns null for anything that is not a usable language code.
 */
export function baseLanguage(language) {
  if (typeof language !== "string") return null;
  const base = language.trim().toLowerCase().split(/[-_]/)[0];
  return /^[a-z]{2,3}$/.test(base) ? base : null;
}

/**
 * The `--sub-langs` value to pass to yt-dlp.
 *
 * - `YCA_SUB_LANGS` wins outright, so an operator can force a specific list.
 * - Otherwise the video's own language leads, then English as a fallback.
 * - With no language known, behaviour is unchanged from before this existed.
 */
export function subtitleLangs({ language = null, env = {} } = {}) {
  const override = typeof env.YCA_SUB_LANGS === "string" ? env.YCA_SUB_LANGS.trim() : "";
  if (override) return override;

  const base = baseLanguage(language);
  if (!base || base === "en") return ENGLISH_FALLBACK.join(",");

  // Deliberately NO English fallback once the language is known. Two reasons,
  // both observed on a real fr-FR video:
  //   1. English here is an auto-TRANSLATION of an auto-transcription. The
  //      original-language captions are strictly better, so a fallback that can
  //      only ever be worse is not worth having.
  //   2. Every extra language is another request. Asking for six variants got
  //      the French captions and then died on "HTTP Error 429: Too Many
  //      Requests" for the English ones — failing a build whose captions had
  //      already downloaded successfully.
  return [`${base}.*`, base, `${base}-orig`].join(",");
}

/**
 * Rank a downloaded caption file's language against the preferred base language.
 * Lower sorts first. Used to pick which caption file to actually read when
 * yt-dlp has written several.
 */
export function captionLangRank(lang, preferredBase = "en") {
  const l = String(lang || "").toLowerCase();
  const p = String(preferredBase || "en").toLowerCase();
  if (l === p) return 0;
  if (l.startsWith(p) && !l.includes("orig")) return 1;
  if (l.startsWith(p)) return 2;
  if (l === "en") return 3;
  if (l.startsWith("en")) return 4;
  return 5;
}
