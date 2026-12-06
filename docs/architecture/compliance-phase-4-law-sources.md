# Compliance Phase 4: where every number of law comes from

Each Statute or Agreement parameter seeded in Phase 4 is listed here with the text it was
checked against. A number that could not be confirmed from the official text (or, where that
was unreachable, a verbatim copy of it) is **not seeded**. It is listed under "Not confirmed"
and has a row in `docs/things-we-flag.md`.

Checked 2026-12-05.

## Vietnam: Labour Code No. 45/2019/QH14 (in force 1 January 2021)

Source read: the verbatim Vietnamese text as reproduced on caselaw.vn. The national legal
database (vbpl.vn) and thuvienphapluat.vn could not be fetched from here (a JavaScript shell
and HTTP 403). **caselaw.vn is a third-party host.** Re-check each article against vbpl.vn
before a real Vietnamese tenant goes live (flag row).

| Article | What it says | Seeded as |
|---|---|---|
| Art 105(1) | Normal hours are at most 8 a day and 48 a week. | `V8_OVERTIME_CAP.normal_daily_minutes` 480, `normal_weekly_minutes` 2880 |
| Art 105(2) | An employer may set hours by the day or by the week. By the week, normal hours are at most 10 a day and 48 a week. | Not seeded: the by-week scheme is a per-employer choice. The Statute set models the by-day scheme. |
| Art 106 | Night work is from 22:00 to 06:00. | `V8_NIGHT_MEAL_BREAK.night_start_minute` 1320, `night_end_minute` 360 |
| Art 107(2)(a) | Overtime needs the employee's consent. | `V8_OVERTIME_CAP.requires_consent` true (consent kind `overtime`) |
| Art 107(2)(b) | Overtime is at most 50% of normal daily hours. Under the by-week scheme, normal hours plus overtime are at most 12 a day. At most 40 hours of overtime a month. | `max_daily_overtime_minutes` 240, `max_daily_total_minutes` 720, `max_monthly_overtime_minutes` 2400 |
| Art 107(2)(c) | At most 200 hours of overtime a year, except in the cases of Art 107(3). | `max_annual_overtime_minutes` 12000 |
| Art 107(3), (4) | Up to 300 hours a year in listed sectors, with written notice to the provincial labour authority. | Not seeded: per sector and per employer. An Agreement or Policy can only tighten, so this needs an org-level exception, which Phase 4 does not build. |
| Art 109(1) | Working 6 hours or more in a day gives a break of at least 30 continuous minutes; for night work, at least 45 continuous minutes. | `SHAPE_MEAL_BREAK` / `V8_DAILY_MEAL_BREAK` 360 / 30; `V8_NIGHT_MEAL_BREAK.threshold_minutes` 360, `min_minutes` 45 |
| Art 110 | A shift worker gets at least 12 hours off before moving to the next shift. | `V8_MIN_REST_GAP` 720 / 720 / 720 |
| Art 111(1) | At least 24 consecutive hours of rest every week. If the work cycle prevents a weekly rest, the employer ensures an average of at least 4 days of rest a month. | `V8_WEEKLY_REST.min_rest_minutes` 1440, fixed weeks; the monthly-average fallback is not modelled |

### Not confirmed (Vietnam)

- **Decree 145/2020/ND-CP, Art 59–62.** These say how the monthly and annual overtime caps are
  counted. The text could not be obtained. Calendar months and calendar years are assumed.
- **Amendments after 2021.** Whether any amendment between 2024 and 2026 changed Art 105–111
  was not established.
- **The 40-hour monthly cap.** Art 107(2)(b) reads as a general cap, not one tied to the by-week
  scheme. Seeded on that reading.
- **The week's first day.** Art 111 lets the employer fix the weekly rest day. Monday is seeded.
- **Night work in a mixed shift.** The law does not say when a shift that crosses 22:00 or 06:00
  counts as night work. Seeded: at least half of its minutes fall in the night window
  (`night_share_percent` 50).

## Hong Kong: Employment Ordinance (Cap. 57)

| Provision | Source | What it says | Seeded as |
|---|---|---|---|
| First Schedule para 2A, as inserted by Employment (Amendment) Ordinance 2025 (Ord. No. 27 of 2025) | The gazetted ordinance (LegCo PDF) | A week counts if the employee worked at least 17 hours in it, or (having been employed in the 3 weeks before it) at least 68 hours across that week and those 3 weeks. | `V8_CONTINUOUS_CONTRACT.weekly_minutes` 1020, `four_week_minutes` 4080 |
| Commencement | Ord. 27 of 2025; Labour Department notice | Commenced 28 December 2025. The Labour Department states the new test applies to weeks from 18 January 2026. | The Statute set takes effect 2026-01-18 |
| s 17 (rest days) | Labour Department, *A Concise Guide to the Employment Ordinance* | An employee under a continuous contract is granted at least one rest day in every period of 7 days. A rest day is a continuous period of at least 24 hours. | `V8_WEEKLY_REST.min_rest_minutes` 1440, rolling 7-day windows, `continuous_contract_only` true |
| s 18 (working on a rest day) | Concise Guide | An employer may not compel an employee to work on a rest day, except in an emergency. An employee may choose to work. | `V8_WEEKLY_REST.consent_waivable` true (consent kind `work_on_rest_day`) |

### Not confirmed (Hong Kong)

- **The s 2 definition of "week".** e-Legislation could not be fetched. Sunday-start weeks are
  seeded, inferred from the commencement dates (28 December 2025 and 18 January 2026 are both
  Sundays).
- **The transitional test** (para 2A(2): 18 hours for weeks around commencement). Not seeded;
  every Hong Kong week in the system is after 18 January 2026.
- **Fixed or rolling 7-day periods.** The Concise Guide says "every period of seven days".
  Rolling windows are seeded, the stricter reading.
- **Continuous-contract status in the engines** is approximated: the employee holds it for a
  week when that week and the 3 before it each count. Length of employment is not read.

## Brisbane Convention & Exhibition Centre: Union Collective Agreement 2009 (AC327781)

Source: `docs/agreements/bcec-union-collective-agreement-2009-AC327781.pdf`.

| Clause | What it says | Seeded in BCEC v2 as |
|---|---|---|
| cl 4.1(2) | Full-time staff work on no more than 5 days in a Monday-to-Sunday week; the employee may agree to more, up to 10 consecutive days. | `V8_CONSECUTIVE_DAYS.ft_week_max_days` 5, `ft_agreed_max_days` 10 |
| cl 4.3(6), cl 4A(2) | Flexible part-time and casual staff work at most 10 consecutive days. By agreement, one more day if they worked under 80 hours in the previous 10 days; never more than 21 consecutive days; no more than 6 occasions a year. | `flexible_max_days` 10, `casual_max_days` 10, `extension_max_prior_minutes` 4800, `extension_absolute_max_days` 21, `extension_max_per_year` 6 |
| cl 4.8(2)–(4) | A roster change needs notice: permanent staff 6 days, flexible part-time 2 days (less by written agreement), casual 2 hours. In an emergency, 24 hours for permanent and flexible part-time staff. | `V8_ROSTER_CHANGE_NOTICE` 8640 / 2880 / 120 / 1440 |
| cl 4.13(1)–(5) | Up to 52 weekend days (Saturday or Sunday) in a twelve-month period running 1 July to 30 June. Past that, the employee chooses. | `V8_WEEKEND_DAYS_CAP.max_days` 52, period from 1 July |

### Not modelled (BCEC)

- **cl 4.13(6):** a roster agreed by a majority of a section's employees may exceed 52 weekend days.
- **"Per annum" in cl 4.3(6):** counted as the 365 days ending on the day checked.
- **cl 4.1(2)'s "consecutive":** modelled as at most 5 worked days in the Monday–Sunday week.
