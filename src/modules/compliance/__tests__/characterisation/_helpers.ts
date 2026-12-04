import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { V8ContractType } from '../../v8/types';

export interface ParityScenarioShift {
    date: string;
    start: string;
    end: string;
    unpaid?: number;
    paid?: number;
    meal?: number;
    training?: boolean;
    multi_hire?: boolean;
    salaried?: boolean;
    candidate?: boolean;
}

export interface ParityScenario {
    name: string;
    employee: {
        contract_type: V8ContractType;
        security?: boolean;
        rest_gap_8h?: boolean;
        student_visa?: boolean;
        salaried?: boolean;
    };
    shifts: ParityScenarioShift[];
    blocking: string[];
    warning: string[];
}

const FIXTURE = resolve(
    dirname(fileURLToPath(import.meta.url)),
    '../eba-parity/scenarios.json',
);

let _cached: ParityScenario[] | null = null;

export function loadParityScenarios(): ParityScenario[] {
    if (!_cached) {
        const parsed = JSON.parse(readFileSync(FIXTURE, 'utf8')) as {
            scenarios: ParityScenario[];
        };
        _cached = parsed.scenarios;
    }
    return _cached;
}

export function findParityScenario(nameSubstring: string): ParityScenario {
    const match = loadParityScenarios().find(s => s.name.includes(nameSubstring));
    if (!match) {
        throw new Error(`Parity scenario not found matching: ${nameSubstring}`);
    }
    return match;
}

/** Deterministic UUIDs for characterisation fixtures. */
export const IDS = {
    ORG: '11111111-1111-4111-8111-111111111111',
    DEPT: '22222222-2222-4222-8222-222222222222',
    SUBDEPT: '33333333-3333-4333-8333-333333333333',
    ROLE_GENERAL: '44444444-4444-4444-8444-444444444444',
    ROLE_SECURITY: '44444444-4444-4444-8444-444444444445',
    EMP_A: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    EMP_B: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    EMP_SEC: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    EMP_SAL: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
    SHIFT_1: '55555555-5555-4555-8555-555555555551',
    SHIFT_2: '55555555-5555-4555-8555-555555555552',
    SHIFT_3: '55555555-5555-4555-8555-555555555553',
    SWAP_1: '66666666-6666-4666-8666-666666666661',
    OFFER_1: '77777777-7777-4777-8777-777777777771',
    SKILL_RSA: '88888888-8888-4888-8888-888888888881',
    LICENSE_SEC: '99999999-9999-4999-8999-999999999991',
    CONTRACT_EBA: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1',
    CONTRACT_SAL: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee2',
    CONTRACT_SEC: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee3',
    USER_MGR: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
} as const;

/**
 * Normalize a compliance panel's DOM into a deterministic structural dump
 * (tag names, data-testid/role attributes, and trimmed text nodes — ignoring
 * volatile styling/class churn and timestamps).
 */
export function dumpComplianceDom(root: HTMLElement): string {
    const lines: string[] = [];
    const walk = (node: Node, depth: number) => {
        if (node.nodeType === Node.TEXT_NODE) {
            const text = (node.textContent ?? '').replace(/\s+/g, ' ').trim();
            if (text) lines.push(`${'  '.repeat(depth)}"${text}"`);
            return;
        }
        if (node.nodeType !== Node.ELEMENT_NODE) return;
        const el = node as HTMLElement;
        const tag = el.tagName.toLowerCase();
        if (tag === 'svg' || tag === 'path' || tag === 'circle' || tag === 'rect' || tag === 'line' || tag === 'polyline' || tag === 'polygon') {
            return;
        }
        const attrs: string[] = [];
        const testId = el.getAttribute('data-testid');
        if (testId) attrs.push(`data-testid="${testId}"`);
        const role = el.getAttribute('role');
        if (role) attrs.push(`role="${role}"`);
        if (tag === 'button') {
            if ((el as HTMLButtonElement).disabled) attrs.push('disabled');
        }
        if (tag === 'input') {
            const inp = el as HTMLInputElement;
            attrs.push(`type="${inp.type}"`);
            if (inp.type === 'checkbox') attrs.push(`checked=${inp.checked}`);
            if (inp.disabled) attrs.push('disabled');
        }
        const attrStr = attrs.length > 0 ? ` ${attrs.join(' ')}` : '';
        lines.push(`${'  '.repeat(depth)}<${tag}${attrStr}>`);
        for (const child of Array.from(el.childNodes)) {
            walk(child, depth + 1);
        }
    };
    walk(root, 0);
    return lines.join('\n');
}
