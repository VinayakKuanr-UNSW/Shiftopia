import React from 'react';
import { cn } from '@/modules/core/lib/utils';
import { GROUP_TONE } from '@/modules/shift-groups/domain/palette';

/**
 * The bar in the shift's group colour (Settings). Reads the colour from the
 * `--gc` variables `groupToneStyle` sets on the card root; the card places it.
 */
export const GroupAccent: React.FC<{ className?: string }> = ({ className }) => (
    <div className={cn(className, GROUP_TONE.dot)} />
);
