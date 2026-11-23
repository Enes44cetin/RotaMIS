import { slugifyTr } from "../admin/slugify.ts";
import type { SkillCategory } from "@/types/database";

export interface RawMarketCsvRow {
  piyasa: string;
  rol: string;
  kategori: string;
  kategori_adi: string;
  yetkinlik: string;
  ilan_sayisi: number;
  toplam_ilan: number;
  yuzde: number;
  yuzde_alt: number;
  yuzde_ust: number;
  oncelik: string;
  gosterim: string;
  kapsam_uyarisi: string;
}

export interface MarketSliceOption {
  key: string;
  piyasa: string;
  rol: string;
  totalPostings: number;
  rowCount: number;
  scopeWarning: string | null;
}

export interface NormalizedMarketSkillItem {
  slug: string;
  nameTr: string;
  axisLabelTr: string;
  category: SkillCategory;
  marketCategory: string;
  marketCategoryLabel: string;
  mentionCount: number;
  totalPostings: number;
  demandPct: number;
  priorityLabel: string;
  displayBadge: string;
  requiredLevel: number;
  importance: number;
  isRadarAxis: boolean;
  axisOrder: number | null;
  isCoreCheckup: boolean;
  promptTr: string;
}

/**
 * Tırnak içi ayırıcıları ("Framework, veritabanı ve araçlar" gibi) doğru ayrıştıran CSV satır okuyucu.
 * Hem virgül (,) hem de Türkçe Excel noktalı virgül (;) ayırıcısını destekler.
 */
function parseCsvLine(line: string, delimiter: "," | ";" = ","): string[] {
  const result: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      result.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result;
}

function parseNumeric(val: string | undefined): number {
  if (!val) return 0;
  const normalized = val.replace(",", ".").trim();
  return Number(normalized) || 0;
}

export function parseMarketCsvText(csvText: string): {
  rows: RawMarketCsvRow[];
  slices: MarketSliceOption[];
  error?: string;
} {
  const cleanText = csvText.replace(/^\uFEFF/, "").trim();
  if (!cleanText) {
    return { rows: [], slices: [], error: "CSV içeriği boş." };
  }

  const lines = cleanText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length < 2) {
    return {
      rows: [],
      slices: [],
      error: "CSV dosyasında başlık ve en az 1 veri satırı bulunmalıdır.",
    };
  }

  const delimiter: "," | ";" =
    (lines[0].match(/;/g) || []).length > (lines[0].match(/,/g) || []).length
      ? ";"
      : ",";

  const header = parseCsvLine(lines[0], delimiter).map((h) => h.toLowerCase().trim());
  const idx = {
    piyasa: header.indexOf("piyasa"),
    rol: header.indexOf("rol"),
    kategori: header.indexOf("kategori"),
    kategori_adi: header.indexOf("kategori_adi"),
    yetkinlik: header.indexOf("yetkinlik"),
    ilan_sayisi: header.indexOf("ilan_sayisi"),
    toplam_ilan: header.indexOf("toplam_ilan"),
    yuzde: header.indexOf("yuzde"),
    yuzde_alt: header.indexOf("yuzde_alt"),
    yuzde_ust: header.indexOf("yuzde_ust"),
    oncelik: header.indexOf("oncelik"),
    gosterim: header.indexOf("gosterim"),
    kapsam_uyarisi: header.indexOf("kapsam_uyarisi"),
  };

  if (idx.yetkinlik === -1 || idx.yuzde === -1) {
    return {
      rows: [],
      slices: [],
      error:
        "CSV başlıklarında 'yetkinlik' ve 'yuzde' kolonları bulunamadı. Lütfen standart sektör analiz CSV formatını kullanın.",
    };
  }

  const rows: RawMarketCsvRow[] = [];
  const sliceMap = new Map<string, MarketSliceOption>();

  for (let i = 1; i < lines.length; i++) {
    const cols = parseCsvLine(lines[i], delimiter);
    const yetkinlik = cols[idx.yetkinlik] || "";
    if (!yetkinlik) continue;

    const piyasa = idx.piyasa >= 0 ? cols[idx.piyasa] || "Yerel" : "Yerel";
    const rol = idx.rol >= 0 ? cols[idx.rol] || "Genel" : "Genel";
    const kategori =
      idx.kategori >= 0 ? cols[idx.kategori] || "temel_teknik_araclar" : "temel_teknik_araclar";
    const kategori_adi =
      idx.kategori_adi >= 0 ? cols[idx.kategori_adi] || kategori : kategori;
    const ilan_sayisi = parseNumeric(cols[idx.ilan_sayisi]);
    const toplam_ilan = parseNumeric(cols[idx.toplam_ilan]);
    const yuzde = parseNumeric(cols[idx.yuzde]);
    const yuzde_alt = idx.yuzde_alt >= 0 ? parseNumeric(cols[idx.yuzde_alt]) : 0;
    const yuzde_ust = idx.yuzde_ust >= 0 ? parseNumeric(cols[idx.yuzde_ust]) : 0;
    const oncelik = idx.oncelik >= 0 ? cols[idx.oncelik] || "Sık istenen" : "Sık istenen";
    const gosterim =
      idx.gosterim >= 0 && cols[idx.gosterim]
        ? cols[idx.gosterim]
        : `%${Math.round(yuzde)} · ${toplam_ilan} ilanın ${ilan_sayisi}'inde`;
    const kapsam_uyarisi =
      idx.kapsam_uyarisi >= 0 ? cols[idx.kapsam_uyarisi] || "" : "";

    rows.push({
      piyasa,
      rol,
      kategori,
      kategori_adi,
      yetkinlik,
      ilan_sayisi,
      toplam_ilan,
      yuzde,
      yuzde_alt,
      yuzde_ust,
      oncelik,
      gosterim,
      kapsam_uyarisi,
    });

    const sliceKey = `${piyasa}__${rol}`;
    const existingSlice = sliceMap.get(sliceKey);
    if (existingSlice) {
      existingSlice.rowCount += 1;
      if (toplam_ilan > existingSlice.totalPostings) {
        existingSlice.totalPostings = toplam_ilan;
      }
      if (!existingSlice.scopeWarning && kapsam_uyarisi) {
        existingSlice.scopeWarning = kapsam_uyarisi;
      }
    } else {
      sliceMap.set(sliceKey, {
        key: sliceKey,
        piyasa,
        rol,
        totalPostings: toplam_ilan,
        rowCount: 1,
        scopeWarning: kapsam_uyarisi || null,
      });
    }
  }

  return {
    rows,
    slices: Array.from(sliceMap.values()),
  };
}

function mapCategory(rawKat: string): SkillCategory {
  const lower = rawKat.toLowerCase();
  if (lower.includes("yabanci_dil") || lower.includes("soft") || lower.includes("iletisim")) {
    return "soft";
  }
  if (lower.includes("metodoloji") || lower.includes("is_") || lower.includes("surec")) {
    // is_odakli_araclar (Docker, PostgreSQL, React vb.) teknik araçtır
    if (lower === "is_odakli_araclar") return "technical";
    return "business";
  }
  return "technical";
}

interface CanonicalSkillMapping {
  slug: string;
  nameTr?: string;
  axisLabelTr?: string;
}

function mapCanonicalSkill(yetkinlik: string): CanonicalSkillMapping {
  const clean = yetkinlik.trim().toLowerCase();

  // Aynı teknoloji ailesine ait alt araçları (örn. .NET + C#, SQL + MSSQL/PostgreSQL)
  // ortak çekirdek yetkinlik altında birleştirerek 6'lı radarda mükerrer eksen oluşmasını önler.
  const familyMap: Record<string, CanonicalSkillMapping> = {
    sql: { slug: "sql", nameTr: "SQL & Veritabanı Sorgulama", axisLabelTr: "SQL & Veritabanı" },
    mssql: { slug: "sql" },
    postgresql: { slug: "sql" },
    mysql: { slug: "sql" },
    "t-sql": { slug: "sql" },
    "pl/sql": { slug: "sql" },
    oracle: { slug: "sql" },

    git: { slug: "git", nameTr: "Git & Versiyon Kontrolü", axisLabelTr: "Git & Versiyon" },
    github: { slug: "git" },
    gitlab: { slug: "git" },

    ".net": { slug: "dotnet-csharp", nameTr: ".NET & C# Backend Geliştirme", axisLabelTr: ".NET & C#" },
    "c#": { slug: "dotnet-csharp", nameTr: ".NET & C# Backend Geliştirme", axisLabelTr: ".NET & C#" },
    "asp.net": { slug: "dotnet-csharp" },
    "entity framework": { slug: "dotnet-csharp" },

    "rest api": { slug: "rest-api", nameTr: "REST API & Servis Mimarisi", axisLabelTr: "REST API" },
    swagger: { slug: "rest-api" },
    graphql: { slug: "rest-api" },
    soap: { slug: "rest-api" },

    oop: { slug: "oop-solid", nameTr: "OOP & Tasarım Kalıpları (Design Patterns)", axisLabelTr: "OOP & Mimari" },
    "design patterns": { slug: "oop-solid" },
    solid: { slug: "oop-solid" },
    "clean code": { slug: "oop-solid" },
    "clean architecture": { slug: "oop-solid" },
    ddd: { slug: "oop-solid" },

    docker: { slug: "docker-cicd", nameTr: "Docker, CI/CD & DevOps", axisLabelTr: "Docker & CI/CD" },
    "ci/cd": { slug: "docker-cicd" },
    devops: { slug: "docker-cicd" },
    kubernetes: { slug: "docker-cicd" },
    jenkins: { slug: "docker-cicd" },
    "azure devops": { slug: "docker-cicd" },
    linux: { slug: "docker-cicd" },

    java: { slug: "java-spring", nameTr: "Java & Spring Boot", axisLabelTr: "Java & Spring" },
    "spring boot": { slug: "java-spring" },
    hibernate: { slug: "java-spring" },
    maven: { slug: "java-spring" },

    javascript: { slug: "javascript-ts", nameTr: "JavaScript, TypeScript & React", axisLabelTr: "JS / TS & React" },
    typescript: { slug: "javascript-ts" },
    react: { slug: "javascript-ts" },
    angular: { slug: "javascript-ts" },
    vue: { slug: "javascript-ts" },
    "next.js": { slug: "javascript-ts" },
    "node.js": { slug: "javascript-ts" },
    html: { slug: "javascript-ts" },
    css: { slug: "javascript-ts" },

    mikroservis: { slug: "microservices-messaging", nameTr: "Mikroservis, Redis & Mesaj Kuyrukları", axisLabelTr: "Mikroservis & MQ" },
    rabbitmq: { slug: "microservices-messaging" },
    redis: { slug: "microservices-messaging" },
    kafka: { slug: "microservices-messaging" },
    elasticsearch: { slug: "microservices-messaging" },
    "event-driven": { slug: "microservices-messaging" },

    "unit test": { slug: "testing-quality", nameTr: "Unit Test, Code Review & Algoritma", axisLabelTr: "Unit Test & Kalite" },
    tdd: { slug: "testing-quality" },
    "code review": { slug: "testing-quality" },
    algoritma: { slug: "testing-quality" },
    "veri yapıları": { slug: "testing-quality" },

    agile: { slug: "agile-scrum", nameTr: "Agile & Scrum Çevik Geliştirme", axisLabelTr: "Agile & Scrum" },
    scrum: { slug: "agile-scrum" },
    sdlc: { slug: "agile-scrum" },
    jira: { slug: "agile-scrum" },

    python: { slug: "python", nameTr: "Python", axisLabelTr: "Python" },
    "power bi": { slug: "bi-tools", nameTr: "BI Araçları (Power BI / Tableau)", axisLabelTr: "Power BI / Tableau" },
    tableau: { slug: "bi-tools" },
    excel: { slug: "excel", nameTr: "İleri Excel", axisLabelTr: "İleri Excel" },
    "אינגilizce": { slug: "english", nameTr: "İngilizce", axisLabelTr: "İngilizce" },
    ingilizce: { slug: "english", nameTr: "İngilizce", axisLabelTr: "İngilizce" },
    "yabancı dil": { slug: "yabanci-dil", nameTr: "Yabancı Dil", axisLabelTr: "Yabancı Dil" },
  };

  if (familyMap[clean]) return familyMap[clean];
  return { slug: slugifyTr(yetkinlik) || "skill" };
}

function computeLevelAndImportance(
  yuzde: number,
  oncelik: string
): { requiredLevel: number; importance: number } {
  const prio = oncelik.toLowerCase();
  if (prio.includes("çok istenen") || yuzde >= 50) {
    return { requiredLevel: 5, importance: 3 };
  }
  if (prio.includes("sık istenen") || yuzde >= 25) {
    return { requiredLevel: 4, importance: 3 };
  }
  if (prio.includes("fark yaratan") || yuzde >= 10) {
    return { requiredLevel: 3, importance: 2 };
  }
  return { requiredLevel: 2, importance: 1 };
}

/**
 * Seçilen (piyasa, rol) dilimindeki satırları normalize eder,
 * 'egitim_ve_bolum' (diploma istatistikleri) satırlarını ayırır ve
 * en çok istenen 6 mesleki yetkinliği otomatik olarak Radar Ekseni (1..6) olarak işaretler.
 * Öğrenci Onboarding Check-Up'ının aşırı uzamaması için varsayılan olarak en yüksek talepli
 * ilk 12 yetkinlik (6 Radar Ekseni + 6 Tamamlayıcı Konu) çekirdek check-up konusu olarak işaretlenir.
 */
export function normalizeSliceForImport(
  allRows: RawMarketCsvRow[],
  sliceKey: string,
  includeLowDemand = false,
  radarAxisCount = 6,
  maxDefaultCoreTopics = 12
): {
  skills: NormalizedMarketSkillItem[];
  educationStats: Array<{ name: string; pct: number; badge: string }>;
  totalPostings: number;
  scopeWarning: string | null;
} {
  const [targetPiyasa, targetRol] = sliceKey.split("__");
  const sliceRows = allRows.filter(
    (r) => r.piyasa === targetPiyasa && r.rol === targetRol
  );

  const educationStats: Array<{ name: string; pct: number; badge: string }> = [];
  const candidateRows: RawMarketCsvRow[] = [];
  let totalPostings = 0;
  let scopeWarning: string | null = null;

  for (const r of sliceRows) {
    if (r.toplam_ilan > totalPostings) totalPostings = r.toplam_ilan;
    if (!scopeWarning && r.kapsam_uyarisi) scopeWarning = r.kapsam_uyarisi;

    if (r.kategori === "egitim_ve_bolum") {
      educationStats.push({
        name: r.yetkinlik,
        pct: r.yuzde,
        badge: r.gosterim,
      });
      continue;
    }

    // "İngilizce" varken mükerrer "Yabancı Dil" genel satırını atla
    if (
      r.yetkinlik.toLowerCase() === "yabancı dil" &&
      sliceRows.some((x) => x.yetkinlik.toLowerCase() === "ingilizce")
    ) {
      continue;
    }

    if (!includeLowDemand && r.oncelik.toLowerCase().includes("az aranan") && r.yuzde < 10) {
      continue;
    }

    candidateRows.push(r);
  }

  // İlan yüzdesine göre büyükten küçüğe sırala
  candidateRows.sort((a, b) => b.yuzde - a.yuzde || b.ilan_sayisi - a.ilan_sayisi);

  // Aynı teknoloji ailesine (slug) düşen alt araçlarda en yüksek yüzdeliyi tut
  const seenSlugs = new Set<string>();
  const deduped: Array<{ row: RawMarketCsvRow; mapping: CanonicalSkillMapping }> = [];
  for (const r of candidateRows) {
    const mapping = mapCanonicalSkill(r.yetkinlik);
    if (!seenSlugs.has(mapping.slug)) {
      seenSlugs.add(mapping.slug);
      deduped.push({ row: r, mapping });
    }
  }

  // 6 Radar Ekseni seçimi: Önce mesleğin çekirdek teknik ve süreç yetkinliklerini (yabancı dil hariç) seç;
  // eğer 6'dan azsa kalanlarla tamamla.
  const radarSlugSet = new Set<string>();
  for (const item of deduped) {
    if (radarSlugSet.size >= radarAxisCount) break;
    if (item.row.kategori !== "yabanci_dil") {
      radarSlugSet.add(item.mapping.slug);
    }
  }
  if (radarSlugSet.size < radarAxisCount) {
    for (const item of deduped) {
      if (radarSlugSet.size >= radarAxisCount) break;
      radarSlugSet.add(item.mapping.slug);
    }
  }

  let axisCounter = 1;
  let coreCounter = 0;
  const skills: NormalizedMarketSkillItem[] = deduped.map(({ row: r, mapping }) => {
    const slug = mapping.slug;
    const displayName = mapping.nameTr || r.yetkinlik;
    const axisLabel = mapping.axisLabelTr || r.yetkinlik;
    const category = mapCategory(r.kategori);
    const { requiredLevel, importance } = computeLevelAndImportance(r.yuzde, r.oncelik);
    const isRadarAxis = radarSlugSet.has(slug);
    const axisOrder = isRadarAxis ? axisCounter++ : null;
    const isCoreCheckup = isRadarAxis || coreCounter < maxDefaultCoreTopics;
    if (isCoreCheckup) {
      coreCounter++;
    }

    const promptTr =
      category === "technical"
        ? `Gerçek projelerde ve sektörel uygulamalarda ${displayName} aracını/teknolojisini kullanma ve problem çözme düzeyin nedir?`
        : category === "business"
        ? `İş süreçlerinde ve sektörel uygulamalarda ${displayName} yaklaşımını, analizini ve standartlarını uygulama seviyen nedir?`
        : `Profesyonel iş ortamında, dokümantasyon takibinde ve ekip içi iletişimde ${displayName} yetkinliğin hangi düzeyde?`;

    return {
      slug,
      nameTr: displayName,
      axisLabelTr: axisLabel,
      category,
      marketCategory: r.kategori,
      marketCategoryLabel: r.kategori_adi,
      mentionCount: r.ilan_sayisi,
      totalPostings: r.toplam_ilan,
      demandPct: r.yuzde,
      priorityLabel: r.oncelik,
      displayBadge: r.gosterim,
      requiredLevel,
      importance,
      isRadarAxis,
      axisOrder,
      isCoreCheckup,
      promptTr,
    };
  });

  return {
    skills,
    educationStats,
    totalPostings,
    scopeWarning,
  };
}

const GENERIC_SLICE_ROLES = new Set([
  "hepsi",
  "genel",
  "tum",
  "tumu",
  "tümü",
  "all",
  "toplam",
]);

/**
 * CSV içindeki kırılımlar (slices) arasından en anlamlı varsayılan kırılımı seçer.
 * 'Hepsi · Hepsi' yerine mümkünse spesifik rol adı taşıyan veya 'Yerel' piyasa kırılımını önceliklendirir.
 */
export function pickPreferredSliceKey(slices: MarketSliceOption[]): string {
  if (slices.length === 0) return "";

  const specificYerel = slices.find(
    (s) =>
      s.piyasa.toLowerCase() === "yerel" &&
      !GENERIC_SLICE_ROLES.has(s.rol.trim().toLowerCase())
  );
  if (specificYerel) return specificYerel.key;

  const specificRole = slices.find(
    (s) => !GENERIC_SLICE_ROLES.has(s.rol.trim().toLowerCase())
  );
  if (specificRole) return specificRole.key;

  const anyYerel = slices.find((s) => s.piyasa.toLowerCase() === "yerel");
  if (anyYerel) return anyYerel.key;

  return slices[0].key;
}

export interface CareerDetectionResult {
  detectedRoleName: string | null;
  matchedCareerId: string | null;
  matchedCareerName: string | null;
  shouldCreateNewCareer: boolean;
  suggestedNewCareerName: string;
  suggestedNewCareerDesc: string;
  detectionSource: "csv_role" | "file_name" | "skill_signature" | "none";
}

function cleanFileNameToRole(fileName: string): string | null {
  if (!fileName) return null;
  const withoutExt = fileName.replace(/\.[a-z0-9]+$/i, "");
  const normalized = withoutExt
    .replace(/[_-]+/g, " ")
    .replace(/\b(rotamis|sektor|sektorel|analiz|analizi|piyasa|ilan|ilanlari|verisi|verileri|rapor|raporu|sablon|sablonu|matris|matrisi|yetkinlik|ozet|tablo|csv|final|v\d+|\d{2,4})\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (normalized.length < 3) return null;

  const lower = normalized.toLocaleLowerCase("tr-TR");
  if (lower.includes("ticaret") || lower.includes("ecommerce") || lower.includes("e commerce")) {
    return "E-Ticaret Uzmanı";
  }
  if (lower === "yazilim" || lower === "gelistirici" || lower.includes("yazilim gelistirici")) {
    return "Yazılım Geliştirici";
  }
  if (lower.includes("veri analist")) return "Veri Analisti";
  if (lower.includes("is analist")) return "İş Analisti";
  if (lower.includes("erp")) return "ERP Danışmanı";
  if (lower.includes("urun yonetici")) return "Ürün Yöneticisi";
  if (lower.includes("proje yonetici")) return "BT Proje Yöneticisi";

  // Baş harfleri Türkçe kurallarına göre büyüt
  return normalized
    .split(" ")
    .filter(Boolean)
    .map(
      (w) =>
        w.charAt(0).toLocaleUpperCase("tr-TR") +
        w.slice(1).toLocaleLowerCase("tr-TR")
    )
    .join(" ");
}

function inferRoleFromSkillSignature(rows: RawMarketCsvRow[]): string | null {
  const topNames = rows
    .slice(0, 15)
    .map((r) => r.yetkinlik.toLocaleLowerCase("tr-TR"));

  const hasEcommerceSignature =
    topNames.some((n) => n.includes("kampanya") || n.includes("pazaryeri") || n.includes("e-ticaret") || n.includes("eticaret") || n.includes("kategori yönetimi")) ||
    (topNames.includes("kampanya yönetimi") && topNames.includes("raporlama"));

  if (hasEcommerceSignature) {
    return "E-Ticaret Uzmanı";
  }

  return null;
}

const KNOWN_CAREER_SYNONYMS: Array<{
  canonicalSlug: string;
  keywords: string[];
}> = [
  {
    canonicalSlug: "software-developer",
    keywords: [
      "yazilim gelistirici",
      "software developer",
      "gelistirici",
      "yazilim muhendisi",
      "developer",
      "backend",
      "fullstack",
    ],
  },
  {
    canonicalSlug: "data-analyst",
    keywords: ["veri analisti", "data analyst", "veri analizi", "bi analisti"],
  },
  {
    canonicalSlug: "business-analyst",
    keywords: ["is analisti", "business analyst", "is analizi"],
  },
  {
    canonicalSlug: "erp-consultant",
    keywords: ["erp danismani", "erp uzmani", "sap danismani", "erp consultant"],
  },
  {
    canonicalSlug: "product-manager",
    keywords: ["urun yoneticisi", "product manager", "product owner"],
  },
  {
    canonicalSlug: "it-project-manager",
    keywords: ["bt proje yoneticisi", "proje yoneticisi", "it project manager"],
  },
  {
    canonicalSlug: "e-ticaret-uzmani",
    keywords: ["e-ticaret uzmani", "eticaret uzmani", "e ticaret uzmani", "e-ticaret", "eticaret"],
  },
];

/**
 * Yüklenen CSV dosyasının rol sütununu, dosya adını ve çekirdek yetkinlik imzasını
 * inceleyerek hangi mesleğe ait olduğunu tespit eder. Mevcut mesleklerde yoksa
 * otomatik olarak "Yeni Meslek Ekle" moduna geçilmesini sağlar.
 */
export function detectCareerForCsv(
  fileName: string,
  slices: MarketSliceOption[],
  rows: RawMarketCsvRow[],
  existingCareers: Array<{ id: string; name_tr: string; slug: string }>
): CareerDetectionResult {
  // 1. CSV'deki 'rol' kolonundan anlamlı bir meslek adı ara
  const specificSlice = slices.find(
    (s) => !GENERIC_SLICE_ROLES.has(s.rol.trim().toLowerCase())
  );
  let rawRoleName: string | null = specificSlice ? specificSlice.rol.trim() : null;
  let source: CareerDetectionResult["detectionSource"] = rawRoleName
    ? "csv_role"
    : "none";

  // Kısa rol isimlerini tam meslek adına genişlet ("Geliştirici" -> "Yazılım Geliştirici", "E-Ticaret" -> "E-Ticaret Uzmanı")
  if (rawRoleName) {
    const rSlug = slugifyTr(rawRoleName);
    if (rSlug === "gelistirici" || rSlug === "muhendis") {
      rawRoleName = "Yazılım Geliştirici";
    } else if (rSlug === "e-ticaret" || rSlug === "eticaret") {
      rawRoleName = "E-Ticaret Uzmanı";
    }
  }

  // 2. CSV 'rol' kolonu "Hepsi" / "Genel" ise dosya adına bak
  if (!rawRoleName) {
    const fromFile = cleanFileNameToRole(fileName);
    if (fromFile) {
      rawRoleName = fromFile;
      source = "file_name";
    }
  }

  // 3. Dosya adı da genel ise ("analiz.csv" vb.) yetkinlik imzasına bak
  if (!rawRoleName) {
    const fromSig = inferRoleFromSkillSignature(rows);
    if (fromSig) {
      rawRoleName = fromSig;
      source = "skill_signature";
    }
  }

  if (!rawRoleName) {
    return {
      detectedRoleName: null,
      matchedCareerId: null,
      matchedCareerName: null,
      shouldCreateNewCareer: false,
      suggestedNewCareerName: "",
      suggestedNewCareerDesc: "",
      detectionSource: "none",
    };
  }

  const targetSlug = slugifyTr(rawRoleName);
  const targetClean = targetSlug.replace(/-/g, " ");

  // Mevcut kariyer rotalarıyla doğrudan veya eşanlamlılar üzerinden eşleştir
  let matched = existingCareers.find((cp) => {
    const cpSlug = slugifyTr(cp.name_tr);
    return (
      cp.slug === targetSlug ||
      cpSlug === targetSlug ||
      cpSlug.includes(targetSlug) ||
      targetSlug.includes(cpSlug)
    );
  });

  if (!matched) {
    const synGroup = KNOWN_CAREER_SYNONYMS.find((g) =>
      g.keywords.some((kw) => targetClean.includes(kw) || kw.includes(targetClean))
    );
    if (synGroup) {
      matched = existingCareers.find(
        (cp) =>
          cp.slug === synGroup.canonicalSlug ||
          slugifyTr(cp.name_tr) === synGroup.canonicalSlug
      );
    }
  }

  if (matched) {
    return {
      detectedRoleName: rawRoleName,
      matchedCareerId: matched.id,
      matchedCareerName: matched.name_tr,
      shouldCreateNewCareer: false,
      suggestedNewCareerName: matched.name_tr,
      suggestedNewCareerDesc: "",
      detectionSource: source,
    };
  }

  // Eşleşen mevcut bir meslek yoksa -> Yeni Meslek!
  const defaultDesc =
    targetSlug.includes("ticaret")
      ? "Dijital pazaryeri operasyonlarını, kampanya ve kategori yönetimini, satış hunisi optimizasyonunu ve e-ticaret veri analitiğini uçtan uca yönetir."
      : `${rawRoleName} alanı için sektör iş ilanı analizleriyle oluşturulmuş kariyer rotası.`;

  return {
    detectedRoleName: rawRoleName,
    matchedCareerId: null,
    matchedCareerName: null,
    shouldCreateNewCareer: true,
    suggestedNewCareerName: rawRoleName,
    suggestedNewCareerDesc: defaultDesc,
    detectionSource: source,
  };
}

/**
 * Seçili mevcut meslek ile yüklenen CSV verisi arasında uyumsuzluk olup olmadığını denetler.
 * Örneğin 'Yazılım Geliştirici' seçiliyken E-Ticaret veya bambaşka bir rolün CSV'si yüklendiyse
 * sessizce üzerine yazılmasını engellemek için uyarı üretir.
 */
export function checkCareerCsvMismatch(params: {
  selectedCareer: { id: string; name_tr: string; slug: string } | undefined;
  detection: CareerDetectionResult;
  radarSkills: NormalizedMarketSkillItem[];
}): {
  hasMismatch: boolean;
  reason: string | null;
  suggestedCareerName: string | null;
} {
  const { selectedCareer, detection, radarSkills } = params;
  if (!selectedCareer) {
    return { hasMismatch: false, reason: null, suggestedCareerName: null };
  }

  // 1. Algılanan meslek yeni bir meslekse veya başka bir mevcut meslekse
  if (detection.shouldCreateNewCareer && detection.suggestedNewCareerName) {
    return {
      hasMismatch: true,
      reason: `Yüklenen CSV dosyası "${detection.suggestedNewCareerName}" mesleğine ait görünüyor ancak şu an "${selectedCareer.name_tr}" mesleğini güncelleme modundasınız.`,
      suggestedCareerName: detection.suggestedNewCareerName,
    };
  }

  if (
    detection.matchedCareerId &&
    detection.matchedCareerId !== selectedCareer.id
  ) {
    return {
      hasMismatch: true,
      reason: `Yüklenen CSV verisi "${detection.matchedCareerName}" mesleğine ait ancak hedef olarak "${selectedCareer.name_tr}" seçili.`,
      suggestedCareerName: detection.matchedCareerName,
    };
  }

  // 2. Yazılım Geliştirici seçiliyken çekirdek yazılım becerilerinden (SQL, Git, .NET, Java, JS, Python, REST API, OOP, Docker) hiçbiri radarda yoksa
  const isSoftwareDevSelected =
    selectedCareer.slug === "software-developer" ||
    slugifyTr(selectedCareer.name_tr).includes("yazilim");

  if (isSoftwareDevSelected && radarSkills.length >= 3) {
    const devCoreSlugs = new Set([
      "sql",
      "git",
      "dotnet-csharp",
      "rest-api",
      "oop-solid",
      "docker-cicd",
      "java-spring",
      "javascript-ts",
      "python",
      "microservices-messaging",
      "testing-quality",
    ]);
    const matchingDevCount = radarSkills.filter((s) =>
      devCoreSlugs.has(s.slug)
    ).length;

    if (matchingDevCount === 0) {
      const topNames = radarSkills
        .slice(0, 3)
        .map((s) => s.nameTr)
        .join(", ");
      return {
        hasMismatch: true,
        reason: `Yüklenen dosyadaki çekirdek radar yetkinlikleri (${topNames}) "${selectedCareer.name_tr}" mesleğinin teknik profiliyle uyuşmuyor.`,
        suggestedCareerName:
          detection.detectedRoleName || "Yeni Kariyer Rotası",
      };
    }
  }

  return { hasMismatch: false, reason: null, suggestedCareerName: null };
}

/**
 * Kullanıcının paylaştığı gerçek Yazılım Geliştirici / Mühendis sektör analizi CSV verisi
 * (Admin panelinde "Örnek Sektör Verisini Yükle" butonu ile tek tıkla kullanılabilir).
 */
export const SAMPLE_DEVELOPER_MARKET_CSV = `piyasa,rol,kategori,kategori_adi,yetkinlik,ilan_sayisi,toplam_ilan,yuzde,yuzde_alt,yuzde_ust,oncelik,gosterim,kapsam_uyarisi
Yerel,Geliştirici,temel_teknik_araclar,Temel teknik araçlar ve diller,SQL,25,43,58.1,43.3,71.6,Çok istenen,%58 · 43 ilanın 25'inde,
Yerel,Geliştirici,temel_teknik_araclar,Temel teknik araçlar ve diller,Git,22,43,51.2,36.8,65.4,Çok istenen,%51 · 43 ilanın 22'sinde,
Yerel,Geliştirici,temel_teknik_araclar,Temel teknik araçlar ve diller,.NET,20,43,46.5,32.5,61.1,Sık istenen,%47 · 43 ilanın 20'sinde,
Yerel,Geliştirici,temel_teknik_araclar,Temel teknik araçlar ve diller,C#,17,43,39.5,26.4,54.4,Sık istenen,%40 · 43 ilanın 17'sinde,
Yerel,Geliştirici,temel_teknik_araclar,Temel teknik araçlar ve diller,Java,14,43,32.6,20.5,47.5,Sık istenen,%33 · 43 ilanın 14'ünde,
Yerel,Geliştirici,temel_teknik_araclar,Temel teknik araçlar ve diller,JavaScript,11,43,25.6,14.9,40.2,Sık istenen,%26 · 43 ilanın 11'inde,
Yerel,Geliştirici,temel_teknik_araclar,Temel teknik araçlar ve diller,CSS,10,43,23.3,13.2,37.7,Fark yaratan,%23 · 43 ilanın 10'unda,
Yerel,Geliştirici,temel_teknik_araclar,Temel teknik araçlar ve diller,HTML,9,43,20.9,11.4,35.2,Fark yaratan,%21 · 43 ilanın 9'unda,
Yerel,Geliştirici,temel_teknik_araclar,Temel teknik araçlar ve diller,Python,9,43,20.9,11.4,35.2,Fark yaratan,%21 · 43 ilanın 9'unda,
Yerel,Geliştirici,temel_teknik_araclar,Temel teknik araçlar ve diller,ASP.NET,7,43,16.3,8.1,30.0,Fark yaratan,%16 · 43 ilanın 7'sinde,
Yerel,Geliştirici,temel_teknik_araclar,Temel teknik araçlar ve diller,TypeScript,7,43,16.3,8.1,30.0,Fark yaratan,%16 · 43 ilanın 7'sinde,
Yerel,Geliştirici,temel_teknik_araclar,Temel teknik araçlar ve diller,Linux,6,43,14.0,6.6,27.3,Fark yaratan,%14 · 43 ilanın 6'sında,
Yerel,Geliştirici,is_odakli_araclar,"Framework, veritabanı ve araçlar",MSSQL,15,43,34.9,22.4,49.8,Sık istenen,%35 · 43 ilanın 15'inde,
Yerel,Geliştirici,is_odakli_araclar,"Framework, veritabanı ve araçlar",Docker,13,43,30.2,18.6,45.1,Sık istenen,%30 · 43 ilanın 13'ünde,
Yerel,Geliştirici,is_odakli_araclar,"Framework, veritabanı ve araçlar",PostgreSQL,11,43,25.6,14.9,40.2,Sık istenen,%26 · 43 ilanın 11'inde,
Yerel,Geliştirici,is_odakli_araclar,"Framework, veritabanı ve araçlar",RabbitMQ,9,43,20.9,11.4,35.2,Fark yaratan,%21 · 43 ilanın 9'unda,
Yerel,Geliştirici,is_odakli_araclar,"Framework, veritabanı ve araçlar",React,8,43,18.6,9.7,32.6,Fark yaratan,%19 · 43 ilanın 8'inde,
Yerel,Geliştirici,is_odakli_araclar,"Framework, veritabanı ve araçlar",Redis,8,43,18.6,9.7,32.6,Fark yaratan,%19 · 43 ilanın 8'inde,
Yerel,Geliştirici,is_odakli_araclar,"Framework, veritabanı ve araçlar",Kafka,7,43,16.3,8.1,30.0,Fark yaratan,%16 · 43 ilanın 7'sinde,
Yerel,Geliştirici,is_odakli_araclar,"Framework, veritabanı ve araçlar",Spring Boot,6,43,14.0,6.6,27.3,Fark yaratan,%14 · 43 ilanın 6'sında,
Yerel,Geliştirici,metodoloji_ve_kavramlar,Metodoloji ve kavramlar,REST API,19,43,44.2,30.4,58.9,Sık istenen,%44 · 43 ilanın 19'unda,
Yerel,Geliştirici,metodoloji_ve_kavramlar,Metodoloji ve kavramlar,OOP,14,43,32.6,20.5,47.5,Sık istenen,%33 · 43 ilanın 14'ünde,
Yerel,Geliştirici,metodoloji_ve_kavramlar,Metodoloji ve kavramlar,CI/CD,13,43,30.2,18.6,45.1,Sık istenen,%30 · 43 ilanın 13'ünde,
Yerel,Geliştirici,metodoloji_ve_kavramlar,Metodoloji ve kavramlar,Agile,12,43,27.9,16.7,42.7,Sık istenen,%28 · 43 ilanın 12'sinde,
Yerel,Geliştirici,metodoloji_ve_kavramlar,Metodoloji ve kavramlar,Mikroservis,12,43,27.9,16.7,42.7,Sık istenen,%28 · 43 ilanın 12'sinde,
Yerel,Geliştirici,metodoloji_ve_kavramlar,Metodoloji ve kavramlar,Scrum,9,43,20.9,11.4,35.2,Fark yaratan,%21 · 43 ilanın 9'unda,
Yerel,Geliştirici,metodoloji_ve_kavramlar,Metodoloji ve kavramlar,Unit Test,9,43,20.9,11.4,35.2,Fark yaratan,%21 · 43 ilanın 9'unda,
Yerel,Geliştirici,metodoloji_ve_kavramlar,Metodoloji ve kavramlar,Algoritma,7,43,16.3,8.1,30.0,Fark yaratan,%16 · 43 ilanın 7'sinde,
Yerel,Geliştirici,metodoloji_ve_kavramlar,Metodoloji ve kavramlar,Design Patterns,7,43,16.3,8.1,30.0,Fark yaratan,%16 · 43 ilanın 7'sinde,
Yerel,Geliştirici,metodoloji_ve_kavramlar,Metodoloji ve kavramlar,DevOps,7,43,16.3,8.1,30.0,Fark yaratan,%16 · 43 ilanın 7'sinde,
Yerel,Geliştirici,metodoloji_ve_kavramlar,Metodoloji ve kavramlar,Code Review,6,43,14.0,6.6,27.3,Fark yaratan,%14 · 43 ilanın 6'sında,
Yerel,Geliştirici,yabanci_dil,Yabancı dil,İngilizce,24,43,55.8,41.1,69.6,Çok istenen,%56 · 43 ilanın 24'ünde,
Yerel,Geliştirici,egitim_ve_bolum,Eğitim ve bölüm,Bilgisayar Mühendisliği,25,43,58.1,43.3,71.6,Çok istenen,%58 · 43 ilanın 25'inde,
Yerel,Geliştirici,egitim_ve_bolum,Eğitim ve bölüm,Yazılım Mühendisliği,22,43,51.2,36.8,65.4,Çok istenen,%51 · 43 ilanın 22'sinde,
Yerel,Geliştirici,egitim_ve_bolum,Eğitim ve bölüm,Yönetim Bilişim Sistemleri,3,43,7.0,2.4,18.6,Az aranan,%7 · 43 ilanın 3'ünde,
Küresel,Mühendis,temel_teknik_araclar,Temel teknik araçlar ve diller,Python,15,34,44.1,28.9,60.5,Sık istenen,%44 · 34 ilanın 15'inde,Bu kapsam yalnızca 34 ilana dayanıyor; yüzdeler yaklaşık değerlerdir.
Küresel,Mühendis,temel_teknik_araclar,Temel teknik araçlar ve diller,TypeScript,15,34,44.1,28.9,60.5,Sık istenen,%44 · 34 ilanın 15'inde,Bu kapsam yalnızca 34 ilana dayanıyor; yüzdeler yaklaşık değerlerdir.
Küresel,Mühendis,temel_teknik_araclar,Temel teknik araçlar ve diller,Git,12,34,35.3,21.5,52.1,Sık istenen,%35 · 34 ilanın 12'sinde,Bu kapsam yalnızca 34 ilana dayanıyor; yüzdeler yaklaşık değerlerdir.
Küresel,Mühendis,is_odakli_araclar,"Framework, veritabanı ve araçlar",AWS,11,34,32.4,19.1,49.2,Sık istenen,%32 · 34 ilanın 11'inde,Bu kapsam yalnızca 34 ilana dayanıyor; yüzdeler yaklaşık değerlerdir.
Küresel,Mühendis,is_odakli_araclar,"Framework, veritabanı ve araçlar",Kubernetes,10,34,29.4,16.8,46.2,Sık istenen,%29 · 34 ilanın 10'unda,Bu kapsam yalnızca 34 ilana dayanıyor; yüzdeler yaklaşık değerlerdir.
Küresel,Mühendis,is_odakli_araclar,"Framework, veritabanı ve araçlar",React,9,34,26.5,14.6,43.1,Sık istenen,%26 · 34 ilanın 9'unda,Bu kapsam yalnızca 34 ilana dayanıyor; yüzdeler yaklaşık değerlerdir.
Küresel,Mühendis,is_odakli_araclar,"Framework, veritabanı ve araçlar",PostgreSQL,8,34,23.5,12.4,40.0,Fark yaratan,%24 · 34 ilanın 8'inde,Bu kapsam yalnızca 34 ilana dayanıyor; yüzdeler yaklaşık değerlerdir.
Küresel,Mühendis,metodoloji_ve_kavramlar,Metodoloji ve kavramlar,Code Review,8,34,23.5,12.4,40.0,Fark yaratan,%24 · 34 ilanın 8'inde,Bu kapsam yalnızca 34 ilana dayanıyor; yüzdeler yaklaşık değerlerdir.
Hepsi,Hepsi,temel_teknik_araclar,Temel teknik araçlar ve diller,Git,45,119,37.8,29.6,46.8,Sık istenen,%38 · 119 ilanın 45'inde,
Hepsi,Hepsi,temel_teknik_araclar,Temel teknik araçlar ve diller,Python,39,119,32.8,25.0,41.6,Sık istenen,%33 · 119 ilanın 39'unda,
Hepsi,Hepsi,temel_teknik_araclar,Temel teknik araçlar ve diller,SQL,37,119,31.1,23.5,39.9,Sık istenen,%31 · 119 ilanın 37'sinde,
Hepsi,Hepsi,temel_teknik_araclar,Temel teknik araçlar ve diller,Java,34,119,28.6,21.2,37.3,Sık istenen,%29 · 119 ilanın 34'ünde,
Hepsi,Hepsi,temel_teknik_araclar,Temel teknik araçlar ve diller,TypeScript,34,119,28.6,21.2,37.3,Sık istenen,%29 · 119 ilanın 34'ünde,
Hepsi,Hepsi,temel_teknik_araclar,Temel teknik araçlar ve diller,C#,30,119,25.2,18.3,33.7,Sık istenen,%25 · 119 ilanın 30'unda,
Hepsi,Hepsi,is_odakli_araclar,"Framework, veritabanı ve araçlar",PostgreSQL,30,119,25.2,18.3,33.7,Sık istenen,%25 · 119 ilanın 30'unda,
Hepsi,Hepsi,is_odakli_araclar,"Framework, veritabanı ve araçlar",Docker,28,119,23.5,16.8,31.9,Fark yaratan,%24 · 119 ilanın 28'inde,
Hepsi,Hepsi,is_odakli_araclar,"Framework, veritabanı ve araçlar",React,28,119,23.5,16.8,31.9,Fark yaratan,%24 · 119 ilanın 28'inde,
Hepsi,Hepsi,metodoloji_ve_kavramlar,Metodoloji ve kavramlar,OOP,31,119,26.1,19.0,34.6,Sık istenen,%26 · 119 ilanın 31'inde,
Hepsi,Hepsi,metodoloji_ve_kavramlar,Metodoloji ve kavramlar,CI/CD,30,119,25.2,18.3,33.7,Sık istenen,%25 · 119 ilanın 30'unda,
Hepsi,Hepsi,metodoloji_ve_kavramlar,Metodoloji ve kavramlar,REST API,30,119,25.2,18.3,33.7,Sık istenen,%25 · 119 ilanın 30'unda,
Hepsi,Hepsi,yabanci_dil,Yabancı dil,İngilizce,51,119,42.9,34.3,51.8,Sık istenen,%43 · 119 ilanın 51'inde,`;

