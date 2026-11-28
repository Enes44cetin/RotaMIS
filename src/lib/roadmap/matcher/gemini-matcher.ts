import { GoogleGenAI, Type } from "@google/genai";
import type {
  CatalogResourceCandidate,
  MatchedResourceItem,
  MatcherInput,
  MatcherOutput,
  ResourceMatcher,
} from "./types";

const DEFAULT_GEMINI_MODEL = "gemini-1.5-flash";

export type GeminiClientLike = {
  models: {
    generateContent: (args: any) => Promise<{ text?: string | null }>;
  };
};

export interface GeminiResourceMatcherOptions {
  apiKey?: string;
  client?: GeminiClientLike;
}

export class GeminiResourceMatcher implements ResourceMatcher {
  public get version(): string {
    const model = process.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL;
    return `${model}-v1`;
  }
  private ai: GeminiClientLike | null = null;

  constructor(
    apiKeyOrOptions?: string | GeminiResourceMatcherOptions,
    customClient?: GeminiClientLike
  ) {
    if (typeof apiKeyOrOptions === "object" && apiKeyOrOptions !== null) {
      if (apiKeyOrOptions.client) {
        this.ai = apiKeyOrOptions.client;
      } else if (apiKeyOrOptions.apiKey) {
        this.ai = new GoogleGenAI({ apiKey: apiKeyOrOptions.apiKey }) as unknown as GeminiClientLike;
      }
    } else if (customClient) {
      this.ai = customClient;
    } else {
      const key = apiKeyOrOptions || process.env.GEMINI_API_KEY;
      if (key) {
        this.ai = new GoogleGenAI({ apiKey: key }) as unknown as GeminiClientLike;
      }
    }
  }

  public setAIClient(client: GeminiClientLike | null): void {
    this.ai = client;
  }

  private getAI(): GeminiClientLike {
    if (this.ai) {
      return this.ai;
    }
    const key = process.env.GEMINI_API_KEY;
    if (!key) {
      throw new Error(
        "GEMINI_API_KEY tanımlanmamış. Lütfen .env.local dosyasında GEMINI_API_KEY anahtarını girin."
      );
    }
    this.ai = new GoogleGenAI({ apiKey: key }) as unknown as GeminiClientLike;
    return this.ai;
  }

  public async selectResources(input: MatcherInput): Promise<MatcherOutput> {
    const {
      sprintNumber,
      skillGaps,
      catalogResources,
      usedResourceIds,
      cycleSkillCounts,
      weeklyHours,
      learningStyle,
    } = input;

    // 1. Daha önce kullanılan kaynakları ele
    const availableCatalog = catalogResources.filter(
      (r) => !usedResourceIds.has(r.id)
    );

    // Açığı olup katalogda uygun kullanılmamış kaynağı kalmayan becerileri belirle
    const activeGaps = skillGaps.filter((g) => g.gap > 0);

    // 0. Öğrencinin hiçbir beceri açığı yoksa (tüm sorular 5/5 vb.) doğrudan 0 görev dön (rule-matcher ile uyum)
    if (activeGaps.length === 0) {
      return {
        matcherVersion: this.version,
        items: [],
        focusSkillIds: [],
        exhaustedSkillIds: [],
      };
    }

    const exhaustedSkillIds: string[] = [];
    for (const gap of activeGaps.slice(0, 4)) {
      const hasAnyUnusedForSkill = availableCatalog.some((r) =>
        (r.resource_skills || []).some((rs) => rs.skill_id === gap.skill_id)
      );
      if (!hasAnyUnusedForSkill) {
        exhaustedSkillIds.push(gap.skill_id);
      }
    }

    if (availableCatalog.length === 0) {
      return {
        matcherVersion: this.version,
        items: [],
        focusSkillIds: [],
        exhaustedSkillIds,
      };
    }

    // 2. Sprint için hedef görev sayısı hesapla (Örn: 3 ila 5 görev)
    const targetCount =
      weeklyHours && weeklyHours >= 14
        ? 5
        : weeklyHours && weeklyHours <= 5
          ? 3
          : 4;

    // 3. LLM için sadeleştirilmiş ve pedagojik Prompt Context hazırla
    const prompt = `
Sen uzman bir YBS (Yönetim Bilişim Sistemleri) Eğitim Danışmanı ve Müfredat Mimarı'sın.
Öğrenci Sprint #${sprintNumber} aşamasındadır.

ÖĞRENCİ PROFİLİ:
- Haftalık Çalışma Kapasitesi: ~${weeklyHours || 6} Saat
- Öğrenme Tercihi: ${learningStyle || "Karışık (mixed)"}
- En Yüksek Beceri Açıkları (Öncelikli):
${JSON.stringify(
      skillGaps
        .filter((g) => g.gap > 0)
        .slice(0, 6)
        .map((g) => ({
          skill_id: g.skill_id,
          skill_slug: g.skill_slug,
          name: g.name_tr,
          current_level: g.current_level,
          required_level: g.required_level,
          gap: g.gap,
          importance: g.importance,
        })),
      null,
      2
    )}

BU DÖNGÜDE VERİLEN GÖREV SAYILARI (Döngü içi denge için):
${JSON.stringify(
      Array.from(cycleSkillCounts.entries()).map(([skillId, count]) => ({
        skill_id: skillId,
        prior_tasks_count: count,
      })),
      null,
      2
    )}

KATALOGDAKİ KULLANILABİLİR GÖREVLER (SADECE VE SADECE BU LİSTEDEKİ ID'LERİ KULLAN):
${JSON.stringify(
      availableCatalog.map((c) => ({
        id: c.id,
        title: c.title,
        type: c.resource_type,
        hours: c.estimated_hours,
        difficulty: c.difficulty,
        skills: c.resource_skills,
      })),
      null,
      2
    )}

GÖREVİN VE KURALLAR:
1. Yukarıdaki katalogdan en fazla ${targetCount} adet görev seç.
2. Kolaydan zora doğru pedagojik bir sıra oluştur (ısınma/teoriden uygulamaya doğru).
3. Aynı sprintte tek beceriye en fazla 2 görev vererek dengeli bir dağılım sağla.
4. KESİNLİKLE YENİ GÖREV VEYA ID UYDURMA. Sadece listedeki geçerli 'id' değerlerini kullan.
5. Bu sprintte odaklanılan 1-3 becerinin UUID'sini 'focusSkillIds' dizisinde döndür.
`;

    // 4. Structured JSON Çıktısı iste (30 sn üst sınır — aşılırsa rule-v1 yedek motoruna düşer)
    const ai = this.getAI();
    const modelName = process.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL;

    const response = await ai.models.generateContent({
      model: modelName,
      contents: prompt,
      config: {
        abortSignal: AbortSignal.timeout(30_000),
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            selectedTaskIds: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
              description:
                "Katalogdan seçilen görev UUID'leri (pedagojik sırayla)",
            },
            focusSkillIds: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
              description: "Bu sprintte odaklanılan 1-3 becerinin UUID'si",
            },
            pedagogicalReasoning: {
              type: Type.STRING,
              description:
                "Neden bu görevlerin seçildiğine dair kısa pedagojik gerekçe",
            },
          },
          required: ["selectedTaskIds", "focusSkillIds"],
        },
      },
    });

    const parsed = JSON.parse(response.text || "{}");
    const candidateMap = new Map(availableCatalog.map((c) => [c.id, c]));
    const validIds = new Set(availableCatalog.map((c) => c.id));

    // Doğrulama: Model halüsinasyon görüp listede olmayan id üretirse filtrele,
    // tekrarları önle ve tek beceriye en fazla 2 görev sınırını kod düzeyinde uygula.
    const seenIds = new Set<string>();
    const sprintSkillCount = new Map<string, number>();
    const validCandidates: Array<{
      resourceId: string;
      skillId: string | null;
      reasonCode: string;
      difficulty: number;
      effectiveLevel: number;
      sortOrder: number;
    }> = [];

    for (const rawId of parsed.selectedTaskIds || []) {
      const id = typeof rawId === "string" ? rawId.trim() : "";
      if (validIds.has(id) && !seenIds.has(id)) {
        const resource = candidateMap.get(id);
        if (!resource) continue;

        let matchedSkillId: string | null = null;
        const resSkills = resource.resource_skills || [];
        const matchingGap = resSkills.find((rs) =>
          activeGaps.some((g) => g.skill_id === rs.skill_id)
        );

        if (matchingGap) {
          matchedSkillId = matchingGap.skill_id;
        } else if (resSkills.length > 0) {
          matchedSkillId = resSkills[0].skill_id;
        }

        // Kural: Tek bir beceriye aynı sprintte en fazla 2 görev verilebilir
        if (matchedSkillId) {
          const currentCount = sprintSkillCount.get(matchedSkillId) || 0;
          if (currentCount >= 2) {
            continue;
          }
        }

        seenIds.add(id);
        if (matchedSkillId) {
          sprintSkillCount.set(
            matchedSkillId,
            (sprintSkillCount.get(matchedSkillId) || 0) + 1
          );
        }

        const minLevel = matchingGap ? matchingGap.min_level : 1;
        validCandidates.push({
          resourceId: id,
          skillId: matchedSkillId,
          reasonCode: "gemini_pedagogical_match",
          difficulty: resource.difficulty || 1,
          effectiveLevel: minLevel,
          sortOrder: resource.sort_order || 0,
        });

        if (validCandidates.length >= targetCount) break;
      }
    }

    // Pedagojik sıralama: Kolaydan zora doğru (difficulty -> min_level -> sort_order)
    validCandidates.sort((a, b) => {
      if (a.difficulty !== b.difficulty) return a.difficulty - b.difficulty;
      if (a.effectiveLevel !== b.effectiveLevel) return a.effectiveLevel - b.effectiveLevel;
      return a.sortOrder - b.sortOrder;
    });

    const items: MatchedResourceItem[] = validCandidates
      .slice(0, 6)
      .map(({ resourceId, skillId, reasonCode }) => ({
        resourceId,
        skillId,
        reasonCode,
      }));

    // Odak becerileri: Yalnızca seçilen görevlerin bağlı olduğu becerilerden türet (kural motoruyla tam uyum)
    const focusSkillIds = Array.from(
      new Set(
        items
          .map((item) => item.skillId)
          .filter((id): id is string => Boolean(id))
      )
    ).slice(0, 4);

    return {
      matcherVersion: this.version,
      items,
      focusSkillIds,
      exhaustedSkillIds,
    };
  }
}

export const geminiMatcher = new GeminiResourceMatcher();

