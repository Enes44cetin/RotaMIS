import test from "node:test";
import assert from "node:assert/strict";
import {
  GeminiResourceMatcher,
  type GeminiClientLike,
} from "../src/lib/roadmap/matcher/gemini-matcher.ts";
import {
  matchResourcesForNextSprint,
  setRegisteredMatcher,
} from "../src/lib/roadmap/matcher/index.ts";
import { ruleMatcher } from "../src/lib/roadmap/matcher/rule-matcher.ts";
import type {
  CatalogResourceCandidate,
  MatcherInput,
  MatcherSkillGap,
  ResourceMatcher,
} from "../src/lib/roadmap/matcher/types.ts";

/**
 * Testler için deterministik mock Gemini istemcisi oluşturucu.
 * Ağ çağrısı veya harici API anahtarı gerektirmez.
 */
function createMockClient(
  responseOrError: unknown,
  onGenerate?: (callCount: number) => void
): GeminiClientLike {
  let calls = 0;
  return {
    models: {
      generateContent: async () => {
        calls++;
        if (onGenerate) onGenerate(calls);

        if (responseOrError instanceof Error) {
          throw responseOrError;
        }
        if (
          responseOrError &&
          typeof responseOrError === "object" &&
          "throws" in responseOrError
        ) {
          throw (responseOrError as { throws: unknown }).throws;
        }

        return {
          text: JSON.stringify(responseOrError),
        };
      },
    },
  };
}

/**
 * Fallback mekanizmasının kural motorunu (rule-v1) gerçekten çağırıp çalıştırmadığını
 * doğrulamak için izleme (spy) sarmalayıcısı.
 */
function createSpyRuleMatcher(
  onCalled?: () => void
): { matcher: ResourceMatcher; getCalls: () => number } {
  let callCount = 0;
  const matcher: ResourceMatcher = {
    version: ruleMatcher.version,
    selectResources: async (input: MatcherInput) => {
      callCount++;
      if (onCalled) onCalled();
      return ruleMatcher.selectResources(input);
    },
  };
  return {
    matcher,
    getCalls: () => callCount,
  };
}

// ---------------------------------------------------------------------------
// Standart Test Kataloğu ve Veri Kümeleri
// ---------------------------------------------------------------------------

const MOCK_CATALOG: CatalogResourceCandidate[] = [
  {
    id: "sql-t1",
    title: "SQL — Temel Sorgulama",
    resource_type: "practice",
    estimated_hours: 3,
    difficulty: 1,
    sort_order: 1,
    resource_skills: [{ skill_id: "s-sql", min_level: 1, target_level: 2 }],
  },
  {
    id: "sql-t2",
    title: "SQL — JOIN ve Gruplama",
    resource_type: "practice",
    estimated_hours: 4,
    difficulty: 2,
    sort_order: 2,
    resource_skills: [{ skill_id: "s-sql", min_level: 2, target_level: 4 }],
  },
  {
    id: "sql-t3",
    title: "SQL — İleri İndeksleme ve Optimizasyon",
    resource_type: "project",
    estimated_hours: 5,
    difficulty: 3,
    sort_order: 3,
    resource_skills: [{ skill_id: "s-sql", min_level: 4, target_level: 5 }],
  },
  {
    id: "git-t1",
    title: "Git — Temel Sürüm Kontrolü",
    resource_type: "practice",
    estimated_hours: 3,
    difficulty: 1,
    sort_order: 4,
    resource_skills: [{ skill_id: "s-git", min_level: 1, target_level: 2 }],
  },
  {
    id: "git-t2",
    title: "Git — Dallanma ve PR Akışları",
    resource_type: "practice",
    estimated_hours: 4,
    difficulty: 2,
    sort_order: 5,
    resource_skills: [{ skill_id: "s-git", min_level: 2, target_level: 3 }],
  },
  {
    id: "erp-t1",
    title: "ERP — Kurumsal Süreçlere Giriş",
    resource_type: "course",
    estimated_hours: 4,
    difficulty: 1,
    sort_order: 6,
    resource_skills: [{ skill_id: "s-erp", min_level: 1, target_level: 2 }],
  },
];

const STANDARD_GAPS: MatcherSkillGap[] = [
  {
    skill_id: "s-sql",
    skill_slug: "sql",
    name_tr: "SQL",
    current_level: 1,
    required_level: 4,
    importance: 3,
    gap: 3,
  },
  {
    skill_id: "s-git",
    skill_slug: "git",
    name_tr: "Git",
    current_level: 1,
    required_level: 3,
    importance: 2,
    gap: 2,
  },
  {
    skill_id: "s-erp",
    skill_slug: "erp",
    name_tr: "ERP Sistemleri",
    current_level: 1,
    required_level: 2,
    importance: 2,
    gap: 1,
  },
];

function buildStandardInput(overrides: Partial<MatcherInput> = {}): MatcherInput {
  return {
    sprintNumber: 2,
    skillGaps: STANDARD_GAPS,
    catalogResources: MOCK_CATALOG,
    usedResourceIds: new Set<string>(),
    cycleSkillCounts: new Map<string, number>(),
    weeklyHours: 6,
    learningStyle: "mixed",
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// 12 Senaryo Testleri
// ---------------------------------------------------------------------------

test("1. Gemini geçerli katalog ID'leri döndürdüğünde görevler kabul edilmeli", async () => {
  const client = createMockClient({
    selectedTaskIds: ["sql-t1", "git-t1", "erp-t1"],
    focusSkillIds: ["s-sql", "s-git", "s-erp"],
    pedagogicalReasoning: "Temel yetkinlik başlangıç paketi",
  });
  const matcher = new GeminiResourceMatcher({ client });
  const input = buildStandardInput();

  const result = await matcher.selectResources(input);

  assert.equal(result.items.length, 3);
  const ids = result.items.map((i) => i.resourceId);
  assert.deepEqual(ids.sort(), ["erp-t1", "git-t1", "sql-t1"]);
  assert.ok(result.matcherVersion.includes("v1"));

  for (const item of result.items) {
    assert.equal(item.reasonCode, "gemini_pedagogical_match");
    assert.ok(item.skillId !== null);
  }
});

test("2. Katalogda olmayan sahte görev ID'leri (halüsinasyon) elenmeli", async () => {
  const client = createMockClient({
    selectedTaskIds: [
      "fake-uuid-9999",
      "sql-t1",
      "non-existent-task-id",
      "git-t1",
      "hallucinated-xyz",
    ],
    focusSkillIds: ["s-sql", "s-git"],
    pedagogicalReasoning: "Halüsinasyon içeren yanıt",
  });
  const matcher = new GeminiResourceMatcher({ client });
  const input = buildStandardInput();

  const result = await matcher.selectResources(input);

  const ids = result.items.map((i) => i.resourceId);
  assert.deepEqual(ids.sort(), ["git-t1", "sql-t1"]);
  assert.ok(!ids.includes("fake-uuid-9999"));
  assert.ok(!ids.includes("non-existent-task-id"));
  assert.ok(!ids.includes("hallucinated-xyz"));
});

test("3. Tekrarlanan görev ID'leri elenmeli (deduplication)", async () => {
  const client = createMockClient({
    selectedTaskIds: ["sql-t1", "sql-t1", "sql-t1", "git-t1", "git-t1"],
    focusSkillIds: ["s-sql", "s-git"],
    pedagogicalReasoning: "Tekrarlı ID listesi",
  });
  const matcher = new GeminiResourceMatcher({ client });
  const input = buildStandardInput();

  const result = await matcher.selectResources(input);

  const ids = result.items.map((i) => i.resourceId);
  assert.equal(ids.length, 2);
  assert.deepEqual(ids.sort(), ["git-t1", "sql-t1"]);
});

test("4. Aynı beceriye üçüncü görev verilmesi engellenmeli (tek beceriye max 2 görev kuralı)", async () => {
  const client = createMockClient({
    selectedTaskIds: ["sql-t1", "sql-t2", "sql-t3", "git-t1"],
    focusSkillIds: ["s-sql", "s-git"],
    pedagogicalReasoning: "SQL ağırlıklı öneri",
  });
  const matcher = new GeminiResourceMatcher({ client });
  const input = buildStandardInput();

  const result = await matcher.selectResources(input);

  const ids = result.items.map((i) => i.resourceId);
  // sql-t1 ve sql-t2 kabul edilir, sql-t3 (3. görev) reddedilir, git-t1 kabul edilir
  assert.equal(ids.length, 3);
  assert.ok(ids.includes("sql-t1"));
  assert.ok(ids.includes("sql-t2"));
  assert.ok(ids.includes("git-t1"));
  assert.ok(!ids.includes("sql-t3"), "sql-t3 3. sql görevi olduğu için elenmelidir");

  const sqlTasks = result.items.filter((i) => i.skillId === "s-sql");
  assert.equal(sqlTasks.length, 2, "Tek beceriye en fazla 2 görev atanabilir");
});

test("5. focusSkillIds yalnızca seçilen görevlerin becerilerinden oluşmalı", async () => {
  const client = createMockClient({
    selectedTaskIds: ["sql-t1", "sql-t2"],
    // Model alakasız veya seçilmemiş becerileri focusSkillIds'e eklemiş olsa bile:
    focusSkillIds: ["s-sql", "s-git", "s-erp", "s-unrelated-hallucination"],
    pedagogicalReasoning: "Sadece SQL seçildi ama model fazla beceri yazdı",
  });
  const matcher = new GeminiResourceMatcher({ client });
  const input = buildStandardInput();

  const result = await matcher.selectResources(input);

  assert.deepEqual(
    result.focusSkillIds,
    ["s-sql"],
    "focusSkillIds yalnızca seçilen görevlerin bağlı olduğu becerileri içermelidir"
  );
  assert.ok(!result.focusSkillIds.includes("s-git"));
  assert.ok(!result.focusSkillIds.includes("s-erp"));
  assert.ok(!result.focusSkillIds.includes("s-unrelated-hallucination"));
});

test("6. Görevler pedagojik sıraya göre sıralanmalı (difficulty -> min_level -> sort_order)", async () => {
  // Karışık zorluk ve seviyelerde özel bir katalog
  const sortingCatalog: CatalogResourceCandidate[] = [
    {
      id: "hard-t3",
      title: "İleri Seviye Görev",
      resource_type: "project",
      estimated_hours: 5,
      difficulty: 3,
      sort_order: 3,
      resource_skills: [{ skill_id: "s-sql", min_level: 4, target_level: 5 }],
    },
    {
      id: "med-t2",
      title: "Orta Seviye Görev",
      resource_type: "practice",
      estimated_hours: 4,
      difficulty: 2,
      sort_order: 2,
      resource_skills: [{ skill_id: "s-sql", min_level: 2, target_level: 4 }],
    },
    {
      id: "easy-t1-order2",
      title: "Temel Görev B",
      resource_type: "practice",
      estimated_hours: 3,
      difficulty: 1,
      sort_order: 5,
      resource_skills: [{ skill_id: "s-git", min_level: 1, target_level: 2 }],
    },
    {
      id: "easy-t1-order1",
      title: "Temel Görev A",
      resource_type: "practice",
      estimated_hours: 3,
      difficulty: 1,
      sort_order: 1,
      resource_skills: [{ skill_id: "s-erp", min_level: 1, target_level: 2 }],
    },
  ];

  // Model bu görevleri tersten (en zordan en kolaya) döndürsün
  const client = createMockClient({
    selectedTaskIds: ["hard-t3", "med-t2", "easy-t1-order2", "easy-t1-order1"],
    focusSkillIds: ["s-sql", "s-git", "s-erp"],
  });
  const matcher = new GeminiResourceMatcher({ client });
  const input = buildStandardInput({
    catalogResources: sortingCatalog,
    weeklyHours: 10,
  });

  const result = await matcher.selectResources(input);
  const orderedIds = result.items.map((i) => i.resourceId);

  // Beklenen sıra:
  // 1) easy-t1-order1 (diff 1, min_level 1, sort_order 1)
  // 2) easy-t1-order2 (diff 1, min_level 1, sort_order 5)
  // 3) med-t2         (diff 2, min_level 2, sort_order 2)
  // 4) hard-t3        (diff 3, min_level 4, sort_order 3)
  assert.deepEqual(orderedIds, [
    "easy-t1-order1",
    "easy-t1-order2",
    "med-t2",
    "hard-t3",
  ]);
});

test("7. Sıfır beceri açığında Gemini API çağrılmamalı", async () => {
  let apiCallCount = 0;
  const client = createMockClient(
    { selectedTaskIds: ["sql-t1"] },
    () => {
      apiCallCount++;
    }
  );
  const matcher = new GeminiResourceMatcher({ client });

  // Tüm beceri açıkları 0 olan öğrenci profili (ör: 5/5 checkup)
  const zeroGaps: MatcherSkillGap[] = [
    {
      skill_id: "s-sql",
      skill_slug: "sql",
      name_tr: "SQL",
      current_level: 5,
      required_level: 5,
      importance: 3,
      gap: 0,
    },
    {
      skill_id: "s-git",
      skill_slug: "git",
      name_tr: "Git",
      current_level: 5,
      required_level: 5,
      importance: 2,
      gap: 0,
    },
  ];

  const input = buildStandardInput({ skillGaps: zeroGaps });
  const result = await matcher.selectResources(input);

  assert.equal(apiCallCount, 0, "Sıfır beceri açığında Gemini API'ye istek ATILMAMALIDIR");
  assert.equal(result.items.length, 0);
  assert.equal(result.focusSkillIds.length, 0);
});

test("8. Gemini 0 görev döndürdüğünde Rule Matcher fallback çalışmalı ve sonucu üretmeli", async () => {
  const client = createMockClient({
    selectedTaskIds: [],
    focusSkillIds: [],
    pedagogicalReasoning: "Hiçbir görev seçilmedi",
  });
  const mockGemini = new GeminiResourceMatcher({ client });
  const spy = createSpyRuleMatcher();

  const input = buildStandardInput();
  const result = await matchResourcesForNextSprint(input, {
    matcher: mockGemini,
    fallbackMatcher: spy.matcher,
  });

  assert.equal(spy.getCalls(), 1, "Rule Matcher tam olarak 1 kez çağrılmalıdır");
  assert.equal(
    result.matcherVersion,
    "rule-v1",
    "Sonucun motor sürümü rule-v1 olmalıdır"
  );
  assert.ok(
    result.items.length >= 3,
    "Rule Matcher sprint için en az 3 görev üretmelidir"
  );
  assert.ok(
    result.items.every((i) => i.reasonCode === "skill_gap_match"),
    "Rule Matcher görevlerinin reasonCode değeri skill_gap_match olmalıdır"
  );
});

test("9. Gemini yetersiz görev döndürdüğünde fallback çalışmalı ve sprinti tamamlamalı", async () => {
  // Katalogda 6 kaynak var, weeklyHours 6 => minRequired = 3 görev.
  // Model sadece 1 geçerli görev döndürüyor:
  const client = createMockClient({
    selectedTaskIds: ["sql-t1"],
    focusSkillIds: ["s-sql"],
    pedagogicalReasoning: "Tek görev yeterli görüldü",
  });
  const mockGemini = new GeminiResourceMatcher({ client });
  const spy = createSpyRuleMatcher();

  const input = buildStandardInput({ weeklyHours: 6 });
  const result = await matchResourcesForNextSprint(input, {
    matcher: mockGemini,
    fallbackMatcher: spy.matcher,
  });

  assert.equal(spy.getCalls(), 1, "Yetersiz görevde Rule Matcher fallback çağrılmalıdır");
  assert.equal(result.matcherVersion, "rule-v1");
  assert.ok(
    result.items.length >= 3,
    "Fallback kural motoru sprinti eksiksiz (>= 3) görevle doldurmalıdır"
  );
});

test("10. Gemini hata verdiğinde (API error) fallback çalışmalı ve çökmemeli", async () => {
  const apiError = new Error("GoogleGenAI API Error 503: Service Unavailable");
  const client = createMockClient(apiError);
  const mockGemini = new GeminiResourceMatcher({ client });
  const spy = createSpyRuleMatcher();

  const input = buildStandardInput();
  const result = await matchResourcesForNextSprint(input, {
    matcher: mockGemini,
    fallbackMatcher: spy.matcher,
  });

  assert.equal(spy.getCalls(), 1, "API hatasında Rule Matcher çağrılmalıdır");
  assert.equal(result.matcherVersion, "rule-v1");
  assert.ok(result.items.length > 0);
});

test("11. Gemini timeout olduğunda fallback çalışmalı", async () => {
  const timeoutError = new DOMException(
    "The operation was aborted due to timeout",
    "TimeoutError"
  );
  const client = createMockClient(timeoutError);
  const mockGemini = new GeminiResourceMatcher({ client });
  const spy = createSpyRuleMatcher();

  const input = buildStandardInput();
  const result = await matchResourcesForNextSprint(input, {
    matcher: mockGemini,
    fallbackMatcher: spy.matcher,
  });

  assert.equal(spy.getCalls(), 1, "Timeout durumunda Rule Matcher çağrılmalıdır");
  assert.equal(result.matcherVersion, "rule-v1");
  assert.ok(result.items.length > 0);
});

test("12. Yeterli görev döndüğünde fallback çalışmamalı (Gemini sonucu doğrudan kabul edilmeli)", async () => {
  const client = createMockClient({
    selectedTaskIds: ["sql-t1", "sql-t2", "git-t1", "erp-t1"],
    focusSkillIds: ["s-sql", "s-git", "s-erp"],
    pedagogicalReasoning: "Tam kapasiteli dengeli 4 görev",
  });
  const mockGemini = new GeminiResourceMatcher({ client });
  const spy = createSpyRuleMatcher();

  const input = buildStandardInput({ weeklyHours: 6 });
  const result = await matchResourcesForNextSprint(input, {
    matcher: mockGemini,
    fallbackMatcher: spy.matcher,
  });

  assert.equal(
    spy.getCalls(),
    0,
    "Yeterli görev döndüğünde Rule Matcher ASLA çağrılmamalıdır"
  );
  assert.notEqual(result.matcherVersion, "rule-v1");
  assert.ok(result.matcherVersion.includes("v1"));
  assert.equal(result.items.length, 4);
  assert.deepEqual(
    result.items.map((i) => i.resourceId).sort(),
    ["erp-t1", "git-t1", "sql-t1", "sql-t2"]
  );
});

test("Ek Güvenlik: setRegisteredMatcher ve ROTAMIS_MATCHER_MODE='gemini' ile ortam değişkeni tabanlı entegrasyon", async () => {
  const client = createMockClient({
    selectedTaskIds: ["sql-t1", "git-t1", "erp-t1"],
    focusSkillIds: ["s-sql", "s-git", "s-erp"],
  });
  const customGemini = new GeminiResourceMatcher({ client });

  const restore = setRegisteredMatcher("gemini", customGemini);
  const prevMode = process.env.ROTAMIS_MATCHER_MODE;
  process.env.ROTAMIS_MATCHER_MODE = "gemini";

  try {
    const input = buildStandardInput();
    const result = await matchResourcesForNextSprint(input);

    assert.notEqual(result.matcherVersion, "rule-v1");
    assert.equal(result.items.length, 3);
  } finally {
    process.env.ROTAMIS_MATCHER_MODE = prevMode;
    restore();
  }
});

test("13. Tek beceri açığı olan öğrencide (max 2 görev sınırı) Gemini 2 görev döndürdüğünde fallback'e düşmeden kabul edilmeli", async () => {
  const singleGap: MatcherSkillGap[] = [
    {
      skill_id: "s-sql",
      skill_slug: "sql",
      name_tr: "SQL",
      current_level: 1,
      required_level: 5,
      importance: 3,
      gap: 4,
    },
    {
      skill_id: "s-git",
      skill_slug: "git",
      name_tr: "Git",
      current_level: 4,
      required_level: 4,
      importance: 3,
      gap: 0,
    },
    {
      skill_id: "s-erp",
      skill_slug: "erp",
      name_tr: "ERP Sistemleri",
      current_level: 3,
      required_level: 2,
      importance: 2,
      gap: 0,
    },
  ];

  // Katalogda SQL için 3 kaynak var ama tek beceriye en fazla 2 görev kuralı nedeniyle yasal tavan 2'dir.
  const client = createMockClient({
    selectedTaskIds: ["sql-t1", "sql-t2"],
    focusSkillIds: ["s-sql"],
    pedagogicalReasoning: "Tek zayıf beceri olan SQL için 2 kademeli görev",
  });
  const mockGemini = new GeminiResourceMatcher({ client });
  const spy = createSpyRuleMatcher();

  const input = buildStandardInput({
    skillGaps: singleGap,
    weeklyHours: 8,
  });

  const result = await matchResourcesForNextSprint(input, {
    matcher: mockGemini,
    fallbackMatcher: spy.matcher,
  });

  assert.equal(
    spy.getCalls(),
    0,
    "Tek beceri açığında 2 görev döndüğünde Rule Matcher fallback ÇAĞRILMAMALIDIR"
  );
  assert.notEqual(result.matcherVersion, "rule-v1");
  assert.deepEqual(
    result.items.map((i) => i.resourceId),
    ["sql-t1", "sql-t2"]
  );
});

test("14. GeminiResourceMatcher doğrudan çağrıldığında bile öğrencinin mevcut seviyesinin altındaki veya açığı olmayan kaynakları elemeli", async () => {
  const highSqlGap: MatcherSkillGap[] = [
    {
      skill_id: "s-sql",
      skill_slug: "sql",
      name_tr: "SQL",
      current_level: 4,
      required_level: 5,
      importance: 3,
      gap: 1,
    },
    {
      skill_id: "s-git",
      skill_slug: "git",
      name_tr: "Git",
      current_level: 4,
      required_level: 4,
      importance: 3,
      gap: 0,
    },
  ];

  // Model yanlışlıkla seviye altı (sql-t1, sql-t2) veya açığı 0 olan (git-t1) görevleri seçse bile sadece sql-t3 kalmalı
  const client = createMockClient({
    selectedTaskIds: ["sql-t1", "sql-t2", "sql-t3", "git-t1"],
    focusSkillIds: ["s-sql", "s-git"],
  });
  const matcher = new GeminiResourceMatcher({ client });
  const input = buildStandardInput({ skillGaps: highSqlGap });

  const result = await matcher.selectResources(input);

  assert.deepEqual(
    result.items.map((i) => i.resourceId),
    ["sql-t3"]
  );
});
