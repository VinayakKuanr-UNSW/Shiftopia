/**
 * The broadcast-attachments bucket, over the Storage API.
 *
 * The bucket is PUBLIC (anyone with a file's URL can read it), so who may put
 * files in it matters: until 2026-10-13 any signed-in user could upload any
 * file (free public hosting) and delete anyone's attachment. Upload and delete
 * now mirror public.broadcast_attachments' own rules — broadcast system
 * managers (zeta), or the broadcast's group admins / broadcasters — and an
 * uploader may delete their own file.
 */

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { personaToken, stack, type Persona } from '../support/clients';
import { psql } from '../support/stack';

const BUCKET = 'broadcast-attachments';
const ICC_ORG = '00000000-0000-0000-0000-000000000001';
const BCEC_ORG = 'd33e4259-1410-41cc-ab81-ab4f81c77318';
const Z_USER = 'a0000000-0000-4000-8000-000000000005';
const ICC_GROUP = '6b100000-0000-4000-8000-000000000001';
const ICC_CHANNEL = '6c100000-0000-4000-8000-000000000001';
const ICC_BROADCAST = '6d100000-0000-4000-8000-000000000001';
const BCEC_GROUP = '6b200000-0000-4000-8000-000000000002';
const BCEC_CHANNEL = '6c200000-0000-4000-8000-000000000002';
const BCEC_BROADCAST = '6d200000-0000-4000-8000-000000000002';
// 1×1 transparent PNG — the bucket only accepts documents and images.
const PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');

function headers(p: Persona, extra: Record<string, string> = {}): Record<string, string> {
    return { apikey: stack().anonKey, Authorization: `Bearer ${personaToken(p)}`, ...extra };
}

async function upload(p: Persona, path: string): Promise<Response> {
    return fetch(`${stack().apiUrl}/storage/v1/object/${BUCKET}/${path}`, {
        method: 'POST', headers: headers(p, { 'Content-Type': 'image/png' }), body: PNG,
    });
}

/** Returns how many objects the Storage API reports as removed. */
async function remove(p: Persona, path: string): Promise<number> {
    const res = await fetch(`${stack().apiUrl}/storage/v1/object/${BUCKET}`, {
        method: 'DELETE', headers: headers(p, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ prefixes: [path] }),
    });
    const body = await res.json().catch(() => null);
    return res.ok && Array.isArray(body) ? body.length : 0;
}

async function exists(path: string): Promise<boolean> {
    const res = await fetch(`${stack().apiUrl}/storage/v1/object/public/${BUCKET}/${path}`);
    await res.arrayBuffer();
    return res.ok;
}

describe('broadcast-attachments bucket', () => {
    beforeAll(() => {
        psql(stack().dbContainer, `
            SET session_replication_role = replica;
            INSERT INTO public.broadcast_groups (id, name, created_by, organization_id)
            VALUES ('${ICC_GROUP}', 'ICC Storage Test', '${Z_USER}', '${ICC_ORG}'),
                   ('${BCEC_GROUP}', 'BCEC Storage Test', '${Z_USER}', '${BCEC_ORG}')
            ON CONFLICT (id) DO NOTHING;
            INSERT INTO public.broadcast_channels (id, group_id, name, is_active)
            VALUES ('${ICC_CHANNEL}', '${ICC_GROUP}', 'General', true),
                   ('${BCEC_CHANNEL}', '${BCEC_GROUP}', 'General', true)
            ON CONFLICT (id) DO NOTHING;
            INSERT INTO public.broadcasts (id, channel_id, author_id, created_by, subject, title, content, organization_id)
            VALUES ('${ICC_BROADCAST}', '${ICC_CHANNEL}', '${Z_USER}', '${Z_USER}', 'ICC test', 'ICC test', 'body', '${ICC_ORG}'),
                   ('${BCEC_BROADCAST}', '${BCEC_CHANNEL}', '${Z_USER}', '${Z_USER}', 'BCEC test', 'BCEC test', 'body', '${BCEC_ORG}')
            ON CONFLICT (id) DO NOTHING;
            RESET session_replication_role;
        `);
    });

    afterAll(() => {
        psql(stack().dbContainer, `
            DELETE FROM public.broadcasts WHERE id IN ('${ICC_BROADCAST}', '${BCEC_BROADCAST}');
            DELETE FROM public.broadcast_channels WHERE id IN ('${ICC_CHANNEL}', '${BCEC_CHANNEL}');
            DELETE FROM public.broadcast_groups WHERE id IN ('${ICC_GROUP}', '${BCEC_GROUP}');
        `);
    });

    it('refuses an upload from someone who cannot post to the broadcast', async () => {
        const path = `${ICC_BROADCAST}/${Date.now()}-x.png`;
        const res = await upload('X', path);
        expect(res.ok, `employee upload answered ${res.status}`).toBe(false);
        expect(await exists(path)).toBe(false);
    });

    it('refuses an org admin uploading to an unlinked path or another organization\'s broadcast', async () => {
        const orphanPath = `${randomUUID()}/${Date.now()}.png`;
        const orphanRes = await upload('Z', orphanPath);
        expect(orphanRes.ok, `orphan upload answered ${orphanRes.status}`).toBe(false);
        expect(await exists(orphanPath)).toBe(false);

        const crossOrgPath = `${BCEC_BROADCAST}/${Date.now()}.png`;
        const crossOrgRes = await upload('Z', crossOrgPath);
        expect(crossOrgRes.ok, `cross-org upload answered ${crossOrgRes.status}`).toBe(false);
        expect(await exists(crossOrgPath)).toBe(false);
    });

    it('lets an organization admin upload to their org\'s broadcast, refuses an employee\'s delete, and lets the admin delete', async () => {
        const path = `${ICC_BROADCAST}/${Date.now()}-z.png`;
        const up = await upload('Z', path);
        expect(up.ok, `org-admin upload answered ${up.status}: ${await up.clone().text()}`).toBe(true);
        expect(await exists(path)).toBe(true);

        expect(await remove('X', path)).toBe(0);
        expect(await exists(path), 'an employee must not be able to delete someone else\'s attachment').toBe(true);

        expect(await remove('Z', path)).toBe(1);
        expect(await exists(path)).toBe(false);
    });
});
