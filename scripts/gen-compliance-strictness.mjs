#!/usr/bin/env node
/**
 * gen-compliance-strictness.mjs — Generate SQL strictness lookup directly from
 * `RULE_PARAM_STRICTNESS` in `src/modules/compliance/registry/param-schemas.ts`.
 *
 * Usage:
 *   node scripts/gen-compliance-strictness.mjs                   # print SQL function
 *   node scripts/gen-compliance-strictness.mjs --check <sql>     # verify SQL matches TS
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');
const entry = resolve(repoRoot, 'src/modules/compliance/registry/param-schemas.ts');

export const BEGIN_MARKER = '-- BEGIN GENERATED PARAM_STRICTNESS (do not edit by hand — run scripts/gen-compliance-strictness.mjs)';
export const END_MARKER = '-- END GENERATED PARAM_STRICTNESS';

export async function loadStrictness() {
    const built = await esbuild.build({
        entryPoints: [entry],
        bundle: true,
        write: false,
        format: 'esm',
        platform: 'node',
        alias: { '@': resolve(repoRoot, 'src') },
        logLevel: 'silent',
    });
    const code = built.outputFiles[0].text;
    const dataUrl = `data:text/javascript;base64,${Buffer.from(code, 'utf8').toString('base64')}`;
    const mod = await import(dataUrl);
    return {
        RULE_PARAM_STRICTNESS: mod.RULE_PARAM_STRICTNESS,
        PLATFORM_INVARIANT_RULE_IDS: mod.PLATFORM_INVARIANT_RULE_IDS,
        POLICY_EDITABLE_RULE_IDS: mod.POLICY_EDITABLE_RULE_IDS,
    };
}

export function renderStrictnessSql(strictnessMap) {
    const cases = [];
    for (const ruleId of Object.keys(strictnessMap).sort()) {
        const entries = strictnessMap[ruleId];
        for (const { key, stricter } of entries) {
            cases.push(`        WHEN '${ruleId}:${key}' THEN '${stricter}'`);
        }
    }

    return [
        BEGIN_MARKER,
        'CREATE OR REPLACE FUNCTION internal.compliance_param_strictness(',
        '    p_rule_id text,',
        '    p_key     text',
        ')',
        'RETURNS text',
        'LANGUAGE plpgsql',
        'IMMUTABLE PARALLEL SAFE',
        "SET search_path TO 'pg_catalog', 'public'",
        'AS $function$',
        'DECLARE',
        '    v_dir text;',
        'BEGIN',
        "    v_dir := CASE p_rule_id || ':' || p_key",
        ...cases,
        '        ELSE NULL',
        '    END;',
        '    IF v_dir IS NULL THEN',
        "        RAISE EXCEPTION 'Compliance parameter %.% has no registered strictness direction and cannot be merged',",
        "            COALESCE(p_rule_id, '(null)'), COALESCE(p_key, '(null)')",
        "            USING ERRCODE = 'P0002';",
        '    END IF;',
        '    RETURN v_dir;',
        'END;',
        '$function$;',
        END_MARKER,
    ].join('\n');
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
    const { RULE_PARAM_STRICTNESS } = await loadStrictness();
    const args = process.argv.slice(2);
    if (args[0] === '--check') {
        const target = args[1];
        if (!target) {
            console.error('Usage: node scripts/gen-compliance-strictness.mjs --check <sql-file>');
            process.exit(2);
        }
        const content = readFileSync(target, 'utf8');
        const expected = renderStrictnessSql(RULE_PARAM_STRICTNESS);
        const startIdx = content.indexOf(BEGIN_MARKER);
        const endIdx = content.indexOf(END_MARKER);
        if (startIdx < 0 || endIdx < 0) {
            console.error(`Missing generated markers in ${target}`);
            process.exit(1);
        }
        const actual = content.slice(startIdx, endIdx + END_MARKER.length);
        if (actual !== expected) {
            console.error(`Generated strictness block in ${target} is out of sync with RULE_PARAM_STRICTNESS!`);
            process.exit(1);
        }
        console.log(`OK: ${target} matches RULE_PARAM_STRICTNESS.`);
    } else {
        process.stdout.write(renderStrictnessSql(RULE_PARAM_STRICTNESS) + '\n');
    }
}
