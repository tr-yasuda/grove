export type BundleLocale = {
  language: string;
  script: string;
  region: string;
  variants: string[];
};

export function parseBundleLocale(suffix: string): BundleLocale | undefined {
  const [language, ...remaining] = suffix.split("_");
  if (language && !/^[a-z]{2,8}$/.test(language)) return;
  const script = /^[A-Z][a-z]{3}$/.test(remaining[0] ?? "")
    ? (remaining.shift() ?? "")
    : "";
  const region = remaining.shift() ?? "";
  if (region && !/^(?:[A-Z]{2}|[0-9]{3})$/.test(region)) return;
  if (remaining.some((variant) => !/^[A-Za-z0-9-]+$/.test(variant))) return;
  if (!region && !remaining.length && suffix.endsWith("_")) return;
  if (!language && !region && !remaining.length) return;
  return { language, script, region, variants: remaining };
}

const legacyLanguages = new Map([
  ["he", "iw"],
  ["id", "in"],
  ["yi", "ji"],
]);
const modernLanguages = new Map(
  [...legacyLanguages].map(([modern, legacy]) => [legacy, modern]),
);
const chineseRegions = new Map([
  ["CN", "Hans"],
  ["SG", "Hans"],
  ["HK", "Hant"],
  ["MO", "Hant"],
  ["TW", "Hant"],
]);
const chineseScripts = new Map([
  ["Hans", "CN"],
  ["Hant", "TW"],
]);

function standardCandidates({
  language,
  script,
  region,
  variants,
}: BundleLocale) {
  const suffixes: string[] = [];
  const addRegion = (prefix: string, country: string) => {
    for (let count = variants.length; count > 0; count--)
      suffixes.push(
        `${prefix}_${country}_${variants.slice(0, count).join("_")}`,
      );
    if (country) suffixes.push(`${prefix}_${country}`);
  };
  if (script) {
    const scripted = `${language}_${script}`;
    addRegion(scripted, region);
    // toBundleName uses the base filename when only the script remains.
    suffixes.push(language ? scripted : "");
  }
  const legacyRegion =
    language === "zh" ? chineseScripts.get(script) : undefined;
  addRegion(language, region || legacyRegion || "");
  if (language) suffixes.push(language);
  return suffixes;
}

// Aliases in the same group are alternative filenames for one locale. JDK 21
// uses the legacy spelling only when the modern file for that locale is absent.
export function localeCandidates(locale: BundleLocale): string[][] {
  const { region } = locale;
  let { language, script, variants } = locale;
  language = modernLanguages.get(language) ?? language;
  if (language === "zh" && !script) script = chineseRegions.get(region) ?? "";
  if (language === "no" && region === "NO" && variants.join("_") === "NY") {
    language = "nn";
    variants = [];
  }
  const suffixes = standardCandidates({ language, script, region, variants });
  if (language === "nn") suffixes.push("no_NO_NY", "no_NO", "no");
  if (language === "no" || language === "nb") {
    const synonym = language === "no" ? "nb" : "no";
    return [
      ...suffixes.flatMap((suffix) => [
        [suffix],
        [synonym + suffix.slice(language.length)],
      ]),
      [""],
    ];
  }
  const legacy = legacyLanguages.get(language);
  return [
    ...suffixes.map((suffix) =>
      legacy ? [suffix, legacy + suffix.slice(language.length)] : [suffix],
    ),
    [""],
  ];
}
