-- =========================================================
-- 16_separate_ecommerce_and_restore_developer.sql
-- RotaMIS - Canlı Veritabanı Temizliği:
-- 1) Yazılım Geliştirici üzerine yazılmış olan E-Ticaret Uzmanı yetkinliklerini
--    yeni oluşturulan "E-Ticaret Uzmanı" (e-ticaret-uzmani) kariyer rotasına taşır.
-- 2) "Yazılım Geliştirici" (software-developer) rotasını orijinal 12 çekirdek konusu
--    ve 43 İş İlanı Analizi durumuna eksiksiz geri döndürür.
-- 3) E-Ticaret becerilerindeki "İş ve yazılım geliştirme süreçlerinde..." soru kalıbını temizler.
-- Çalıştırma: Supabase SQL Editor'de güvenle çalıştırılabilir (idempotent).
-- =========================================================

do $$
declare
  v_dev_id          uuid;
  v_ecom_id         uuid;
  v_non_dev_count   int := 0;
begin
  -- 1. Yazılım Geliştirici ID'sini bul
  select id into v_dev_id
    from public.career_paths
   where slug = 'software-developer';

  -- 2. "E-Ticaret Uzmanı" kariyer rotasını oluştur veya aktif hale getir
  insert into public.career_paths (
    slug,
    name_tr,
    name_en,
    description_tr,
    description_en,
    icon,
    sort_order,
    is_active,
    market_summary,
    total_postings,
    market_scope
  ) values (
    'e-ticaret-uzmani',
    'E-Ticaret Uzmanı',
    'E-Commerce Specialist',
    'Dijital pazaryeri operasyonlarını, kampanya ve kategori yönetimini, satış hunisi optimizasyonunu ve e-ticaret veri analitiğini uçtan uca yönetir.',
    'Manages digital marketplace operations, campaign and category management, sales funnel optimization, and e-commerce analytics.',
    'shopping-bag',
    6,
    true,
    'Sektör İlan Analizi · 50 İş İlanı',
    50,
    'Yerel'
  )
  on conflict (slug) do update
    set name_tr        = excluded.name_tr,
        description_tr = excluded.description_tr,
        icon           = excluded.icon,
        is_active      = true,
        market_summary = excluded.market_summary,
        total_postings = excluded.total_postings,
        market_scope   = excluded.market_scope
  returning id into v_ecom_id;

  -- 3. Eğer Yazılım Geliştirici üzerinde yazılım dışı (E-Ticaret) yetkinlikleri duruyorsa,
  --    bunları E-Ticaret Uzmanı rotasına taşı ve ilk 12 yetkinliği çekirdek Check-Up konusu yap
  if v_dev_id is not null and v_ecom_id is not null then
    select count(*) into v_non_dev_count
      from public.career_path_skill_requirements cpsr
      join public.skills s on s.id = cpsr.skill_id
     where cpsr.career_path_id = v_dev_id
       and s.slug not in (
         'sql', 'git', 'dotnet-csharp', 'rest-api', 'oop-solid', 'docker-cicd',
         'english', 'java-spring', 'agile-scrum', 'microservices-messaging',
         'javascript-ts', 'python', 'testing-quality'
       );

    if v_non_dev_count > 0 then
      delete from public.career_path_skill_requirements
       where career_path_id = v_ecom_id;

      with ranked_ecom as (
        select
          cpsr.skill_id,
          cpsr.required_level,
          cpsr.importance,
          cpsr.is_radar_axis,
          cpsr.axis_order,
          cpsr.axis_label_tr,
          cpsr.demand_pct,
          cpsr.mention_count,
          coalesce(cpsr.total_postings, 50) as total_postings,
          cpsr.priority_label,
          cpsr.display_badge,
          row_number() over (
            order by
              case when cpsr.is_radar_axis then 0 else 1 end asc,
              coalesce(cpsr.axis_order, 99) asc,
              coalesce(cpsr.demand_pct, 0) desc,
              cpsr.importance desc
          ) as rn
        from public.career_path_skill_requirements cpsr
        where cpsr.career_path_id = v_dev_id
      )
      insert into public.career_path_skill_requirements (
        career_path_id,
        skill_id,
        required_level,
        importance,
        is_radar_axis,
        axis_order,
        axis_label_tr,
        demand_pct,
        mention_count,
        total_postings,
        priority_label,
        display_badge,
        is_core_checkup,
        data_source
      )
      select
        v_ecom_id,
        r.skill_id,
        r.required_level,
        r.importance,
        r.is_radar_axis,
        r.axis_order,
        r.axis_label_tr,
        r.demand_pct,
        r.mention_count,
        r.total_postings,
        r.priority_label,
        r.display_badge,
        (r.is_radar_axis or r.rn <= 12) as is_core_checkup,
        'market_import'
      from ranked_ecom r;

      -- Batch geçmişindeki 50 ilanlık E-Ticaret kaydını E-Ticaret Uzmanı'na bağla
      update public.market_import_batches
         set career_path_id = v_ecom_id,
             summary = jsonb_set(coalesce(summary, '{}'::jsonb), '{career_name}', '"E-Ticaret Uzmanı"'::jsonb)
       where career_path_id = v_dev_id
         and total_postings = 50;
    end if;

    -- 4. Yazılım Geliştirici rotasını orijinal 13 yazılım yetkinliğine (12 çekirdek konu + 43 ilan) geri yükle
    delete from public.career_path_skill_requirements
     where career_path_id = v_dev_id;

    insert into public.career_path_skill_requirements (
      career_path_id, skill_id, required_level, importance,
      is_radar_axis, axis_order, axis_label_tr,
      demand_pct, mention_count, total_postings, priority_label, display_badge,
      is_core_checkup, data_source
    )
    select
      v_dev_id,
      s.id,
      v.req_lvl,
      v.imp,
      v.is_axis,
      v.ax_order,
      v.ax_label,
      v.pct,
      v.cnt,
      43,
      v.prio,
      v.badge,
      v.is_core,
      'market_import'
    from (values
      -- 6 ANA RADAR EKSENİ
      ('sql',                     5, 3, true,  1, 'SQL & Veritabanı',     58.1, 25, 'Çok istenen',  '%58 · 43 ilanın 25''inde', true),
      ('git',                     4, 3, true,  2, 'Git & Versiyon',       51.2, 22, 'Çok istenen',  '%51 · 43 ilanın 22''sinde', true),
      ('dotnet-csharp',           4, 3, true,  3, '.NET & C#',            46.5, 20, 'Sık istenen',  '%47 · 43 ilanın 20''sinde', true),
      ('rest-api',                4, 3, true,  4, 'REST API',             44.2, 19, 'Sık istenen',  '%44 · 43 ilanın 19''unda',  true),
      ('oop-solid',               4, 3, true,  5, 'OOP & Mimari',         32.6, 14, 'Sık istenen',  '%33 · 43 ilanın 14''ünde',  true),
      ('docker-cicd',             3, 2, true,  6, 'Docker & CI/CD',       30.2, 13, 'Sık istenen',  '%30 · 43 ilanın 13''ünde',  true),
      -- TAMAMLAYICI SEKTÖREL YETKİNLİKLER (6 Çekirdek + 1 İkincil = Toplam 12 Check-Up Konusu)
      ('english',                 4, 3, false, null, 'İngilizce',         55.8, 24, 'Çok istenen',  '%56 · 43 ilanın 24''ünde',  true),
      ('java-spring',             3, 2, false, null, 'Java & Spring',     32.6, 14, 'Sık istenen',  '%33 · 43 ilanın 14''ünde',  true),
      ('agile-scrum',             3, 2, false, null, 'Agile & Scrum',     27.9, 12, 'Sık istenen',  '%28 · 43 ilanın 12''sinde', true),
      ('microservices-messaging', 3, 2, false, null, 'Mikroservis & MQ',  27.9, 12, 'Sık istenen',  '%28 · 43 ilanın 12''sinde', true),
      ('javascript-ts',           3, 2, false, null, 'JS / TS & React',   25.6, 11, 'Sık istenen',  '%26 · 43 ilanın 11''inde',  true),
      ('testing-quality',         3, 2, false, null, 'Unit Test & Kalite',20.9,  9, 'Fark yaratan', '%21 · 43 ilanın 9''unda',   true),
      ('python',                  3, 2, false, null, 'Python',            20.9,  9, 'Fark yaratan', '%21 · 43 ilanın 9''unda',   false)
    ) as v(slug, req_lvl, imp, is_axis, ax_order, ax_label, pct, cnt, prio, badge, is_core)
    join public.skills s on s.slug = v.slug;

    update public.career_paths
       set name_tr        = 'Yazılım Geliştirici',
           description_tr = 'Kurumsal web, backend, veritabanı ve mikroservis mimarilerinde uçtan uca yazılım çözümleri geliştirir.',
           icon           = 'code-2',
           is_active      = true,
           market_summary = 'Yerel & Küresel İlan Analizi · 43 Yerel / 119 Toplam İlan',
           total_postings = 43,
           market_scope   = 'Yerel',
           scope_warning  = null
     where id = v_dev_id;
  end if;

  -- 5. Becerilerdeki hatalı "İş ve yazılım geliştirme süreçlerinde..." soru kalıbını temizle
  update public.skills
     set prompt_tr = replace(
       prompt_tr,
       'İş ve yazılım geliştirme süreçlerinde ',
       'İş süreçlerinde ve sektörel uygulamalarda '
     )
   where prompt_tr like '%İş ve yazılım geliştirme süreçlerinde %';

  update public.skills
     set prompt_tr = 'Kurumsal raporlama için ileri Excel (Pivot, Power Query, formüller) ile veri temizleme ve analiz yapma düzeyin nedir?'
   where slug = 'excel';
end $$;
