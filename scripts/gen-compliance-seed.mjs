#!/usr/bin/env node
/**
 * gen-compliance-seed.mjs — Generate the ICC Sydney compliance rule-set SQL seed
 * directly from `src/modules/compliance/registry/icc-seed.ts` (ICC_SEED).
 *
 * Usage:
 *   node scripts/gen-compliance-seed.mjs                     # print migration seed block
 *   node scripts/gen-compliance-seed.mjs --reference         # print reference.sql rows
 *   node scripts/gen-compliance-seed.mjs --check <sql-file>  # verify sql-file matches ICC_SEED
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');
const entry = resolve(repoRoot, 'src/modules/compliance/registry/icc-seed.ts');

export const BEGIN_MARKER = '-- BEGIN GENERATED ICC_SEED (do not edit by hand — run scripts/gen-compliance-seed.mjs)';
export const END_MARKER = '-- END GENERATED ICC_SEED';

function sqlLit(value) {
    if (value === null || value === undefined) return 'NULL';
    if (typeof value === 'boolean') return value ? 'true' : 'false';
    if (typeof value === 'number') return String(value);
    return `'${String(value).replace(/'/g, "''")}'`;
}

function canonicalJson(obj) {
    if (obj === null || typeof obj !== 'object') return JSON.stringify(obj);
    if (Array.isArray(obj)) return `[${obj.map(canonicalJson).join(',')}]`;
    const keys = Object.keys(obj).sort();
    return `{${keys.map(k => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`;
}

export async function loadIccSeed() {
    const built = await esbuild.build({
        entryPoints: [entry],
        bundle: true,
        write: false,
        format: 'esm',
        platform: 'node',
        alias: {
            '@': resolve(repoRoot, 'src'),
        },
        logLevel: 'silent',
    });
    const code = built.outputFiles[0].text;
    const dataUrl = `data:text/javascript;base64,${Buffer.from(code, 'utf8').toString('base64')}`;
    const mod = await import(dataUrl);
    return {
        ICC_SEED: mod.ICC_SEED,
        ICC_RULE_SET_META: mod.ICC_RULE_SET_META,
        ICC_ORG_MAPPINGS: mod.ICC_ORG_MAPPINGS,
        // v1's own rows: rules registered after v1 was published have none.
        ICC_V1_RULE_IDS: mod.ICC_V1_RULE_IDS,
    };
}

/** v1's rows, in ICC_SEED's order. */
const v1RuleIds = (ICC_SEED, ICC_V1_RULE_IDS) =>
    Object.keys(ICC_SEED.rules).filter((id) => !ICC_V1_RULE_IDS || ICC_V1_RULE_IDS.includes(id));

export function renderMigrationSeedSql({ ICC_SEED, ICC_RULE_SET_META, ICC_ORG_MAPPINGS, ICC_V1_RULE_IDS }) {
    const lines = [
        BEGIN_MARKER,
        '',
        'INSERT INTO public.compliance_rule_sets (id, code, name, instrument, jurisdiction)',
        'SELECT',
        `    ${sqlLit(ICC_RULE_SET_META.id)}::uuid,`,
        `    ${sqlLit(ICC_RULE_SET_META.code)},`,
        `    ${sqlLit(ICC_RULE_SET_META.name)},`,
        `    ${sqlLit(ICC_RULE_SET_META.instrument)},`,
        `    CASE WHEN EXISTS (SELECT 1 FROM public.jurisdictions j WHERE j.code = ${sqlLit(ICC_RULE_SET_META.jurisdiction)})`,
        `         THEN ${sqlLit(ICC_RULE_SET_META.jurisdiction)} ELSE NULL END`,
        'ON CONFLICT (code) DO UPDATE SET',
        '    name         = EXCLUDED.name,',
        '    instrument   = EXCLUDED.instrument,',
        '    jurisdiction = COALESCE(EXCLUDED.jurisdiction, public.compliance_rule_sets.jurisdiction);',
        '',
        'INSERT INTO public.compliance_rule_set_rules (rule_set_id, rule_id, enabled, tier, params, citation)',
        'VALUES',
    ];

    const ruleIds = v1RuleIds(ICC_SEED, ICC_V1_RULE_IDS);
    ruleIds.forEach((ruleId, idx) => {
        const entry = ICC_SEED.rules[ruleId];
        const comma = idx === ruleIds.length - 1 ? '' : ',';
        lines.push(
            `    (${sqlLit(ICC_RULE_SET_META.id)}::uuid, ${sqlLit(ruleId)}, ${sqlLit(entry.enabled)}, ${sqlLit(entry.tier)}, ${sqlLit(canonicalJson(entry.params))}::jsonb, ${sqlLit(entry.citation)})${comma}`,
        );
    });

    lines.push(
        'ON CONFLICT (rule_set_id, rule_id) DO UPDATE SET',
        '    enabled  = EXCLUDED.enabled,',
        '    tier     = EXCLUDED.tier,',
        '    params   = EXCLUDED.params,',
        '    citation = EXCLUDED.citation;',
        '',
        'INSERT INTO public.organization_compliance_rule_sets (id, organization_id, rule_set_id, valid_from, valid_to)',
        'SELECT v.id, v.organization_id, v.rule_set_id, v.valid_from, v.valid_to',
        'FROM (VALUES',
    );

    ICC_ORG_MAPPINGS.forEach((m, idx) => {
        const comma = idx === ICC_ORG_MAPPINGS.length - 1 ? '' : ',';
        lines.push(
            `    (${sqlLit(m.id)}::uuid, ${sqlLit(m.organization_id)}::uuid, ${sqlLit(m.rule_set_id)}::uuid, DATE ${sqlLit(m.valid_from)}, ${m.valid_to ? `DATE ${sqlLit(m.valid_to)}` : 'NULL::date'})${comma} -- ${m.organization_code}`,
        );
    });

    lines.push(
        ') AS v(id, organization_id, rule_set_id, valid_from, valid_to)',
        'WHERE EXISTS (SELECT 1 FROM public.organizations o WHERE o.id = v.organization_id)',
        'ON CONFLICT DO NOTHING;',
        '',
        END_MARKER,
    );

    return lines.join('\n');
}

export function renderReferenceSeedSql({ ICC_SEED, ICC_RULE_SET_META, ICC_ORG_MAPPINGS, ICC_V1_RULE_IDS }) {
    const lines = [
        '',
        '-- public.compliance_rule_sets',
        `INSERT INTO public.compliance_rule_sets (id, code, name, instrument, jurisdiction) SELECT id, code, name, instrument, jurisdiction FROM jsonb_populate_record(NULL::public.compliance_rule_sets, ${sqlLit(canonicalJson({
            id: ICC_RULE_SET_META.id,
            code: ICC_RULE_SET_META.code,
            name: ICC_RULE_SET_META.name,
            instrument: ICC_RULE_SET_META.instrument,
            jurisdiction: ICC_RULE_SET_META.jurisdiction,
        }))}) ON CONFLICT (id) DO UPDATE SET jurisdiction = EXCLUDED.jurisdiction;`,
        '',
        '-- public.compliance_rule_set_rules',
    ];
    for (const ruleId of v1RuleIds(ICC_SEED, ICC_V1_RULE_IDS)) {
        const entry = ICC_SEED.rules[ruleId];
        lines.push(
            `INSERT INTO public.compliance_rule_set_rules (rule_set_id, rule_id, enabled, tier, params, citation) SELECT rule_set_id, rule_id, enabled, tier, params, citation FROM jsonb_populate_record(NULL::public.compliance_rule_set_rules, ${sqlLit(canonicalJson({
                rule_set_id: ICC_RULE_SET_META.id,
                rule_id: ruleId,
                enabled: entry.enabled,
                tier: entry.tier,
                params: entry.params,
                citation: entry.citation,
            }))}) ON CONFLICT DO NOTHING;`,
        );
    }
    lines.push('', '-- public.organization_compliance_rule_sets');
    for (const m of ICC_ORG_MAPPINGS) {
        lines.push(
            `INSERT INTO public.organization_compliance_rule_sets (id, organization_id, rule_set_id, valid_from, valid_to) SELECT id, organization_id, rule_set_id, valid_from, valid_to FROM jsonb_populate_record(NULL::public.organization_compliance_rule_sets, ${sqlLit(canonicalJson({
                id: m.id,
                organization_id: m.organization_id,
                rule_set_id: m.rule_set_id,
                valid_from: m.valid_from,
                valid_to: m.valid_to,
            }))}) ON CONFLICT DO NOTHING;`,
        );
    }
    return lines.join('\n') + '\n';
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
    const seed = await loadIccSeed();
    const args = process.argv.slice(2);
    if (args[0] === '--reference') {
        process.stdout.write(renderReferenceSeedSql(seed));
    } else if (args[0] === '--check') {
        const target = args[1];
        if (!target) {
            console.error('Usage: node scripts/gen-compliance-seed.mjs --check <sql-file>');
            process.exit(2);
        }
        const content = readFileSync(target, 'utf8');
        const expected = renderMigrationSeedSql(seed);
        const startIdx = content.indexOf(BEGIN_MARKER);
        const endIdx = content.indexOf(END_MARKER);
        if (startIdx < 0 || endIdx < 0) {
            console.error(`Missing generated markers in ${target}`);
            process.exit(1);
        }
        const actual = content.slice(startIdx, endIdx + END_MARKER.length);
        if (actual !== expected) {
            console.error(`Generated seed block in ${target} is out of sync with ICC_SEED!`);
            process.exit(1);
        }
        console.log(`OK: ${target} matches ICC_SEED (${v1RuleIds(seed.ICC_SEED, seed.ICC_V1_RULE_IDS).length} rules).`);
    } else {
        process.stdout.write(renderMigrationSeedSql(seed) + '\n');
    }
}
