/**
 * Keeps the group store (state/shiftGroupStore) equal to the active
 * organisation's groups. Mounted once inside the app providers; renders nothing.
 */
import { useEffect } from 'react';
import { useShiftGroups } from '../state/useShiftGroups';
import { useShiftGroupStore } from '../state/shiftGroupStore';

export function ShiftGroupsSync(): null {
    const { groups } = useShiftGroups();
    const setGroups = useShiftGroupStore((s) => s.setGroups);
    useEffect(() => { setGroups(groups); }, [groups, setGroups]);
    return null;
}
