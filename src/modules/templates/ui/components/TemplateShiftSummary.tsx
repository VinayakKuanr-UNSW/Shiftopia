import React from 'react';
import { Edit2, Trash2, Copy, MoreVertical } from 'lucide-react';
import { Button } from '@/modules/core/ui/primitives/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  DropdownMenuSeparator,
} from '@/modules/core/ui/primitives/dropdown-menu';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/modules/core/ui/primitives/tooltip';
import type { TemplateShift } from '@/modules/templates/model/templates.types';
import { ShiftSummary } from '@/modules/core/ui/shift-card/ShiftSummary';
import { summaryFromTemplateShift } from '@/modules/core/ui/shift-card/summary';

interface TemplateShiftSummaryProps {
  shift: TemplateShift;
  /** The template group's Settings colour. */
  groupColor?: string | null;
  isReadOnly: boolean;
  onEdit: () => void;
  onDelete: () => void;
  onClone?: () => void;
}

/** A template's shift in the editor: the summary card, with Edit / Clone / Delete in its menu. */
const TemplateShiftSummary: React.FC<TemplateShiftSummaryProps> = React.memo(({
  shift,
  groupColor,
  isReadOnly,
  onEdit,
  onDelete,
  onClone,
}) => {
  const facts = summaryFromTemplateShift(shift);
  const roleLabel = facts.role ?? 'Unnamed Shift';

  const actions = isReadOnly ? null : (
    <TooltipProvider>
      <Tooltip>
        <DropdownMenu>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                aria-label={`Actions for ${roleLabel}`}
                className="h-7 w-7 text-muted-foreground hover:text-foreground rounded-full"
              >
                <MoreVertical className="h-4 w-4" aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
          </TooltipTrigger>
          <DropdownMenuContent align="end" className="w-40">
            <DropdownMenuItem onClick={onEdit} className="cursor-pointer">
              <Edit2 className="h-4 w-4 mr-2" aria-hidden="true" />
              Edit Shift
            </DropdownMenuItem>

            {onClone && (
              <DropdownMenuItem onClick={onClone} className="cursor-pointer">
                <Copy className="h-4 w-4 mr-2" aria-hidden="true" />
                Clone Shift
              </DropdownMenuItem>
            )}

            <DropdownMenuSeparator />

            <DropdownMenuItem
              onClick={onDelete}
              className="text-destructive focus:text-destructive cursor-pointer"
            >
              <Trash2 className="h-4 w-4 mr-2" aria-hidden="true" />
              Delete Shift
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <TooltipContent>More actions</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );

  return <ShiftSummary facts={facts} groupColor={groupColor} actions={actions} onClick={onEdit} />;
});
TemplateShiftSummary.displayName = 'TemplateShiftSummary';

export default TemplateShiftSummary;
