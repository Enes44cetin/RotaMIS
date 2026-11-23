"use server";

import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/auth/require-admin";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  bulkImportMarketSchema,
  type BulkImportMarketInput,
} from "@/lib/validation/admin-schemas";
import { slugifyTr } from "@/lib/admin/slugify";
import { logAdminAction } from "@/lib/admin/audit";

function formatMarketSummary(marketScope: string, totalPostings: number): string {
  const cleanScope =
    !marketScope || marketScope.toLowerCase() === "hepsi"
      ? "Sektör"
      : marketScope;
  return `${cleanScope} İlan Analizi · ${totalPostings} İş İlanı`;
}

function pickCareerIcon(slug: string): string {
  if (slug.includes("ticaret") || slug.includes("pazaryeri")) return "shopping-bag";
  if (slug.includes("yazilim") || slug.includes("developer") || slug.includes("gelistirici")) return "code-2";
  if (slug.includes("veri") || slug.includes("data")) return "bar-chart-3";
  if (slug.includes("siber") || slug.includes("guvenlik")) return "shield";
  if (slug.includes("erp")) return "boxes";
  if (slug.includes("urun") || slug.includes("product")) return "layers";
  if (slug.includes("proje")) return "kanban";
  return "briefcase";
}

export async function importMarketDataAction(rawInput: BulkImportMarketInput) {
  try {
    const session = await requireAdmin();
    const parsed = bulkImportMarketSchema.safeParse(rawInput);

    if (!parsed.success) {
      return {
        success: false,
        error:
          parsed.error.issues[0]?.message ||
          "Geçersiz veri formatı gönderildi.",
      };
    }

    const data = parsed.data;
    const adminClient = createAdminClient();
    const marketSummary = formatMarketSummary(data.marketScope, data.totalPostings);

    // 1. Kariyer Rotasını Belirle veya Yeni Oluştur
    let targetCareerId = data.careerPathId || "";
    let targetCareerName = data.newCareerNameTr || "Kariyer Rotası";

    if (data.mode === "new_career") {
      const nameTr = (data.newCareerNameTr || "").trim();
      if (nameTr.length < 2) {
        return {
          success: false,
          error: "Yeni kariyer rotası için geçerli bir isim giriniz.",
        };
      }
      const slug = slugifyTr(nameTr) || `career-${Date.now()}`;

      const [{ data: existingCareer }, { data: allCareers }] = await Promise.all([
        adminClient
          .from("career_paths")
          .select("id, name_tr")
          .eq("slug", slug)
          .maybeSingle(),
        adminClient
          .from("career_paths")
          .select("sort_order")
          .order("sort_order", { ascending: false })
          .limit(1),
      ]);

      const nextSortOrder =
        ((allCareers?.[0]?.sort_order as number | undefined) ?? 5) + 1;

      if (existingCareer) {
        targetCareerId = existingCareer.id;
        targetCareerName = existingCareer.name_tr;
        await adminClient
          .from("career_paths")
          .update({ is_active: true })
          .eq("id", targetCareerId);
      } else {
        const defaultDesc = slug.includes("ticaret")
          ? "Dijital pazaryeri operasyonlarını, kampanya ve kategori yönetimini, satış hunisi optimizasyonunu ve e-ticaret veri analitiğini uçtan uca yönetir."
          : `${nameTr} alanı için gerçek iş ilanı verileriyle oluşturulmuş kariyer rotası.`;

        const { data: createdCareer, error: createCareerErr } =
          await adminClient
            .from("career_paths")
            .insert({
              slug,
              name_tr: nameTr,
              name_en: nameTr,
              description_tr: data.newCareerDescriptionTr?.trim() || defaultDesc,
              description_en: nameTr,
              icon: pickCareerIcon(slug),
              is_active: true,
              sort_order: nextSortOrder,
            })
            .select("id, name_tr")
            .single();

        if (createCareerErr || !createdCareer) {
          return {
            success: false,
            error:
              "Yeni kariyer rotası oluşturulamadı: " +
              (createCareerErr?.message || ""),
          };
        }
        targetCareerId = createdCareer.id;
        targetCareerName = createdCareer.name_tr;
      }

      // Sektör meta alanlarını güncelle
      await adminClient
        .from("career_paths")
        .update({
          market_summary: marketSummary,
          total_postings: data.totalPostings,
          market_scope: data.marketScope === "Hepsi" ? "Yerel" : data.marketScope,
          scope_warning: data.scopeWarning,
          is_active: true,
        })
        .eq("id", targetCareerId);
    } else {
      if (!targetCareerId) {
        return {
          success: false,
          error: "Lütfen hedef kariyer rotasını seçin.",
        };
      }
      const { data: existingCareer } = await adminClient
        .from("career_paths")
        .select("id, name_tr, slug")
        .eq("id", targetCareerId)
        .single();

      if (!existingCareer) {
        return {
          success: false,
          error: "Seçilen kariyer rotası bulunamadı.",
        };
      }
      targetCareerName = existingCareer.name_tr;

      // ÜZERİNE YAZMA KALKANI (Overwrite Guard):
      // Mevcut bir mesleğin çekirdek yetkinlikleriyle hiçbir ortak noktası olmayan bir CSV
      // yanlışlıkla seçili mesleğin üzerine yazılıyorsa açık onay olmadan engelle.
      if (!data.confirmOverwrite) {
        const { data: currentCareerReqs } = await adminClient
          .from("career_path_skill_requirements")
          .select("skill_id, is_radar_axis, skills(slug, name_tr)")
          .eq("career_path_id", targetCareerId);

        if (currentCareerReqs && currentCareerReqs.length >= 3) {
          const existingSlugs = new Set<string>();
          for (const row of currentCareerReqs) {
            const sk = row.skills as unknown as { slug?: string } | null;
            if (sk?.slug) existingSlugs.add(sk.slug.toLowerCase());
          }

          const incomingRadarSlugs = data.skills
            .filter((s) => s.isRadarAxis)
            .map((s) => slugifyTr(s.slug || s.nameTr));

          const radarOverlapCount = incomingRadarSlugs.filter((s) =>
            existingSlugs.has(s)
          ).length;

          const incomingAllSlugs = data.skills.map((s) =>
            slugifyTr(s.slug || s.nameTr)
          );
          const totalOverlapCount = incomingAllSlugs.filter((s) =>
            existingSlugs.has(s)
          ).length;

          // Eğer 6 radar ekseninden hiçbiri mevcut meslekte yoksa veya toplam örtüşme %15'in altındaysa uyar
          if (
            existingSlugs.size >= 5 &&
            (radarOverlapCount === 0 ||
              totalOverlapCount / Math.max(1, existingSlugs.size) < 0.15)
          ) {
            const incomingTopNames = data.skills
              .filter((s) => s.isRadarAxis)
              .slice(0, 3)
              .map((s) => s.nameTr)
              .join(", ");

            return {
              success: false,
              requiresConfirmation: true,
              error: `Uyumsuzluk Kalkanı: Yüklenen dosyadaki çekirdek yetkinlikler (${incomingTopNames}) seçili olan "${targetCareerName}" mesleği ile örtüşmüyor. Yeni bir meslek eklemek için lütfen "+ Yeni Meslek Ekle" seçeneğini kullanın.`,
            };
          }
        }
      }

      await adminClient
        .from("career_paths")
        .update({
          market_summary: marketSummary,
          total_postings: data.totalPostings,
          market_scope: data.marketScope === "Hepsi" ? "Yerel" : data.marketScope,
          scope_warning: data.scopeWarning,
        })
        .eq("id", targetCareerId);
    }

    // 2. Mevcut Becerileri Çek ve Eşleştir / Eksikleri Oluştur
    const { data: existingSkills } = await adminClient
      .from("skills")
      .select("id, slug, name_tr, prompt_tr");

    const skillBySlug = new Map<string, { id: string; prompt_tr: string | null }>();
    const skillByName = new Map<string, { id: string; prompt_tr: string | null }>();

    for (const sk of existingSkills || []) {
      const info = { id: sk.id, prompt_tr: (sk as { prompt_tr?: string | null }).prompt_tr ?? null };
      skillBySlug.set(sk.slug.toLowerCase(), info);
      skillByName.set(sk.name_tr.trim().toLowerCase(), info);
    }

    let createdSkillsCount = 0;
    const resolvedItems: Array<{
      skill_id: string;
      required_level: number;
      importance: number;
      is_radar_axis: boolean;
      axis_order: number | null;
      axis_label_tr: string | null;
      demand_pct: number;
      mention_count: number;
      total_postings: number;
      priority_label: string;
      display_badge: string;
      is_core_checkup: boolean;
    }> = [];

    const seenSkillIds = new Set<string>();

    for (let i = 0; i < data.skills.length; i++) {
      const item = data.skills[i];
      const normSlug = slugifyTr(item.slug || item.nameTr) || `skill-${i}`;
      const normName = item.nameTr.trim().toLowerCase();

      const matchedSkill =
        skillBySlug.get(normSlug) ||
        skillBySlug.get(item.slug.toLowerCase()) ||
        skillByName.get(normName);

      let skillId = matchedSkill?.id;

      if (!skillId) {
        // Yeni beceri oluştur
        const { data: newSkill, error: skillErr } = await adminClient
          .from("skills")
          .insert({
            slug: normSlug,
            category: item.category,
            name_tr: item.nameTr.trim(),
            name_en: item.nameTr.trim(),
            description_tr: item.displayBadge
              ? `Sektör talebi: ${item.displayBadge} (${item.priorityLabel})`
              : `${targetCareerName} sektörel yetkinliği`,
            icon:
              item.category === "technical"
                ? "code"
                : item.category === "business"
                ? "workflow"
                : "message-circle",
            is_active: true,
            sort_order: 30 + i,
          })
          .select("id")
          .single();

        if (!skillErr && newSkill) {
          const createdId = newSkill.id as string;
          skillId = createdId;
          const info = { id: createdId, prompt_tr: item.promptTr ?? null };
          skillBySlug.set(normSlug, info);
          skillByName.set(normName, info);
          createdSkillsCount++;

          if (item.promptTr) {
            await adminClient
              .from("skills")
              .update({
                prompt_tr: item.promptTr,
                market_category: item.marketCategory || null,
              })
              .eq("id", skillId);
          }
        }
      } else {
        // Mevcut ortak becerinin (örn. İleri Excel, SQL, İngilizce) özel sorusunu bozma;
        // yalnızca sorusu yoksa veya eski hatalı "yazılım geliştirme süreçlerinde" şablonuysa güncelle.
        const existingPrompt = matchedSkill?.prompt_tr || "";
        const shouldRefreshPrompt =
          !existingPrompt ||
          existingPrompt.includes("İş ve yazılım geliştirme süreçlerinde") ||
          existingPrompt.startsWith("Sektör ilanlarının %");

        await adminClient
          .from("skills")
          .update({
            is_active: true,
            ...(shouldRefreshPrompt && item.promptTr
              ? { prompt_tr: item.promptTr }
              : {}),
          })
          .eq("id", skillId);
      }

      if (skillId && !seenSkillIds.has(skillId)) {
        seenSkillIds.add(skillId);
        resolvedItems.push({
          skill_id: skillId,
          required_level: item.requiredLevel,
          importance: item.importance,
          is_radar_axis: item.isRadarAxis,
          axis_order: item.isRadarAxis ? item.axisOrder || i + 1 : null,
          axis_label_tr: item.axisLabelTr || item.nameTr,
          demand_pct: item.demandPct,
          mention_count: item.mentionCount,
          total_postings: item.totalPostings,
          priority_label: item.priorityLabel,
          display_badge: item.displayBadge,
          is_core_checkup: item.isCoreCheckup,
        });
      }
    }

    // 3. Eğer hiçbir radar ekseni seçilmediyse en yüksek yüzdeli ilk 6 tanesini otomatik seç
    const currentAxes = resolvedItems.filter((r) => r.is_radar_axis);
    if (currentAxes.length === 0) {
      resolvedItems.slice(0, 6).forEach((r, idx) => {
        r.is_radar_axis = true;
        r.axis_order = idx + 1;
      });
    } else {
      // Sıra numaralarını 1..N olarak normalize et
      currentAxes
        .sort((a, b) => (a.axis_order ?? 99) - (b.axis_order ?? 99))
        .forEach((r, idx) => {
          r.axis_order = idx + 1;
        });
    }

    // 4. Önceki matrisi yedekle (Rollback desteği için)
    const { data: prevReqs } = await adminClient
      .from("career_path_skill_requirements")
      .select("*")
      .eq("career_path_id", targetCareerId);

    // 5. Matrisi güncelle
    await adminClient
      .from("career_path_skill_requirements")
      .delete()
      .eq("career_path_id", targetCareerId);

    // Önce yeni sektörel kolonlarla eklemeyi dene, eğer Migration 13 henüz çalıştırılmadıysa temel kolonlarla ekle
    const fullRows = resolvedItems.map((r) => ({
      career_path_id: targetCareerId,
      skill_id: r.skill_id,
      required_level: r.required_level,
      importance: r.importance,
      is_radar_axis: r.is_radar_axis,
      axis_order: r.axis_order,
      axis_label_tr: r.axis_label_tr,
      demand_pct: r.demand_pct,
      mention_count: r.mention_count,
      total_postings: r.total_postings,
      priority_label: r.priority_label,
      display_badge: r.display_badge,
      is_core_checkup: r.is_core_checkup,
      data_source: "market_import",
    }));

    const { error: insertFullErr } = await adminClient
      .from("career_path_skill_requirements")
      .insert(fullRows);

    if (insertFullErr) {
      // Fallback: Temel kolonlarla ekle
      const basicRows = resolvedItems.map((r) => ({
        career_path_id: targetCareerId,
        skill_id: r.skill_id,
        required_level: r.required_level,
        importance: r.importance,
        data_source: "market_import",
      }));
      const { error: insertBasicErr } = await adminClient
        .from("career_path_skill_requirements")
        .insert(basicRows);

      if (insertBasicErr) {
        return {
          success: false,
          error: "Matris kaydedilirken hata oluştu: " + insertBasicErr.message,
        };
      }
    }

    const radarCount = resolvedItems.filter((r) => r.is_radar_axis).length;

    // 6. Toplu yükleme geçmişi (market_import_batches) ve Audit Log kaydı
    await adminClient.from("market_import_batches").insert({
      career_path_id: targetCareerId,
      file_name: data.fileName,
      market_scope: data.marketScope,
      role_filter: data.roleFilter,
      total_postings: data.totalPostings,
      imported_skills_count: resolvedItems.length,
      radar_axes_count: radarCount,
      scope_warning: data.scopeWarning,
      summary: {
        career_name: targetCareerName,
        created_skills: createdSkillsCount,
        total_skills: resolvedItems.length,
        radar_axes: radarCount,
      },
      previous_snapshot: prevReqs || [],
      created_by: session.user.id,
    });

    await logAdminAction({
      action: "bulk_market_import",
      entityType: "matrix",
      entityId: targetCareerId,
      details: {
        career_name: targetCareerName,
        file_name: data.fileName,
        market_scope: data.marketScope,
        role_filter: data.roleFilter,
        total_postings: data.totalPostings,
        imported_skills_count: resolvedItems.length,
        created_skills_count: createdSkillsCount,
        radar_axes_count: radarCount,
      },
      adminId: session.user.id,
    });

    revalidatePath("/admin");
    revalidatePath("/admin/matrix");
    revalidatePath("/admin/skills");
    revalidatePath("/admin/career-paths");
    revalidatePath("/admin/import");
    revalidatePath("/onboarding");
    revalidatePath("/dashboard");

    return {
      success: true,
      careerPathId: targetCareerId,
      careerName: targetCareerName,
      importedCount: resolvedItems.length,
      createdSkillsCount,
      radarCount,
    };
  } catch (err: unknown) {
    const msg =
      err instanceof Error
        ? err.message
        : "Toplu veri yükleme sırasında beklenmeyen bir hata oluştu.";
    return { success: false, error: msg };
  }
}

const CANONICAL_DEV_REQUIREMENTS: Array<{
  slug: string;
  required_level: number;
  importance: number;
  is_radar_axis: boolean;
  axis_order: number | null;
  axis_label_tr: string;
  demand_pct: number;
  mention_count: number;
  total_postings: number;
  priority_label: string;
  display_badge: string;
  is_core_checkup: boolean;
}> = [
  { slug: "sql", required_level: 5, importance: 3, is_radar_axis: true, axis_order: 1, axis_label_tr: "SQL & Veritabanı", demand_pct: 58.1, mention_count: 25, total_postings: 43, priority_label: "Çok istenen", display_badge: "%58 · 43 ilanın 25'inde", is_core_checkup: true },
  { slug: "git", required_level: 4, importance: 3, is_radar_axis: true, axis_order: 2, axis_label_tr: "Git & Versiyon", demand_pct: 51.2, mention_count: 22, total_postings: 43, priority_label: "Çok istenen", display_badge: "%51 · 43 ilanın 22'sinde", is_core_checkup: true },
  { slug: "dotnet-csharp", required_level: 4, importance: 3, is_radar_axis: true, axis_order: 3, axis_label_tr: ".NET & C#", demand_pct: 46.5, mention_count: 20, total_postings: 43, priority_label: "Sık istenen", display_badge: "%47 · 43 ilanın 20'sinde", is_core_checkup: true },
  { slug: "rest-api", required_level: 4, importance: 3, is_radar_axis: true, axis_order: 4, axis_label_tr: "REST API", demand_pct: 44.2, mention_count: 19, total_postings: 43, priority_label: "Sık istenen", display_badge: "%44 · 43 ilanın 19'unda", is_core_checkup: true },
  { slug: "oop-solid", required_level: 4, importance: 3, is_radar_axis: true, axis_order: 5, axis_label_tr: "OOP & Mimari", demand_pct: 32.6, mention_count: 14, total_postings: 43, priority_label: "Sık istenen", display_badge: "%33 · 43 ilanın 14'ünde", is_core_checkup: true },
  { slug: "docker-cicd", required_level: 3, importance: 2, is_radar_axis: true, axis_order: 6, axis_label_tr: "Docker & CI/CD", demand_pct: 30.2, mention_count: 13, total_postings: 43, priority_label: "Sık istenen", display_badge: "%30 · 43 ilanın 13'ünde", is_core_checkup: true },
  { slug: "english", required_level: 4, importance: 3, is_radar_axis: false, axis_order: null, axis_label_tr: "İngilizce", demand_pct: 55.8, mention_count: 24, total_postings: 43, priority_label: "Çok istenen", display_badge: "%56 · 43 ilanın 24'ünde", is_core_checkup: true },
  { slug: "java-spring", required_level: 3, importance: 2, is_radar_axis: false, axis_order: null, axis_label_tr: "Java & Spring", demand_pct: 32.6, mention_count: 14, total_postings: 43, priority_label: "Sık istenen", display_badge: "%33 · 43 ilanın 14'ünde", is_core_checkup: true },
  { slug: "agile-scrum", required_level: 3, importance: 2, is_radar_axis: false, axis_order: null, axis_label_tr: "Agile & Scrum", demand_pct: 27.9, mention_count: 12, total_postings: 43, priority_label: "Sık istenen", display_badge: "%28 · 43 ilanın 12'sinde", is_core_checkup: true },
  { slug: "microservices-messaging", required_level: 3, importance: 2, is_radar_axis: false, axis_order: null, axis_label_tr: "Mikroservis & MQ", demand_pct: 27.9, mention_count: 12, total_postings: 43, priority_label: "Sık istenen", display_badge: "%28 · 43 ilanın 12'sinde", is_core_checkup: true },
  { slug: "javascript-ts", required_level: 3, importance: 2, is_radar_axis: false, axis_order: null, axis_label_tr: "JS / TS & React", demand_pct: 25.6, mention_count: 11, total_postings: 43, priority_label: "Sık istenen", display_badge: "%26 · 43 ilanın 11'inde", is_core_checkup: true },
  { slug: "testing-quality", required_level: 3, importance: 2, is_radar_axis: false, axis_order: null, axis_label_tr: "Unit Test & Kalite", demand_pct: 20.9, mention_count: 9, total_postings: 43, priority_label: "Fark yaratan", display_badge: "%21 · 43 ilanın 9'unda", is_core_checkup: true },
  { slug: "python", required_level: 3, importance: 2, is_radar_axis: false, axis_order: null, axis_label_tr: "Python", demand_pct: 20.9, mention_count: 9, total_postings: 43, priority_label: "Fark yaratan", display_badge: "%21 · 43 ilanın 9'unda", is_core_checkup: false },
];

/**
 * Canlı veritabanında Yazılım Geliştirici'nin üzerine yazılmış olan E-Ticaret Uzmanı verilerini
 * yeni "E-Ticaret Uzmanı" kariyer rotasına taşır ve Yazılım Geliştirici'yi orijinal 12 konulu
 * (43 iş ilanı analizi) sağlıklı haline geri döndürür.
 */
export async function separateEcommerceAndRestoreDeveloperAction() {
  try {
    const session = await requireAdmin();
    const adminClient = createAdminClient();

    // 1. Yazılım Geliştirici rotasını bul
    const { data: devCareer } = await adminClient
      .from("career_paths")
      .select("id, name_tr, slug, total_postings")
      .eq("slug", "software-developer")
      .maybeSingle();

    if (!devCareer) {
      return {
        success: false,
        error: "Yazılım Geliştirici (software-developer) rotası bulunamadı.",
      };
    }

    // 2. E-Ticaret Uzmanı rotasını oluştur veya aktif hale getir
    const ecommerceSlug = "e-ticaret-uzmani";
    let ecommerceCareerId = "";

    const { data: existingEcommerce } = await adminClient
      .from("career_paths")
      .select("id")
      .eq("slug", ecommerceSlug)
      .maybeSingle();

    if (existingEcommerce) {
      ecommerceCareerId = existingEcommerce.id;
      await adminClient
        .from("career_paths")
        .update({
          name_tr: "E-Ticaret Uzmanı",
          name_en: "E-Commerce Specialist",
          description_tr:
            "Dijital pazaryeri operasyonlarını, kampanya ve kategori yönetimini, satış hunisi optimizasyonunu ve e-ticaret veri analitiğini uçtan uca yönetir.",
          icon: "shopping-bag",
          is_active: true,
          market_summary: "Sektör İlan Analizi · 50 İş İlanı",
          total_postings: 50,
          market_scope: "Yerel",
        })
        .eq("id", ecommerceCareerId);
    } else {
      const { data: createdEcom, error: ecomErr } = await adminClient
        .from("career_paths")
        .insert({
          slug: ecommerceSlug,
          name_tr: "E-Ticaret Uzmanı",
          name_en: "E-Commerce Specialist",
          description_tr:
            "Dijital pazaryeri operasyonlarını, kampanya ve kategori yönetimini, satış hunisi optimizasyonunu ve e-ticaret veri analitiğini uçtan uca yönetir.",
          description_en:
            "Manages digital marketplace operations, campaign and category management, sales funnel optimization, and e-commerce analytics.",
          icon: "shopping-bag",
          sort_order: 6,
          is_active: true,
          market_summary: "Sektör İlan Analizi · 50 İş İlanı",
          total_postings: 50,
          market_scope: "Yerel",
        })
        .select("id")
        .single();

      if (ecomErr || !createdEcom) {
        return {
          success: false,
          error:
            "E-Ticaret Uzmanı rotası oluşturulamadı: " +
            (ecomErr?.message || ""),
        };
      }
      ecommerceCareerId = createdEcom.id;
    }

    // 3. Yazılım Geliştirici üzerindeki mevcut yetkinlikleri kontrol et
    const { data: currentDevReqs } = await adminClient
      .from("career_path_skill_requirements")
      .select("*, skills(slug)")
      .eq("career_path_id", devCareer.id);

    const devCoreSlugs = new Set(CANONICAL_DEV_REQUIREMENTS.map((r) => r.slug));
    const hasNonDevSkillsOnDev = (currentDevReqs || []).some((r) => {
      const sk = r.skills as unknown as { slug?: string } | null;
      return sk?.slug && !devCoreSlugs.has(sk.slug);
    });

    let movedCount = 0;

    if (hasNonDevSkillsOnDev && currentDevReqs && currentDevReqs.length > 0) {
      // İlan yüzdesine ve radar ekseni önceliğine göre sırala; ilk 12 tanesini çekirdek check-up (is_core_checkup = true) yap
      const sortedEcomReqs = [...currentDevReqs].sort((a, b) => {
        if (Boolean(a.is_radar_axis) !== Boolean(b.is_radar_axis)) {
          return a.is_radar_axis ? -1 : 1;
        }
        if (a.is_radar_axis && b.is_radar_axis) {
          return (a.axis_order ?? 99) - (b.axis_order ?? 99);
        }
        return Number(b.demand_pct ?? 0) - Number(a.demand_pct ?? 0);
      });

      await adminClient
        .from("career_path_skill_requirements")
        .delete()
        .eq("career_path_id", ecommerceCareerId);

      const ecomRows = sortedEcomReqs.map((r, idx) => ({
        career_path_id: ecommerceCareerId,
        skill_id: r.skill_id,
        required_level: r.required_level,
        importance: r.importance,
        is_radar_axis: Boolean(r.is_radar_axis),
        axis_order: r.is_radar_axis ? r.axis_order : null,
        axis_label_tr: r.axis_label_tr,
        demand_pct: r.demand_pct,
        mention_count: r.mention_count,
        total_postings: r.total_postings || 50,
        priority_label: r.priority_label,
        display_badge: r.display_badge,
        is_core_checkup: Boolean(r.is_radar_axis) || idx < 12,
        data_source: "market_import",
      }));

      const { error: moveErr } = await adminClient
        .from("career_path_skill_requirements")
        .insert(ecomRows);

      if (moveErr) {
        return {
          success: false,
          error: "E-Ticaret yetkinlikleri taşınırken hata: " + moveErr.message,
        };
      }
      movedCount = ecomRows.length;

      // Batch geçmişindeki E-Ticaret kaydını E-Ticaret Uzmanı'na bağla
      await adminClient
        .from("market_import_batches")
        .update({
          career_path_id: ecommerceCareerId,
          summary: {
            career_name: "E-Ticaret Uzmanı",
            total_skills: movedCount,
            radar_axes: ecomRows.filter((x) => x.is_radar_axis).length,
          },
        })
        .eq("career_path_id", devCareer.id)
        .eq("total_postings", 50);
    }

    // 4. Yazılım Geliştirici'yi orijinal 13 yazılım yetkinliğine ve 43 ilana geri yükle
    const { data: allSkills } = await adminClient
      .from("skills")
      .select("id, slug, name_tr, prompt_tr");

    const skillIdBySlug = new Map<string, string>();
    for (const sk of allSkills || []) {
      skillIdBySlug.set(sk.slug, sk.id);
    }

    await adminClient
      .from("career_path_skill_requirements")
      .delete()
      .eq("career_path_id", devCareer.id);

    const restoredDevRows = CANONICAL_DEV_REQUIREMENTS.map((item) => {
      const sid = skillIdBySlug.get(item.slug);
      if (!sid) return null;
      return {
        career_path_id: devCareer.id,
        skill_id: sid,
        required_level: item.required_level,
        importance: item.importance,
        is_radar_axis: item.is_radar_axis,
        axis_order: item.axis_order,
        axis_label_tr: item.axis_label_tr,
        demand_pct: item.demand_pct,
        mention_count: item.mention_count,
        total_postings: item.total_postings,
        priority_label: item.priority_label,
        display_badge: item.display_badge,
        is_core_checkup: item.is_core_checkup,
        data_source: "market_import",
      };
    }).filter((x): x is NonNullable<typeof x> => x !== null);

    await adminClient
      .from("career_path_skill_requirements")
      .insert(restoredDevRows);

    await adminClient
      .from("career_paths")
      .update({
        name_tr: "Yazılım Geliştirici",
        description_tr:
          "Kurumsal web, backend, veritabanı ve mikroservis mimarilerinde uçtan uca yazılım çözümleri geliştirir.",
        icon: "code-2",
        is_active: true,
        market_summary:
          "Yerel & Küresel İlan Analizi · 43 Yerel / 119 Toplam İlan",
        total_postings: 43,
        market_scope: "Yerel",
        scope_warning: null,
      })
      .eq("id", devCareer.id);

    // 5. E-Ticaret becerilerindeki "İş ve yazılım geliştirme süreçlerinde..." soru kalıbını temizle
    for (const sk of allSkills || []) {
      const p = (sk as { prompt_tr?: string | null }).prompt_tr || "";
      if (sk.slug === "excel") {
        await adminClient
          .from("skills")
          .update({
            prompt_tr:
              "Kurumsal raporlama için ileri Excel (Pivot, Power Query, formüller) ile veri temizleme ve analiz yapma düzeyin nedir?",
          })
          .eq("id", sk.id);
      } else if (p.includes("İş ve yazılım geliştirme süreçlerinde ")) {
        await adminClient
          .from("skills")
          .update({
            prompt_tr: p.replace(
              "İş ve yazılım geliştirme süreçlerinde ",
              "İş süreçlerinde ve sektörel uygulamalarda "
            ),
          })
          .eq("id", sk.id);
      }
    }

    await logAdminAction({
      action: "separate_ecommerce_and_restore_developer",
      entityType: "career_path",
      entityId: ecommerceCareerId,
      details: {
        restored_developer_skills: restoredDevRows.length,
        moved_ecommerce_skills: movedCount,
      },
      adminId: session.user.id,
    });

    revalidatePath("/admin");
    revalidatePath("/admin/import");
    revalidatePath("/admin/career-paths");
    revalidatePath("/admin/matrix");
    revalidatePath("/admin/skills");
    revalidatePath("/onboarding");
    revalidatePath("/dashboard");

    return {
      success: true,
      movedCount,
      restoredDevCount: restoredDevRows.length,
      ecommerceCareerId,
    };
  } catch (err: unknown) {
    const msg =
      err instanceof Error
        ? err.message
        : "Meslek verileri ayrıştırılırken beklenmeyen bir hata oluştu.";
    return { success: false, error: msg };
  }
}
