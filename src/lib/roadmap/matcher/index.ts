import { ruleMatcher, filterEligibleCatalogForGaps } from "./rule-matcher.ts";
import { geminiMatcher, GeminiResourceMatcher } from "./gemini-matcher.ts";
import type { MatcherInput, MatcherOutput, ResourceMatcher } from "./types.ts";

/**
 * Eşleştirme stratejileri kaydı (Strategy Pattern).
 * ROTAMIS_MATCHER_MODE='gemini' veya 'ai' yapıldığında GeminiResourceMatcher çalışır.
 * Herhangi bir AI zaman aşımı, kota sorunu veya hatasında sistem kesintisiz olarak `ruleMatcher`'a düşer.
 */
const registeredMatchers: Record<string, ResourceMatcher> = {
  rule: ruleMatcher,
  gemini: geminiMatcher,
  ai: geminiMatcher,
};

export interface MatchResourcesOptions {
  matcher?: ResourceMatcher;
  fallbackMatcher?: ResourceMatcher;
}

export function setRegisteredMatcher(
  key: string,
  matcher: ResourceMatcher
): () => void {
  const previous = registeredMatchers[key];
  registeredMatchers[key] = matcher;
  return () => {
    if (previous) {
      registeredMatchers[key] = previous;
    } else {
      delete registeredMatchers[key];
    }
  };
}

/**
 * Hata durumunda hiçbir hassas bilgiyi (API key, URL, ham veri) sızdırmadan
 * yalnızca genel hata kodunu veya türünü döndüren güvenlik yardımcısı.
 */
function getSafeErrorCode(err: unknown): string {
  if (err && typeof err === "object") {
    const status = (err as { status?: number | string }).status;
    const code = (err as { code?: string }).code;
    const name = (err as { name?: string }).name;

    if (status) return `HTTP_${status}`;
    if (code) return String(code);
    if (name && name !== "Error") return String(name);
  }
  return "AI_PROVIDER_ERROR";
}

/**
 * Tek bir beceriye aynı sprintte en fazla 2 görev verilebildiği için,
 * aktif beceri açıkları (gap > 0) ve kullanılabilir katalog kaynakları üzerinden
 * bu sprintte kurallara uygun olarak seçilebilecek maksimum görev tavanını hesaplar.
 */
export function computeMaxPossibleTasksUnderSkillCap(input: MatcherInput): number {
  const eligibleCatalog = filterEligibleCatalogForGaps(
    input.catalogResources,
    input.skillGaps,
    input.usedResourceIds
  );

  if (eligibleCatalog.length === 0) return 0;

  const activeGapIds = new Set(
    input.skillGaps.filter((g) => g.gap > 0).map((g) => g.skill_id)
  );

  const skillResourceCounts = new Map<string, number>();
  let unlinkedCount = 0;

  for (const res of eligibleCatalog) {
    const links = res.resource_skills || [];
    const matchingLink = links.find((rs) => activeGapIds.has(rs.skill_id));
    const chosenSkillId = matchingLink
      ? matchingLink.skill_id
      : links.length > 0
        ? links[0].skill_id
        : null;

    if (chosenSkillId) {
      skillResourceCounts.set(
        chosenSkillId,
        (skillResourceCounts.get(chosenSkillId) || 0) + 1
      );
    } else {
      unlinkedCount++;
    }
  }

  let maxUnderCap = unlinkedCount;
  for (const count of skillResourceCounts.values()) {
    maxUnderCap += Math.min(2, count);
  }

  return Math.min(eligibleCatalog.length, maxUnderCap);
}

/**
 * AI motorunun döndürdüğü görev sayısının pedagojik olarak yeterli olup olmadığını
 * belirler (katalogda ve beceri başına 2 görev sınırında yeterli kaynak varsa en az 3 görev beklenir).
 */
function computeMinimumRequiredTasks(input: MatcherInput): number {
  const maxLegalTasks = computeMaxPossibleTasksUnderSkillCap(input);

  const targetCount = !input.weeklyHours
    ? 4
    : input.weeklyHours <= 5
      ? 3
      : input.weeklyHours >= 14
        ? 5
        : 4;

  return Math.min(3, targetCount, maxLegalTasks);
}

export async function matchResourcesForNextSprint(
  input: MatcherInput,
  options?: MatchResourcesOptions
): Promise<MatcherOutput> {
  const mode = process.env.ROTAMIS_MATCHER_MODE || "rule";
  const activeMatcher = options?.matcher || registeredMatchers[mode] || ruleMatcher;
  const fallback = options?.fallbackMatcher || ruleMatcher;

  console.log(
    `[RoadmapMatcher:START] Sprint #${input.sprintNumber} için eşleştirme başlatıldı. Hedef motor: ${activeMatcher.version}`
  );

  try {
    const result = await activeMatcher.selectResources(input);

    // Kural tabanlı motor doğrudan sonucunu döndürür
    if (activeMatcher === fallback || activeMatcher.version === "rule-v1") {
      console.log(
        `[RoadmapMatcher:SUCCESS] ${result.matcherVersion} başarıyla tamamlandı (${result.items.length} görev seçildi).`
      );
      return result;
    }

    const unusedCatalogCount = input.catalogResources.filter(
      (r) => !input.usedResourceIds.has(r.id)
    ).length;

    // Katalog tamamen tükenmişse doğrudan sonucu dön (yanlış fallback logunu önle)
    if (unusedCatalogCount === 0) {
      console.log(
        `[RoadmapMatcher:EXHAUSTED] ${activeMatcher.version} için kullanılabilir katalog kaynağı kalmadı (0 görev).`
      );
      return result;
    }

    // AI motoru için minimum görev kontrolü: 1-2 görevle eksik sprint oluşturulamaz
    const minRequired = computeMinimumRequiredTasks(input);

    if (result.items.length >= minRequired && result.items.length > 0) {
      console.log(
        `[RoadmapMatcher:SUCCESS] ${result.matcherVersion} başarıyla tamamlandı (${result.items.length} görev seçildi).`
      );
      return result;
    }

    if (result.items.length === 0) {
      console.warn(
        `[RoadmapMatcher:FALLBACK] ${activeMatcher.version} 0 görev döndürdü. 'rule-v1' motoruna güvenli geçiş yapılıyor.`
      );
    } else {
      console.warn(
        `[RoadmapMatcher:FALLBACK] ${activeMatcher.version} yetersiz görev döndürdü (${result.items.length}/${minRequired}). 'rule-v1' motoruna güvenli geçiş yapılıyor.`
      );
    }

    return await fallback.selectResources(input);
  } catch (err: unknown) {
    const safeCode = getSafeErrorCode(err);
    console.error(
      `[RoadmapMatcher:FALLBACK] ${activeMatcher.version} hatası (${safeCode}). 'rule-v1' motoruna güvenli geçiş yapılıyor.`
    );
    return await fallback.selectResources(input);
  }
}

export * from "./types.ts";
export { GeminiResourceMatcher, geminiMatcher };
export type { GeminiClientLike, GeminiResourceMatcherOptions } from "./gemini-matcher.ts";
